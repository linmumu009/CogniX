'use strict';

// Electron treats .asar files as virtual directories. Install them as bytes.
const {promises:fs,createWriteStream}=process.versions.electron?require('original-fs'):require('node:fs');
const {isUtf8} = require('node:buffer');
const path = require('node:path');
const {pipeline} = require('node:stream/promises');
const {crc32} = require('node:zlib');
const {openPromise} = require('yauzl');

function check(condition) {
  if (!condition) throw new Error('Invalid CogniX Mac update archive');
}

// Info-ZIP -X writes raw filesystem names without Unicode extra fields.
// Validate exactly the bytes we will use for paths, independently of the
// archive's code-page flag. Reject both HFS+ and APFS name aliases.
function nameOf(bytes) {
  check(bytes.length>0 && bytes.length<=1024 && isUtf8(bytes));
  const name=bytes.toString('utf8');
  check(!/[\\:\x00-\x1f\x7f]/.test(name));
  return name;
}

async function* checkedContents(stream,entry) {
  let size=0,crc=0;
  for await (const chunk of stream) {
    size+=chunk.length;
    check(size<=entry.uncompressedSize);
    crc=crc32(chunk,crc);
    yield chunk;
  }
  check(size===entry.uncompressedSize && crc===entry.crc32);
}

// Resolve links against the archive itself before creating any symlink.
// A framework can point through Versions/Current. Resolve each component
// in order so a ".." following a link cannot cross the bundle boundary.
function validateLinks(links,dirs,names) {
  for (const [name,target] of links) {
    const parts=name.split('/');
    parts.pop();
    const todo=target.split('/').reverse();
    let depth=0;
    while (todo.length) {
      const item=todo.pop();
      check(item && dirs.has(parts.join('/')));
      if (item==='.') continue;
      if (item==='..') {
        check(parts.length>1);
        parts.pop();
        continue;
      }
      const next=parts.join('/')+'/'+item;
      check(names.has(next));
      if (links.has(next)) {
        check(++depth<=32);
        todo.push(...links.get(next).split('/').reverse());
      } else parts.push(item);
    }
    check(parts.length>1 && !name.startsWith(parts.join('/')+'/'));
  }
}

// Accept only the deterministic, parent-first ZIP emitted by createMacZip.
// Stage is a private fresh directory under the application's parent. Never
// write through a link, extract an arbitrary top-level path or overwrite a file.
async function extractBundle(file,stage) {
  const zip=await openPromise(file,{decodeStrings:false,validateEntrySizes:true});
  const dirs=new Map(),links=new Map(),names=new Set(),aliases=new Set();
  let total=0;
  try {
    check(zip.entryCount>0 && zip.entryCount<=40000);
    for await (const entry of zip.eachEntry()) {
      const raw=nameOf(entry.fileNameRaw);
      const directory=raw.endsWith('/');
      const name=directory?raw.slice(0,-1):raw;
      const parts=name.split('/');
      const key=name.normalize('NFD').toLowerCase();
      check(parts[0]==='CogniX.app' && parts.length<=64 && !aliases.has(key) &&
        parts.every(part=>part && part!=='.' && part!=='..') &&
        (parts.length===1?directory:dirs.has(path.posix.dirname(name))));
      names.add(name);
      aliases.add(key);
      const mode=entry.externalFileAttributes>>>16;
      const type=mode&0xf000;
      const link=type===0xa000;
      check((mode&0o7000)===0 && (directory?type===0x4000:type===0x8000 || link) &&
        !entry.isEncrypted() && [0,8].includes(entry.compressionMethod));
      const size=entry.uncompressedSize;
      check(Number.isSafeInteger(size) && size>=0 && size<=1024**3);
      total+=size;
      check(total<=2*1024**3);
      const output=path.join(stage,name);
      if (directory) {
        check(!size && !entry.compressedSize && !entry.crc32);
        await fs.mkdir(output,{mode:0o700});
        dirs.set(name,mode&0o777);
      } else if (link) {
        check(size>0 && size<=1024 && links.size<4096);
        const chunks=[];
        for await (const chunk of checkedContents(await zip.openReadStreamPromise(entry),entry)) chunks.push(chunk);
        links.set(name,nameOf(Buffer.concat(chunks)));
      } else {
        const contents=checkedContents(await zip.openReadStreamPromise(entry),entry);
        await pipeline(contents,createWriteStream(output,{flags:'wx',mode:0o600}));
        await fs.chmod(output,mode&0o777);
      }
    }
  } finally {zip.close();}
  validateLinks(links,dirs,names);
  for (const [name,target] of links) await fs.symlink(target,path.join(stage,name));
  // Set final modes only after all children of a read-only directory exist.
  for (const [name,mode] of [...dirs].reverse()) await fs.chmod(path.join(stage,name),mode);
}

module.exports={extractBundle};

'use strict';

// Release-only step. Read the verified binaries as data. No npm dependencies,
// network, executable payloads, private files or command-line keys are needed.
const {sign,createPrivateKey,createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {magic,headerSize,maxOperations,maxBytes}=require('../desktop/client-delta.cjs');
const {suffixes,macZipSuffixes,publicKeys,filename,parseKeys,checkManifest,verifyManifest}=require('../desktop/client-manifest.cjs');
const {version,compare}=require('../desktop/maintenance.cjs');

async function inspect(directory,name,base) {
  const file=path.join(directory,name);
  const entry=await fs.lstat(file,{bigint:true});
  if (!entry.isFile() || entry.nlink!==1n || entry.size<=0n || entry.size>BigInt(maxBytes)) throw Error('Unsafe release file');
  const input=await fs.open(file,fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const sha=createHash('sha256'),header=Buffer.alloc(headerSize);
    let size=0;
    for await (const chunk of input.createReadStream({autoClose:false})) {
      if (size<headerSize) chunk.copy(header,size);
      sha.update(chunk);
      size+=chunk.length;
    }
    const stat=await input.stat({bigint:true});
    if (entry.dev!==stat.dev || entry.ino!==stat.ino || entry.size!==BigInt(size) || entry.mtimeNs!==stat.mtimeNs)
      throw Error('Release file changed while signing');
    const row={name,size,sha256:sha.digest('hex')};
    if (!base) return row;
    const operations=header.readUInt32LE(80);
    if (!header.subarray(0,8).equals(magic) || header.toString('hex',40,72)!==base.sha256 ||
        header.readUInt32LE(76)!==base.size || !operations || operations>maxOperations ||
        headerSize+operations*8>size) throw Error('Delta does not match its package');
    return {...row,baseSha256:header.toString('hex',8,40),baseSize:header.readUInt32LE(72)};
  } finally {await input.close();}
}

async function buildManifest({directory,current,body='',now=Date.now()}) {
  if (!current || version(current)!==current || !(await fs.lstat(directory)).isDirectory()) throw Error('Invalid release input');
  const names=new Set(await fs.readdir(directory)),assets=[];
  for (const suffix of [...Object.values(suffixes),...Object.values(macZipSuffixes)]) {
    const name='CogniX-'+current+'-'+suffix;
    if (!names.delete(name)) throw Error('Missing release package '+name);
    const full=await inspect(directory,name);
    assets.push(full);
    const patch=[...names].find(p=>p.startsWith(name+'.from-') && p.endsWith('.delta'));
    if (!patch) throw Error('Missing verified delta for '+name);
    const from=patch.slice((name+'.from-').length,-'.delta'.length);
    if (!from || version(from)!==from || compare(from,current)!=='older') throw Error('Invalid delta baseline');
    assets.push({...await inspect(directory,patch,full),from});
    names.delete(patch);
  }
  if (names.size) throw Error('Unexpected files in release directory');
  const doc={schema:1,product:'CogniX',channel:'stable',version:current,issuedAt:now,
    expiresAt:now+60*86400000,body,assets};
  checkManifest(doc,now);
  return doc;
}

function signManifest(doc,privateKey,keys=publicKeys) {
  if (privateKey.asymmetricKeyType!=='ed25519') throw Error('Expected an Ed25519 private key');
  const bytes=Buffer.from(JSON.stringify(doc));
  const text=JSON.stringify({payload:bytes.toString('base64'),signature:sign(null,bytes,privateKey).toString('base64')})+'\n';
  verifyManifest(text,keys);
  return text;
}

async function main() {
  const [arg]=process.argv.slice(2);
  const configured=parseKeys().length>0;
  if (arg==='--check') {
    if (configured!==(process.env.COGNIX_SIGNED_UPDATES==='true')) throw Error('Signing workflow and pinned keys disagree');
    console.log(configured ? 'Signed update manifest required' : 'Legacy GitHub trust policy');
    return;
  }
  if (!configured || !arg || !process.env.COGNIX_RELEASE_SIGNING_KEY) throw Error('Missing signing configuration');
  const current=require('../package.json').version;
  const log=await fs.readFile(path.resolve(__dirname,'../CHANGELOG.md'),'utf8');
  const notes=log.replace(/\r/g,'').split(/^## /m).find(row=>row.startsWith(current+' '));
  if (!notes) throw Error('Missing release notes');
  const directory=path.resolve(arg);
  const doc=await buildManifest({directory,current,body:'## 更新内容\n'+notes.slice(notes.indexOf('\n')+1).trim()});
  const secret=Buffer.from(process.env.COGNIX_RELEASE_SIGNING_KEY,'base64');
  delete process.env.COGNIX_RELEASE_SIGNING_KEY;
  try {
    const key=createPrivateKey({format:'der',type:'pkcs8',key:secret});
    await fs.writeFile(path.join(directory,filename),signManifest(doc,key),{flag:'wx',mode:0o600});
    console.log('Verified signed manifest for CogniX',current,doc.assets.length,'assets.');
  } finally {secret.fill(0);}
}

module.exports={buildManifest,signManifest};
if (require.main===module) main().catch(error=>{
  // Do not propagate OpenSSL diagnostics or CI secret values.
  console.error('Update manifest not generated. Check the release files, pinned keys and signing configuration.',
    error.code==='signature'?'The signing key did not match.':'');
  process.exitCode=1;
});

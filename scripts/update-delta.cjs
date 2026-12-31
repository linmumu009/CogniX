'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {magic,headerSize,literal,maxOperations,maxBytes,reconstruct} = require('../desktop/client-delta.cjs');
const {suffixes,macZipSuffixes} = require('../desktop/client-release.cjs');
const {version,compare} = require('../desktop/maintenance.cjs');

function sha(bytes) {return createHash('sha256').update(bytes).digest('hex');}

// Release-time only. Sample content anchors, not fixed file offsets, so
// insertions in the middle of the archive don't shift every later match.
// Table collisions can reduce savings, never cause an unverified copy.
function makeDelta(old,next) {
  if (!old.length || !next.length || Math.max(old.length,next.length)>maxBytes) throw Error('Invalid package size');
  const table=new Uint32Array(1<<23), mask=table.length-1;
  const anchor=(bytes,i)=>(bytes[i]&63)===27 || (i&1023)===0;
  for (let i=old.length-8;i>=0;i--) {
    if (anchor(old,i)) table[old.readUInt32LE(i+1)&mask]=i+1;
  }
  const operations=[],data=[];
  let end=0;
  function insert(to) {
    if (to>end) {
      operations.push(literal,to-end);
      data.push(next.subarray(end,to));
    }
  }
  for (let i=0;i<=next.length-8;i++) {
    if (!anchor(next,i)) continue;
    const j=table[next.readUInt32LE(i+1)&mask]-1;
    if (j<0 || next.readUInt32LE(i)!==old.readUInt32LE(j) || next.readUInt32LE(i+4)!==old.readUInt32LE(j+4)) continue;
    let left=0,right=8;
    while (i-left>end && j>left && next[i-left-1]===old[j-left-1]) left++;
    while (i+right<next.length && j+right<old.length && next[i+right]===old[j+right]) right++;
    if (left+right<32) continue;
    insert(i-left);
    operations.push(j-left,left+right);
    end=i+right;
    i=end-1;
    if (operations.length>maxOperations*2) return null;
  }
  insert(next.length);
  if (operations.length>maxOperations*2) return null;
  const head=Buffer.alloc(headerSize+operations.length*4);
  const size=head.length+data.reduce((total,chunk)=>total+chunk.length,0);
  if (size>=next.length) return null;
  magic.copy(head);
  head.write(sha(old),8,'hex');
  head.write(sha(next),40,'hex');
  head.writeUInt32LE(old.length,72);
  head.writeUInt32LE(next.length,76);
  head.writeUInt32LE(operations.length/2,80);
  operations.forEach((value,index)=>head.writeUInt32LE(value,headerSize+4*index));
  return Buffer.concat([head,...data],size);
}

// Both inputs must have the same format and architecture. A ZIP rebuilt from a
// cached DMG must first be created with the release encoder.
async function generateDelta({base,candidate,previous,current,kind,directory}) {
  const suffix=Object.hasOwn(macZipSuffixes,kind) && path.extname(candidate)==='.zip'
    ? macZipSuffixes[kind] : suffixes[kind];
  const name='CogniX-'+current+'-'+suffix;
  if (!Object.hasOwn(suffixes,kind) || !previous || !current || version(previous)!==previous ||
      version(current)!==current || compare(current,previous)!=='newer' ||
      path.basename(base)!=='CogniX-'+previous+'-'+suffix || path.basename(candidate)!==name)
    throw Error('Expected matching CogniX release packages');
  const old=await fs.readFile(base),next=await fs.readFile(candidate);
  const bytes=makeDelta(old,next);
  if (!bytes) return null;
  await fs.mkdir(directory,{recursive:true});
  const patch=path.join(directory,name+'.from-'+previous+'.delta');
  const target={size:next.length,sha256:sha(next),delta:{size:bytes.length,sha256:sha(bytes)}};
  const temp=await fs.mkdtemp(path.join(directory,'.check-'));
  try {
    const file=path.join(temp,'patch');
    await fs.writeFile(file,bytes,{flag:'wx'});
    await reconstruct({base,patch:file,output:path.join(temp,'check'),target});
    await fs.copyFile(file,patch,fs.constants.COPYFILE_EXCL);
  } finally {await fs.rm(temp,{recursive:true,force:true});}
  return {patch,...target};
}

module.exports={makeDelta,generateDelta};

'use strict';

const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const {verifyFile,failure} = require('./client-transfer.cjs');

// CGXDLT01: old/new SHA-256, old/new byte counts and operation count.
// Each pair of LE uint32s is a source offset and length. A literal consumes
// the next bytes after the table. No paths, commands or compressed streams.
const magic=Buffer.from('CGXDLT01');
const headerSize=84, literal=0xffffffff, maxOperations=65536;
const maxBytes=1024**3;

async function readExact(file,buffer,position) {
  let offset=0;
  while (offset<buffer.length) {
    const {bytesRead}=await file.read(buffer,offset,buffer.length-offset,position+offset);
    if (!bytesRead) throw failure('integrity');
    offset+=bytesRead;
  }
}

async function openInput(file,size) {
  const entry=await fs.lstat(file,{bigint:true});
  if (!entry.isFile() || entry.nlink!==1n || entry.size!==BigInt(size)) throw failure('integrity');
  const input=await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened=await input.stat({bigint:true});
    if (entry.ino!==opened.ino || entry.dev!==opened.dev || opened.nlink!==1n || entry.size!==opened.size)
      throw failure('manual');
    return input;
  } catch (error) {await input.close();throw error;}
}

// The caller verified the sidecar against the release digest. Read it and
// the base in bounded chunks, then independently verify the actual installer.
async function reconstruct({base,patch,output,target,signal,validateCache,verifying,prepareBase}) {
  signal?.throwIfAborted();
  await validateCache?.();
  const delta=await openInput(patch,target.delta.size);
  let source,destination;
  try {
    const header=Buffer.alloc(headerSize);
    await readExact(delta,header,0);
    const old={size:header.readUInt32LE(72),sha256:header.toString('hex',8,40)};
    const count=header.readUInt32LE(80);
    let cursor=headerSize+count*8;
    if (!header.subarray(0,8).equals(magic) || !old.size || old.size>maxBytes ||
        (target.delta.baseSha256 && (old.sha256!==target.delta.baseSha256 || old.size!==target.delta.baseSize)) ||
        header.readUInt32LE(76)!==target.size || header.toString('hex',40,72)!==target.sha256 ||
        !count || count>maxOperations || cursor>target.delta.size) throw failure('integrity');
    const table=Buffer.alloc(count*8);
    await readExact(delta,table,headerSize);
    try {await verifyFile(base,old,signal);}
    catch (error) {
      if (!prepareBase || !['ENOENT','integrity'].includes(error.code)) throw error;
      // The checked patch identifies the exact ZIP required. Never mount an
      // old image when a matching ZIP is already present.
      await prepareBase(old);
      await verifyFile(base,old,signal);
    }
    source=await openInput(base,old.size);
    await validateCache?.();
    destination=await fs.open(output,'wx',0o600);
    const buffer=Buffer.allocUnsafe(1024*1024);
    let written=0;
    for (let i=0;i<table.length;i+=8) {
      let start=table.readUInt32LE(i),remaining=table.readUInt32LE(i+4);
      const insert=start===literal;
      if (insert) {start=cursor;cursor+=remaining;}
      if (!remaining || written+remaining>target.size ||
          start+remaining>(insert ? target.delta.size : old.size)) throw failure('integrity');
      while (remaining) {
        signal?.throwIfAborted();
        const chunk=buffer.subarray(0,Math.min(buffer.length,remaining));
        await readExact(insert ? delta : source,chunk,start);
        await destination.writeFile(chunk);
        start+=chunk.length;
        remaining-=chunk.length;
        written+=chunk.length;
      }
    }
    if (written!==target.size || cursor!==target.delta.size) throw failure('integrity');
  } finally {
    await Promise.all([destination?.close(),source?.close(),delta.close()]);
  }
  await validateCache?.();
  verifying?.();
  await verifyFile(output,target,signal);
}

module.exports={reconstruct,magic,headerSize,literal,maxOperations,maxBytes};

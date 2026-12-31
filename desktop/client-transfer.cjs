'use strict';

const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

const downloadHosts = new Set(['release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com']);
const noFollow = constants.O_NOFOLLOW || 0;

function failure(code) {
  return Object.assign(new Error('Client update: '+code),{code});
}

function sameFile(a,b) {
  return a.dev===b.dev && a.ino===b.ino;
}

async function regular(file) {
  const info=await fs.lstat(file,{bigint:true});
  if (!info.isFile() || info.nlink!==1n) throw failure('manual');
  return info;
}

// Check both the directory entry and the opened handle. Windows does not
// implement O_NOFOLLOW, and a cached path can change during a long transfer.
async function verifyFile(file,target,signal) {
  const entry=await regular(file);
  if (entry.size!==BigInt(target.size)) throw failure('integrity');
  const input=await fs.open(file,constants.O_RDONLY|noFollow);
  try {
    const opened=await input.stat({bigint:true});
    if (!sameFile(entry,opened) || opened.nlink!==1n) throw failure('manual');
    const hash=createHash('sha256');
    signal?.throwIfAborted();
    for await (const bytes of input.createReadStream({signal,autoClose:false})) hash.update(bytes);
    if (hash.digest('hex')!==target.sha256) throw failure('integrity');
    const after=await regular(file);
    if (!sameFile(opened,after) || opened.mtimeNs!==after.mtimeNs || opened.size!==after.size) throw failure('manual');
  } finally {await input.close();}
}

async function openAsset(fetchImpl,target,signal,offset) {
  // A fresh signed URL can point to the same release. Never persist it.
  const headers={'User-Agent':'CogniX-Desktop','Accept-Encoding':'identity'};
  if (offset) headers.Range='bytes='+offset+'-';
  let url=target.url;
  for (let i=0;i<4;i++) {
    let next;
    try {next=new URL(url);} catch {throw failure('invalid');}
    if (next.protocol!=='https:' || next.username || next.password || next.port ||
        !(i===0 && next.hostname==='github.com') && !downloadHosts.has(next.hostname)) throw failure('invalid');
    let response;
    try {response=await fetchImpl(url,{redirect:'manual',credentials:'omit',headers,signal});}
    catch {throw failure('offline');}
    if (response.status===200 || response.status===206) {
      if (!response.body) throw failure('download');
      return response;
    }
    await response.body?.cancel();
    if (offset && response.status===416) throw failure('integrity');
    if (![301,302,303,307,308].includes(response.status)) throw failure('download');
    url=response.headers.get('location');
  }
  throw failure('download');
}

function checkResponse({headers,status},offset,size) {
  const length=headers.get('content-length');
  const range=headers.get('content-range');
  const encoding=headers.get('content-encoding');
  if (encoding && encoding.toLowerCase()!=='identity') throw failure('integrity');
  if (status===206) {
    if (!offset || range!=='bytes '+offset+'-'+(size-1)+'/'+size) throw failure('integrity');
  } else if (range!==null) throw failure('integrity');
  if (length!==null && length!==String(status===206 ? size-offset : size)) throw failure('integrity');
}

async function transferFile({fetchImpl,target,directory,signal,progress=()=>{},verifying=()=>{},validateCache}) {
  const {size,name,sha256}=target;
  if (!Number.isSafeInteger(size) || size<=0 || size>1024**3 || typeof sha256!=='string' || !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof name!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(name)) throw failure('invalid');

  signal?.throwIfAborted();
  await validateCache?.();
  await fs.mkdir(directory,{recursive:true,mode:0o700});
  const base=await fs.lstat(directory,{bigint:true});
  if (!base.isDirectory()) throw failure('manual');
  const file=path.join(directory,name+'.'+sha256+'.part');
  const checkDirectory=async()=>{
    await validateCache?.();
    const now=await fs.lstat(directory,{bigint:true});
    if (!now.isDirectory() || !sameFile(base,now)) throw failure('manual');
  };
  let saved=await regular(file).catch(error=>{if (error.code!=='ENOENT') throw error;});
  const discard=async()=>{
    if (!saved) return;
    await checkDirectory();
    if (!sameFile(saved,await regular(file))) throw failure('manual');
    await fs.unlink(file);
    saved=undefined;
  };
  if (saved && (!saved.size || saved.size>BigInt(size))) await discard();

  const timeout=AbortSignal.timeout(45*60*1000);
  let downloadedBytes=0;
  // Retry a corrupt prefix or an invalid range once as a fresh download.
  // A transport failure instead leaves the last written byte resumable.
  for (;;) {
    const idle=new AbortController();
    const transfer=AbortSignal.any([timeout,idle.signal,...(signal?[signal]:[])]);
    const watchdog=setTimeout(()=>idle.abort(),60000).unref();
    let resumedBytes=Number(saved?.size || 0);
    let received=resumedBytes;
    const report=()=>progress({received,downloadedBytes,resumedBytes});
    try {
      if (received<size) {
        const response=await openAsset(fetchImpl,target,transfer,received);
        const reader=response.body.getReader();
        const cancel=()=>reader.cancel().catch(()=>{});
        transfer.addEventListener('abort',cancel,{once:true});
        try {
          checkResponse(response,received,size);
          // A server can ignore Range and send the entire asset instead.
          if (response.status===200 && received) {
            await discard();
            received=resumedBytes=0;
          }
          await checkDirectory();
          const output=await fs.open(file,saved ? constants.O_WRONLY|constants.O_APPEND|noFollow : 'wx',0o600);
          try {
            const opened=await output.stat({bigint:true});
            if (!opened.isFile() || opened.nlink!==1n || opened.size!==BigInt(received) ||
                (saved && !sameFile(saved,opened))) throw failure('manual');
            saved=opened;
            if (resumedBytes) report();
            for (;;) {
              transfer.throwIfAborted();
              const {done,value}=await reader.read().catch(()=>{throw failure('offline');});
              transfer.throwIfAborted();
              if (done) break;
              watchdog.refresh();
              downloadedBytes+=value.byteLength;
              if (received+value.byteLength>size) {
                report(); // Include the failed attempt in fallback traffic.
                throw failure('integrity');
              }
              await output.writeFile(value);
              received+=value.byteLength;
              report();
            }
          } finally {await output.close();}
        } finally {
          transfer.removeEventListener('abort',cancel);
          await cancel();
        }
        if (received!==size) throw failure('integrity');
      } else report();
      clearTimeout(watchdog);
      await checkDirectory();
      verifying();
      await verifyFile(file,target,transfer);
      transfer.throwIfAborted();
      await checkDirectory();
      return file;
    } catch (error) {
      if (error.code==='integrity' || !received) await discard();
      signal?.throwIfAborted();
      if (transfer.aborted) throw failure('offline');
      if (error.code!=='integrity' || !resumedBytes) throw error;
    } finally {clearTimeout(watchdog);}
  }
}

module.exports={transferFile,verifyFile,failure};

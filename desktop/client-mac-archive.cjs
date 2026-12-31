'use strict';

// Read .asar entries as files even when called by Electron's main process.
const fs = (process.versions.electron ? require('original-fs') : require('node:fs')).promises;
const {constants} = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {promisify} = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const {failure,verifyFile} = require('./client-transfer.cjs');
const {maxBytes} = require('./client-delta.cjs');

function requireValid(ok,code='integrity') {
  if (!ok) throw failure(code);
}

// Await actual process exit, including after cancellation, before detaching
// a volume or removing files used by zip. Do not inherit ZIPOPT or user PATH.
async function run(tool,args,{cwd='/',input,signal,env}={}) {
  signal?.throwIfAborted();
  const job=exec(tool,args,{cwd,timeout:240000,killSignal:'SIGKILL',
    env:env || {PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C',HOME:os.homedir()}});
  const stop=()=>job.child.kill('SIGKILL');
  signal?.addEventListener('abort',stop,{once:true});
  let writeError;
  job.child.stdin?.on('error',error=>{writeError=error;});
  job.child.stdin?.end(input);
  try {
    const result=await job;
    if (writeError) throw writeError;
    return result;
  } catch (error) {
    if ((tool==='/usr/bin/zip' && [10,14,15].includes(error.code)) ||
        /no space left|quota exceeded/i.test(error.stderr))
      throw failure('disk');
    throw error;
  } finally {signal?.removeEventListener('abort',stop);}
}

// The order, relative names, timezone and compression settings are part of
// the cached base's byte identity. Include directories and framework links.
async function archive(app,zip,signal,command) {
  requireValid(path.isAbsolute(app) && path.basename(app)==='CogniX.app' && (await fs.lstat(app)).isDirectory());
  const root=await fs.realpath(app);
  const cwd=path.dirname(root);
  const names=[];
  let total=0;
  async function visit(name) {
    signal?.throwIfAborted();
    requireValid(!/[\\:\x00-\x1f\x7f]/.test(name) && Buffer.byteLength(name)<=1024 &&
      name.split('/').length<=64 && names.length<40000);
    const file=path.join(cwd,name);
    const stat=await fs.lstat(file);
    if (!stat.isDirectory()) {
      total+=stat.size;
      requireValid(stat.size<=maxBytes && total<=2*maxBytes);
    }
    names.push(name);
    if (stat.isSymbolicLink()) {
      const target=await fs.readlink(file);
      requireValid(!path.isAbsolute(target) && path.resolve(path.dirname(file),target).startsWith(root+path.sep) &&
        (await fs.realpath(file)).startsWith(root+path.sep));
    } else if (stat.isDirectory()) {
      for (const child of (await fs.readdir(file)).sort()) await visit(name+'/'+child);
    } else requireValid(stat.isFile());
  }
  await visit('CogniX.app');
  await command('/usr/bin/zip',['-q','-X','-y','-6',zip,'-@'],{
    cwd,signal,input:names.join('\n')+'\n',env:{PATH:'/usr/bin:/bin',TZ:'UTC',LC_ALL:'C'},
  });
}

async function fromImage({dmg,dmgSha256,arch,version,signal},scratch,zip,command) {
  requireValid(['arm64','x64'].includes(arch) && version && require('./maintenance.cjs').version(version)===version &&
    path.isAbsolute(dmg) && typeof dmgSha256==='string' && /^[a-f0-9]{64}$/.test(dmgSha256));
  const stat=await fs.lstat(dmg);
  requireValid(stat.isFile() && stat.nlink===1,'manual');
  requireValid(stat.size>0 && stat.size<=maxBytes);
  // Never mount a user-writable cache path. Authenticate the private copy
  // before hdiutil sees it, independently of the ad-hoc bundle signature.
  const image=path.join(scratch,'base.dmg');
  await fs.copyFile(dmg,image,constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  await verifyFile(image,{size:stat.size,sha256:dmgSha256},signal);
  signal?.throwIfAborted();
  const volume=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-base-mount-'));
  try {
    // Finish attach before handling cancellation, so detach always runs.
    await command('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-noautoopen','-mountpoint',volume,image]);
    try {
      signal?.throwIfAborted();
      const app=path.join(await fs.realpath(volume),'CogniX.app');
      requireValid((await fs.lstat(app)).isDirectory());
      await require('./client-update-macos.cjs').checkApp(app,version,arch,(tool,args)=>command(tool,args,{signal}));
      await archive(app,zip,signal,command);
    } finally {await command('/usr/bin/hdiutil',['detach',volume]);}
  } finally {
    // This path is deliberately outside scratch. Never traverse a busy mount.
    await fs.rmdir(volume).catch(()=>{});
  }
}

async function build(options,system,migrate) {
  const {output,signal,validateCache}=options;
  const command=system.run || run;
  signal?.throwIfAborted();
  requireValid((system.platform || process.platform)==='darwin' && path.isAbsolute(output),'manual');
  const parent=path.dirname(output);
  await validateCache?.();
  const root=await fs.realpath(parent);
  const before=await fs.lstat(parent,{bigint:true});
  requireValid(before.isDirectory(),'manual');
  const destination=path.join(root,path.basename(output));
  const exists=await fs.lstat(destination).catch(error=>{
    if (error.code!=='ENOENT') throw error;
  });
  if (exists) throw failure('EEXIST');
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-mac-archive-'));
  try {
    const zip=path.join(scratch,'base.zip');
    try {
      if (migrate) await fromImage(options,scratch,zip,command);
      else await archive(options.app,zip,signal,command);
      const stat=await fs.lstat(zip);
      requireValid(stat.isFile() && stat.nlink===1 && stat.size>0 && stat.size<=maxBytes);
    } catch (error) {
      signal?.throwIfAborted();
      if (['ENOSPC','EDQUOT','EROFS','disk','manual'].includes(error.code)) throw error;
      if (migrate) throw failure('integrity');
      throw error;
    }
    await validateCache?.();
    const after=await fs.lstat(parent,{bigint:true}).catch(()=>null);
    requireValid(after?.isDirectory() && before.dev===after.dev && before.ino===after.ino &&
      await fs.realpath(parent).catch(()=>null)===root,'manual');
    signal?.throwIfAborted();
    // No in-place zip updates. Publish only after a successful detach, and
    // never replace a pre-existing file or symlink in the caller's cache.
    await fs.copyFile(zip,destination,constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    return output;
  } finally {await fs.rm(scratch,{force:true,recursive:true});}
}

const createMacZip=(options,system={})=>build(options,system,false);
const migrateMacBase=(options,system={})=>build(options,system,true);
module.exports={createMacZip,migrateMacBase};

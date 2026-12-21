'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const {constants,createWriteStream} = require('node:fs');
const {pipeline} = require('node:stream/promises');
const {fork} = require('node:child_process');
const {once} = require('node:events');
const {openPromise} = require('yauzl');
const {compare,version:parseVersion} = require('./maintenance.cjs');
const {slots,detectWindowsInstall,powershell,digest,identity,validateRoot,treeDigest} = require('./client-update-windows-worker.cjs');

function check(condition) {
  if (!condition) throw Object.assign(new Error('无法安全更新当前 Windows 客户端，请手动下载对应版本。'),{code:'MANUAL_UPDATE'});
}

function contains(parent,file) {
  const rel=path.relative(parent,file);
  return !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep);
}

// Strictly accept the single versioned folder produced by scripts/windows.mjs.
// Reject NTFS alternate streams, device names, ambiguous aliases and links.
function entryName(entry,version,seen) {
  const prefix='CogniX-'+version+'-win-x64/';
  const name=entry.fileName;
  const directory=name.endsWith('/');
  const type=(entry.externalFileAttributes>>>16)&0xf000;
  check(name.startsWith(prefix) && (!type || type===(directory?0x4000:0x8000)) &&
    !(entry.externalFileAttributes&0x400) && !entry.isEncrypted());
  if (name===prefix) return '';
  const relative=name.slice(prefix.length).replace(/\/$/,'');
  const parts=relative.split('/');
  check(slots.has(parts[0]) && parts.every(part=>part && !/[<>:"\\|?*~\x00-\x1f]|[. ]$/.test(part) &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part)));
  const key=relative.toLowerCase();
  check(!seen.has(key));
  seen.add(key);
  return relative;
}

async function extractPortable(file,version,next) {
  await fs.mkdir(next);
  const zip=await openPromise(file,{strictFileNames:true});
  const seen=new Set();
  let total=0;
  try {
    check(zip.entryCount>0 && zip.entryCount<=40000);
    for await (const entry of zip.eachEntry()) {
      total+=entry.uncompressedSize;
      check(total<=2*1024**3);
      const relative=entryName(entry,version,seen);
      if (!relative) continue;
      const dest=path.join(next,relative);
      check(contains(next,dest));
      if (entry.fileName.endsWith('/')) await fs.mkdir(dest,{recursive:true});
      else {
        await fs.mkdir(path.dirname(dest),{recursive:true});
        await pipeline(await zip.openReadStreamPromise(entry),createWriteStream(dest,{flags:'wx'}));
      }
    }
  } finally {zip.close();}
  await validateRoot(next,version);
  return treeDigest(next);
}

async function verifyInstaller(file,version) {
  const identity=await powershell(
    '$v=[Diagnostics.FileVersionInfo]::GetVersionInfo($env:COGNIX_SETUP_FILE); $v.ProductName.Trim()+" "+$v.ProductVersion.Trim()',
    {COGNIX_SETUP_FILE:file});
  check(identity==='CogniX '+version);
}

const helperPrefix='.windows-helper-';

async function cleanupWindowsHelper({userData}) {
  const base=path.join(userData,'client-updates');
  if (!(await fs.lstat(base)).isDirectory()) return;
  for (const name of await fs.readdir(base)) {
    if (!/^\.windows-helper-[a-zA-Z0-9]{6}$/.test(name)) continue;
    const dir=path.join(base,name);
    try {
      if (!(await fs.lstat(dir)).isDirectory()) continue;
      const pid=Number(await fs.readFile(path.join(dir,'owner'),'utf8'));
      if (!Number.isSafeInteger(pid) || pid<=0) continue;
      try { process.kill(pid,0);continue; }
      catch (error) { if (error.code!=='ESRCH') continue; }
      for (const file of ['node.exe','worker.cjs','owner']) await fs.unlink(path.join(dir,file));
      await fs.rmdir(dir);
    } catch { /* Locked worker or incomplete preparation: never remove unrelated files. */ }
  }
}

async function arm(plan,dir) {
  const env={...process.env};
  for (const key of Object.keys(env)) if (/^(?:NODE_OPTIONS|ELECTRON_RUN_AS_NODE|NODE_PATH)$/i.test(key)) delete env[key];
  const child=fork(path.join(dir,'worker.cjs'),['--windows-update'],{
    cwd:dir,execPath:path.join(dir,'node.exe'),execArgv:[],env,detached:true,windowsHide:true,
    stdio:['ignore','ignore','ignore','ipc'],
  });
  try {
    const signal=AbortSignal.timeout(15000);
    const ready=once(child,'message',{signal});
    const earlyExit=once(child,'exit',{signal}).then(()=>[]);
    child.send(plan);
    const [message]=await Promise.race([ready,earlyExit]);
    check(message==='armed');
    await fs.writeFile(path.join(dir,'owner'),String(child.pid));
    child.disconnect();
    child.unref();
    return child;
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function prepareWindowsUpdate(options,system={}) {
  const {version,currentVersion,kind,file,sha256,readyFile,exePath,userData}=options;
  check(process.platform==='win32' && process.arch==='x64' && ['installer','portable'].includes(kind));
  check(parseVersion(version)===version && parseVersion(currentVersion)===currentVersion &&
    version && currentVersion && compare(version,currentVersion)==='newer');
  const expected='CogniX-'+version+'-win-x64'+(kind==='installer'?'-setup.exe':'.zip');
  const base=path.join(userData,'client-updates');
  check(path.isAbsolute(exePath) && path.basename(exePath)==='CogniX.exe' && path.isAbsolute(file) &&
    path.isAbsolute(userData) && path.basename(file)===expected && /^[a-f0-9]{64}$/.test(sha256) &&
    readyFile===path.join(base,'boot-'+version+'.ok'));
  const root=await fs.realpath(path.dirname(exePath));
  check(root!==path.parse(root).root && !root.startsWith('\\\\') && !contains(root,await fs.realpath(userData)) &&
    !contains(root,await fs.realpath(base)) && !contains(root,await fs.realpath(file)) &&
    (await fs.lstat(file)).isFile() && (await fs.lstat(base)).isDirectory());
  check(await detectWindowsInstall({exePath})===kind);
  await validateRoot(root,currentVersion);
  let stage,stageId,helper,helperId,child;
  const dispose=async()=>{
    if (child && child.exitCode===null && child.signalCode===null) {
      const done=once(child,'exit');
      child.kill();
      await done;
    }
    for (const [dir,id] of [[stage,stageId],[helper,helperId]]) {
      if (dir && id && await identity(dir).catch(()=>null)===id) await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
    }
  };
  try {
    stage=await fs.mkdtemp(path.join(root,'.cognix-update-'));
    stageId=await identity(stage);
    const plan={root,stage,rootId:await identity(root),stageId,version,currentVersion,kind,userData,readyFile,pid:process.pid,sha256,
      file:path.join(stage,expected)};
    await fs.copyFile(file,plan.file,constants.COPYFILE_EXCL);
    if (await digest(plan.file)!==sha256) throw Object.assign(new Error('Windows 更新包校验失败。'),{code:'integrity'});
    if (kind==='portable') {
      plan.imageHash=await extractPortable(plan.file,version,path.join(stage,'next'));
      await fs.unlink(plan.file);
    } else await verifyInstaller(plan.file,version);
    helper=await fs.mkdtemp(path.join(await fs.realpath(base),helperPrefix));
    helperId=await identity(helper);
    await fs.writeFile(path.join(helper,'owner'),String(process.pid),{flag:'wx'});
    await fs.copyFile(path.join(root,'resources/harnesses/node.exe'),path.join(helper,'node.exe'),constants.COPYFILE_EXCL);
    await fs.copyFile(require.resolve('./client-update-windows-worker.cjs'),path.join(helper,'worker.cjs'),constants.COPYFILE_EXCL);
    let armed=false;
    return {
      async launch() {
        check(!armed);
        armed=true;
        check(await identity(helper)===helperId);
        child=await (system.launchHelper || arm)(plan,helper);
      },
      dispose,
    };
  } catch (error) {
    await dispose().catch(()=>{});
    check(!['EACCES','EPERM','EROFS','EBUSY'].includes(error.code));
    throw error;
  }
}

module.exports={detectWindowsInstall,prepareWindowsUpdate,cleanupWindowsHelper,extractPortable,verifyInstaller};

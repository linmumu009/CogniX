'use strict';

// Copied outside the application before shutdown. Keep this worker dependency-free:
// the app, its node_modules and its bundled Node runtime are all replaced.
const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFile,spawn} = require('node:child_process');
const {promisify} = require('node:util');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');

const key = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\CogniX.Workspace.WindowsInstaller_is1';
const exe = 'CogniX.exe';
// Only these slots are owned by scripts/windows.mjs. Never swap or recursively
// delete the user's entire unzip directory (it may be a desktop or project).
const slots = new Set([
  'chrome_100_percent.pak','chrome_200_percent.pak','d3dcompiler_47.dll','dxcompiler.dll','dxil.dll',
  'CogniX_wer.dll',exe,'ffmpeg.dll','icudtl.dat','LICENSE','LICENSES.chromium.html','resources.pak',
  'snapshot_blob.bin','v8_context_snapshot.bin','version','vk_swiftshader_icd.json','vk_swiftshader.dll',
  'vulkan-1.dll','locales','tools','resources','distribution.json',
]);

async function powershell(command,env={}) {
  const program = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout} = await promisify(execFile)(program,['-NoProfile','-NonInteractive','-Command',
    '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ErrorActionPreference="Stop"; '+command],
  {env:{...process.env,...env},encoding:'utf8',timeout:15000,windowsHide:true});
  return stdout.trim();
}

async function registration() {
  return powershell("if (Test-Path -LiteralPath '"+key+"') { (Get-ItemProperty -LiteralPath '"+key+"' -Name InstallLocation).InstallLocation }");
}

async function detectWindowsInstall({exePath,readRegistry=registration}) {
  const installed = await readRegistry();
  const resolve = p=>fs.realpath(p).catch(error=>{
    if (error.code==='ENOENT') return path.resolve(p);
    throw error;
  });
  const directory=await resolve(path.dirname(exePath));
  if (installed && !path.relative(await resolve(installed),directory)) return 'installer';
  // A missing/stale registration must never convert an installed copy into a
  // portable one. Windows Setup can repair the registration manually.
  if ((await fs.readdir(directory)).some(n=>/^unins\d+\.(exe|dat)$/i.test(n)))
    throw Object.assign(new Error('无法确认 Windows 安装信息，请手动更新。'),{code:'MANUAL_UPDATE'});
  return 'portable';
}

async function digest(file) {
  const info = await fs.lstat(file);
  if (!info.isFile()) throw new Error('Expected a regular file.');
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(file)) sha.update(chunk);
  return sha.digest('hex');
}

async function identity(dir) {
  const info=await fs.lstat(dir,{bigint:true});
  if (!info.isDirectory() || await fs.realpath(dir)!==dir) throw new Error('Unexpected install directory.');
  return info.dev+':'+info.ino;
}

async function assertLocation({stage,root,stageId,rootId}) {
  if (path.dirname(stage)!==root || !/^\.cognix-update-[a-zA-Z0-9]{6}$/.test(path.basename(stage)) ||
      await identity(root)!==rootId || await identity(stage)!==stageId)
    throw new Error('Installation location changed.');
}

async function validateRoot(root,version) {
  const json = async name=>JSON.parse(await fs.readFile(path.join(root,name),'utf8'));
  const dist = await json('distribution.json');
  const app = await json('resources/app/package.json');
  if (dist.product!=='CogniX' || dist.platform!=='win32-x64' || dist.version!==version ||
      app.name!=='cognix' || app.productName!=='CogniX' || app.version!==version || app.main!=='desktop/main.cjs')
    throw new Error('Unexpected CogniX distribution.');
  for (const name of [exe,'resources/app/desktop/main.cjs','resources/bin/cognix-bridge.exe','resources/harnesses/node.exe']) {
    const info = await fs.lstat(path.join(root,name));
    if (!info.isFile() || !info.size) throw new Error('Missing application files.');
  }
}

// Keep the approved ZIP extraction bound to the exact path / content set
// checked before shutdown. A reparse point must never enter either image.
async function treeDigest(directory) {
  const hash = createHash('sha256');
  async function visit(parent) {
    const dir=path.join(directory,parent);
    for (const name of (await fs.readdir(dir)).sort()) {
      const filename=path.join(dir,name);
      const relative=path.join(parent,name);
      const info=await fs.lstat(filename);
      if (!parent && !slots.has(name)) throw new Error('Unexpected file in staging.');
      if (info.isDirectory()) {
        hash.update(JSON.stringify([relative,null]));
        await visit(relative);
      }
      else hash.update(JSON.stringify([relative,await digest(filename)]));
    }
  }
  await visit('');
  return hash.digest('hex');
}

function alive(pid) {
  try { process.kill(pid,0);return true; }
  catch (error) { if (error.code==='ESRCH') return false; throw error; }
}

async function waitForExit(pid,limit=120000) {
  const end=Date.now()+limit;
  while (alive(pid)) {
    if (Date.now()>=end) throw new Error('CogniX is still running.');
    await delay(200);
  }
}

async function rename(from,to) {
  // Electron child processes and antivirus can hold short-lived file handles.
  for (let attempt=0;;attempt++) {
    try { await fs.rename(from,to);return; }
    catch (error) {
      if (attempt>=20 || !['EPERM','EBUSY','EACCES'].includes(error.code)) throw error;
      await delay(250);
    }
  }
}

async function install(plan) {
  const child=spawn(plan.file,['/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/NOCLOSEAPPLICATIONS',
    '/NORESTARTAPPLICATIONS','/DIR='+plan.root],{windowsHide:true,stdio:'ignore'});
  const [code]=await once(child,'exit');
  if (code!==0) throw new Error('Windows installer failed.');
}

// Inno keeps its own uninstall log beside the payload. Keep that log in place
// for an upgrade, but snapshot it first in case the new executable won't boot.
async function restoreRegistration(plan) {
  if (await detectWindowsInstall({exePath:path.join(plan.root,exe)})!=='installer') return;
  await powershell("$k='"+key+"'; if ((Get-ItemProperty -LiteralPath $k).DisplayVersion -eq $env:COGNIX_NEW) { "+
    "Set-ItemProperty -LiteralPath $k -Name DisplayVersion -Value $env:COGNIX_OLD }",
    {COGNIX_NEW:plan.version,COGNIX_OLD:plan.currentVersion});
}

async function openApp({root,userData}) {
  const child=spawn(path.join(root,exe),['--user-data-dir='+userData,'--cognix-start'],
    {cwd:root,detached:true,stdio:'ignore',windowsHide:false});
  await once(child,'spawn');
  child.unref();
  return child.pid;
}

async function bootStatus({version,readyFile},pid,limit=120000) {
  const end=Date.now()+limit;
  while (alive(pid)) {
    const value = await fs.readFile(readyFile,'utf8').catch(()=>null);
    if (value?.trim()===version) return 'ready';
    if (Date.now()>=end) return 'running';
    await delay(300);
  }
  return 'exited';
}

async function report({version,userData}) {
  const file=path.join(userData,'client-updates','recovery.json');
  await fs.writeFile(file,JSON.stringify({version,reason:'install'}),{flag:'wx'});
}

// Unmanaged data can be nested inside a previously extracted folder. Keep
// unmatched entries in a separate directory rather than deleting them or
// silently reactivating obsolete program files in the newly installed app.
async function preserveExtras(root,backup) {
  let saved;
  async function visit(parent) {
    for (const entry of await fs.readdir(path.join(backup,parent),{withFileTypes:true})) {
      const name=path.join(parent,entry.name);
      const other=await fs.lstat(path.join(root,name)).catch(error=>{
        if (error.code!=='ENOENT') throw error;
      });
      if (entry.isFile() && other?.isFile()) continue;
      if (entry.isDirectory() && other?.isDirectory()) {
        await visit(name);
        continue;
      }
      saved??=await fs.mkdtemp(path.join(root,'.cognix-preserved-'));
      await fs.mkdir(path.join(saved,parent),{recursive:true});
      await rename(path.join(backup,name),path.join(saved,name));
    }
  }
  await visit('');
}

async function applyUpdate(plan,ops={}) {
  const {root,stage,file,currentVersion,version,kind,sha256}=plan;
  const original=path.join(stage,'original');
  const next=path.join(stage,'next');
  const open=ops.open || openApp;
  const moved=[];
  const uninstallers=[];
  let replacing=false, running=false;
  try {
    await assertLocation(plan);
    if (await (ops.detect || detectWindowsInstall)({exePath:path.join(root,exe)})!==kind)
      throw new Error('Installation location changed.');
    await validateRoot(root,currentVersion);
    if (kind==='portable') {
      if (!(await fs.lstat(next)).isDirectory() || await treeDigest(next)!==plan.imageHash)
        throw new Error('Extracted image changed.');
    } else if (await digest(file)!==sha256) throw new Error('Installer changed.');
    await fs.mkdir(original);
    for (const name of await fs.readdir(root)) {
      if (kind==='installer' && /^unins\d+\.(exe|dat|msg)$/i.test(name)) {
        if (!(await fs.lstat(path.join(root,name))).isFile()) throw new Error('Invalid uninstaller.');
        await fs.copyFile(path.join(root,name),path.join(original,name));
        uninstallers.push(name);
      }
      if (!slots.has(name)) continue;
      await rename(path.join(root,name),path.join(original,name));
      moved.push(name);
    }
    replacing=true;
    if (kind==='installer') await (ops.install || install)(plan);
    else for (const name of await fs.readdir(next)) await rename(path.join(next,name),path.join(root,name));
    await validateRoot(root,version);
    const pid=await open(plan);
    running=true;
    const state=await (ops.bootStatus || bootStatus)(plan,pid);
    if (state==='ready') {
      // If the cleanup cannot prove ownership, leave the backup intact.
      await assertLocation(plan).then(()=>preserveExtras(root,original))
        .then(()=>fs.rm(stage,{recursive:true,force:true,maxRetries:3})).catch(()=>{});
      return;
    }
    running=state!=='exited';
    throw new Error('New version did not confirm startup.');
  } catch (error) {
    await report(plan).catch(()=>{});
    if (running) throw error; // No forced exits, no replacement under a live process.
    await assertLocation(plan);
    if (replacing) {
      const failed=path.join(stage,'failed');
      await fs.mkdir(failed);
      for (const name of await fs.readdir(root)) {
        if (slots.has(name) || uninstallers.includes(name)) await rename(path.join(root,name),path.join(failed,name));
      }
      for (const name of uninstallers) await rename(path.join(original,name),path.join(root,name));
      if (kind==='installer') await (ops.restoreRegistration || restoreRegistration)(plan).catch(()=>{});
    }
    for (const name of moved) await rename(path.join(original,name),path.join(root,name));
    await validateRoot(root,currentVersion);
    await open(plan);
    if (replacing) await preserveExtras(root,path.join(stage,'failed'));
    await fs.rm(stage,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
    throw error;
  }
}

if (require.main===module && process.argv[2]==='--windows-update' && process.send && process.platform==='win32') {
  // Electron's fork() injects this after the parent sanitizes its environment.
  // Never pass Node mode to the replacement app or the restored app.
  delete process.env.ELECTRON_RUN_AS_NODE;
  process.once('message',async plan=>{
    process.send('armed');
    try { await waitForExit(plan.pid); }
    catch {
      await report(plan).catch(()=>{});
      process.exitCode=1;
      return;
    }
    await applyUpdate(plan).catch(()=>{process.exitCode=1;});
  });
}

module.exports={slots,detectWindowsInstall,powershell,digest,identity,validateRoot,treeDigest,waitForExit,applyUpdate};

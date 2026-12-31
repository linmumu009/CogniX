'use strict';

// The archive is authenticated by the release digest, not by today's ad-hoc
// signature. Never remove quarantine, elevate privileges or modify user data.
const {promises:fs,createReadStream,constants}=process.versions.electron?require('original-fs'):require('node:fs');
const {createHash} = require('node:crypto');
const {spawn,execFile,fork} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');
const {promisify} = require('node:util');
const path = require('node:path');
const os = require('node:os');

const exec = promisify(execFile);
const executable = app => path.join(app,'Contents','MacOS','CogniX');
const resources = app => path.join(app,'Contents','Resources');
const manual = cause => Object.assign(new Error(
  '无法安全替换当前应用。请退出 CogniX，打开与本机芯片匹配的官方 DMG，将 CogniX 拖到「应用程序」完成升级。',{cause}),
  {code:'MANUAL_UPDATE'});

function requireValid(condition) {
  if (!condition) throw manual();
}

async function hash(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

async function identity(folder) {
  const stat = await fs.lstat(folder);
  requireValid(stat.isDirectory() && !stat.isSymbolicLink() && await fs.realpath(folder) === folder);
  if (process.platform === 'darwin') requireValid(stat.uid === process.getuid());
  return stat.dev+':'+stat.ino;
}

// Both builds use thin 64-bit Electron executables. Read the CPU type without
// depending on Xcode's lipo, which need not be installed on end-user Macs.
async function checkCPU(file,arch) {
  const handle = await fs.open(file,'r');
  try {
    const head = Buffer.alloc(8);
    const {bytesRead} = await handle.read(head);
    requireValid(bytesRead === 8 && head.readUInt32LE(0) === 0xfeedfacf &&
      head.readUInt32LE(4) === (arch === 'arm64' ? 0x0100000c : 0x01000007));
  } finally {await handle.close();}
}

async function run(tool,args) {
  return exec(tool,args,{cwd:'/',timeout:120000,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C',HOME:os.homedir()}});
}

async function checkApp(app,version,arch,command=run) {
  requireValid((await fs.lstat(app)).isDirectory() && ['arm64','x64'].includes(arch));
  app=await fs.realpath(app);
  const root = resources(app);
  requireValid(await fs.realpath(executable(app)) === executable(app));
  await checkCPU(executable(app),arch);
  const meta = JSON.parse(await fs.readFile(path.join(root,'distribution.json'),'utf8'));
  const pkg = JSON.parse(await fs.readFile(path.join(root,'app','package.json'),'utf8'));
  requireValid(meta.product === 'CogniX' && meta.platform === 'darwin-'+arch && meta.version === version &&
    pkg.name === 'cognix' && pkg.productName === 'CogniX' && pkg.version === version && pkg.main === 'desktop/main.cjs');
  for (const relative of ['app/desktop/main.cjs','bin/cognix-bridge','harnesses/node']) {
    const stat = await fs.lstat(path.join(root,relative));
    requireValid(stat.isFile() && stat.size > 0);
  }
  const {stdout} = await command('/usr/bin/plutil',['-convert','json','-o','-',path.join(app,'Contents','Info.plist')]);
  const plist = JSON.parse(stdout);
  requireValid(plist.CFBundleIdentifier === 'com.cognix.workspace' && plist.CFBundleExecutable === 'CogniX' &&
    plist.CFBundleVersion === version && plist.CFBundleShortVersionString === version);
  await command('/usr/bin/codesign',['--verify','--deep','--strict',app]);
  const {stderr} = await command('/usr/bin/codesign',['--display','--verbose=4',app]);
  const team = /^TeamIdentifier=(.+)$/m.exec(stderr)?.[1];
  const codeHash = /^CDHash=([a-f0-9]{40})$/mi.exec(stderr)?.[1];
  requireValid(codeHash && team && (team !== 'not set' || /Signature=adhoc|\(adhoc\)/.test(stderr)));
  return {team,codeHash};
}

async function stagePackage(file,sha256,stage,command) {
  const ext=path.extname(file);
  const image = path.join(stage,'release'+ext);
  // A private copy pins the bytes we hash even if the download cache is cleared.
  const stat=await fs.lstat(file);
  requireValid(stat.isFile() && stat.size>0 && stat.size<=1024**3 && stat.nlink===1);
  await fs.copyFile(file,image,constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  requireValid(await hash(image) === sha256);
  if (ext==='.zip') {
    await require('./client-mac-extract.cjs').extractBundle(image,stage);
    await fs.unlink(image);
    return;
  }
  requireValid(ext==='.dmg');
  const volume = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-mount-'));
  try {
    await command('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-noautoopen','-mountpoint',volume,image]);
    try {
      const source = path.join(volume,'CogniX.app');
      requireValid((await fs.lstat(source)).isDirectory());
      await command('/usr/bin/ditto',[source,path.join(stage,'CogniX.app')]);
    } finally {await command('/usr/bin/hdiutil',['detach',volume]);}
  } finally {
    // Never recursively remove a mount point, even if detaching failed.
    await fs.rmdir(volume).catch(()=>{});
  }
  await fs.unlink(image);
}

async function checkLinks(next) {
  for (const item of await fs.readdir(next,{recursive:true,withFileTypes:true})) {
    if (!item.isSymbolicLink()) continue;
    const link = path.join(item.parentPath,item.name);
    requireValid(!path.isAbsolute(await fs.readlink(link)) && (await fs.realpath(link)).startsWith(next+path.sep));
  }
}

// The comparison workflow checks a freshly restored ZIP without a running
// copy to replace. Production additionally verifies both teams and the handoff.
async function extractMacZip({file,sha256,stage,version,arch}) {
  requireValid(path.extname(file)==='.zip' && (await fs.lstat(stage)).isDirectory());
  stage=await fs.realpath(stage);
  await identity(stage);
  await stagePackage(file,sha256,stage,run);
  const next=path.join(stage,'CogniX.app');
  await checkLinks(next);
  await checkApp(next,version,arch);
  return next;
}

async function verifyStage(plan,command) {
  const {app,stage,version,currentVersion,arch} = plan;
  const next = path.join(stage,'CogniX.app');
  requireValid(await identity(app) === plan.original && await identity(stage) === plan.stageId &&
    await identity(next) === plan.nextId);
  await checkLinks(next);
  const original = await checkApp(app,currentVersion,arch,command);
  const candidate = await checkApp(next,version,arch,command);
  requireValid(original.team === 'not set' || candidate.team === original.team);
  return candidate.codeHash;
}

async function removeStage(plan) {
  if (await identity(plan.stage) === plan.stageId) await fs.rm(plan.stage,{recursive:true,force:true});
}

async function launchHelper(plan) {
  // Start the signed Node runtime while the old bundle is still in place.
  // A handshake ensures the helper itself loaded before the main process quits.
  const env = {...process.env};
  for (const key of ['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE','ELECTRON_NO_ASAR']) delete env[key];
  const helper = fork(__filename,['--mac-update'],{
    execPath:path.join(resources(plan.app),'harnesses','node'),execArgv:[],
    cwd:'/',detached:true,stdio:['ignore','ignore','ignore','ipc'],env,
  });
  try {
    const [message] = await once(helper,'message',{signal:AbortSignal.timeout(15000)});
    requireValid(message === 'ready');
    await new Promise((resolve,reject)=>helper.send(plan,err=>err ? reject(err) : resolve()));
    return helper;
  } finally {
    if (helper.connected) helper.disconnect();
    helper.unref();
  }
}

async function prepareMacUpdate(options,system={}) {
  const {file,version,currentVersion,exePath,userData,arch,readyFile} = options;
  const command = system.run || run;
  let plan;
  try {
    const {version:parseVersion,compare} = require('./maintenance.cjs');
    const {sha256} = options;
    requireValid((system.platform || process.platform) === 'darwin' && ['arm64','x64'].includes(arch) &&
      parseVersion(version)===version && parseVersion(currentVersion)===currentVersion && version && currentVersion &&
      compare(version,currentVersion)==='newer' && /^[\da-f]{64}$/.test(sha256));
    const app = path.resolve(exePath,'../../..');
    const stem='CogniX-'+version+'-macos-'+arch;
    requireValid(path.basename(app) === 'CogniX.app' && executable(app) === exePath &&
      !app.startsWith('/Volumes/') && !app.includes('/AppTranslocation/') &&
      path.isAbsolute(userData) && readyFile === path.join(userData,'client-updates','boot-'+version+'.ok') &&
      path.isAbsolute(file) && [stem+'.dmg',stem+'.zip'].includes(path.basename(file)) &&
      (await fs.lstat(file)).isFile() && (await fs.lstat(path.dirname(readyFile))).isDirectory());
    for (const location of [userData,path.dirname(readyFile),file]) {
      const real = await fs.realpath(location);
      requireValid(real !== app && !real.startsWith(app+path.sep));
    }
    const original = await identity(app);
    const stage = await fs.mkdtemp(path.join(path.dirname(app),'.cognix-update-'));
    plan={app,original,stage,stageId:await identity(stage),version,currentVersion,userData,arch,readyFile,pid:process.pid};
    await stagePackage(file,sha256,stage,command);
    plan.nextId=await identity(path.join(stage,'CogniX.app'));
    plan.codeHash=await verifyStage(plan,command);
    let helper,handedOff=false;
    return {
      async launch() {
        requireValid(!handedOff);
        handedOff=true;
        try {helper=await (system.launchHelper || launchHelper)(plan);}
        catch (cause) {handedOff=false;throw manual(cause);}
      },
      async dispose() {
        if (handedOff && !helper) return;
        handedOff=true;
        // Quit was vetoed. Revoke this handoff before a later ordinary exit.
        if (helper && helper.exitCode === null && helper.signalCode === null) {
          const stopped = once(helper,'exit');
          helper.kill();
          await stopped;
        }
        helper=null;
        await removeStage(plan);
      },
    };
  } catch (cause) {
    if (plan) await removeStage(plan).catch(()=>{});
    throw manual(cause);
  }
}

async function waitForExit(pid) {
  for (let i=0;i<480;i++) {
    try {process.kill(pid,0);}
    catch (error) {return error.code === 'ESRCH';}
    await delay(250);
  }
  return false;
}

async function startApp(plan,watch) {
  const child = spawn(executable(plan.app),['--user-data-dir='+plan.userData],{
    cwd:'/',detached:true,stdio:'ignore',
  });
  await once(child,'spawn');
  child.unref();
  if (!watch) return;
  for (let i=0;i<240;i++) {
    const marker = await fs.readFile(plan.readyFile,'utf8').catch(()=>'');
    if (marker.trim() === plan.version) return 'ready';
    if (child.exitCode !== null || child.signalCode !== null) return 'exited';
    await delay(500);
  }
  // Unknown health is not permission to replace a running app.
  return 'pending';
}

async function applyMacUpdate(plan,system={}) {
  const {stage,app,pid,readyFile,version} = plan;
  const start = system.startApp || startApp;
  const backup = path.join(stage,'previous.app');
  const next = path.join(stage,'CogniX.app');
  if (!await (system.waitForExit || waitForExit)(pid)) {
    await removeStage(plan);
    return;
  }
  let moved=false,installed=false;
  try {
    requireValid(await verifyStage(plan,system.run || run) === plan.codeHash);
    await fs.rename(app,backup);
    moved=true;
    await fs.rename(next,app);
    installed=true;
    const state = await start(plan,true);
    if (state === 'pending') return;
    requireValid(state === 'ready');
  } catch {
    await fs.writeFile(path.join(path.dirname(readyFile),'recovery.json'),
      JSON.stringify({version,reason:'install'}),{flag:'wx',mode:0o600}).catch(()=>{});
    // A failed rollback must leave the original bundle in the private staging
    // directory. Never remove an unrelated bundle that appeared in its place.
    if (moved) {
      requireValid(await identity(stage) === plan.stageId && await identity(backup) === plan.original);
      if (installed) {
        requireValid(await identity(app) === plan.nextId);
        await fs.rename(app,next);
      }
      await fs.rename(backup,app);
    }
    if (await identity(app) === plan.original) await start(plan,false);
  }
  await removeStage(plan);
}

if (require.main === module && process.argv[2] === '--mac-update' && process.send && process.platform === 'darwin') {
  // Electron's fork() injects this after the parent sanitizes its environment.
  // Never pass Node mode to the replacement app or the restored app.
  delete process.env.ELECTRON_RUN_AS_NODE;
  process.once('message',plan=>{applyMacUpdate(plan).catch(()=>{process.exitCode=1;});});
  process.send('ready');
}

module.exports = {prepareMacUpdate,applyMacUpdate,extractMacZip,checkApp};

'use strict';

// Only for disposable GitHub-hosted VMs. Uses immutable, already published
// inputs. The old releases predate the boot marker, so simulate that signal
// and exercise both outcomes against actual files and Windows registration.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const {promisify} = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const {downloadAsset,suffixes} = require('../desktop/client-release.cjs');
const {repository} = require('../desktop/maintenance.cjs');
const kind = process.argv[2];
const mac = process.platform === 'darwin';
const currentVersion='0.44.0', version='0.45.0';
const pinned = {
  installer:[[182116591,'206c7b60e3dcbcee9c1225d22e95906890586e5c04751570baa59a2e52a48f2c'],
    [182142883,'d711e37437f34c715efda2f62f0cd9504ea58fbfc03758b2cb64594104a3822b']],
  portable:[[205383301,'d27f38ae4e24248f8e44441a1dd0c5d9f239b2b731b8a0fc26a222a55a83f9ae'],
    [205415567,'f915a0d33ae4275849d1f3fe37e5042a937bb026f51df9bcc6899530cdf7586f']],
  arm64:[[196814036,'0e90963bb221a83a55b350e23dd9db3c2d917067ebc7f97d8d998dbb021a8e6c'],
    [199352316,'87ba797c6995afce6709bc222379271e3ef2eed231ced4efc7eb3b32d9193ce1']],
  x64:[[205963021,'a866d8139f848fab1354bb52d82bff2e33c088cea53b5286eb563bd50d32045d'],
    [206541033,'ffe7f0a573ccf97902636dbc83a85efe4e44916eca1903d267a1eca02910050a']],
};

async function asset(directory,v,index) {
  const [size,sha256]=pinned[kind][index];
  const name='CogniX-'+v+'-'+suffixes[kind];
  const url=repository+'/releases/download/v'+v+'/'+name;
  const file=await downloadAsset({fetchImpl:fetch,directory,signal:new AbortController().signal,
    target:{size,sha256,name,url},progress:()=>{},verifying:()=>console.log('Checking',name)});
  return {file,sha256};
}

async function baseline(folder,source,root) {
  if (mac) {
    const mount=path.join(folder,'source');
    await fs.mkdir(mount);
    await exec('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-noautoopen','-mountpoint',mount,source]);
    try { await exec('/usr/bin/ditto',[path.join(mount,'CogniX.app'),root]); }
    finally { await exec('/usr/bin/hdiutil',['detach',mount]); }
  } else if (kind==='installer') {
    await exec(source,['/VERYSILENT','/NORESTART','/SUPPRESSMSGBOXES','/DIR='+root]);
  } else {
    await require('../desktop/client-update-windows.cjs').extractPortable(source,currentVersion,root);
  }
}

async function verify() {
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(process.env.GITHUB_REPOSITORY,'linmumu009/CogniX');
  assert.equal(process.env.GITHUB_EVENT_NAME,'workflow_dispatch');
  assert(mac ? ['arm64','x64'].includes(kind) && process.arch===kind :
    process.platform==='win32' && ['installer','portable'].includes(kind));
  const folder=await fs.realpath(await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,'cognix updates ')));
  const root=path.join(folder,mac?'CogniX.app':'CogniX');
  const userData=path.join(folder,'profile');
  const exePath=path.join(root,mac?'Contents/MacOS/CogniX':'CogniX.exe');
  const directory=path.join(userData,'client-updates');
  const readyFile=path.join(directory,'boot-'+version+'.ok');
  const sentinel=path.join(userData,'untouched.txt');
  const source=await asset(directory,currentVersion,0);
  const target=await asset(directory,version,1);
  await baseline(folder,source.file,root);
  await fs.writeFile(sentinel,'existing chats');
  const options={...target,currentVersion,version,userData,exePath,kind,arch:process.arch,readyFile};
  const metadata=path.join(root,mac?'Contents/Resources':'','distribution.json');
  const readVersion=async()=>JSON.parse(await fs.readFile(metadata,'utf8')).version;
  const adapter=require('../desktop/client-update-'+(mac?'macos':'windows')+'.cjs');
  const prepare=mac?adapter.prepareMacUpdate:adapter.prepareWindowsUpdate;
  const worker=mac?null:require('../desktop/client-update-windows-worker.cjs');
  for (const success of [false,true]) {
    assert.equal(await readVersion(),currentVersion);
    let plan;
    const preparation=await prepare(options,{launchHelper:async p=>{plan=p;}});
    await preparation.launch();
    assert(plan);
    const started=[];
    const open=async()=>{started.push(await readVersion());};
    const status=()=>success?'ready':'exited';
    if (mac) {
      await adapter.applyMacUpdate(plan,{waitForExit:async()=>true,startApp:async()=>{await open();return status();}});
    } else {
      const applying=worker.applyUpdate(plan,{open,bootStatus:status});
      if (success) await applying;
      else await assert.rejects(applying,/did not confirm startup/);
      await preparation.dispose();
      assert.equal(await adapter.detectWindowsInstall({exePath}),kind);
      if (kind==='installer') {
        const key='HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/CogniX.Workspace.WindowsInstaller_is1';
        assert.equal(await worker.powershell("(Get-ItemProperty -LiteralPath '"+key+"').DisplayVersion"),
          success?version:currentVersion);
      }
    }
    assert.deepEqual(started,success?[version]:[version,currentVersion]);
    assert.equal(await readVersion(),success?version:currentVersion);
    assert.equal(await fs.readFile(sentinel,'utf8'),'existing chats');
    await assert.rejects(fs.lstat(plan.stage),{code:'ENOENT'});
    if (!success) await fs.unlink(path.join(directory,'recovery.json'));
    console.log('PASS',kind,success?'upgrade':'rollback',started);
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

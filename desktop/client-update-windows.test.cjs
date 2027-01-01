'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {crc32} = require('node:zlib');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {applyUpdate,digest,identity,powershell,waitForExit} = require('./client-update-windows-worker.cjs');
const {extractPortable,detectWindowsInstall,prepareWindowsUpdate,cleanupWindowsHelper} = require('./client-update-windows.cjs');

const currentVersion='0.9.0',version='0.10.0';
const prefix='CogniX-'+version+'-win-x64/';

function distribution(v) {
  return {
    'distribution.json':JSON.stringify({product:'CogniX',platform:'win32-x64',version:v}),
    'CogniX.exe':'fake app '+v,
    'resources/app/package.json':JSON.stringify({name:'cognix',productName:'CogniX',version:v,main:'desktop/main.cjs'}),
    'resources/app/desktop/main.cjs':'fake script '+v,
    'resources/bin/cognix-bridge.exe':'fake bridge '+v,
    'resources/harnesses/node.exe':'fake Node '+v,
  };
}

// Tiny uncompressed archive for traversal, duplicate and alias checks.
function zip(parts) {
  const local=[],index=[];
  let offset=0;
  for (const [key,value] of Object.entries(parts)) {
    const name=Buffer.from(prefix+key),data=Buffer.from(value);
    const header=Buffer.alloc(30),central=Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt32LE(crc32(data),14);
    header.writeUInt32LE(data.length,18);
    header.writeUInt32LE(data.length,22);
    header.writeUInt16LE(name.length,26);
    central.writeUInt32LE(0x02014b50);
    header.copy(central,6,4,30);
    central.writeUInt32LE(offset,42);
    local.push(header,name,data);
    index.push(central,name);
    offset+=header.length+name.length+data.length;
  }
  const directory=Buffer.concat(index),end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(index.length/2,8);
  end.writeUInt16LE(index.length/2,10);
  end.writeUInt32LE(directory.length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,directory,end]);
}

async function put(root,parts) {
  for (const [name,data] of Object.entries(parts)) {
    await fs.mkdir(path.dirname(path.join(root,name)),{recursive:true});
    await fs.writeFile(path.join(root,name),data);
  }
}

async function fixture(t,kind='portable') {
  const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-windows-update-')));
  t.after(()=>fs.rm(base,{recursive:true,force:true,maxRetries:5}));
  const root=path.join(base,'安装位置 A'),userData=path.join(base,'测试档案');
  await put(root,{...distribution(currentVersion),'notes.md':'keep'});
  await put(userData,{'client-updates/settings.json':'{}','conversations.json':'prior chats'});
  const file=path.join(userData,'client-updates',prefix.slice(0,-1)+(kind==='installer'?'-setup.exe':'.zip'));
  await fs.writeFile(file,kind==='installer'?'mock Inno':zip(distribution(version)));
  const stage=await fs.mkdtemp(path.join(root,'.cognix-update-'));
  const readyFile=path.join(userData,'client-updates','boot-'+version+'.ok');
  const plan={root,userData,readyFile,stage,stageId:await identity(stage),rootId:await identity(root),
    version,currentVersion,kind,file,sha256:await digest(file),
    exePath:path.join(root,'CogniX.exe')};
  if (kind==='portable') plan.imageHash=await extractPortable(file,version,path.join(stage,'next'));
  else await put(root,{'unins000.dat':'old uninstall info'});
  const boots=[];
  const ops={
    detect:async()=>kind,
    install:async()=>put(root,{...distribution(version),'unins000.dat':'new uninstall info'}),
    restoreRegistration:async()=>{},
    bootStatus:async()=>'ready',
    open:async()=>boots.push(await fs.readFile(plan.exePath,'utf8')),
  };
  return {plan,ops,boots};
}

// Compile only the actual desktop task and icon with a disposable AppId, dummy
// files and a redirected desktop. Never install CogniX or touch the real desktop.
for (const {scenario,legacy,selection,created,remove} of [
  {scenario:'keeps the default shortcut',created:true},
  {scenario:'respects an explicit opt-out',selection:'!desktopicon',created:false},
  {scenario:'does not restore a deleted shortcut',created:true,remove:true},
  {scenario:'keeps the previous unchecked default',legacy:true,created:false},
  {scenario:'leaves a previously selected shortcut deleted',legacy:true,selection:'desktopicon',created:true,remove:true},
]) {
  test('Inno Setup silent update '+scenario,
    {skip:process.platform!=='win32' || !process.env.COGNIX_ISCC},async t=>{
      const exec=require('node:util').promisify(require('node:child_process').execFile);
      const {plan,ops}=await fixture(t,'installer');
      const {root,file}=plan, base=path.dirname(root);
      const script=await fs.readFile(path.join(__dirname,'../scripts/windows-installer.iss'),'utf8');
      const task=script.match(/^Name: "desktopicon";.*$/m)[0];
      assert.doesNotMatch(script,/^UsePreviousTasks\s*=\s*no\b/im);
      const icon=script.match(/^Name: "\{userdesktop\}\\CogniX";.*$/m)[0];
      const appId='CogniX.ShortcutTest.'+require('node:crypto').randomUUID();
      const link=path.join(root,'Desktop','CogniX.lnk');
      const run=(exe,args)=>exec(exe,args,{cwd:base,windowsHide:true,timeout:60000});
      const silent=['/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART'];
      await fs.unlink(path.join(root,'unins000.dat')); // remove the mock uninstaller record
      const source=path.join(base,'shortcut.iss');
      const template=[
        '[Setup]','AppId='+appId,'AppName='+appId,'AppVersion={#TestVersion}',
        'DefaultDirName={tmp}\\'+appId,'PrivilegesRequired=lowest','ArchitecturesInstallIn64BitMode=x64compatible',
        'CloseApplications=no','[Tasks]',task,'[Files]',
        'Source: "payload\\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs',
        '[Icons]',icon.replace('{userdesktop}','{app}\\Desktop').replace('CogniX.Workspace',appId)
      ].join('\r\n');
      async function compile(v,oldDefault=false) {
        // The previous installer offered the same task but left it unchecked.
        await fs.writeFile(source,oldDefault?template.replace('Flags: checkedonce','Flags: unchecked'):template);
        await put(path.join(base,'payload'),distribution(v));
        await run(process.env.COGNIX_ISCC,['/Q','/O'+path.dirname(file),'/F'+path.basename(file,'.exe'),'/DTestVersion='+v,source]);
      }
      await compile(currentVersion,legacy);
      const args=selection?['/MERGETASKS='+selection]:[];
      try {
        await run(file,[...silent,'/DIR='+root,...args]);
        if (!created) await assert.rejects(fs.stat(link),{code:'ENOENT'});
        else {
          const target=await powershell('$link=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TEST_LINK); '+
            '$link.TargetPath; $link.Arguments',{TEST_LINK:link});
          assert.deepEqual(target.split(/\r?\n/),[plan.exePath,'--cognix-start']);
          if (remove) await fs.unlink(link);
          else await fs.utimes(link,1000000000,1000000000); // detect replacement even with identical bytes
        }
        await compile(version);
        plan.sha256=await digest(file);
        delete ops.install; // use the real update worker and its exact silent command line
        await applyUpdate(plan,ops);
        if (created && !remove) assert.equal((await fs.stat(link)).mtimeMs,1000000000000);
        else await assert.rejects(fs.stat(link),{code:'ENOENT'});
      } finally {
        const uninstall=path.join(root,'unins000.exe');
        if (await fs.stat(uninstall).catch(()=>null)) await run(uninstall,silent);
      }
      await assert.rejects(fs.stat(link),{code:'ENOENT'});
    });
}

test('Windows installation type follows this exe, even when both kinds exist',async t=>{
  const {plan:{exePath,root}}=await fixture(t);
  for (const [location,kind] of [['','portable'],[root,'installer'],[root+path.sep,'installer'],[root+' copy','portable']]) {
    assert.equal(await detectWindowsInstall({exePath,readRegistry:async()=>location}),kind);
  }
  await put(root,{'unins000.exe':'old installer'});
  await assert.rejects(detectWindowsInstall({exePath,readRegistry:async()=>''}),{code:'MANUAL_UPDATE'});
  await assert.rejects(detectWindowsInstall({exePath,readRegistry:async()=>{throw new Error('registry unavailable');}}),/registry unavailable/);
  await assert.rejects(waitForExit(process.pid,0),/still running/);
});

for (const kind of ['installer','portable']) {
  test(kind+' updates only owned files and waits for a fresh boot',async t=>{
    const {plan,ops,boots}=await fixture(t,kind);
    await put(plan.root,{'tools/scripts/custom.txt':'original','resources/app/private.txt':'private'});
    await applyUpdate(plan,ops);
    assert.deepEqual(boots,['fake app '+version]);
    await assert.rejects(fs.stat(plan.stage),{code:'ENOENT'});
    assert.equal(await fs.readFile(path.join(plan.root,'notes.md'),'utf8'),'keep');
    const saved=(await fs.readdir(plan.root)).find(name=>name.startsWith('.cognix-preserved-'));
    assert.equal(await fs.readFile(path.join(plan.root,saved,'tools/scripts/custom.txt'),'utf8'),'original');
    assert.equal(await fs.readFile(path.join(plan.root,saved,'resources/app/private.txt'),'utf8'),'private');
    assert.equal(await fs.readFile(path.join(plan.userData,'conversations.json'),'utf8'),'prior chats');
  });

  test(kind+' restores the previous image if the new version exits before window ready',async t=>{
    const {plan,ops,boots}=await fixture(t,kind);
    ops.bootStatus=async()=>'exited';
    await assert.rejects(applyUpdate(plan,ops),/did not confirm/);
    assert.deepEqual(boots,['fake app '+version,'fake app '+currentVersion]);
    if (kind==='installer') assert.equal(await fs.readFile(path.join(plan.root,'unins000.dat'),'utf8'),'old uninstall info');
    const report=JSON.parse(await fs.readFile(path.join(plan.userData,'client-updates/recovery.json'),'utf8'));
    assert.deepEqual(report,{version,reason:'install'});
  });

  test(kind+' revalidates the staged files before moving the original',async t=>{
    const {plan,ops,boots}=await fixture(t,kind);
    await fs.writeFile(kind==='installer'?plan.file:path.join(plan.stage,'next','CogniX.exe'),'changed');
    await assert.rejects(applyUpdate(plan,ops),/changed/);
    assert.deepEqual(boots,['fake app '+currentVersion]);
  });
}

test('timeout never rolls back over a running application',async t=>{
  const {plan,ops,boots}=await fixture(t);
  ops.bootStatus=async()=>'running';
  await assert.rejects(applyUpdate(plan,ops));
  assert.deepEqual(boots,['fake app '+version]);
  assert.equal(await fs.readFile(path.join(plan.stage,'original','CogniX.exe'),'utf8'),'fake app '+currentVersion);
});

test('do not clean up or launch when the staging directory was replaced',async t=>{
  const {plan,ops,boots}=await fixture(t);
  await fs.rename(plan.stage,plan.stage+'.previous');
  await put(plan.stage,{'unrelated.txt':'keep'});
  await assert.rejects(applyUpdate(plan,ops),/location changed/);
  assert.equal(await fs.readFile(path.join(plan.stage,'unrelated.txt'),'utf8'),'keep');
  assert.deepEqual(boots,[]);
});

test('failed setup midway restores the previous image',async t=>{
  const {plan,ops,boots}=await fixture(t,'installer');
  ops.install=async()=>{
    await put(plan.root,{'CogniX.exe':'partial'});
    throw new Error('setup failed');
  };
  await assert.rejects(applyUpdate(plan,ops),/setup failed/);
  assert.deepEqual(boots,['fake app '+currentVersion]);
});

test('portable archive rejects traversal, NTFS aliases, extra root files and mismatched releases',async t=>{
  const {plan}=await fixture(t);
  const {file,stage}=plan;
  let index=0;
  for (const name of ['../outside','resources/../outside','resources//empty','resources/file:stream',
    'resources/NUL.txt','resources/one.','resources/App/package.json','unins000.exe']) {
    await fs.writeFile(file,zip({...distribution(version),[name]:'x'}));
    await assert.rejects(extractPortable(file,version,path.join(stage,String(index++))));
  }
  await fs.writeFile(file,zip(distribution(currentVersion)));
  await assert.rejects(extractPortable(file,version,path.join(stage,'mismatch')));
});

test('cancel Windows handoff while parent is running without touching the current executable',
  {skip:process.platform!=='win32'},async t=>{
    const {plan}=await fixture(t);
    const {exePath,root,userData}=plan;
    await fs.copyFile(process.execPath,path.join(root,'resources/harnesses/node.exe'));
    await assert.rejects(prepareWindowsUpdate({...plan,currentVersion:version}),{code:'MANUAL_UPDATE'});
    await assert.rejects(prepareWindowsUpdate({...plan,sha256:'0'.repeat(64)}),{code:'integrity'});
    const update=await prepareWindowsUpdate(plan);
    try {
      await update.launch();
      await cleanupWindowsHelper({userData});
      assert.equal(await fs.readFile(exePath,'utf8'),'fake app '+currentVersion);
    } finally { await update.dispose(); }
    assert.equal(await fs.readFile(exePath,'utf8'),'fake app '+currentVersion);
    assert.equal((await fs.readdir(path.join(userData,'client-updates'))).some(n=>n.startsWith('.windows-helper-')),false);
  });

'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {EventEmitter} = require('node:events');
const {prepareMacUpdate,applyMacUpdate} = require('./client-update-macos.cjs');

const currentVersion = '0.9.0', version = '0.10.0';
const manual = {code:'MANUAL_UPDATE'};
const metadata = bundle=>path.join(bundle,'Contents','Resources','distribution.json');
const binary = bundle=>path.join(bundle,'Contents','MacOS','CogniX');
const installedVersion = async bundle=>JSON.parse(await fs.readFile(metadata(bundle),'utf8')).version;

async function bundle(folder,build,arch) {
  const resources = path.dirname(metadata(folder));
  await fs.mkdir(path.join(resources,'app'),{recursive:true});
  await fs.mkdir(path.dirname(binary(folder)),{recursive:true});
  const head = Buffer.alloc(8);
  head.writeUInt32LE(0xfeedfacf);
  head.writeUInt32LE(arch==='arm64' ? 0x0100000c : 0x01000007,4);
  await fs.writeFile(binary(folder),head);
  await fs.writeFile(metadata(folder),JSON.stringify({product:'CogniX',platform:'darwin-'+arch,version:build}));
  await fs.writeFile(path.join(resources,'app','package.json'),JSON.stringify({
    name:'cognix',productName:'CogniX',version:build,main:'desktop/main.cjs',
  }));
  for (const file of ['app/desktop/main.cjs','bin/cognix-bridge','harnesses/node']) {
    const location = path.join(resources,file);
    await fs.mkdir(path.dirname(location),{recursive:true});
    await fs.writeFile(location,'test');
  }
}

// Real files, directory swaps and rollback. Only the OS image/signature tools
// and process boundaries are faked. Nothing touches a real Applications folder.
async function fixture(t,arch='arm64') {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-mac-qa-')));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const app = path.join(root,'CogniX.app');
  const userData = path.join(root,'User data 文档');
  const updates = path.join(userData,'client-updates');
  const file = path.join(updates,'CogniX-'+version+'-macos-'+arch+'.dmg');
  const image = Buffer.from('test fixture');
  await bundle(app,currentVersion,arch);
  await fs.mkdir(updates,{recursive:true});
  await fs.writeFile(file,image);
  await fs.writeFile(path.join(userData,'chats.json'),'kept');
  const readyFile = path.join(updates,'boot-'+version+'.ok');
  const options = {exePath:binary(app),version,currentVersion,userData,file,arch,readyFile,
    sha256:createHash('sha256').update(image).digest('hex')};
  const calls = [], launches=[];
  const system = {
    platform:'darwin',
    launchHelper:async plan=>{system.plan=plan;},
    waitForExit:async pid=>{assert.equal(pid,process.pid);return true;},
    startApp:async ({app,userData},watch)=>{
      assert.equal(userData,options.userData);
      launches.push([await installedVersion(app),watch]);return system.health || 'ready';
    },
    run:async (tool,args)=>{
      calls.push([tool,...args]);
      if (tool==='/usr/bin/hdiutil' && args[0]==='attach') {
        assert.ok(args.includes('-readonly'));
        await fs.mkdir(path.join(args.at(-2),'CogniX.app'));
      } else if (tool==='/usr/bin/hdiutil' && args[0]==='detach') {
        await fs.rmdir(path.join(args[1],'CogniX.app'));
      } else if (tool==='/usr/bin/ditto') {
        if (system.copyFails) throw new Error('read-only destination');
        await bundle(args[1],version,arch);
        if (system.wrongCPU) await fs.writeFile(binary(args[1]),Buffer.alloc(8));
      } else if (tool==='/usr/bin/plutil') {
        const build = await installedVersion(path.dirname(path.dirname(args.at(-1))));
        return {stdout:JSON.stringify({CFBundleIdentifier:system.bundleId || 'com.cognix.workspace',
          CFBundleExecutable:'CogniX',CFBundleVersion:build,CFBundleShortVersionString:build})};
      } else if (tool==='/usr/bin/codesign') {
        if (args[0]==='--verify') {
          assert.deepEqual(args.slice(1,3),['--deep','--strict']);
          if (system.badSignature) throw new Error('invalid signature');
        } else {
          const team = system.team && args.at(-1)===app ? 'TeamIdentifier=ABC123' : 'Signature=adhoc\nTeamIdentifier=not set\n';
          return {stderr:team+'\nCDHash='+(system.codeHash || 'a'.repeat(40))+'\n'};
        }
      } else assert.fail(tool);
    },
  };
  const prepare = ()=>prepareMacUpdate(options,system);
  const apply = ()=>applyMacUpdate(system.plan,system);
  return {app,root,userData,options,calls,launches,system,prepare,apply,
    recovery:path.join(updates,'recovery.json')};
}

for (const arch of ['arm64','x64']) test('Mac '+arch+' waits for exit and replaces only the app after authenticated staging',async t=>{
  const f=await fixture(t,arch);
  const update=await f.prepare();
  assert.equal(await installedVersion(f.app),currentVersion);
  await update.launch();
  await assert.rejects(update.launch(),manual);
  assert.equal(await installedVersion(f.app),currentVersion);
  await f.apply();
  assert.equal(await installedVersion(f.app),version);
  assert.deepEqual(f.launches,[[version,true]]);
  assert.equal(await fs.readFile(path.join(f.userData,'chats.json'),'utf8'),'kept');
  await assert.rejects(fs.stat(f.system.plan.stage),{code:'ENOENT'});
  assert.equal(f.calls.filter(call=>call[1]==='--verify').length,4);
});

test('Mac rejects bad digests, invalid target paths, unsupported CPU and downgrades before mounting',async t=>{
  const f=await fixture(t);
  for (const override of [{sha256:'a'.repeat(64)},{arch:'ia32'},{version:currentVersion},{currentVersion:'1.0.0'},
    {readyFile:f.options.file},{exePath:path.join(f.root,'CogniX')},{exePath:'/Volumes/CogniX/CogniX.app/Contents/MacOS/CogniX'}]) {
    await assert.rejects(prepareMacUpdate({...f.options,...override},f.system),manual);
  }
  assert.equal(f.calls.length,0);
});

test('Mac closes the image and drops the staged app if copying or bundle checks fail',async t=>{
  const f=await fixture(t);
  for (const flag of ['copyFails','wrongCPU','bundleId','badSignature','team']) {
    f.system[flag]=true;
    await assert.rejects(f.prepare(),manual);
    delete f.system[flag];
    assert.equal(f.calls.filter(call=>call[1]==='attach').length,f.calls.filter(call=>call[1]==='detach').length);
    assert.ok(!(await fs.readdir(f.root)).some(name=>name.startsWith('.cognix-update-')));
    assert.equal(await installedVersion(f.app),currentVersion);
  }
});

test('Mac cancellation leaves the installed copy intact before or after the helper is launched',async t=>{
  const f=await fixture(t);
  const update=await f.prepare();
  await update.dispose();
  await assert.rejects(update.launch(),manual);
  await (await f.prepare()).launch();
  f.system.waitForExit=async()=>false;
  await f.apply();
  assert.equal(await installedVersion(f.app),currentVersion);
  assert.deepEqual(f.launches,[]);
  await assert.rejects(fs.stat(f.system.plan.stage),{code:'ENOENT'});
});

test('Mac cancelling shutdown revokes the helper before another exit can trigger an update',async t=>{
  const f=await fixture(t);
  const helper=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,
    kill() {this.signalCode='SIGTERM';this.emit('exit');}});
  f.system.launchHelper=async plan=>{f.system.plan=plan;return helper;};
  const update=await f.prepare();
  await update.launch();
  await update.dispose();
  await update.dispose();
  assert.equal(helper.signalCode,'SIGTERM');
  await assert.rejects(fs.stat(f.system.plan.stage),{code:'ENOENT'});
  assert.equal(await installedVersion(f.app),currentVersion);
});

test('Mac refuses a staged bundle whose ad-hoc signature changed after original verification',async t=>{
  const f=await fixture(t);
  await (await f.prepare()).launch();
  f.system.codeHash='b'.repeat(40);
  await f.apply();
  assert.deepEqual(f.launches,[[currentVersion,false]]);
  assert.equal(await installedVersion(f.app),currentVersion);
});

test('Mac rechecks staged files on handoff and reopens the old app if metadata changed',async t=>{
  const f=await fixture(t);
  await (await f.prepare()).launch();
  await fs.writeFile(metadata(path.join(f.system.plan.stage,'CogniX.app')),'{}');
  await f.apply();
  assert.deepEqual(f.launches,[[currentVersion,false]]);
  assert.equal(await installedVersion(f.app),currentVersion);
});

test('Mac restores the original bundle when a new build exits before startup',async t=>{
  const f=await fixture(t);
  await (await f.prepare()).launch();
  f.system.health='exited';
  await f.apply();
  assert.equal(await installedVersion(f.app),currentVersion);
  assert.deepEqual(f.launches,[[version,true],[currentVersion,false]]);
  assert.deepEqual(JSON.parse(await fs.readFile(f.recovery,'utf8')),{version,reason:'install'});
});

test('Mac never overwrites a slow live app and keeps the original available',async t=>{
  const f=await fixture(t);
  await (await f.prepare()).launch();
  f.system.health='pending';
  await f.apply();
  assert.equal(await installedVersion(f.app),version);
  assert.equal(await installedVersion(path.join(f.system.plan.stage,'previous.app')),currentVersion);
  assert.deepEqual(f.launches,[[version,true]]);
});

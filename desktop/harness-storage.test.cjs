'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const {HarnessStorage} = require('./harness-storage.cjs');
const {bridgePaths,installHarness,listHarnesses} = require('./bridge.cjs');
const {withRuntimeLock} = require('./harness-macos.cjs');
const {releases,inspectHarness,acquireHarness,maintain,relocateHarnesses} = require('./harness-updates.cjs');

const yes=async ()=>true;
async function fixture(t) {
  const base=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-storage-'));
  t.after(()=>fs.rm(base,{recursive:true,force:true,maxRetries:4}));
  const data=path.join(base,'profile'), root=path.join(data,'harnesses');
  const folder=path.join(base,'智能体 库'), second=path.join(base,'other');
  await Promise.all([data,folder,second].map(dir=>fs.mkdir(dir)));
  const storage=await new HarnessStorage(data).load();
  function paths(location=storage) {
    return bridgePaths(path.resolve(__dirname,'..'),false,null,data,location);
  }
  async function add(name,content='agent') {
    const target=path.join(storage.directory,name);
    await fs.mkdir(path.join(target,'bin'),{recursive:true});
    await fs.writeFile(path.join(target,'distribution.json'),JSON.stringify({
      id:name.replace(/^\.(?:repair|previous)-/,''),version:'1.0.0',channel:'preview'}));
    await fs.writeFile(path.join(target,'bin','entry'),content,{mode:0o755});
  }
  return {base,data,root,folder,second,storage,paths,add};
}

test('move eight managed agents and all fallback slots, keeping profiles and unrelated data in place',async t=>{
  const {root,data,folder,second,storage,paths,add}=await fixture(t);
  const slots=[...Object.keys(releases),'.previous-qwen','.repair-gemini'];
  for (const slot of slots) await add(slot,slot);
  const home=path.join(root,'.profiles','claude');
  await fs.mkdir(home,{recursive:true});
  await fs.writeFile(path.join(home,'token'),'private');
  await fs.writeFile(path.join(root,'personal.txt'),'unrelated');
  await fs.writeFile(path.join(data,'conversations.json'),'chat');
  const before=paths();
  const info=await storage.info();
  assert.equal(info.count,8);
  assert.ok(info.bytes>0);
  const result=await storage.change(before,folder,async plan=>{
    assert.equal(plan.bytes,info.bytes);
    assert.equal(plan.target,folder);
    return true;
  });
  assert.deepEqual(result,{cleanupFailed:false});
  const restored=await new HarnessStorage(data).load();
  const moved=paths(restored);
  assert.equal(moved.env.COGNIX_USER_HARNESS_DIR,folder);
  assert.equal(moved.env.COGNIX_HARNESS_PROFILE_DIR,path.dirname(home));
  assert.equal(moved.providerDirectory,before.providerDirectory);
  assert.equal(moved.codexPermissionFile,before.codexPermissionFile);
  assert.equal((await restored.info()).bytes,info.bytes);
  for (const slot of slots) {
    assert.equal(await fs.readFile(path.join(folder,slot,'bin','entry'),'utf8'),slot);
    if (process.platform!=='win32') await fs.access(path.join(folder,slot,'bin','entry'),fs.constants.X_OK);
    await assert.rejects(fs.stat(path.join(root,slot)),{code:'ENOENT'});
  }
  await assert.rejects(fs.stat(path.join(folder,'.profiles')),{code:'ENOENT'});
  await restored.change(moved,second,yes);
  await restored.change(paths(restored),null,yes);
  assert.deepEqual(await (await new HarnessStorage(data).load()).info(),info);
  assert.equal(await fs.readFile(path.join(home,'token'),'utf8'),'private');
  assert.equal(await fs.readFile(path.join(root,'personal.txt'),'utf8'),'unrelated');
  assert.equal(await fs.readFile(path.join(data,'conversations.json'),'utf8'),'chat');
});

test('first install in a custom directory, offline drives fail closed and require explicit recovery',async t=>{
  const {storage,root,folder,second,paths,add}=await fixture(t);
  await storage.change(paths(),folder,yes);
  await add('claude');
  assert.equal((await storage.info()).count,1);
  let opened;
  await storage.open({openPath:p=>{opened=p;}});
  assert.equal(opened,folder);
  await fs.rename(folder,path.join(second,'disconnected'));
  await fs.mkdir(folder);
  assert.equal((await storage.info()).offline,true);
  assert.equal(paths().env.COGNIX_USER_HARNESS_DIR,'');
  await assert.rejects(installHarness(paths(),'claude'),/不可用/);
  assert.ok((await listHarnesses(paths())).every(row=>!row.available));
  await assert.rejects(storage.open({openPath:assert.fail}),/不可用/);
  await storage.change(paths(),null,async info=>{assert.equal(info.offline,true);return false;});
  assert.equal(storage.directory,folder);
  assert.deepEqual(await storage.change(paths(),null,yes),{reset:true});
  assert.equal(storage.directory,root);
  assert.deepEqual(await fs.readdir(folder),[]);
  await fs.access(path.join(second,'disconnected','claude','bin','entry'));
});

test('cancel, insufficient space, and persistence failure leave source active without partial copies',async t=>{
  const {storage,root,folder,paths,add}=await fixture(t);
  await add('qwen');
  assert.deepEqual(await storage.change(paths(),folder,async ()=>false),{cancelled:true});
  const free=t.mock.method(fs,'statfs',async ()=>({bavail:0n,bsize:512n}));
  await assert.rejects(storage.change(paths(),folder,yes),/空间不足/);
  free.mock.restore();
  storage.file.write=async ()=>{throw new Error('write failure');};
  await assert.rejects(storage.change(paths(),folder,yes),/write failure/);
  assert.deepEqual(await fs.readdir(folder),[]);
  assert.equal(storage.directory,root);
  await fs.access(path.join(root,'qwen','bin','entry'));
});

test('no merging, nested folders, symlinks, or corrupted copies',async t=>{
  const {storage,folder,root,second,paths,add}=await fixture(t);
  await add('codex');
  await fs.writeFile(path.join(second,'keep'),'safe');
  await assert.rejects(storage.change(paths(),second,yes),/已有其他文件/);
  await assert.rejects(storage.change(paths(),path.join(root,'codex'),yes),/目录之外/);
  const link=path.join(root,'codex','linked');
  await fs.symlink(second,link,process.platform==='win32'?'junction':'dir');
  await assert.rejects(storage.change(paths(),folder,yes),/链接/);
  await fs.unlink(link);
  const copy=fs.copyFile;
  t.mock.method(fs,'copyFile',async (source,dest,flags)=>{
    await copy(source,dest,flags);
    await fs.appendFile(dest,'broken');
  });
  await assert.rejects(storage.change(paths(),folder,yes),/校验失败/);
  assert.deepEqual(await fs.readdir(folder),[]);
  assert.equal(await fs.readFile(path.join(second,'keep'),'utf8'),'safe');
  assert.equal(await fs.readFile(path.join(root,'codex','bin','entry'),'utf8'),'agent');
});

test('background model inspection finishes before a move, later inspections see the new location',async ()=>{
  const {promise,resolve}=Promise.withResolvers();
  const order=[];
  const reading=inspectHarness('codex',async ()=>{await promise;order.push('read');});
  const move=relocateHarnesses(async ()=>order.push('move'));
  const later=inspectHarness('codex',async ()=>order.push('later'));
  assert.deepEqual(order,[]);
  resolve();
  await Promise.all([reading,move,later]);
  assert.deepEqual(order,['read','move','later']);
});

test('migration excludes live turns, installs and separate native login/maintenance leases',async t=>{
  const {storage,folder,root,paths,add}=await fixture(t);
  await add('claude');
  const release=acquireHarness('qwen');
  try { await assert.rejects(storage.change(paths(),folder,yes),/正在使用/); }
  finally { release(); }
  await withRuntimeLock(paths(),'zcode',async ()=>{
    await assert.rejects(storage.change(paths(),folder,yes),/正在使用/);
  });
  await relocateHarnesses(async ()=>{
    assert.throws(()=>acquireHarness('gemini'),/迁移/);
    assert.throws(()=>maintain('codex','install',assert.fail),/迁移/);
    assert.throws(()=>relocateHarnesses(assert.fail),/迁移/);
  });
  assert.equal(storage.directory,root);
  assert.deepEqual(await fs.readdir(folder),[]);
});

'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {ConversationFile} = require('./storage.cjs');
const {LibraryStore} = require('./library.cjs');
const {PortableBackup} = require('./portable-backup.cjs');
const {StorageLocations} = require('./storage-locations.cjs');

const picture = {kind:'image',name:'截图.png',mime:'image/png',format:'png',dataUrl:'data:image/png;base64,'+
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGMwdArGihiGlgQAT2UxgXpwLboAAAAASUVORK5CYII='};
const installer = 'CogniX-0.49.0-win-x64-setup.exe';
const missing = file=>assert.rejects(fs.access(file),{code:'ENOENT'});
const read = file=>fs.readFile(file,'utf8');
async function write(file,content) {
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,content);
  return file;
}
async function fixture(t) {
  const base=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-locations-'));
  t.after(()=>fs.rm(base,{recursive:true,force:true,maxRetries:4}));
  const data=path.join(base,'profile'), folder=path.join(base,'本机 数据'), other=path.join(base,'other');
  const app=path.join(base,'app'), agents=path.join(base,'agents');
  for (const dir of [data,folder,other,app,agents]) await fs.mkdir(dir);
  const restart=(appDirectory=app)=>new StorageLocations(data,{appDirectory,agentDirectory:()=>agents}).load();
  const storage=await restart();
  const move=async (current,key,target)=>{
    await current.queue(await current.plan(key,target));
    const next=await restart();
    assert.equal(next.warning,'');
    return next;
  };
  return {base,data,folder,other,app,agents,restart,storage,move};
}
function conversations(storage) {
  return new ConversationFile(storage.paths.chats,storage.paths.attachments,()=>{
    storage.check('chats');
    storage.check('attachments');
  });
}

test('an existing profile keeps legacy paths and reports only managed files and web cache',async t=>{
  const {storage,data,restart}=await fixture(t);
  const paths=storage.paths;
  assert.deepEqual(paths,{
    chats:path.join(data,'conversations.json'),attachments:path.join(data,'conversations.json.images'),
    library:path.join(data,'library'),packages:path.join(data,'client-updates','packages'),
    turnImages:path.join(data,'turn-images'),temporary:path.join(data,'temporary-runs'),
  });
  await write(paths.chats,'{}');
  await write(path.join(paths.attachments,'a'.repeat(64)),'img');
  await write(path.join(paths.attachments,'notes.txt'),'unrelated');
  await write(path.join(paths.library,'materials.sqlite'),'data');
  await write(path.join(paths.library,'materials.sqlite-wal'),'wal');
  await write(path.join(paths.packages,installer),'app');
  await write(path.join(paths.packages,'personal.zip'),'unrelated');
  await write(path.join(paths.turnImages,'run-q1W2e3','1.png'),'png');
  await write(path.join(paths.temporary,'turn-ABC123','workspace','a'),'tmp');
  await write(path.join(paths.temporary,'unrelated','a'),'unrelated');
  const info=await (await restart()).info({webBytes:31});
  assert.deepEqual(info.categories.map(({id,bytes,custom})=>[id,bytes,custom]),
    [['chats',2,false],['attachments',3,false],['library',7,false],['cache',40,false]]);
  assert.equal(info.root.bytes,52);
  assert.equal(info.root.custom,false);
  assert.equal(info.root.path,data);
  await missing(path.join(data,'storage-locations.json'));
});

test('moving the update cache keeps the base file and resumable downloads without refreshing their age',async t=>{
  const {storage,folder,move}=await fixture(t);
  const partial='CogniX-0.50.0-win-x64-setup.exe.'+'a'.repeat(64)+'.part';
  const original=storage.paths.packages;
  await write(path.join(original,installer),'base');
  const resume=await write(path.join(original,partial),'progress');
  const other=await write(path.join(original,partial+'.txt'),'private');
  const past=new Date('2025-01-01T12:00:00Z');
  await fs.utimes(resume,past,past);
  assert.equal((await storage.plan('cache',folder)).bytes,12);
  const moved=await move(storage,'cache',folder);
  await missing(resume);
  await missing(path.join(original,installer));
  assert.equal(await read(other),'private');
  const dest=moved.paths.packages;
  assert.equal(await read(path.join(dest,installer)),'base');
  assert.equal(await read(path.join(dest,partial)),'progress');
  assert.equal((await fs.stat(path.join(dest,partial))).mtimeMs,past.getTime());
  const restored=await move(moved,'cache',null);
  assert.equal(restored.paths.packages,original);
  assert.equal(await read(resume),'progress');
  assert.equal((await fs.stat(resume)).mtimeMs,past.getTime());
});

test('a root move waits for restart and preserves real chat snapshots and SQLite across app upgrades',async t=>{
  const {storage,folder,data,app,restart}=await fixture(t);
  const initial=storage.paths;
  const [hash]=await conversations(storage).write({chats:[{messages:[{attachments:[picture]}]}]});
  const library=new LibraryStore(initial.library);
  let id;
  try {id=library.save({kind:'text',name:'检查.txt',format:'txt',text:'原文'}).id;}
  finally {library.close();}
  await write(path.join(initial.packages,installer),'app');
  const untouched=['providers.json','harnesses/.profiles/account','client-updates/state.json',
    'library/personal.txt','conversations.json.images/notes.txt','client-updates/packages/custom.zip'];
  for (const name of untouched) await write(path.join(data,name),'private');
  const plan=await storage.plan('root',folder);
  assert.deepEqual(plan.ids,['chats','attachments','library','cache']);
  assert.equal(plan.bytes,(await storage.info({webBytes:0})).root.bytes);
  await storage.queue(plan);
  assert.deepEqual(storage.paths,initial);
  await fs.access(initial.chats);
  await missing(path.join(folder,'conversations.json'));
  const moved=await restart();
  assert.equal(moved.warning,'');
  assert.deepEqual(moved.paths,{
    chats:path.join(folder,'conversations.json'),attachments:path.join(folder,'conversations.json.images'),
    library:path.join(folder,'library'),packages:path.join(folder,'cache','packages'),
    turnImages:path.join(folder,'cache','turn-images'),temporary:path.join(folder,'cache','temporary-runs'),
  });
  for (const file of [initial.chats,path.join(initial.attachments,hash),path.join(initial.library,'materials.sqlite'),
    path.join(initial.packages,installer)]) await missing(file);
  for (const name of untouched) {
    assert.equal(await read(path.join(data,name)),'private');
    await missing(path.join(folder,name));
  }
  await fs.rename(app,app+'-new');
  for (let index=0;index<2;index++) {
    const upgraded=await restart(app+'-new');
    assert.deepEqual(upgraded.paths,moved.paths);
    assert.equal((await upgraded.file.read()).pending,undefined);
    const store=conversations(upgraded), state=await store.read();
    assert.equal((await store.loadImage(state.chats[0].messages[0].attachments[0])).dataUrl,picture.dataUrl);
    assert.equal(state.chats[0].messages.length,index+1);
    state.chats[0].messages.push({text:'新消息'});
    await store.write(state);
    const db=new LibraryStore(upgraded.paths.library,()=>upgraded.check('library'));
    try {assert.equal(db.get(id).text,'原文');}
    finally {db.close();}
    assert.equal(await read(path.join(upgraded.paths.packages,installer)),'app');
  }
});

test('a category override survives root changes and resets to the inherited location before factory defaults',async t=>{
  const {storage,folder,other,move}=await fixture(t);
  async function checkDraft(current) {
    const file=conversations(current), state=await file.read();
    assert.equal((await file.loadImage(state.chats[0].draftFiles[0])).dataUrl,picture.dataUrl);
  }
  await conversations(storage).write({chats:[{messages:[],draftFiles:[picture]}]});
  const split=await move(storage,'attachments',other);
  assert.equal(split.paths.chats,storage.paths.chats);
  await checkDraft(split);
  const combined=await move(split,'root',folder);
  assert.equal(combined.paths.attachments,path.join(other,'conversations.json.images'));
  await checkDraft(combined);
  assert.deepEqual((await combined.info({})).categories.filter(row=>row.custom).map(row=>row.id),['attachments']);
  let opened;
  await combined.open('attachments',{openPath:dir=>{opened=dir;}});
  assert.equal(opened,combined.paths.attachments);
  const inherited=await move(combined,'attachments',null);
  assert.equal(inherited.paths.attachments,path.join(folder,'conversations.json.images'));
  await checkDraft(inherited);
  assert.deepEqual(await fs.readdir(other),[]);
  const restored=await move(inherited,'root',null);
  assert.deepEqual(restored.paths,storage.paths);
  assert.deepEqual(await fs.readdir(folder),[]);
  await checkDraft(restored);
});

test('reject overlapping app, profile, CLI and selected folders, nonempty targets and late conflicts',async t=>{
  const {storage,base,data,app,agents,folder,other,move}=await fixture(t);
  for (const target of [base,data,app,agents]) await assert.rejects(storage.plan('root',target),/重叠/);
  const moved=await move(storage,'cache',folder);
  await assert.rejects(moved.plan('root',folder),/重叠/);
  await assert.rejects(moved.plan('chats',moved.directory('cache')),/重叠/);
  const plan=await moved.plan('root',other);
  const keep=await write(path.join(other,'personal.txt'),'keep');
  await assert.rejects(moved.queue(plan),/已有文件/);
  await assert.rejects(moved.plan('library',other),/已有文件/);
  assert.equal(await read(keep),'keep');
  await missing(path.join(other,'.cognix-storage'));
});

test('portable exports cannot overwrite a custom root, category data or a linked alias',async t=>{
  const {base,data,storage,folder,other,move}=await fixture(t);
  const root=await move(storage,'root',folder);
  const active=await move(root,'library',other);
  const backup=new PortableBackup({dataDirectory:data,storageFolders:()=>active.folders,
    shared:{enqueue:()=>assert.fail('an unsafe backup destination must be rejected before serialization')}});
  const db=await write(path.join(active.paths.library,'materials.sqlite'),'original');
  await write(active.paths.chats,'{}');
  const alias=path.join(base,'alias');
  await fs.symlink(active.paths.library,alias,process.platform==='win32'?'junction':'dir');
  for (const file of [active.paths.chats,db,path.join(alias,'materials.sqlite'),path.join(other,'.cognix-storage'),
    path.join(data,'storage-locations.json')]) {
    const before=await read(file);
    await assert.rejects(backup.exportFile(file),/数据目录以外/);
    assert.equal(await read(file),before);
  }
});

test('cancelling a queued relocation or reset preserves the active directory after restart',async t=>{
  const {storage,folder,other,move,restart}=await fixture(t);
  await write(storage.paths.chats,'{}');
  const active=await move(storage,'root',folder);
  for (const target of [other,null]) {
    const plan=await active.plan('root',target);
    await active.queue(plan);
    if (target) await fs.access(path.join(target,'.cognix-storage'));
    await active.cancel(plan);
    assert.equal((await active.file.read()).pending,undefined);
    assert.deepEqual(await fs.readdir(other),[]);
    const restored=await restart();
    assert.deepEqual(restored.paths,active.paths);
    assert.equal(await read(restored.paths.chats),'{}');
    await missing(storage.paths.chats);
  }
});

test('offline or replaced volumes never silently recreate chat files in the profile or on a new disk',async t=>{
  const {storage,folder,other,move,restart}=await fixture(t);
  await write(storage.paths.chats,'{"chats":[]}');
  const moved=await move(storage,'root',folder);
  const detached=path.join(other,'detached');
  await fs.rename(folder,detached);
  await assert.rejects(restart(),/原存储位置/);
  await missing(folder);
  await fs.mkdir(folder);
  await write(path.join(folder,'.cognix-storage'),'0'.repeat(36));
  await assert.rejects(restart(),/原存储位置/);
  await assert.rejects(conversations(moved).write({chats:[]}),/原存储位置/);
  await assert.rejects(moved.open('library',{openPath:assert.fail}),/原存储位置/);
  assert.equal((await moved.info({})).root.bytes,null);
  await missing(storage.paths.chats);
  await missing(moved.paths.chats);
  assert.equal(await read(path.join(detached,'conversations.json')),'{"chats":[]}');
});

test('damaged maps and linked files are rejected without creating migration state',async t=>{
  const {data,storage,folder,other,restart}=await fixture(t);
  const target=await write(path.join(other,'private.txt'),'private');
  await fs.link(target,storage.paths.chats);
  await assert.rejects(storage.plan('root',folder),/链接/);
  await fs.unlink(storage.paths.chats);
  await fs.symlink(other,storage.paths.library,process.platform==='win32'?'junction':'dir');
  await assert.rejects(storage.plan('root',folder),/链接/);
  await fs.unlink(storage.paths.library);
  assert.equal(await read(target),'private');
  const map=path.join(data,'storage-locations.json');
  await missing(map);
  for (const content of ['{','null','{"version":2,"active":{}}','{"version":1,"active":{"root":{"path":"relative"}}}']) {
    await write(map,content);
    await assert.rejects(restart());
    assert.equal(await read(map),content);
  }
});

test('insufficient space and failed intent writes leave no active selection or marker',async t=>{
  const {storage,folder,restart}=await fixture(t);
  await write(storage.paths.chats,'{}');
  const free=t.mock.method(fs,'statfs',async()=>({bavail:0n,bsize:512n}));
  await assert.rejects(storage.plan('root',folder),/空间不足/);
  free.mock.restore();
  const plan=await storage.plan('root',folder);
  storage.file.write=async()=>{throw new Error('write failure');};
  await assert.rejects(storage.queue(plan),/write failure/);
  assert.deepEqual(await fs.readdir(folder),[]);
  assert.deepEqual((await restart()).paths,storage.paths);
});

test('a detached destination at restart cancels the pending move and keeps the previous custom location',async t=>{
  const {storage,folder,other,move,restart}=await fixture(t);
  await write(storage.paths.chats,'{}');
  const active=await move(storage,'root',folder);
  await active.queue(await active.plan('chats',other));
  await fs.rename(other,other+'-offline');
  const failed=await restart();
  assert.match(failed.warning,/保留原位置/);
  assert.deepEqual(failed.paths,active.paths);
  assert.equal(await read(failed.paths.chats),'{}');
  await missing(other);
  assert.equal((await failed.file.read()).pending,undefined);
  assert.deepEqual((await restart()).paths,active.paths);
});

test('source changes during copying stay on the source and prevent activation of a stale copy',async t=>{
  const {storage,folder,restart}=await fixture(t);
  await write(storage.paths.chats,'{}');
  await storage.queue(await storage.plan('root',folder));
  const copy=fs.copyFile;
  t.mock.method(fs,'copyFile',async (source,dest,flags)=>{
    await copy(source,dest,flags);
    await fs.writeFile(source,'{"chats":[]}');
  });
  const failed=await restart();
  assert.match(failed.warning,/保留原位置/);
  assert.equal(await read(storage.paths.chats),'{"chats":[]}');
  await missing(path.join(folder,'conversations.json'));
  assert.deepEqual(failed.paths,storage.paths);
});

test('a destination replaced after its first verification is neither activated nor removed by rollback',async t=>{
  const {storage,folder,restart}=await fixture(t);
  const blob=await write(path.join(storage.paths.attachments,'a'.repeat(64)),'img');
  await write(storage.paths.chats,'{}');
  await storage.queue(await storage.plan('root',folder));
  const copy=fs.copyFile, target=path.join(folder,'conversations.json');
  t.mock.method(fs,'copyFile',async (source,dest,flags)=>{
    await copy(source,dest,flags);
    if (source===blob) {
      await fs.rename(target,target+'.saved');
      await fs.writeFile(target,'external content');
    }
  });
  const failed=await restart();
  assert.match(failed.warning,/保留原位置/);
  assert.deepEqual(failed.paths,storage.paths);
  assert.equal(await read(storage.paths.chats),'{}');
  assert.equal(await read(blob),'img');
  assert.equal(await read(target),'external content');
  await missing(path.join(folder,'conversations.json.images',path.basename(blob)));
});

for (const failure of ['copy','checksum']) test('rollback retains every source after a '+failure+' failure',async t=>{
  const {storage,folder,restart}=await fixture(t);
  const blob=await write(path.join(storage.paths.attachments,'a'.repeat(64)),'img');
  await write(storage.paths.chats,'{}');
  await storage.queue(await storage.plan('root',folder));
  const copy=fs.copyFile;
  t.mock.method(fs,'copyFile',async (source,dest,flags)=>{
    if (source===blob && failure==='copy') throw new Error('copy failed');
    await copy(source,dest,flags);
    if (source===blob) await fs.appendFile(dest,'broken');
  });
  const failed=await restart();
  assert.match(failed.warning,failure==='copy'?/copy failed/:/校验失败/);
  assert.deepEqual(failed.paths,storage.paths);
  assert.equal(await read(blob),'img');
  assert.equal(await read(storage.paths.chats),'{}');
  await missing(path.join(folder,'conversations.json'));
  await missing(path.join(folder,'conversations.json.images',path.basename(blob)));
  await missing(path.join(folder,'.cognix-storage'));
  assert.equal((await failed.file.read()).pending,undefined);
  assert.deepEqual((await restart()).paths,storage.paths);
});

for (const [started,content] of [[false,'{}'],[true,'different'],[true,'{}']]) {
  test('existing copies are reused only after an interrupted identical copy (started='+started+', value='+content+')',async t=>{
    const {storage,folder,restart}=await fixture(t);
    await write(storage.paths.chats,'{}');
    await storage.queue(await storage.plan('chats',folder));
    if (started) {
      const intent=await storage.file.read();
      intent.pending.started=true;
      await storage.file.write(intent);
    }
    const target=await write(path.join(folder,'conversations.json'),content);
    const next=await restart();
    assert.equal(await read(target),content);
    if (started && content==='{}') {
      assert.equal(next.warning,'');
      assert.equal(next.paths.chats,target);
      await missing(storage.paths.chats);
    } else {
      assert.match(next.warning,/保留原位置/);
      assert.equal(next.paths.chats,storage.paths.chats);
      assert.equal(await read(storage.paths.chats),'{}');
    }
  });
}

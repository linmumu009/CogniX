'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {StorageCache} = require('./storage-cache.cjs');
const {ClientUpdates} = require('./client-updates.cjs');
const {suffixes} = require('./client-release.cjs');
const {releaseAPI,repository} = require('./maintenance.cjs');

const day = 86400000, currentVersion = '0.49.0', v = '0.50.0';
const old = 'CogniX-0.48.0-win-x64.zip', next = 'CogniX-'+v+'-win-x64.zip';

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-cache-'));
  const data = path.join(root,'profile'),dir = path.join(root,'缓存 Cache');
  const paths = {packages:path.join(dir,'packages'),turnImages:path.join(dir,'turn-images'),temporary:path.join(dir,'temporary-runs')};
  const sessions = [31,11].map(size=>({
    getCacheSize:async()=>size,
    clearCache:async()=>{size=0;},
    clearStorageData:assert.fail,clearAuthCache:assert.fail,
  }));
  const clientUpdates = {env:{currentVersion},kind:'portable',target:{name:next}};
  const f = {root,data,paths,sessions,clientUpdates,time:Date.now()};
  f.open = (options={})=>new StorageCache({...f,busy:()=>!!f.busy,now:()=>f.time,...options});
  f.write = async (id,name,body='test')=>{
    const file = path.join(paths[id],name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,body);
    return file;
  };
  t.after(async()=>{
    await f.cache?.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  for (const location of [data,...Object.values(paths)]) await fs.mkdir(location,{recursive:true});
  f.cache = f.open();
  return f;
}

test('preview and cleanup agree on obsolete downloads, stale fragments, abandoned turns and HTTP cache',async t=>{
  const f = await fixture(t);
  const {paths,cache,write} = f;
  const stale = await write('packages',next+'.'+randomUUID()+'.part');
  const past = new Date(f.time-2*day);
  await fs.utimes(stale,past,past);
  const removed = [stale,await write('packages',old),await write('packages','CogniX-0.49.0-macos-arm64.dmg'),
    await write('turnImages','run-X8ID4c/1.png'),await write('temporary','turn-99hx8A/workspace/report.md'),
    await write('temporary','turn-99hx8A/provider/user/profile.json')];
  const kept = [await write('packages',next),await write('packages','CogniX-0.51.0-macos-x64.dmg'),
    await write('packages',old+'.'+randomUUID()+'.part'),await write('packages',old+'.123.part'),
    await write('packages','my-installer.exe'),await write('temporary','archive/trust.json'),
    await write('temporary','turn-ABC123/workspace'),await write('turnImages','run-x12345/1.png'),
    await write('turnImages','run-x12345/mine.jpg'),await write('turnImages','user/1.png')];
  const bytes = 42+4*removed.length;
  assert.deepEqual(await cache.info(),{days:0,lastClean:0,webBytes:42,cleanable:bytes});
  for (const file of removed) await fs.access(file);
  assert.deepEqual(await cache.clean(),{cleared:bytes});
  for (const file of kept) assert.equal(await fs.readFile(file,'utf8'),'test');
  for (const file of [...removed,path.join(paths.temporary,'turn-99hx8A'),path.join(paths.turnImages,'run-X8ID4c')])
    await assert.rejects(fs.access(file),{code:'ENOENT'});
  assert.deepEqual(await cache.info(),{days:0,lastClean:f.time,webBytes:0,cleanable:0});
  assert.deepEqual(await cache.clean(),{cleared:0});
});

test('Mac cleanup counts and keeps both the original image and converted base for this architecture',async t=>{
  for (const kind of ['arm64','x64']) {
    const {clientUpdates,write,cache}=await fixture(t);
    clientUpdates.kind=kind;
    const name='CogniX-'+currentVersion+'-macos-';
    const dmg=await write('packages',name+kind+'.dmg','image');
    const zip=await write('packages',name+kind+'.zip','archive');
    const wrong=await write('packages',name+(kind==='x64'?'arm64':'x64')+'.zip');
    assert.equal((await cache.info()).baseBytes,12);
    await cache.clean();
    await assert.rejects(fs.access(wrong),{code:'ENOENT'});
    assert.equal(await fs.readFile(dmg,'utf8'),'image');
    assert.equal(await fs.readFile(zip,'utf8'),'archive');
  }
});

test('cleanup protects exactly the current installation format, a pending upgrade and recent resumable bytes',async t=>{
  for (const [kind,suffix] of Object.entries(suffixes)) {
    const f = await fixture(t);
    const {cache,write,clientUpdates} = f;
    const base = 'CogniX-'+currentVersion+'-'+suffix, pending = 'CogniX-'+v+'-'+suffix;
    clientUpdates.kind = kind;
    clientUpdates.target = {name:pending};
    const current = await write('packages',base,'base file');
    const ready = await write('packages',pending);
    const wrong = await write('packages','CogniX-'+currentVersion+'-'+(kind==='installer'?suffixes.portable:suffixes.installer));
    const recent = await write('packages',pending+'.'+'b'.repeat(64)+'.part','progress');
    const expired = await write('packages',pending+'.'+'c'.repeat(64)+'.part');
    const unrelated = await write('packages',pending+'.'+'d'.repeat(65)+'.part');
    for (const file of [expired,unrelated]) {
      const past = new Date(f.time-8*day);
      await fs.utimes(file,past,past);
    }
    const saved = new Date(f.time-6*day);
    await fs.utimes(recent,saved,saved);
    assert.deepEqual(await cache.info(),{days:0,lastClean:0,webBytes:42,cleanable:50,baseBytes:9,resumeBytes:8});
    assert.deepEqual(await cache.clean(),{cleared:50});
    for (const file of [expired,wrong]) await assert.rejects(fs.access(file),{code:'ENOENT'});
    assert.equal(await fs.readFile(recent,'utf8'),'progress');
    await cache.schedule(7);
    f.time+=7*day;
    clientUpdates.target = null; // before an online check after restarting
    assert.deepEqual(await cache.clean(true),{cleared:8});
    await assert.rejects(fs.access(recent),{code:'ENOENT'});
    assert.equal((await cache.info()).baseBytes,9);
    for (const file of [current,ready,unrelated]) await fs.access(file);
    clientUpdates.env.currentVersion = v;
    assert.deepEqual(await cache.clean(),{cleared:9});
    await assert.rejects(fs.access(current),{code:'ENOENT'});
    assert.equal((await cache.info()).baseBytes,4);
  }
});

test('a missing installation kind does not discard the base and linked fragments are never removed',async t=>{
  const {cache,clientUpdates,write,paths,data} = await fixture(t);
  clientUpdates.kind='unknown';
  const current=await write('packages','CogniX-'+currentVersion+'-'+suffixes.arm64);
  const linked=path.join(data,'personal');
  await fs.writeFile(linked,'keep');
  await fs.utimes(linked,1,1);
  await fs.link(linked,path.join(paths.packages,next+'.'+'a'.repeat(64)+'.part'));
  assert.equal((await cache.clean()).cleared,42);
  await fs.access(current);
  assert.equal((await fs.stat(linked)).nlink,2);
});

test('skip an entire suspect tree, hard links, and linked cache folders',async t=>{
  const {cache,write,paths,data} = await fixture(t);
  const kind = process.platform==='win32'?'junction':'dir';
  const source = path.join(data,'chat.json');
  await fs.writeFile(source,'history');
  await fs.link(source,path.join(paths.packages,old));
  const first = await write('temporary','turn-CogniX/workspace/document');
  await fs.symlink(data,path.join(path.dirname(first),'other'),kind);
  await fs.symlink(data,path.join(paths.turnImages,'run-123456'),kind);
  assert.deepEqual(await cache.clean(),{cleared:42});
  assert.equal((await fs.stat(source)).nlink,2);
  await fs.access(first);
  await fs.rename(paths.packages,paths.packages+'.saved');
  await fs.symlink(data,paths.packages,kind);
  await fs.writeFile(path.join(data,old),'keep');
  await assert.rejects(cache.clean(),/缓存目录/);
  assert.equal(await fs.readFile(path.join(data,old),'utf8'),'keep');
});

test('updates and active turns block cleanup and a changed folder cannot redirect deletion',async t=>{
  const f = await fixture(t);
  const file = await f.write('packages',old);
  for (const key of ['busy','transfer','install','checking']) {
    const owner = key==='busy' ? f : f.clientUpdates;
    owner[key] = true;
    assert.equal((await f.cache.info()).cleanable,0);
    await assert.rejects(f.cache.clean(),/稍后/);
    owner[key] = false;
    await fs.access(file);
  }
  let calls = 0;
  f.cache = f.open({validateCache:async()=>{
    if (++calls===2) {
      await fs.rename(f.paths.packages,f.paths.packages+'.saved');
      await f.write('packages',old,'replaced');
    }
  }});
  await assert.rejects(f.cache.clean(),/缓存目录/);
  assert.equal(await fs.readFile(file,'utf8'),'replaced');
  assert.equal((await f.cache.info()).lastClean,0);
});

test('opt-in scheduling persists across restarts and retries busy, offline and interrupted cleanup',async t=>{
  const f = await fixture(t);
  await f.write('packages',old);
  await assert.rejects(f.cache.schedule(-1),/周期/);
  await f.cache.start();
  assert.equal((await f.cache.info()).days,0);
  await f.cache.schedule(7);
  await f.cache.close();
  let online = false;
  f.cache = f.open({validateCache:()=>{if (!online) throw new Error('offline');}});
  f.time+=6*day;
  await f.cache.start();
  assert.equal(await f.cache.clean(true),undefined);
  f.time+=day;
  f.busy=true;
  await assert.rejects(f.cache.clean(true),/稍后/);
  f.busy=false;
  await assert.rejects(f.cache.clean(true),/offline/);
  assert.deepEqual(await f.cache.info(),{days:7,lastClean:0,webBytes:42,cleanable:0});
  online=true;
  assert.deepEqual(await f.cache.info(),{days:7,lastClean:0,webBytes:42,cleanable:46});
  const clear = f.sessions[1].clearCache;
  f.sessions[1].clearCache = async()=>{throw new Error('interrupted');};
  await assert.rejects(f.cache.clean(true),/interrupted/);
  f.sessions[1].clearCache = clear;
  await f.cache.close();
  f.cache = f.open();
  await f.cache.start();
  assert.deepEqual(await f.cache.info(),{days:7,lastClean:f.time,webBytes:0,cleanable:0});
  await f.cache.schedule(30);
  await f.write('packages',old);
  f.time+=29*day;
  assert.equal(await f.cache.clean(true),undefined);
  f.time+=day;
  assert.deepEqual(await f.cache.clean(true),{cleared:4});
  await f.cache.schedule(0);
  await f.write('packages',old);
  f.time+=365*day;
  assert.equal(await f.cache.clean(true),undefined);
  assert.equal((await f.cache.info()).cleanable,4);
});

test('all four update formats use the custom package path but keep boot receipts under userData',async t=>{
  const f = await fixture(t);
  const body = Buffer.from('mock release');
  const digest = 'sha256:'+createHash('sha256').update(body).digest('hex');
  const fresh = await f.write('packages',old+'.'+randomUUID()+'.part');
  for (const [kind,suffix] of Object.entries(suffixes)) {
    const name = 'CogniX-'+v+'-'+suffix;
    const asset = {name,size:body.length,digest,state:'uploaded',browser_download_url:repository+'/releases/download/v'+v+'/'+name};
    let online=true,downloads=0,prepared;
    const create = ()=>new ClientUpdates({userData:f.data,updateKeys:[],packageDirectory:f.paths.packages,currentVersion,packaged:true,
      detect:async()=>kind,validateCache:()=>{if (!online) throw new Error('offline');},
      fetchImpl:async url=>{
        if (url===releaseAPI) return Response.json({tag_name:'v'+v,draft:false,prerelease:false,assets:[asset]});
        assert.equal(url,asset.browser_download_url);
        downloads++;
        return new Response(body);
      },
      prepare:async options=>{prepared=options;return {};},restart:async()=>true,
    });
    let updater = create();
    assert.equal((await updater.command('check')).phase,'available');
    await updater.command('download',v);
    await updater.pendingDownload;
    assert.equal((await updater.command('status')).phase,'ready');
    await updater.close();
    updater = create();
    assert.equal((await updater.command('check')).phase,'ready');
    assert.equal(downloads,1);
    online=false;
    assert.equal((await updater.command('install',v)).phase,'error');
    assert.equal(prepared,undefined);
    online=true;
    await updater.command('install',v);
    assert.equal(prepared.file,path.join(f.paths.packages,name));
    assert.equal(prepared.readyFile,path.join(f.data,'client-updates','boot-'+v+'.ok'));
    await fs.access(fresh);
    await updater.close();
  }
});

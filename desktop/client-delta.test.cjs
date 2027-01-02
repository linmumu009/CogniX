'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {repository,releaseAPI}=require('./maintenance.cjs');
const {selectRelease,suffixes}=require('./client-release.cjs');
const {ClientUpdates}=require('./client-updates.cjs');
const {makeDelta}=require('../scripts/update-delta.cjs');

const previous='0.49.0',current='0.50.0';
const old=Buffer.concat(Array.from({length:512},(_,i)=>createHash('sha256').update('test'+i).digest()));
const next=Buffer.concat([Buffer.from('added'),old.subarray(4000),old.subarray(0,3900),Buffer.from('new tail')]);
const patch=makeDelta(old,next);
const sha=data=>createHash('sha256').update(data).digest('hex');

function metadata(kind='installer',data=patch) {
  const name='CogniX-'+current+'-'+suffixes[kind];
  const asset=(name,bytes)=>({name,browser_download_url:repository+'/releases/download/v'+current+'/'+name,
    state:'uploaded',size:bytes.length,digest:'sha256:'+sha(bytes)});
  return {tag_name:'v'+current,draft:false,prerelease:false,
    assets:[asset(name,next),asset(name+'.from-'+previous+'.delta',data)]};
}

async function setup(t,kind='installer',base=old,data=patch) {
  const userData=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-delta-'));
  const cache=path.join(userData,'client-updates','packages');
  const release=metadata(kind,data);
  const [full,delta]=release.assets;
  const baseFile=path.join(cache,'CogniX-'+previous+'-'+suffixes[kind]);
  const targetFile=path.join(cache,full.name);
  await fs.mkdir(cache,{recursive:true});
  if (base) await fs.writeFile(baseFile,base);
  const f={cache,release,baseFile,targetFile,requests:[],events:[],installed:false};
  f.open=(currentVersion=previous)=>new ClientUpdates({userData,currentVersion,updateKeys:[],detect:async()=>kind,packaged:true,
    notify:s=>f.events.push(s),fetchImpl:async(url,init)=>{
      if (url===releaseAPI) return Response.json(release);
      f.requests.push([url===delta.browser_download_url?'delta':'full',init.headers.Range]);
      if (url===delta.browser_download_url) return f.respond ? f.respond(init) : new Response(data);
      assert.equal(url,full.browser_download_url);
      return new Response(next);
    },prepare:async({file,sha256})=>{
      assert.equal(file,targetFile);
      assert.equal(sha256,sha(next));
      assert.deepEqual(await fs.readFile(file),next);
      return {dispose:async()=>{}};
    },restart:async()=>{f.installed=true;return true;}});
  f.client=f.open();
  f.download=async()=>{
    await f.client.command('check');
    await f.client.command('download',current);
    await f.client.pendingDownload;
    return f.client.snapshot();
  };
  t.after(async()=>{await f.client.close();await fs.rm(userData,{force:true,recursive:true});});
  return f;
}

test('only a single smaller upload from the exact tag, kind and installed version is eligible',()=>{
  const select=release=>selectRelease(release,previous,'installer');
  const data=metadata();
  assert.equal(select(data).delta.size,patch.length);
  assert.equal(selectRelease(data,'0.48.0','installer').delta,undefined);
  const [full,delta]=data.assets;
  for (const entry of [{size:next.length},{size:0},{size:99.5},{state:'new'},{digest:'sha256:invalid'},
    {name:'different.delta'},{browser_download_url:delta.browser_download_url+'?redirect=1'}]) {
    const chosen=select({...data,assets:[full,{...delta,...entry}]});
    assert.equal(chosen.delta,undefined);
    assert.equal(chosen.name,full.name);
  }
  assert.equal(select({...data,assets:[full,delta,delta]}).delta,undefined);
  assert.equal(makeDelta(old,Buffer.from('small new file')),null);
});

for (const kind of Object.keys(suffixes)) {
  test(kind+' reconstructs an exact file, rechecks it before install and rotates the cached base',async t=>{
    const f=await setup(t,kind);
    const state=await f.download();
    assert.equal(state.phase,'ready');
    assert.equal(state.transferMode,'delta');
    assert.equal(state.downloadedBytes,patch.length);
    assert.equal(state.received,next.length);
    assert.deepEqual(f.requests,[['delta',undefined]]);
    assert.equal(f.events.some(e=>JSON.stringify(e).includes('github.com')),false);
    assert.deepEqual(await fs.readFile(f.baseFile),old);
    await f.client.close();
    f.client=f.open();
    const ready=await f.client.command('check');
    assert.equal(ready.transferMode,'delta');
    assert.equal(ready.downloadedBytes,patch.length);
    assert.equal(f.requests.length,1);
    await f.client.command('install',current);
    assert(f.installed);
    await f.client.close();
    f.client=f.open(current);
    await f.client.initial;
    assert.deepEqual(await fs.readdir(f.cache),[path.basename(f.targetFile)]);
  });
}

test('empty cache and old releases use the original full transfer',async t=>{
  for (const base of [null,old]) {
    const f=await setup(t,'portable',base);
    if (base) f.release.assets.pop();
    const state=await f.download();
    assert.equal(state.transferMode,'full');
    assert.equal(state.phase,'ready');
    assert.deepEqual(f.requests,[['full',undefined]]);
  }
});

test('an unavailable or damaged patch, stale base, or bad reconstruction falls back once with honest network totals',async t=>{
  for (const problem of ['404','digest','base','output','bounds','count','trailing','magic']) {
    let p=Buffer.from(patch);
    if (problem==='output') p[p.length-1]^=1;
    if (problem==='bounds') p.writeUInt32LE(0xfffffffe,84);
    if (problem==='count') p.writeUInt32LE(0xffffffff,80);
    if (problem==='trailing') p=Buffer.concat([p,Buffer.from('!')]);
    if (problem==='magic') p[0]^=1;
    const f=await setup(t,'arm64',problem==='base'?Buffer.alloc(old.length):old,p);
    if (problem==='404') f.respond=()=>new Response(null,{status:404});
    if (problem==='digest') f.respond=()=>new Response(Buffer.alloc(p.length));
    const state=await f.download();
    assert.equal(state.phase,'ready',problem);
    assert.equal(state.transferMode,'fallback',problem);
    assert.equal(state.downloadedBytes,next.length+(problem==='404'?0:p.length),problem);
    assert.deepEqual(f.requests.map(entry=>entry[0]),['delta','full']);
    assert.deepEqual(await fs.readFile(f.targetFile),next);
    assert.equal((await fs.readdir(f.cache)).length,2);
  }
});

test('an interrupted delta survives process restart and resumes against the checked digest',async t=>{
  const f=await setup(t,'x64');
  const cut=37;
  f.respond=()=>new Response(new ReadableStream({
    start(c) {c.enqueue(patch.subarray(0,cut));},
    pull(c) {setTimeout(()=>c.error(Error('network lost')),50);}
  }));
  const failed=await f.download();
  assert.equal(failed.reason,'offline');
  await f.client.close();
  f.client=f.open();
  f.respond=()=>new Response(patch.subarray(cut),{status:206,
    headers:{'Content-Range':'bytes '+cut+'-'+(patch.length-1)+'/'+patch.length}});
  const state=await f.download();
  assert.equal(state.phase,'ready');
  assert.equal(state.transferMode,'delta');
  assert.equal(state.resumedBytes,cut);
  assert.equal(state.downloadedBytes,patch.length-cut);
  assert.deepEqual(f.requests,[['delta',undefined],['delta','bytes='+cut+'-']]);
  assert.deepEqual(await fs.readFile(f.targetFile),next);
});

test('a partially transferred fallback continues without retrying the patch',async t=>{
  const f=await setup(t);
  const cut=91;
  await fs.writeFile(f.targetFile+'.'+sha(next)+'.part',next.subarray(0,cut));
  assert.equal((await f.download()).phase,'ready');
  assert.deepEqual(f.requests,[['full','bytes='+cut+'-']]);
});

test('a disk error during reconstruction preserves the verified patch for a local retry',async t=>{
  const f=await setup(t);
  await f.client.initial;
  let fail=true;
  f.client.validateCache=async()=>{
    if (fail && (await fs.readdir(f.cache)).some(name=>/\.[\da-f-]{36}\.part$/.test(name))) {
      fail=false;
      throw Object.assign(Error('disk full'),{code:'ENOSPC'});
    }
  };
  assert.equal((await f.download()).reason,'disk');
  assert.deepEqual(await fs.readFile(f.targetFile+'.'+sha(patch)+'.part'),patch);
  const state=await f.download();
  assert.equal(state.phase,'ready');
  assert.equal(state.downloadedBytes,0);
  assert.equal(state.resumedBytes,patch.length);
  assert.deepEqual(f.requests,[['delta',undefined]]);
  assert.deepEqual(await fs.readFile(f.targetFile),next);
  assert.equal((await fs.readdir(f.cache)).length,2);
});

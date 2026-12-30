'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createCodexModelReader} = require('./codex-models.cjs');

async function fixture(t,options={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-models-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const home=path.join(root,'profile'),project=path.join(root,'project'),cwd=path.join(project,'sub');
  const managed=path.join(root,'cli');
  for (const dir of [home,cwd,path.join(project,'.codex'),path.join(managed,'codex')])
    await fs.mkdir(dir,{recursive:true});
  const paths={env:{CODEX_HOME:home,COGNIX_USER_HARNESS_DIR:managed}};
  let calls=0,clock=0;
  const reader=createCodexModelReader({now:()=>clock,load:async()=>({settings:{status:'ready',model:String(++calls)}}),...options});
  return {home,project,cwd,managed,paths,reader,read:async (dir=cwd)=>(await reader.read(paths,dir)).model,
    advance:ms=>{clock+=ms;}};
}

test('model metadata expires without sliding and is isolated by profile, workspace and CLI',async t=>{
  const {read,project,advance,paths,reader}=await fixture(t,{limit:2});
  assert.equal(await read(),'1');
  advance(29999);
  assert.equal(await read(),'1');
  advance(1);
  assert.equal(await read(),'2');
  assert.equal(await read(project),'3');
  assert.equal(await read(),'2');
  paths.env.COGNIX_MANAGED_ONLY='1';
  assert.equal(await read(),'4');
  delete paths.env.COGNIX_MANAGED_ONLY;
  assert.equal(await read(),'2');
  assert.equal(await read(project),'5','least recently used workspace evicted');
  paths.env.CODEX_HOME=project;
  assert.equal(await read(project),'6');
  reader.clear();
  assert.equal(await read(project),'7');
});

test('changes to global or inherited project config, login, catalog and installation invalidate metadata',async t=>{
  const {read,home,project,managed}=await fixture(t);
  let index=1;
  for (const file of [path.join(home,'config.toml'),path.join(project,'.codex','config.toml'),
    path.join(home,'models_cache.json'),path.join(home,'auth.json'),path.join(managed,'codex','distribution.json')]) {
    assert.equal(await read(),String(index));
    await fs.writeFile(file,'changed');
    assert.equal(await read(),String(++index));
  }
});

test('partial lists, custom catalog paths and exceptions always retry',async t=>{
  let calls=0;
  const {read}=await fixture(t,{load:async()=>{
    calls++;
    if (calls===1) throw new Error('not installed');
    return {settings:{status:calls===2 ? 'unavailable' : 'ready',model:String(calls)},customCatalog:calls===3};
  }});
  await assert.rejects(read(),/not installed/);
  for (const result of ['2','3','4','4']) assert.equal(await read(),result);
});

test('in-flight clear cannot resurrect stale defaults or replace a newer read',async t=>{
  const waiting=Promise.withResolvers(),loaded=Promise.withResolvers();
  let calls=0;
  const {read,reader}=await fixture(t,{load:async()=>{
    const model=String(++calls);
    if (calls===1) {waiting.resolve();await loaded.promise;}
    return {settings:{status:'cli',model}};
  }});
  const first=read();
  await waiting.promise;
  reader.clear();
  assert.equal(await read(),'2');
  loaded.resolve();
  assert.equal(await first,'1');
  assert.equal(await read(),'2');
});

test('configuration changes during the read and cancelled probes cannot populate the cache',async t=>{
  let calls=0;
  const {read,reader,paths,cwd,home}=await fixture(t,{load:async()=>{
    if (++calls===1) await fs.writeFile(path.join(home,'config.toml'),'changed');
    return {settings:{status:'ready',model:String(calls)}};
  }});
  assert.equal(await read(),'1');
  assert.equal(await read(),'2');
  await assert.rejects(reader.read(paths,cwd,AbortSignal.abort()),{name:'AbortError'});
  assert.equal(await read(),'2');
});

test('cancelling the last reader stops a pending query, while a shared picker can finish',async t=>{
  const started=Promise.withResolvers(),shared=Promise.withResolvers(),finish=Promise.withResolvers();
  let calls=0,child;
  const {reader,paths,cwd,read}=await fixture(t,{load:async(_paths,_cwd,signal)=>{
    const model=String(++calls);
    child=signal;
    if (calls===1) {
      started.resolve();
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    } else {shared.resolve();await finish.promise;}
    return {settings:{status:'ready',model}};
  }});
  const first=new AbortController();
  const pending=reader.read(paths,cwd,first.signal);
  await started.promise;
  first.abort();
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(child.aborted,true);

  const picker=read();
  await shared.promise;
  const second=new AbortController();
  const subscribed=Promise.withResolvers();
  const listen=second.signal.addEventListener.bind(second.signal);
  t.mock.method(second.signal,'addEventListener',(...args)=>{listen(...args);subscribed.resolve();});
  const turn=reader.read(paths,cwd,second.signal);
  await subscribed.promise;
  second.abort();
  await assert.rejects(turn,{name:'AbortError'});
  assert.equal(child.aborted,false);
  finish.resolve();
  assert.equal(await picker,'2');
  assert.equal(await read(),'2');
});

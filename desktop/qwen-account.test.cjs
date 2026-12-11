'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {QwenSubscriptionAccount,qwenAccountId} = require('./qwen-account.cjs');
const {dispatchCore} = require('../build/shared/desktop-ipc.js');

async function fixture(t,overrides) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-qwen-account-'));
  t.after(() => fs.rm(temp,{recursive:true,force:true,maxRetries:3}));
  const root = path.join(temp,'provider-sessions','qwen-subscription'), filename = path.join(temp,'account.json');
  const opts = {filename,root,stopRuns:async () => {},onChange:() => {},
    authorize:async revision => {
      await fs.mkdir(path.join(root,revision),{recursive:true});
      return {modelId:'qwen-test',accessToken:'must-not-be-saved'};
    },...overrides};
  const account = new QwenSubscriptionAccount(opts);
  await account.init();
  return {account,root,filename,opts};
}

test('subscription registration survives restart and only resolves the exact model, CLI and revision',async t => {
  const {account,filename,opts,root} = await fixture(t);
  await account.signIn('window1');
  const [row] = account.list();
  assert.deepEqual(JSON.parse(await fs.readFile(filename)),{model:'qwen-test',revision:row.revision});
  assert.equal((await dispatchCore('providers:list',[],() => [row])).ok,true);
  assert.equal((await dispatchCore('providers:list',[],() => [{...row,refreshToken:'private'}])).ok,false);
  assert.equal((await dispatchCore('qwen-subscription:signin',['other-url'],assert.fail)).ok,false);
  const restored = new QwenSubscriptionAccount(opts);await restored.init();
  const route = {harness:'qwen',model:'qwen-test',providerId:qwenAccountId,providerRevision:row.revision};
  assert.equal(restored.resolve(route).revision,row.revision);
  for (const edit of [{harness:'codex'},{model:'other'},{providerId:''},{providerRevision:undefined}])
    assert.throws(() => restored.resolve({...route,...edit}),/重新选择/);
  assert.throws(() => restored.signIn('window2'),/断开/);
  await restored.disconnect(row.revision);assert.deepEqual(await fs.readdir(root),[]);
  await restored.signIn('window2');
  assert.throws(() => restored.resolve(route),/重新选择/);
  await assert.rejects(restored.disconnect(row.revision),/重新确认/);
  assert.equal(restored.list().length,1);
});

test('cancelling a login cleans only that window’s new subscription profile',async t => {
  const {account,root} = await fixture(t);
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  account.authorize = async (revision,signal) => {
    await fs.mkdir(path.join(root,revision),{recursive:true});
    started.resolve(); await finish.promise; signal.throwIfAborted(); return {modelId:'qwen-test'};
  };
  const login = account.signIn('first');
  const rejected = assert.rejects(login,/取消/);
  await started.promise;
  await account.cancel('second');
  assert.throws(() => account.signIn('second'),/正在进行/);
  const cancelled = account.cancel('first');
  finish.resolve();await Promise.all([rejected,cancelled]);
  assert.deepEqual(account.list(),[]);assert.deepEqual(await fs.readdir(root),[]);
});

test('disconnect blocks new turns before waiting for an active turn to stop',async t => {
  const stopped = Promise.withResolvers();
  const {account} = await fixture(t,{stopRuns:() => stopped.promise});
  await account.signIn(1); const [row] = account.list();
  const ending = account.disconnect(row.revision);
  assert.deepEqual(account.list(),[]);
  assert.throws(() => account.resolve({harness:'qwen',model:'qwen-test',providerRevision:row.revision,providerId:row.id}));
  stopped.resolve();await ending;
});

test('an interrupted registration is cleared without reading credentials or touching other profiles',async t => {
  const {account,root,opts} = await fixture(t);
  await account.signIn(1);
  const [row] = account.list();
  const abandoned='00000000-0000-4000-8000-000000000000';
  await fs.mkdir(path.join(root,abandoned));await fs.mkdir(path.join(root,'other'));
  const sibling = path.join(root,'..','native-qwen.txt');await fs.writeFile(sibling,'unrelated');
  const restored = new QwenSubscriptionAccount(opts);await restored.init();
  assert.deepEqual((await fs.readdir(root)).sort(),[row.revision,'other'].sort());
  assert.equal(await fs.readFile(sibling,'utf8'),'unrelated');
  await restored.disconnect(row.revision);
  await fs.writeFile(opts.filename,JSON.stringify({model:'qwen-test',revision:row.revision}));
  const missing = new QwenSubscriptionAccount(opts);await missing.init();
  assert.deepEqual(missing.list(),[]);
});

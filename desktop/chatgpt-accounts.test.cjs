'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {ChatGPTAccounts} = require('./chatgpt-accounts.cjs');

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-accounts-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const filename = path.join(root,'accounts.json');
  // Exercise the store's encrypted-record boundary with a disposable key.
  const secret = crypto.randomBytes(32);
  const storage = {isEncryptionAvailable:() => true,encryptString(value) {
    const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm',secret,iv);
    return Buffer.concat([iv,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()]);
  },decryptString(bytes) {
    const cipher = crypto.createDecipheriv('aes-256-gcm',secret,bytes.subarray(0,12));
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]).toString();
  }};
  const authorizations = [];
  const oauth = {
    async authorize({hostId,previous,registrationId}) {
      authorizations.push({hostId,previous});
      return {issuer:'https://auth.openai.com', clientId:previous?.clientId || registrationId || 'client-'+authorizations.length,
        subject:'user', email:'test@example.invalid', workspace:'', idToken:'opaque-test-identity',
        accessToken:'opaque-test-access',refreshToken:'opaque-test-refresh',expiresAt:Date.now()+3600000};
    }, async models() { return [{id:'test-model',name:'Example'}]; },
    async refresh() { throw new Error('unexpected refresh'); }, async revoke() {},
  };
  return {store:new ChatGPTAccounts(filename,storage,oauth),filename,storage,oauth,authorizations};
}

test('same-email registrations stay distinct, survive restart, and keep credentials out of public data', async t => {
  const {store,filename,storage,oauth,authorizations} = await setup(t);
  const a = await store.signIn(), b = await store.signIn();
  assert.ok(a.welcome); assert.ok(!b.welcome); assert.notEqual(a.id,b.id);
  assert.match(authorizations[0].hostId,/^urn:uuid:/);
  assert.equal(authorizations[0].hostId,authorizations[1].hostId);
  assert.doesNotMatch(await fs.readFile(filename,'utf8'), /opaque-test/);
  const restored = new ChatGPTAccounts(filename,storage,oauth);
  const list = await restored.list();
  assert.equal(list.accounts.length,2); assert.notEqual(list.accounts[0].name,list.accounts[1].name);
  assert.doesNotMatch(JSON.stringify(list),/opaque-test|clientId|subject/);
  await restored.select(a.id);
  assert.equal((await restored.list()).active,a.id);
  assert.equal((await restored.resolve(a.id,'test-model')).baseUrl,'https://api.openai.com/v1');
  await assert.rejects(restored.resolve(a.id,'other-model'),/模型/);
  assert.deepEqual(await restored.disconnect(a.id),{revoked:true});
  await assert.rejects(restored.resolve(a.id,'test-model'),/重新连接/);
  assert.equal((await restored.list()).active,b.id);
  assert.equal((await restored.signIn(a.id)).id,a.id);
  assert.equal(authorizations.at(-1).previous.clientId,'client-1');
  assert.ok(!authorizations.at(-1).previous.idToken);
});

test('expired authorization code opens one fresh attempt with the issued registration', async t => {
  const {store,oauth,filename} = await setup(t);
  const succeed = oauth.authorize;
  const rounds = [];
  oauth.authorize = async input => {
    rounds.push({registration:input.registrationId,host:input.hostId});
    if (rounds.length === 1) {
      await input.onRegistration('issued-on-first-round');
      throw Object.assign(new Error('code rejected'),{code:'exchange_grant'});
    }
    assert.deepEqual(await store.list(),{active:null,accounts:[]});
    return succeed(input);
  };
  const {id} = await store.signIn();
  assert.equal(rounds.length,2);
  assert.equal(rounds[0].registration,undefined);
  assert.equal(rounds[1].registration,'issued-on-first-round');
  assert.equal(rounds[0].host,rounds[1].host);
  assert.equal((await store.list()).active,id);
  assert.deepEqual((await store.list()).accounts[0].models,[{id:'test-model',name:'Example'}]);
  assert.equal(JSON.parse(await fs.readFile(filename)).pendingRegistration,undefined);
});

test('twice-rejected codes retain only a public registration for restart, isolated from existing accounts', async t => {
  const {store,oauth,storage,filename} = await setup(t);
  const {id} = await store.signIn();
  const succeed = oauth.authorize;
  const rounds = [];
  oauth.authorize = async input => {
    rounds.push(input.registrationId);
    await input.onRegistration('new-registration');
    throw Object.assign(new Error('expired'),{code:'exchange_grant'});
  };
  await assert.rejects(store.signIn(),{code:'exchange_grant'});
  assert.deepEqual(rounds,[undefined,'new-registration']);
  const restored = new ChatGPTAccounts(filename,storage,oauth);
  assert.equal((await restored.list()).active,id);
  assert.doesNotMatch(JSON.stringify(await restored.list()),/new-registration/);
  const saved = JSON.parse(await fs.readFile(filename));
  assert.equal(saved.pendingRegistration,'new-registration');
  assert.equal(saved.accounts.length,1);
  assert.doesNotMatch(JSON.stringify(saved),/opaque-test/);
  const next = [];
  oauth.authorize = input => {next.push(input.registrationId); return succeed(input);};
  await restored.signIn(id);
  await restored.signIn();
  await restored.signIn();
  assert.deepEqual(next,['client-1','new-registration',undefined]);
});

test('unrecognized client is discarded and generic token errors do not retry', async t => {
  const {store,oauth} = await setup(t);
  const calls = [];
  oauth.authorize = async input => {
    calls.push(input.registrationId);
    await input.onRegistration('rejected-client');
    throw Object.assign(new Error('failed'),{code:calls.length === 1 ? 'exchange_client' : 'http'});
  };
  await assert.rejects(store.signIn(),{code:'exchange_client'});
  await assert.rejects(store.signIn(),{code:'http'});
  assert.deepEqual(calls,[undefined,undefined]);
  assert.deepEqual(await store.list(),{active:null,accounts:[]});
});

test('cancelling during a rejected exchange prevents a new browser authorization', async t => {
  const {store,oauth} = await setup(t);
  let calls = 0;
  oauth.authorize = async input => {
    calls++;
    await input.onRegistration('public-registration');
    store.cancel('main');
    throw Object.assign(new Error('expired'),{code:'exchange_grant'});
  };
  await assert.rejects(store.signIn(undefined,'main'),/取消/);
  assert.equal(calls,1);
  assert.deepEqual(await store.list(),{active:null,accounts:[]});
});

test('parallel turns refresh once; rotated grants survive catalog failure and restart', async t => {
  const {store,filename,storage,oauth} = await setup(t);
  const authorize = oauth.authorize;
  oauth.authorize = async input => ({...await authorize(input), expiresAt:0});
  let refreshes = 0;
  oauth.refresh = async old => ({...old,accessToken:'new-access',refreshToken:'rotation-'+(++refreshes),expiresAt:Date.now()+3600000});
  const {id} = await store.signIn();
  const [a,b] = await Promise.all([store.resolve(id,'test-model'),store.resolve(id,'test-model')]);
  assert.equal(refreshes,1); assert.equal(a.apiKey,b.apiKey); assert.equal(a.apiKey,'new-access');
  const restored = new ChatGPTAccounts(filename,storage,oauth);
  const unauthorized = Object.assign(new Error('需要重新授权'),{code:'reauth'});
  let catalogReads = 0;
  oauth.models = async () => { throw ++catalogReads === 1 ? unauthorized : new Error('temporary network error'); };
  await assert.rejects(restored.refreshModels(id));
  assert.equal(refreshes,2);
  assert.equal((await restored.list()).accounts[0].connected,true);
  assert.deepEqual((await restored.list()).accounts[0].models,[]);
  oauth.models = async () => {throw unauthorized;};
  oauth.refresh = async old => {assert.equal(old.refreshToken,'rotation-2');throw unauthorized;};
  await assert.rejects(restored.refreshModels(id));
  assert.equal((await store.list()).accounts[0].connected,false);
});

test('account catalogs stay isolated and authorization failures update all public state', async t => {
  const {store,oauth} = await setup(t);
  let changes=0;
  store.onChanged=() => {changes++;};
  oauth.models=async grant => [{id:grant.clientId,name:grant.clientId}];
  const a=await store.signIn(), b=await store.signIn();
  await assert.rejects(store.resolve(a.id,'client-2'),/模型/);
  assert.equal((await store.resolve(b.id,'client-2')).model,'client-2');
  let before=changes;
  const invalid=Object.assign(new Error('requires login'),{code:'reauth'});
  oauth.refresh=async grant=>({...grant,expiresAt:Date.now()+3600000});
  oauth.models=async () => {throw invalid;};
  await assert.rejects(store.refreshModels(b.id),{code:'reauth'});
  assert.ok(changes>before);
  const list=await store.list();
  assert.equal(list.active,a.id);
  assert.equal(list.accounts[1].connected,false);
  assert.deepEqual(list.accounts[1].models,[]);
  await assert.rejects(store.resolve(b.id,'client-2'),/重新连接/);
  assert.equal((await store.resolve(a.id,'client-1')).model,'client-1');
  oauth.models=async () => [];
  await store.refreshModels(a.id);
  await assert.rejects(store.resolve(a.id,'client-1'),/刷新账号模型/);
  oauth.models=async () => [{id:'new-model'}];
  await store.refreshModels(a.id);

  before=changes;
  oauth.models=async () => {throw Object.assign(new Error('permission denied'),{code:'permission'});};
  await assert.rejects(store.refreshModels(a.id),{code:'permission'});
  assert.ok(changes>before);
  assert.equal((await store.list()).accounts[0].connected,true);
  await assert.rejects(store.resolve(a.id,'new-model'),/刷新账号模型/);
  oauth.models=async () => {throw invalid;};
  await assert.rejects(store.signIn(a.id),{code:'reauth'});
  assert.equal((await store.list()).active,null);
});

test('disconnected legacy records do not expose cached models and a new grant fetches its own catalog', async t => {
  const {store,oauth,filename}=await setup(t);
  const {id}=await store.signIn();
  const old=JSON.parse(await fs.readFile(filename,'utf8'));
  delete old.accounts[0].secret;
  await fs.writeFile(filename,JSON.stringify(old));
  const list=await store.list();
  assert.equal(list.active,null);
  assert.deepEqual(list.accounts[0].models,[]);
  oauth.models=async () => {throw new Error('offline');};
  assert.equal((await store.signIn(id)).catalogError,'offline');
  const account=(await store.list()).accounts[0];
  assert.equal(account.connected,true);
  assert.equal(account.authState,'connected');
  assert.equal(account.catalogState,'error');
  assert.deepEqual(account.models,[]);
  await assert.rejects(store.resolve(id,'test-model'),/刷新账号模型/);
  oauth.models=async () => [{id:'updated'}];
  await store.refreshModels(id);
  assert.equal((await store.resolve(id,'updated')).model,'updated');
});

test('login publishes saved credentials before catalog I/O and retries a persistent catalog error',async t => {
  const {store,oauth,storage,filename}=await setup(t);
  const authorize=oauth.authorize;
  oauth.authorize=input => {input.onCallback();return authorize(input);};
  let started, finish;
  const fetching=new Promise(resolve=>{started=resolve;});
  const catalog=new Promise(resolve=>{finish=resolve;});
  oauth.models=async () => {started();await catalog;throw new Error('Catalog offline');};
  const phases=[];
  const signIn=store.signIn(undefined,'main',phase=>phases.push(phase));
  await fetching;
  try {
    assert.deepEqual(phases,['browser','callback','saving','saved']);
    const list=await store.list();
    assert.equal(list.accounts[0].authState,'connected');
    assert.equal(list.accounts[0].catalogState,'unloaded');
    assert.deepEqual(list.accounts[0].models,[]);
    assert.doesNotMatch(JSON.stringify(list),/opaque-test/);
  } finally {finish();}
  const {id,catalogError}=await signIn;
  assert.equal(catalogError,'Catalog offline');
  const restarted=new ChatGPTAccounts(filename,storage,oauth);
  assert.equal((await restarted.list()).accounts[0].catalogState,'error');
  oauth.models=async () => [{id:'restored'}];
  await restarted.refreshModels(id);
  assert.equal((await restarted.list()).accounts[0].catalogState,'ready');
  assert.equal((await restarted.resolve(id,'restored')).model,'restored');
  await restarted.disconnect(id);
  const signedOut=(await restarted.list()).accounts[0];
  assert.equal(signedOut.authState,'signed-out');
  assert.equal(signedOut.catalogState,'unavailable');
  assert.deepEqual(signedOut.models,[]);
});

test('only the initiating window can cancel sign-in; disconnecting another account preserves it', async t => {
  const {store,oauth}=await setup(t);
  const {id}=await store.signIn();
  let abort,started;
  const ready=new Promise(resolve=>{started=resolve;});
  oauth.authorize=({signal})=>new Promise((_,reject)=>{
    abort=signal;
    signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true});
    started();
  });
  const pending=store.signIn(undefined,'main');
  await ready;
  store.cancel('quick');
  await store.disconnect(id);
  assert.equal(abort.aborted,false);
  store.cancel('main');
  await assert.rejects(pending,/cancelled/);
});

test('cancelled or mismatched identity cannot replace an existing connection', async t => {
  const {store,oauth} = await setup(t);
  const {id} = await store.signIn();
  oauth.authorize = async previous => ({...previous.previous, subject:'other'});
  await assert.rejects(store.signIn(id),/不符/);
  assert.equal((await store.resolve(id,'test-model')).apiKey,'opaque-test-access');
  let ready;
  const started = new Promise(resolve => {ready = resolve;});
  oauth.authorize = ({signal}) => new Promise((_,reject) => {
    signal.addEventListener('abort',() => reject(new Error('已取消')), {once:true}); ready();
  });
  const attempt = store.signIn();
  await started;
  await assert.rejects(store.signIn(),/正在登录/);
  store.cancel(); await assert.rejects(attempt,/取消/);
  assert.equal((await store.list()).accounts.length,1);
});

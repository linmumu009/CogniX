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
    async authorize({hostId,previous}) {
      authorizations.push({hostId,previous});
      return {issuer:'https://auth.openai.com', clientId:previous?.clientId || 'client-'+authorizations.length,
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
  oauth.models = async () => { throw unauthorized; };
  await assert.rejects(restored.refreshModels(id));
  assert.equal(refreshes,2);
  oauth.refresh = async old => {assert.equal(old.refreshToken,'rotation-2');throw unauthorized;};
  await assert.rejects(restored.refreshModels(id));
  assert.equal((await store.list()).accounts[0].connected,false);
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

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createAccountUsage,usagePages} = require('./account-usage.cjs');

const fail = async () => assert.fail('Unexpected account or provider access');
function service(extra = {}) {
  return createAccountUsage({chatgpt:{list:fail},providers:{list:fail,resolve:fail},rpc:fail,
    fetchImpl:fail,bridge:() => ({}),workspace:'test-workspace',...extra});
}
const codex = {harness:'codex'};
const rpc = lookup => async (_paths, _cwd, work) => work(lookup);
const signedIn = {requiresOpenaiAuth:true, account:{type:'chatgpt',email:'test@example.test',planType:'plus'}};

test('Qwen subscription status reads the local registration without requesting credentials or guessing quota',async () => {
  const api = service({qwenAccount:{list:() => [{id:'qwen:subscription'}]}});
  const result = await api.read({harness:'qwen',providerId:'qwen:subscription'});
  assert.equal(result.source,'qwen-subscription');
  assert.equal(result.state,'authorized');
  assert.equal(result.plan,null);
  assert.deepEqual(result.windows,[]);
  await assert.rejects(api.read({harness:'codex',providerId:'qwen:subscription'}),/Qwen/);
});

test('reports native Codex plan, quota windows and exact credit balances without duplicating legacy data', async () => {
  const read = service({rpc:rpc(async (method,params) => {
    if (method === 'account/read') {assert.deepEqual(params,{refreshToken:false});return signedIn;}
    assert.equal(method,'account/rateLimits/read');assert.equal(params,null);
    const quota = {limitId:'codex',limitName:'Codex',primary:{usedPercent:0,windowDurationMins:300,resetsAt:1700000000},
      secondary:{usedPercent:61,windowDurationMins:10080,resetsAt:null},credits:{unlimited:false,hasCredits:true,balance:'13.50'}};
    return {rateLimits:quota,rateLimitsByLimitId:{codex:quota,other:{primary:{usedPercent:45}}}};
  })});
  const result = await read.read(codex);
  assert.equal(result.state,'authorized');assert.equal(result.plan,'plus');assert.equal(result.account,'test@example.test');
  assert.equal(result.workspace,null);assert.deepEqual(result.windows.map(w=>w.usedPercent),[0,61,45]);
  assert.equal(result.windows[0].resetsAt,1700000000000);assert.equal(result.windows[2].resetsAt,null);
  assert.deepEqual(result.credits,[{bucket:'Codex',unlimited:false,hasCredits:true,balance:'13.50'}]);
});

test('rate-limit failures preserve known native identity without inventing a limit', async () => {
  const usage = service({rpc:rpc(async method => {
    if (method === 'account/read') return signedIn;
    throw Error('arbitrary upstream diagnostic');
  })});
  const info = await usage.read(codex);
  assert.equal(info.account,signedIn.account.email);assert.deepEqual(info.windows,[]);
  assert.deepEqual(info.notes,['limits-unavailable']);
});

test('native custom providers, API keys and signed-out authorizations do not query subscription quotas', async () => {
  for (const [identity,state] of [[{...signedIn,requiresOpenaiAuth:false},'unknown'],
    [{requiresOpenaiAuth:true,account:{type:'apiKey'}},'api-key'],[{requiresOpenaiAuth:true,account:null},'signed-out']]) {
    const calls = [];
    const result = await service({rpc:rpc(async name => {calls.push(name);return identity;})}).read(codex);
    assert.deepEqual(calls,['account/read']);assert.equal(result.state,state);assert.equal(result.account,null);
    assert.equal(result.plan,null);assert.deepEqual(result.windows,[]);
  }
});

test('SIWC selects the exact local account and never queries native Codex or borrows another subscription plan', async () => {
  const accounts = [{id:'chatgpt:first',name:'First',email:'one@example.test',workspace:'First workspace',connected:true},
    {id:'chatgpt:second',name:'Second',email:'two@example.test',workspace:'',connected:false}];
  const svc = service({chatgpt:{list:async () => ({active:accounts[0].id,accounts})}});
  const info = await svc.read({...codex,providerId:'chatgpt:second'});
  assert.equal(info.account,accounts[1].email);assert.equal(info.state,'signed-out');assert.equal(info.workspace,null);
  assert.equal(info.plan,null);assert.deepEqual(info.windows,[]);assert.equal(info.usagePage,'chatgpt');
  await assert.rejects(svc.read({harness:'qwen',providerId:'chatgpt:first'}), /Codex/);
  await assert.rejects(svc.read({...codex,providerId:'chatgpt:missing'}), /已不存在/);
});

const deepseek = {id:'custom-id',revision:'v1',name:'D',baseUrl:'https://api.deepseek.com/v1',hasKey:true,models:[{id:'model'}]};
const usage = {balance_infos:[{currency:'CNY',total_balance:'0.00',granted_balance:'0.00',topped_up_balance:'0.00'}],is_available:false};
function credentialService(fetchImpl,row=deepseek,credential=row) {
  return service({fetchImpl,providers:{list:async () => [row],resolve:async () => ({...credential,apiKey:'dummy-key'})}});
}

test('DeepSeek balance is exact, account-specific and separate from native CLI quotas', async () => {
  const svc = credentialService(async (url, options) => {
    assert.equal(url,'https://api.deepseek.com/user/balance');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.authorization,'Bearer dummy-key');
    return Response.json(usage);
  });
  const result = await svc.read({harness:'qwen',providerId:deepseek.id});
  assert.deepEqual(result.balances,[{currency:'CNY',total:'0.00',granted:'0.00',purchased:'0.00'}]);
  assert.equal(result.plan,null);assert.equal(result.account,null);assert.equal(result.state,'key-verified');
  assert.deepEqual(result.notes,['balance-insufficient']);assert.ok(!JSON.stringify(result).includes('dummy-key'));
});

test('only a matching, unchanged official connection can request a balance', async () => {
  const responses={...deepseek,protocol:'openai-responses',baseUrl:'https://api.deepseek.com'};
  const request={harness:'codex',providerId:responses.id};
  assert.equal((await credentialService(async()=>Response.json(usage),responses).read(request)).state,'key-verified');
  await assert.rejects(credentialService(fail,responses,deepseek).read(request),/已更改/);
  for (const url of ['https://api.deepseek.com.attacker.invalid/v1','https://api.deepseek.com/other/v1','http://127.0.0.1/v1']) {
    const row = {...deepseek,id:'deepseek',name:'DeepSeek',baseUrl:url};
    const info = await service({providers:{list:async () => [row],resolve:fail}}).read({...codex,providerId:row.id});
    assert.deepEqual(info.balances,[]);assert.deepEqual(info.notes,['provider-unavailable']);
  }
  const changed = credentialService(fail,deepseek,{...deepseek,revision:'v2'});
  await assert.rejects(changed.read({harness:'qwen',providerId:deepseek.id}),/已更改/);
  const denied = await credentialService(async () => new Response(null,{status:401})).read({...codex,providerId:deepseek.id});
  assert.deepEqual(denied.notes,['balance-denied']);assert.deepEqual(denied.balances,[]);
  assert.equal(denied.state,'saved-key');
});

test('native Gemini, Qwen and Step do not expose local session statistics as provider quotas', async () => {
  for (const harness of ['gemini','qwen','stepcode']) {
    const info = await service().read({harness});
    assert.equal(info.plan,null);assert.deepEqual(info.notes,['native-'+harness]);
    assert.deepEqual(info.windows,[]);assert.deepEqual(info.balances,[]);
  }
  assert.ok(Object.values(usagePages).every(url => new URL(url).protocol === 'https:'));
});

const root = path.resolve(__dirname,'..');
const bundled = path.join(root,'build','harnesses');
const executable = path.join(root,'native','target','release',process.platform==='win32' ? 'cognix-bridge.exe':'cognix-bridge');
test('bundled native Codex reports signed out in an isolated, credential-free home', {
  skip:process.platform !== 'win32' || !fs.existsSync(executable) || !fs.existsSync(path.join(bundled,'codex','distribution.json')),
}, async t => {
  const temp = await fs.promises.realpath(os.tmpdir());
  const home = await fs.promises.mkdtemp(path.join(temp,'cognix-quota-test-'));
  t.after(async () => {
    const directory = await fs.promises.realpath(home);
    if (path.dirname(directory) === temp && path.basename(directory).startsWith('cognix-quota-test-'))
      await fs.promises.rm(directory,{recursive:true,force:true,maxRetries:4});
  });
  await fs.promises.writeFile(path.join(home,'config.toml'),'cli_auth_credentials_store="file"\n[analytics]\nenabled=false\n');
  const env = {CODEX_HOME:home,HOME:home,USERPROFILE:home,COGNIX_HARNESS_DIR:bundled,COGNIX_USER_HARNESS_DIR:home};
  for (const key of ['SystemRoot','Path','TEMP','TMP','ComSpec','PATHEXT']) if (process.env[key]) env[key]=process.env[key];
  const info = await createAccountUsage({workspace:home,bridge:() => ({executable,env})}).read(codex);
  assert.equal(info.state,'signed-out');assert.equal(info.plan,null);assert.deepEqual(info.windows,[]);
});

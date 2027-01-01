'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {randomBytes, createCipheriv, createDecipheriv} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {ProviderStore, providerEndpoints, providerTemplates, portableProvider} = require('./providers.cjs');
const {providerEnvironment} = require('./provider-runtime.cjs');
const {prepareZCodeProvider} = require('./zcode-provider.cjs');
const {bailianMessagesRoute} = require('../build/shared/model-capabilities.js');

const testKey = 'unit-test-credential';

test('ZCode isolates per-turn keys, restricts the target model and never follows redirects',async t=>{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cx-keys-'));
  const calls = [];
  const server = createServer((req,res)=>{
    calls.push([req.url,req.headers.authorization]);
    res.writeHead(307,{location:'/other'}).end();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const cleanup = [];
  t.after(async()=>{
    await Promise.all(cleanup.map(fn=>fn()));
    server.close();server.closeAllConnections();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const provider = {id:'api',protocol:'openai-chat',revision:'r',apiKey:testKey,
    baseUrl:'http://127.0.0.1:'+server.address().port+'/gateway/v1'};
  const request = {model:'model'};
  async function open() {
    const env = providerEnvironment({env:{},providerDirectory:dir},'zcode',request.model,provider);
    await prepareZCodeProvider({paths:{env},request,provider,cleanup});
    const raw = await fs.readFile(env.COGNIX_PROVIDER_ZCODE_CONFIG,'utf8');
    assert.ok(!raw.includes(testKey) && !JSON.stringify(env).includes(testKey));
    const {access,api} = JSON.parse(raw).config.providerConfigRules.providerRules[0].config;
    return {file:env.COGNIX_PROVIDER_ZCODE_CONFIG,key:access.apiKey,url:api.baseUrl};
  }
  const a = await open(), b = await open();
  const post = (key,model,url='/chat/completions')=>fetch(a.url+url,{method:'POST',
    headers:{authorization:'Bearer '+key},body:JSON.stringify({model})}).then(res=>res.status);
  assert.equal(await post(b.key,'model'),403);
  assert.equal(await post(a.key,'other'),400);
  assert.equal(await post(a.key,'model','/responses'),403);
  assert.equal(calls.length,0);
  assert.equal(await post(a.key,'model'),502);
  assert.deepEqual(calls,[['/gateway/v1/chat/completions','Bearer '+testKey]]);
  await cleanup.shift()();
  await assert.rejects(fs.access(a.file),{code:'ENOENT'});
  await fs.access(b.file);
  await assert.rejects(post(a.key,'model'));
});
const masterKey = randomBytes(32);
const keychain = {
  isEncryptionAvailable:() => true,
  encryptString(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', masterKey, iv);
    const content = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), content]);
  },
  decryptString(value) {
    const cipher = createDecipheriv('aes-256-gcm', masterKey, value.subarray(0, 12));
    cipher.setAuthTag(value.subarray(12, 28));
    return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString();
  },
};

async function setup(t, secrets = keychain) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cognix-providers-'));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'providers.json');
  return {file, store:new ProviderStore(file, secrets)};
}

async function gateway(t, handler) {
  const server = createServer((req, res) => {
    // Throwing inside a request listener would leave fetch hanging on failed assertions.
    try { handler(req, res); }
    catch (error) { res.statusCode = 500; res.end(String(error)); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

const sample = {id:'gateway', name:'测试', protocol:'openai-responses',
  baseUrl:'https://example.test', models:[{id:'local-v1', name:'本地模型'}]};

test('dictation uses only the explicitly saved route and never adds a chat model',async t => {
  const {store,file}=await setup(t);
  const provider=await store.save({...sample,models:[],apiKey:testKey});
  const selection={providerId:provider.id,providerRevision:provider.revision,model:'whisper-custom'};
  assert.equal(await store.dictation(),null);
  const saved=await store.setDictation(selection);
  assert.deepEqual(await new ProviderStore(file,keychain).dictation(),saved);
  assert.equal(JSON.stringify(saved).includes(testKey),false);
  assert.deepEqual((await store.list())[0].models,[]);
  await assert.rejects(store.resolve(provider.id,selection.model),/目录/);
  await assert.rejects(store.resolve(provider.id,'other',{dictation:true}),/听写连接/);
  assert.equal((await store.resolve(provider.id,selection.model,{dictation:true})).apiKey,testKey);
  await assert.rejects(store.setDictation({...selection,model:'../bad'}),/无效/);
  await assert.rejects(store.setDictation({...selection,providerRevision:'stale'}),/变化/);
  assert.deepEqual(await store.dictation(),saved);
  await store.save({...sample,name:'renamed'},provider.id);
  assert.equal((await store.dictation()).model,selection.model);
  await store.save({...sample,apiKey:'different-key'},provider.id);
  assert.equal(await store.dictation(),null);
  await assert.rejects(store.resolve(provider.id,selection.model,{dictation:true}),/听写连接/);
});

test('dictation rejects non-audio protocols, follows one secondary route and can be cleared',async t => {
  const {store}=await setup(t);
  const source=await store.save({...sample,protocol:'anthropic-messages',routes:[{protocol:'openai-chat',baseUrl:'https://example.test/v1'}]});
  const [,route]=await store.list();
  const pick=row=>store.setDictation({providerId:row.id,providerRevision:row.revision,model:'voice/v1'});
  await assert.rejects(pick(source),/听写连接/);
  await pick(route);
  assert.equal((await store.resolve(route.id,'voice/v1',{dictation:true})).protocol,'openai-chat');
  const second=await store.save({...sample,id:'other'});
  await pick(second);
  assert.equal((await store.dictation()).providerId,second.id);
  await assert.rejects(store.resolve(route.id,'voice/v1',{dictation:true}),/听写连接/);
  await store.setDictation(null);
  assert.equal(await store.dictation(),null);
  await pick(second);
  await store.remove(second.id);
  assert.equal(await store.dictation(),null);
});

test('DeepSeek preset and switch to Codex use the documented Responses endpoint without replacing saved URLs',async t=>{
  const {store}=await setup(t);
  const {endpoints}=providerTemplates.find(item=>item.id==='deepseek');
  const protocol='openai-responses', origin='https://api.deepseek.com';
  assert.equal(endpoints[protocol],origin);
  assert.deepEqual(providerEndpoints(origin+'/responses',protocol),{
    baseUrl:origin,modelsUrl:origin+'/models',requestUrl:origin+'/responses',
  });
  assert.equal(providerEndpoints(origin+'/v1',protocol).requestUrl,origin+'/v1/responses');
  for (const from of ['openai-chat','anthropic-messages']) {
    const source=await store.save({...sample,id:from,protocol:from,baseUrl:endpoints[from],apiKey:testKey});
    const change=harness=>store.ensureProtocol(source.id,source.revision,'local-v1',harness,'');
    const route=await change('codex');
    assert.deepEqual(await change('codex'),route);
    assert.equal((await store.resolve(route.id,'local-v1')).baseUrl,origin);
    assert.equal((await store.resolve(source.id,'local-v1')).baseUrl,endpoints[from]);
    assert.equal(await change('gemini'),null);
  }
});

test('CLI switch adds a single same-owner Messages route and keeps the original key, revision and model catalog',async t => {
  const {store,file}=await setup(t);
  const source=await store.save({...sample,apiKey:testKey,baseUrl:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    models:[{id:'qwen4-max',name:'主力',contextWindow:32768},{id:'other',enabled:false}]});
  const [before]=JSON.parse(await fs.readFile(file,'utf8'));
  const switchToClaude=()=>store.ensureProtocol(source.id,source.revision,'qwen4-max','claude','2.1.345');
  const [created,again]=await Promise.all([switchToClaude(),switchToClaude()]);
  assert.deepEqual(again,created);
  assert.deepEqual(Object.keys(created).sort(),['id','revision']);
  assert.equal(created.id,'api:gateway:anthropic-messages');
  const [{routes,...after}]=JSON.parse(await fs.readFile(file,'utf8'));
  assert.deepEqual(after,before);
  assert.deepEqual(routes,[{protocol:'anthropic-messages',revision:created.revision,baseUrl:'https://dashscope-intl.aliyuncs.com/apps/anthropic/v1'}]);
  const [primary,alternate]=await store.list();
  assert.deepEqual(alternate.models,primary.models);
  assert.equal((await store.resolve(created.id,'qwen4-max')).apiKey,testKey);
  assert.deepEqual(await store.ensureProtocol(created.id,created.revision,'qwen4-max','codex','0.178.0'),
    {id:source.id,revision:source.revision});
  assert.equal(await store.ensureProtocol(source.id,source.revision,'qwen4-max','gemini',''),null);
});

test('CLI switch honors model restrictions, stale revisions and managed API routes',async t => {
  const {store,file}=await setup(t);
  const source=await store.save({...sample,models:[{id:'limited',protocols:['openai-responses']},{id:'off',enabled:false},{id:'normal'}]});
  const official=await store.save({...sample,id:'official',baseUrl:'https://api.openai.com/v1'});
  const before=await fs.readFile(file,'utf8');
  for (const id of ['limited','off','missing'])
    assert.equal(await store.ensureProtocol(source.id,source.revision,id,'claude',''),null);
  for (const id of ['limited','off','missing'])
    assert.equal(await store.ensureProtocol(source.id,source.revision,id,'antigravity','1.6.5'),null);
  assert.equal(await store.ensureProtocol(source.id,'stale','normal','antigravity','1.6.5'),null);
  assert.equal((await store.ensureProtocol(source.id,source.revision,'normal','zcode','')).id,source.id);
  assert.equal(await store.ensureProtocol(source.id,'stale','normal','claude',''),null);
  assert.equal(await store.ensureProtocol(official.id,official.revision,'local-v1','claude',''),null);
  assert.equal(await fs.readFile(file,'utf8'),before);
});

test('Antigravity reuses one same-model Chat route per Bailian owner across Responses and Messages switches',async t=>{
  const {store,file}=await setup(t);
  const models=[{id:'qwen4-max',contextWindow:65536},{id:'glm-5.4'},{id:'deepseek-v4.1-flash-1214'}];
  const origin='https://dashscope.aliyuncs.com';
  const responses=await store.save({...sample,models,apiKey:testKey,baseUrl:origin+'/compatible-mode/v1'});
  const messages=await store.save({...sample,id:'separate',protocol:'anthropic-messages',models,
    apiKey:'second-key',baseUrl:origin+'/apps/anthropic/v1'});
  const before=JSON.parse(await fs.readFile(file,'utf8'));
  for (const [index,source] of [responses,messages].entries()) {
    const routes=await Promise.all(['1.5.28','1.6.1','1.6.5'].map((v,i)=>
      store.ensureProtocol(source.id,source.revision,models[i].id,'antigravity',v)));
    const [route]=routes;
    assert.equal(route.id,'api:'+source.id+':openai-chat');
    for (const [i,{id}] of models.entries()) {
      assert.deepEqual(routes[i],route);
      const row=await store.resolve(route.id,id);
      assert.equal(row.protocol,'openai-chat');
      assert.equal(row.baseUrl,origin+'/compatible-mode/v1');
      assert.equal(row.apiKey,index ? 'second-key' : testKey);
      assert.equal(row.model,id);
      assert.deepEqual(await store.ensureProtocol(route.id,route.revision,id,'antigravity','1.6.5'),route);
      assert.deepEqual(await store.ensureProtocol(route.id,route.revision,id,index ? 'claude' : 'codex',''),
        {id:source.id,revision:source.revision});
    }
    const {routes:stored,...original}=JSON.parse(await fs.readFile(file,'utf8')).find(r=>r.id===source.id);
    assert.deepEqual(original,before.find(r=>r.id===source.id));
    assert.deepEqual(stored,[{protocol:'openai-chat',baseUrl:origin+'/compatible-mode/v1',revision:route.revision}]);
  }
});

test('Gemini CLI and Antigravity share one derived Gemini API route and round-trip to Responses',async t=>{
  const {store,file}=await setup(t);
  const model='gemini-3.1-pro-preview';
  const source=await store.save({...sample,apiKey:testKey,baseUrl:'https://example.test:9443/team/v1/responses',
    models:[{id:'another'},{id:model,name:'Pro',contextWindow:65536},{id:'disabled',enabled:false}]});
  const before=JSON.parse(await fs.readFile(file,'utf8'))[0];
  const changes=await Promise.all([['antigravity','1.6.1'],['gemini','0.74.1'],['gemini','0.75.0-preview.1'],
    ['antigravity','1.5.28']].map(([h,v])=>store.ensureProtocol(source.id,source.revision,model,h,v)));
  for (const route of changes) assert.deepEqual(route,changes[0]);
  const [route]=changes;
  assert.equal(route.id,'api:gateway:gemini');
  const {routes,...after}=JSON.parse(await fs.readFile(file,'utf8'))[0];
  assert.deepEqual(after,before);
  assert.deepEqual(routes,[{protocol:'gemini',baseUrl:'https://example.test:9443/team/v1beta',revision:route.revision}]);
  const connection=await store.resolve(route.id,model);
  assert.equal(connection.model,model);
  assert.equal(connection.apiKey,testKey);
  assert.equal((await store.list()).length,2);
  assert.deepEqual(await store.ensureProtocol(route.id,route.revision,model,'codex','0.178.0'),
    {id:source.id,revision:source.revision});
});

test('Google protocol suggestions preserve manual routes and reject unsupported hosts and model restrictions',async t=>{
  const {store}=await setup(t);
  const model='gemini-2.5-flash',models=[{id:model}];
  const change=source=>store.ensureProtocol(source.id,source.revision,model,'antigravity','1.6.1');
  const save=(id,baseUrl,extra)=>store.save({...sample,id,baseUrl,models,...extra});
  const google=await save('google','https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    {protocol:'openai-chat'});
  assert.equal((await store.resolve((await change(google)).id,model)).baseUrl,'https://generativelanguage.googleapis.com/v1beta');
  for (const [id,url] of [['openai','https://api.openai.com/v1'],['deepseek','https://api.deepseek.com/v1'],
    ['bailian','https://dashscope-intl.aliyuncs.com/compatible-mode/v1']]) {
    const saved=await save(id,url);
    assert.equal(await store.ensureProtocol(id,saved.revision,model,'gemini','0.74.1'),null);
  }
  for (const [id,flags] of [['disabled',{enabled:false}],['limited',{protocols:['openai-responses']}]])
    assert.equal(await change(await save(id,'https://example.test/v1',{models:[{id:model,...flags}]})),null);
  const manual=await save('manual','https://example.test/v1',{routes:[{protocol:'gemini',baseUrl:'https://example.test/google/v1beta'}]});
  assert.equal((await store.resolve((await change(manual)).id,model)).baseUrl,'https://example.test/google/v1beta');
  const legacy=await save('pinned','https://example.test/v1',{routes:[{protocol:'gemini',baseUrl:'https://example.test/v1'}]});
  assert.equal((await change(legacy)).id,'api:pinned:openai-chat');
  assert.equal((await store.resolve('api:pinned:gemini',model)).baseUrl,'https://example.test/v1');
});

test('CLI switch respects Qwen version differences and preserves custom gateway paths and ports',async t => {
  const {store}=await setup(t);
  const source=await store.save({...sample,protocol:'anthropic-messages',baseUrl:'https://example.test:9443/custom/v1'});
  const change=version=>store.ensureProtocol(source.id,source.revision,'local-v1','qwen',version);
  assert.equal((await change('0.30.5')).id,source.id);
  const preview=await change('1.0.0-preview.2');
  assert.equal(preview.id,'api:gateway:openai-chat');
  assert.equal((await store.resolve(preview.id,'local-v1')).baseUrl,source.baseUrl);
});

test('normalizes scoped endpoints, protocol versions and full URLs', () => {
  assert.deepEqual(providerEndpoints('https://example.test/compatible-mode/v1/responses', 'openai-responses'), {
    baseUrl:'https://example.test/compatible-mode/v1', modelsUrl:'https://example.test/compatible-mode/v1/models',
    requestUrl:'https://example.test/compatible-mode/v1/responses',
  });
  assert.equal(providerEndpoints('https://example.test/compatible-mode', 'openai-chat').requestUrl,
    'https://example.test/compatible-mode/v1/chat/completions');
  assert.equal(providerEndpoints('https://example.test/', 'anthropic-messages').requestUrl, 'https://example.test/v1/messages');
  assert.equal(providerEndpoints('https://example.test/', 'gemini', 'models/gem').requestUrl,
    'https://example.test/v1beta/models/gem:streamGenerateContent');
  assert.equal(providerEndpoints('https://example.test/v1', 'gemini').modelsUrl, 'https://example.test/v1/models');
  for (const url of ['file:///test', 'https://k@host/', 'https://host/?key=s', 'https://host/#test']) {
    assert.throws(() => providerEndpoints(url, 'openai-chat'), /地址/);
  }
});

test('Bailian Messages keeps the selected snapshot and gives Claude a base without duplicate v1', async t => {
  const {file,store} = await setup(t);
  const model = 'deepseek-v4.1-flash-1214';
  const {id,name,endpoints} = providerTemplates.find(item => item.id === 'dashscope');
  const draft = {id:id+'-messages',name,protocol:'anthropic-messages',baseUrl:endpoints['anthropic-messages'],
    apiKey:testKey, models:[{id:model}]};
  const chat = await store.save({...draft,id,protocol:'openai-chat',baseUrl:endpoints['openai-chat']});
  const saved = await store.save(draft);
  const base = 'https://dashscope.aliyuncs.com/apps/anthropic';
  const connection = await store.resolve(saved.id,model);
  assert.equal(connection.model,model);
  assert.equal(connection.protocol,'anthropic-messages');
  assert.equal(connection.baseUrl,base+'/v1');
  assert.equal(providerEndpoints(base+'/v1/messages',connection.protocol).requestUrl,base+'/v1/messages');
  const env = providerEnvironment({providerDirectory:path.dirname(file),env:{}},'claude',model,connection);
  assert.equal(env.COGNIX_PROVIDER_BASE_URL,base);
  assert.equal(env.COGNIX_MODEL_API_KEY,testKey);
  assert.equal((await store.resolve(chat.id,model)).baseUrl,'https://dashscope.aliyuncs.com/compatible-mode/v1');
  let requests = 0;
  store.fetch = () => {requests++; throw new Error('unexpected request');};
  await assert.rejects(store.discover(draft),/手动添加模型 ID/);
  assert.equal(requests,0);
});

test('old Bailian Messages routes remain editable and require explicit same-host corrections', async t => {
  const {file,store} = await setup(t);
  const host = 'https://ws-test.cn-beijing.maas.aliyuncs.com';
  const legacy = {...sample, protocol:'anthropic-messages',baseUrl:host+'/compatible-mode/v1'};
  const fixed = {...legacy,baseUrl:host+'/apps/anthropic'};
  assert.deepEqual(bailianMessagesRoute(legacy),{baseUrl:fixed.baseUrl,needsCorrection:true});
  await assert.rejects(store.save(legacy),/apps\/anthropic/);
  await assert.rejects(store.save({...legacy,baseUrl:fixed.baseUrl+'/v1/v1/messages'}),/apps\/anthropic/);
  await fs.writeFile(file,JSON.stringify([{...legacy,revision:'old',encryptedKey:'unreadable'}]));
  assert.equal(portableProvider((await store.list())[0]).baseUrl,legacy.baseUrl);
  await assert.rejects(store.resolve(legacy.id,'local-v1'),/apps\/anthropic/);
  await assert.rejects(store.discover(legacy,legacy.id),/apps\/anthropic/);
  await assert.rejects(store.save(fixed,legacy.id),/重新填写/);
  assert.equal((await store.save({...fixed,apiKey:testKey},legacy.id)).baseUrl,fixed.baseUrl+'/v1');
  for (const url of ['https://dashscope.aliyuncs.com.example.org/compatible-mode/v1',
    'https://dashscope.aliyuncs.com/custom/v1','https://api.deepseek.com/anthropic/v1']) {
    assert.equal(bailianMessagesRoute({...legacy,baseUrl:url}),undefined);
  }
});

test('one catalog supports independent Qwen Responses and Claude Messages routes across restarts',async t => {
  const {file,store} = await setup(t);
  const original = await store.save({...sample,apiKey:testKey});
  const messages = {protocol:'anthropic-messages',baseUrl:'https://example.test/anthropic'};
  const draft = {...original,models:[...original.models,{id:'fast'}],routes:[messages],
    claude:{main:'local-v1',haiku:'fast',subagent:'fast',longContext:true,nativeTools:true}};
  await assert.rejects(store.save(draft,original.id),/重新填写/);
  await assert.rejects(store.save({...draft,apiKey:testKey,routes:[{...messages,baseUrl:'https://elsewhere.test'}]},original.id),/相同的域名/);
  await assert.rejects(store.save({...draft,routes:[messages,messages]},original.id),/只能添加一次/);
  const saved = await store.save({...draft,apiKey:testKey},original.id,original);
  assert.equal(saved.revision,original.revision);
  const reopened = new ProviderStore(file,keychain);
  const [qwen,cc] = await reopened.list();
  assert.equal(cc.ownerId,qwen.id);
  assert.equal((await reopened.list({grouped:true})).length,1);
  assert.deepEqual(qwen.models,cc.models);
  assert.equal(JSON.stringify([qwen,cc]).includes(testKey),false);
  assert.equal((await fs.readFile(file,'utf8')).match(/encryptedKey/g).length,1);
  const [a,b] = await Promise.all([qwen,cc].map(row => reopened.resolve(row.id,'local-v1')));
  assert.equal(a.protocol,'openai-responses');
  assert.equal(a.claude,undefined);
  assert.equal(b.protocol,'anthropic-messages');
  assert.equal(b.baseUrl,'https://example.test/anthropic/v1');
  assert.equal(a.apiKey,testKey);
  assert.equal(b.apiKey,testKey);
  const paths = {providerDirectory:path.dirname(file),env:{ANTHROPIC_DEFAULT_HAIKU_MODEL:'external'}};
  const env = providerEnvironment(paths,'claude',b.model,b);
  assert.equal(env.COGNIX_PROVIDER_CLAUDE_HAIKU,'fast');
  assert.equal(env.COGNIX_PROVIDER_CLAUDE_OPUS,'local-v1');
  assert.equal(env.COGNIX_PROVIDER_CLAUDE_SONNET,'local-v1');
  assert.equal(env.COGNIX_PROVIDER_CLAUDE_SUBAGENT,'fast');
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL,undefined);
  assert.equal(b.claude.longContext,true);
  assert.equal(b.claude.nativeTools,true);
  const backup = portableProvider(saved);
  assert.equal(backup.routes[0].revision,undefined);
  assert.equal(backup.routes[0].baseUrl,b.baseUrl);
  assert.deepEqual(backup.claude,draft.claude);
  assert.equal(backup.hasKey,undefined);
  const {exportSettings,prepareSettings,applySettings} = require('./backup-settings.cjs');
  const terminals = {load:async()=>{},commands:[],sessions:new Map()};
  const settings = await exportSettings({projects:{list:()=>({projects:[]})},providers:reopened,terminals});
  assert.deepEqual(settings.providers,[backup]);
  const plan = await prepareSettings(settings,{dataDirectory:path.dirname(file)});
  const restored = (await setup(t)).store;
  await applySettings(plan,{providers:restored,terminals});
  const recovered = await restored.resolve(cc.id,b.model);
  assert.equal(recovered.apiKey,'');
  assert.deepEqual(recovered.claude,b.claude);
  assert.equal(recovered.baseUrl,b.baseUrl);
  await assert.rejects(reopened.updateModel(qwen.id,qwen.revision,saved.models[1],{id:'fast',enabled:false}),/模型分配/);
  const edited = await reopened.save({...saved,claude:{sonnet:'fast'}},saved.id,saved);
  assert.equal(edited.revision,a.revision);
  assert.notEqual(edited.routes[0].revision,b.revision);
  await assert.rejects(reopened.save(saved,saved.id,saved),/其他窗口/);
  await reopened.save({...edited,routes:[]},edited.id,edited);
  await assert.rejects(reopened.resolve(cc.id,'local-v1'),/不存在/);
  assert.equal((await reopened.resolve(qwen.id,'local-v1')).revision,original.revision);
});

test('a secondary catalog uses its saved address only and can populate a Messages-first provider', async t => {
  const {store} = await setup(t);
  const second = {protocol:'openai-responses',baseUrl:'https://example.test/compatible-mode/v1'};
  const saved = await store.save({...sample,protocol:'anthropic-messages',apiKey:testKey,routes:[second]});
  const requests = [];
  store.fetch = async (url,options) => {
    requests.push([String(url),options.headers.authorization]);
    return Response.json({data:[{id:'found'}]});
  };
  assert.equal((await store.discover(second,saved.id))[0].id,'found');
  await assert.rejects(store.discover({...second,baseUrl:'https://example.test/other'},saved.id),/重新填写/);
  assert.deepEqual(requests,[[second.baseUrl+'/models','Bearer '+testKey]]);
});

test('network checks report HTTP reachability without credentials, redirects or generation', async t => {
  const {store} = await setup(t);
  const requests = [];
  const base = await gateway(t,(req,res) => {
    requests.push([req.method,req.url,req.headers.authorization,req.headers['x-api-key']]);
    if (req.url === '/first/v1') res.writeHead(307,{location:'/secret'}).end();
    else res.writeHead(401).end();
  });
  assert.equal((await store.probe(base+'/first','anthropic-messages')).status,307);
  const result = await store.probe(base,'openai-responses');
  assert.equal(result.status,401);
  assert.ok(result.elapsedMs >= 0);
  assert.deepEqual(requests,[['GET','/first/v1',undefined,undefined],['GET','/v1',undefined,undefined]]);
  await assert.rejects(store.probe('https://user:secret@example.org','openai-chat'),/凭据/);
  store.fetch = async () => { throw new Error('private-detail',{cause:{code:'ENOTFOUND'}}); };
  await assert.rejects(store.probe(base,'openai-chat'),/域名解析失败/);
});

test('credentials stay encrypted on disk and absent from every public operation', async t => {
  const {file, store} = await setup(t);
  const created = await store.save({...sample, apiKey:testKey});
  assert.equal(created.hasKey, true);
  assert.equal(created.apiKey, undefined);
  assert.equal(created.encryptedKey, undefined);
  const restarted = new ProviderStore(file, keychain);
  assert.deepEqual(await restarted.list(), [created]);
  assert.ok(!(await fs.readFile(file, 'utf8')).includes(testKey));
  assert.equal((await restarted.resolve(created.id, 'local-v1')).apiKey, testKey);
  await assert.rejects(restarted.resolve(created.id, 'unselected'), /目录/);
  const updated = await restarted.save({...created, apiKey:'', name:'新名称'}, created.id);
  assert.equal(updated.hasKey, true);
  assert.equal(updated.revision, created.revision);
  assert.equal((await restarted.resolve(created.id, 'local-v1')).apiKey, testKey);
  await assert.rejects(restarted.save({...sample, id:'changed'}, created.id), /不能修改/);
  await assert.rejects(restarted.save({...sample, id:'account:fake'}), /供应商 ID/);
  assert.notEqual((await restarted.save({...updated, clearKey:true}, updated.id)).revision, updated.revision);
  assert.equal((await restarted.resolve(created.id, 'local-v1')).apiKey, '');
  await restarted.remove(created.id);
  assert.deepEqual(await restarted.list(), []);
  assert.notEqual((await restarted.save(sample)).revision, created.revision);
});

test('a provider can be saved before choosing models, then populated without changing its routes', async t => {
  const {store} = await setup(t);
  const empty = await store.save({...sample,models:[],apiKey:testKey});
  assert.deepEqual(portableProvider(empty).models,[]);
  await assert.rejects(store.resolve(empty.id,'local-v1'),/目录/);
  const saved = await store.save({...empty,models:sample.models},empty.id,empty);
  assert.equal(saved.revision,empty.revision);
  assert.equal((await store.resolve(saved.id,'local-v1')).apiKey,testKey);
});

test('model protocol choices survive editing, backup and restart and are checked before unlocking the key', async t => {
  const {file,store} = await setup(t);
  const messages = 'anthropic-messages';
  const routes = [{protocol:messages,baseUrl:'https://example.test/anthropic'}];
  const settings = {...sample,apiKey:testKey,routes,models:[...sample.models,{id:'second',protocols:[messages]}]};
  const saved = await store.save(settings);
  const extra = (await store.list())[1];
  assert.equal((await store.resolve(extra.id,'local-v1')).model,'local-v1');
  assert.equal((await store.resolve(extra.id,'second')).model,'second');
  await assert.rejects(new ProviderStore(file,null).resolve(saved.id,'second'),/协议/);
  const [old] = saved.models;
  const changed = await store.updateModel(saved.id,saved.revision,old,{...old,protocols:['openai-responses']});
  const restarted = new ProviderStore(file,keychain);
  await assert.rejects(restarted.resolve(extra.id,old.id),/协议/);
  assert.equal((await restarted.resolve(saved.id,old.id)).revision,saved.revision);
  const [owner] = await restarted.list({grouped:true});
  assert.deepEqual(portableProvider(owner).models,[changed,saved.models[1]]);
  await assert.rejects(store.save(settings,saved.id,saved),/其他窗口/);
  for (const protocols of [[],null,'gemini',['bad'],[messages,messages]]) {
    await assert.rejects(store.updateModel(saved.id,saved.revision,changed,{...old,protocols}),/协议/);
  }
  await assert.rejects(store.save({...owner,claude:{main:old.id}},owner.id),/分配/);
  const restored = await store.updateModel(saved.id,saved.revision,changed,old);
  assert.equal(restored.protocols,undefined);
  assert.equal((await store.resolve(extra.id,old.id)).revision,extra.revision);
});

test('simultaneous changes preserve independent entries and reject duplicate creates', async t => {
  const {store} = await setup(t);
  await Promise.all([store.save(sample), store.save({...sample, id:'second'})]);
  await assert.rejects(store.save(sample), /已存在/);
  await assert.rejects(store.save({...sample, models:null}, 'gateway'), /模型目录/);
  assert.deepEqual((await store.list()).map(p => p.id), ['gateway', 'second']);
});

test('unavailable key protection fails closed without blocking keyless local profiles', async t => {
  const {store} = await setup(t, {isEncryptionAvailable:() => false});
  await assert.rejects(store.save({...sample, apiKey:testKey}), /保护不可用/);
  assert.deepEqual(await store.list(), []);
  assert.equal((await store.save(sample)).hasKey, false);
});

test('changing the destination requires a fresh key, including for draft discovery', async t => {
  const {store} = await setup(t);
  const seen = [];
  const baseUrl = await gateway(t, (req, res) => {
    seen.push({path:req.url, key:req.headers.authorization});
    res.end(JSON.stringify({data:[{id:'remote-v2'}]}));
  });
  const saved = await store.save({...sample, baseUrl, apiKey:testKey});
  const changed = {...saved, baseUrl:baseUrl + '/other'};
  await assert.rejects(store.discover(changed, saved.id), /重新填写/);
  await assert.rejects(store.save(changed, saved.id), /重新填写/);
  assert.equal(seen.length, 0);
  assert.deepEqual(await store.discover(saved, saved.id), [{id:'remote-v2', name:'remote-v2'}]);
  assert.equal(seen[0].key, 'Bearer ' + testKey);
  assert.deepEqual(await store.discover({...changed, clearKey:true}, saved.id), [{id:'remote-v2', name:'remote-v2'}]);
  assert.equal(seen[1].key, undefined);
  assert.deepEqual((await store.list())[0].models, sample.models);
});

test('updates a single model with conflict detection and preserves disabled entries across restart', async t => {
  const {store,file} = await setup(t);
  const initial = await store.save({...sample,apiKey:testKey,models:[...sample.models,{id:'other',name:'其他模型'}]});
  assert.notEqual(initial.models[0].enabled,false);
  const [before,other] = initial.models;
  const changed = await store.updateModel(initial.id,initial.revision,before,{...before,enabled:false,contextWindow:48000,maxOutputTokens:4096});
  await assert.rejects(store.updateModel(initial.id,initial.revision,before,{...before,contextWindow:64000}),/已更改/);
  await assert.rejects(store.save({...initial,name:'来自另一个窗口'},initial.id,initial),/其他窗口更改/);
  const restarted = new ProviderStore(file,keychain);
  await assert.rejects(restarted.resolve(initial.id,before.id),/已停用/);
  assert.equal((await restarted.resolve(initial.id,before.id,{allowDisabled:true})).apiKey,testKey);
  const [saved] = await restarted.list();
  assert.deepEqual(saved.models,[changed,other]);
  assert.equal(saved.revision,initial.revision);
  await restarted.updateModel(initial.id,initial.revision,changed,{...changed,enabled:true});
  const {modelInfo}=await restarted.resolve(initial.id,before.id);
  assert.equal(modelInfo.contextWindow,48000);
  assert.equal(modelInfo.maxOutputTokens,4096);
});

test('supports paged Anthropic and Gemini catalogs with protocol-specific credentials', async t => {
  const {store} = await setup(t);
  const seen = [];
  const baseUrl = await gateway(t, (req, res) => {
    seen.push({url:req.url, headers:req.headers});
    if (req.url.startsWith('/v1beta/')) {
      const next = req.url.includes('pageToken=');
      res.end(JSON.stringify(next ? {models:[{name:'models/g', displayName:'Gem'}]} : {
        models:[{name:'models/embedding', supportedGenerationMethods:['embedContent']}], nextPageToken:'two',
      }));
    } else {
      const next = req.url.includes('after_id=');
      res.end(JSON.stringify({data:[{id:next ? 'b' : 'a', display_name:next ? 'B' : 'A'}], has_more:!next, last_id:'a'}));
    }
  });
  assert.deepEqual(await store.discover({baseUrl, protocol:'anthropic-messages', apiKey:testKey}),
    [{id:'a', name:'A'}, {id:'b', name:'B'}]);
  assert.deepEqual(await store.discover({baseUrl, protocol:'gemini', apiKey:testKey}), [{id:'g', name:'Gem'}]);
  assert.deepEqual(seen.map(item => item.url), ['/v1/models', '/v1/models?after_id=a',
    '/v1beta/models', '/v1beta/models?pageToken=two']);
  assert.equal(seen[0].headers['x-api-key'], testKey);
  assert.ok(seen[0].headers['anthropic-version']);
  assert.equal(seen[3].headers['x-goog-api-key'], testKey);
});

test('provider-scoped discovery and storage retain three, four, five or no declared reasoning levels',async t => {
  const {store,file}=await setup(t);
  const levels=['low','medium','high','xhigh','max'];
  const baseUrl=await gateway(t,(req,res)=>{
    const data=req.url.startsWith('/other/') ? [{id:'same',supported_reasoning_efforts:levels.slice(0,4)}] : [
      {id:'same',name:'DeepSeek deployment',effort:{supported_levels:['low','high','max'],default_level:'high'}},
      {id:'five',capabilities:{effort:Object.fromEntries(levels.map(level=>[level,{supported:true}]))}},
      {id:'unspecified'},
    ];
    res.end(JSON.stringify({data}));
  });
  for (const [id,endpoint] of [['primary',baseUrl],['other',baseUrl+'/other']]) {
    const provider={id,baseUrl:endpoint,protocol:'openai-responses'};
    const models=await store.discover(provider);
    await store.save({...provider,models:models.map(model=>({...model,reasoningLevelsSource:'catalog'}))});
  }
  const reopened=new ProviderStore(file,keychain);
  const fetchInfo=async (provider,id)=>(await reopened.resolve(provider,id)).modelInfo;
  assert.deepEqual(await fetchInfo('primary','same'),{reasoningLevels:['low','high','max'],defaultReasoningEffort:'high'});
  assert.deepEqual(await fetchInfo('other','same'),{reasoningLevels:levels.slice(0,4)});
  assert.deepEqual(await fetchInfo('primary','five'),{reasoningLevels:levels});
  assert.deepEqual(await fetchInfo('primary','unspecified'),{});
  const [primary]=await reopened.list();
  assert.equal(primary.models[0].name,'DeepSeek deployment');
  assert.equal(primary.models[0].reasoningLevelsSource,'catalog');
});

test('empty lists, missing route, invalid credentials and redirects are distinguishable', async t => {
  const {store} = await setup(t);
  let attempts = 0;
  const baseUrl = await gateway(t, (req, res) => {
    attempts++;
    const code = Number(req.url.split('/')[1]);
    res.statusCode = code;
    if (code === 302) res.setHeader('location', '/200/v1/models');
    res.end(JSON.stringify({data:[]}));
  });
  for (const [code, expected] of [[401,/鉴权/],[404,/未提供/],[302,/重定向/]]) {
    await assert.rejects(store.discover({baseUrl:baseUrl + '/' + code, protocol:'openai-chat', apiKey:testKey}), expected);
  }
  assert.deepEqual(await store.discover({baseUrl:baseUrl + '/200', protocol:'openai-chat'}), []);
  assert.equal(attempts, 4);
});

test('custom Anthropic gateways can authenticate the catalog with a Bearer key', async t => {
  const {store} = await setup(t);
  let calls = 0;
  const baseUrl = await gateway(t, (req, res) => {
    calls++;
    if (req.headers['x-api-key'] || req.headers.authorization !== 'Bearer ' + testKey) {
      res.writeHead(401).end();
      return;
    }
    res.end(JSON.stringify({data:[{id:'model-a'}]}));
  });
  assert.deepEqual(await store.discover({baseUrl, protocol:'anthropic-messages', apiKey:testKey}), [{id:'model-a', name:'model-a'}]);
  assert.equal(calls, 2);
});

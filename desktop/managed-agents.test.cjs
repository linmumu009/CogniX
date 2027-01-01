'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pinnedAsset,officialRelease}=require('./harness-publishers.cjs');
const {ReleaseUnavailable}=require('./harness-network.cjs');
const {approvalFor}=require('./approval-modes.cjs');
const {describeUpdate,releases}=require('./harness-updates.cjs');
const {providerEnvironment}=require('./provider-runtime.cjs');
const {imageDelivery}=require('../renderer/conversation.js');

for (const target of ['windows-x64','darwin-arm64','darwin-x64']) {
  test(target+' verifies the official dsh runtime wheel and does not substitute preview for stable',async()=>{
    const asset=pinnedAsset('deepseek',false,target);
    const filename=asset.url.split('/').at(-1);
    const file={filename,packagetype:'bdist_wheel',yanked:false,url:asset.url,digests:{sha256:asset.digest}};
    const doc={info:{name:'deepseek-harness-runtime-bin'},releases:{'0.2.3a3':[file]}};
    const get=async url=>{
      assert.equal(url,'https://pypi.org/pypi/deepseek-harness-runtime-bin/json');
      return doc;
    };
    const check=channel=>officialRelease('deepseek',{},get,target,channel);
    assert.equal((await check('stable')).info.state,'unavailable');
    const release=await check('preview');
    assert.equal(release.info.state,'available');
    assert.equal(release.asset.url,asset.url);
    assert.equal(release.info.targetVersion,'0.2.3-alpha.3');
    file.yanked=true;
    assert.equal((await check('preview')).info.state,'unavailable');
    file.yanked=false;
    file.url=asset.url.replace('files.pythonhosted.org','example.org');
    await assert.rejects(check('preview'),/官方发行/);
    file.url=asset.url;
    file.digests.sha256='00'.repeat(32);
    await assert.rejects(check('preview'),/官方发行/);
  });

  test(target+' Claude metadata falls back to the matching official npm package only on transport failures',async()=>{
    const pin=pinnedAsset('claude',false,target);
    const platform=target==='windows-x64'?'win32-x64':target;
    const name='@anthropic-ai/claude-code-'+platform;
    const [os,cpu]=platform.split('-');
    const url='https://registry.npmjs.org/'+name+'/-/claude-code-'+platform+'-'+pin.version+'.tgz';
    const dist={tarball:url,integrity:'sha512-'+Buffer.alloc(64,7).toString('base64')};
    for (const channel of ['stable','preview']) {
      const check=()=>officialRelease('claude',{},async route=>{
        if (route.startsWith('https://downloads.claude.ai/')) throw new ReleaseUnavailable('offline');
        if (route==='https://registry.npmjs.org/@anthropic-ai/claude-code/'+(channel==='stable'?'stable':'latest'))
          return {name:'@anthropic-ai/claude-code',version:pin.version,optionalDependencies:{[name]:pin.version}};
        assert.equal(route,'https://registry.npmjs.org/'+name+'/'+pin.version);
        return {name,version:pin.version,os:[os],cpu:[cpu],dist};
      },target,channel);
      const {asset,info}=await check();
      assert.equal(info.channel,channel);
      assert.equal(asset.binarySha256,pin.digest);
      assert.equal(asset.url,url);
      assert.equal(asset.digest,'07'.repeat(64));
      assert.equal(asset.claudeArchive,true);
      dist.tarball=url.replace('registry.npmjs.org','example.org');
      await assert.rejects(check(),/官方发行/);
      dist.tarball=url;
    }
  });

  test(target+' resolves Claude stable and latest from the versioned Anthropic manifest',async()=>{
    const pin=pinnedAsset('claude',false,target);
    const platform=target==='windows-x64'?'win32-x64':target;
    const root='https://downloads.claude.ai/claude-code-releases/';
    const file={binary:pin.url.split('/').at(-1),checksum:pin.digest};
    const get=async url=>{
      if (url===root+'stable') return pin.version;
      if (url===root+'latest') return '2.1.347';
      const version=url.split('/').at(-2);
      assert.equal(url,root+version+'/manifest.json');
      return {version,platforms:{[platform]:file}};
    };
    const check=channel=>officialRelease('claude',{},get,target,channel);
    const stable=await check('stable');
    assert.equal(stable.asset.url,pin.url);
    assert.equal(stable.info.state,'available');
    const latest=await check('preview');
    assert.equal(latest.info.state,'unverified');
    assert.equal(latest.info.targetVersion,'2.1.347');
    assert.notEqual(stable.info.token,latest.info.token);
    file.checksum='00'.repeat(32);
    await assert.rejects(check('stable'),/官方发行/);
    file.binary='unexpected';
    await assert.rejects(check('preview'),/官方发行/);
  });
}

test('Codex 0.178.0 and dsh rc.2 offer their own verified approval and access choices',()=>{
  const codex=approvalFor('codex','0.178.0').modes;
  assert.deepEqual(codex.text,['ask','guardian','codex-full-access','codex-custom']);
  assert.deepEqual(codex.media,codex.text);
  assert.deepEqual(approvalFor('deepseek','0.3.0-rc.2').modes,{text:['ask','deepseek-read-only','never','deepseek-full-access']});
});

test('dsh resume rejects a stale elevated ID before launching the CLI',()=>{
  const {canResumeDeepseek}=require('../build/shared/model-capabilities.js');
  const {adapters}=require('./harness-adapters.cjs');
  for (const [sessionId,allowed] of [['abc',['ask','never']],['dsh-read-abc',['deepseek-read-only']],
    ['dsh-full-abc',['deepseek-full-access']]]) {
    for (const approvalMode of approvalFor('deepseek','0.3.0-rc.2').modes.text) {
      assert.equal(canResumeDeepseek(sessionId,approvalMode),allowed.includes(approvalMode));
      if (!allowed.includes(approvalMode)) assert.throws(()=>adapters.deepseek.start({
        request:{sessionId,approvalMode},paths:{interactiveApprovals:true},provider:{},
      }),/访问范围/);
    }
  }
  assert.throws(()=>adapters.deepseek.start({request:{approvalMode:'deepseek-full-access'},paths:{},provider:{}}),/本机普通聊天/);
});

test('approval compatibility does not grant untested CLI capabilities',()=>{
  const {cliCapabilities}=require('../build/shared/model-capabilities.js');
  for (const [id,version,expected] of [
    ['qwen','0.30.3',['ask','default','auto-edit','auto','qwen-yolo','plan']],
    ['qwen','0.30.5',['ask','default','auto-edit','auto','qwen-yolo','plan']],
    ['gemini','0.74.0',['ask','default','auto_edit','gemini-full-access','plan']],
    ['gemini','0.75.0-preview.0',['ask','default','auto_edit','gemini-full-access','plan']],
    ['claude','2.1.348',['ask','auto-edit','claude-full-access','plan']],
    ['antigravity','1.5.31',['ask','auto-edit','auto','antigravity-full-access','plan']],
  ]) {
    const modes=approvalFor(id,version).modes;
    assert.deepEqual(modes.text,expected);
    assert.deepEqual(modes.media,expected);
    assert.equal(cliCapabilities(id,version).reasoning,['claude','antigravity'].includes(id));
    assert.equal(cliCapabilities(id,version+'-unknown').reasoning,false);
    assert.deepEqual(approvalFor(id,version+'-unknown').modes.text,['ask']);
  }
});

test('Claude integrity failures cannot trigger another download and network errors identify the service',async t=>{
  const {fetchRuntime}=require('./harness-macos.cjs');
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-claude-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true,maxRetries:3}));
  const source=pinnedAsset('claude');
  const request=t.mock.method(globalThis,'fetch',async()=>new Response('wrong'));
  await assert.rejects(fetchRuntime('claude',source,path.join(folder,'test'),()=>{}),/校验失败/);
  assert.equal(request.mock.callCount(),1);
  request.mock.mockImplementation(async()=>{throw new TypeError('fetch failed',{cause:{code:'ENOTFOUND'}});});
  await assert.rejects(officialRelease('claude',{}),/registry.npmjs.org.*ENOTFOUND.*代理/);
  assert.equal(request.mock.callCount(),3);
});

test('Antigravity isolates each Chat model from Gemini, native sign-in and one-turn credentials',async t=>{
  const providerDirectory=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-agy-'));
  t.after(()=>fs.rm(providerDirectory,{recursive:true,force:true,maxRetries:3}));
  const paths={providerDirectory,env:{GEMINI_API_KEY:'inherited',COGNIX_PROVIDER_PROTOCOL:'stale'}};
  const provider={id:'fixture',protocol:'openai-chat',baseUrl:'https://example.test/v1',apiKey:'private',
    modelInfo:{contextWindow:32768,maxOutputTokens:4096}};
  const model='qwen4-max';
  const env=providerEnvironment(paths,'antigravity',model,provider);
  const directory=env.COGNIX_PROVIDER_PROFILE;
  assert.deepEqual(env,{COGNIX_PROVIDER_PROFILE:directory});
  const config=path.join(directory,'.gemini','config','config.json');
  const settings=JSON.parse(await fs.readFile(config,'utf8'));
  assert.deepEqual(settings,{gateway:{enabled:true,wireProtocol:'openai'},
    models:{defaultModelId:model,list:[{modelId:model,maxTokens:32768,maxOutputTokens:4096}]}});
  assert.notEqual(providerEnvironment(paths,'antigravity','glm-5.4',provider).COGNIX_PROVIDER_PROFILE,directory);
  assert.equal(providerEnvironment(paths,'antigravity',model,provider).COGNIX_PROVIDER_PROFILE,directory);
  const google=providerEnvironment(paths,'antigravity','gemini-3.1-pro-preview',
    {...provider,protocol:'gemini',baseUrl:'https://example.test/v1beta'});
  assert.notEqual(google.COGNIX_PROVIDER_PROFILE,directory);
  assert.equal(google.COGNIX_PROVIDER_BASE_URL,'https://example.test');
  assert.equal(google.COGNIX_PROVIDER_PROTOCOL,undefined);
  assert.deepEqual(JSON.parse(await fs.readFile(config,'utf8')),settings);
});

test('DeepSeek uses the selected model budgets without changing the provider or session scope',async t=>{
  const providerDirectory=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-dsh-'));
  t.after(()=>fs.rm(providerDirectory,{recursive:true,force:true,maxRetries:3}));
  const paths={providerDirectory,env:{}};
  for (const protocol of ['openai-chat','openai-responses','anthropic-messages','gemini']) {
    const custom=protocol!=='anthropic-messages';
    const baseUrl='https://gateway.example/'+(protocol==='gemini'?'v1beta':'v1');
    let directory;
    async function entry(modelInfo) {
      const env=providerEnvironment(paths,'deepseek','sample',{id:'ds',protocol,baseUrl,modelInfo});
      directory ||= env.COGNIX_PROVIDER_PROFILE;
      assert.equal(env.COGNIX_PROVIDER_PROFILE,directory);
      const overlay=await fs.readFile(path.join(directory,'cognix.yml'),'utf8');
      if (custom) return JSON.parse(overlay.match(/        models: (.*)/)[1])[0];
      return JSON.parse(overlay.match(/llm-deepseek\n  config: (.*)/)[1]).models[0];
    }
    assert.deepEqual(await entry({contextWindow:32768,maxOutputTokens:4096,maxInputTokens:16384}),
      {id:'sample',contextWindow:32768,maxTokens:4096});
    assert.deepEqual(await entry({contextWindow:32768,maxOutputTokens:99999}),
      {id:'sample',contextWindow:32768,maxTokens:32768});
    assert.deepEqual(await entry({contextWindow:131072}),
      {id:'sample',contextWindow:131072,...(!custom && {maxTokens:65536})});
    assert.deepEqual(await entry({contextWindow:1048576}),{id:'sample',contextWindow:1048576});
    assert.deepEqual(await entry({maxOutputTokens:2048}),{id:'sample',maxTokens:2048});
    assert.deepEqual(await entry({maxInputTokens:32768,contextWindow:-1,maxOutputTokens:NaN}),{id:'sample'});
    assert.deepEqual(await entry(),{id:'sample'});
  }
});

test('managed profiles, approval modes and inputs are scoped to the chosen CLI',async t=>{
  const providerDirectory=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-routing-'));
  t.after(()=>fs.rm(providerDirectory,{recursive:true,force:true,maxRetries:3}));
  const paths={providerDirectory,env:{}};
  const input={id:'test',protocol:'anthropic-messages',baseUrl:'https://api.deepseek.com/anthropic/v1',apiKey:'test-secret'};
  const route=(id,model)=>providerEnvironment(paths,id,model,input);
  const ds=route('deepseek','deepseek-v4-flash');
  const claude=route('claude','deepseek-v4-flash');
  const scope=mode=>providerEnvironment(paths,'deepseek','deepseek-v4-flash',input,undefined,mode).COGNIX_PROVIDER_PROFILE;
  assert.equal(scope('ask'),ds.COGNIX_PROVIDER_PROFILE);
  assert.equal(scope('never'),scope('ask'));
  assert.equal(new Set(['ask','deepseek-read-only','deepseek-full-access'].map(scope)).size,3);
  assert.notEqual(ds.COGNIX_PROVIDER_PROFILE,claude.COGNIX_PROVIDER_PROFILE);
  assert.notEqual(ds.COGNIX_PROVIDER_PROFILE,route('deepseek','deepseek-v4-pro').COGNIX_PROVIDER_PROFILE);
  assert.equal(ds.COGNIX_PROVIDER_BASE_URL,'https://api.deepseek.com/anthropic');
  const yaml=await fs.readFile(path.join(ds.COGNIX_PROVIDER_PROFILE,'cognix.yml'),'utf8');
  assert.ok(!yaml.includes(input.apiKey) && yaml.includes('deepseek-v4-flash') && yaml.includes('workspace-write'));
  assert.ok(yaml.includes('deepseek-official'));
  assert.equal(ds.COGNIX_PROVIDER_DSH_CUSTOM,undefined);
  const dirs=new Set([ds.COGNIX_PROVIDER_PROFILE]);
  for (const [protocol,api] of Object.entries({'openai-chat':'openai-completions','openai-responses':'openai-responses',gemini:'google-generative-ai'})) {
    const baseUrl='https://gateway.example/'+(protocol==='gemini'?'v1beta':'v1');
    const env=providerEnvironment(paths,'deepseek','deepseek-v4-flash',{...input,protocol,baseUrl});
    assert.equal(env.COGNIX_PROVIDER_DSH_CUSTOM,'1');
    assert.equal(env.COGNIX_PROVIDER_BASE_URL,baseUrl);
    dirs.add(env.COGNIX_PROVIDER_PROFILE);
    const overlay=await fs.readFile(path.join(env.COGNIX_PROVIDER_PROFILE,'cognix.yml'),'utf8');
    assert.ok(!overlay.includes(input.apiKey));
    assert.match(overlay,/llm-deepseek\n  disabled: true\n- id: llm-pi-ai/);
    assert.ok(overlay.includes('api: '+api));
    assert.ok(overlay.includes('apiKeyEnv: DSH_COGNIX_API_KEY'));
    assert.ok(overlay.includes('baseURL: !!js process.env.DSH_COGNIX_BASE_URL'));
    assert.ok(!overlay.includes(baseUrl));
    assert.ok(overlay.includes('"provider":"cognix"'));
  }
  assert.equal(dirs.size,4);
  for (const id of ['deepseek','claude']) {
    assert.equal(releases[id].offlineBundle,false);
    assert.equal(releases[id].openSource,id==='deepseek');
    assert.equal((await describeUpdate({id,available:false})).channel,id==='claude'?'stable':'preview');
    assert.deepEqual(approvalFor(id,'9.0.0').modes.text,['ask']);
    assert.deepEqual(approvalFor(id,releases[id].version).modes.text,id==='claude'?['ask','auto-edit','claude-full-access','plan']:['ask','deepseek-read-only','never','deepseek-full-access']);
    assert.equal(imageDelivery(id,true,[{kind:'image'}]).allowed,id==='claude');
    assert.throws(()=>providerEnvironment(paths,id,'model',{...input,protocol:id==='claude'?'openai-chat':'unknown'}),/协议/);
  }
});

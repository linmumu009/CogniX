'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const caps=require('../build/shared/model-capabilities.js');
const {bridgePaths,launchTurn,listHarnesses}=require('./bridge.cjs');
const {startProviderFixture}=require('../scripts/provider-fixture.cjs');
const {ProviderStore}=require('./providers.cjs');

test('public protocol hints use exact HTTPS hosts and leave custom Gemini gateways alone',()=>{
  for (const [host,name] of [
    ['api.deepseek.com','DeepSeek'],['api.openai.com','OpenAI'],['api.anthropic.com','Anthropic'],
    ['dashscope.aliyuncs.com','Bailian'],['dashscope-intl.aliyuncs.com','Bailian'],
    ['coding.dashscope.aliyuncs.com','Bailian'],['abc.cn-beijing.maas.aliyuncs.com','Bailian'],
    ['api.moonshot.cn','Kimi'],['open.bigmodel.cn','Zhipu'],['api.minimax.cn','MiniMax'],['api.minimax.io','MiniMax'],
    ['ark.cn-beijing.volces.com','Ark'],['api.siliconflow.cn','SiliconFlow'],['openrouter.ai','OpenRouter'],
  ]) {
    const base = 'https://'+host+'/v1';
    assert.equal(caps.documentedProvider(base),name);
    assert.equal(caps.siblingEndpoint(base,'openai-chat','gemini'),'');
  }
  assert.equal(caps.documentedProvider('https://GENERATIVELANGUAGE.googleapis.com:443/v1beta'),'Google');
  for (const input of ['','bad url','https://api.deepseek.com.invalid/v1','https://api.deepseek.com:9443/v1',
      'http://api.deepseek.com/v1','https://user@api.deepseek.com','https://gateway.example/deepseek/v1',
      'https://team.cn-beijing.maas.aliyuncs.com.invalid/v1']) assert.equal(caps.documentedProvider(input),'',input);
  assert.equal(caps.siblingEndpoint('https://api.deepseek.com:9443/team/v1','openai-chat','gemini'),
    'https://api.deepseek.com:9443/team/v1beta');
});

test('model wire restrictions apply only to documented deployments, never guessed from ID alone',()=>{
  const model='deepseek-v4.1-flash-1214';
  const baseUrl='https://dashscope.aliyuncs.com/v1beta';
  for (const protocol of ['openai-chat','openai-responses','anthropic-messages']) {
    assert.equal(caps.modelAllowsProtocol({protocol,baseUrl},model),true);
  }
  assert.equal(caps.supportsConnection('deepseek',{protocol:'gemini',baseUrl,model}),false);
  assert.equal(caps.supportsConnection('deepseek',{protocol:'gemini',baseUrl:'https://example.com/v1beta',model}),true);
  assert.equal(caps.modelAllowsProtocol({protocol:'openai-chat',baseUrl},'deepseek-r1'),true);
  assert.equal(caps.modelAllowsProtocol({protocol:'gemini',baseUrl},'custom-alias'),true);
});

test('explicit model protocols restrict catalog entries and model IDs without overriding known incompatibilities',()=>{
  const model = {id:'deployment',protocols:['anthropic-messages']};
  const connection = {protocol:'openai-responses',baseUrl:'https://example.test/v1',model:model.id,models:[model]};
  assert.equal(caps.supportsConnection('codex',connection),false);
  assert.equal(caps.modelAllowsProtocol(connection,model),false);
  assert.equal(caps.supportsConnection('claude',{...connection,protocol:'anthropic-messages'}),true);
  assert.deepEqual(caps.refreshCatalogModel(model,{id:model.id,protocols:['openai-chat']}).protocols,model.protocols);
  assert.equal(caps.modelAllowsProtocol({protocol:'gemini',baseUrl:'https://dashscope.aliyuncs.com/v1beta'},
    {id:'deepseek-v4.1-flash-1214',protocols:['gemini']}),false);
});

test('API protocols depend on the adapter and installed CLI generation',()=>{
  const matrix={
    codex:['openai-responses'],claude:['anthropic-messages'],gemini:['gemini'],
    qwen:['openai-chat','openai-responses','anthropic-messages','gemini'],
    stepcode:['openai-chat','openai-responses','anthropic-messages'],
    deepseek:['anthropic-messages','openai-chat','openai-responses','gemini'],
    antigravity:['gemini'],zcode:['openai-chat','openai-responses','anthropic-messages'],
  };
  for (const id of caps.harnessIds) assert.deepEqual(caps.protocolsForHarness(id),matrix[id]);
  assert.deepEqual(caps.protocolsForHarness('qwen','1.0.0-preview.1'),['openai-chat','openai-responses']);
  assert.equal(caps.supportsProtocol('qwen','anthropic-messages','1.0.0-preview.1'),false);
  assert.equal(caps.supportsProtocol('qwen','anthropic-messages','0.28.6'),true);
  assert.equal(caps.supportsConnection('deepseek',{protocol:'gemini',baseUrl:'https://example.com/v1'}),false);
  assert.equal(caps.supportsConnection('deepseek',{protocol:'gemini',baseUrl:'https://example.com/v1beta'}),true);
  const google = {protocol:'gemini',baseUrl:'https://example.com/v1beta',model:'gemini-3.1-pro-preview'};
  assert.equal(caps.supportsConnection('antigravity',google),true);
  assert.equal(caps.supportsConnection('antigravity',{...google,model:'custom'}),false);
  assert.equal(caps.supportsConnection('antigravity',{...google,baseUrl:'https://example.com/v1'}),false);
  assert.equal(caps.supportsConnection('zcode',google),false);
});
const {checkModelInput,canCountInput}=require('./model-input.cjs');

test('automatic effort follows the actual route, including fixed and undeclared levels',() => {
  for (const [levels,expected] of [
    [['high','low','medium'],'medium'],[['low','high','xhigh'],'high'],[['max'],'max'],
    [['off'],'off'],[['low','max'],''],[[],''],
  ]) assert.equal(caps.automaticEffort(levels),expected);
  assert.equal(caps.automaticEffort(['max'],'kimi/kimi-k3.1-pro'),'max');
  assert.equal(caps.automaticEffort(['low','medium','high','max'],'kimi-k3.1-pro','max'),'max');
  assert.equal(caps.automaticEffort(['low','medium','high'],'moonshot/kimi-k3.1-pro','max'),'');
  assert.equal(caps.automaticEffort(['low','high','max'],'k3','max'),'max');
  assert.deepEqual(caps.quickEfforts(caps.levels),['none','low','medium','high','max']);
  assert.deepEqual(caps.quickEfforts(['minimal','xhigh']),['minimal','xhigh']);
  assert.deepEqual(caps.quickEfforts(['minimal','low','high']),['low','high']);
  assert.equal(caps.quickEffortFor('minimal',['minimal','low','high']),'low');
});

test('one route resolves menu choices, defaults and the effort sent to the verified CLI',() => {
  const model='kimi-k3.1-pro';
  const provider={baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',protocol:'openai-responses',models:[{id:model}]};
  const route={model,provider,preference:'max'};
  const bundled=caps.resolveReasoning('codex',{...route,version:'0.117.0'});
  assert.deepEqual([bundled.quick,bundled.automatic,bundled.explicit,bundled.effort],[['low','medium','high'],'','','']);
  const upgraded=caps.resolveReasoning('codex',{...route,version:'0.173.0'});
  assert.deepEqual([upgraded.quick,upgraded.automatic,upgraded.explicit,upgraded.effort],[['low','medium','high','max'],'max','max','max']);
  assert.deepEqual(caps.resolveReasoning('codex',{...route,version:'0.173.0',provider:{...provider,protocol:'openai-chat'}}).levels,[]);
  assert.deepEqual(caps.resolveReasoning('codex',{...route,version:'0.174.0'}).levels,[]);

  const other={...provider,baseUrl:'https://example.invalid/v1',models:[{id:model,reasoningLevels:['low','medium','high']}]};
  const switched=caps.resolveReasoning('codex',{...route,provider:other,version:'0.173.0',preference:'low'});
  assert.deepEqual([switched.quick,switched.automatic,switched.explicit,switched.effort],[['low','medium','high'],'','low','low']);
  assert.deepEqual(caps.resolveReasoning('codex',{...route,provider:{...other,models:[{id:model,enabled:false}]},
    version:'0.173.0'}).levels,[]);

  const native={model:'alias',aliases:{alias:'canonical'},models:{canonical:{reasoningLevels:['minimal','low','high']}}};
  const selected=caps.resolveReasoning('codex',{native,version:'0.117.0',preference:'minimal'});
  assert.deepEqual([selected.resolved,selected.quick,selected.activeQuick,selected.automatic,selected.effort],
    ['canonical',['low','high'],'low','high','minimal']);
});

test('provider model metadata keeps input and context separate and filters unsupported levels',() => {
  const info=caps.normalize({inputTokenLimit:4000,context_window:5000,supported_reasoning_levels:[{effort:'medium'},'low','unrecognized','max']});
  assert.deepEqual(info,{maxInputTokens:4000,contextWindow:5000,reasoningLevels:['low','medium','max']});
  assert.deepEqual(caps.available('codex',info),['low','medium']);
  assert.deepEqual(caps.normalize({context_length:Infinity,inputTokenLimit:-1,maxOutputTokens:0}),{});
  for (const item of [{maxOutputTokens:700},{outputTokenLimit:700},{max_output_tokens:700},
    {max_completion_tokens:700},{top_provider:{max_completion_tokens:700}}])
    assert.deepEqual(caps.normalize(item),{maxOutputTokens:700});
  assert.deepEqual(caps.normalize({max_output_tokens:3.5,inputTokenLimit:4000}),{maxInputTokens:4000});
  assert.deepEqual(caps.normalize({architecture:{input_modalities:['text']}}),{imageInput:false,pdfInput:false});
  assert.deepEqual(caps.normalize({inputModalities:['text','image']}),{imageInput:true});
  assert.deepEqual(caps.normalize({inputModalities:['PDF'],imageInput:true}),{imageInput:true,pdfInput:true});
  assert.deepEqual(caps.normalize({supportedReasoningEfforts:[{reasoningEffort:'low'}]}),{reasoningLevels:['low']});
  assert.deepEqual(caps.normalize({supportedReasoningEfforts:[]}),{reasoningLevels:[]});
  assert.deepEqual(caps.normalize({default_reasoning_level:'low',supported_reasoning_levels:['low','high']}),
    {defaultReasoningEffort:'low',reasoningLevels:['low','high']});
});

test('reasoning tiers require a verified adapter and a model whose wire format can express them',() => {
  const info={reasoningLevels:['off','low','medium','high','xhigh','max']};
  const gemini={connected:true,version:'0.71.1',model:'gemini-3-pro-preview',baseUrl:'https://gateway.invalid/v1beta'};
  assert.deepEqual(caps.available('gemini',info,'gemini',gemini),['low','high']);
  assert.deepEqual(caps.available('gemini',{},'gemini',gemini),[]);
  assert.deepEqual(caps.available('gemini',{},'gemini',{...gemini,baseUrl:'https://generativelanguage.googleapis.com/v1beta'}),['low','high']);
  assert.deepEqual(caps.available('gemini',{reasoningLevels:[]},'gemini',{...gemini,baseUrl:'https://generativelanguage.googleapis.com/v1beta'}),[]);
  assert.deepEqual(caps.available('gemini',info,'gemini',{...gemini,baseUrl:'https://generativelanguage.googleapis.com/v1beta2'}),[]);
  assert.deepEqual(caps.available('gemini',info,'gemini',{...gemini,model:'gemini-4-neon'}),['low','medium','high','xhigh']);
  assert.deepEqual(caps.available('gemini',info,'gemini',{...gemini,model:'gemini-3-conjecture-7000'}),[]);
  assert.deepEqual(caps.available('gemini',info,'gemini',{...gemini,version:'0.72.0'}),[]);
  assert.deepEqual(caps.geminiThinkingConfig('gemini-2.5-flash','off'),{thinkingBudget:0});
  assert.equal(caps.geminiThinkingConfig('gemini-2.5-pro','off'),undefined);
  assert.deepEqual(caps.available('stepcode',info,'openai-chat'),['low','medium','high','xhigh','max']);
  assert.deepEqual(caps.available('stepcode',info,'anthropic-messages'),['off','low','medium','high']);
  assert.deepEqual(caps.available('qwen',info,'anthropic-messages'),['low','medium','high']);
  assert.deepEqual(caps.available('qwen',info,'gemini',{model:'gemini-4-neon'}),['low','medium','high','xhigh']);
  assert.deepEqual(caps.available('qwen',info,'gemini',{model:'gemini-2.5-flash'}),[]);
  assert.deepEqual(caps.available('qwen',info,'openai-responses',{model:'gpt-5.4'}),['low','medium','high','xhigh']);
  assert.deepEqual(caps.available('qwen',info,'openai-chat',{model:'kimi-k3'}),['low','high','max']);
  assert.deepEqual(caps.available('qwen',info,'openai-chat',{model:'deepseek-v4-pro',baseUrl:'https://gateway.invalid/v1'}),['high','max']);
  assert.deepEqual(caps.available('qwen',info,'openai-chat',{model:'deepseek-v4-pro',baseUrl:'https://api.deepseek.com/v1'}),['low','high','max']);
  const qwenCloud={baseUrl:'https://maas.qwencloudapi.com/compatible-mode/v1'};
  assert.deepEqual(caps.available('qwen',info,'openai-chat',{...qwenCloud,model:'qwen3.7-plus'}),[]);
  assert.deepEqual(caps.available('qwen',info,'openai-chat',{...qwenCloud,model:'qwen3.8-flash'}),['low','medium','xhigh']);
  assert.deepEqual(caps.available('qwen',info,'openai-chat',{model:'gemini-2.5-flash'}),['low','medium','high','xhigh']);
  assert.deepEqual(caps.available('codex',info,'openai-responses',{version:'0.117.0'}),['low','medium','high','xhigh']);
  assert.deepEqual(caps.available('codex',info,'openai-responses',{version:'0.173.0'}),['low','medium','high','xhigh','max']);
});

test('catalog refresh follows provider changes while preserving explicit and legacy model choices',() => {
  const manual={id:'deployment',reasoningLevels:['low']};
  const metadata={effort:{supported_levels:['low','high','max'],default_level:'high'},context_window:65536};
  assert.deepEqual(caps.refreshCatalogModel(manual,metadata),{...manual,contextWindow:65536});
  assert.deepEqual(caps.refreshCatalogModel({id:manual.id,reasoningLevels:[]},metadata).reasoningLevels,[]);
  const automatic=caps.refreshCatalogModel({id:manual.id},metadata);
  assert.deepEqual(automatic,{id:manual.id,reasoningLevelsSource:'catalog',contextWindow:65536,
    reasoningLevels:['low','high','max'],defaultReasoningEffort:'high'});
  const withdrawn=caps.refreshCatalogModel(automatic,{capabilities:{effort:{low:{supported:false},high:{supported:false}}}});
  assert.deepEqual(withdrawn.reasoningLevels,[]);
  assert.equal(withdrawn.defaultReasoningEffort,undefined);
  assert.deepEqual(caps.refreshCatalogModel(withdrawn,{id:manual.id}),{id:manual.id,contextWindow:65536});
  assert.deepEqual(caps.normalize({supportedReasoningEfforts:['unknown']}),{reasoningLevels:[]});
});

test('exact token preflight rejects oversized input before inference and does not send plan grants to counter',async t => {
  const gateway=await startProviderFixture();t.after(() => gateway.close());
  const provider={...gateway,protocol:'openai-responses',modelInfo:{maxInputTokens:1000}};
  assert.equal(canCountInput(provider),true);
  assert.equal(canCountInput({...provider,kind:'chatgpt'}),false);
  await assert.rejects(checkModelInput(provider,{prompt:'OVER-LIMIT'},new AbortController().signal,()=>{}),/3000.*1000/);
  assert.deepEqual(gateway.routes.map(r=>r.pathname),['/v1/responses/input_tokens']);
  assert.equal(gateway.requests.length,0);
});

const root=path.resolve(__dirname,'..');
const installed=process.platform==='win32' && fs.existsSync(path.join(root,'build/harnesses/launchers/codex.cjs'));
const bailian={baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',protocol:'openai-responses'};

test('Qwen4-Max uses documented Bailian tiers only in the absence of a model declaration',() => {
  const model={id:'qwen4-max',contextWindow:1000000};
  const effective=caps.withProviderReasoning(model,bailian);
  assert.deepEqual(effective,{...model,reasoningLevels:['none','low','high','xhigh'],defaultReasoningEffort:'high'});
  assert.deepEqual(caps.available('codex',effective,bailian.protocol,{version:'0.173.0'}),['none','low','high','xhigh']);
  for (const reasoningLevels of [[],['low']]) {
    const declared={...model,reasoningLevels};
    assert.equal(caps.withProviderReasoning(declared,bailian),declared);
  }
  for (const baseUrl of ['https://dashscope.aliyuncs.com.example.org/v1','https://proxy.test/v1']) {
    assert.equal(caps.withProviderReasoning(model,{...bailian,baseUrl}),model);
  }
  assert.equal(caps.withProviderReasoning(model,{...bailian,protocol:'gemini'}),model);
  assert.equal(caps.withProviderReasoning({id:'qwen4-max-alias'},bailian).reasoningLevels,undefined);
  assert.equal(model.reasoningLevels,undefined);
});

test('Bailian distinguishes deployment IDs, protocol and snapshot before applying harness limits',() => {
  const info=(id,protocol=bailian.protocol)=>caps.withProviderReasoning({id},{...bailian,protocol});
  assert.deepEqual(info('deepseek-v4.1-flash-1017').reasoningLevels,['high','max']);
  assert.deepEqual(info('deepseek-v4.1-flash').reasoningLevels,['none','low','high','max']);
  assert.deepEqual(info('glm-5.4').reasoningLevels,['low','high','max']);
  assert.deepEqual(caps.available('codex',info('glm-5.4'),bailian.protocol,{version:'0.117.0'}),['low','high']);
  assert.deepEqual(info('kimi-k3.1-pro').reasoningLevels,['low','medium','high','max']);
  for (const [id,tiers] of [['kimi/kimi-k3.1-pro',['max']],['stepfun/step-5',['low','medium','high']]]) {
    assert.deepEqual(info(id),{id,reasoningAlternativeProtocol:'openai-chat'});
    assert.deepEqual(info(id,'openai-chat').reasoningLevels,tiers);
    assert.deepEqual(caps.available('stepcode',info(id,'openai-chat'),'openai-chat',{version:'0.1.8'}),tiers);
    assert.deepEqual(caps.withProviderReasoning({id,reasoningLevels:[]},bailian),{id,reasoningLevels:[]});
  }
});

test('ID-only Bailian models send selected efforts through their configured CLI protocols', {skip:!installed},async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cognix-qwen4-max-'));
  t.after(() => fs.promises.rm(dir,{recursive:true,force:true,maxRetries:4}));
  const store=new ProviderStore(path.join(dir,'providers.json'));
  const paths=bridgePaths(root,false,'',dir);
  if (process.env.COGNIX_QA_CODEX_DIR) paths.env.COGNIX_USER_HARNESS_DIR=process.env.COGNIX_QA_CODEX_DIR;
  const codex=(await listHarnesses(paths)).find(item=>item.id==='codex');
  const max=codex.version==='0.173.0' ? ['max'] : [];
  const cases=[
    ['codex','qwen4-max',['none','low','high','xhigh']],
    ['codex','glm-5.4',['low','high',...max]],
    ['codex','deepseek-v4.1-flash-1017',['high',...max]],
    ['stepcode','stepfun/step-5',['low','medium','high']],
    ['stepcode','kimi/kimi-k3.1-pro',['max']],
  ];
  for (const [index,[harness,model,tiers]] of cases.entries()) {
    const protocol=harness==='codex' ? 'openai-responses' : 'openai-chat';
    const id='test-'+index;
    await store.save({...bailian,id,protocol,models:[{id:model}]});
    const resolved=await store.resolve(id,model);
    const gateway=await startProviderFixture(protocol,'v1',undefined,undefined,{id:model});
    t.after(()=>gateway.close());
    const provider={...resolved,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};
    for (const reasoningEffort of tiers) {
      const request={harness,runId:'verify-'+reasoningEffort,model,reasoningEffort,prompt:'Reply OK.'};
      const events=[];
      const turn=launchTurn({...paths,interactiveCodex:reasoningEffort !== 'high'},request,dir,e=>events.push(e),provider);
      const timer=setTimeout(()=>turn.stop().catch(()=>{}),45000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      assert.equal(events.at(-1)?.type,'done',model+': '+events.at(-1)?.message);
      const body=gateway.requests.at(-1);
      assert.equal(protocol==='openai-chat' ? body?.reasoning_effort : body?.reasoning?.effort,reasoningEffort,model);
    }
  }
});

test('bundled Codex exec and app-server use the selected effort on the wire', {skip:!installed},async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cognix-model-settings-'));
  t.after(() => fs.promises.rm(dir,{recursive:true,force:true,maxRetries:4}));
  const gateway=await startProviderFixture();t.after(() => gateway.close());
  const provider={id:'sample',revision:'v1',protocol:'openai-responses',apiKey:gateway.apiKey,baseUrl:gateway.baseUrl,model:gateway.model,
    modelInfo:{reasoningLevels:['low','high'],contextWindow:32000}};
  const paths=bridgePaths(root,false,'',dir);
  const request={harness:'codex',runId:'check',model:provider.model,prompt:'Reply OK.'};
  assert.throws(()=>launchTurn(paths,{...request,reasoningEffort:'max'},dir,()=>{},provider),/推理强度/);
  const events=[];
  for (const [interactiveCodex,reasoningEffort] of [[false,'high'],[true,'low']]) {
    const turn=launchTurn({...paths,interactiveCodex},{...request,reasoningEffort},dir,e=>events.push(e),provider);
    const timer=setTimeout(()=>turn.stop().catch(()=>{}),45000);
    try {await turn.closed;} finally {clearTimeout(timer);}
    assert.equal(events.at(-1)?.type,'done',events.at(-1)?.message);
    assert.equal(gateway.requests.at(-1)?.reasoning?.effort,reasoningEffort);
  }
});

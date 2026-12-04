'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const caps=require('../renderer/model-capabilities.js');
const {bridgePaths,launchTurn}=require('./bridge.cjs');
const {startProviderFixture}=require('../scripts/provider-fixture.cjs');
const {checkModelInput,canCountInput}=require('./model-input.cjs');

test('provider model metadata keeps input and context separate and filters unsupported levels',() => {
  const info=caps.normalize({inputTokenLimit:4000,context_window:5000,supported_reasoning_levels:[{effort:'medium'},'low','unrecognized','max']});
  assert.deepEqual(info,{maxInputTokens:4000,contextWindow:5000,reasoningLevels:['low','medium','max']});
  assert.deepEqual(caps.available('codex',info),['low','medium']);
  assert.deepEqual(caps.normalize({context_length:Infinity,inputTokenLimit:-1}),{});
  assert.deepEqual(caps.normalize({architecture:{input_modalities:['text']}}),{imageInput:false,pdfInput:false});
  assert.deepEqual(caps.normalize({inputModalities:['text','image']}),{imageInput:true});
  assert.deepEqual(caps.normalize({inputModalities:['PDF'],imageInput:true}),{imageInput:true,pdfInput:true});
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

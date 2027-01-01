'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const caps=require('../build/shared/model-capabilities.js');
const {openProviderRoute,prepareApiEffort}=require('./provider-effort.cjs');

const bailian='https://dashscope.aliyuncs.com/compatible-mode/v1';
function resolve(harness,version,model,protocol,baseUrl,levels,preference) {
  const row={id:model,...(levels && {reasoningLevels:levels})};
  const provider={protocol,baseUrl,models:[row]};
  const menu=caps.resolveReasoning(harness,{version,model,provider,preference});
  const wire=caps.resolveReasoning(harness,{version,model,provider:{protocol,baseUrl},modelInfo:row,preference});
  assert.deepEqual(menu,wire);
  if (menu.effort) assert.ok(caps.canSendWithVerifiedVersion(harness,{model,provider,preference}));
  return menu;
}

test('ZCode on Bailian separates default, explicit off, unsupported manual levels and unknown versions',()=>{
  const choose=(model,levels,preference,version='0.18.0',protocol='openai-responses')=>
    resolve('zcode',version,model,protocol,bailian,levels,preference);
  for (const protocol of ['openai-chat','openai-responses']) {
    const glm=choose('glm-5.4',undefined,'','0.18.0',protocol);
    assert.deepEqual(glm.levels,['low','high','max']);
    assert.equal(glm.inherited,'max');
    assert.equal(glm.effort,'');
    assert.equal(glm.activeQuick,'');
    assert.equal(choose('glm-5.4',caps.levels,'max','0.18.0',protocol).effort,'max');
  }
  assert.equal(choose('glm-5.4',['none','low'],'none').effort,'');
  assert.deepEqual(choose('glm-5.4',['none','low'],'none').levels,['low']);
  assert.deepEqual(choose('glm-5.4',[], 'max').levels,[]);
  assert.equal(choose('qwen4-max',undefined,'none').effort,'none');
  assert.equal(choose('qwen4-max',undefined,'none','0.18.0','openai-chat').effort,'');
  assert.deepEqual(choose('qwen4-max',undefined,'high','0.18.0-unknown').levels,[]);
  assert.equal(choose('qwen4-max',['high']).effort,'');
  assert.equal(choose('glm-5.4',['high'],'high','0.18.0','anthropic-messages').effort,'');
  assert.equal(resolve('zcode','0.18.0','glm-5.4','openai-responses','https://custom.example/v1',['medium'],'medium').effort,'medium');
});

test('all eight adapters require an eligible version, model, protocol and explicit preference',()=>{
  for (const [id,versions,protocol,model] of [
    ['codex',['0.117.0','0.178.0-alpha.5'],'openai-responses','gpt-5.4'],
    ['qwen',['0.30.0','1.0.0-preview.2'],'openai-responses','gpt-5.4'],
    ['gemini',['0.73.0','0.74.0-preview.0'],'gemini','gemini-3.1-pro-preview'],
    ['stepcode',['0.1.8','0.2.0'],'openai-chat','custom'],
    ['claude',['2.1.345','2.1.352','2.1.354'],'anthropic-messages','qwen4-max'],
    ['antigravity',['1.5.28','1.5.31','1.6.1','1.6.5','1.6.7'],'gemini','gemini-3.1-pro-preview'],
    ['antigravity',['1.5.28','1.5.31','1.6.1','1.6.5','1.6.7'],'openai-chat','qwen4-max'],
    ['deepseek',['0.2.3-alpha.3','0.3.0-rc.2','0.3.0-rc.4'],'openai-chat','glm-5.4'],
    ['zcode',['0.18.0'],'openai-responses','glm-5.4'],
  ]) for (const version of versions) {
    const base='https://example.test/'+(protocol==='gemini'?'v1beta':'v1');
    const choose=(v,p,effort)=>resolve(id,v,model,p,base,['low','high'],effort);
    assert.equal(choose(version,protocol).effort,'',id);
    assert.equal(choose(version,protocol,'high').effort,'high',id+' '+version);
    assert.deepEqual(choose(version+'-unknown',protocol,'high').levels,[]);
    assert.deepEqual(choose(version,'unknown','high').levels,[]);
  }
});

async function fixture(t) {
  const captured=[];
  const server=http.createServer(async (req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));
    captured.push({url:req.url,headers:req.headers,body});
    if (body.fail) {
      res.writeHead(body.fail,{'content-type':'application/json'});
      res.end(body.error);
    } else {
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end('data: ok\n\n');
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const base='http://127.0.0.1:'+server.address().port;
  async function route(protocol,effort,harness='zcode',model='glm-5.4') {
    const events=[],cleanup=[];
    const turn={cleanup,emit:e=>events.push(e),paths:{env:{}},request:{harness,model,reasoningEffort:effort},
      provider:{baseUrl:base+(protocol==='gemini'?'/v1beta':'/v1'),protocol,apiKey:'test-credential'}};
    const {url,token}=await openProviderRoute(turn);
    t.after(()=>cleanup.forEach(fn=>fn()));
    const send=async(body,path='/v1/responses',key=token)=>{
      const res=await fetch(url+path,{method:'POST',headers:protocol==='gemini'?{'x-goog-api-key':key}:
        {authorization:'Bearer '+key},body:JSON.stringify(body)});
      return {status:res.status,text:await res.text()};
    };
    const fail=()=>{turn.emit({type:'error',message:'Failed to process error response'});return events.at(-1).message;};
    return {send,fail,token};
  }
  return {captured,route,base};
}

test('Antigravity Chat keeps concurrent default and explicit turns isolated and pinned to the selected model',async t=>{
  const {captured,base}=await fixture(t);
  const model='qwen4-max', protocol='openai-chat', apiKey='fixture-secret';
  const choose=level=>resolve('antigravity','1.6.5',model,protocol,bailian,undefined,level);
  assert.equal(choose('none').effort,'');
  assert.equal(choose('high').effort,'high');
  async function prepare(reasoningEffort) {
    const cleanup=[], env={};
    t.after(()=>cleanup.forEach(fn=>fn()));
    await prepareApiEffort({provider:{baseUrl:base+'/compatible-mode/v1',protocol,apiKey},paths:{env},
      request:{harness:'antigravity',model,reasoningEffort},cleanup,emit:()=>{}});
    assert.equal(env.COGNIX_PROVIDER_PROTOCOL,protocol);
    assert.notEqual(env.COGNIX_MODEL_API_KEY,apiKey);
    return env;
  }
  const [a,b]=await Promise.all([prepare(),prepare('high')]);
  const send=(env,id=model,token=env.COGNIX_MODEL_API_KEY)=>fetch(env.COGNIX_PROVIDER_BASE_URL+'/chat/completions',
    {method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({model:id,reasoning_effort:'low'})});
  assert.equal((await send(a,model,b.COGNIX_MODEL_API_KEY)).status,403);
  assert.equal((await send(b,'other')).status,400);
  for (const env of [a,b]) assert.equal((await send(env)).status,200);
  assert.deepEqual(captured.map(r=>r.body),[{model},{model,reasoning_effort:'high'}]);
  assert.ok(captured.every(r=>r.url==='/compatible-mode/v1/chat/completions' && r.headers.authorization==='Bearer '+apiKey));
});

test('ZCode strips injected defaults and only emits the selected protocol field',async t=>{
  const {captured,route}=await fixture(t);
  const original={model:'glm-5.4',reasoning:{effort:'none',summary:'auto'},reasoning_effort:'none',
    thinking:{type:'disabled'},enable_thinking:false,stream:true,input:[{text:'保留'}]};
  for (const [protocol,path,effort,fields] of [
    ['openai-responses','/v1/responses',undefined,{}],
    ['openai-responses','/v1/responses','max',{reasoning:{summary:'auto',effort:'max'}}],
    ['openai-chat','/v1/chat/completions','high',{reasoning_effort:'high'}],
    ['anthropic-messages','/v1/messages?beta=true','low',{thinking:{type:'adaptive'},output_config:{effort:'low'}}],
  ]) {
    const {send}=await route(protocol,effort);
    assert.equal((await send(original,path)).text,'data: ok\n\n');
    assert.deepEqual(captured.at(-1).body,{model:original.model,stream:true,input:original.input,reasoning:{summary:'auto'},...fields});
  }
  const {send}=await route('openai-responses','none','zcode','qwen4-max');
  await send({model:'qwen4-max'});
  assert.deepEqual(captured.at(-1).body.reasoning,{effort:'none'});
});

test('a per-turn token only allows the pinned upstream and model, and errors stay bounded and private',async t=>{
  const {captured,route}=await fixture(t);
  const {send,fail,token}=await route('openai-responses');
  const model='glm-5.4';
  assert.equal((await send({model},'/v1/responses','bad')).status,403);
  assert.equal((await send({model},'/v1/other')).status,403);
  assert.equal((await send({model:'other'})).status,400);
  assert.equal(captured.length,0);
  const body={model,fail:400,error:JSON.stringify({error:{code:'InvalidParameter',
    message:'reasoning.effort invalid test-credential '+token+' Bearer hide-me https://secret.invalid'}})};
  const response=await send(body);
  assert.equal(response.status,400);
  const error=fail();
  assert.match(error,/HTTP 400.*InvalidParameter.*reasoning.effort invalid/);
  assert.doesNotMatch(error+response.text,/test-credential|hide-me|secret\.invalid/);
  assert.ok(!(error+response.text).includes(token));
  assert.equal(captured[0].headers.authorization,'Bearer test-credential');
  for (const raw of ['<html>private</html>','{"error":"private','private'.repeat(4000)]) {
    await send({...body,fail:502,error:raw});
    assert.match(fail(),/HTTP 502/);
    assert.doesNotMatch(fail(),/private/);
  }
  await send({model});
  assert.doesNotMatch(fail(),/HTTP 502/);
});

test('Gemini effort changes only the selected model, and default turns keep their normal connection',async t=>{
  const {captured,route}=await fixture(t);
  const model='gemini-3.1-pro-preview';
  const {send}=await route('gemini','low','antigravity',model);
  const body={generationConfig:{thinkingConfig:{includeThoughts:true,thinkingBudget:1024},temperature:0.1}};
  for (const id of ['gemini-3.1-flash-lite',model]) await send(body,'/v1beta/models/'+id+':streamGenerateContent?alt=sse');
  assert.deepEqual(captured[0].body,body);
  assert.deepEqual(captured[1].body.generationConfig,{temperature:0.1,thinkingConfig:{includeThoughts:true,thinkingLevel:'LOW'}});
  const turn={provider:{},request:{harness:'deepseek'},paths:{env:{}}};
  await prepareApiEffort(turn);
  assert.deepEqual(turn.paths.env,{});
});

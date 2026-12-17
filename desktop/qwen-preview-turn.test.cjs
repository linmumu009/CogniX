'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {providerProfile} = require('./provider-runtime.cjs');
const {prepareQwenPreview,version} = require('./qwen-preview-turn.cjs');

test('Qwen preview preserves a Responses provider prefix and only exposes its selected local route',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-preview-route-'));
  const calls=[];
  const gateway=http.createServer(async (req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({url:req.url,key:req.headers.authorization,body:JSON.parse(Buffer.concat(chunks))});
    res.writeHead(200,{'content-type':'text/event-stream'}).end('data: test\n\n');
  });
  const cleanup=[];
  t.after(async ()=>{
    for (const close of cleanup) await close();
    gateway.close();
    gateway.closeAllConnections();
    await fs.rm(directory,{recursive:true,force:true});
  });
  gateway.listen(0,'127.0.0.1');
  await once(gateway,'listening');
  const paths={providerDirectory:directory,env:{}};
  const request={model:'qwen4-max',approvalMode:'auto-edit',reasoningEffort:'high'};
  const provider={id:'dashscope',revision:'1',protocol:'openai-responses',apiKey:'fixture-key',
    baseUrl:'http://127.0.0.1:'+gateway.address().port+'/compatible-mode/v1'};
  const turn={paths,request,provider,cleanup,signal:new AbortController().signal};
  assert.equal(await prepareQwenPreview(turn,version),true);
  const root=path.join(providerProfile(paths,'qwen',request.model,provider).directory,'preview');
  const [session]=await fs.readdir(root);
  const settings=path.join(root,session,'settings.json');
  const payload=JSON.parse(await fs.readFile(settings,'utf8'));
  assert.equal(payload.model.name,'cognix/qwen4-max');
  assert.equal(payload.model.preferences[payload.model.name].reasoning.effort,'high');
  const config=payload.providers.cognix;
  assert.equal(config.protocol,'openai-responses');
  assert.equal(config.models[0].capabilities.vision,undefined);
  assert.notEqual(config.apiKey,provider.apiKey);
  const body={model:request.model,input:'hello',reasoning:{effort:'high'}};
  const post=(route,key)=>fetch(config.baseUrl+route,{method:'POST',
    headers:{authorization:'Bearer '+key},body:JSON.stringify(body)});
  assert.equal((await post('/chat/completions',config.apiKey)).status,404);
  assert.equal((await post('/responses','wrong')).status,404);
  assert.equal(await (await post('/responses',config.apiKey)).text(),'data: test\n\n');
  assert.deepEqual(calls,[{url:'/compatible-mode/v1/responses',key:'Bearer fixture-key',body}]);
  await cleanup.pop()();
  await assert.rejects(fs.access(settings),{code:'ENOENT'});
});

test('Qwen preview explains the specific unsupported request without changing the provider',async ()=>{
  const turn={paths:{},request:{},provider:{protocol:'openai-responses'}};
  await assert.rejects(prepareQwenPreview({...turn,provider:{protocol:'gemini'}},version),
    e=>e.message.includes('连接协议') && !e.message.includes('订阅'));
  await assert.rejects(prepareQwenPreview({...turn,paths:{ephemeral:true}},version),/临时聊天/);
  await assert.rejects(prepareQwenPreview({...turn,request:{images:[{}]}},version),/原始附件/);
  await assert.rejects(prepareQwenPreview({...turn,provider:{kind:'qwen-subscription'}},version),/千问订阅/);
  await assert.rejects(prepareQwenPreview({...turn,request:{sessionId:'old'}},version),/该会话使用 Qwen Code 0\.x/);
  assert.equal(await prepareQwenPreview(turn,'0.28.6'),false);
});

test('Qwen preview images require a verified interactive version, route and vision model',async t=>{
  const providerDirectory=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-preview-image-'));
  const paths={providerDirectory,env:{},interactiveApprovals:true};
  const request={model:'fixture',images:[{kind:'image'}]};
  const cleanup=[];
  t.after(async ()=>{
    for (const close of cleanup) await close();
    await fs.rm(providerDirectory,{recursive:true,force:true});
  });
  for (const protocol of ['openai-chat','openai-responses']) {
    const provider={id:protocol,revision:'v1',protocol,baseUrl:'http://127.0.0.1:1/v1',
      apiKey:'fixture-key',modelInfo:{imageInput:true,pdfInput:true}};
    const turn={paths,request,provider,cleanup,signal:new AbortController().signal};
    await assert.rejects(prepareQwenPreview(turn,'1.0.0-preview.99'),/尚未验证/);
    await assert.rejects(prepareQwenPreview({...turn,provider:undefined},version),/OpenAI Chat/);
    await assert.rejects(prepareQwenPreview({...turn,provider:{...provider,modelInfo:{}}},version),/尚未确认/);
    await assert.rejects(prepareQwenPreview({...turn,provider:{...provider,modelInfo:{imageInput:false}}},version),/不支持图片/);
    await assert.rejects(prepareQwenPreview({...turn,request:{...request,images:[{kind:'document'}]}},version),/PDF 原件/);
    await assert.rejects(prepareQwenPreview({...turn,request:{...request,images:Array(5).fill({kind:'image'})}},version),/最多接收 4/);
    assert.equal(await prepareQwenPreview(turn,'0.30.0'),false);
    assert.equal(await prepareQwenPreview(turn,version),true);
    const root=path.join(providerProfile(paths,'qwen',request.model,provider).directory,'preview');
    const [session]=await fs.readdir(root);
    const settings=JSON.parse(await fs.readFile(path.join(root,session,'settings.json'),'utf8'));
    assert.equal(settings.providers.cognix.models[0].capabilities.vision,true);
    assert.equal(JSON.stringify(settings).includes(provider.apiKey),false);
  }
});

test('unattended Qwen launches reject desktop permissions and malformed profile references',async ()=>{
  const turn={paths:{},request:{approvalMode:'qwen-full-access'}};
  await assert.rejects(prepareQwenPreview(turn,version),/普通聊天/);
  for (const sessionId of ['qwen-preview-x_y','qwen-preview-../wrong','qwen-preview-'])
    await assert.rejects(prepareQwenPreview({...turn,request:{sessionId}},version),/会话标识/);
});

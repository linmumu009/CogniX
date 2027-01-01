'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {coreEvent} = require('../build/shared/desktop-ipc.js');
const {adapters} = require('./harness-adapters.cjs');

async function runFixture(t,harness,request,source,providerProtocol) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-external-harness-'));
  t.after(() => fs.rm(cwd,{recursive:true,force:true,maxRetries:3}));
  const fixture = `const assert = require('node:assert/strict');
    const send = frame => console.log(JSON.stringify(frame));
    require('node:readline').createInterface({input:process.stdin}).on('line',line => {
      const call = JSON.parse(line);
      ${source}
    });`;
  await fs.writeFile(path.join(cwd,harness === 'antigravity' ? 'antigravity-acp' : 'zcode-app-server'),fixture);
  const events = [];
  const turn = adapters[harness].start({paths:{executable:process.execPath,env:process.env,providerProtocol},cwd,request,
    blocks:[],validId:value => typeof value === 'string',emit(event) {
      events.push(event);
      if (event.type === 'request') queueMicrotask(() => turn.control({type:'respond',requestId:event.requestId,decision:'allow'}));
    }});
  const timeout = setTimeout(() => {void turn.stop();},5000);
  try {await turn.closed;}
  finally {clearTimeout(timeout);}
  return events;
}

test('ACP does not send the prompt when the CLI reports another approval mode',async t => {
  const events = await runFixture(t,'antigravity',{approvalMode:'plan',prompt:'do not send'},`
    if (call.method === 'initialize') send({id:1,result:{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server'}}});
    else if (call.method === 'session/new') send({id:2,result:{sessionId:'test',configOptions:[
      {id:'mode',type:'select',category:'mode',options:[{value:'plan'}]},
    ]}});
    else if (call.method === 'session/set_config_option')
      send({id:4,result:{configOptions:[{id:'mode',currentValue:'auto'}]}});
    else assert.fail(call.method);
  `);
  assert.equal(events.at(-1)?.type,'error');
  assert.match(events.at(-1).message,/未确认所选批准方式/);
  assert.equal(events.some(event=>event.type==='session'),false);
});

test('Antigravity verifies the exact ACP ID for the Gemini 3.1 Pro API preview without changing the provider model',async t => {
  const preview='gemini-3.1-pro-preview', acp='gemini-3.1-pro';
  const run=async (model,protocol,reported,current='gemini-4-neon')=>{
    const request=Object.freeze({model,prompt:'example'});
    const events=await runFixture(t,'antigravity',request,`
      if (call.method === 'initialize') send({id:1,result:{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server'}}});
      else if (call.method === 'session/new') send({id:2,result:{sessionId:'test',configOptions:[
        {id:'model',type:'select',category:'model',currentValue:'${current}',options:[{value:'${acp}'},{value:'gemini-other'}]},
      ]}});
      else if (call.method === 'session/set_config_option') {
        assert.deepEqual(call.params,{sessionId:'test',configId:'model',value:'${acp}'});
        send({id:5,result:{configOptions:[{id:'model',category:'model',currentValue:'${reported}'}]}});
      } else if (call.method === 'session/prompt') {
        send({method:'session/update',params:{sessionId:'test',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'reply'}}}});
        send({id:3,result:{stopReason:'end_turn'}});
      } else assert.fail(call.method);
    `,protocol);
    assert.equal(request.model,model);
    return events;
  };
  // 1.6.7 defaults to a different model. Older versions can already be on Pro.
  for (const current of ['gemini-4-neon',acp]) {
    const events=await run(preview,'gemini',acp,current);
    assert.equal(events.at(-1).type,'done',events.at(-1).message);
  }
  for (const [model,protocol,reported,reason] of [
    [preview,'gemini','gemini-4-neon',/返回的模型与选择不一致/],
    [preview,'gemini',preview,/返回的模型与选择不一致/],
    [preview,undefined,acp,/未声明该模型/],
    [preview,'openai-chat',acp,/未声明该模型.*Chat Completions/],
    ['qwen4-max','openai-chat',acp,/未声明该模型.*Chat Completions/],
    ['gemini-other-preview','gemini','gemini-other',/未声明该模型/],
  ]) {
    const events=await run(model,protocol,reported);
    assert.equal(events.at(-1).type,'error');
    assert.match(events.at(-1).message,reason);
    assert.equal(events.some(event=>event.type==='session' || event.type==='delta'),false);
  }
});

test('Antigravity selects its advertised model and mode before sending, then approves once',async t => {
  const events = await runFixture(t,'antigravity',{sessionId:'agy-session',model:'gemini-fixture',approvalMode:'auto-edit',prompt:'example'},`
    if (call.method === 'initialize') send({id:1,result:{protocolVersion:1,agentInfo:{name:'Antigravity ACP Server'},
      agentCapabilities:{sessionCapabilities:{resume:{}}}}});
    else if (call.method === 'session/resume') send({id:2,result:{sessionId:'agy-session',configOptions:[
      {id:'model',type:'select',category:'model',currentValue:'other',options:[{value:'gemini-fixture'}]},
      {id:'mode',type:'select',category:'mode',options:[{value:'accept-edits'}]},
    ]}});
    else if (call.method === 'session/set_config_option') {
      assert.deepEqual(call.params,call.id === 5 ? {sessionId:'agy-session',configId:'model',value:'gemini-fixture'} :
        {sessionId:'agy-session',configId:'mode',value:'accept-edits'});
      send({id:call.id,result:{}});
    } else if (call.method === 'session/prompt') {
      assert.deepEqual(call.params.prompt,[{type:'text',text:'example'}]);
      send({id:100,method:'session/request_permission',params:{sessionId:'agy-session',toolCall:{title:'Shell',rawInput:{command:'pwd',description:'Show folder'}},options:[
        {kind:'allow_once',optionId:'single'},{kind:'allow_always',optionId:'persistent'}, {kind:'reject_once',optionId:'reject'},
      ]}});
    } else if (call.id === 100) {
      assert.deepEqual(call.result,{outcome:{outcome:'selected',optionId:'single'}});
      send({method:'session/update',params:{sessionId:'agy-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'reply'}}}});
      send({id:3,result:{stopReason:'end_turn'}});
    } else assert.fail('Unexpected ACP request');
  `);
  const permission = events.find(e=>e.type==='request');
  const event = {...permission,runId:'run-1'};
  assert.equal(coreEvent('run:event',event),event);
  assert.deepEqual(permission?.decisions,['allow','deny','cancel']);
  assert.deepEqual(permission.approval,{operation:'terminal',fields:[{kind:'command',text:'pwd'},{kind:'reason',text:'Show folder'}]});
  assert.deepEqual(events.filter(e=>e.type==='delta'),[{type:'delta',text:'reply'}]);
  assert.equal(events.at(-1).type,'done',events.at(-1).message);
});

test('ZCode resumes the same native session, selects a model and accepts events for the current input',async t => {
  const events = await runFixture(t,'zcode',{sessionId:'zcode-session',model:'vendor/model$high',approvalMode:'plan',prompt:'example'},`
    const ok = result => send({id:call.id,result});
    const sessionId = 'zcode-session';
    const event = (type,payload,turnId='turn-1') => send({method:'session/event',params:{type,sessionId,turnId,payload}});
    if (call.method === 'session/resume') ok({session:{sessionId}});
    else if (call.method === 'session/setMode') {
      assert.deepEqual(call.params,{sessionId,mode:'plan'});ok({session:{sessionId,mode:'plan'}});
    } else if (call.method === 'session/setModel') {
      assert.deepEqual(call.params.model,{providerId:'vendor',modelId:'model',options:{reasoningLevel:'high'}});
      assert.equal(call.params.persistAsWorkspaceLastUsed,false);ok({});
    } else if (call.method === 'session/subscribe') ok({sessionId,events:[]});
    else if (call.method === 'session/send') {
      assert.equal(call.params.content,'example');ok({sessionId,accepted:true});
      event('turn.started',{inputId:call.params.inputId});
      event('part.delta',{field:'text',delta:'prior'},'turn-0');
      send({id:99,method:'interaction/requestPermission',params:{sessionId,turnId:'turn-0'}});
      send({id:100,method:'interaction/requestPermission',params:{sessionId,turnId:'turn-1',toolName:'TestTool',options:[
        {kind:'allow_once',response:{decision:'allow'}},{kind:'deny',response:{decision:'deny'}},
      ]}});
    } else if (call.id === 99) {
      assert.equal(call.error.code,-32601);
    } else if (call.id === 100) {
      assert.deepEqual(call.result,{decision:'allow'});
      event('part.delta',{field:'text',delta:'answer'});
      event('turn.completed',{resultType:'success',response:'answer'});
    } else assert.fail('Unexpected ZCode request');
  `);
  const requests = events.filter(e=>e.type === 'request');
  assert.equal(requests.length,1);
  assert.deepEqual(requests[0].decisions,['allow','deny','cancel']);
  assert.deepEqual(events.filter(e=>e.type === 'requestResolved'),[{type:'requestResolved',requestId:requests[0].requestId,outcome:'allow'}]);
  assert.deepEqual(events.filter(e=>e.type !== 'request' && e.type !== 'requestResolved'),[
    {type:'session',sessionId:'zcode-session'},{type:'delta',text:'answer'},{type:'done'},
  ]);
});

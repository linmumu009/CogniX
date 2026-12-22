'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {antigravityGuidance} = require('./antigravity-guidance.cjs');
const {adapters} = require('./harness-adapters.cjs');

const paths = {harnessVersion:'1.6.1',interactiveApprovals:true,privacy:{contains:text=>text.includes('hidden')}};
const info = {name:'Antigravity ACP Server',version:paths.harnessVersion};
const thought = {sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'working'}};
const text = {sessionUpdate:'agent_message_chunk',content:{type:'text',text:'answer'}};
const usage = {sessionUpdate:'usage_update',used:8,size:1024};
const action = {type:'steer',text:'guide'};
const handoff = id=>({id,result:{stopReason:'end_turn'}});
const done = id=>({id,result:{stopReason:'end_turn',usage:{inputTokens:10,outputTokens:6}}});

function setup(send) {
  const events = [], sent = [], failures = [];
  const guide = antigravityGuidance(paths,{},info,e=>events.push(e),send || (m=>sent.push(m)),e=>failures.push(e));
  guide.start('current');
  const steer = (extra={})=>guide.control({...action,...extra});
  const observe = (...list)=>list.forEach(update=>guide.observe(update,'current'));
  return {guide,steer,observe,events,sent,failures};
}

test('Antigravity requires a verified, interactive, non-command CLI and a live matching session',()=>{
  for (const extra of [{ephemeral:true},{interactiveApprovals:false},{harnessVersion:'1.5.28'},
    {harnessVersion:'1.6.1-preview.1'},{harnessVersion:undefined}]) {
    assert.equal(antigravityGuidance({...paths,...extra},{},info),undefined);
  }
  for (const request of [{compact:true},{prompt:'/usage'}]) assert.equal(antigravityGuidance(paths,request,info),undefined);
  assert.equal(antigravityGuidance(paths,{},undefined),undefined);
  assert.equal(antigravityGuidance(paths,{},{...info,name:'other'}),undefined);
  const {guide,steer,observe,events,sent} = setup();
  guide.observe(thought,'other');
  observe(usage);
  assert.deepEqual(events,[]);
  assert.throws(steer,{deliveryNotSent:true});
  observe(thought);
  for (const extra of [{text:'   '},{text:'hidden'},{images:[{}]},{attachments:[{}]},
    {text:'a'.repeat(8001)},{text:' /usage'},{text:'!task'}]) {
    assert.throws(()=>steer(extra),{deliveryNotSent:true});
  }
  guide.interaction('permission','current');
  observe(thought);
  assert.throws(steer,{deliveryNotSent:true});
  guide.respond('permission');
  assert.throws(steer,{deliveryNotSent:true});
  observe(thought,{sessionUpdate:'tool_call',toolCallId:'one',status:'pending'},thought);
  assert.throws(steer,{deliveryNotSent:true});
  observe({sessionUpdate:'tool_call_update',toolCallId:'one',status:'completed'},thought,text);
  assert.throws(steer,{deliveryNotSent:true});
  assert.deepEqual(sent,[]);
  guide.close();
});

test('Antigravity follows successive prompt owners, ignoring duplicate and unrelated receipts',async()=>{
  const {guide,observe,steer,sent} = setup();
  observe({...usage,used:0});
  for (const [old,id] of [[3,8],[8,9]]) {
    const pending = steer();
    assert.throws(steer,{deliveryNotSent:true});
    assert.equal(guide.reply(handoff(99)),false);
    assert.equal(guide.reply(handoff(old)),true);
    await pending;
    assert.deepEqual(sent.at(-1),{id,method:'session/prompt',params:{sessionId:'current',prompt:[{type:'text',text:'guide'}]}});
    assert.equal(guide.reply(done(old)),true);
    observe(text,usage,thought);
  }
  const last = done(9);
  assert.equal(guide.reply(last),false);
  assert.deepEqual(last,done(3));
  assert.throws(steer,{deliveryNotSent:true});
});

test('Antigravity never mistakes completion, refusal, disconnect or out-of-order results for acceptance',async()=>{
  for (const frame of [done(3),{id:3,result:{stopReason:'cancelled'}},{id:3,error:{code:-32603}},
    {id:3,result:{stopReason:'end_turn',sessionId:'other'}},done(8),{id:8,error:{code:-32603}},null]) {
    const {guide,observe,steer,sent} = setup();
    observe(thought);
    const pending = steer();
    if (frame) assert.equal(guide.reply(frame),frame.id===8);
    else guide.close();
    await assert.rejects(pending,{deliveryUncertain:true});
    assert.equal(sent.length,1);
    observe(thought);
    assert.throws(steer,{deliveryNotSent:true});
    if (frame?.id===8) assert.equal(guide.reply(done(3)),false);
  }
  const {observe,steer} = setup(()=>{throw Object.assign(new Error('closed'),{deliveryNotSent:true});});
  observe(thought);
  await assert.rejects(steer(),{deliveryNotSent:true});
});

test('Antigravity treats a bare completion after intervening activity as ambiguous, including a model with no usage',async()=>{
  for (const update of [text,usage,{sessionUpdate:'tool_call',toolCallId:'tool',status:'pending'}]) {
    const {guide,observe,steer} = setup();
    observe(thought);
    const pending = steer();
    observe(update);
    assert.equal(guide.reply(handoff(3)),false);
    await assert.rejects(pending,{deliveryUncertain:true});
    assert.throws(steer,{deliveryNotSent:true});
  }
});

test('Antigravity keeps routing after a late receipt and bounds a missing final reply without expiring approvals',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {guide,observe,steer,failures} = setup();
  observe(thought);
  const pending = steer();
  t.mock.timers.tick(15001);
  await assert.rejects(pending,{deliveryUncertain:true});
  assert.equal(guide.reply(handoff(3)),true);
  observe(text,usage);
  guide.interaction('approval','current');
  t.mock.timers.tick(120001);
  assert.deepEqual(failures,[]);
  guide.respond('approval');
  observe(thought,text,usage);
  t.mock.timers.tick(120001);
  assert.equal(failures.length,1);
  assert.throws(steer,{deliveryNotSent:true});
});

function fakeAgent() {
  const send = frame=>console.log(JSON.stringify({jsonrpc:'2.0',...frame}));
  const sessionId = 'saved';
  const chunk = (kind,text)=>send({method:'session/update',params:{sessionId,
    update:{sessionUpdate:kind,content:{type:'text',text}}}});
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    require('node:fs').appendFileSync('wire',line+'\n');
    const {id,method} = JSON.parse(line);
    if (method==='initialize') send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true},
      agentInfo:{name:'Antigravity ACP Server',version:process.env.VERSION}}});
    else if (method==='session/load') {
      chunk('agent_thought_chunk','replay');
      send({id,result:{sessionId}});
    } else if (id===3) {
      send({method:'session/request_permission',id:'allow',params:{sessionId,toolCall:{title:'test'},
        options:[{kind:'reject_once',optionId:'deny'}]}});
    } else if (id==='allow') chunk('agent_thought_chunk','live');
    else if (id===8) {
      send({id:3,result:{stopReason:'end_turn'}});
      chunk('agent_message_chunk','first');
      chunk('agent_message_chunk','second');
      send({id,result:{stopReason:'end_turn',usage:{inputTokens:10,outputTokens:6}}});
    }
  });
}

test('Antigravity adapter preserves resumed session, original approval and both outputs through one handoff',async t=>{
  for (const version of ['1.5.28','1.6.1']) {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'cx-agy-test-'));
    t.after(()=>fs.rm(cwd,{recursive:true,force:true,maxRetries:3}));
    await fs.writeFile(path.join(cwd,'antigravity-acp'),'('+fakeAgent.toString()+')()');
    const events = [];
    let delivery;
    const turn = adapters.antigravity.start({cwd,blocks:[],paths:{...paths,harnessVersion:version,
      executable:process.execPath,env:{...process.env,VERSION:version}},
      request:{harness:'antigravity',prompt:'initial',sessionId:'saved'},emit:event=>{
        events.push(event);
        if (event.type==='request') turn.control({type:'respond',requestId:event.requestId,decision:'deny'});
        if (event.steer) delivery=turn.control(action).then(()=>'accepted',e=>e);
      }});
    const timer = setTimeout(()=>void turn.stop(),8000);
    try {await turn.closed;} finally {clearTimeout(timer);}
    assert.equal(await delivery,'accepted');
    assert.equal(events.at(-1)?.type,'done');
    assert.deepEqual(events.filter(e=>e.type==='delta').map(e=>e.text),['first','second']);
    const wire = (await fs.readFile(path.join(cwd,'wire'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(wire.map(m=>m.id),[1,2,3,'allow',8]);
    assert.equal(wire[3].result.outcome.optionId,'deny');
    assert.deepEqual(wire[4].params,{sessionId:'saved',prompt:[{type:'text',text:'guide'}]});
  }
});

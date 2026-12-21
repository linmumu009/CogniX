'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const processApi = require('node:child_process');
const {setImmediate:tick} = require('node:timers/promises');
const {coreEvent,dispatchCore} = require('../build/shared/desktop-ipc.js');
const {claudeRule,zcodeRule} = require('./approval-rules.cjs');

const paths = {interactiveApprovals:true,availableApprovalModes:['ask','auto-edit'],env:{}};
const rule = {toolName:'Bash',ruleContent:'npm run *'};
const update = {type:'addRules',behavior:'allow',rules:[rule]};
const request = {prompt:'test',approvalMode:'ask'};
const op = {subtype:'can_use_tool',input:{command:'npm run build'},tool_name:'Bash',
  permission_suggestions:[{...update,destination:'localSettings'},{type:'setMode',mode:'acceptEdits'}]};

test('permission previews omit broad, hidden and ambiguous grants', () => {
  assert.deepEqual(claudeRule(op,paths),{preview:{scope:'run',text:'Bash(npm run *)'},update:{...update,destination:'session'}});
  assert.equal(claudeRule({...op,suppress_always_allow_rule:true},paths),undefined);
  assert.equal(claudeRule(op,{...paths,ephemeral:true}),undefined);
  assert.equal(claudeRule(op,{...paths,privacy:{contains:text=>text.includes('*')}}),undefined);
  assert.equal(claudeRule({...op,permission_suggestions:[]},paths),undefined);
  for (const content of ['*','','npm\n*','npm\u202e*','a'.repeat(550)]) {
    assert.equal(claudeRule({...op,permission_suggestions:[{...update,destination:'session',
      rules:[{...rule,ruleContent:content}]}]},paths),undefined);
  }
  for (const changes of [{destination:'userSettings'},{rules:[rule,rule]},{extra:true},{behavior:'deny'}]) {
    assert.equal(claudeRule({...op,permission_suggestions:[{...op.permission_suggestions[0],...changes}]},paths),undefined);
  }
  const option = {kind:'allow_always',optionId:'allow_project',response:{decision:'allow',permissionUpdates:[update]}};
  const p = {toolName:'Bash',input:op.input,options:[option]};
  assert.deepEqual(zcodeRule(p,paths),{preview:{scope:'project',text:'Bash(npm run *)'},update});
  for (const input of [undefined,null,{},[],{command:'  '},{description:'npm run build'}]) {
    assert.equal(claudeRule({...op,input},paths),undefined);
    assert.equal(zcodeRule({...p,input},paths),undefined);
  }
  for (const bad of [{approvalMode:'user-once'},{options:[option,option]},{optionsPolicy:'no-always-allow'},
    {toolName:'Other'},{options:[{...option,kind:'allow_session'}]}]) assert.equal(zcodeRule({...p,...bad},paths),undefined);
});

test('run controls accept a decision, never a client-supplied rule or escalation',async () => {
  const send = action => dispatchCore('run:control',['run',{replyId:'reply',...action}],()=>{});
  const decision = {type:'respond',requestId:'r',decision:'allowRule'};
  assert.ok((await send(decision)).ok);
  assert.ok(!(await send({...decision,rule})).ok);
  assert.ok(!(await send({...decision,answers:{x:'ok'}})).ok);
  assert.ok((await send({type:'setApprovalMode',mode:'auto-edit'})).ok);
  for (const mode of ['claude-full-access','deepseek-full-access','plan','invalid'])
    assert.ok(!(await send({type:'setApprovalMode',mode})).ok);
});

function protocol(t,file) {
  const child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const frames = [], events = [];
  child.stdin.on('data',data=>frames.push(JSON.parse(String(data))));
  t.mock.method(processApi,'spawn',()=>child);
  delete require.cache[require.resolve(file)];
  const adapter = require(file);
  t.after(()=>{child.emit('close',0);delete require.cache[require.resolve(file)];});
  const send = async message=>{child.stdout.write(JSON.stringify(message)+'\n');await tick();};
  const emit = event=>{
    const data = {...event,runId:'run'};
    assert.equal(coreEvent('run:event',data),data,JSON.stringify(data));
    events.push(event);
  };
  return {child,frames,events,adapter,send,emit};
}

test('Claude waits for the matching ack, does not answer pending tools and binds grants to their request',async t=>{
  const {child,frames,events,adapter,send,emit} = protocol(t,'./claude-turn.cjs');
  const turn = adapter.launchClaudeTurn({paths,request,blocks:[],emit},async()=>{});
  child.emit('spawn');
  await send({type:'system',subtype:'init',session_id:'session',permissionMode:'manual'});
  assert.deepEqual(events.at(-1).liveModes,['ask','auto-edit']);
  await send({type:'control_request',request_id:'tool',request:op});
  const prompt = events.at(-1);
  assert.equal(prompt.rule.scope,'run');
  const change = mode=>turn.control({type:'setApprovalMode',mode});
  const change1 = change('auto-edit');
  assert.throws(()=>change('auto-edit'));
  const id = frames.at(-1).request_id;
  assert.equal(frames.at(-1).request.mode,'acceptEdits');
  const ack = (request_id,mode)=>send({type:'control_response',response:{request_id,subtype:'success',response:{mode}}});
  await ack('stale','acceptEdits');
  assert.equal(events.at(-1),prompt);
  await ack(id,'acceptEdits');
  await change1;
  assert.equal(events.at(-1).activeMode,'auto-edit');
  const respond = (requestId,decision)=>turn.control({type:'respond',requestId,decision});
  respond(prompt.requestId,'allowRule');
  assert.deepEqual(frames.at(-1).response.response.updatedPermissions,[{...update,destination:'session'}]);
  assert.throws(()=>respond(prompt.requestId,'allowRule'));
  await send({type:'control_request',request_id:'other',request:{...op,permission_suggestions:[]}});
  const single = events.at(-1).requestId;
  assert.throws(()=>respond(single,'allowRule'));
  respond(single,'allow');
  assert.equal(frames.at(-1).response.response.updatedPermissions,undefined);
  assert.throws(()=>change('claude-full-access'));
  const refused = assert.rejects(change('ask'),/拒绝/);
  await send({type:'control_response',response:{request_id:frames.at(-1).request_id,subtype:'error'}});
  await refused;
  const change2 = change('ask');
  await ack(frames.at(-1).request_id,'default');
  await change2;
  assert.equal(events.at(-1).activeMode,'ask');
  const closed = assert.rejects(change('auto-edit'),/结束/);
  child.emit('close',0);
  await closed;
});

test('DeepSeek switches future workspace requests only and retains pending decisions',async t=>{
  const {child,frames,events,adapter,send,emit} = protocol(t,'./acp-media-turn.cjs');
  const turn = adapter.launchAcpMediaTurn({...paths,availableApprovalModes:['ask','never']},
    {harness:'deepseek',prompt:'test'},'.',emit,[],async()=>{},
    {command:'test',label:'DSH',agentName:'dsh',workspaceMode:'never',desktopApprovals:false,promptBlocks:()=>[]});
  child.emit('spawn');
  await send({id:1,result:{protocolVersion:1,agentInfo:{name:'dsh'},agentCapabilities:{}}});
  await send({id:2,result:{sessionId:'session'}});
  assert.equal(events.at(-1)?.activeMode,'never',JSON.stringify(events));
  const permission = id=>send({id,method:'session/request_permission',params:{sessionId:'session',
    toolCall:{title:'Test',rawInput:{command:'echo test'}},options:[{kind:'allow_once',optionId:'OK'},{kind:'allow_always',optionId:'ALL'}]}});
  const change = mode=>turn.control({type:'setApprovalMode',mode});
  await permission('a');
  assert.equal(frames.at(-1).result.outcome.outcome,'cancelled');
  change('ask');
  await permission('b');
  const prompt = events.at(-1);
  assert.deepEqual(prompt.decisions,['allow','cancel']);
  change('never');
  assert.throws(()=>change('deepseek-full-access'));
  await permission('c');
  assert.equal(frames.at(-1).result.outcome.outcome,'cancelled');
  turn.control({type:'respond',requestId:prompt.requestId,decision:'allow'});
  assert.equal(frames.at(-1).id,'b');
  assert.equal(frames.at(-1).result.outcome.optionId,'OK');
});

test('ZCode submits a project rule only for its exact pending offer',async t=>{
  const {child,frames,events,adapter,send,emit} = protocol(t,'./zcode-turn.cjs');
  const turn = adapter.launchZCodeTurn({paths,request,cwd:'.',emit,validId:id=>typeof id==='string'},async()=>{});
  child.emit('spawn');
  const sessionId = 'session';
  const ok = result=>send({id:frames.at(-1).id,result});
  await ok({session:{sessionId,mode:'build'}});
  await ok({sessionId});
  const inputId = frames.at(-1).params.inputId;
  await ok({sessionId,accepted:true});
  await send({method:'session/event',params:{type:'turn.started',sessionId,turnId:'turn',payload:{inputId}}});
  const options = [{kind:'allow_once',response:{decision:'allow'}},
    {optionId:'allow_project',kind:'allow_always',response:{decision:'allow',permissionUpdates:[update]}}];
  const ask = (id,input)=>send({id,method:'interaction/requestPermission',
    params:{sessionId,turnId:'turn',toolName:'Bash',input,options}});
  await ask(11,{command:'npm run test'});
  const offer = events.at(-1);
  assert.deepEqual(offer.rule,{scope:'project',text:'Bash(npm run *)'});
  turn.control({type:'respond',requestId:offer.requestId,decision:'allowRule'});
  assert.deepEqual(frames.at(-1),{id:11,result:{decision:'allow',permissionUpdates:[update]}});
  assert.throws(()=>turn.control({type:'respond',requestId:offer.requestId,decision:'allowRule'}));
  await ask(12,{command:'npm run build'});
  turn.control({type:'respond',requestId:events.at(-1).requestId,decision:'allow'});
  assert.deepEqual(frames.at(-1),{id:12,result:{decision:'allow'}});
  await ask(13,{command:'x'.repeat(4001)});
  assert.deepEqual(events.at(-1).decisions,['deny','cancel']);
  await ask(14,{});
  const incomplete = events.at(-1);
  assert.equal(incomplete.rule,undefined);
  assert.throws(()=>turn.control({type:'respond',requestId:incomplete.requestId,decision:'allowRule'}));
});

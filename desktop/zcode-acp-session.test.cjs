'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');

const forkFrom = {chatId:'original',replyId:'reply-a'};
const fork = {threadId:'source',lastTurnId:'assistant-a'};
const snapshot = sessionId => ({session:{sessionId,mode:'build'}});
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(id);

function fixture(t,{acp,input,nativeFork}) {
  const child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const spawn = t.mock.method(require('node:child_process'),'spawn',()=>child);
  const file = require.resolve(acp ? './acp-media-turn.cjs' : './zcode-turn.cjs');
  const adapter = require(file);
  delete require.cache[file];
  spawn.mock.restore();
  const calls = [], events = [];
  child.stdin.on('data',chunk=>calls.push(JSON.parse(chunk.toString())));
  const send = frame=>child.stdout.write(JSON.stringify(frame)+'\n');
  const reply = result=>send({id:calls.at(-1).id,result});
  const request = {prompt:'next',...input};
  const paths = {executable:'bridge',nativeFork};
  const cwd = process.cwd();
  const emit = event=>events.push(event);
  const kill = async()=>child.emit('close',0);
  const turn = acp
    ? adapter.launchAcpMediaTurn(paths,request,cwd,emit,[],kill,{agentName:'agent',label:'Agent',command:'acp',
        promptBlocks:text=>[{type:'text',text}],...acp})
    : adapter.launchZCodeTurn({paths,request,cwd,emit,validId},kill);
  child.emit('spawn');
  t.after(()=>child.emit('close',0));
  return {send,calls,events,reply,async finish(type) {
    assert.equal(child.stdin.writableEnded,true);
    child.emit('close',0);
    await turn.closed;
    assert.equal(events.at(-1).type,type);
  }};
}

const forkResult = {forkedSessionId:'child',parentSessionId:'source',targetMessageId:'assistant-a',snapshot:snapshot('child')};
function zBranch(t) {
  const io = fixture(t,{input:{forkFrom,model:'local/other',approvalMode:'ask'},nativeFork:fork});
  assert.equal(io.calls[0].method,'session/resume');
  assert.equal(io.calls[0].params.sessionId,'source');
  io.reply(snapshot('source'));
  assert.equal(io.calls[1].method,'session/fork');
  assert.deepEqual(io.calls[1].params,{sessionId:'source',target:{kind:'message',messageId:'assistant-a'}});
  return io;
}

test('ZCode forks at the chosen assistant message and configures only the child',async t=>{
  const {calls,send,reply,finish,events} = zBranch(t);
  reply(forkResult);
  reply(snapshot('child'));
  reply(snapshot('child'));
  reply({sessionId:'child'});
  assert.deepEqual(calls.slice(2).map(c=>c.method),['session/setMode','session/setModel','session/subscribe','session/send']);
  assert.ok(calls.slice(2).every(c=>c.params.sessionId==='child'));
  const {inputId,content} = calls.at(-1).params;
  assert.equal(content,'next');
  reply({sessionId:'child',accepted:true});
  const event = (type,payload,turnId='turn',sessionId='child')=>send({method:'session/event',params:{type,payload,sessionId,turnId}});
  event('turn.started',{inputId});
  event('model.streaming',{assistantMessageId:'assistant-c',kind:'text_delta'});
  event('model.streaming',{assistantMessageId:'stale',kind:'text_delta'},'previous');
  event('model.streaming',{assistantMessageId:'wrong',kind:'text_delta'},'turn','source');
  event('turn.completed',{inputId,resultType:'success',response:'third'});
  await finish('done');
  assert.deepEqual(events,[{type:'session',sessionId:'child'},{type:'delta',text:'third'},{type:'done',nativeTurnId:'assistant-c'}]);
});

test('ZCode never sends on an unverified fork or substitutes the original',async t=>{
  for (const changed of [{forkedSessionId:'source',snapshot:snapshot('source')},{parentSessionId:'other'},
    {targetMessageId:'later'},{snapshot:snapshot('source')},{forkedSessionId:'../unsafe'}]) {
    const io = zBranch(t);
    io.reply({...forkResult,...changed});
    await io.finish('error');
    assert.equal(io.calls.length,2);
    assert.equal(io.events.length,1);
  }
});

test('ZCode will not send when the child reports a different mode or model',async t=>{
  for (const stage of ['mode','model']) {
    const io = zBranch(t);
    io.reply(forkResult);
    if (stage === 'model') io.reply(snapshot('child'));
    io.reply({session:{sessionId:'child',mode:'plan',model:{providerId:'local',modelId:'unexpected'}}});
    await io.finish('error');
    assert.ok(!io.calls.some(c=>c.method==='session/subscribe'||c.method==='session/send'));
  }
});

test('ZCode accepts a compact acknowledgment before or after the matching persisted boundary, without sending text',async t=>{
  for (const order of ['before','after','no-boundary','wrong-input','rejected']) {
    const io = fixture(t,{input:{sessionId:'source',compact:true,prompt:'/compact'}});
    const sessionId = 'source';
    io.reply(snapshot(sessionId));
    io.reply(snapshot(sessionId));
    io.reply({sessionId});
    const {inputId} = io.calls.at(-1).params;
    const event = (type,payload)=>io.send({method:'session/event',params:{sessionId,turnId:'turn',type,payload}});
    const ack = {compact:{state:order === 'rejected'?'rejected':'accepted',inputId},snapshot:snapshot(sessionId)};
    if (order === 'before') io.reply(ack);
    event('turn.started',{inputId});
    event('part.delta',{field:'text',delta:'private summary'});
    if (order !== 'no-boundary') event('session.updated',{trigger:'manual',status:'completed',boundaryId:'boundary',
      sourceCommandId:order === 'wrong-input'?'stale':inputId});
    event('turn.completed',{inputId,resultType:'success',response:'Compacted'});
    if (order !== 'before') io.reply(ack);
    const ok = order === 'before' || order === 'after';
    await io.finish(ok?'done':'error');
    assert.deepEqual(io.calls.map(c=>c.method),['session/resume','session/setMode','session/subscribe','session/compact']);
    assert.deepEqual(io.events.map(e=>e.type),ok?['session','step','delta','done']:['session','error']);
    assert.equal(io.events.at(-1).nativeTurnId,undefined);
    assert.ok(!JSON.stringify(io.events).includes('private summary'));
  }
});

const caps = {sessionCapabilities:{fork:{}},loadSession:true};
const initialize = (io,agentCapabilities=caps)=>io.reply({protocolVersion:1,agentInfo:{name:'agent'},agentCapabilities});
const chunk = (sessionId,text)=>({method:'session/update',params:{sessionId,
  update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});

test('ACP switches model in the new session only, and ignores source replay',async t=>{
  const io = fixture(t,{input:{forkFrom,model:'other'},nativeFork:{threadId:'source'},acp:{
    standardFork:true,configureModel:(_,model,sessionId)=>({method:'session/set_model',params:{sessionId,modelId:model}}),
  }});
  initialize(io);
  assert.deepEqual(io.calls[1].params,{sessionId:'source',mcpServers:[],cwd:process.cwd()});
  io.reply({sessionId:'child'});
  io.reply({currentModelId:'other'});
  assert.deepEqual(io.calls.map(c=>c.method),['initialize','session/fork','session/set_model','session/prompt']);
  assert.ok(io.calls.slice(2).every(c=>c.params.sessionId==='child'));
  io.send(chunk('source','old'));
  io.send(chunk('child','new'));
  io.reply({stopReason:'end_turn'});
  await io.finish('done');
  assert.deepEqual(io.events,[{type:'session',sessionId:'child'},{type:'delta',text:'new'},{type:'done'}]);
});

test('ACP requires a declared fork and a distinct child ID, with no retry on authentication failure',async t=>{
  for (const response of [null,{}, {sessionId:'source'},{sessionId:'../bad'},'authentication','wrong-model']) {
    const io = fixture(t,{input:{forkFrom,model:'other'},nativeFork:{threadId:'source'},acp:{
      standardFork:true,configureModel:(_,model,sessionId)=>({method:'session/set_model',params:{sessionId,modelId:model}}),
    }});
    initialize(io,response?caps:{loadSession:true});
    if (response==='authentication') io.send({id:2,error:{code:-32000,message:'Authentication required'}});
    else if (response==='wrong-model') {io.reply({sessionId:'child'});io.reply({currentModelId:'previous'});}
    else if (response) io.reply(response);
    await io.finish('error');
    assert.ok(!io.calls.some(c=>c.method==='session/prompt'||c.method==='session/new'));
    assert.equal(io.events.length,1);
  }
});

test('ACP branch extension loads both sessions and only captures the new checkpoint',async t=>{
  for (const scenario of ['ok','wrong-source','same-id','wrong-child']) {
    const io = fixture(t,{input:{forkFrom},nativeFork:fork,acp:{
      branchMethod:'qwen/control/session/branch',branchArgs:ref=>({sessionId:ref.threadId,atRecordId:ref.lastTurnId}),
      readNativeTurnId:message=>message.result?._meta?.['qwen.branchPoint']?.checkpointUuid,
    }});
    initialize(io);
    io.reply({sessionId:scenario==='wrong-source'?'other':'source'});
    if (scenario!=='wrong-source') {
      assert.deepEqual(io.calls.at(-1).params,{sessionId:'source',atRecordId:'assistant-a'});
      io.reply({newSessionId:scenario==='same-id'?'source':'child'});
    }
    if (scenario==='ok'||scenario==='wrong-child') {
      io.send(chunk('child','replay'));
      io.reply({sessionId:scenario==='ok'?'child':'source'});
    }
    if (scenario==='ok') {
      assert.deepEqual(io.calls.map(c=>c.method),['initialize','session/load','qwen/control/session/branch','session/load','session/prompt']);
      assert.equal(io.calls.at(-1).params.sessionId,'child');
      io.send(chunk('child','answer'));
      io.reply({stopReason:'end_turn',_meta:{'qwen.branchPoint':{checkpointUuid:'checkpoint'}}});
      await io.finish('done');
      assert.equal(io.events.at(-1).nativeTurnId,'checkpoint');
      assert.equal(io.events.filter(e=>e.type==='delta').length,1);
    } else {
      await io.finish('error');
      assert.ok(!io.calls.some(c=>c.method==='session/prompt'));
    }
  }
});

test('ACP compression requires a session command announcement and a separate completion signal',async t=>{
  for (const scenario of ['early','late','absent','unconfirmed']) {
    const io = fixture(t,{input:{sessionId:'source',prompt:'/compact',compact:true},acp:{
      compactCommand:'compress',compactConfirmed:u=>u._meta?.contextCompression?.phase==='done',
    }});
    initialize(io);
    const announce = (sessionId,names)=>io.send({method:'session/update',params:{sessionId,
      update:{sessionUpdate:'available_commands_update',availableCommands:names.map(name=>({name}))}}});
    announce('another',['compress']);
    if (scenario === 'early') announce('source',['compress']);
    io.reply({sessionId:'source'});
    if (scenario !== 'early') {
      assert.equal(io.calls.at(-1).method,'session/load');
      announce('source',scenario === 'absent'?['help']:['compress']);
    }
    if (scenario === 'absent') {
      await io.finish('error');
      assert.ok(!io.calls.some(c=>c.method==='session/prompt'));
      continue;
    }
    assert.deepEqual(io.calls.at(-1).params,{sessionId:'source',prompt:[{type:'text',text:'/compress'}]});
    const frame = chunk('source','not a reply');
    if (scenario !== 'unconfirmed') frame.params.update._meta = {contextCompression:{phase:'done'}};
    io.send(frame);
    io.reply({stopReason:'end_turn'});
    await io.finish(scenario === 'unconfirmed'?'error':'done');
    assert.ok(!io.events.some(e=>e.text==='not a reply'));
  }
});

test('ZCode always creates at build and verifies each elevated grant before sending',async t=>{
  for (const [approvalMode,mode] of [['zcode-guarded','guarded'],['zcode-full-access','yolo']]) {
    const io = fixture(t,{input:{approvalMode}});
    assert.equal(io.calls[0].params.mode,'build');
    io.reply(snapshot('fresh'));
    assert.equal(io.calls[1].method,'session/setMode');
    assert.equal(io.calls[1].params.mode,mode);
    io.reply(snapshot('fresh'));
    await io.finish('error');
    assert.equal(io.calls.length,2);
  }
});

test('ZCode requires a matching build receipt on resume even without a saved default',async t=>{
  const io=fixture(t,{input:{sessionId:'previous'}});
  io.reply({session:{sessionId:'previous',mode:'yolo'}});
  assert.deepEqual(io.calls[1].params,{sessionId:'previous',mode:'build'});
  io.reply({});
  await io.finish('error');
  assert.equal(io.calls.length,2);
});

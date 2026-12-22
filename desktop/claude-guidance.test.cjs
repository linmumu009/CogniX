'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const {createTurnPrivacy}=require('./turn-privacy.cjs');

const session='thread';
const done={type:'result',session_id:session,subtype:'success',result:'Finished.'};
const tool=(id='t',name='Read')=>({type:'stream_event',session_id:session,
  event:{type:'content_block_start',index:0,content_block:{type:'tool_use',id,name}}});
const result=id=>({type:'user',session_id:session,message:{role:'user',content:[{type:'tool_result',tool_use_id:id}]}});
const replay=frame=>({...frame,type:'user',isReplay:true,session_id:session,parent_tool_use_id:null});
const resumed={type:'stream_event',session_id:session,event:{type:'message_start'}};

function fixture(t,{version='2.1.352',reported=version,bind=true,extra={},request={}}={}) {
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const spawn=t.mock.method(require('node:child_process'),'spawn',()=>child);
  const mod=require.resolve('./claude-turn.cjs');
  delete require.cache[mod];
  const {launchClaudeTurn}=require(mod);
  delete require.cache[mod];
  spawn.mock.restore();
  const events=[],sent=[];
  const paths={executable:'bridge',harnessVersion:version,interactiveApprovals:true,
    env:{cognix_provider_claude_steering:'1'},privacy:createTurnPrivacy(()=>{},'private-key'),...extra};
  const turn=launchClaudeTurn({paths,request:{prompt:'Review.',...request},cwd:process.cwd(),
    emit:e=>events.push(e),blocks:[],provider:{}},async()=>child.emit('close'));
  child.stdin.on('data',s=>sent.push(JSON.parse(s)));
  const send=(...frames)=>child.stdout.write(frames.map(frame=>JSON.stringify(frame)+'\n').join(''));
  t.after(()=>{child.emit('close');return turn.closed;});
  child.emit('spawn');
  const initial=sent[0];
  send({type:'system',subtype:'init',session_id:session,permissionMode:'manual',claude_code_version:reported});
  if (bind) send(replay(initial));
  return {turn,events,send,child,sent,initial,env:spawn.mock.calls[0].arguments[2].env,
    steer:(text='follow',fields={})=>turn.control({type:'steer',text,...fields})};
}

test('Claude requires a verified CLI, matching session init and ordinary interactive turn',async t=>{
  for (const opts of [{version:'2.1.999'},{version:''},{extra:{ephemeral:true}},
    {extra:{interactiveApprovals:false}},{request:{compact:true}},{request:{images:[{}]}},{reported:'2.1.345'}]) {
    const {steer,events,env}=fixture(t,opts);
    assert.ok(!events.some(e=>e.steer));
    assert.equal(env.cognix_provider_claude_steering,undefined);
    if (!opts.reported) assert.equal(env.COGNIX_PROVIDER_CLAUDE_STEERING,undefined);
    assert.throws(()=>steer(),{deliveryNotSent:true});
  }
});

test('Claude waits for a main tool, matches only the confirmed UUID and preserves approval decisions',async t=>{
  const {steer,events,send,sent,turn,env}=fixture(t);
  assert.equal(env.COGNIX_PROVIDER_CLAUDE_STEERING,'1');
  assert.ok(events.some(e=>e.type==='capabilities' && e.steer));
  for (const text of ['',' /help','!git status','x'.repeat(8001),'private-key'])
    assert.throws(()=>steer(text),{deliveryNotSent:true});
  assert.throws(()=>steer('follow',{images:[{}]}),{deliveryNotSent:true});
  let delivered=0;
  const receipt=steer().then(()=>delivered++);
  assert.throws(()=>steer(),{deliveryNotSent:true});
  send({...tool(),parent_tool_use_id:'agent'},{...tool(),session_id:'other'},tool('q','AskUserQuestion'));
  assert.equal(sent.length,1);
  send(tool('op','Bash'),{type:'control_request',request_id:'approve',request:{subtype:'can_use_tool',
    tool_name:'Bash',input:{command:'cp a b'}}});
  assert.equal(sent.length,2);
  const user=sent[1];
  assert.equal(user.type,'user');
  assert.equal(user.priority,'next');
  assert.equal(user.shouldQuery,false);
  assert.notEqual(user.uuid,sent[0].uuid);
  assert.deepEqual(user.message.content,[{type:'text',text:'follow'}]);
  send({...replay(user),uuid:'wrong'},{...replay(user),session_id:'other'},
    {...replay(user),parent_tool_use_id:'agent'},{...replay(user),isReplay:false},
    {...replay(user),message:{role:'user',content:[{type:'text',text:'wrong'}]}});
  await Promise.resolve();
  assert.equal(delivered,0);
  const request=events.find(e=>e.type==='request');
  assert.ok(request);
  assert.equal(events.filter(e=>e.type==='requestResolved').length,0);
  await turn.control({type:'respond',requestId:request.requestId,decision:'deny'});
  assert.equal(sent[2].response.response.behavior,'deny');
  send(result('op'),replay(user));
  await Promise.resolve();
  assert.equal(delivered,0);
  send(resumed);
  await receipt;
  assert.equal(delivered,1);
});

test('Claude multiple steering requests bind to separate tools, final UUID list can recover a missing replay',async t=>{
  for (const version of ['2.1.345','2.1.348','2.1.352','2.1.354']) {
    const {steer,send,sent,initial}=fixture(t,{version});
    send(tool());
    const a=steer('first');
    send(result('t'),replay(sent[1]),resumed);
    await a;
    const b=steer('second');
    send(replay(sent[1]));
    assert.equal(sent.length,2);
    send(tool('two'));
    assert.equal(sent.length,3);
    assert.notEqual(sent[1].uuid,sent[2].uuid);
    send(result('two'),{...done,user_message_uuid:initial.uuid,user_message_uuids:sent.map(f=>f.uuid)});
    await b;
  }
});

test('Claude ordinary text or unbound tool finishes without injecting another user frame',async t=>{
  for (const bind of [true,false]) {
    const {steer,send,sent,initial}=fixture(t,{bind});
    const check=assert.rejects(steer(),{deliveryNotSent:true});
    if (!bind) send({...tool(),user_message_uuid:'other',user_message_uuids:['other']});
    send({...done,user_message_uuid:initial.uuid,user_message_uuids:[initial.uuid]});
    await check;
    assert.equal(sent.length,1);
  }
});

test('Claude replay without a subsequent model response or matching result cannot confirm the current turn',async t=>{
  const {steer,send,sent,initial}=fixture(t);
  const check=assert.rejects(steer(),{deliveryUncertain:true});
  send(tool(),result('t'));
  send(replay(sent[1]),{...resumed,user_message_uuid:sent[1].uuid,user_message_uuids:[sent[1].uuid]},
    {...done,user_message_uuid:initial.uuid,user_message_uuids:[initial.uuid]});
  await check;
});

test('Claude does not accept a late replay belonging to a new turn or suggestion phase',async t=>{
  let offer;
  const {steer,send,sent,initial,turn,child}=fixture(t,{extra:{
    claudePrediction:true,onPredictionReady:o=>{offer=o;}}});
  const check=assert.rejects(steer(),{deliveryUncertain:true});
  send({...tool(),user_message_uuid:initial.uuid,user_message_uuids:[initial.uuid]});
  send({...done,user_message_uuid:initial.uuid,user_message_uuids:[initial.uuid]},
    {type:'system',subtype:'init',session_id:session},replay(sent[1]),
    {...done,user_message_uuid:sent[1].uuid,user_message_uuids:[sent[1].uuid]});
  await check;
  assert.throws(()=>steer(),{deliveryNotSent:true});
  assert.ok(offer);
  offer.cancel();
  child.emit('close');
  await turn.closed;
});

test('Claude timeout before and after dispatch retains distinct delivery states',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {steer,send,sent}=fixture(t);
  const held=assert.rejects(steer(),{deliveryNotSent:true});
  t.mock.timers.tick(60001);
  await held;
  send(tool());
  assert.equal(sent.length,1);
  const sentCheck=assert.rejects(steer(),{deliveryUncertain:true});
  t.mock.timers.tick(60001);
  await sentCheck;
  assert.equal(sent.length,2);
});

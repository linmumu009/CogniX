'use strict';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');

const sessionId = 's';
const turnId = 'turn';
const action = {type:'steer',text:'用中文回答'};
const validId = value => typeof value === 'string' && /^[\w-]{1,200}$/.test(value);

function fixture(t,overrides = {}) {
  const child = Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const mocked = t.mock.method(require('node:child_process'),'spawn',()=>child);
  const file = require.resolve('./zcode-turn.cjs');
  delete require.cache[file];
  const {launchZCodeTurn} = require(file);
  delete require.cache[file];
  mocked.mock.restore();
  const calls = [],events = [];
  child.stdin.on('data',chunk=>calls.push(JSON.parse(chunk)));
  const send = frame=>child.stdout.write(JSON.stringify(frame)+'\n');
  const reply = result=>send({id:calls.at(-1).id,result});
  const event = (type,payload={},scope={})=>send({method:'session/event',params:{sessionId,turnId,type,payload,...scope}});
  const paths = {executable:'bridge',interactiveApprovals:true,harnessVersion:'0.18.0',...overrides};
  const turn = launchZCodeTurn({paths,request:{prompt:'test'},cwd:process.cwd(),validId,emit:e=>events.push(e)},async()=>child.emit('close',0));
  child.emit('spawn');
  t.after(()=>child.emit('close',0));
  reply({session:{sessionId,mode:'build'}});
  reply({sessionId});
  const inputId = calls.at(-1).params.inputId;
  reply({accepted:true,sessionId});
  const language = (id,traceId='trace',params={})=>send({id,method:'session/readReplyLanguage',
    params:{sessionId,...params},trace:{traceId}});
  function permission() {
    send({id:'approve',method:'interaction/requestPermission',params:{sessionId,turnId,input:{command:'test'},options:[]}});
    return {type:'respond',requestId:events.at(-1).requestId,decision:'deny'};
  }
  const commands = ()=>calls.filter(call=>call.method === 'v4/command');
  function receipts() {
    const {id,params} = commands().at(-1);
    const {commandId,clientId} = params;
    const pendingInputId = 'queue_'+commandId;
    const intent = {sourceCommandId:commandId,clientId,queueItemId:pendingInputId,admittedDelivery:'guide'};
    const item = {intent,pendingInputId,delivery:'guide',messageId:'m',text:params.payload.text};
    const ack = (delivery='queue')=>send({id,result:{commandId,status:'accepted',result:{type:'inputAccepted',delivery,inputId:commandId}}});
    const queued = (scope,fields)=>event('turn.steerQueued',{targetTurnId:turnId,inputId:commandId,...item,...fields},scope);
    const drained = (scope,fields)=>event('turn.steerDrained',{targetTurnId:turnId,injectedMessageIds:['m'],drainedInputs:[{...item,...fields}]},scope);
    return {ack,queued,drained,id,commandId};
  }
  return {send,calls,events,event,turn,child,commands,receipts,language,permission,
    start:()=>event('turn.started',{inputId}),finish:()=>event('turn.completed',{inputId,resultType:'success',response:'done'})};
}

test('ZCode advertises guidance only for the verified interactive app-server and the accepted turn',t=>{
  for (const options of [{harnessVersion:undefined},{harnessVersion:'0.18.4-preview.0'},{harnessVersion:'0.18.4'},
    {ephemeral:true},{interactiveApprovals:false}]) {
    const io = fixture(t,options);
    io.start();
    assert.equal(io.events.some(e=>e.steer),false);
    assert.throws(()=>io.turn.control(action),{deliveryNotSent:true});
    assert.equal(io.commands().length,0);
  }
  const io = fixture(t,{privacy:{contains:value=>value.includes('credential')}});
  io.event('turn.started',{inputId:'another'});
  assert.throws(()=>io.turn.control(action),{deliveryNotSent:true});
  io.start();
  io.start();
  assert.equal(io.events.filter(e=>e.steer).length,1);
  for (const extra of [{text:''},{text:' /compact'},{text:'!run'},{text:'credential'},
    {text:'a'.repeat(8001)},{images:['image']},{attachments:['pdf']}])
    assert.throws(()=>io.turn.control({...action,...extra}),{deliveryNotSent:true});
  assert.equal(io.commands().length,0);
});

test('ZCode stages text until a foreground callback, then requires V4 admission and same-turn drain',async t=>{
  const io = fixture(t);
  io.start();
  io.language('first');
  let delivered = false;
  const result = io.turn.control(action).then(()=>{delivered=true;});
  assert.throws(()=>io.turn.control(action),{deliveryNotSent:true});
  io.language('wrong-session','trace',{sessionId:'other'});
  io.language('other-trace','other');
  io.language('sub','trace',{subagentId:'sub'});
  assert.equal(io.commands().length,0);
  io.language('ready');
  const {params} = io.commands()[0];
  assert.deepEqual(params.payload,{text:action.text,requestedDelivery:'guide'});
  assert.equal(params.type,'sendText');
  assert.equal(params.sessionId,sessionId);
  const held = ()=>!io.calls.some(c=>c.id === 'ready');
  const {ack,queued,drained} = io.receipts();
  ack();
  queued({turnId:'other'});
  queued(undefined,{delivery:'queue'});
  await Promise.resolve();
  assert.ok(held());
  queued();
  await Promise.resolve();
  assert.equal(held(),false);
  assert.deepEqual(io.calls.at(-1),{id:'ready',result:{language:null}});
  drained({turnId:'wrong'});
  drained({sessionId:'wrong'});
  drained(undefined,{messageId:'other'});
  drained(undefined,{pendingInputId:'other'});
  await Promise.resolve();
  assert.equal(delivered,false);
  drained();
  await result;
  assert.equal(delivered,true);
  io.language('next');
  io.finish();
  assert.equal(io.commands().length,1);
  assert.equal(io.calls.filter(c=>c.method === 'session/send').length,1);
});

test('ZCode holds only the explicit permission response until admission, then waits for delivery',async t=>{
  const io = fixture(t);
  io.start();
  const answer = io.permission();
  const result = io.turn.control(action);
  const {ack,queued,drained} = io.receipts();
  const response = io.turn.control(answer);
  assert.throws(()=>io.turn.control(answer));
  queued();
  assert.equal(io.calls.some(c=>c.id === 'approve'),false);
  ack();
  await response;
  assert.deepEqual(io.calls.at(-1),{id:'approve',result:{decision:'deny'}});
  drained();
  await result;
  const second = io.turn.control(action);
  assert.equal(io.commands().length,1);
  io.finish();
  await assert.rejects(second,{deliveryNotSent:true});
});

test('ZCode never replays a staged or unconfirmed guide on completion, cancellation or disconnect',async t=>{
  for (const state of ['staged','queued','startNow','closed','rejected','cancelled']) {
    const io = fixture(t);
    io.start();
    const result = io.turn.control(action);
    if (state !== 'staged') {
      io.permission();
      const {id,commandId,ack,queued} = io.receipts();
      if (state === 'queued') {queued();ack();}
      if (state === 'startNow') ack('startNow');
      if (state === 'rejected') io.send({id,result:{commandId,status:'rejected'}});
    }
    if (state === 'closed') io.child.emit('close',1);
    else if (state === 'cancelled') void io.turn.stop();
    else io.finish();
    await assert.rejects(result,['staged','rejected'].includes(state)?{deliveryNotSent:true}:{deliveryUncertain:true});
    assert.equal(io.commands().length,state === 'staged'?0:1);
    assert.equal(io.calls.filter(c=>c.method === 'session/send').length,1);
  }
});

test('ZCode times out without answering on the user’s behalf or blocking a language callback',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const io = fixture(t);
  io.start();
  const waiting = io.turn.control(action);
  t.mock.timers.tick(60000);
  await assert.rejects(waiting,{deliveryNotSent:true});
  assert.equal(io.commands().length,0);
  const dispatch = io.turn.control(action);
  io.language('pending');
  io.permission();
  t.mock.timers.tick(1200);
  await assert.rejects(dispatch,{deliveryUncertain:true});
  assert.deepEqual(io.calls.at(-1),{id:'pending',result:{language:null}});
  assert.equal(io.calls.some(c=>c.id === 'approve'),false);
  assert.equal(io.commands().length,1);
  assert.throws(()=>io.turn.control(action),{deliveryNotSent:true});
});

'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const {createTurnPrivacy}=require('./turn-privacy.cjs');

const success={type:'result',session_id:'thread',subtype:'success',result:'Finished.',
  usage:{input_tokens:11,output_tokens:8}};
const suggestion={type:'prompt_suggestion',session_id:'thread',suggestion:'Check the tests.'};

function fixture(t,extra={},input={},session='thread') {
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const spawn=t.mock.method(require('node:child_process'),'spawn',()=>child);
  const {launchClaudeTurn}=require('./claude-turn.cjs');
  delete require.cache[require.resolve('./claude-turn.cjs')];
  spawn.mock.restore();
  const events=[],offers=[];
  const paths={executable:'bridge',interactiveApprovals:true,claudePrediction:true,
    privacy:createTurnPrivacy(()=>{},'test-credential'),env:{cognix_provider_claude_predictions:'1'},
    onPredictionReady(offer){offers.push({offer,previous:events.at(-1)?.type});},...extra};
  const turn=launchClaudeTurn({paths,request:{prompt:'Review my work.',...input},cwd:process.cwd(),
    emit:event=>events.push(event),blocks:[],provider:{}},async()=>child.emit('close'));
  const send=(...frames)=>child.stdout.write(frames.map(frame=>JSON.stringify(frame)+'\n').join(''));
  child.emit('spawn');
  send({type:'system',subtype:'init',session_id:session,permissionMode:'manual'});
  return {turn,events,offers,send,child,env:spawn.mock.calls[0].arguments[2].env};
}

test('Claude streams visible text before the block finishes and suppresses only its own echoes',async t=>{
  const {turn,child,send,offers,events}=fixture(t);
  const stream=event=>({type:'stream_event',session_id:'thread',event});
  const start=id=>stream({type:'message_start',message:{id}});
  const delta=(index,text)=>stream({type:'content_block_delta',index,delta:{type:'text_delta',text}});
  const full=(id,text)=>({type:'assistant',message:{id,content:[{type:'text',text}]}});
  const parts=()=>events.filter(event=>event.type==='delta').map(event=>event.text);
  send(start('a'),{...delta(0,'other'),session_id:'wrong'},{...delta(0,'child'),parent_tool_use_id:'tool'},
    stream({type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'private'}}),
    stream({type:'content_block_delta',index:0,delta:{type:'input_json_delta',partial_json:'{}'}}),
    delta(1,'你'));
  assert.deepEqual(parts(),['你']);
  send(delta(1,'好'),full('a','你好'),stream({type:'content_block_stop',index:1}),
    delta(2,'你好'),stream({type:'content_block_stop',index:2}),full('a','你好'),
    {type:'assistant',message:{id:'a',content:[{type:'tool_use',name:'Read'}]}});
  assert.deepEqual(parts(),['你','好','你好']);
  assert.equal(events.at(-1).text,'Read');
  send(start('b'),stream({type:'content_block_start',index:0,content_block:{type:'text',text:'Fin'}}),
    delta(0,'ish'),full('b','Finished.'),success,suggestion);
  assert.deepEqual(parts(),['你','好','你好','Fin','ish','ed.']);
  assert.equal(await offers[0].offer.sample(),'Check the tests.');
  child.emit('close');
  await turn.closed;
  assert.equal(events.at(-1).type,'done');
});

test('Claude includes both independent cache buckets exactly once in turn usage',async t=>{
  const {turn,child,send,events}=fixture(t,{claudePrediction:false});
  send({...success,usage:{...success.usage,cache_read_input_tokens:100,cache_creation_input_tokens:30}});
  child.emit('close');
  await turn.closed;
  assert.deepEqual(events.at(-1).usage.turn,{input:141,output:8,total:149,cacheRead:100,cacheWrite:30});
});

test('Claude still accepts complete messages without stream events',async t=>{
  const {turn,child,send,events}=fixture(t,{claudePrediction:false});
  send({type:'assistant',message:{content:[{type:'text',text:'Whole'}]}},success);
  child.emit('close');
  await turn.closed;
  assert.deepEqual(events.map(e=>e.type),['session','delta','done']);
  assert.equal(events[1].text,'Whole');
});

test('Claude suggestions require explicit opt-in, a consumer and a regular text turn',async t=>{
  for (const [paths,request] of [[{claudePrediction:undefined}],[{claudePrediction:false}],
    [{onPredictionReady:undefined}],[{ephemeral:true}],[{},{images:[{}]}],[{},{browserTool:true}],
    [{},{prompt:'Review test-credential'}]]) {
    const {turn,child,send,offers,env,events}=fixture(t,paths,request);
    assert.ok(!Object.keys(env).some(key=>/^COGNIX_PROVIDER_CLAUDE_PREDICTIONS$/i.test(key)));
    send(success,suggestion);
    child.emit('close');
    await turn.closed;
    assert.equal(offers.length,0);
    assert.deepEqual(events.map(e=>e.type),['session','delta','done']);
  }
});

test('Claude returns the main answer first and only accepts a matching post-result event',async t=>{
  const {turn,child,send,offers,env,events}=fixture(t);
  assert.equal(env.COGNIX_PROVIDER_CLAUDE_PREDICTIONS,'1');
  assert.equal(env.cognix_provider_claude_predictions,undefined);
  send({...suggestion,suggestion:'Early'},success);
  assert.equal(offers[0].previous,'done');
  assert.equal(child.stdin.writableEnded,true);
  const pending=offers[0].offer.sample();
  send({...suggestion,session_id:'other',suggestion:'Wrong session'},
    {...suggestion,parent_tool_use_id:'tool',suggestion:'Wrong agent'},
    {type:'assistant',message:{content:[{type:'text',text:'Late text'}]}},suggestion,success);
  assert.equal(await pending,'Check the tests.');
  child.emit('close');
  await turn.closed;
  assert.deepEqual(events.map(e=>e.type),['session','delta','done']);
  assert.equal(events[1].text,'Finished.');
  assert.deepEqual(events.at(-1).usage.turn,{input:11,output:8,total:19});
  assert.equal(offers.length,1);
});

test('a fast Claude process can exit before Electron claims its one suggestion',async t=>{
  const {turn,child,send,offers}=fixture(t);
  send(success,suggestion);
  child.emit('close');
  await new Promise(resolve=>setImmediate(resolve));
  const {offer}=offers[0];
  assert.equal(await offer.sample(),'Check the tests.');
  assert.equal(await offer.sample(),null);
  await turn.closed;
});

test('skips, cancellation, malformed output and secrets cannot change a completed Claude reply',async t=>{
  for (const scenario of ['cold-cache','stop','invalid-json','secret']) {
    const {turn,child,send,offers,events}=fixture(t);
    send(success);
    const pending=offers[0].offer.sample();
    if (scenario==='stop') await turn.stop();
    else {
      if (scenario==='invalid-json') child.stdout.write('bad json\n');
      if (scenario==='secret') send({...suggestion,suggestion:'Use test-credential'});
      child.emit('close');
    }
    assert.equal(await pending,null);
    await turn.closed;
    assert.deepEqual(events.map(e=>e.type),['session','delta','done']);
  }
});

test('failed and secret-question Claude turns do not offer predictions',async t=>{
  for (const failed of [true,false]) {
    const {turn,child,send,offers,events}=fixture(t);
    if (failed) send({...success,is_error:true});
    else send({type:'control_request',request_id:'q',request:{subtype:'can_use_tool',tool_name:'AskUserQuestion',
      input:{questions:[{question:'Private?',header:'Test',options:[{label:'Yes'}],isSecret:true}]}}},success);
    send(suggestion);
    child.emit('close');
    await turn.closed;
    assert.equal(offers.length,0);
    assert.equal(events.at(-1).type,failed?'error':'done');
  }
});

test('Claude fork uses only the selected native session and captures the final parent assistant UUID',async t=>{
  const threadId='09f08ff6-c86b-401d-806b-1027210b9c3d', lastTurnId='1b838851-34ae-4141-8ade-33d82bfc87a5';
  const session='3c576102-ad54-4401-8329-6e324ba11f6e', id='6183c187-7449-4b66-8f7d-cd2089d73d87';
  const {turn,child,events,send,env}=fixture(t,{claudePrediction:false,nativeFork:{threadId,lastTurnId}},
    {forkFrom:{chatId:'old',replyId:'selected'}},session);
  assert.equal(env.COGNIX_MODEL_SESSION,threadId);
  assert.equal(env.COGNIX_MODEL_FORK_AT,lastTurnId);
  const frame={type:'assistant',session_id:session,message:{content:[{type:'text',text:'done'}]}};
  send({...frame,uuid:lastTurnId},{...frame,uuid:id},{...frame,uuid:lastTurnId,parent_tool_use_id:'sub'},
    {...frame,session_id:'other',uuid:lastTurnId},{...success,session_id:session});
  child.emit('close');
  await turn.closed;
  assert.equal(events.at(-1).nativeTurnId,id);
  assert.equal(events.find(e=>e.type==='session').sessionId,session);
});

test('Claude rejects invalid fork anchors and a fork that reuses the original session',async t=>{
  const threadId='09f08ff6-c86b-401d-806b-1027210b9c3d', lastTurnId='1b838851-34ae-4141-8ade-33d82bfc87a5';
  const request={forkFrom:{chatId:'old',replyId:'selected'}};
  assert.throws(()=>fixture(t,{nativeFork:{threadId,lastTurnId:'invalid'}},request),/标识/);
  const {turn,child,events}=fixture(t,{nativeFork:{threadId,lastTurnId}},request,threadId);
  child.emit('close');
  await turn.closed;
  assert.deepEqual(events.map(e=>e.type),['error']);
});

test('Claude compact requires a matching top-level boundary, never an ordinary successful reply',async t=>{
  for (const confirm of [true,false]) {
    const {turn,child,send,events,env}=fixture(t,{claudePrediction:false,env:{COGNIX_MODEL_FORK_AT:'stale'}},
      {sessionId:'thread',compact:true,prompt:'/compact'});
    assert.equal(env.COGNIX_MODEL_FORK_AT,undefined);
    const boundary={type:'system',subtype:'compact_boundary',session_id:'thread'};
    send({...boundary,session_id:'other'},{...boundary,parent_tool_use_id:'child'});
    if (confirm) send(boundary);
    send(success);
    child.emit('close');
    await turn.closed;
    assert.equal(events.at(-1).type,confirm?'done':'error');
    assert.equal(events.filter(e=>e.type==='step' && e.status==='done').length,Number(confirm));
  }
});

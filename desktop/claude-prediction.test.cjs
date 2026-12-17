'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const {createTurnPrivacy}=require('./turn-privacy.cjs');

const success={type:'result',session_id:'thread',subtype:'success',result:'Finished.',
  usage:{input_tokens:11,output_tokens:8}};
const suggestion={type:'prompt_suggestion',session_id:'thread',suggestion:'Check the tests.'};

function fixture(t,extra={},input={}) {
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
  send({type:'system',subtype:'init',session_id:'thread',permissionMode:'manual'});
  return {turn,events,offers,send,child,env:spawn.mock.calls[0].arguments[2].env};
}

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

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {launchZCodeTurn} = require('./zcode-turn.cjs');

// Same stdio connection for the completed turn and v4's optional read-only query.
function fixture() {
  const sessionId = 'session-a', turnId = 'turn-a';
  const scenario = process.env.SCENARIO;
  const send = message => console.log(JSON.stringify(message));
  const update = (sessionId,revision) => send({method:'state.updated',params:{scope:'session',sessionId,revision}});
  require('node:readline').createInterface({input:process.stdin}).on('line',line => {
    const {id,method,params} = JSON.parse(line);
    if (!method) return;
    require('node:fs').appendFileSync('calls',line+'\n');
    if (method === 'session/send') {
      const event = (type,payload) => send({method:'session/event',params:{sessionId,turnId,type,payload}});
      send({id,result:{accepted:true,sessionId,stateRevision:scenario==='missing' ? undefined : 2}});
      event('turn.started',{inputId:params.inputId});
      if (scenario !== 'missing') update(sessionId,3);
      update('another-session',10);
      if (scenario === 'secret') send({id:99,method:'interaction/requestUserInput',
        params:{sessionId,turnId,questions:[{isSecret:true}]}});
      event('turn.completed',{response:'Primary answer',resultType:'success'});
      if (scenario === 'final-update') update(sessionId,4);
    } else if (method === 'v4/conversation/inputPrediction') {
      if (scenario === 'unsupported') return send({id,error:{code:-32601,message:'Method not found'}});
      if (scenario === 'disconnect') return process.exit(1);
      if (scenario === 'stale') update(sessionId,4);
      if (scenario === 'approval') send({id:99,method:'interaction/requestPermission',params:{sessionId,turnId}});
      const confidence = scenario === 'low' ? 0.2 : 0.93;
      const text = scenario === 'long' ? 'a'.repeat(41) : 'Revise the summary';
      send({id,result:{requestId:scenario === 'wrong-id' ? 'other' : params.requestId,
        decision:scenario === 'suppressed' ? 'suppress_no_context':'show',
        candidates:[{text,confidence}],topConfidence:confidence}});
    } else if (method === 'session/setMode' || method === 'session/create') {
      send({id,result:{session:{sessionId,mode:params.mode}}});
    } else send({id,result:{sessionId}});
  });
}

async function run(t,scenario,options={}) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-zcode-predict-'));
  t.after(()=>fs.rm(cwd,{recursive:true,force:true,maxRetries:3}));
  await fs.writeFile(path.join(cwd,'zcode-app-server'),'('+fixture.toString()+')()');
  const events = [];
  let sample, second, offeredAfter;
  const paths = {executable:process.execPath,env:{...process.env,SCENARIO:scenario},zcodePrediction:true,
    onPredictionReady(offer) {
      offeredAfter = events.at(-1)?.type;
      if (scenario === 'decline') offer.cancel();
      const claim = () => {
        sample = offer.sample();
        second = offer.sample();
      };
      if (scenario === 'final-update') setTimeout(claim,60);
      else claim();
    }, ...options};
  const request = {sessionId:scenario === 'first' ? undefined : 'session-a',prompt:'User question'};
  const turn = launchZCodeTurn({paths,cwd,request,validId:id=>!!id,emit:event=>events.push(event)},async child=>child.kill());
  const timeout = setTimeout(()=>void turn.stop(),5000);
  try {await turn.closed;} finally {clearTimeout(timeout);}
  const calls = (await fs.readFile(path.join(cwd,'calls'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(events.filter(e=>e.type!=='status'),[
    {type:'session',sessionId:'session-a'},{type:'delta',text:'Primary answer'},{type:'done'},
  ],scenario);
  assert.equal(calls.filter(c=>c.method==='session/send').length,1);
  if (sample) {
    assert.equal(offeredAfter,'done');
    assert.equal(await second,null);
  }
  return {suggestion:await sample,requests:calls.filter(c=>c.method==='v4/conversation/inputPrediction')};
}

test('ZCode reuses the live session and latest matching revision after done, without sending a draft',async t=>{
  const {suggestion,requests} = await run(t,'success');
  assert.equal(suggestion,'Revise the summary');
  assert.equal(requests.length,1);
  const {requestId} = requests[0].params;
  assert.ok(requestId);
  assert.deepEqual(requests[0].params,{sessionId:'session-a',revision:3,requestId});
});

test('ZCode accepts the final revision arriving during desktop review before the renderer claims the offer',async t=>{
  const {suggestion,requests} = await run(t,'final-update');
  assert.equal(suggestion,'Revise the summary');
  assert.equal(requests.length,1);
  assert.equal(requests[0].params.revision,4);
});

test('ZCode skips first, ephemeral, private, unversioned and disabled turns, and only samples on demand',async t=>{
  for (const [scenario,paths] of [['first'],['secret'],['missing'],['temporary',{ephemeral:true}],
    ['disabled',{zcodePrediction:false}],['absent',{onPredictionReady:undefined}],['decline']]) {
    const {suggestion,requests} = await run(t,scenario,paths);
    assert.equal(suggestion,scenario === 'decline' ? null : undefined,scenario);
    assert.deepEqual(requests,[],scenario);
  }
});

test('ZCode ignores stale, unavailable or unsafe suggestions without changing the reply',async t=>{
  for (const scenario of ['unsupported','disconnect','stale','wrong-id','low','suppressed','approval','long','redact']) {
    const {suggestion,requests} = await run(t,scenario,{privacy:{contains:()=>scenario==='redact'}});
    assert.equal(requests.length,1,scenario);
    assert.equal(suggestion,null,scenario);
  }
});

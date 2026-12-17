'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createPredictionOffer,eligibleChat,predictionEnabled} = require('./composer-prediction.cjs');
const {cliCapabilities} = require('../build/shared/model-capabilities.js');
const {dispatchCore} = require('../build/shared/desktop-ipc.js');
const {adapters} = require('./harness-adapters.cjs');

const supported = {
  codex:['0.173.0','0.178.0','0.180.0-alpha.2'],
  claude:['2.1.345','2.1.348','2.1.351'],
  qwen:['0.28.6','0.30.0','0.30.2-preview.0','0.30.3','0.30.5'],
  zcode:['0.18.0'],
};

test('native suggestions are opt-in per agent and independent of approval capabilities',()=>{
  for (const [harness,versions] of Object.entries(supported)) {
    const key=harness+'Predictions';
    assert.equal(predictionEnabled({},harness),false);
    assert.equal(predictionEnabled({[key]:'yes'},harness),false);
    for (const other of Object.keys(supported))
      assert.equal(predictionEnabled({[key]:true},other),other===harness);
    for (const version of versions) assert.equal(cliCapabilities(harness,version).prediction,true);
    for (const version of ['', '99.0.1','1.0.0-preview.2']) assert.equal(cliCapabilities(harness,version).prediction,false);
    const chat={harness,headId:'reply',messages:[{role:'user'},{role:'assistant',id:'reply'}]};
    const request={harness,runId:'run'};
    assert.ok(eligibleChat(chat,'reply',request));
    assert.ok(!eligibleChat({...chat,messages:[{attachments:[{}]},...chat.messages]},'reply',request));
    assert.ok(!eligibleChat({...chat,messages:[{timeline:[{questions:[{isSecret:true}]}]},...chat.messages]},'reply',request));
  }
  assert.equal(cliCapabilities('claude','2.1.351').known,false);
  assert.equal(cliCapabilities('qwen','0.30.2-preview.0').reasoning,false);
  for (const id of ['gemini','antigravity','deepseek','stepcode','constructor','__proto__'])
    assert.equal(predictionEnabled({[id+'Predictions']:true},id),false);
});

test('a request for an unverified, noninteractive or temporary session never enables the native flag',async()=>{
  for (const harness of ['claude','zcode']) {
    async function prepare(version,extra={},images=[]) {
      const paths={interactiveApprovals:true,onPredictionReady:()=>{},...extra};
      await adapters[harness].prepare({paths,request:{harness,images}},version);
      return paths[harness+'Prediction'];
    }
    const version=supported[harness][0];
    assert.ok(await prepare(version));
    assert.ok(!await prepare('0.0.0'));
    assert.ok(!await prepare(version,{},[{}]));
    for (const extra of [{onPredictionReady:null},{interactiveApprovals:false},{ephemeral:true}])
      assert.ok(!await prepare(version,extra));
  }
});

test('the run IPC accepts only a boolean prediction request',async()=>{
  const request={harness:'claude',runId:'run',chatId:'chat',prompt:'hello'};
  let calls=0;
  const run=predictionRequested=>dispatchCore('run:start',[{...request,predictionRequested}],()=>{calls++;});
  await run(true);
  await run(false);
  for (const bad of [1,'true',{prompt:'substitute'}]) assert.equal((await run(bad)).error.code,'invalid-request');
  assert.equal(calls,2);
});

test('early CLI notifications can be claimed once after exit and expire without a renderer',async()=>{
  for (const action of ['read','cancel','expire']) {
    const offer=createPredictionOffer({offerMs:action==='expire'?5:5000,close:()=>assert.fail('already disconnected')});
    offer.resolve(' Follow\n up ');
    offer.resolve('different');
    offer.disconnected();
    if (action==='cancel') offer.cancel();
    if (action==='expire') await offer.settled;
    assert.equal(await offer.sample(),action==='read'?'Follow up':null);
    assert.equal(await offer.sample(),null);
    await offer.settled;
  }
});

test('explicit and pushed suggestions share redaction, cancellation and ownership checks',async()=>{
  for (const text of ['private','/command','@agent','\u202eunsafe','x'.repeat(401),'<skip>']) {
    let closed=0;
    const offer=createPredictionOffer({privacy:{contains:s=>s.includes('private')},close:()=>{closed++;}});
    offer.resolve(text);
    assert.equal(await offer.sample(),null);
    offer.cancel();
    assert.equal(closed,1);
  }
  const late=createPredictionOffer({close:()=>{}});
  const first=late.sample();
  assert.equal(await late.sample(),null);
  late.cancel();
  late.resolve('late');
  assert.equal(await first,null);
});

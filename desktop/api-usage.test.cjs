'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {deepseekCounts,zcodeUsage,cumulativeUsage,codexSnapshot} = require('../native/turn-usage.cjs');
const {createTurnPrivacy} = require('./turn-privacy.cjs');
const {apply,displayText,providerUsage} = require('../renderer/conversation-turn.js');

test('use only reported turn totals, never context, estimates or duplicate cache and reasoning buckets',()=>{
  const raw = {inputTokens:12,outputTokens:5,totalTokens:17,cacheReadTokens:3,reasoningTokens:2};
  assert.equal(zcodeUsage({...raw,source:'estimated'}),undefined);
  assert.equal(zcodeUsage({...raw,source:'provider'}).turn.total,17);
  assert.equal(deepseekCounts(raw),undefined);
  assert.equal(deepseekCounts({inputTokens:12,outputTokens:5}),undefined);
  assert.deepEqual(deepseekCounts({...raw,inputTokens:9}),{total:17,input:12,output:5,cacheRead:3,reasoning:2});
  const session = codexSnapshot({...raw,cachedInputTokens:3,reasoningOutputTokens:2});
  const {turn} = cumulativeUsage(session,true,{total:10,input:7,output:3,cacheRead:2,reasoning:1});
  assert.deepEqual(turn,{total:7,input:5,output:2,cacheRead:1,reasoning:1});
  const entry = {role:'assistant',status:'done',id:'a',providerId:'p',model:'gpt',harness:'codex',finishedAt:42,
    usage:{turn,session,contextUsed:301}};
  const chats = [{messages:[entry,{...entry,id:'branch',inherited:true},{...entry,id:'b',usage:{session}},
    {...entry,id:'c',providerId:'other'},{...entry,id:'d',status:'error'}]},
    {messages:[entry]},{sealed:true,messages:[{...entry,id:'e'}]}];
  assert.deepEqual(providerUsage(chats,'p'),{total:7,reported:1,missing:1,
    groups:[{harness:'codex',model:'gpt',input:5,output:2,total:7}]});
  assert.equal(providerUsage(chats,'p',43).reported,0);
});

test('temporary preview text is separate from saved text, retry, cancellation and credential masking',()=>{
  const reply = {role:'assistant',status:'pending',text:''};
  const current = {id:'run',reply};
  const privacy = createTurnPrivacy(event=>apply({},current,{...event,runId:current.id}),'secret-token');
  const preview = (text,reset)=>privacy.emit({type:'previewDelta',text,reset});
  preview('partial secret-');preview('token');
  assert.equal(displayText(reply),'partial [已隐藏]');
  assert.ok(!JSON.stringify(reply).includes('partial'));
  preview('retry',true);
  assert.equal(displayText(reply),'retry');
  privacy.emit({type:'delta',text:'final'});
  assert.equal(displayText(reply),'final');
  preview('unfinished');
  privacy.emit({type:'cancelled'});
  assert.equal(displayText(reply),'final');
});

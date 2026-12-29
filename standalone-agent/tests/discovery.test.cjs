'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {extract, parse, question} = require('../discovery/desktop.cjs');
const proposals = [['any', ['and', 'i1', 'j1']]];
const text = JSON.stringify(proposals);

test('only unique anonymous binary observations are accepted', () => {
  for (const rows of [[], [['1',0,'story']], [['1',false]], [['1',1],['1',0]],
                     [['1\n',1]], [['a',0]], [['1'.repeat(33),0]]]) {
    assert.throws(() => question(rows));
  }
  const q = question([['00110',0],['11001',1]]);
  assert.match(q,/实测 0 的串 00110/);
  assert.match(q,/实测 1 的串 11001/);
  assert.doesNotMatch(q,/CogniX|provider|criterion|scope|model|ticket|secret|apiKey/);
});

test('only a small vocabulary leaves the bridge', () => {
  assert.deepEqual(parse(text),proposals);
  for (const item of ['[true]', '[0]', '[99]', '[null]', '["ignored"]','["../"]', '["i9"]',
                      '[] extra', '{}', '['.repeat(5000), JSON.stringify(Array(9).fill(1)),
                      '[1,2,"x"]','[-33]','[[1,2,3,4]]',null]) {
    assert.equal(parse(item),null);
  }
});

test('anthropic keeps one completed block and counts; no thinking or prose', () => {
  const r = {content:[{type:'thinking',thinking:'never keep'},{type:'text',text}],
    usage:{input_tokens:34,output_tokens:25},stop_reason:'end_turn'};
  assert.deepEqual(extract(r,'anthropic-messages'),{proposals,input_tokens:34,output_tokens:25});
  assert.equal(extract({...r,stop_reason:'max_tokens'},'anthropic-messages').error,'incomplete');
  r.content.push({type:'text',text});
  assert.equal(extract(r,'anthropic-messages').error,'incomplete');
});

test('responses discards incomplete and ambiguous records', () => {
  const msg = {role:'assistant',type:'message',content:[{type:'output_text',text}]};
  const r = {output:[msg],status:'completed'};
  assert.deepEqual(extract(r,'openai-responses'),{proposals});
  assert.equal(extract({...r,error:{}},'openai-responses').error,'incomplete');
  assert.equal(extract({...r,output:[msg,msg]},'openai-responses').error,'incomplete');
});

test('chat cannot invoke a tool or return unbounded metadata', () => {
  const message = {role:'assistant',content:text};
  const choice = {finish_reason:'stop',message};
  const r = {choices:[choice],usage:{prompt_tokens:8,completion_tokens:6},private:'discard'};
  assert.deepEqual(extract(r,'openai-chat'),{proposals,input_tokens:8,output_tokens:6});
  assert.equal(extract({choices:[choice,choice]},'openai-chat').error,'incomplete');
  message.tool_calls=[{name:'ignored'}];
  assert.equal(extract(r,'openai-chat').error,'incomplete');
  assert.deepEqual(extract({choices:[{finish_reason:'stop',message:{content:'unwanted'}}]},
    'openai-chat'),{error:'format'});
});

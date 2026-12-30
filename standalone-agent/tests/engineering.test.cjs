'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {extract} = require('../engineering/desktop.cjs');

const action = {op:'read', files:[1], start:5};
const tool = {type:'function_call', name:'mcp__bench__work',
  arguments: JSON.stringify({plan:action})};
const body = {status:'completed', output:[tool], usage:{input_tokens:17,output_tokens:5,total_tokens:22}};

test('a single proposal is retained without provider metadata or reasoning', () => {
  assert.deepEqual(extract({...body, output:[{type:'reasoning',data:'private'},tool]}),
    {plan:action, input_tokens:17, output_tokens:5, total_tokens:22});
});

test('incomplete and ambiguous effects cannot trigger writes', () => {
  assert.equal(extract({...body,status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}).error,'length');
  assert.equal(extract({...body,output:[tool,tool]}).error,'parallel');
  for (const change of [{name:'shell'}, {arguments:'{'}, {arguments:'{"plan":[]}'},
      {arguments:'{"plan":{},"secret":true}'}]) {
    assert.equal(extract({...body,output:[{...tool,...change}]}).error,'format');
  }
});

test('claims of success are not workspace receipts', () => {
  const text = t => extract({...body,output:[{type:'message',role:'assistant',content:[{text:t}]}]});
  assert.equal(text('WORK_COMPLETE').end,'text');
  assert.equal(text('STOP').end,'stop');
});

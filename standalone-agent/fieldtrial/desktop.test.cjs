'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {valid,extract} = require('./desktop.cjs');

const req={text:'Controlled public maintenance task\nA',name:'deliver',limit:8192,
  schema:{type:'object', additionalProperties:false}};
const model='qwen4-max';
const receipt={model,status:'completed',usage:{input_tokens:30,output_tokens:10,total_tokens:40,
  input_tokens_details:{cached_tokens:4},output_tokens_details:{reasoning_tokens:6}},
  output:[{type:'reasoning',summary:'ignored'}, {type:'function_call',name:'deliver',
    arguments:JSON.stringify({action:'keep',content:''})}]};

test('restrict eligible request and configured ceilings',()=>{
  assert.equal(valid(model,req),true);
  for (const override of [{limit:0},{limit:1.5},{limit:8193},{name:'prepare'},{name:'ask'},
    {name:'investigate'},{text:'unrelated'}, {schema:{type:'object'}}])
    assert.equal(valid(model,{...req,...override}),false);
  assert.equal(valid('other',req),false);
  assert.equal(valid('deepseek-v4.1-flash-1214',{...req,name:'investigate',limit:2048}),true);
});
test('one structured call with usage and no internal output',()=>{
  assert.deepEqual(extract(receipt,'deliver'),{input:30,output:10,tokens:40,cached:4,reasoning:6,
    reported:model,wire:'tool',data:{action:'keep',content:''}});
  assert.equal(extract({...receipt,output:[...receipt.output,receipt.output[1]]},'deliver').error,'format');
  assert.equal(extract(receipt,'investigate').error,'format');
});
test('incomplete output cannot be a decision',()=>{
  const res=extract({...receipt,status:'incomplete',incomplete_details:{reason:'max_output_tokens'}},'deliver');
  assert.equal(res.error,'length');
  assert.equal(res.data,undefined);
  assert.equal(res.output,10);
});

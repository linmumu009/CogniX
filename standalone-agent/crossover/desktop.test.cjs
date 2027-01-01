'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {extract}=require('./desktop.cjs');

const data={action:'defer',main:'',helper:''};
const call={type:'function_call',name:'deliver',arguments:JSON.stringify(data)};
const message={type:'message',role:'assistant',content:[{type:'output_text',text:call.arguments}]};
const response=(...output)=>({status:'completed',output});
test('single tool, reasoning omitted and usage retained',()=>{
  const r={...response({type:'reasoning',content:'private'},call),model:'a-1',
    usage:{input_tokens:50,output_tokens:30,total_tokens:80,input_tokens_details:{cached_tokens:0},
      output_tokens_details:{reasoning_tokens:12}}};
  assert.deepEqual(extract(r,'deliver'),{data,wire:'tool',reported:'a-1',input:50,output:30,
    tokens:80,cached:0,reasoning:12});
});
test('only one matching tool or structured text',()=>{
  assert.deepEqual(extract(response(message),'deliver'),{data,wire:'text'});
  for(const r of [response(call,call),response(message,message),response({...call,name:'other'}),
     response({...call,arguments:'['}),response({...call,arguments:'[]'}),response()]){
    const result=extract(r,'deliver');
    assert.equal(result.error,'format');
    assert.equal(Object.hasOwn(result,'data'),false);
    assert.ok(Object.keys(result).every(k=>['wire','error'].includes(k)));
  }
});
test('cutoff charged even with parseable partial answer',()=>{
  const r={...response(call),status:'incomplete',incomplete_details:{reason:'max_output_tokens'},
    usage:{total_tokens:200},model:'private text'};
  assert.deepEqual(extract(r,'deliver'),{error:'length',tokens:200});
});

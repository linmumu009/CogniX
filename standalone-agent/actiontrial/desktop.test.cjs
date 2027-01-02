'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {valid,payload,extract}=require('./desktop.cjs');
const model='qwen4-max';
const q={name:'deliver',limit:8192,effort:'default',schema:{type:'object',additionalProperties:false},
  text:'Controlled public maintenance task\nillustration'};

test('only an explicit registered intervention changes the default payload',()=>{
  const body=payload(model,q);
  assert.equal('reasoning' in body,false);
  for(const effort of ['low','none']){
    assert.deepEqual(payload(model,{...q,effort}),{...body,reasoning:{effort}});
  }
  for(const overrides of [{effort:'high'},{name:'prepare'},{limit:15},{limit:8193},
    {name:'investigate',limit:4096},{system:'leak'},{text:'unrelated'}])
    assert.throws(()=>payload(model,{...q,...overrides}));
  assert.equal(valid('different',q),false);
  assert.equal(valid('deepseek-v4.1-flash-1214',{...q,name:'investigate',limit:2048}),true);
  assert.equal(body.store,false);
});
test('retain public counters and effort, never reasoning text or unvalidated metadata',()=>{
  const raw={model,status:'completed',reasoning:{effort:'low',summary:'NOT_FOR_LOGS'},
    usage:{input_tokens:51,output_tokens:210,total_tokens:261,output_tokens_details:{reasoning_tokens:148}},
    output:[{type:'reasoning',content:'NOT_FOR_LOGS'},{type:'function_call',name:'deliver',
      arguments:JSON.stringify({action:'keep',content:''})}]};
  const result=extract(raw,'deliver');
  assert.deepEqual(result,{reported:model,wire:'tool',data:{action:'keep',content:''},
    input:51,output:210,tokens:261,reasoning:148,items:1,echo:'low'});
  assert.equal(extract({...raw,reasoning:{effort:'NOT_FOR_LOGS'}},'deliver').echo,undefined);
  assert.equal(extract({...raw,status:'incomplete'},'deliver').data,undefined);
  assert.equal('reasoning' in extract({...raw,usage:{}},'deliver'),false);
});

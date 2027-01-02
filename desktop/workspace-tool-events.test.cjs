'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {track}=require('./workspace-tool-events.cjs');

const cwd=__dirname;
function sample() {
  const files=[],risks=[];
  const {claude,acp}=track(cwd,event=>files.push(event),risk=>risks.push(risk));
  const input=(id,name='Write',extra={})=>claude({type:'assistant',session_id:'one',
    message:{content:[{type:'tool_use',id,name,input:{file_path:'报告.md',content:'private'}}]},...extra},'one');
  const reply=(id,failed,extra={})=>claude({type:'user',session_id:'one',
    message:{content:[{type:'tool_result',tool_use_id:id,is_error:failed}]},...extra},'one');
  return {files,risks,acp,input,reply};
}
test('Claude only reports successful, matched, non-replayed tools in this session, once',()=>{
  const {files,risks,input,reply}=sample();
  input('a');input('b','Read');input('c','Edit');input('d','Write',{isReplay:true});
  input('e','Write',{parent_tool_use_id:'sub'});input('f','Bash');
  reply('a',false,{session_id:'other'});reply('b');reply('c',true);reply('d');reply('e');reply('f');
  assert.deepEqual(files,[]);
  assert.deepEqual(risks,['shell']);
  reply('a',false,{tool_use_result:{filePath:path.join(cwd,'报告.md'),type:'create'}});
  reply('a');
  assert.deepEqual(files,[{type:'fileChange',operation:'add',path:path.join(cwd,'报告.md')}]);
  input('ambiguous');reply('ambiguous',false,{tool_use_result:{filePath:'other.md'}});
  assert.equal(files.length,1);
  assert.equal(risks.at(-1),'unknown');
});
test('Qwen preview permission needs both explicit approval and a successful matching completion',()=>{
  const files=[],started=[];
  const q=track(cwd,e=>files.push(e),undefined,'qwen-code',name=>started.push(name));
  for (const id of ['denied','cancel','allow','ignored','failure']) {
    const permit=q.permission({toolCallId:id,rawInput:{file_path:id},_meta:{qwen:{toolName:'Write'}}});
    if (id!=='ignored') permit(id==='failure'?'allow':id);
    if (id==='allow') assert.equal(files.length,0);
    q.acp({toolCallId:id,sessionUpdate:'tool_call_update',status:id==='failure'?'failed':'completed'});
  }
  assert.equal(started.length,5);
  assert.deepEqual(files.map(f=>f.path),[path.join(cwd,'allow')]);
});
test('DeepSeek requires native name and write shape. Antigravity paths from two fields must agree',()=>{
  const files=[];
  const ds=track(cwd,e=>files.push(e),undefined,'deepseek-harness-acp');
  const ag=track(cwd,e=>files.push(e),undefined,'Antigravity ACP Server');
  const target=path.join(cwd,'report.md');
  const uriPath=process.platform==='win32'?'/'+target.replaceAll('\\','/'):target;
  ds.acp({toolCallId:'a',sessionUpdate:'tool_call',kind:'other',title:'write',rawInput:{file_path:target,content:'result'}});
  ds.acp({toolCallId:'b',sessionUpdate:'tool_call',kind:'other',title:'write',rawInput:{file_path:target}});
  for (const id of ['a','b']) ds.acp({toolCallId:id,sessionUpdate:'tool_call_update',status:'completed'});
  assert.equal(files.length,1);
  ag.acp({toolCallId:'x',sessionUpdate:'tool_call',kind:'edit',rawInput:{Path:target}});
  ag.acp({toolCallId:'x',sessionUpdate:'tool_call_update',status:'completed',content:[{type:'diff',path:uriPath}]});
  assert.deepEqual(files.map(f=>f.path),[target,target]);
});
test('ACP edit must have a name from a structured field and success, never just a title or location',()=>{
  const {files,risks,acp}=sample();
  const begin=(id,patch)=>acp({toolCallId:id,sessionUpdate:'tool_call',kind:'edit',...patch});
  const end=(id,patch)=>acp({toolCallId:id,sessionUpdate:'tool_call_update',status:'completed',...patch});
  begin('a',{rawInput:{file_path:'a.md'}});begin('b',{rawInput:{path:'b.md'}});
  begin('c',{title:'write c.md',locations:[{path:'c.md'}]});begin('d',{kind:'read',rawInput:{path:'d.md'}});
  begin('e',{rawInput:{path:'e.md',file_path:'elsewhere'}});begin('f',{kind:'execute'});
  end('b',{status:'failed'});end('c');end('d');end('e');end('f');end('other');
  assert.deepEqual(files,[]);
  assert.ok(risks.includes('unknown') && risks.includes('shell'));
  end('a');end('a');
  begin('g',{content:[{type:'diff',path:'new.txt',oldText:null,newText:'secret'}]});end('g');
  assert.deepEqual(files,[{type:'fileChange',operation:'write',path:path.join(cwd,'a.md')},
    {type:'fileChange',operation:'add',path:path.join(cwd,'new.txt')}]);
});

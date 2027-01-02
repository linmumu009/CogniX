'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {targetFor,approvedFiles,probe}=require('./zcode-rewind.cjs');

const binding={sessionId:'s',inputId:'input',logEpoch:'epoch'};
const row={kind:'turnHeader',sourceCommandId:'input',rowId:4,entityId:'message',origin:'userInput',
  state:'completedSuccess',fileChanges:{state:'active',files:1}};
const snapshot={sessionId:'s',revision:7,logEpoch:'epoch',rows:{window:[row]}};
const item={path:'报告.txt',toolNames:['Write'],operationCount:1,action:'restore'};
const preview={canApply:true,safeFiles:[item],ignoredFiles:[],unsafeFiles:[]};

test('ZCode binds only a unique latest successful native turn from this exact session and epoch',()=>{
  assert.deepEqual(targetFor(snapshot,binding),{count:1,baseRevision:7,baseLogEpoch:'epoch',target:{rowId:4,entityId:'message'}});
  for (const patch of [{sessionId:'s1'},{logEpoch:'stale'},{revision:'7'},{revision:-1},
    {rows:{window:[row,row]}},{rows:{window:[row,{...row,sourceCommandId:'later'}]}}])
    assert.equal(targetFor({...snapshot,...patch},binding),undefined);
  for (const patch of [{sourceCommandId:'old'},{rowId:null},{entityId:''},{origin:'system'},
    {state:'running'},{executionKind:'controlOnly'},{fileChanges:{state:'rewound',files:1}}])
    assert.equal(targetFor({...snapshot,rows:{window:[{...row,...patch}]}},binding),undefined);
});
test('ZCode cannot authorize ignored, ambiguous or partial native checkpoints, including mixed shell writes',()=>{
  assert.equal(approvedFiles(preview,1)[0].operation,'update');
  assert.equal(approvedFiles(preview,2),undefined);
  assert.equal(approvedFiles({...preview,safeFiles:[item,item]},2),undefined);
  for (const patch of [{canApply:false},{ignoredFiles:[item]},{unsafeFiles:[item]},{ignoredFiles:null}])
    assert.equal(approvedFiles({...preview,...patch},1),undefined);
  for (const patch of [{toolNames:['Bash','Edit']},{action:'skip'},{operationCount:0},{path:''},{toolNames:[['Write']]}])
    assert.equal(approvedFiles({...preview,safeFiles:[{...item,...patch}]},1),undefined);
});
test('probe sends only subscribe and read-only preview, matches topic and subscription and completes at most once',()=>{
  const calls=[],results=[];
  const {frame}=probe({...binding,cwd:'project',version:'0.18.0',complete:data=>results.push(data),
    call:(method,params,ok,error)=>calls.push({method,params,ok,error})});
  assert.equal(calls[0].method,'v4/conversation/subscribe');
  calls[0].ok({ack:{mode:'snapshot',logEpoch:'epoch',subscriptionId:'sub'}});
  const f={topic:'conversation/s',subscriptionId:'sub',payload:{kind:'snapshot',snapshot}};
  frame({...f,subscriptionId:'old'});frame({...f,topic:'conversation/other'});
  assert.equal(calls.length,1);
  frame({frame:f});
  assert.equal(calls[1].method,'v4/conversation/fileRewindPreview');
  assert.deepEqual(calls[1].params,{sessionId:'s',baseRevision:7,baseLogEpoch:'epoch',target:{rowId:4,entityId:'message'}});
  calls[1].ok({...preview,safeFiles:[{...item,action:'delete'}]});
  calls[1].error();frame(f);
  assert.deepEqual(results,[[{type:'fileChange',path:'报告.txt',operation:'add',nativeCheckpoint:true}]]);
  assert.equal(calls.length,2);
});
test('an unsupported build, native error, superseding frame or silent host never fabricates a checkpoint',async t=>{
  const results=[];
  probe({...binding,version:'next',call:assert.fail,complete:data=>results.push(data)});
  await Promise.resolve();
  probe({...binding,version:'0.18.0',call:(_m,_p,_ok,err)=>err(),complete:data=>results.push(data)});
  const p=probe({...binding,version:'0.18.0',call:(_m,_p,ok)=>ok({ack:{mode:'snapshot',logEpoch:'epoch',subscriptionId:'a'}}),
    complete:data=>results.push(data)});
  p.frame({topic:'conversation/s',subscriptionId:'a',payload:{kind:'delta'}});
  t.mock.timers.enable({apis:['setTimeout']});
  probe({...binding,version:'0.18.0',call:()=>{},complete:data=>results.push(data)});
  t.mock.timers.tick(2300);
  assert.deepEqual(results,[undefined,undefined,undefined,undefined]);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {codexForkSource,canCompactCodex,inheritExchanges,recentExchanges,prepareConversationSave,restoreConversation} = require('../renderer/conversation.js');
const conversationTurn = require('../renderer/conversation-turn.js');
const {coreEvent,dispatchCore} = require('../build/shared/desktop-ipc.js');
const {cliCapabilities} = require('../build/shared/model-capabilities.js');
const {turnResult} = require('./artifacts.cjs');
const {validateRun} = require('./bridge.cjs');
const {adapters} = require('./harness-adapters.cjs');

function fixture() {
  const route = {harness:'codex',providerId:'api',providerRevision:'generation-1',model:'model',
    projectId:'project',cwd:process.cwd()};
  const source = {...route,id:'source',headId:'answer',messages:[
    {id:'user',role:'user',text:'Question',parentId:null},
    {...route,id:'answer',role:'assistant',text:'Answer',parentId:'user',status:'done',
      taskWorkspace:route.cwd,sessionId:'thread',nativeTurnId:'turn'},
  ]};
  const branch = {...route,id:'branch',headId:null,messages:[]};
  let id=0;
  inheritExchanges(branch,recentExchanges(source.messages),()=>String(++id));
  const ref = {chatId:source.id,replyId:source.headId};
  return {source,branch,ref,route};
}

test('Codex fork resolves the current source only, without copying native IDs into inherited messages',()=>{
  const {source,branch,ref,route}=fixture();
  assert.deepEqual(codexForkSource(source,branch,ref,route),{threadId:'thread',lastTurnId:'turn'});
  assert.ok(branch.messages.every(m=>m.inherited && !m.sessionId && !m.nativeTurnId));
  assert.equal(codexForkSource(undefined,branch,ref,route),undefined);
  assert.equal(codexForkSource(source,source,ref,route),undefined);
  assert.equal(codexForkSource(source,branch,{...ref,replyId:'other'},route),undefined);
  assert.equal(codexForkSource(source,branch,{...ref,chatId:'other'},route),undefined);
  assert.equal(codexForkSource({...source,headId:'newer'},branch,ref,route),undefined);
  for (const overrides of [{providerRevision:'stale'},{providerId:''},{providerRevision:''},{model:''}])
    assert.equal(codexForkSource(source,branch,ref,{...route,...overrides}),undefined);
  for (const change of [{harness:'gemini'},{sealed:true},{providerRevision:'stale'},{messages:undefined},{archived:true},{sideChat:{}},{contextStart:1},
    {model:'other'},{providerId:'other'},{projectId:'other'},{cwd:'other'}]) {
    assert.equal(codexForkSource({...source,...change},branch,ref,route),undefined);
    assert.equal(codexForkSource(source,{...branch,...change},ref,route),undefined);
  }
});

test('Codex fork excludes stale or private history, including non-head attachments',()=>{
  for (const change of [{role:'user'},{status:'error'},{harness:'qwen'},{providerRevision:'other'},{model:'other'},
    {providerId:'other'},{sessionId:undefined},{nativeTurnId:undefined},{nativeTurnId:'invalid turn'}]) {
    const {source,branch,ref,route}=fixture();
    Object.assign(source.messages[1],change);
    assert.equal(codexForkSource(source,branch,ref,route),undefined);
  }
  for (const change of [{attachments:[{kind:'image'}]},{files:['note']},{browserToolRegistered:true},
    {privacyContextReset:true},{status:'pending'},{timeline:[{questions:[{isSecret:true}]}]}]) {
    const {source,branch,ref,route}=fixture();
    Object.assign(source.messages[0],change);
    assert.equal(codexForkSource(source,branch,ref,route),undefined);
  }
});

test('only an active lease for the same workspace, connection and session can compact',()=>{
  const {source,route}=fixture();
  const lease={headId:source.headId,codexSession:'thread'};
  const request={...route,sessionId:'thread',runId:'run',compact:true};
  const user={parentId:'answer',id:'prompt',role:'user',text:'/compact'};
  const reply={parentId:'prompt',id:'reply',role:'assistant',status:'pending',pendingRunId:'run'};
  source.headId=reply.id;
  source.messages.push(user,reply);
  assert.equal(canCompactCodex(source,lease,request,route.cwd),true);
  for(const change of [{providerId:'other'},{providerRevision:'other'},{projectId:'other'},{model:'other'},
    {sessionId:'other'},{runId:'other'}])
    assert.equal(canCompactCodex(source,lease,{...request,...change},route.cwd),false);
  assert.equal(canCompactCodex(source,lease,request,'moved'),false);
  assert.equal(canCompactCodex(source,{...lease,queueId:'q'},request,route.cwd),false);
  assert.equal(canCompactCodex({...source,sideChat:{}},lease,request,route.cwd),false);
  assert.equal(canCompactCodex(source,{...lease,headId:'other'},request,route.cwd),false);
  user.attachments=[{name:'not-a-command'}];
  assert.equal(canCompactCodex(source,lease,request,route.cwd),false);
  const current={id:'run',reply,compact:true,sessionId:'thread'};
  conversationTurn.apply(source,current,{type:'error',runId:'run',message:'Version changed'});
  assert.equal(reply.sessionId,'thread');
  assert.equal(reply.status,'error');
});

test('only plain Codex turns may fork or compact, with matching IPC and bridge checks',async ()=>{
  const {route,ref}=fixture();
  const base={...route,chatId:'branch',runId:'run',prompt:'Question'};
  const fork={...base,forkFrom:ref};
  const compact={...base,compact:true,sessionId:'thread',prompt:'/compact'};
  for (const request of [base,fork,compact]) {
    assert.doesNotThrow(()=>validateRun(request));
    assert.equal((await dispatchCore('run:start',[request],validateRun)).ok,true);
  }
  for (const request of [fork,compact]) {
    for (const change of [{harness:'qwen'},{images:[{}]},{browserTool:{}}])
      assert.throws(()=>validateRun({...request,...change}),/Codex/);
  }
  for (const invalid of [{...fork,sessionId:'thread'},{...fork,forkFrom:{}},
    {...fork,forkFrom:{...ref,replyId:'../bad'}},{...compact,sessionId:''},
    {...compact,prompt:'arbitrary'},{...compact,forkFrom:ref}])
    assert.throws(()=>validateRun(invalid),/Codex/);
  for (const invalid of [{...compact,compact:'yes'},{...fork,forkFrom:{...ref,chatId:''}}])
    assert.equal((await dispatchCore('run:start',[invalid],()=>{})).error.code,'invalid-request');
});

test('native turn IDs survive output collection, IPC, renderer completion and state reload only on success',()=>{
  const {source}=fixture();
  const answer=source.messages[1];
  for (const type of ['done','error','cancelled']) {
    const reply={...answer,status:'pending',pendingRunId:'run'};
    delete reply.sessionId;
    delete reply.nativeTurnId;
    const chat={...source,messages:[source.messages[0],reply]};
    const current={id:'run',reply};
    conversationTurn.apply(chat,current,{type:'session',sessionId:answer.sessionId,runId:'run'});
    const result=turnResult({type,nativeTurnId:answer.nativeTurnId},{artifactNote:'No output'});
    const event=coreEvent('run:event',{runId:'run',...result});
    assert.equal(event.nativeTurnId,'turn');
    assert.equal(coreEvent('run:event',{...event,nativeTurnId:'bad id'}),undefined);
    assert.ok(conversationTurn.apply(chat,current,event).terminal);
    const [saved]=prepareConversationSave([chat]).chats;
    restoreConversation(saved,false);
    assert.equal(saved.messages[1].nativeTurnId,type==='done'?'turn':undefined);
    assert.equal(saved.messages[1].sessionId,type==='done'?'thread':undefined);
    assert.equal(saved.messages[1].artifactNote,'No output');
  }
});

test('Codex history is independently gated by live version, operation, transport and privacy',async ()=>{
  const {ref}=fixture();
  const nativeFork={threadId:'thread',lastTurnId:'turn'};
  const fork={harness:'codex',forkFrom:ref,prompt:'Question'};
  const compact={harness:'codex',sessionId:'thread',compact:true,prompt:'/compact'};
  const prepare=async (version,request,overrides={},verified=true)=>{
    const paths={interactiveCodex:true,nativeFork,...overrides};
    await adapters.codex.prepare({paths,cwd:process.cwd(),request},version,verified);
    return paths;
  };
  for (const version of ['0.178.0','0.180.0-alpha.2']) {
    assert.equal(cliCapabilities('codex',version).history,true);
    assert.equal(cliCapabilities('qwen',version).history,false);
    for (const request of [fork,compact]) {
      assert.equal((await prepare(version,request)).codexHistory,true);
      await assert.rejects(prepare(version,request,{ephemeral:true}),/历史/);
      await assert.rejects(prepare(version,request,{interactiveCodex:false}),/历史/);
      await assert.rejects(prepare(version,request,{},false),/历史/);
    }
    await assert.rejects(prepare(version,fork,{nativeFork:undefined}),/历史/);
  }
  for (const version of ['0.117.0','0.173.0','0.178.0-alpha.5','0.999.0','']) {
    assert.equal(cliCapabilities('codex',version).history,false);
    assert.equal((await prepare(version,{harness:'codex',prompt:'Question'})).codexHistory,false);
    for (const request of [fork,compact]) await assert.rejects(prepare(version,request),/历史/);
  }
});

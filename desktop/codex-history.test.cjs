'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {nativeForkSource,canCompactSession,inheritExchanges,recentExchanges,prepareConversationSave,restoreConversation} = require('../renderer/conversation.js');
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
  assert.deepEqual(nativeForkSource(source,branch,ref,route),{threadId:'thread',lastTurnId:'turn'});
  assert.ok(branch.messages.every(m=>m.inherited && !m.sessionId && !m.nativeTurnId));
  assert.equal(nativeForkSource(undefined,branch,ref,route),undefined);
  assert.equal(nativeForkSource(source,source,ref,route),undefined);
  assert.equal(nativeForkSource(source,branch,{...ref,replyId:'other'},route),undefined);
  assert.equal(nativeForkSource(source,branch,{...ref,chatId:'other'},route),undefined);
  assert.equal(nativeForkSource({...source,headId:'newer'},branch,ref,route),undefined);
  for (const overrides of [{providerRevision:'stale'},{providerId:''},{providerRevision:''},{model:''}])
    assert.equal(nativeForkSource(source,branch,ref,{...route,...overrides}),undefined);
  for (const change of [{harness:'gemini'},{sealed:true},{providerRevision:'stale'},{messages:undefined},{archived:true},{sideChat:{}},{contextStart:1},
    {model:'other'},{providerId:'other'},{projectId:'other'},{cwd:'other'}]) {
    assert.equal(nativeForkSource({...source,...change},branch,ref,route),undefined);
    assert.equal(nativeForkSource(source,{...branch,...change},ref,route),undefined);
  }
});

test('Codex fork excludes stale or private history, including non-head attachments',()=>{
  for (const change of [{role:'user'},{status:'error'},{harness:'qwen'},{providerRevision:'other'},{model:'other'},
    {providerId:'other'},{sessionId:undefined},{nativeTurnId:undefined},{nativeTurnId:'invalid turn'}]) {
    const {source,branch,ref,route}=fixture();
    Object.assign(source.messages[1],change);
    assert.equal(nativeForkSource(source,branch,ref,route),undefined);
  }
  for (const change of [{attachments:[{kind:'image'}]},{files:['note']},{browserToolRegistered:true},
    {privacyContextReset:true},{status:'pending'},{timeline:[{questions:[{isSecret:true}]}]}]) {
    const {source,branch,ref,route}=fixture();
    Object.assign(source.messages[0],change);
    assert.equal(nativeForkSource(source,branch,ref,route),undefined);
  }
});

test('only an active lease for the same workspace, connection and session can compact',()=>{
  const {source,route}=fixture();
  const lease={headId:source.headId,nativeSession:'thread'};
  const request={...route,sessionId:'thread',runId:'run',compact:true};
  const user={parentId:'answer',id:'prompt',role:'user',text:'/compact'};
  const reply={parentId:'prompt',id:'reply',role:'assistant',status:'pending',pendingRunId:'run'};
  source.headId=reply.id;
  source.messages.push(user,reply);
  assert.equal(canCompactSession(source,lease,request,route.cwd),true);
  for(const change of [{providerId:'other'},{providerRevision:'other'},{projectId:'other'},{model:'other'},
    {sessionId:'other'},{runId:'other'}])
    assert.equal(canCompactSession(source,lease,{...request,...change},route.cwd),false);
  assert.equal(canCompactSession(source,lease,request,'moved'),false);
  assert.equal(canCompactSession(source,{...lease,queueId:'q'},request,route.cwd),false);
  assert.equal(canCompactSession({...source,sideChat:{}},lease,request,route.cwd),false);
  assert.equal(canCompactSession(source,{...lease,headId:'other'},request,route.cwd),false);
  user.attachments=[{name:'not-a-command'}];
  assert.equal(canCompactSession(source,lease,request,route.cwd),false);
  const current={id:'run',reply,compact:true,sessionId:'thread'};
  conversationTurn.apply(source,current,{type:'error',runId:'run',message:'Version changed'});
  assert.equal(reply.sessionId,'thread');
  assert.equal(reply.status,'error');
});

test('only supported plain turns may fork or compact, with matching IPC and bridge checks',async ()=>{
  const {route,ref}=fixture();
  const base={...route,chatId:'branch',runId:'run',prompt:'Question'};
  const fork={...base,forkFrom:ref};
  const compact={...base,compact:true,sessionId:'thread',prompt:'/compact'};
  for (const request of [base,fork,compact]) {
    assert.doesNotThrow(()=>validateRun(request));
    assert.equal((await dispatchCore('run:start',[request],validateRun)).ok,true);
  }
  for (const request of [fork,compact]) {
    for (const change of [{harness:'gemini'},{images:[{}]},{browserTool:{}}])
      assert.throws(()=>validateRun({...request,...change}),/原生历史/);
  }
  for (const invalid of [{...fork,sessionId:'thread'},{...fork,forkFrom:{}},
    {...fork,forkFrom:{...ref,replyId:'../bad'}},{...compact,sessionId:''},
    {...compact,prompt:'arbitrary'},{...compact,forkFrom:ref}])
    assert.throws(()=>validateRun(invalid),/原生历史/);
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
  for (const version of ['0.173.0','0.178.0','0.179.0','0.180.0-alpha.2','0.180.0-alpha.5']) {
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
  for (const version of ['0.117.0','0.178.0-alpha.5','0.999.0','']) {
    assert.equal(cliCapabilities('codex',version).history,false);
    assert.equal((await prepare(version,{harness:'codex',prompt:'Question'})).codexHistory,false);
    for (const request of [fork,compact]) await assert.rejects(prepare(version,request),/历史/);
  }
});

test('a consumed session can fork by native turn but can never resume from an earlier or sibling reply',()=>{
  for (const harness of ['codex','claude','qwen','zcode','stepcode']) {
    const {source,branch,ref,route}=fixture();
    const head=source.messages[1];
    for (const c of [source,branch,head,route]) c.harness=harness;
    delete head.sessionId;
    head.forkSessionId='thread';
    source.messages.push({id:'later',parentId:head.id,role:'user',text:'B'},
      {...head,id:'second',parentId:'later',text:'second',nativeTurnId:'next',sessionId:'thread',forkSessionId:undefined});
    source.headId='second';
    const saved=prepareConversationSave([source]).chats[0];
    restoreConversation(saved,false);
    assert.equal(saved.messages[1].sessionId,undefined);
    assert.deepEqual(nativeForkSource(saved,branch,ref,route),{threadId:'thread',lastTurnId:'turn'});
    saved.messages[2].parentId=null;
    assert.equal(nativeForkSource(saved,branch,ref,route),undefined);
    saved.messages[2].parentId=head.id;
    delete saved.messages[1].nativeTurnId;
    assert.equal(nativeForkSource(saved,branch,ref,route),undefined);
  }
});

test('tip-only sessions require a live head, even when a historical ID is present',()=>{
  for (const harness of ['qwen','antigravity']) {
    const {source,branch,ref,route}=fixture();
    const head=source.messages[1];
    for (const c of [source,branch,head,route]) {
      c.harness=harness;
      for (const k of ['providerId','providerRevision','model']) delete c[k];
    }
    const threadId=harness==='qwen' ? 'qwen-preview-uuid_child' : 'thread';
    head.sessionId=threadId;
    delete head.nativeTurnId;
    assert.deepEqual(nativeForkSource(source,branch,ref,route),{threadId});
    head.forkSessionId=threadId;
    delete head.sessionId;
    assert.equal(nativeForkSource(source,branch,ref,route),undefined);
    head.sessionId=threadId;
    source.messages.push({...head,id:'later',parentId:head.id});
    source.headId='later';
    assert.equal(nativeForkSource(source,branch,ref,route),undefined);
  }
});

test('stable and preview history capabilities stay independent from chat, install and approval support',()=>{
  const {ref}=fixture();
  const base={chatId:'branch',runId:'run',prompt:'Question'};
  for (const [harness,version,mode,compact] of [
    ['claude','2.1.345','turn',true],['claude','2.1.352','turn',true],
    ['stepcode','0.1.8','turn',true],['stepcode','0.2.1','turn',true],
    ['qwen','0.30.5','turn',true],['qwen','1.0.0-preview.2','tip',false],
    ['zcode','0.18.0','turn',true],['antigravity','1.6.0','tip',false],
    ['deepseek','0.3.0-rc.2',undefined,false],['gemini','0.75.0-preview.0',undefined,false],
  ]) {
    const caps=cliCapabilities(harness,version);
    assert.equal(caps.fork,mode);
    assert.equal(caps.compact,compact);
    assert.equal(cliCapabilities(harness,'99.0.0').fork,undefined);
    assert.equal(cliCapabilities(harness,'99.0.0').compact,false);
    if (mode) assert.doesNotThrow(()=>validateRun({...base,harness,forkFrom:ref}));
    if (compact) assert.doesNotThrow(()=>validateRun({...base,harness,compact:true,prompt:'/compact',sessionId:'session'}));
  }
  assert.throws(()=>adapters.stepcode.prepare({paths:{interactiveStep:false},request:{forkFrom:ref}},'0.2.1',true),/交互会话/);
});

test('project-managed directories compare their stable project identity, explicit folders require an exact match',()=>{
  const {source,branch,ref,route}=fixture();
  assert.equal(nativeForkSource(source,branch,ref,route,'other-directory'),undefined);
  for (const c of [source,branch,route]) c.cwd='';
  assert.equal(nativeForkSource(source,branch,ref,route),undefined);
  source.messages[1].taskWorkspace='本机项目工作目录';
  assert.equal(nativeForkSource(source,branch,ref,route,'managed-directory').threadId,'thread');
  assert.equal(nativeForkSource(source,branch,ref,{...route,projectId:'other'}),undefined);
});

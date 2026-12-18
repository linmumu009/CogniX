'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {dispatchCore} = require('../build/shared/desktop-ipc.js');
const {nativeReplaySource,verifiedReplay,nativeForkSource,nativeProfileFor,
  prepareConversationSave,restoreConversation,conversationPath,rememberVersion,selectVersion} = require('../renderer/conversation.js');
const {SharedConversations} = require('./shared-conversations.cjs');
const {withIdleHarnesses,inspectHarness,acquireHarness,relocateHarnesses,maintain} = require('./harness-updates.cjs');
const {validateRun} = require('./bridge.cjs');

function sample(harness='claude') {
  const route = {harness,cwd:process.cwd(),projectId:'project',model:'A',providerId:'api',providerRevision:'generation'};
  const question = (id,parentId)=>({id,parentId,role:'user',text:id});
  const answer = (id,parentId)=>({...route,id,parentId,role:'assistant',text:id,status:'done',taskWorkspace:route.cwd,nativeTurnId:'turn-'+id});
  const source = {...route,id:'chat',messages:[
    question('one',null),{...answer('first','one'),forkSessionId:'original'},
    question('two','first'),{...answer('second','two'),forkSessionId:'original'},
    question('three','second'),{...answer('third','three'),sessionId:'original'},
    question('sibling','first'),{...answer('alternate','sibling'),sessionId:'sibling-thread'},
  ],headId:'third'};
  const ref = {chatId:'chat',replyId:'first',replayQuestionId:'two'};
  const request = {...route,forkFrom:ref,runId:'run',chatId:'chat',prompt:'edited'};
  const chat = structuredClone(source);
  rememberVersion(chat);
  chat.messages.push(question('edited','first'),{...answer('pending','edited'),status:'pending',pendingRunId:'run'});
  chat.headId='pending';
  const lease = {runId:'run',headId:'third',replaySource:source};
  return {route,source,ref,request,chat,lease};
}

test('native edits and retries stop before the original question and preserve later versions',async()=>{
  for (const harness of ['codex','claude','qwen','zcode','stepcode']) {
    const {route,source,ref,request,chat}=sample(harness);
    const shared=new SharedConversations({read:async()=>({chats:[source]})});
    const reserve = {chatId:'chat',runId:'run',headId:source.headId,replay:true};
    assert.equal((await dispatchCore('run:reserve',[reserve],input=>shared.reserve(input,'owner'))).ok,true);
    assert.equal((await dispatchCore('run:start',[request],validateRun)).ok,true);
    const lease = shared.leases.get('chat');
    const anchor = {threadId:'original',lastTurnId:'turn-first'};
    assert.deepEqual(nativeReplaySource(source,ref,route,route.cwd),anchor);
    assert.deepEqual(verifiedReplay(chat,lease,request,route.cwd),anchor);
    const pending = chat.messages.pop();
    chat.messages.pop();
    pending.parentId='two';
    chat.messages.push(pending);
    assert.deepEqual(verifiedReplay(chat,lease,{...request,prompt:'two'},route.cwd),anchor);
    selectVersion(chat,'second');
    assert.equal(conversationPath(chat).at(-1).text,'third');
    assert.equal(conversationPath(source).at(-1).sessionId,'original');
  }
});

test('a replay cannot use a different path, a tip-only clone, a changed lease or confidential history',()=>{
  const {source,route,ref,chat,lease,request}=sample();
  for (const change of [{chatId:'another'},{replyId:'second'},{replayQuestionId:'one'},
    {replayQuestionId:'sibling'},{replayQuestionId:'three'},{replayQuestionId:'absent'}])
    assert.equal(nativeReplaySource(source,{...ref,...change},route),undefined);
  for (const change of [{headId:'second'},{replaySource:null},{runId:'other'},{queueId:'queue'}])
    assert.equal(verifiedReplay(chat,{...lease,...change},request),undefined);
  for (const change of [{id:'other'},{providerRevision:'old'},{projectId:'moved'},{sealed:true}])
    assert.equal(verifiedReplay({...chat,...change},lease,request),undefined);
  assert.equal(verifiedReplay(chat,lease,request,'other'),undefined);
  for (const change of [{parentId:'second'},{id:'sibling'},{attachments:[{}]}]) {
    const bad=structuredClone(chat);
    Object.assign(bad.messages.at(-2),change);
    assert.equal(verifiedReplay(bad,lease,request),undefined);
  }
  for (const change of [{forkSessionId:null},{nativeTurnId:null},{status:'error'},{inherited:true},
    {files:['private']},{privacyContextReset:true},{timeline:[{questions:[{isSecret:true}]}]}]) {
    const bad=structuredClone(source);
    Object.assign(bad.messages[1],change);
    assert.equal(nativeReplaySource(bad,ref,route),undefined);
  }
  for (const harness of ['antigravity','qwen']) {
    const same=sample(harness);
    same.source.messages[1].forkSessionId='qwen-preview-session';
    assert.equal(nativeReplaySource(same.source,same.ref,same.route),undefined);
  }
  assert.throws(()=>validateRun({...request,chatId:'other'}),/原生历史/);
  assert.throws(()=>validateRun({...request,forkFrom:{...ref,replayQuestionId:'../bad'}}),/原生历史/);
});

test('model forks require the same saved connection and preserve the original profile over model changes',()=>{
  const {source,route}=sample();
  const target={...route,model:'B'},branch={...target,id:'branch',messages:[]};
  const ref={chatId:source.id,replyId:source.headId};
  assert.equal(nativeForkSource(source,branch,ref,target),undefined);
  assert.deepEqual(nativeForkSource(source,branch,ref,target,route.cwd,true),
    {threadId:'original',lastTurnId:'turn-third',sourceModel:'A'});
  for (const change of [{providerId:'other'},{providerRevision:'rotated'},{providerId:''},{model:''},{harness:'codex'},{cwd:'other'}])
    assert.equal(nativeForkSource(source,{...branch,...change},ref,{...target,...change},route.cwd,true),undefined);
  const third=conversationPath(source).at(-1);
  assert.equal(nativeProfileFor(third,'B'),'A');
  third.model='B';third.nativeProfileModel='A';source.model='B';
  const saved=prepareConversationSave([source]).chats[0];
  restoreConversation(saved,false);
  const parent=conversationPath(saved).at(-1);
  assert.equal(nativeProfileFor(parent,'C'),'A');
  assert.equal(nativeProfileFor(parent,'B'),'A');
  assert.equal(nativeProfileFor(parent,'A'),undefined);
});

test('preview and cleanup IPC accept only bounded public data and opaque selectors',async()=>{
  const token='b'.repeat(64);
  const file={token,harness:'claude',title:'title',sessionId:'id',size:42,updated:42,trashed:false};
  const list={files:[file],truncated:false,protectedCount:1};
  const preview={id:'a',harness:'codex',title:'title',truncated:false,messages:[{role:'user',text:'test'}]};
  for (const [channel,args,result] of [['native-cleanup:list',[],list],
    ['native-cleanup:apply',[{token,restore:false}],true],['history:nativeRead',['a'],preview]]) {
    assert.equal((await dispatchCore(channel,args,()=>result)).ok,true);
  }
  for (const [channel,args] of [['history:nativeRead',['../bad']],['native-cleanup:apply',[{token:'path',restore:true}]],
    ['native-cleanup:apply',[{token,restore:'true'}]],['native-cleanup:apply',[{token,restore:false,path:'some-file'}]]]) {
    assert.equal((await dispatchCore(channel,args,()=>true)).error.code,'invalid-request');
  }
  for (const change of [{path:'private'},{messages:[{role:'system',text:'test'}]},{messages:[{role:'assistant',text:'x'.repeat(65537)}]}])
    assert.equal((await dispatchCore('history:nativeRead',['a'],()=>({...preview,...change}))).error.code,'invalid-response');
});

test('reversible cleanup excludes active harnesses, relocation and new installs, releasing locks on failure',async()=>{
  const release=acquireHarness('claude');
  await assert.rejects(withIdleHarnesses(()=>true),/智能体/);
  release();
  await assert.rejects(withIdleHarnesses(async()=>{
    assert.throws(()=>acquireHarness('codex'),/整理/);
    assert.throws(()=>maintain('stepcode','install',()=>{}),/整理/);
    assert.throws(()=>relocateHarnesses(()=>{}),/整理/);
    await assert.rejects(withIdleHarnesses(()=>true),/整理/);
    throw new Error('cleanup cancelled');
  }),/cleanup cancelled/);
  assert.equal(await withIdleHarnesses(()=>true),true);
  acquireHarness('claude')();
});

test('cleanup waits for startup probes and rechecks the run lock after waiting',async()=>{
  for (const startRun of [false,true]) {
    const {promise,resolve}=Promise.withResolvers();
    const inspection=inspectHarness('codex',()=>promise);
    const cleanup=withIdleHarnesses(()=>true);
    const release=startRun && acquireHarness('claude');
    resolve();
    await inspection;
    if (release) {
      try {await assert.rejects(cleanup,/智能体/);} finally {release();}
    } else assert.equal(await cleanup,true);
  }
});

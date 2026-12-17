'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createTurnPrivacy} = require('./turn-privacy.cjs');
const {adapters} = require('./harness-adapters.cjs');
const {offerPrediction} = require('./codex-prediction.cjs');
const {eligibleChat} = require('./composer-prediction.cjs');
const {createComposerPrediction} = require('../renderer/composer-prediction.js');
const {dispatchCore,coreEvent} = require('../build/shared/desktop-ipc.js');

test('only tested, persistent and interactive Codex sessions can offer a prediction',async()=>{
  const prepare = async (version,extra={},verified=true) => {
    const paths = {interactiveCodex:true,...extra};
    await adapters.codex.prepare({paths,request:{},cwd:process.cwd()},version,verified);
    return paths.codexPrediction;
  };
  for (const version of ['0.173.0','0.178.0','0.180.0-alpha.2']) {
    assert.equal(await prepare(version),true);
    assert.equal(await prepare(version,{ephemeral:true}),false);
    assert.equal(await prepare(version,{interactiveCodex:false}),false);
    assert.equal(await prepare(version,{},false),false);
  }
  for (const other of ['','0.117.0','0.180.0-alpha.3','0.999.0']) assert.equal(await prepare(other),false);
});

test('skip private or nonstandard turns before offering a prediction',()=>{
  const chat = {harness:'codex',headId:'reply',messages:[{role:'user'},{role:'assistant',id:'reply'}]};
  const request = {harness:'codex',runId:'run'};
  assert.ok(eligibleChat(chat,'reply',request));
  for (const item of [{harness:'claude'},{compact:true},{browserTool:true},{browserToolRegistered:true},{images:[{}]}])
    assert.ok(!eligibleChat(chat,'reply',{...request,...item}));
  for (const item of [{headId:'other'},{sideChat:{}},{sealed:true},{archived:true}])
    assert.ok(!eligibleChat({...chat,...item},'reply',request));
  for (const item of [{privacyContextReset:true},{attachments:[{}]},{files:['f']},{browserToolRegistered:true},
    {timeline:[{questions:[{isSecret:true}]}]},{queuedFrom:'queue'}])
    assert.ok(!eligibleChat({...chat,messages:[item,...chat.messages.slice(1)]},'reply',request));
  assert.ok(!eligibleChat({...chat,headId:'result-run'},'result-run',request));
});

function fixture(extra={}) {
  const calls = [];
  let closed = 0;
  const offer=offerPrediction({threadId:'thread',turnId:'turn',send:async call=>{calls.push(call);},
    close:()=>closed++,privacy:createTurnPrivacy(()=>{},'secret-1234'),...extra});
  return {offer,calls,closed:()=>closed};
}

test('only sample the finished native turn once and accept only its final result',async()=>{
  const {offer,calls,closed}=fixture();
  assert.equal(calls.length,0);
  const result=offer.sample();
  assert.equal(await offer.sample(),null);
  assert.equal(calls.length,1);
  const [{id,method,params}]=calls;
  assert.equal(method,'thread/sample');
  assert.equal(params.threadId,'thread');
  assert.equal(params.expectedTurnId,'turn');
  assert.equal(params.disableMcp,true);
  assert.equal(params.model,undefined);
  offer.handle({method:'thread/sample/textDelta',params:{delta:'not final'}});
  offer.handle({id:1,result:{sourceTurnId:'turn',text:'wrong response'}});
  assert.equal(closed(),0);
  offer.handle({id,result:{sourceTurnId:'turn',text:'  Check the tests.  '}});
  assert.equal(await result,'Check the tests.');
  offer.cancel();
  assert.equal(await offer.sample(),null);
  assert.equal(closed(),1);
  assert.equal(calls.length,1);
});

test('empty, unsafe, stale or unsupported responses have no suggestion',async()=>{
  for (const text of [undefined,null,'','<skip>','NONE','\n/compact','@agent','```','A\u202eB','secret-1234','x'.repeat(401)]) {
    const {offer,calls}=fixture();
    const result=offer.sample();
    offer.handle({id:calls[0].id,result:{sourceTurnId:'turn',text}});
    assert.equal(await result,null);
  }
  for (const message of [{error:{code:-32601}},{result:{sourceTurnId:'old',text:'expired'}},{method:'item/tool/call'}]) {
    const {offer,calls}=fixture();
    const result=offer.sample();
    offer.handle({...message,id:calls[0].id});
    assert.equal(await result,null);
    assert.ok(calls.every(c=>c.method.startsWith('thread/sample')));
  }
});

test('timeout, cancellation, RPC failure and exit release the sample only once',async()=>{
  const unopened=fixture({offerMs:1});
  await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(await unopened.offer.sample(),null);
  assert.equal(unopened.calls.length,0);
  assert.equal(unopened.closed(),1);
  for (const action of ['cancel','disconnected','timeout','failure']) {
    const {offer,calls,closed}=fixture({sampleMs:10,...(action==='failure' && {send:async()=>{throw Error('offline');}})});
    const result=offer.sample();
    if (action==='cancel' || action==='disconnected') offer[action]();
    assert.equal(await result,null);
    offer.cancel();
    assert.equal(closed(),action==='disconnected'?0:1);
    if (action==='cancel'||action==='timeout')
      assert.deepEqual(calls[1].params,{requestId:calls[0].id});
  }
});

test('renderer can claim only a bounded prediction for a run and reply, never supply a prompt',async()=>{
  const args=['run','reply',true];
  assert.ok(coreEvent('run:event',{type:'done',runId:'run',predictionAvailable:true}));
  assert.ok(!coreEvent('run:event',{type:'done',runId:'run',predictionAvailable:'true'}));
  for (const invalid of [[...args,'custom'],['run','reply','custom'],['run',{},true]]) {
    const result=await dispatchCore('run:prediction',invalid,()=>assert.fail('invalid input reached service'));
    assert.equal(result.error.code,'invalid-request');
  }
  assert.equal((await dispatchCore('run:prediction',args,()=> 'a'.repeat(401))).error.code,'invalid-response');
});

function composer() {
  const prompt = Object.assign(new EventTarget(),{placeholder:'default',value:'',setAttribute(){},removeAttribute(){},
    setSelectionRange(){},focus(){}});
  const accept = Object.assign(new EventTarget(),{hidden:true,setAttribute(){}});
  const pending=[],cancelled=[];
  let selected='a';
  const controller = createComposerPrediction({prompt,accept,
    predict:(run,reply,enable)=>enable ? new Promise(resolve=>pending.push(resolve)) : Promise.resolve(cancelled.push(run)),
    eligible:source=>selected===source.chatId,placeholder:()=>'default',label:()=>'accept'});
  const offer=id=>controller.offer({runId:id,replyId:'reply',chatId:id});
  return {controller,prompt,accept,pending,cancelled,offer,select(id){selected=id;controller.sync();}};
}

test('Tab accepts an editable draft once, Escape dismisses, and modified keys keep native behavior',async()=>{
  const {controller,prompt,accept,pending,offer}=composer();
  let inputs=0;
  prompt.addEventListener('input',()=>inputs++);
  const key=(name,extra={})=>controller.key({key:name,preventDefault(){this.defaultPrevented=true;},...extra});
  for (const action of ['Escape','Tab','click']) {
    const ready=offer('a');
    pending.shift()('What next?');
    await ready;
    assert.equal(prompt.placeholder,'What next?');
    assert.equal(accept.hidden,false);
    for (const extra of [{isComposing:true},{shiftKey:true},{ctrlKey:true},{keyCode:229},{repeat:true}]) key('Tab',extra);
    assert.equal(prompt.value,'');
    if (action==='click') accept.dispatchEvent(new Event('click'));
    else key(action);
    key('Tab');
    assert.equal(accept.hidden,true);
    assert.equal(prompt.placeholder,'default');
    assert.equal(prompt.value,action==='Escape'?'':'What next?');
    prompt.value='';
  }
  assert.equal(inputs,2);
});

test('typing, IME, switching chats and reordered IPC drop old predictions without changing drafts',async()=>{
  const {controller,prompt,pending,cancelled,offer,select}=composer();
  const first=offer('a');
  select('b');
  const second=offer('b');
  pending[1]('fresh');
  await second;
  pending[0]('stale');
  await first;
  assert.equal(prompt.placeholder,'fresh');
  prompt.dispatchEvent(new Event('compositionstart'));
  assert.equal(prompt.placeholder,'default');
  const third=offer('b');
  prompt.value='My text';
  prompt.dispatchEvent(new Event('input'));
  pending[2]('too late');
  await third;
  await offer('b');
  assert.equal(prompt.value,'My text');
  assert.equal(prompt.placeholder,'default');
  assert.deepEqual(cancelled,['a','b','b']);
  controller.clear();
});

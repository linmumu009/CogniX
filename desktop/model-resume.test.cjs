'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {providerEnvironment,providerProfile} = require('./provider-runtime.cjs');
const {prepareModelResume,verifyModelResume} = require('./model-resume.cjs');

const matrix = {
  codex:['openai-responses','0.173.0','0.179.0','0.180.0-alpha.5'],
  claude:['anthropic-messages','2.1.345','2.1.348','2.1.352'],
  stepcode:['openai-chat','0.1.8','0.2.0','0.2.1'],
};

function fixture(t,harness='codex') {
  const providerDirectory = fs.mkdtempSync(path.join(os.tmpdir(),'model-resume-'));
  t.after(()=>fs.rmSync(providerDirectory,{recursive:true,force:true}));
  const paths = {providerDirectory,env:{},interactiveApprovals:true,interactiveStep:true,interactiveCodex:true,
    nativeFork:{threadId:'original',lastTurnId:'first',sourceModel:'a'},nativeProfileModel:'a'};
  const provider = {id:'demo',revision:'v1',protocol:matrix[harness][0],baseUrl:'https://example.test/v1',model:'b'};
  const request = {providerId:provider.id,providerRevision:provider.revision,harness,model:'b',forkFrom:{chatId:'x',replyId:'y'}};
  const source = providerProfile(paths,harness,'a',provider);
  providerEnvironment(paths,harness,'a',{...provider,model:'a'});
  return {paths,request,provider,source};
}

for (const [harness,[, ...versions]] of Object.entries(matrix)) {
  test(harness+' keeps the native log with A but routes new requests to B',t=>{
    const {paths,request,provider,source} = fixture(t,harness);
    prepareModelResume(paths,request,provider);
    for (const version of versions) verifyModelResume(paths,request,version);
    for (const version of ['','99.99.99']) assert.throws(()=>verifyModelResume(paths,request,version),/未验证/);
    const env = providerEnvironment(paths,harness,'b',provider);
    if (harness === 'codex') {
      assert.equal(env.CODEX_HOME,source.directory);
      assert.throws(()=>verifyModelResume({...paths,interactiveCodex:false},request,versions[0]),/未验证/);
    } else if (harness === 'claude') {
      assert.equal(env.COGNIX_PROVIDER_PROFILE,source.directory);
      assert.equal(env.COGNIX_PROVIDER_CLAUDE_SONNET,'b');
    } else {
      assert.throws(()=>verifyModelResume({...paths,interactiveStep:false},request,versions[0]),/未验证/);
      assert.equal(env.STEP_CODING_AGENT_SESSION_DIR,source.home.STEP_CODING_AGENT_SESSION_DIR);
      const model = dir=>JSON.parse(fs.readFileSync(path.join(dir,'models.json'),'utf8')).providers.cognix.models[0].id;
      assert.equal(model(source.directory),'a');
      assert.equal(model(path.dirname(env.STEP_CODING_AGENT_DIR)),'b');
    }
  });
}

test('A → B keeps A when resuming or forking B, including B → C and B → A',t=>{
  const {paths,request,provider,source} = fixture(t);
  for (const [model,fork,compact] of [['b',false],['b',false,true],['b',true],['c',true],['a',true]]) {
    const next = {...paths,nativeProfileModel:model==='a'?undefined:'a',
      nativeFork:fork?{...paths.nativeFork,sourceModel:model==='b'?undefined:'b'}:undefined};
    const route = {...provider,model};
    prepareModelResume(next,{...request,model,compact,forkFrom:fork?request.forkFrom:undefined,
      sessionId:fork?undefined:'child'},route);
    assert.equal(providerEnvironment(next,'codex',model,route).CODEX_HOME,source.directory);
  }
  const normal = {...paths,nativeFork:undefined,nativeProfileModel:undefined};
  prepareModelResume(normal,{...request,forkFrom:undefined},provider);
  assert.notEqual(providerEnvironment(normal,'codex','b',provider).CODEX_HOME,source.directory);
});

test('rejects changes of account, endpoint, revision, CLI or history mode before launching a turn',t=>{
  const {paths,request,provider} = fixture(t);
  for (const [p={},r={},c={}] of [
    [{ephemeral:true}],[{interactiveApprovals:false}],[{nativeProfileModel:'../escape'}],
    [{nativeFork:{threadId:'x',sourceModel:'a'}}],[{nativeFork:{...paths.nativeFork,sourceModel:'b'}}],
    [{},{sessionId:'original'}],[{},{images:[{}]}],[{},{compact:true}],[{},{providerId:'other'}],
    [{},{providerRevision:'new'}],[{},{},{kind:'chatgpt'}],[{},{},{model:'a'}],
    [{},{},{baseUrl:'https://changed.example/v1'}],[{},{},{protocol:'openai-chat'}],
    [{},{providerRevision:'v2'},{revision:'v2'}],
    ...['qwen','gemini','deepseek','antigravity','zcode'].map(harness=>[{}, {harness}]),
  ]) {
    const next = {...paths,...p};
    assert.throws(()=>prepareModelResume(next,{...request,...r},{...provider,...c}),/跨模型|配置目录/);
    assert.equal(next.modelResume,undefined);
  }
  assert.throws(()=>prepareModelResume(paths,request,undefined),/跨模型/);
});

function mockTransport(t,file) {
  const {PassThrough}=require('node:stream');
  const {EventEmitter}=require('node:events');
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
  const spy=t.mock.method(require('node:child_process'),'spawn',()=>child);
  const transport=require(file);
  delete require.cache[require.resolve(file)];
  spy.mock.restore();
  const events=[];
  return {child,transport,events,emit:event=>events.push(event),send:frame=>child.stdout.write(JSON.stringify(frame)+'\n')};
}

test('Codex does not send the prompt or trust the session if the model or provider is wrong',async t=>{
  for (const [model,modelProvider] of [['a','cognix'],['b','other']]) {
    const {child,transport,events,emit,send}=mockTransport(t,'./chatgpt-turn.cjs');
    const input=[];
    child.stdin.on('data',line=>input.push(JSON.parse(line)));
    const paths={env:{},executable:'bridge',providerProtocol:'openai-responses',modelResume:{},
      nativeFork:{threadId:'parent',lastTurnId:'first',sourceModel:'a'}};
    const turn=transport.launchChatGPTTurn(paths,{model:'b',forkFrom:{},prompt:'Secret'},process.cwd(),emit,[],async()=>{});
    child.emit('spawn');
    send({id:1,result:{}});
    send({id:2,result:{model,modelProvider,thread:{id:'child',forkedFromId:'parent',turns:[{id:'first'}]}}});
    child.emit('close');
    await turn.closed;
    assert.deepEqual(input.map(item=>item.method),['initialize','initialized','thread/fork']);
    assert.equal(input.at(-1).params.model,'b');
    assert.equal(input.at(-1).params.sourceModel,undefined);
    assert.equal(events.some(event=>event.type==='session'),false);
    assert.match(events.at(-1).message,/未确认本次切换/);
  }
});

test('Claude rejects a mismatched init before accepting a resumed session or output',async t=>{
  const {child,transport,events,emit,send}=mockTransport(t,'./claude-turn.cjs');
  const paths={env:{},executable:'bridge',modelResume:{}};
  const turn=transport.launchClaudeTurn({paths,request:{model:'b',sessionId:'child',prompt:'Test'},cwd:process.cwd(),
    emit,blocks:[],provider:{}},async()=>{});
  child.emit('spawn');
  send({type:'system',subtype:'init',session_id:'child',permissionMode:'manual',model:'a'});
  send({type:'assistant',session_id:'child',message:{id:'message',content:[{type:'text',text:'Ignore'}]}});
  child.emit('close');
  await turn.closed;
  assert.deepEqual(events.map(event=>event.type),['error']);
  assert.match(events[0].message,/未确认本次切换/);
});

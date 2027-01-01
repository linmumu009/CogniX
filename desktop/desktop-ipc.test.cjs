'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {coreEvent,dispatchCore,isCoreCommand} = require('../build/shared/desktop-ipc.js');

test('malformed arguments in all four IPC groups are rejected before their service runs',async () => {
  const routes = [
    ['providers:preview',['https://gateway.example','invalid-protocol']],
    ['providers:save',[{id:'provider',protocol:'openai-responses',baseUrl:'https://gateway.example',models:[null]}]],
    ['providers:update-model',['gateway','v1',{id:'abc'},{id:'abc',protocols:['unknown']}]],
    ['chatgpt:select',[{id:'chatgpt:old'}]],
    ['account-usage:read',[{harness:'codex',providerId:[]}]],
    ['state:commit',[{edits:[{id:'draft',oldDraft:'',oldAssistant:'not-a-draft-reference'}]}]],
    ['run:start',[{chatId:'chat',runId:'turn',harness:'codex',prompt:'Open a report.',images:{length:1}}]],
    ['run:queue',[{chatId:'chat',replyId:'answer',action:'restore'}]],
    ['run:queue',[{chatId:'chat',replyId:'answer',queueId:'input',expectedText:'old',action:'move',direction:0}]],
    ['run:queue',[{chatId:'chat',replyId:'answer',queueId:'input',action:'steer'}]],
    ['run:queue',[{chatId:'chat',replyId:'answer',action:'steerDraft',draft:'missing run'}]],
    ['run:queue',[{chatId:'chat',replyId:'answer',runId:'run',action:'steerDraft',draft:'  '}]],
    ['run:queue',[{chatId:'chat',replyId:'answer',action:'requeue',queueId:'input'}]],
    ['run:queue',[{chatId:'chat',replyId:'answer',queueId:'input',expectedText:'old',action:'edit',text:42}]],
    ['run:control',['turn',{type:'respond',replyId:'answer',requestId:'review',decision:'unknown'}]],
    ['run:control',['turn',{type:'respond',replyId:'answer',requestId:'review',decision:'answer',answers:{key:true}}]],
    ['temporary:start',[{runId:'temp',harness:'codex',prompt:'Hello',providerId:'provider',model:'atlas',approvalMode:42}]],
    ['temporary:stop',['extra']],
  ];
  for (const [channel,args] of routes) {
    const result = await dispatchCore(channel,args,assert.fail);
    assert.equal(result.ok,false,channel);
    assert.equal(result.error.code,'invalid-request',channel);
    assert.match(result.error.message,new RegExp(channel));
  }
  assert.equal(isCoreCommand('__proto__'),false);
});

test('provider presets cross the desktop bridge with a single endpoint map per provider',async () => {
  const {providerTemplates:templates,protocols} = require('./providers.cjs');
  const {supportedProtocols:compatibility} = require('../build/shared/model-capabilities.js');
  const info = {templates,protocols,compatibility};
  assert.deepEqual(await dispatchCore('providers:info',[],() => info),{ok:true,value:info});
  assert.equal(new Set(templates.map(template => template.id)).size,templates.length);
  for (const template of templates) {
    assert.ok(Object.keys(template.endpoints).length);
    for (const type of Object.keys(template.endpoints)) assert.ok(protocols.some(option => option.id === type));
  }
});

test('services are independently callable, old optional fields stay optional, and errors keep their public messages',async () => {
  const draft = {id:'gateway',protocol:'openai-responses',baseUrl:'https://gateway.example',models:[{id:'atlas'}]};
  const legacy = {...draft,name:'Gateway',hasKey:false};
  const reply = await dispatchCore('providers:save',[draft,null],(value,existing) => {
    assert.equal(value,draft);
    assert.equal(existing,null);
    return legacy;
  });
  assert.deepEqual(reply,{ok:true,value:legacy});
  assert.deepEqual(await dispatchCore('harness:codex-model-settings',[],() => ({status:'unavailable'})),
    {ok:true,value:{status:'unavailable'}});
  assert.deepEqual(await dispatchCore('chatgpt:list',[],() => ({active:null,accounts:[]})),
    {ok:true,value:{active:null,accounts:[]}});
  const oldState = {chats:[{id:'old',title:'Previously saved',messages:[]}]};
  assert.deepEqual(await dispatchCore('state:load',[],() => oldState),{ok:true,value:oldState});
  assert.deepEqual(await dispatchCore('run:cancel',['old-turn'],()=>undefined),{ok:true,value:undefined});
  const failure = await dispatchCore('providers:remove',['missing'],async () => {throw new Error('供应商连接不存在。');});
  assert.deepEqual(failure,{ok:false,error:{code:'service-error',message:'供应商连接不存在。'}});
});

test('malformed service results and accidental secrets never cross the IPC boundary',async () => {
  const rows = [{id:'gateway',name:'Gateway',protocol:'openai-chat',baseUrl:'https://gateway.example',
    hasKey:true,models:[{id:'atlas'}],apiKey:'fixture-secret-should-not-leave'}];
  const leaked = await dispatchCore('providers:list',[],() => rows);
  assert.equal(leaked.error.code,'invalid-response');
  assert.doesNotMatch(JSON.stringify(leaked),/fixture-secret/);
  const malformed = await dispatchCore('chatgpt:list',[],() => ({active:null,accounts:{}}));
  assert.equal(malformed.error.code,'invalid-response');
});

test('the harness catalog carries runtime licensing and working CogniX installations independently',async () => {
  const rows = [
    {id:'zcode',available:false,openSource:true,cognixInstalled:false},
    {id:'codex',available:true,openSource:true,cognixInstalled:false,source:'系统 PATH'},
    {id:'antigravity',available:true,openSource:false,cognixInstalled:true,source:'已安装到 CogniX'},
  ];
  assert.deepEqual(await dispatchCore('harness:list',[],()=>rows),{ok:true,value:rows});
  for (const key of ['openSource','cognixInstalled']) {
    const response = await dispatchCore('harness:list',[],()=>[{...rows[0],[key]:'true'}]);
    assert.equal(response.error.code,'invalid-response');
  }
});

test('official CLI checks and updates accept only known CLI IDs and exact target versions',async () => {
  for (const [route,args] of [
    ['harness:check-update',['https://example.com/cli']],
    ['harness:official-update',['codex']],
    ['harness:official-update',['gemini',{url:'https://example.com/cli'}]],
    ['harness:official-update',['qwen','latest']],
    ['harness:official-update',['stepcode','1.0.0','extra']],
  ]) assert.equal((await dispatchCore(route,args,assert.fail)).error.code,'invalid-request');
  const row = {id:'zcode',channel:'stable',state:'unverified',latestVersion:'',releaseVersion:'4.1.0',targetVersion:'',source:'GitHub'};
  assert.deepEqual(await dispatchCore('harness:check-update',['zcode','stable'],()=>row),{ok:true,value:row});
  assert.equal((await dispatchCore('harness:check-update',['zcode','stable'],()=>({...row,state:'invented'}))).error.code,'invalid-response');
  assert.equal((await dispatchCore('harness:official-update',['qwen',{version:'1.0.0-preview.2',channel:'preview',token:'a'.repeat(64)}],()=>undefined)).ok,true);
  for (const version of ['1.0.0-../../test','1.0.0-nightly.1','1.0.0;cmd','1.0.0-preview.']) {
    assert.equal((await dispatchCore('harness:official-update',['qwen',{version,channel:'preview',token:'a'.repeat(64)}],assert.fail)).error.code,'invalid-request');
  }
});

test('run, temporary and approval events accept legacy optionals and reject unknown or malformed events',() => {
  const end = {type:'done',runId:'turn'};
  const request = {type:'request',runId:'turn',requestId:'review',kind:'approval',title:'Check a file'};
  assert.equal(coreEvent('chatgpt:signin-phase','callback'),'callback');
  assert.equal(coreEvent('chatgpt:signin-phase',{phase:'callback'}),undefined);
  assert.equal(coreEvent('run:event',end),end);
  assert.equal(coreEvent('run:event',request),request);
  const research = {type:'research',runId:'turn',id:'search-1',action:'search',status:'done',queries:['project help']};
  assert.equal(coreEvent('run:event',research),research);
  assert.equal(coreEvent('run:event',{...research,queries:[42]}),undefined);
  assert.equal(coreEvent('run:event',{...request,decisions:['approve-everything']}),undefined);
  assert.equal(coreEvent('run:event',{type:'delta',runId:'turn',text:44}),undefined);
  assert.equal(coreEvent('run:event',{type:'future',runId:'turn'}),undefined);
  assert.equal(coreEvent('temporary:event',request),undefined);
  assert.equal(coreEvent('temporary:event',end),end);
});

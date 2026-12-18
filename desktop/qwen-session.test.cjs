'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {prepareQwenSuggestions,launchQwenMediaTurn} = require('./qwen-media-turn.cjs');
const {prepareQwenPreview} = require('./qwen-preview-turn.cjs');
const {providerProfile} = require('./provider-runtime.cjs');

const forkFrom = {chatId:randomUUID(),replyId:randomUUID()};
const source = randomUUID(), point = randomUUID(), child = randomUUID(), checkpoint = randomUUID();
const request = {harness:'qwen',prompt:'next question',model:'m',approvalMode:'ask',forkFrom};
const stable = {threadId:source,lastTurnId:point};
const profile = randomUUID();
const preview = {threadId:'qwen-preview-'+profile+'_'+source};

test('Qwen rejects stale branches, noninteractive routes and mismatched session formats before launch',async ()=>{
  const paths = {interactiveApprovals:true,nativeFork:stable};
  for (const patch of [{nativeFork:{threadId:source}},{nativeFork:preview},{interactiveApprovals:false},
    {ephemeral:true},{qwenSubscription:true}])
    await assert.rejects(prepareQwenSuggestions({paths:{...paths,...patch},request},'0.30.3'),/原生历史/);
  for (const change of [{sessionId:source},{approvalMode:'plan'},{approvalMode:'default'},
    {approvalMode:undefined},{prompt:'/goal run'},{images:[{}]}])
    await assert.rejects(prepareQwenSuggestions({paths,request:{...request,...change}},'0.30.3'),/原生历史/);
  for (const nativeFork of [stable,{...preview,lastTurnId:point},undefined])
    await assert.rejects(prepareQwenPreview({paths:{...paths,nativeFork},request},'1.0.0-preview.2'),/原生分支/);
  await assert.rejects(prepareQwenPreview({paths:{...paths,nativeFork:preview},request},'0.30.3'),/切回/);
});

function fixture(child,checkpoint,scenario) {
  const send = frame=>{
    const line = JSON.stringify({jsonrpc:'2.0',...frame});
    console.log(scenario==='preview'?JSON.stringify({type:'record',line}):line);
  };
  const reply = (id,result)=>send({id,result});
  const update = (sessionId,update)=>send({method:'session/update',params:{sessionId,update}});
  const models = {currentModelId:'m',availableModels:[{modelId:'m',_meta:{authType:'openai'}}]};
  const modes = {currentModeId:'default',availableModes:[{id:'default'}]};
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    require('node:fs').appendFileSync('packets',line+'\n');
    const {method,params,id} = JSON.parse(line);
    if (method==='initialize') return reply(id,{protocolVersion:1,agentInfo:{name:'qwen-code'},
      agentCapabilities:{loadSession:true,sessionCapabilities:{fork:{}}}});
    const {sessionId} = params;
    if (method==='session/load') return reply(id,{models,modes});
    if (method==='qwen/control/session/branch') return reply(id,{newSessionId:child});
    if (method==='session/fork') return reply(id,{sessionId:child,models:{currentModelId:'cognix/m'},modes});
    if (method==='session/set_mode') {
      reply(id,{currentModeId:'default'});
      return update(sessionId,{sessionUpdate:'available_commands_update',
        availableCommands:scenario==='undeclared'?[]:[{name:'compress'}]});
    }
    if (method!=='session/prompt') return;
    update(sessionId,{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'reply'},
      _meta:{source:'slash_command',contextCompression:{phase:scenario==='incomplete'?'progress':'done'}}});
    reply(id,{stopReason:'end_turn',_meta:{'qwen.branchPoint':{checkpointUuid:checkpoint,assistantRecordUuid:child}}});
  });
}

async function simulate(t,scenario) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'qwen-session-'));
  const cleanup = [], events = [];
  t.after(async ()=>{
    for (const close of cleanup) await close();
    await fs.rm(cwd,{recursive:true,force:true,maxRetries:3});
  });
  const isPreview = scenario==='preview';
  const compact = !isPreview && scenario!=='branch';
  const paths = {interactiveApprovals:true,executable:process.execPath,providerDirectory:cwd,
    nativeFork:compact?undefined:isPreview?preview:stable,
    env:{...process.env}};
  await fs.writeFile(path.join(cwd,isPreview?'run-managed-qwen':'qwen-acp'),
    '('+fixture.toString()+')(...'+JSON.stringify([child,checkpoint,scenario])+')');
  const emit = event=>events.push(event);
  let transport;
  if (isPreview) {
    const provider = {id:'local',revision:'1',protocol:'openai-chat',baseUrl:'http://127.0.0.1:1/v1',apiKey:'test'};
    const turn = {paths,provider,request,cwd,cleanup,emit,blocks:[],signal:new AbortController().signal};
    await assert.rejects(prepareQwenPreview(turn,'1.0.0-preview.2'),/找不到/);
    await fs.mkdir(path.join(providerProfile(paths,'qwen','m',provider).directory,'preview',profile),{recursive:true});
    await prepareQwenPreview(turn,'1.0.0-preview.2');
    transport = turn.startPreview();
  } else {
    const run = compact?{...request,prompt:'/compact',forkFrom:undefined,sessionId:source,compact:true}:request;
    await prepareQwenSuggestions({paths,request:run,cleanup,cwd},'0.30.5');
    transport = launchQwenMediaTurn(paths,run,cwd,emit,[],async process=>process.kill());
  }
  await transport.closed;
  const packets = (await fs.readFile(path.join(cwd,'packets'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  return {events,packets};
}

test('Qwen stable uses the checkpoint before loading the child and ignores the assistant record ID',async t=>{
  const {events,packets} = await simulate(t,'branch');
  assert.deepEqual(packets.map(packet=>packet.method),['initialize','session/load','qwen/control/session/branch',
    'session/load','session/set_mode','session/prompt']);
  assert.deepEqual(packets[2].params,{sessionId:source,atRecordId:point});
  assert.ok(packets.slice(3).every(packet=>packet.params.sessionId===child));
  assert.deepEqual(packets.at(-1).params.prompt,[{type:'text',text:request.prompt}]);
  assert.equal(events.at(-1).nativeTurnId,checkpoint);
});

test('Qwen preview forks the native tip, preserving the provider profile only in CogniX IDs',async t=>{
  const {events,packets} = await simulate(t,'preview');
  assert.deepEqual(packets.map(packet=>packet.method),['initialize','session/fork','session/prompt']);
  assert.equal(packets[1].params.sessionId,source);
  assert.equal(packets[2].params.sessionId,child);
  assert.equal(events.find(event=>event.type==='session').sessionId,'qwen-preview-'+profile+'_'+child);
  assert.deepEqual(events.at(-1),{type:'done'});
});

test('Qwen maps /compact to the advertised /compress and requires explicit completion',async t=>{
  for (const scenario of ['undeclared','incomplete','success']) {
    const {events,packets} = await simulate(t,scenario);
    const prompts = packets.filter(packet=>packet.method==='session/prompt');
    assert.equal(prompts.length,scenario==='undeclared'?0:1);
    if (prompts.length) assert.deepEqual(prompts[0].params.prompt,[{type:'text',text:'/compress'}]);
    assert.equal(events.at(-1).type,scenario==='success'?'done':'error');
  }
});

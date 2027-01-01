'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {launchQwenMediaTurn,prepareQwenSuggestions,cleanupQwenRunSettings} = require('./qwen-media-turn.cjs');
const {createTurnPrivacy} = require('./turn-privacy.cjs');
const {effortDefaults} = require('./provider-runtime.cjs');

async function makeTurn(t) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-qwen-suggestion-'));
  const cleanup = [];
  t.after(async () => {
    await Promise.all(cleanup.map(remove=>remove()));
    await fs.rm(cwd,{recursive:true,force:true,maxRetries:3});
  });
  const paths = {interactiveApprovals:true,executable:process.execPath,providerDirectory:cwd,
    qwenPrediction:true,onPredictionReady:offer=>offer.cancel(),privacy:createTurnPrivacy(()=>{},'hidden-secret'),
    env:{...process.env,QWEN_CODE_SYSTEM_SETTINGS_PATH:path.join(cwd,'operator.json'),
      QWEN_CODE_SYSTEM_DEFAULTS_PATH:path.join(cwd,'system-defaults.json')}};
  return {paths,cwd,cleanup,request:{harness:'qwen',approvalMode:'ask',prompt:'fix local tests',sessionId:'saved'}};
}

test('Qwen ACP isolates concurrent suggestion preferences without changing policy, defaults or effort', async t=>{
  const first = await makeTurn(t);
  const env = first.paths.env;
  const operator = env.QWEN_CODE_SYSTEM_SETTINGS_PATH, defaults = env.QWEN_CODE_SYSTEM_DEFAULTS_PATH;
  const original = '// administrator policy\n{"tools":{"approvalMode":"default"},"ui":{"theme":"light","enableSpeculation":true}}';
  await fs.writeFile(operator,original);
  await fs.writeFile(defaults,'{"tools":{"sandbox":true}}');
  const second = {...first,paths:{...first.paths,onPredictionReady:undefined}};
  await Promise.all([prepareQwenSuggestions(first,'0.28.6'),prepareQwenSuggestions(second,'0.30.2-preview.0')]);
  const files = [first,second].map(turn=>turn.paths.env.QWEN_CODE_SYSTEM_SETTINGS_PATH);
  assert.notEqual(...files);
  for (const file of files) {
    const policy = JSON.parse(await fs.readFile(file,'utf8'));
    assert.deepEqual(policy.tools,{approvalMode:'default'});
    assert.equal(policy.ui.theme,'light');
    assert.equal(policy.ui.enableSpeculation,false);
    assert.equal(policy.ui.enableCacheSharing,false);
    assert.equal(policy.ui.enableFollowupSuggestions,file===files[0]?undefined:false);
  }
  const result = effortDefaults(first.paths,'high');
  assert.equal(result.env.QWEN_CODE_SYSTEM_SETTINGS_PATH,files[0]);
  assert.deepEqual(JSON.parse(await fs.readFile(result.file,'utf8')),{tools:{sandbox:true},model:{reasoningEffort:'high'}});
  await Promise.all(first.cleanup.splice(0).map(remove=>remove()));
  for (const file of files) await assert.rejects(fs.access(file),{code:'ENOENT'});
  assert.equal(await fs.readFile(operator,'utf8'),original);
  assert.equal(await fs.readFile(defaults,'utf8'),'{"tools":{"sandbox":true}}');
  assert.equal(env.QWEN_CODE_SYSTEM_SETTINGS_PATH,operator);
});

test('project thread turns keep Qwen memory and suggestion side requests out of the delegated session only',async t=>{
  const base = await makeTurn(t);
  const original = base.paths.env, operator = original.QWEN_CODE_SYSTEM_SETTINGS_PATH;
  const settings = {ui:{enableFollowupSuggestions:false,theme:'light'},tools:{approvalMode:'default'},
    memory:{enableManagedAutoMemory:true,enableAutoSkill:false}};
  await fs.writeFile(operator,JSON.stringify(settings));
  for (const version of ['0.28.6','0.30.9','0.35.1','0.36.0']) {
    const thread = {...base,paths:{...base.paths,projectThreadTurn:true}};
    await prepareQwenSuggestions(thread,version);
    assert.equal(thread.paths.qwenPrediction,false);
    const overlay = JSON.parse(await fs.readFile(thread.paths.env.QWEN_CODE_SYSTEM_SETTINGS_PATH,'utf8'));
    assert.equal(overlay.ui.enableFollowupSuggestions,false);
    assert.equal(overlay.ui.theme,'light');
    assert.deepEqual(overlay.tools,settings.tools);
    assert.deepEqual(overlay.memory,{...settings.memory,enableManagedAutoMemory:false});
    const manual = {...base,paths:{...base.paths}};
    await prepareQwenSuggestions(manual,version);
    assert.equal(manual.paths.env,original);
  }
  assert.deepEqual(JSON.parse(await fs.readFile(operator,'utf8')),settings);
  for (const [version,extra] of [['0.35.1',{qwenSubscription:true}],['1.0.0-preview.2',{}],['0.99.0',{}]]) {
    const other = {...base,paths:{...base.paths,projectThreadTurn:true,...extra}};
    await prepareQwenSuggestions(other,version);
    assert.equal(other.paths.env,original);
  }
  await fs.writeFile(operator,'{"memory":[]}');
  const malformed = {...base,paths:{...base.paths,projectThreadTurn:true}};
  await prepareQwenSuggestions(malformed,'0.35.1');
  assert.equal(malformed.paths.env,original);
});

test('Qwen startup removes abandoned private settings in the locked profile only',async t=>{
  const turn = await makeTurn(t);
  const {paths,cwd} = turn;
  const original = paths.env;
  const data = path.join(cwd,'current');
  paths.providerDirectory = path.join(data,'provider-sessions');
  paths.projectThreadTurn = true;
  const directory = path.join(paths.providerDirectory,'run-settings');
  await cleanupQwenRunSettings(data,original);
  await assert.rejects(fs.access(directory),{code:'ENOENT'});
  const policy = '{"ui":{"enableFollowupSuggestions":false},"tools":{"label":"private"}}';
  const defaults = '{"model":{"label":"private"}}';
  await fs.writeFile(original.QWEN_CODE_SYSTEM_SETTINGS_PATH,policy);
  await fs.writeFile(original.QWEN_CODE_SYSTEM_DEFAULTS_PATH,defaults);
  await prepareQwenSuggestions(turn,'0.35.1');
  const overlay = paths.env.QWEN_CODE_SYSTEM_SETTINGS_PATH;
  assert.equal(path.dirname(overlay),directory);
  const effort = effortDefaults(paths,'high').file;
  const legacy = path.join(directory,randomUUID()+'.json');
  await fs.copyFile(overlay,legacy);
  const partial = path.join(directory,'cognix-qwen-'+randomUUID()+'.json');
  const pending = effort+'.'+randomUUID()+'.tmp';
  for (const file of [partial,pending]) await fs.writeFile(file,'{"private":');
  const sibling = path.join(cwd,'other','provider-sessions','run-settings',path.basename(overlay));
  await fs.mkdir(path.dirname(sibling),{recursive:true});
  await fs.copyFile(overlay,sibling);
  // An interrupted run never got to execute its normal finally callbacks.
  turn.cleanup.length = 0;
  await cleanupQwenRunSettings(data,original);
  await cleanupQwenRunSettings(data,original);
  for (const file of [overlay,effort,legacy,partial,pending]) await assert.rejects(fs.access(file),{code:'ENOENT'});
  assert.equal(JSON.parse(await fs.readFile(sibling,'utf8')).tools.label,'private');
  assert.equal(await fs.readFile(original.QWEN_CODE_SYSTEM_SETTINGS_PATH,'utf8'),policy);
  assert.equal(await fs.readFile(original.QWEN_CODE_SYSTEM_DEFAULTS_PATH,'utf8'),defaults);
});

test('Qwen startup preserves explicit settings, unknown names, directories and multiple links',async t=>{
  const {cwd} = await makeTurn(t);
  const dir = path.join(cwd,'provider-sessions','run-settings');
  const named = ()=>path.join(dir,randomUUID()+'.json');
  const policy = '{"ui":{"enableSpeculation":false,"enableCacheSharing":false}}';
  const env = {QWEN_CODE_SYSTEM_SETTINGS_PATH:named(),qwen_code_system_defaults_path:named()};
  const folder = named();
  await fs.mkdir(folder,{recursive:true});
  const linked = named();
  const keep = [...Object.values(env),linked,path.join(dir,'settings.json'),named()+'.bak',
    path.join(folder,'cognix-qwen-'+randomUUID()+'.json')];
  for (const file of keep) await fs.writeFile(file,policy);
  await fs.link(linked,path.join(cwd,'hard-link.json'));
  const unknown = named(), invalid = named();
  await fs.writeFile(unknown,'{"user":"private"}');
  await fs.writeFile(invalid,'{');
  await cleanupQwenRunSettings(cwd,env);
  for (const file of keep) assert.equal(await fs.readFile(file,'utf8'),policy);
  assert.equal(await fs.readFile(unknown,'utf8'),'{"user":"private"}');
  assert.equal(await fs.readFile(invalid,'utf8'),'{');
});

test('Qwen startup never follows a linked profile, provider directory or run-settings directory',async t=>{
  const {cwd} = await makeTurn(t);
  for (const segments of [[],['provider-sessions'],['provider-sessions','run-settings']]) {
    const data = path.join(cwd,'profile-'+segments.length);
    const target = path.join(cwd,'outside-'+segments.length);
    const link = path.join(data,...segments);
    const other = path.join(target,...['provider-sessions','run-settings'].slice(segments.length),
      'cognix-qwen-'+randomUUID()+'.json');
    await fs.mkdir(path.dirname(other),{recursive:true});
    await fs.mkdir(path.dirname(link),{recursive:true});
    await fs.writeFile(other,'outside');
    await fs.symlink(target,link,process.platform === 'win32' ? 'junction' : 'dir');
    await cleanupQwenRunSettings(data,{});
    assert.equal(await fs.readFile(other,'utf8'),'outside');
  }
});

test('Qwen skips unsupported transports, unknown releases, sensitive prompts, attachments and operator opt-outs',async t=>{
  const base = await makeTurn(t);
  for (const [request,paths,version='0.30.5'] of [
    [{approvalMode:undefined},{}],[{approvalMode:'default'},{}],[{approvalMode:'plan'},{}],
    [{},{ephemeral:true}],[{},{qwenSubscription:true}],[{},{interactiveApprovals:false}],
    [{}, {},'1.0.0-preview.2'],[{}, {},'0.99.1'],
    [{prompt:'/goal test'},{}],[{prompt:'hidden-secret'},{}],[{images:[{}]},{}],
  ]) {
    const turn = {...base,paths:{...base.paths,...paths},request:{...base.request,...request}};
    await prepareQwenSuggestions(turn,version);
    assert.equal(turn.paths.qwenPrediction,false);
    if (turn.paths.env !== base.paths.env) {
      const overlay = JSON.parse(await fs.readFile(turn.paths.env.QWEN_CODE_SYSTEM_SETTINGS_PATH,'utf8'));
      assert.equal(overlay.ui.enableFollowupSuggestions,false);
    }
  }
  const file = base.paths.env.QWEN_CODE_SYSTEM_SETTINGS_PATH;
  await fs.writeFile(file,'{"ui":{"enableFollowupSuggestions":false}}');
  await prepareQwenSuggestions(base,'0.30.5');
  assert.equal(base.paths.qwenPrediction,false);
  assert.equal(base.paths.env.QWEN_CODE_SYSTEM_SETTINGS_PATH,file);
});

test('Qwen leaves headless goals alone and safely keeps original settings on invalid or unwritable overrides',async t=>{
  const turn = await makeTurn(t);
  const {paths,request,cleanup} = turn, original = paths.env;
  await prepareQwenSuggestions({...turn,request:{...request,approvalMode:'auto',prompt:'/goal run'}},'0.30.5');
  assert.equal(paths.env,original);
  assert.equal(paths.qwenPrediction,false);
  const operator = original.QWEN_CODE_SYSTEM_SETTINGS_PATH;
  await fs.writeFile(operator,'{invalid');
  paths.qwenPrediction = true;
  await prepareQwenSuggestions(turn,'0.30.5');
  assert.equal(paths.env,original);
  assert.equal(paths.qwenPrediction,false);
  await fs.writeFile(operator,'{}');
  paths.providerDirectory = operator; // a file cannot contain run-settings
  paths.qwenPrediction = true;
  await prepareQwenSuggestions(turn,'0.30.5');
  assert.equal(paths.env,original);
  assert.equal(paths.qwenPrediction,false);
  assert.equal(cleanup.length,0);
});

function fakeQwen() {
  const scenario = process.env.SCENARIO;
  const send = frame => console.log(JSON.stringify({jsonrpc:'2.0',...frame}));
  const reply = (id,result)=>send({id,result});
  const hint = (value,sessionId='saved',promptId=sessionId+'########2')=>send({
    method:'qwen/notify/session/prompt-suggestion',params:{v:1,sessionId,promptId,
      ...(typeof value==='string' ? {suggestion:value} : {suggestion:'',suggestions:value})},
  });
  const delta = text => send({method:'session/update',params:{sessionId:'saved',
    update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    require('node:fs').appendFileSync('packets',line+'\n');
    const {id,method} = JSON.parse(line);
    if (method === 'initialize') reply(id,{protocolVersion:1,agentInfo:{name:'qwen-code'},agentCapabilities:{loadSession:true}});
    if (method === 'session/load') {
      hint('replayed');
      reply(id,{models:{currentModelId:'m',availableModels:[{modelId:'m',_meta:{authType:'openai'}}]},
        modes:{availableModes:[{id:'default'}]}});
    }
    if (method === 'session/set_mode') reply(id,{currentModeId:'default'});
    if (method !== 'session/prompt') return;
    hint('another','other');
    hint('stale','saved','wrong########3');
    if (scenario !== 'empty') delta('normal reply');
    if (scenario === 'early') hint('early suggestion');
    reply(id,{stopReason:scenario==='cancelled'?'cancelled':'end_turn'});
    delta('not a reply');
    if (scenario === 'exit') {process.exitCode=3;process.stdin.destroy();return;}
    if (scenario === 'request') return send({id:47,method:'session/request_permission',params:{sessionId:'saved'}});
    if (scenario === 'wait') return;
    setTimeout(()=>hint(scenario==='secret'?'hidden-secret':scenario==='command'?'/goal continue':['late suggestion','unused']),20);
  });
}

async function run(t,scenario) {
  const {paths,cwd,request} = await makeTurn(t);
  await fs.writeFile(path.join(cwd,'qwen-acp'),'('+fakeQwen.toString()+')()');
  const events = [];
  let sample,offeredAfter;
  paths.env.SCENARIO = scenario;
  paths.qwenPrediction = scenario !== 'off';
  paths.onPredictionReady = offer=>{
    offeredAfter=events.at(-1)?.type;
    sample=offer.sample();
    if (scenario === 'wait') offer.cancel();
  };
  const turn = launchQwenMediaTurn(paths,request,cwd,e=>events.push(e),[],async child=>child.kill());
  await turn.closed;
  const packets = (await fs.readFile(path.join(cwd,'packets'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(packets.map(p=>p.method),['initialize','session/load','session/set_mode','session/prompt']);
  assert.deepEqual(events.map(e=>e.type),scenario==='empty'?['session','error']:['session','delta',scenario==='cancelled'?'cancelled':'done']);
  if (scenario!=='empty') assert.equal(events[1].text,'normal reply');
  assert.equal(offeredAfter,['empty','off','cancelled'].includes(scenario)?undefined:'done');
  return sample;
}

test('Qwen buffers early hints and accepts late native notifications once, without polluting the reply or running tools',async t=>{
  assert.equal(await run(t,'early'),'early suggestion');
  assert.equal(await run(t,'late'),'late suggestion');
  for (const mode of ['secret','command','wait','request','exit']) assert.equal(await run(t,mode),null,mode);
  for (const mode of ['off','cancelled','empty']) assert.equal(await run(t,mode),undefined,mode);
});

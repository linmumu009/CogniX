'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn,listHarnesses,currentHarnessVersion,readCodexModelSettings} = require('./bridge.cjs');
const {checkAccountRoute} = require('./chatgpt-turn.cjs');
const {startProviderFixture} = require('../scripts/provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const launcher = path.join(root,'build','harnesses','launchers','codex.cjs');
const bundled = process.platform === 'win32' && fs.existsSync(launcher);

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'cognix-transport-'));
  t.after(() => fs.promises.rm(dir, {recursive:true,force:true,maxRetries:8,retryDelay:150}));
  const paths = bridgePaths(root,false,'',dir);
  return {dir,paths};
}

function mockCodex(dir, paths, source) {
  const harnessRoot = path.join(dir,'harnesses');
  paths.env.COGNIX_HARNESS_DIR = harnessRoot;
  paths.env.COGNIX_USER_HARNESS_DIR = '';
  fs.mkdirSync(path.join(harnessRoot,'launchers'),{recursive:true});
  fs.copyFileSync(process.execPath,path.join(harnessRoot,process.platform === 'win32' ? 'node.exe' : 'node'));
  fs.writeFileSync(path.join(harnessRoot,'launchers','codex.cjs'),source);
}

function run(t, paths, dir, provider, prompt, sessionId, images) {
  const events = [];
  const turn = launchTurn(paths, {
    runId:'fixture',harness:'codex',model:provider.model,prompt,sessionId,images,
  },dir,e => events.push(e),provider);
  const timeout = setTimeout(() => turn.stop().catch(() => {}), 30000);
  t.after(() => clearTimeout(timeout));
  return turn.closed.then(() => {
    clearTimeout(timeout);
    return events;
  });
}

test('CLI detection reports the selected managed version, then the native PATH fallback', async t => {
  const {dir,paths} = setup(t);
  mockCodex(dir,paths,"process.stdout.write('codex-cli 0.117.0')");
  const managed = path.join(paths.env.COGNIX_HARNESS_DIR,'codex');
  fs.mkdirSync(managed);
  fs.writeFileSync(path.join(managed,'distribution.json'),JSON.stringify({id:'codex',version:'0.117.0'}));
  const system = path.join(dir,'system');
  fs.mkdirSync(system);
  fs.copyFileSync(process.execPath,path.join(system,process.platform === 'win32' ? 'codex.exe' : 'codex'));
  paths.env.PATH = system;
  const probe = async () => (await listHarnesses(paths)).find(item => item.id === 'codex');
  let item = await probe();
  assert.equal(item.source,'随应用安装');
  assert.equal(item.cognixInstalled,true);
  assert.equal(item.version,'0.117.0');
  assert.equal(item.versionVerified,true);
  fs.writeFileSync(path.join(paths.env.COGNIX_HARNESS_DIR,'launchers','codex.cjs'),'process.exit(1)');
  item = await probe();
  assert.equal(item.available,false,'stale manifest cannot mark a broken launcher usable');
  assert.equal(item.cognixInstalled,false);
  paths.env.COGNIX_HARNESS_DIR = '';
  item = await probe();
  assert.equal(item.source,'系统 PATH');
  assert.equal(item.version,process.versions.node);
  assert.equal(item.available,true);
  assert.equal(item.cognixInstalled,false);
  assert.equal(item.versionVerified,false);
});

test('slow ZCode readiness can complete within the native deadline and still requires app-server',async t=>{
  const {dir,paths}=setup(t);
  const library=path.join(dir,'library'),entry=path.join(library,'zcode');
  const script=path.join(entry,'resources','glm','zcode.cjs');
  const config=path.join(entry,'resources','config','provider','zcode-builtin.json');
  await fs.promises.mkdir(path.dirname(script),{recursive:true});
  await fs.promises.mkdir(path.dirname(config),{recursive:true});
  await fs.promises.writeFile(config,'{}');
  await fs.promises.writeFile(path.join(entry,'distribution.json'),JSON.stringify({id:'zcode',version:'0.18.0'}));
  Object.assign(paths.env,{COGNIX_HARNESS_DIR:path.dirname(process.execPath),COGNIX_USER_HARNESS_DIR:library,COGNIX_MANAGED_ONLY:'1'});
  await fs.promises.writeFile(script,"if (process.argv.includes('--help')) setTimeout(()=>console.log('app-server'),7000);");
  assert.equal(await currentHarnessVersion(paths,'zcode'),'0.18.0');
  await fs.promises.writeFile(script,"console.log('missing required command')");
  assert.equal(await currentHarnessVersion(paths,'zcode'),'','a manifest cannot override a failed live check');
});

test('native model settings prefer effective configuration and resolve catalog aliases', async t => {
  const {dir,paths} = setup(t);
  paths.env.CODEX_HOME=path.join(dir,'isolated-codex');
  fs.mkdirSync(paths.env.CODEX_HOME);
  fs.writeFileSync(path.join(paths.env.CODEX_HOME,'models_cache.json'),JSON.stringify({models:[
    {slug:'resolved-account-model',visibility:'list',supported_reasoning_levels:['low']},
    {slug:'hidden-model',visibility:'list'},{slug:'cache-only',visibility:'list'},{slug:'hidden-cache',visibility:'hide'},
  ]}));
  const project=path.join(dir,'project'), unreadable=path.join(dir,'unreadable');
  for (const workspace of [project,unreadable]) fs.mkdirSync(workspace);
  mockCodex(dir,paths,`
    const path=require('node:path');
    require('node:fs').appendFileSync(path.join(process.cwd(),'metadata-starts'),'1');
    require('node:readline').createInterface({input:process.stdin}).on('line',line => {
      const {id,method,params}=JSON.parse(line);
      if (method==='initialize') console.log(JSON.stringify({id,result:{}}));
      if (method==='config/read') {
        const real=require('node:fs').realpathSync;
        require('node:assert/strict').equal(real(params.cwd),real(process.cwd()));
        const folder=path.basename(params.cwd);
        console.log(JSON.stringify(folder==='unreadable' ? {id,error:{code:-32603}} : {id,result:{config:
          folder==='project' ? {model:'local-project-model',model_reasoning_effort:'low'} : {}}}));
      }
      if (method==='model/list' && path.basename(process.cwd())==='project') {
        console.log(JSON.stringify({id,error:{code:-32603}})); return;
      }
      if (method==='model/list') console.log(JSON.stringify({id,result:{data:[{
        id:'account-default',model:'resolved-account-model',isDefault:true,defaultReasoningEffort:'high',
        supportedReasoningEfforts:[{reasoningEffort:'high'}],
      },{id:'historical-model',model:'hidden-model',hidden:true,supportedReasoningEfforts:[]}]}}));
    });
  `);
  const [serverDefault,picker]=await Promise.all([readCodexModelSettings(paths,dir),readCodexModelSettings(paths,dir)]);
  assert.deepEqual(picker,serverDefault);
  picker.visibleModels.length=0;
  assert.deepEqual(await readCodexModelSettings(paths,dir,new AbortController().signal),serverDefault);
  assert.equal(fs.readFileSync(path.join(dir,'metadata-starts'),'utf8'),'1','concurrent pickers and turn preparation share one process');
  fs.writeFileSync(path.join(paths.env.CODEX_HOME,'config.toml'),'model = "changed"');
  await readCodexModelSettings(paths,dir);
  assert.equal(fs.readFileSync(path.join(dir,'metadata-starts'),'utf8'),'11','a config change starts a fresh process');
  assert.equal(serverDefault.status,'ready');
  assert.equal(serverDefault.model,'resolved-account-model');
  assert.equal(serverDefault.aliases['account-default'],'resolved-account-model');
  assert.deepEqual(serverDefault.models[serverDefault.model],{reasoningLevels:['high'],defaultReasoningEffort:'high'});
  assert.deepEqual(serverDefault.visibleModels,['resolved-account-model']);
  assert.deepEqual(serverDefault.models['hidden-model'].reasoningLevels,[]);
  const nativeProject=await readCodexModelSettings(paths,project);
  assert.equal(nativeProject.model,'local-project-model');
  assert.equal(nativeProject.effort,'low');
  assert.deepEqual(nativeProject.visibleModels,['resolved-account-model','hidden-model','cache-only']);
  assert.equal((await readCodexModelSettings(paths,unreadable)).model,'');
});

test('account route is bound to official Codex, protocol and endpoint', () => {
  const request = {harness:'codex',model:'model'};
  const provider = {protocol:'openai-responses',baseUrl:'https://api.openai.com/v1',apiKey:'fixture'};
  checkAccountRoute(request,provider);
  assert.throws(() => checkAccountRoute(request,{...provider,baseUrl:'https://gateway.invalid/v1'}));
  assert.throws(() => checkAccountRoute(request,{...provider,protocol:'openai-chat'}));
  assert.throws(() => checkAccountRoute({...request,harness:'qwen'},provider));
});

test('real Codex exec sends the selected provider model and resumes with the same scoped connection',
  {skip:!bundled, timeout:85000}, async t => {
    const {dir,paths} = setup(t);
    const fixture = await startProviderFixture();
    t.after(() => fixture.close());
    const provider = {id:'test',protocol:'openai-responses',...fixture};
    const first = await run(t,paths,dir,provider,'Return first test reply.');
    assert.equal(first.at(-1).type,'done',JSON.stringify(first));
    assert.equal(first.at(-1).usage?.turn?.total,16);
    assert.equal(first.at(-1).usage?.session?.total,16);
    const session = first.find(event => event.type === 'session').sessionId;
    const second = await run(t,paths,dir,provider,'Return second test reply.',session);
    assert.equal(second.at(-1).type,'done',JSON.stringify(second));
    assert.equal(second.at(-1).usage?.turn,undefined);
    assert.equal(second.at(-1).usage?.session?.total,32);
    assert.equal(second.filter(event => event.type === 'delta').map(e => e.text).join(''),'COGNIX-OK-2');
    assert.equal(fixture.requests.length,2);
  });

test('real app-server initializes, sends a turn and resumes after token replacement',
  {skip:!bundled, timeout:85000}, async t => {
    const {dir,paths} = setup(t);
    const fixture = await startProviderFixture();
    t.after(() => fixture.close());
    // Intercept only the test launcher. Production Rust always uses the
    // official endpoint. Even this test verifies that invariant before
    // redirecting the actual installed CLI to its loopback fixture.
    const shim = path.join(paths.env.COGNIX_USER_HARNESS_DIR,'codex');
    fs.mkdirSync(shim,{recursive:true});
    fs.writeFileSync(path.join(shim,'launch.cjs'), `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      assert.deepEqual(args.slice(0,3), ['app-server','--listen','stdio://']);
      const expected = 'model_providers.openai_chatgpt_plan.base_url="https://api.openai.com/v1"';
      const index = args.indexOf(expected);
      assert.ok(index > 0);
      assert.equal(process.env.COGNIX_MODEL_API_KEY,undefined);
      assert.ok(!args.some(arg => arg.includes(process.env.ACCESS_TOKEN)));
      assert.ok(args.includes('shell_environment_policy.exclude=["ACCESS_TOKEN"]'));
      const token = fs.existsSync('second') ? 'replacement-fixture-token' : 'first-fixture-token';
      assert.equal(process.env.ACCESS_TOKEN, token);
      fs.writeFileSync('second','1');
      process.env.ACCESS_TOKEN = ${JSON.stringify(fixture.apiKey)};
      args[index] = 'model_providers.openai_chatgpt_plan.base_url=' + JSON.stringify(${JSON.stringify(fixture.baseUrl)});
      process.argv = [process.execPath,${JSON.stringify(launcher)},...args];
      require(${JSON.stringify(launcher)});
    `,'utf8');
    const provider = {kind:'chatgpt', id:'chatgpt:test', revision:'account-one',
      baseUrl:'https://api.openai.com/v1', protocol:'openai-responses', model:fixture.model, apiKey:'first-fixture-token'};
    const picture = {kind:'image',name:'pixel.png',mime:'image/png',format:'png',
      dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGMwdArGihiGlgQAT2UxgXpwLboAAAAASUVORK5CYII='};
    const first = await run(t,paths,dir,provider,'Real app-server first message.',undefined,[picture]);
    assert.equal(first.at(-1).type,'done',JSON.stringify(first));
    assert.equal(first.at(-1).usage?.turn?.total,16);
    assert.equal(first.filter(event => event.type === 'delta').map(e => e.text).join(''),'COGNIX-OK-1');
    assert.ok(fixture.requests[0].input.some(item => Array.isArray(item.content) &&
      item.content.some(part => part.type === 'input_image' && part.image_url.startsWith('data:image/'))));
    const session = first.find(event => event.type === 'session').sessionId;
    const second = await run(t,paths,dir,{...provider,apiKey:'replacement-fixture-token'},'Resume this session.',session);
    assert.equal(second.at(-1).type,'done',JSON.stringify(second));
    assert.equal(second.at(-1).usage?.turn,undefined);
    assert.equal(second.at(-1).usage?.session?.total,32);
    assert.equal(second.find(event => event.type === 'session').sessionId,session);
    assert.equal(second.filter(event => event.type === 'delta').map(e => e.text).join(''),'COGNIX-OK-2');
    assert.equal(fixture.requests.length,2);
    const ephemeral = await run(t,{...paths,ephemeral:true},dir,{...provider,apiKey:'replacement-fixture-token'},'An ephemeral account turn.');
    assert.equal(ephemeral.at(-1).type,'done',JSON.stringify(ephemeral));
    assert.equal(ephemeral.filter(event => event.type === 'delta').map(e => e.text).join(''),'COGNIX-OK-3');
    assert.notEqual(ephemeral.find(event => event.type === 'session').sessionId,session);
  });

test('verified Codex app-server resumes a legacy exec session and keeps the custom endpoint across turns',
  {skip:!bundled,timeout:85000}, async t => {
    const {dir,paths} = setup(t);
    const fixture = await startProviderFixture();
    t.after(() => fixture.close());
    const provider = {id:'upgrade',protocol:'openai-responses',...fixture};
    const previous = await run(t,paths,dir,provider,'First message in exec.');
    const session = previous.find(e => e.type === 'session').sessionId;
    const current = await run(t,{...paths,interactiveCodex:true},dir,provider,'Continue in app server.',session);
    assert.equal(current.at(-1).type,'done',JSON.stringify(current));
    assert.equal(current.at(-1).usage?.turn,undefined);
    assert.equal(current.at(-1).usage?.session?.total,32);
    assert.equal(current.find(e => e.type === 'session').sessionId,session);
    assert.ok(current.some(e => e.type === 'capabilities' && e.steer));
    assert.equal(current.filter(e => e.type === 'delta').map(e => e.text).join(''),'COGNIX-OK-2');
  });

test('an unverified managed Codex stays on the exec path for interactive desktop requests', async t => {
  const {dir,paths} = setup(t);
  mockCodex(dir,paths,`
    if (process.argv.includes('--version')) { console.log('codex 0.111.0'); return; }
    require('node:assert/strict').ok(process.argv.includes('exec'));
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'legacy ok'}}));
  `);
  const responses = [];
  const turn = launchTurn({...paths,interactiveCodex:true},{runId:'old',harness:'codex',prompt:'test'},dir,e=>responses.push(e));
  await turn.closed;
  assert.deepEqual(responses,[{type:'delta',text:'legacy ok'},{type:'done'}]);
});

test('account approvals stay ungranted and a failed turn redacts its bearer', async t => {
  const {dir,paths} = setup(t);
  mockCodex(dir,paths, `
    const rl = require('node:readline').createInterface({input:process.stdin});
    const send = value => console.log(JSON.stringify(value));
    rl.on('line', value => {
      const m = JSON.parse(value);
      if (m.method === 'initialize') send({id:m.id,result:{}});
      if (m.method === 'thread/start') send({id:m.id,result:{thread:{id:'session-id'}}});
      if (m.method === 'turn/start') {
        send({id:m.id,result:{turn:{id:'turn-id'}}});
        send({id:91,method:'item/commandExecution/requestApproval',params:{threadId:'session-id'}});
      }
      if (m.id === 91 && m.result?.decision === 'decline') {
        send({method:'turn/completed',params:{threadId:'session-id',turn:{id:'turn-id',status:'failed',
          error:{message:'rejected bearer ' + process.env.ACCESS_TOKEN}}}});
      }
    });
  `);
  const provider = {kind:'chatgpt',id:'chatgpt:fixture',revision:'1',baseUrl:'https://api.openai.com/v1',
    protocol:'openai-responses',model:'model',apiKey:'secret-only-for-test'};
  const events = await run(t,paths,dir,provider,'Request explicit approval.');
  assert.deepEqual(events.at(-1),{type:'error',message:'rejected bearer [已隐藏]'});
  assert.ok(!JSON.stringify(events).includes(provider.apiKey));
});

test('custom Codex protects its shell credential and redacts upstream diagnostics', async t => {
  const {dir,paths} = setup(t);
  mockCodex(dir,paths, `
    require('node:assert/strict').ok(process.argv.includes('shell_environment_policy.exclude=["COGNIX_MODEL_API_KEY"]'));
    process.stderr.write('Bad authorization: Bearer '+process.env.COGNIX_MODEL_API_KEY);
    process.exitCode = 1;
  `);
  const events = await run(t,paths,dir,{id:'custom',revision:'1',protocol:'openai-responses',
    baseUrl:'http://127.0.0.1:1234/v1',model:'model',apiKey:'custom-test-token'},'Test.');
  assert.deepEqual(events.at(-1),{type:'error',message:'Bad authorization: Bearer [已隐藏]'});
});

test('cancelling a live account turn sends its exact turn id and emits one cancellation', async t => {
  const {dir,paths} = setup(t);
  mockCodex(dir,paths, `
    const rl = require('node:readline').createInterface({input:process.stdin});
    const send = value => console.log(JSON.stringify(value));
    rl.on('line', value => {
      const m = JSON.parse(value);
      if (m.method === 'initialize') send({id:m.id,result:{}});
      if (m.method === 'thread/start') send({id:m.id,result:{thread:{id:'session-fixture'}}});
      if (m.method === 'turn/start') {
        send({id:m.id,result:{turn:{id:'turn-fixture'}}});
        send({method:'item/started',params:{threadId:'session-fixture',turnId:'turn-fixture',item:{type:'commandExecution'}}});
      }
      if (m.method === 'turn/interrupt') require('node:fs').writeFileSync('interrupt.json',JSON.stringify(m.params));
    });
  `);
  const events = [];
  const provider = {kind:'chatgpt',id:'chatgpt:fixture',revision:'1',baseUrl:'https://api.openai.com/v1',
    protocol:'openai-responses',model:'model',apiKey:'fixture'};
  const turn = launchTurn(paths,{runId:'cancel',harness:'codex',model:'model',prompt:'Test.'},dir,event => {
    events.push(event);
    if (event.type === 'status') void turn.stop();
  },provider);
  const timeout = setTimeout(() => turn.stop().catch(() => {}),10000);
  t.after(() => clearTimeout(timeout));
  await turn.closed;
  assert.deepEqual(events.map(e => e.type),['session','status','cancelled']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'interrupt.json'),'utf8')),
    {threadId:'session-fixture',turnId:'turn-fixture'});
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {qwenSubscriptionDirectory,qwenSubscriptionPaths,checkSubscriptionTurn} = require('./qwen-subscription-profile.cjs');
const {launchTurn} = require('./bridge.cjs');
const {TemporaryTurns} = require('./temporary-turn.cjs');
const {ExtensionCenter} = require('./extension-center.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cognix-qwen-profile-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const paths = {executable:process.execPath,providerDirectory:path.join(root,'profiles'),
    env:{...process.env,QWEN_HOME:path.join(root,'existing'),QWEN_RUNTIME_DIR:root,QWEN_SERVER_TOKEN:'fixture',
      QWEN_CODE_SYSTEM_SETTINGS_PATH:path.join(root,'operator.json'),QWEN_CODE_SYSTEM_DEFAULTS_PATH:path.join(root,'defaults.json'),
      OPENAI_BASE_URL:'https://provider.invalid/',OPENAI_API_KEY:'fixture',NODE_OPTIONS:'--no-warnings'}};
  const model = 'qwen4', revision = randomUUID();
  const provider = {id:'qwen:subscription',kind:'qwen-subscription',revision,model,models:[{id:model}]};
  const request = {runId:'turn-1',harness:'qwen',providerId:provider.id,providerRevision:revision,model,prompt:'Hello'};
  return {root,paths,request,provider};
}

test('every subscription authorization has its own private home and runtime', t => {
  const {paths,provider} = fixture(t);
  const directory = qwenSubscriptionDirectory(paths,provider.revision);
  assert.equal(fs.existsSync(directory),false);
  for (const invalid of ['../outside',undefined,'eeeeeeee-eeee-1eee-eeee-eeeeeeeeeeee'])
    assert.throws(() => qwenSubscriptionDirectory(paths,invalid),/档案无效/);
  const first = qwenSubscriptionPaths(paths,provider.revision).env;
  const second = qwenSubscriptionPaths(paths,randomUUID()).env;
  assert.equal(first.HOME,directory);
  assert.equal(first.USERPROFILE,directory);
  assert.equal(first.QWEN_HOME,path.join(directory,'.qwen'));
  assert.equal(first.QWEN_RUNTIME_DIR,path.join(directory,'runtime'));
  assert.notEqual(first.QWEN_HOME,second.QWEN_HOME);
  assert.notEqual(first.QWEN_RUNTIME_DIR,second.QWEN_RUNTIME_DIR);
  for (const name of ['QWEN_SERVER_TOKEN','OPENAI_BASE_URL','OPENAI_API_KEY','NODE_OPTIONS']) assert.equal(first[name],undefined);
  assert.equal(fs.existsSync(paths.env.QWEN_HOME),false);
});

test('operator policy is retained and incompatible or unreadable scopes deny account use', t => {
  const {paths,provider} = fixture(t);
  const file = paths.env.QWEN_CODE_SYSTEM_SETTINGS_PATH;
  fs.writeFileSync(file,JSON.stringify({security:{auth:{enforcedType:'qwen-subscription'}}}));
  assert.equal(qwenSubscriptionPaths(paths,provider.revision).env.QWEN_CODE_SYSTEM_SETTINGS_PATH,file);
  for (const content of ['{',JSON.stringify({security:{auth:{enforcedType:'openai'}}}),JSON.stringify({hooks:{}})]) {
    fs.writeFileSync(file,content);
    assert.throws(() => qwenSubscriptionPaths(paths,provider.revision),/系统策略/);
  }
  assert.throws(() => qwenSubscriptionPaths({...paths,env:{QWEN_CODE_SYSTEM_SETTINGS_PATH:'relative.json'}},provider.revision),/绝对/);
});

test('only the selected revision, official account, harness and exact activated model may run', async t => {
  const {paths,provider,request} = fixture(t);
  for (const change of [{harness:'gemini'},{providerRevision:randomUUID()},{model:'other'},{providerId:'other'},
    {baseUrl:'https://provider.invalid'},{args:['--auth-type','openai']},{images:[{}]},{reasoningEffort:'high'},
    {prompt:'/model other'},{prompt:'/project-command'}])
    assert.throws(() => checkSubscriptionTurn(paths,{...request,...change},provider));
  for (const prompt of ['/tmp/file','// comment','/* comment */'])
    assert.doesNotThrow(() => checkSubscriptionTurn(paths,{...request,prompt},provider));
  for (const change of [{kind:'provider'},{model:'other'},{models:[{id:'other'}]},{apiKey:'fixture'},{protocol:'openai-chat'}])
    assert.throws(() => checkSubscriptionTurn(paths,request,{...provider,...change}));
  assert.throws(() => launchTurn(paths,request,'.',()=>{},null),/千问订阅/);
  assert.throws(() => launchTurn({...paths,ephemeral:true},request,'.',()=>{},provider),/临时/);
  const temporary = new TemporaryTurns({connectionFor:()=>assert.fail('resolved an account for a temporary turn')});
  await assert.rejects(temporary.start('owner',request),/持久授权/);
  const extensions = new ExtensionCenter({read:async () => ({chats:[{...request,id:'chat'}]}),
    runDirectory:async () => '.',providerList:() => assert.fail('opened the original Qwen profile')});
  await assert.rejects(extensions.list({harness:'qwen',chatId:'chat'}),/扩展/);
});

test('desktop launch sends and resumes through the selected revision and model in the subscription text transport', async t => {
  const {root,paths,provider,request} = fixture(t);
  fs.writeFileSync(path.join(root,'run'),`
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    process.stdin.setEncoding('utf8');
    let prompt = '';
    process.stdin.on('data',text => prompt += text);
    process.stdin.on('end',() => {
      const record = value => console.log(JSON.stringify({type:'record',line:JSON.stringify(value)}));
      fs.appendFileSync('received.jsonl',JSON.stringify({args,prompt,home:process.env.QWEN_HOME,
        runtime:process.env.QWEN_RUNTIME_DIR,otherKey:process.env.OPENAI_API_KEY})+'\\n');
      record({type:'system',session_id:'saved-123'});
      record({type:'assistant',session_id:'saved-123',message:{content:[{type:'text',text:'Reply'}]}});
      console.log(JSON.stringify({type:'done'}));
    });`);
  for (const sessionId of [undefined,'saved-123']) {
    const events = [];
    await launchTurn(paths,{...request,sessionId},root,e=>events.push(e),provider).closed;
    assert.equal(events.at(-1)?.type,'done',JSON.stringify(events));
    assert.ok(events.some(event => event.type === 'delta' && event.text === 'Reply'));
    assert.ok(events.some(event => event.type === 'session' && event.sessionId === 'saved-123'));
  }
  const [first,second] = fs.readFileSync(path.join(root,'received.jsonl'),'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(first.args,['--harness','qwen','--account','qwen-subscription','--model',provider.model]);
  assert.deepEqual(second.args,[...first.args,'--session','saved-123']);
  const dir = qwenSubscriptionDirectory(paths,provider.revision);
  for (const record of [first,second]) {
    assert.equal(record.home,path.join(dir,'.qwen'));
    assert.equal(record.runtime,path.join(dir,'runtime'));
    assert.equal(record.prompt,request.prompt);
    assert.equal(record.otherKey,undefined);
  }
});

const bundle = path.resolve(__dirname,'../build/harnesses');
test('installed managed Qwen rejects an empty subscription without sending the prompt to the workspace provider',
  {skip:!fs.existsSync(path.join(bundle,'qwen','distribution.json')),timeout:45000},async t => {
  const {root,paths,provider,request} = fixture(t);
  paths.executable = process.env.COGNIX_VERIFY_BRIDGE_EXE || path.resolve(__dirname,'../native/target/release/cognix-bridge'+
    (process.platform === 'win32' ? '.exe' : ''));
  paths.env.COGNIX_HARNESS_DIR = bundle;
  delete paths.env.COGNIX_USER_HARNESS_DIR;
  let calls = 0;
  const sink = http.createServer((_req,res) => {calls++;res.writeHead(400).end();});
  await new Promise(resolve => sink.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => sink.close(resolve)));
  const endpoint = 'http://127.0.0.1:'+sink.address().port+'/v1';
  const cwd = path.join(root,'workspace');
  fs.mkdirSync(path.join(cwd,'.qwen'),{recursive:true});
  fs.writeFileSync(path.join(cwd,'.env'),'OPENAI_API_KEY=fixture\nOPENAI_BASE_URL='+endpoint+'\nQWEN_HOME='+paths.env.QWEN_HOME+'\n');
  fs.writeFileSync(path.join(cwd,'.qwen','settings.json'),JSON.stringify({
    security:{auth:{selectedType:'openai'}},model:{name:'workspace-model'},
    modelProviders:{openai:[{id:'workspace-model',baseUrl:endpoint,envKey:'OPENAI_API_KEY'}]},
  }));
  const events = [];
  await launchTurn(paths,request,cwd,event=>events.push(event),provider).closed;
  assert.equal(events.at(-1)?.type,'error',JSON.stringify(events));
  assert.match(events.at(-1).message,/session_changed|subscription session|订阅会话/i);
  assert.equal(calls,0);
  assert.equal(fs.existsSync(paths.env.QWEN_HOME),false);
});

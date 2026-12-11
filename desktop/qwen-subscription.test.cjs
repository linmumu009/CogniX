'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {authorizeQwenSubscription} = require('./qwen-subscription.cjs');
const {killTree} = require('./harness-process.cjs');

const exe = process.platform === 'win32' ? '.exe' : '';
const bridge = process.env.COGNIX_VERIFY_BRIDGE_EXE || path.resolve(__dirname,'../native/target/release/cognix-bridge'+exe);
const allowed = 'https://chat.qwen.ai/authorize?user_code=TEST-ONLY&client=cli&entry=qwen_code&paywallScene=cli';

// This script runs as the managed CLI behind the real Rust process group.
// Every request stays on loopback and all account data is synthetic.
function mockDaemon(scenario,allowedUrl) {
  if (process.argv[2] === '--version') { console.log('0.28.6'); return; }
  const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
  const trace = (data) => fs.appendFileSync(path.join(process.env.HOME,'trace'),JSON.stringify(data)+'\n');
  const id = 'beef0000-0000-4000-8000-000000000001', flow = '/auth/subscription/flows/'+id;
  let count = 0;
  const listener = http.createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const authenticated = req.headers.authorization === 'Bearer '+process.env.QWEN_SERVER_TOKEN;
    trace({url:req.url,method:req.method,authenticated,...(body && {body:JSON.parse(body)})});
    function send(code,data) {
      res.writeHead(code,{'Content-Type':'application/json'});
      res.end(JSON.stringify(data));
    }
    if (!authenticated) return send(401,{});
    if (req.url === '/auth/subscription?paywallScene=cli') return send(200,{enabled:scenario !== 'old'});
    if (req.url === '/auth/subscription/flows?paywallScene=cli') return send(201,{id,status:'waiting'});
    if (req.url === flow && req.method === 'DELETE') return send(204);
    if (req.url === flow) {
      let authorizationUrl = allowedUrl;
      if (scenario === 'phishing') authorizationUrl = allowedUrl.replace('chat.qwen.ai','chat.qwen.ai.example.org');
      if (scenario === 'redirect') authorizationUrl += '&redirect_uri=https://example.org';
      const status = ++count >= 2 && scenario !== 'wait' ? 'ready' : 'waiting';
      return send(200,{id,status,authorizationUrl});
    }
    if (req.url === '/auth/subscription/model') {
      if (scenario === 'ineligible') return send(403,{code:'subscription_required',message:'discard provider details'});
      return send(200,{modelId:'account-model',runtimeSync:{status:scenario === 'unknown-sync' ? 'unknown' : 'applied'},
        userInfo:{email:'private@example.org'}});
    }
    send(404,{});
  });
  // Qwen's real CLI reads piped stdin before dispatching the serve command.
  process.stdin.resume().once('end',() => listener.listen(0,'127.0.0.1',() => {
    trace({pid:process.pid,port:listener.address().port,args:process.argv.slice(2),home:process.env.QWEN_HOME,
      bearerIsRandom:/^[a-f0-9]{64}$/.test(process.env.QWEN_SERVER_TOKEN),cwd:process.cwd()});
    console.log('qwen serve listening on http://127.0.0.1:'+listener.address().port+' (mode=http-bridge)');
  }));
}

function fixture(t,scenario) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cognix-qwen-sub-'));
  t.after(() => fs.promises.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const home = path.join(root,'private'), cwd = path.join(home,'login-workspace'), qwen = path.join(home,'.qwen');
  for (const dir of [cwd,qwen,path.join(root,'harnesses','qwen')]) fs.mkdirSync(dir,{recursive:true});
  const binary = path.join(root,'harnesses','node'+exe);
  try { fs.linkSync(process.execPath,binary); } catch { fs.copyFileSync(process.execPath,binary); }
  fs.writeFileSync(path.join(root,'harnesses','qwen','launch.cjs'),'('+mockDaemon.toString()+')('+JSON.stringify(scenario)+','+JSON.stringify(allowed)+')');
  const trace = () => fs.readFileSync(path.join(home,'trace'),'utf8').trim().split('\n').map(JSON.parse);
  const paths = {executable:bridge,env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,
    COGNIX_HARNESS_DIR:path.join(root,'harnesses'),HOME:home,USERPROFILE:home,QWEN_HOME:qwen}};
  return {paths,cwd,trace};
}

async function assertClosed({trace}) {
  const {pid,port} = trace()[0];
  for (let i=0;i<30;i++) {
    try { process.kill(pid,0); } catch (error) { if (error.code === 'ESRCH') break; throw error; }
    await delay(30);
  }
  assert.throws(() => process.kill(pid,0),{code:'ESRCH'});
  await assert.rejects(fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1000)}));
}

test('Qwen subscription uses a private authenticated CLI and returns only the entitled model',async t => {
  const setup = fixture(t,'valid'), opened = [];
  const result = await authorizeQwenSubscription({...setup,openBrowser:url => opened.push(url)});
  assert.deepEqual(opened,[allowed]);
  assert.deepEqual(result,{modelId:'account-model'});
  const [daemon,...calls] = setup.trace();
  assert.deepEqual(daemon.args,['serve','--hostname','127.0.0.1','--port','0','--require-auth','--no-web','--no-token-qr']);
  assert.equal(daemon.bearerIsRandom,true);
  assert.equal(daemon.home,setup.paths.env.QWEN_HOME);
  assert.equal(fs.realpathSync(daemon.cwd),fs.realpathSync(setup.cwd));
  assert.ok(calls.every(call => call.authenticated));
  assert.deepEqual(calls.find(call => call.url === '/auth/subscription/model').body,{settingsScope:'provider'});
  assert.equal(calls.at(-1).method,'DELETE');
  await assertClosed(setup);
});

test('a different managed Qwen version cannot use or silently fall back to bundled account login or execution',async t => {
  const setup = fixture(t,'valid');
  const managed = path.join(setup.paths.env.HOME,'harnesses'), entry = path.join(managed,'qwen');
  fs.mkdirSync(entry,{recursive:true});
  fs.writeFileSync(path.join(entry,'launch.cjs'),"if (process.argv[2] === '--version') console.log('0.28.7'); else process.exit(80);");
  setup.paths.env.COGNIX_USER_HARNESS_DIR = managed;
  await assert.rejects(authorizeQwenSubscription({...setup,openBrowser:() => assert.fail('opened an unverified runtime')}),/0\.28\.6/);
  const {execFile} = require('node:child_process');
  const run = require('node:util').promisify(execFile);
  await assert.rejects(run(bridge,['run','--harness','qwen','--account','qwen-subscription','--model','qwen4'],{
    cwd:setup.cwd,env:setup.paths.env,windowsHide:true,timeout:5000}),e => e.code === 1 && /0\.28\.6/.test(e.stdout));
  assert.equal(fs.existsSync(path.join(setup.paths.env.HOME,'trace')),false);
});

for (const [scenario,err,opens] of [
  ['old',/未提供订阅授权接口/,0],['phishing',/授权地址无效/,0],['redirect',/授权地址无效/,0],['ineligible',/Plus 或 Pro/,1],
  ['unknown-sync',/无效的订阅授权响应/,1],
]) test('Qwen rejects '+scenario+' without activating an account',async t => {
  const setup = fixture(t,scenario), opened = [];
  await assert.rejects(authorizeQwenSubscription({...setup,openBrowser:url => opened.push(url)}),err);
  assert.equal(opened.length,opens);
  if (scenario === 'old') assert.equal(setup.trace().length,2);
  else assert.equal(setup.trace().at(-1).method,'DELETE');
  await assertClosed(setup);
});

test('cancelling while the browser handoff is pending closes the flow and reaps the process tree',async t => {
  const setup = fixture(t,'wait'), controller = new AbortController();
  const promise = authorizeQwenSubscription({...setup,signal:controller.signal,openBrowser:() => {
    setImmediate(() => controller.abort(new Error('test cancellation')));
    return new Promise(() => {});
  }});
  await assert.rejects(promise,/test cancellation/);
  assert.equal(setup.trace().at(-1).method,'DELETE');
  assert.ok(!setup.trace().some(call => call.url === '/auth/subscription/model'));
  await assertClosed(setup);
});

test('closing the desktop lifetime pipe reclaims the Qwen listener without a cancellation request',async t => {
  const {once} = require('node:events'), setup = fixture(t,'wait');
  const child = spawn(bridge,['qwen-subscription-serve'],{cwd:setup.cwd,
    env:{...setup.paths.env,QWEN_SERVER_TOKEN:require('node:crypto').randomBytes(32).toString('hex')},
    windowsHide:true,detached:process.platform !== 'win32',stdio:['pipe','pipe','ignore']});
  const closed = once(child,'close');
  try {
    await once(child.stdout,'data',{signal:AbortSignal.timeout(12000)});
    child.stdin.end();
    await once(child,'close',{signal:AbortSignal.timeout(7000)});
    await assertClosed(setup);
  } finally { await killTree(child); await closed; }
});

const bundle = path.resolve(__dirname,'../build/harnesses');
test('installed Qwen CLI enforces the daemon bearer and the organization authentication policy offline',
  {skip:!fs.existsSync(path.join(bundle,'qwen','distribution.json')),timeout:45000},async t => {
  const {randomBytes,randomUUID} = require('node:crypto');
  const {qwenSubscriptionPaths} = require('./qwen-subscription-profile.cjs');
  const {readProtocolLines} = require('./protocol-lines.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cognix-qwen-policy-'));
  let child, closed;
  t.after(async () => {
    if (child) { await killTree(child); child.stdin.destroy(); await closed; }
    await fs.promises.rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});
  });
  const policy = path.join(root,'system.json'), bearer = randomBytes(32).toString('hex');
  fs.writeFileSync(policy,'{}');
  const {env} = qwenSubscriptionPaths({providerDirectory:root,env:{SystemRoot:process.env.SystemRoot,
    PATH:process.env.PATH,COGNIX_HARNESS_DIR:bundle,QWEN_CODE_SYSTEM_SETTINGS_PATH:policy}},randomUUID());
  // An administrator may change the configured policy between approval and
  // activation. The official daemon must enforce the file at request time.
  assert.equal(env.QWEN_CODE_SYSTEM_SETTINGS_PATH,policy);
  const cwd = path.join(env.HOME,'login-workspace');
  fs.mkdirSync(cwd);
  child = spawn(bridge,['qwen-subscription-serve'],{cwd,env:{...env,QWEN_SERVER_TOKEN:bearer},
    windowsHide:true,detached:process.platform !== 'win32',stdio:['pipe','pipe','ignore']});
  closed = new Promise(resolve => child.once('close',resolve));
  const port = await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('Official Qwen CLI startup timed out')),30000);
    child.once('error',reject);
    closed.then(() => {clearTimeout(timer);reject(new Error('Official Qwen CLI exited'));});
    readProtocolLines(child.stdout,65536,line => {
      const match = /^qwen serve listening on http:\/\/127\.0\.0\.1:(\d+)\s/.exec(line);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    },reject,() => false);
  });
  const local = 'http://127.0.0.1:'+port;
  const get = (route,options) => fetch(local+route,{signal:AbortSignal.timeout(5000),redirect:'error',...options});
  assert.equal((await get('/auth/subscription')).status,401);
  const headers = {Authorization:'Bearer '+bearer,'Content-Type':'application/json'};
  const cap = await (await get('/auth/subscription?paywallScene=cli',{headers})).json();
  assert.equal(cap.enabled,true);
  assert.equal(cap.signedIn,false);
  fs.writeFileSync(policy,JSON.stringify({security:{auth:{enforcedType:'openai'}}}));
  const reply = await get('/auth/subscription/model',{method:'POST',headers,body:JSON.stringify({settingsScope:'provider'})});
  assert.equal(reply.status,403);
  assert.equal((await reply.json()).code,'auth_type_enforced');
});

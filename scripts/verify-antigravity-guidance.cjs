'use strict';

// Pass managed CLI library roots containing antigravity/distribution.json.
// Use the real ACP server with an isolated, local Gemini fixture. The Rust
// launcher deliberately strips provider environment variables in production.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const {adapters} = require('../desktop/harness-adapters.cjs');

async function verify(library) {
  const dir = path.resolve(library,'antigravity');
  const {version} = JSON.parse(await fs.readFile(path.join(dir,'distribution.json'),'utf8'));
  const exe = path.join(dir,process.platform === 'win32' ? 'antigravity.exe' : 'antigravity');
  await fs.access(exe);
  const home = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cx-agy-'));
  const cwd = path.join(home,'workspace'), config = path.join(home,'.gemini','antigravity-cli');
  const env = {AGY_CLI_FORCE_FILE_TOKEN_STORAGE:'1',AGY_CLI_DISABLE_AUTO_UPDATE:'true',
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost',
    LANG:'en_US.UTF-8',TEST_AGY:exe};
  for (const key of ['SystemRoot','PATH','WINDIR','PATHEXT','ComSpec']) if (process.env[key]) env[key] = process.env[key];
  for (const key of ['HOME','USERPROFILE','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA',
    'XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME']) env[key] = home;
  const paths = {executable:process.execPath,env,harnessVersion:version,interactiveApprovals:true};
  const requests = [];
  const request = {harness:'antigravity',prompt:'offline',approvalMode:'ask'};
  let turn,delivery,text,ready;
  const gateway = http.createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString());
    // Ignore automatic title generation and other non-agent calls.
    const main = input.tools?.length && JSON.stringify(input.contents).includes(request.prompt);
    const index = main ? requests.push(input.contents) : 0;
    const event = (part,final) => 'data: '+JSON.stringify({
      candidates:[{content:{role:'model',parts:[part]},index:0,...(final && {finishReason:'STOP'})}],
      // Exercise both a reported total and a model returning no usage.
      ...(final && !request.sessionId && {usageMetadata:{promptTokenCount:5,candidatesTokenCount:3,totalTokenCount:8}}),
    })+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    if (index === 1) {
      res.write(event({text:'local thought',thought:true},false));
      // Hold generation open to observe whether the CLI acknowledges before
      // receiving the original answer. No account or real model is involved.
      // The first stdout notification and the loopback request use
      // different transports, so either can reach us first.
      const timer = setTimeout(ready.resolve,4000);
      delivery = ready.promise.then(()=>turn.control({type:'steer',text})).then(()=>'accepted',e=>e.message);
      await delivery;
      clearTimeout(timer);
    }
    res.end(event({text:'reply-'+index},true));
  });
  async function run() {
    const events = [];
    ready = Promise.withResolvers();
    turn = adapters.antigravity.start({paths,request,cwd,emit:event=>{
      events.push(event);
      if (event.steer) ready.resolve();
    },blocks:[]});
    const timer = setTimeout(()=>void turn.stop(),45000);
    try {await turn.closed;} finally {clearTimeout(timer);}
    return events;
  }
  try {
    await fs.mkdir(cwd);
    // Map just the bridge's antigravity-acp entry point to the actual CLI.
    await fs.writeFile(path.join(cwd,'antigravity-acp'),
      "require('node:child_process').spawn(process.env.TEST_AGY,['acp','--disable-telemetry'],"+
      "{stdio:'inherit',windowsHide:true}).on('exit',code=>process.exitCode=code??1);");
    const empty = await run();
    assert.equal(empty.at(-1)?.type,'error');
    assert.match(empty.at(-1).message,/登录|Authentication required/);
    assert.ok(!empty.some(e=>e.steer));
    console.log('PASS Antigravity',version,'no steering before authentication');
    gateway.listen(0,'127.0.0.1');
    await once(gateway,'listening');
    await fs.mkdir(config,{recursive:true});
    await fs.writeFile(path.join(config,'settings.json'),JSON.stringify({modelProvider:'gemini'}));
    env.GOOGLE_GEMINI_BASE_URL = 'http://127.0.0.1:'+gateway.address().port;
    env.GEMINI_API_KEY = 'isolated-local-fixture';
    for (const phase of ['new','resumed']) {
      requests.length = 0;
      delivery = undefined;
      request.prompt = 'initial-'+randomUUID();
      text = 'steer-'+randomUUID();
      const events = await run();
      assert.equal(events.at(-1)?.type,'done',JSON.stringify(events.at(-1)));
      assert.equal(await delivery,'accepted');
      const sessions = events.filter(e=>e.type==='session');
      assert.equal(sessions.length,1);
      if (phase==='new') request.sessionId = sessions[0].sessionId;
      else assert.equal(sessions[0].sessionId,request.sessionId);
      assert.equal(events.filter(e=>e.type==='done').length,1);
      assert.match(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),/reply-1\s+reply-2/);
      assert.equal(requests.length,2);
      assert.equal(JSON.stringify(requests[0]).includes(text),false);
      assert.equal(JSON.stringify(requests[1]).split(text).length,2);
      assert.equal(requests[1].at(-1).role,'user');
      assert.ok(JSON.stringify(requests[1].at(-1)).includes(text));
      assert.ok(requests[1].some(item=>item.role==='model' && JSON.stringify(item).includes('reply-1')));
      console.log('PASS Antigravity',version,phase,'one in-flight handoff, two ordered outputs, one completion');
    }
  } finally {
    gateway.closeAllConnections();
    gateway.close();
    await fs.rm(home,{recursive:true,force:true,maxRetries:4});
  }
}

async function main() {
  if (process.argv.length < 3) throw new Error('Expected at least one managed CLI library path.');
  for (const library of process.argv.slice(2)) await verify(library);
}
main().catch(error=>{console.error(error);process.exitCode=1;});

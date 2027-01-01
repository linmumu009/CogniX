'use strict';

// node scripts/verify-managed-api.cjs <managed CLI library> [<library> ...]
// Exercise real managed binaries through the production bridge, without a paid account.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture,switchedApiProvider} = require('./provider-fixture.cjs');

async function verify(library,harness,protocol,version) {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cx-api-'));
  const cwd = path.join(dir,'work');
  const paths = bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(path|windir|systemroot|comspec|pathext|programfiles|lang|systemdrive|os)$/i.test(key)));
  for (const key of ['HOME','USERPROFILE','TEMP','TMP','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) env[key]=dir;
  paths.env = {...env,COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:library,
    COGNIX_HARNESS_DIR:path.dirname(process.execPath),COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),
    NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};
  paths.interactiveApprovals = true;
  const agyChat=harness==='antigravity' && protocol==='openai-chat';
  const model = agyChat ? 'qwen4-max' : harness === 'antigravity' ? 'gemini-3.1-pro-preview' :
    harness === 'zcode' && protocol === 'openai-responses' ? 'gpt-5.4' : 'deepseek-v4-flash';
  const response = '## Heading\n\n**first**\n\n- next\n- last\n\nComplete.';
  let events, streamed;
  const marker=randomUUID(), file=path.join(cwd,'marker.txt');
  const readMarker=input=>input.tools?.some(t=>t.function?.name==='read_file') &&
    input.messages.some(m=>m.role==='user' && JSON.stringify(m).includes('hello-741')) &&
    !input.messages.some(m=>m.role==='tool') && {name:'read_file',args:{Path:file}};
  const gateway = await startProviderFixture(protocol,undefined,undefined,response,{id:model},agyChat ? readMarker : undefined,async () => {
    for (let i=0;i<60;i++) {
      if (events.some(e=>['previewDelta','delta'].includes(e.type) && e.text)) {streamed = true;break;}
      await new Promise(resolve=>setTimeout(resolve,50));
    }
  });
  try {
    const provider = harness==='antigravity' ? await switchedApiProvider(dir,gateway,harness,version,protocol) :
      {id:'fixture',revision:'1',protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,model};
    await fs.mkdir(cwd);
    if (agyChat) await fs.writeFile(file,marker);
    let sessionId;
    for (const prompt of ['hello-741','next-742']) {
      events = [];streamed = false;
      const turn = launchTurn(paths,{harness,model,sessionId,prompt,runId:randomUUID(),approvalMode:'ask',
        providerId:provider.id,providerRevision:provider.revision},cwd,e=>events.push(e),provider);
      const timer = setTimeout(()=>void turn.stop(),35000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      const end = events.at(-1);
      console.log(harness,version,protocol,sessionId?'resume':'new',end?.type,end?.usage,gateway.routes.slice(-2));
      assert.equal(end?.type,'done',end?.message);
      assert.equal(events.filter(e=>e.type === 'delta').map(e=>e.text).join(''),response);
      if (protocol === 'anthropic-messages') assert.ok(streamed,'No visible text before final chunk');
      assert.ok(!JSON.stringify(events).includes(provider.apiKey));
      assert.ok(gateway.routes.length && gateway.routes.every(r=>r.authorized));
      assert.ok(gateway.requests.some(r=>JSON.stringify(r).includes(prompt)));
      const id = events.find(e=>e.type==='session')?.sessionId;
      assert.ok(id && (!sessionId || sessionId === id));
      sessionId = id;
      if (agyChat) {
        assert.ok(gateway.requests.every(r=>r.model===model && r.reasoning_effort===undefined));
        assert.ok(gateway.requests.some(({messages})=>messages.some(m=>m.role==='tool' &&
          m.content.includes(marker) && messages.some(a=>a.tool_calls?.some(c=>c.id===m.tool_call_id)))));
      }
      assert.equal(end.usage?.turn?.total,agyChat && prompt==='hello-741' ? 32 : 16);
      if (harness === 'zcode') {
        const files = await fs.readdir(paths.providerDirectory,{recursive:true});
        assert.ok(!files.some(p=>/^[\da-f-]{36}\.json$/.test(path.basename(p))));
      }
    }
  } finally {
    await gateway.close();
    await fs.rm(dir,{force:true,recursive:true,maxRetries:5});
  }
}

(async()=>{
  let checks = 0;
  for (const arg of process.argv.slice(2)) {
    const library = path.resolve(arg);
    for (const harness of ['zcode','antigravity','deepseek']) {
      const manifest = await fs.readFile(path.join(library,harness,'distribution.json'),'utf8')
        .catch(error=>{if (error.code!=='ENOENT') throw error;});
      if (!manifest) continue;
      const protocols = harness==='antigravity' ? ['gemini','openai-chat'] : ['openai-chat','openai-responses','anthropic-messages'];
      for (const protocol of protocols) {
        checks++;
        await verify(library,harness,protocol,JSON.parse(manifest).version)
          .catch(error=>{console.error(error);process.exitCode=1;});
      }
    }
  }
  assert.ok(checks,'Provide a managed CLI library');
})().catch(error=>{console.error(error);process.exitCode=1;});

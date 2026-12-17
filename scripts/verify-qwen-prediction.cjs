'use strict';

// Pass managed harness library roots. Exercise the real Qwen process and
// cross-process session/load against a local model, without user credentials.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');

const model = 'qwen3-coder-plus', reply = 'I fixed the issue. Would you like to run the tests?', hint = 'run the tests now';
async function verify(library) {
  const {version} = JSON.parse(await fs.readFile(path.join(library,'qwen','distribution.json'),'utf8'));
  const supports = version.startsWith('0.');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cx-qwen-forecast-'));
  const requests = [];
  const server = http.createServer(async (req,res)=>{
    if (!req.url.startsWith('/v1/chat/completions')) return res.writeHead(404).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    const suggest = body.includes('SUGGESTION MODE');
    requests.push({suggest,tools:input.tools?.length || 0});
    const content = suggest ? hint : reply;
    const base = {id:'fixture',model,created:Math.floor(Date.now()/1000)};
    if (!input.stream) {
      res.writeHead(200,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({...base,object:'chat.completion',
        choices:[{index:0,finish_reason:'stop',message:{role:'assistant',content}}],
        usage:{prompt_tokens:2,completion_tokens:4,total_tokens:6}}));
    }
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    for (const [delta,finish_reason] of [[{role:'assistant',content},null],[{},'stop']]) {
      res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',
        choices:[{index:0,delta,finish_reason}]})+'\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const cwd = path.join(dir,'project');
    await fs.mkdir(cwd);
    const env = {};
    for (const [key,value] of Object.entries(process.env)) {
      if (/^(Path|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key))
        env[key] = value;
    }
    for (const key of ['HOME','USERPROFILE','TEMP','TMP','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) env[key]=dir;
    const paths = bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
    paths.env = {...env,COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:library,
      COGNIX_HARNESS_DIR:path.dirname(process.execPath),COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),
      NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};
    paths.interactiveApprovals = true;
    const provider = {id:'local',protocol:'openai-chat',revision:'1',apiKey:'local-'+randomUUID(),
      baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',modelInfo:{id:model}};
    let sessionId;
    for (const index of [1,2,3]) {
      const events = [];
      let prediction, offeredAfter;
      const config = {...paths};
      if (index !== 3) config.onPredictionReady = offer=>{
        offeredAfter = events.at(-1)?.type;
        if (index === 1) offer.cancel(); // The CLI skips very short histories.
        else prediction = offer.sample();
      };
      const turn = launchTurn(config,{harness:'qwen',model,prompt:'Fix local test '+index,
        approvalMode:'ask',runId:randomUUID(),sessionId},cwd,e=>events.push(e),provider);
      const timer = setTimeout(()=>turn.stop(),45000);
      try { await turn.closed; } finally { clearTimeout(timer); }
      assert.equal(events.at(-1)?.type,'done',JSON.stringify(events.at(-1)));
      const session = events.find(e=>e.type==='session')?.sessionId;
      assert.ok(session);
      assert.equal(sessionId ?? session,session);
      sessionId = session;
      assert.equal(events.map(e=>e.text).join('').includes(hint),false);
      assert.equal(offeredAfter,supports && index !== 3 ? 'done' : undefined);
      assert.equal(await prediction,supports && index === 2 ? hint : undefined);
      assert.deepEqual(requests.filter(r=>r.suggest),supports && index > 1 ? [{suggest:true,tools:0}] : []);
    }
    console.log('Qwen Code',version,'3 turns, same session, suggestion calls',requests.filter(r=>r.suggest).length);
  } finally {
    server.close();
    server.closeAllConnections();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

(async()=>{
  assert.ok(process.argv[2],'Supply managed libraries containing qwen/distribution.json');
  for (const library of process.argv.slice(2)) await verify(path.resolve(library));
})().catch(error=>{console.error(error);process.exitCode=1;});

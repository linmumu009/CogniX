'use strict';
// Exercise managed Codex and Claude Code against loopback fixtures, including the
// request contents after a fork. Never reuse the user's profile or credentials.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

async function verify(library,harness) {
  const {version} = JSON.parse(await fs.readFile(path.join(library,harness,'distribution.json'),'utf8'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cx-history-'));
  const claude=harness==='claude';
  const protocol=claude?'anthropic-messages':'openai-responses';
  const gateway = await startProviderFixture(protocol,'v1',undefined,undefined,claude?{id:'claude-sonnet-4-6'}:{});
  const payload=()=>JSON.stringify(claude ? gateway.requests.at(-1).messages : gateway.requests.at(-1).input);
  try {
    const cwd = path.join(dir,'workspace');
    await fs.mkdir(cwd);
    const paths = bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
    const env = {};
    for (const [key,value] of Object.entries(process.env))
      if (/^(Path|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key))
        env[key] = value;
    for (const name of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','CODEX_HOME','TEMP','TMP','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME']) env[name] = dir;
    Object.assign(env,{COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:library,
      COGNIX_HARNESS_DIR:paths.env.COGNIX_HARNESS_DIR,COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),
      NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const provider = {id:'local',revision:'v1',protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};
    async function send(prompt,extra={},nativeFork) {
      const events=[];
      const turn = launchTurn({...paths,env:{...env},nativeFork,interactiveCodex:true,interactiveApprovals:true},
        {harness,model:gateway.model,approvalMode:'ask',runId:randomUUID(),prompt,...extra},
        cwd,event=>events.push(event),provider);
      const timer=setTimeout(()=>void turn.stop(),60000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      const last=events.at(-1);
      assert.equal(last?.type,'done',version+' '+prompt+' '+last?.message);
      const id=events.find(e=>e.type==='session')?.sessionId;
      assert.ok(id);
      if (extra.compact) assert.ok(events.some(e=>e.type==='step' && e.title==='压缩上下文' && e.status==='done'));
      else assert.ok(last.nativeTurnId);
      return {threadId:id,lastTurnId:last.nativeTurnId};
    }
    const first=randomUUID(), branch=randomUUID(), original=randomUUID(), later=randomUUID();
    const source=await send(first);
    const next=await send(later,{sessionId:source.threadId});
    assert.equal(next.threadId,source.threadId);
    assert.ok(payload().includes(first));
    const fork=await send(branch,{forkFrom:{chatId:'chat',replyId:'reply'}},source);
    assert.notEqual(fork.threadId,source.threadId);
    assert.ok(payload().includes(first) && !payload().includes(later),'fork must end at the chosen reply');
    const continued=await send(original,{sessionId:source.threadId});
    assert.equal(continued.threadId,source.threadId);
    const input=payload();
    assert.ok(input.includes(first) && input.includes(later) && !input.includes(branch));
    console.log(version,'fork + independent resume OK');
    const compacted=await send('/compact',{sessionId:fork.threadId,compact:true});
    assert.equal(compacted.threadId,fork.threadId);
    assert.equal((await send(randomUUID(),{sessionId:fork.threadId})).threadId,fork.threadId);
    console.log(version,'compact + resume OK');
  } finally {
    await gateway.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}
(async()=>{
  const claude=process.argv[2]==='--claude';
  const dirs=process.argv.slice(claude?3:2);
  assert.ok(dirs.length,'Supply a managed library containing the selected CLI');
  for (const directory of dirs) await verify(path.resolve(directory),claude?'claude':'codex');
})().catch(error=>{console.error(error);process.exitCode=1;});

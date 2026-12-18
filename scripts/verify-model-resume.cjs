'use strict';
// Run managed CLIs against a local, two-model test provider, never a personal profile.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

async function verify(harness,library) {
  const protocols={codex:'openai-responses',claude:'anthropic-messages',stepcode:'openai-chat'};
  assert.ok(Object.hasOwn(protocols,harness));
  const protocol=protocols[harness];
  const {version}=JSON.parse(await fs.readFile(path.join(library,harness,'distribution.json'),'utf8'));
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-switch-'));
  const cwd=path.join(root,'workspace');
  const [a,b]=harness==='claude'?['claude-sonnet-4-6','claude-opus-4-6']:['gpt-5.4','gpt-5.3-codex'];
  const gateway=await startProviderFixture(protocol,'v1',undefined,undefined,{id:a});
  gateway.allowModel(b);
  try {
    await fs.mkdir(cwd);
    const base=bridgePaths(path.resolve(__dirname,'..'),false,'',root);
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
      /^(Path|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key)));
    for (const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','CODEX_HOME','TEMP','TMP','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME']) env[key]=root;
    Object.assign(env,{COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:library,
      COGNIX_HARNESS_DIR:base.env.COGNIX_HARNESS_DIR,COGNIX_HARNESS_PROFILE_DIR:path.join(root,'profiles'),
      NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const provider={id:'local',revision:'v1',protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};
    async function send(prompt,model,extra={},nativeFork) {
      const events=[];
      const request={harness,model,providerId:provider.id,providerRevision:provider.revision,runId:randomUUID(),prompt,
        approvalMode:harness==='stepcode'?'confirm':'ask',...extra};
      const paths={...base,env:{...env},nativeFork,interactiveCodex:true,interactiveStep:true,interactiveApprovals:true,
        ...(model!==a && {nativeProfileModel:a})};
      const turn=launchTurn(paths,request,cwd,event=>events.push(event),{...provider,model});
      const timer=setTimeout(()=>void turn.stop(),60000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      const last=events.at(-1);
      assert.equal(last?.type,'done',version+' '+prompt+' '+last?.message);
      const threadId=events.find(e=>e.type==='session')?.sessionId;
      assert.ok(threadId && last.nativeTurnId);
      const wire=gateway.requests.at(-1);
      assert.equal(wire.model,model);
      assert.ok(JSON.stringify(wire).includes(prompt));
      return {threadId,lastTurnId:last.nativeTurnId};
    }
    const q=Array.from({length:6},()=>randomUUID());
    const payload=()=>JSON.stringify(gateway.requests.at(-1));
    const original=await send(q[0],a);
    await send(q[1],a,{sessionId:original.threadId});
    const forkFrom={chatId:'chat',replyId:'reply'};
    const child=await send(q[2],b,{forkFrom},{...original,sourceModel:a});
    assert.notEqual(original.threadId,child.threadId);
    assert.ok(payload().includes(q[0]) && !payload().includes(q[1]));
    const resumed=await send(q[3],b,{sessionId:child.threadId});
    assert.equal(resumed.threadId,child.threadId);
    assert.ok(payload().includes(q[0]) && payload().includes(q[2]) && !payload().includes(q[1]));
    const reverted=await send(q[4],a,{forkFrom},{...resumed,sourceModel:b});
    assert.notEqual(reverted.threadId,original.threadId);
    assert.notEqual(reverted.threadId,child.threadId);
    assert.ok(payload().includes(q[0]) && payload().includes(q[2]) && payload().includes(q[3]) && !payload().includes(q[1]));
    const tip=await send(q[5],a,{sessionId:original.threadId});
    assert.equal(tip.threadId,original.threadId);
    assert.ok(payload().includes(q[0]) && payload().includes(q[1]) && !q.slice(2,5).some(item=>payload().includes(item)));
    console.log(harness,version,'historical A → B, B resume, B → A, unchanged original OK');
  } finally {
    await gateway.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:5});
  }
}

(async()=>{
  const [harness,...dirs]=process.argv.slice(2);
  assert.ok(dirs.length,'Usage: node scripts/verify-model-resume.cjs <codex|claude|stepcode> <managed-library> ...');
  for(const dir of dirs) await verify(harness,path.resolve(dir));
})().catch(error=>{console.error(error);process.exitCode=1;});

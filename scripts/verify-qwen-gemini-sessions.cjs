'use strict';

// Require a managed harness tree, a built bridge, and a local Node runtime.
// No native credentials, project directory, or user settings are reused.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

async function verify(library,harness,approvalMode='ask') {
  assert.ok(library && ['qwen','gemini'].includes(harness),'Use <harnesses directory> qwen|gemini [approval mode]');
  const {version} = JSON.parse(await fs.readFile(path.join(library,harness,'distribution.json'),'utf8'));
  const gemini = harness === 'gemini';
  const preview = !gemini && version.startsWith('1.');
  const model = gemini ? 'gemini-2.5-flash' : 'qwen3-coder-plus';
  const protocol = gemini ? 'gemini' : 'openai-chat';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-native-session-'));
  const cwd = path.join(dir,'project');
  const config = bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(?:PATH|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key)));
  for (const key of ['HOME','USERPROFILE','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA',
    'XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME','GEMINI_CLI_HOME','QWEN_HOME']) env[key] = dir;
  Object.assign(env,{COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:path.resolve(library),
    COGNIX_HARNESS_DIR:path.dirname(process.execPath),COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),
    NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
  const fixture = await startProviderFixture(protocol,gemini?'v1beta':'v1',undefined,undefined,{id:model});
  const provider = {id:'fixture',revision:'1',protocol,apiKey:fixture.apiKey,baseUrl:fixture.baseUrl,modelInfo:{id:model}};
  async function ask(letter,expected,sessionId,nativeFork) {
    const events = [];
    const start = fixture.requests.length;
    const request = {harness,model,approvalMode,runId:randomUUID(),sessionId,
      ...(letter ? {prompt:'CX-TEST-'+letter} : {prompt:'/compact',compact:true}),
      ...(nativeFork && {forkFrom:{chatId:randomUUID(),replyId:randomUUID()}})};
    const turn = launchTurn({...config,env,interactiveApprovals:true,nativeFork},request,cwd,event=>{
      events.push(event);
      if (event.type==='request') turn.control({type:'respond',decision:'deny',requestId:event.requestId});
    },provider);
    const timer = setTimeout(()=>void turn.stop(),60000);
    try { await turn.closed; }
    finally { clearTimeout(timer); }
    const last = events.at(-1);
    assert.equal(last?.type,'done',last?.message);
    const id = events.find(event=>event.type==='session')?.sessionId;
    assert.ok(id);
    if (sessionId) assert.equal(id,sessionId);
    if (letter) {
      // Ignore auxiliary title and suggestion calls. Verify what reached the
      // model, including message boundaries, not merely the displayed tree.
      const histories = fixture.requests.slice(start).map(input => (input.messages || input.contents || [])
        .filter(message => message.role === 'user')
        .flatMap(message => JSON.stringify(message).match(/CX-TEST-[A-F]/g) || []));
      const markers = [...expected].map(key=>'CX-TEST-'+key);
      assert.ok(histories.some(row=>row.length===markers.length && row.every((value,i)=>value===markers[i])),
        'Expected '+expected+', received '+JSON.stringify(histories));
    }
    return {threadId:id,lastTurnId:last.nativeTurnId};
  }
  try {
    await fs.mkdir(cwd);
    if (gemini) {
      await fs.mkdir(path.join(dir,'.gemini'));
      await fs.writeFile(path.join(dir,'.gemini','trustedFolders.json'),JSON.stringify({[cwd]:'TRUST_FOLDER'}));
    }
    const parent = await ask('A','A');
    await ask('B','AB',parent.threadId);
    if (!gemini) {
      assert.equal(Boolean(parent.lastTurnId),!preview);
      const child = await ask('C',preview?'ABC':'AC',undefined,parent);
      assert.notEqual(child.threadId,parent.threadId);
      await ask('D',preview?'ABCD':'ACD',child.threadId);
      await ask('E','ABE',parent.threadId);
      if (!preview) {
        await ask('',null,parent.threadId);
        await ask('F','F',parent.threadId);
      }
    }
    console.log(harness,version,approvalMode,gemini?'resume':preview?'resume, tip fork':'resume, checkpoint fork, compression','OK');
  } finally {
    await fixture.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

verify(...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});

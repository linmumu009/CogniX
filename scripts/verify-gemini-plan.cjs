'use strict';
// Exercise the managed Gemini CLI against a loopback Gemini fixture, testing plan
// mode, a denied write, resume and return to normal approval. Never reuse the user's profile or credentials.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

async function verify(library) {
  const {version} = JSON.parse(await fs.readFile(path.join(library,'gemini','distribution.json'),'utf8'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cx-plan-'));
  let attempted=false;
  const gateway = await startProviderFixture('gemini','v1beta',undefined,undefined,{},()=>{
    if (!attempted) {
      attempted=true;
      return {name:'write_file',args:{file_path:'blocked.txt',content:'SHOULD NOT EXIST'}};
    }
  });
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
      COGNIX_HARNESS_DIR:path.dirname(process.execPath),COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),
      NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const provider = {id:'local',revision:'v1',protocol:'gemini',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};

    await fs.mkdir(path.join(dir,'.gemini'),{recursive:true});
    await fs.writeFile(path.join(dir,'.gemini','trustedFolders.json'),JSON.stringify({[cwd]:'TRUST_FOLDER'}));
    env.GEMINI_CLI_HOME=dir;
    let sessionId;
    for (const mode of ['plan','plan','ask']) {
      const events=[];
      const count=gateway.requests.length;
      const turn=launchTurn({...paths,env:{...env},interactiveApprovals:true},
        {harness:'gemini',model:gateway.model,approvalMode:mode,prompt:'COGNIX '+randomUUID(),runId:randomUUID(),sessionId},
        cwd,event=>{
          events.push(event);
          if (event.type==='request') turn.control({type:'respond',decision:'deny',requestId:event.requestId});
        },provider);
      const timer=setTimeout(()=>void turn.stop(),45000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      const last=events.at(-1);
      console.log(version,mode,last?.type,gateway.requests.length-count);
      assert.equal(last?.type,'done',last?.message);
      const id=events.find(e=>e.type==='session')?.sessionId;
      assert.ok(id && (!sessionId || id===sessionId));
      sessionId=id;
      const data=gateway.requests.at(-1);
      assert.ok(gateway.requests.length>count);
      assert.equal(/Plan Mode/i.test(JSON.stringify(data.systemInstruction)),mode==='plan');
      assert.equal(data.tools.some(tool=>tool.functionDeclarations?.some(d=>d.name==='run_shell_command')),mode!=='plan');
      await assert.rejects(fs.stat(path.join(cwd,'blocked.txt')),{code:'ENOENT'});
    }
    assert.ok(attempted);
  } finally {
    await gateway.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}
(async()=>{
  assert.ok(process.argv[2],'Supply a managed library containing gemini/distribution.json');
  for (const directory of process.argv.slice(2)) await verify(path.resolve(directory));
})().catch(error=>{console.error(error);process.exitCode=1;});

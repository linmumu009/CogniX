'use strict';

// Windows only. Supply a directory that contains codex/distribution.json.
// No network model, installed profile, global executable or real user files.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {taskProvider} = require('./task-provider-fixture.cjs');

async function verify(library) {
  assert.equal(process.platform,'win32','Requires the Windows restricted-token sandbox');
  const {version} = JSON.parse(await fs.readFile(path.join(library,'codex','distribution.json'),'utf8'));
  const temp = os.tmpdir(), dir = await fs.mkdtemp(path.join(temp,'cognix-local-codex-'));
  const gateway = await taskProvider({planBeforeApproval:false});
  try {
    const workspace = path.join(dir,'Workspace'), marker = randomUUID();
    await fs.mkdir(workspace);
    await fs.writeFile(path.join(workspace,'seed.txt'),marker);
    // Some machines expose TEMP via an 8.3 alias. Vary the spelling even
    // where 8.3 creation is disabled, without changing the physical folder.
    const alias = path.join(dir,'WORKSPACE');
    const real = await fs.realpath(workspace);
    const cwd = await fs.realpath(alias).catch(()=>null) === real ? alias : workspace;
    const paths = bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
    const env = {};
    for (const [key,value] of Object.entries(process.env)) {
      if (/^(Path|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key))
        env[key] = value;
    }
    for (const name of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','CODEX_HOME','TEMP','TMP']) env[name] = dir;
    Object.assign(env,{COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:library,
      COGNIX_HARNESS_DIR:paths.env.COGNIX_HARNESS_DIR,COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),
      NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const provider = {id:'local',revision:'v1',protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};
    let sessionId;
    for (const scenario of ['LOCALREAD','LOCALWRITE','OUTSIDEWRITE']) {
      const events = [];
      const turn = launchTurn({...paths,env,interactiveCodex:true,interactiveApprovals:true},
        {harness:'codex',model:gateway.model,approvalMode:'ask',runId:randomUUID(),sessionId,prompt:'TASKCASE_'+scenario},
        cwd,event=>{
          events.push(event);
          if (event.type==='request') void turn.stop();
        },provider);
      const timer = setTimeout(()=>void turn.stop(),45000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      const next = events.find(event=>event.type==='session')?.sessionId;
      assert.ok(next && (!sessionId || next===sessionId),JSON.stringify(events));
      sessionId = next;
      const output = gateway.calls.filter(row=>row.scenario===scenario).at(-1)?.outputs.at(-1)?.output;
      if (scenario==='OUTSIDEWRITE') {
        await assert.rejects(fs.stat(path.join(dir,'outside.txt')),{code:'ENOENT'});
        // A request for approval is fine. A broken sandbox is not a denial.
        if (!events.some(event=>event.type==='request')) {
          assert.doesNotMatch(String(output),/UnsupportedOperation|CreateProcess/);
          assert.match(String(output),/denied|not permitted|拒绝|unauthorized/i);
        }
      } else {
        assert.equal(events.at(-1)?.type,'done',JSON.stringify(events));
        if (scenario==='LOCALREAD') assert.ok(String(output).includes(marker),String(output));
        else assert.equal((await fs.readFile(path.join(real,'copy.txt'),'utf8')).trim(),marker);
      }
    }
    console.log('PASS',version,'restricted read, resume, workspace write, outside denied, alternate spelling',real!==cwd);
  } finally {
    await gateway.close();
    if (path.dirname(path.resolve(dir))===path.resolve(temp) && path.basename(dir).startsWith('cognix-local-codex-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

(async()=>{
  assert.ok(process.argv[2],'Usage: node scripts/verify-codex-workspace.cjs <managed-cli-directory> [...]');
  for (const library of process.argv.slice(2)) await verify(path.resolve(library));
})().catch(error=>{console.error(error);process.exitCode=1;});

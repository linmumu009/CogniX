'use strict';

// Exercise Claude's stream controls against a loopback Messages fixture.
// Only the generated npm script inside this temporary project may be executed.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

async function verify(directory) {
  const model = 'claude-sonnet-4-6';
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-cc-rules-'));
  const cwd = path.join(temp,'project');
  const paths = bridgePaths(path.resolve(__dirname,'..'),false,'',temp);
  const env = {};
  for (const [key,value] of Object.entries(process.env))
    if (/^(Path|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key)) env[key]=value;
  for (const key of ['HOME','USERPROFILE','TEMP','TMP','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) env[key]=temp;
  paths.interactiveApprovals = true;
  paths.env = {...env,COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:path.resolve(directory),
    COGNIX_HARNESS_DIR:paths.env.COGNIX_HARNESS_DIR,COGNIX_HARNESS_PROFILE_DIR:path.join(temp,'profiles'),
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1,::1'};
  const command = 'npm run sample';
  let calls = 0;
  const fixture = await startProviderFixture('anthropic-messages','v1',undefined,'OK',{id:model},input=>{
    if (calls >= 2 || !input.tools?.some(tool=>tool.name==='Bash')) return;
    calls++;
    return {name:'Bash',args:{command,description:'Run the sample script'}};
  });
  try {
    await fs.mkdir(cwd);
    await fs.writeFile(path.join(cwd,'package.json'),JSON.stringify({scripts:{sample:'echo COGNIX_RULE_TEST'}}));
    const provider = {id:'local-test',revision:'1',protocol:'anthropic-messages',apiKey:fixture.apiKey,
      baseUrl:fixture.baseUrl,modelInfo:{id:model},model};
    const events = [];
    let failure;
    const turn = launchTurn(paths,{runId:randomUUID(),harness:'claude',prompt:'Run the isolated sample',model},cwd,event=>{
      events.push(event);
      if (event.type !== 'request') return;
      void (async()=>{
        assert.equal(event.detail,command);
        assert.deepEqual(event.rule,{scope:'run',text:'Bash(npm run *)'});
        for (const mode of ['auto-edit','ask']) await turn.control({type:'setApprovalMode',mode});
        await turn.control({type:'respond',decision:'allowRule',requestId:event.requestId});
      })().catch(error=>{failure=error;void turn.stop();});
    },provider);
    const timer = setTimeout(()=>void turn.stop(),45000);
    try {await turn.closed;} finally {clearTimeout(timer);}
    if (failure) throw failure;
    assert.equal(events.at(-1)?.type,'done',events.at(-1)?.message);
    assert.equal(calls,2);
    assert.equal(events.filter(e=>e.type==='request').length,1);
    assert.deepEqual(events.filter(e=>e.activeMode).map(e=>e.activeMode),['ask','auto-edit','ask']);
    const results = fixture.requests.at(-1).messages.flatMap(m=>m.content).filter(b=>b.type==='tool_result');
    assert.equal(results.filter(b=>!b.is_error && JSON.stringify(b.content).includes('COGNIX_RULE_TEST')).length,2);
    await assert.rejects(fs.stat(path.join(cwd,'.claude/settings.local.json')),{code:'ENOENT'});
    console.log('PASS: Claude switched twice with a pending request, one session grant, two matched executions, no persistent rule.');
  } finally {
    await fixture.close();
    await fs.rm(temp,{recursive:true,force:true,maxRetries:4});
  }
}

if (!process.argv[2]) throw new Error('Supply a managed CLI directory containing claude/.');
verify(process.argv[2]).catch(error=>{console.error(error);process.exitCode=1;});

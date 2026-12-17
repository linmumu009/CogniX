'use strict';

// Run a managed Qwen CLI against a local model fixture. No installed profiles,
// cloud API calls or interactive approvals are used.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {randomUUID} = require('node:crypto');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

async function verify(library) {
  const {version} = JSON.parse(await fs.readFile(path.join(library,'qwen','distribution.json'),'utf8'));
  const model = 'qwen3-coder-plus';
  const name = version.startsWith('1.') ? 'AskUserQuestion' : 'ask_user_question';
  const questions = [
    {header:'Format',question:'Choose a format?',multiSelect:false,options:[
      {label:'PDF',description:'Portable document'},{label:'TXT',description:'Plain text'}]},
    {header:'Colors',question:'Choose colors?',multiSelect:true,options:[
      {label:'Red',description:'Warm'},{label:'Blue',description:'Cool'}]},
  ];
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cx-acp-questions-'));
  let asked = false;
  const gateway = await startProviderFixture('openai-chat','v1',undefined,'COGNIX_OK',{id:model},input=>{
    if (asked || !input.tools?.some(t=>t.function?.name === name)) return;
    asked = true;
    return {name,args:{questions}};
  });
  try {
    const cwd = path.join(dir,'project');
    await fs.mkdir(cwd);
    const paths = bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
    const env = {};
    for (const [key,value] of Object.entries(process.env))
      if (/^(Path|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key))
        env[key] = value;
    for (const key of ['HOME','USERPROFILE','TEMP','TMP','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) env[key]=dir;
    paths.env = {...env,COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:library,
      COGNIX_HARNESS_DIR:path.dirname(process.execPath),COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),
      NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};
    paths.interactiveApprovals = true;
    const provider = {id:'local',protocol:'openai-chat',revision:'1',apiKey:gateway.apiKey,baseUrl:gateway.baseUrl,modelInfo:{id:model}};
    const events = [];
    const turn = launchTurn(paths,{harness:'qwen',model,prompt:'Local question test',approvalMode:'ask',runId:randomUUID()},
      cwd,e=>{
        events.push(e);
        if (e.type !== 'request') return;
        const [first,second] = e.questions || [];
        const action = e.kind === 'question' && first && second?.multiSelect ?
          {decision:'answer',answers:{[first.id]:'TXT',[second.id]:['Blue','Red']}} : {decision:'cancel'};
        turn.control({type:'respond',requestId:e.requestId,...action});
      },provider);
    const timer = setTimeout(()=>void turn.stop(),45000);
    try {await turn.closed;} finally {clearTimeout(timer);}
    assert.equal(events.at(-1)?.type,'done',events.at(-1)?.message);
    assert.ok(asked);
    assert.deepEqual(events.filter(e=>e.type==='request').map(e=>e.kind),['question']);
    assert.deepEqual(events.filter(e=>e.type==='requestResolved').map(e=>e.outcome),['answer']);
    const result = gateway.requests.at(-1).messages.find(m=>m.role==='tool');
    assert.ok(result);
    assert.match(JSON.stringify(result.content),/TXT/);
    assert.match(JSON.stringify(result.content),/Blue, Red/);
    console.log('Qwen Code',version,'single and multiple choices confirmed');
  } finally {
    await gateway.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}

(async()=>{
  assert.ok(process.argv[2],'Supply one or more managed libraries containing qwen/distribution.json');
  for (const directory of process.argv.slice(2)) await verify(path.resolve(directory));
})().catch(error=>{console.error(error);process.exitCode=1;});

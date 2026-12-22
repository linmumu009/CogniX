'use strict';

const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

// Provide managed library roots, each containing qwen/distribution.json.
// Isolate the actual CLI from user credentials, profiles and project files.
async function verify(library) {
  const {version}=JSON.parse(await fs.readFile(path.join(library,'qwen','distribution.json'),'utf8'));
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cx-guidance-'));
  const cwd=path.join(dir,'work'),target=path.join(cwd,'local.txt');
  const paths=bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
  const env={};
  for (const [key,value] of Object.entries(process.env)) {
    if (/^(PATH|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key)) env[key]=value;
  }
  for (const key of ['HOME','USERPROFILE','TEMP','TMP','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) env[key]=dir;
  paths.env={...env,COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:library,
    COGNIX_HARNESS_DIR:path.dirname(process.execPath),COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),
    NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',DO_NOT_TRACK:'1'};
  paths.interactiveApprovals=true;
  const next=version.startsWith('1.');
  const model=next?'qwen4-max':'qwen3-coder-plus';
  let sessionId, prompt, call;
  const gateway=await startProviderFixture('openai-chat',undefined,undefined,'OK',{id:model},input=>{
    if (call && JSON.stringify(input.messages).includes(prompt) && input.tools?.some(t=>t.function?.name==='read_file')) {
      call=false;
      return {name:'read_file',args:{absolute_path:target,file_path:target}};
    }
  });
  const provider={id:'qwen-test',protocol:'openai-chat',revision:'1',baseUrl:gateway.baseUrl,
    apiKey:gateway.apiKey,modelInfo:{id:model}};
  try {
    await fs.mkdir(cwd);
    await fs.writeFile(target,'Local fixture');
    for (const useTool of next?[false]:[false,true]) {
      const before=gateway.requests.length, events=[], text='guidance-'+randomUUID();
      prompt='local-test-'+randomUUID();
      call=useTool;
      let delivery;
      const turn=launchTurn(paths,{harness:'qwen',model,prompt,approvalMode:'ask',sessionId,runId:randomUUID()},cwd,event=>{
        events.push(event);
        if (event.type==='capabilities' && event.steer && !delivery)
          delivery=turn.control({type:'steer',text}).then(()=>'pulled',e=>e.deliveryNotSent?'not sent':e.message);
      },provider);
      const timer=setTimeout(()=>void turn.stop(),45000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      assert.equal(events.at(-1)?.type,'done',JSON.stringify(events.at(-1)));
      const id=events.find(event=>event.type==='session')?.sessionId;
      assert.ok(id && (!sessionId || sessionId===id));
      sessionId=id;
      assert.equal(await delivery,next?undefined:useTool?'pulled':'not sent',version);
      const user=input=>input.messages.filter(m=>m.role==='user' && JSON.stringify(m.content).includes(text));
      const requests=gateway.requests.slice(before).filter(input=>JSON.stringify(input.messages).includes(prompt));
      assert.ok(requests.length);
      assert.equal(user(requests[0]).length,0);
      if (useTool) {
        assert.equal(call,false);
        assert.equal(user(requests[1]).length,1);
      }
      for (const input of requests) assert.ok(user(input).length<=Number(useTool));
      console.log('PASS Qwen',version,useTool?'one tool-boundary handoff in resumed session':next?'independent preview has no 0.x steering':'no pull on text-only answer');
    }
  } finally {
    await gateway.close();
    await fs.rm(dir,{force:true,recursive:true,maxRetries:5});
  }
}

(async()=>{
  const roots=process.argv.slice(2);
  if (!roots.length) roots.push('build/provider-test-harnesses');
  for (const library of roots) await verify(path.resolve(library));
})().catch(error=>{console.error(error);process.exitCode=1});

'use strict';

const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:wait} = require('node:timers/promises');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

// Only the managed DSH binary is real. A local gateway and throwaway home
// exercise our normal bridge, including version selection and session resume.
async function verify(library,protocol) {
  const {version}=JSON.parse(await fs.readFile(path.join(library,'deepseek','distribution.json'),'utf8'));
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cx-dsh-'));
  const cwd=path.join(dir,'work');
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
  const model='deepseek-v4-flash';
  const fixture=path.join(cwd,'fixture.txt'), marker='local-read-'+randomUUID();
  let steer,useTool;
  const gateway=await startProviderFixture(protocol,undefined,async () => {
    if (steer) {
      await steer();
      steer=undefined;
      await wait(450);
    }
  },'OK',{id:model},() => {
    if (useTool && steer) return {name:'read',args:{file_path:fixture}};
  });
  const provider={id:'deepseek-test',protocol,revision:'1',baseUrl:gateway.baseUrl,
    apiKey:gateway.apiKey,modelInfo:{id:model}};
  try {
    await fs.mkdir(cwd);
    await fs.writeFile(fixture,marker);
    let previous,previousText;
    const modes=['ask','never'];
    if (protocol==='anthropic-messages') modes.push('deepseek-read-only','deepseek-full-access');
    for (const approvalMode of modes) {
      const sessionId=approvalMode==='never'?previous:undefined;
      useTool=Boolean(sessionId && protocol==='anthropic-messages');
      const before=gateway.requests.length, events=[], text='引导 '+randomUUID();
      const prompt='local-test-'+randomUUID();
      let delivery;
      const turn=launchTurn(paths,{harness:'deepseek',model,prompt,approvalMode,sessionId,runId:randomUUID()},cwd,
        event=>events.push(event),provider);
      steer=async () => {
        // The gateway request and ready notification arrive on separate pipes.
        for (let i=0;i<80 && !events.some(e=>e.type==='capabilities' && e.steer);i++) await wait(25);
        delivery=Promise.resolve().then(()=>turn.control({type:'steer',text})).then(()=>'committed',e=>e.message);
      };
      const timer=setTimeout(()=>void turn.stop(),45000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      assert.equal(events.at(-1)?.type,'done',JSON.stringify(events.at(-1)));
      assert.equal(events.filter(event=>event.type==='done').length,1);
      const id=events.find(event=>event.type==='session')?.sessionId;
      assert.ok(id && (!sessionId || sessionId===id));
      previous=id;
      assert.equal(await delivery,'committed',version);
      assert.equal(events.filter(event=>event.type==='capabilities' && event.steer).length,1);
      const requests=gateway.requests.slice(before);
      assert.equal(requests.length,2);
      const messages=input=>input.messages||input.input||input.contents;
      assert.ok(requests.every(input=>(protocol==='gemini' || input.model===model) && JSON.stringify(messages(input)).includes(prompt)));
      if (sessionId) assert.ok(JSON.stringify(messages(requests[0])).includes(previousText));
      previousText=text;
      assert.ok(!JSON.stringify(requests[0]).includes(text));
      if (useTool) assert.ok(JSON.stringify(requests[1]).includes(marker),'read tool did not complete');
      assert.equal(JSON.stringify(requests[1]).split(text).length,2);
      assert.ok(messages(requests[1]).some(m=>m.role==='user' && JSON.stringify(m).includes(text)));
      console.log('PASS DeepSeek Harness',version,protocol,approvalMode,sessionId?'resumed':'new','one native handoff');
    }
  } finally {
    await gateway.close();
    await fs.rm(dir,{force:true,recursive:true,maxRetries:5});
  }
}

(async()=>{
  const roots=process.argv.slice(2), protocols=['anthropic-messages'];
  if (roots[0]==='--all-protocols') {
    roots.shift();
    protocols.push('openai-chat','openai-responses','gemini');
  }
  if (!roots.length) roots.push('build/provider-test-harnesses');
  for (const library of roots) for (const protocol of protocols) await verify(path.resolve(library),protocol);
})().catch(error=>{console.error(error);process.exitCode=1});

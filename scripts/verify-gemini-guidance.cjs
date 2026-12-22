'use strict';

// Probe a disposable Gemini ACP session against a loopback model. Only this
// diagnostic sends overlapping prompts, never the production adapter.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {once}=require('node:events');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createInterface}=require('node:readline');
const {bridgePaths,launchTurn}=require('../desktop/bridge.cjs');
const {providerEnvironment}=require('../desktop/provider-runtime.cjs');
const {startProviderFixture}=require('./provider-fixture.cjs');

async function within(promise,what,ms=30000) {
  let timer;
  try {
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('Timed out waiting for '+what)),ms);
    })]);
  } finally { clearTimeout(timer); }
}

async function probe(paths,cwd,provider,waitFor,requests,version) {
  const model=provider.modelInfo.id;
  const env=providerEnvironment(paths,'gemini',model,provider);
  const settingsFile=path.join(env.GEMINI_CLI_HOME,'.gemini','settings.json');
  const settings=JSON.parse(await fs.readFile(settingsFile,'utf8'));
  settings.experimental={...settings.experimental,modelSteering:true};
  await fs.writeFile(settingsFile,JSON.stringify(settings));
  const child=spawn(paths.executable,['gemini-acp','--model',model],{env,cwd,windowsHide:true});
  let invalidOutput=false;
  const closed=once(child,'close');
  const exiting=closed.then(([code])=>{
    throw new Error(invalidOutput?'Gemini returned invalid ACP output':'Gemini exited before replying ('+code+')');
  });
  const wait=(promise,what)=>within(Promise.race([promise,exiting]),what);
  child.stdin.on('error',()=>{});
  child.stderr.resume();
  let id=0,sessionId;
  const pending=new Map();
  const send=frame=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
  createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
    let frame;
    try {frame=JSON.parse(line);} catch {
      invalidOutput=true;
      child.stdin.end();
      return;
    }
    if (frame?.id==null || invalidOutput) return;
    if (frame.method) {
      if (frame.method==='session/request_permission') send({id:frame.id,result:{outcome:{outcome:'cancelled'}}});
      else send({id:frame.id,error:{code:-32601,message:'Not supported'}});
      return;
    }
    pending.get(frame.id)?.(frame);
    pending.delete(frame.id);
  });
  const call=(method,params)=>new Promise(resolve=>{
    pending.set(++id,resolve);
    send({id,method,params});
  });
  const prompt=text=>({sessionId,prompt:[{type:'text',text}]});
  const first=randomUUID(),guide=randomUUID(),next=randomUUID(),replacement=randomUUID();
  try {
    const init=await wait(call('initialize',{protocolVersion:1,clientCapabilities:{elicitation:{form:{}}},
      clientInfo:{name:'CogniX',version:require('../package.json').version}}),'initialize');
    assert.equal(init.result?.agentInfo?.name,'gemini-cli');
    assert.equal(init.result.agentInfo.version,version);
    assert.notEqual(init.result._meta?.steering?.supported,true,'Check the newly advertised Gemini steering contract');
    const created=await wait(call('session/new',{cwd,mcpServers:[]}),'session/new');
    sessionId=created.result?.sessionId;
    assert.ok(sessionId);
    const hold=waitFor(first);
    const original=call('session/prompt',prompt(first));
    await wait(hold.entered,'first model request');
    const steer=await wait(call('_session/steering',{...prompt(guide),_meta:{steering:{idleBehavior:'promptRequired'}}}),'_session/steering');
    hold.release();
    assert.equal(steer.error?.code,-32601,'Check the new Gemini extension response');
    assert.equal((await wait(original,'original prompt')).result?.stopReason,'end_turn');
    assert.ok(requests.every(item=>!JSON.stringify(item.contents).includes(guide)));

    const block=waitFor(next);
    const running=call('session/prompt',prompt(next));
    await wait(block.entered,'concurrent prompt test');
    const overlapping=call('session/prompt',prompt(replacement));
    const outcomes=await wait(Promise.all([running,overlapping]),'overlapping prompts');
    block.release();
    assert.deepEqual(outcomes.map(item=>item.result?.stopReason),['cancelled','end_turn']);
    console.log('PASS Gemini',version,'modelSteering=true, _session/steering unavailable, second prompt cancels first');
  } finally {
    child.stdin.end();
    const timer=setTimeout(()=>child.kill(),3000);
    try {await closed;} finally {clearTimeout(timer);}
  }
}

async function verify(library) {
  const {version}=JSON.parse(await fs.readFile(path.join(library,'gemini','distribution.json'),'utf8'));
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cx-gemini-guide-'));
  const cwd=path.join(dir,'work'),model='gemini-2.5-flash',marker=randomUUID(),secret=randomUUID(),guide=randomUUID();
  const paths=bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
  const env={};
  for (const [key,value] of Object.entries(process.env))
    if (/^(PATH|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key)) env[key]=value;
  for (const key of ['HOME','USERPROFILE','TEMP','TMP','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) env[key]=dir;
  paths.interactiveApprovals=true;
  paths.env={...env,COGNIX_USER_HARNESS_DIR:library,COGNIX_HARNESS_DIR:path.dirname(process.execPath),
    COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),COGNIX_MANAGED_ONLY:'1',GEMINI_CLI_NO_RELAUNCH:'true',
    GEMINI_CLI_TRUSTED_FOLDERS_PATH:path.join(dir,'trusted.json'),NO_PROXY:'127.0.0.1,localhost,::1',
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',DO_NOT_TRACK:'1'};
  let gate,requested=false,turn;
  function waitFor(token) {
    const entered=Promise.withResolvers(),resume=Promise.withResolvers();
    gate={token,arrive:()=>{entered.resolve();return resume.promise},release:resume.resolve};
    return {entered:entered.promise,release:resume.resolve};
  }
  const gateway=await startProviderFixture('gemini',undefined,(_,count)=>{
    const payload=gateway.requests[count-1].contents;
    if (gate?.token && JSON.stringify(payload).includes(gate.token)) {
      gate.token=null;
      return gate.arrive();
    }
  },'OK',{id:model},input=>{
    if (!requested && JSON.stringify(input.contents).includes(marker)) {
      requested=true;
      return {name:'read_file',args:{file_path:path.join(cwd,'fixture.txt')}};
    }
  });
  const provider={id:'gemini-test',protocol:'gemini',revision:'1',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,modelInfo:{id:model}};
  try {
    await fs.mkdir(cwd);
    await fs.writeFile(path.join(cwd,'fixture.txt'),secret);
    await probe(paths,cwd,provider,waitFor,gateway.requests,version);
    const hold=waitFor(marker),events=[];
    turn=launchTurn(paths,{harness:'gemini',runId:randomUUID(),model,prompt:marker,approvalMode:'ask'},cwd,e=>events.push(e),provider);
    await within(Promise.race([hold.entered,turn.closed]),'hosted turn');
    assert.ok(requested,JSON.stringify(events.at(-1)));
    assert.equal(events.some(e=>e.steer),false);
    await assert.rejects(async()=>turn.control({type:'steer',text:guide}),{deliveryNotSent:true});
    hold.release();
    await within(turn.closed,'tool completion');
    assert.equal(events.at(-1)?.type,'done',JSON.stringify(events.at(-1)));
    const inputs=gateway.requests.filter(item=>JSON.stringify(item.contents).includes(marker));
    assert.ok(inputs.some(item=>JSON.stringify(item.contents).includes(secret)),'read_file result missing');
    assert.ok(inputs.every(item=>!JSON.stringify(item.contents).includes(guide)));
    console.log('PASS Gemini',version,'CogniX refused unsupported guidance, read_file completed on original turn');
  } finally {
    gate?.release();
    if (turn) await turn.stop();
    await gateway.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  }
}

(async()=>{
  const libraries=process.argv.slice(2);
  if (!libraries.length) libraries.push('build/provider-test-harnesses');
  for (const library of libraries) await verify(path.resolve(library));
})().catch(error=>{console.error(error);process.exitCode=1;});

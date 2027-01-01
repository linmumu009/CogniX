'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {bridgePaths,launchTurn,listHarnesses}=require('../desktop/bridge.cjs');
const {startProviderFixture}=require('./provider-fixture.cjs');

const root=path.resolve(__dirname,'..');
const exe=process.env.COGNIX_REVIEW_EXE && path.resolve(process.env.COGNIX_REVIEW_EXE);
const output=path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build/input-refinement-0.28/03'));
const installed=process.env.COGNIX_USER_HARNESS_DIR || path.join(root,'build/provider-test-harnesses');
const scenarios=[
  {harness:'zcode',protocol:'openai-responses',model:'glm-5.4',levels:['low','max'],expected:['low','max']},
  {harness:'zcode',protocol:'openai-responses',model:'qwen4-max',levels:['none','xhigh'],expected:['none','xhigh']},
  {harness:'zcode',protocol:'openai-chat',model:'qwen4-max',levels:['low','high'],expected:['low','high']},
  {harness:'zcode',protocol:'anthropic-messages',model:'qwen4-max',levels:['high'],expected:['high']},
  {harness:'claude',protocol:'anthropic-messages',model:'qwen4-max',levels:['low','high'],expected:['low','high']},
  {harness:'deepseek',protocol:'openai-chat',model:'glm-5.4',levels:['max'],expected:['max']},
  {harness:'deepseek',protocol:'openai-responses',model:'glm-5.4',levels:['low'],expected:['low']},
  {harness:'deepseek',protocol:'anthropic-messages',model:'qwen4-max',levels:['low'],expected:['low']},
  {harness:'deepseek',protocol:'gemini',model:'gemini-3.1-pro-preview',levels:['low'],expected:['LOW']},
  {harness:'antigravity',protocol:'gemini',model:'gemini-3.1-pro-preview',levels:['low','high'],expected:['LOW','HIGH']},
  {harness:'antigravity',protocol:'openai-chat',model:'qwen4-max',levels:['low','high','xhigh'],expected:['low','high','xhigh']},
  {harness:'codex',protocol:'openai-responses',model:'gpt-5.4',levels:['low','high'],expected:['low','high']},
  {harness:'codex',protocol:'openai-responses',model:'gpt-5.4',levels:['low','high'],expected:['low','high'],exec:true},
  {harness:'codex',protocol:'openai-responses',model:'gpt-6.2-sol',levels:['low','max'],expected:['low','max'],exec:true,version:'0.173.0'},
  {harness:'stepcode',protocol:'openai-chat',model:'fixture-chat-2048',levels:['low','xhigh','max'],expected:['low','xhigh','max']},
  {harness:'stepcode',protocol:'openai-responses',model:'fixture-responses-7',levels:['off','high','xhigh','max'],expected:['none','high','xhigh','max']},
  {harness:'stepcode',protocol:'anthropic-messages',model:'fixture-messages-4',levels:['off','low','high'],expected:[false,2048,15360]},
  {harness:'qwen',protocol:'openai-chat',model:'gpt-5.4',levels:['low','high','xhigh'],expected:['low','high','xhigh']},
  {harness:'qwen',protocol:'openai-responses',model:'fixture-responses-7',levels:['low','high','max'],expected:['low','high','max']},
  {harness:'qwen',protocol:'openai-responses',model:'gpt-5.4',levels:['low'],rejected:['max'],expected:['low']},
  {harness:'qwen',protocol:'openai-chat',model:'kimi-k3',levels:['low','max'],rejected:['medium','xhigh'],expected:['low','max']},
  {harness:'qwen',protocol:'openai-chat',model:'deepseek-v4-pro',levels:['high','max'],rejected:['low','medium','xhigh'],expected:['high','max']},
  {harness:'qwen',protocol:'anthropic-messages',model:'claude-sonnet-4-6',levels:['low','high','max'],rejected:['xhigh'],expected:['low','high','max']},
  {harness:'qwen',protocol:'gemini',model:'gemini-3-flash-preview',levels:['low','medium','high'],expected:['LOW','MEDIUM','HIGH']},
  {harness:'qwen',protocol:'gemini',model:'gemini-4-neon',levels:['low','xhigh'],expected:['LOW','XHIGH']},
  {harness:'qwen',protocol:'gemini',model:'gemini-2.5-flash',levels:[],rejected:['low','medium','high'],expected:[]},
  {harness:'gemini',protocol:'gemini',model:'gemini-3-flash-preview',levels:['minimal','low','medium'],expected:['MINIMAL','LOW','MEDIUM']},
  {harness:'gemini',protocol:'gemini',model:'gemini-2.5-flash',levels:['off','low','high'],expected:[0,1024,16384]},
  {harness:'gemini',protocol:'gemini',model:'gemini-3-flash-preview',levels:['low'],expected:['LOW'],media:true},
  {harness:'gemini',protocol:'gemini',model:'gemini-4-neon',levels:['low','xhigh'],rejected:['max'],expected:['LOW','XHIGH']},
];
const accepted=new Set(process.argv.slice(2));
const attachment={kind:'image',name:'pixel.png',mime:'image/png',
  dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGMwdArGihiGlgQAT2UxgXpwLboAAAAASUVORK5CYII='};

function readPayload(protocol,body) {
  if (protocol==='openai-responses') return body.reasoning?.effort ?? null;
  if (protocol==='openai-chat') return body.reasoning_effort ?? body.reasoning?.effort ?? null;
  if (protocol==='anthropic-messages') return body.output_config?.effort ??
    (body.thinking?.type==='disabled' ? false : body.thinking?.budget_tokens ?? null);
  const config=body.generationConfig?.thinkingConfig;
  return config?.thinkingBudget ?? config?.thinkingLevel ?? null;
}

async function check(scenario) {
  const {harness,protocol,model,levels,expected}=scenario;
  // Keep the isolated ZCode app-server socket under the OS path limit.
  const work=await fs.mkdtemp(path.join(await fs.realpath(require('node:os').tmpdir()),'cx-w-'));
  const gateway=await startProviderFixture(protocol,undefined,undefined,undefined,{id:model});
  const paths=bridgePaths(root,Boolean(exe),exe ? path.join(path.dirname(exe),'resources') : '',work);
  const home=path.join(work,'home');
  const geminiHome=path.join(home,'.gemini');
  await fs.mkdir(geminiHome,{recursive:true});
  await fs.writeFile(path.join(geminiHome,'trustedFolders.json'),JSON.stringify({[work]:'TRUST_FOLDER'}));
  Object.assign(paths.env,{HOME:home,USERPROFILE:home,CODEX_HOME:path.join(home,'codex'),GEMINI_CLI_HOME:home,
    APPDATA:home,LOCALAPPDATA:home,XDG_CACHE_HOME:home,XDG_CONFIG_HOME:home,XDG_DATA_HOME:home,XDG_STATE_HOME:home,
    GEMINI_CLI_NO_RELAUNCH:'true',COGNIX_USER_HARNESS_DIR:path.resolve(installed),
    NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
  delete paths.env.GEMINI_CLI_TRUST_WORKSPACE;
  delete paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH;
  // bridgePaths normally points at the bundled Node runtime. A source-only
  // Mac runner has no bundle, so supply the test runner's Node for ZCode.
  if (['claude','deepseek','antigravity','zcode'].includes(harness)) {
    paths.env.COGNIX_MANAGED_ONLY='1';
    paths.env.COGNIX_HARNESS_DIR=path.dirname(process.execPath);
  }
  paths.interactiveApprovals=true;
  paths.interactiveCodex=harness==='codex' && !scenario.exec;
  paths.interactiveStep=harness==='stepcode';
  const label=[harness,protocol,model,scenario.exec ? 'exec' : scenario.media ? 'ACP' : ''].filter(Boolean).join(' ');
  const provider={id:'verification',revision:'one',baseUrl:gateway.baseUrl,protocol,apiKey:gateway.apiKey,
    model,modelInfo:{reasoningLevels:[...levels,...(scenario.rejected || [])]}};
  const turns=[];
  try {
    const cli=(await listHarnesses(paths)).find(row=>row.id===harness);
    assert.ok(cli.available,label+' '+cli.detail);
    if (scenario.version && scenario.version!==cli.version)
      return {label,version:cli.version,skipped:'requires '+scenario.version};
    for (const effort of scenario.rejected || []) {
      assert.throws(()=>launchTurn(paths,{harness,model,prompt:'This must not reach the gateway.',runId:'negative',
        reasoningEffort:effort},work,()=>{},provider),/未声明此推理强度/);
    }
    assert.equal(gateway.requests.length,0);
    let sessionId;
    async function run(effort,resume) {
      const prompt='Reply OK for reasoning wire check '+turns.length+'.';
      const previous=gateway.requests.length, events=[];
      const turn=launchTurn(paths,{harness,model,prompt,runId:'wire',
        ...(effort && {reasoningEffort:effort}),...(scenario.media && {images:[attachment]}),
        ...(resume && {sessionId})},work,event=>events.push(event),provider);
      const timer=setTimeout(()=>turn.stop().catch(()=>{}),38000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      assert.equal(events.at(-1)?.type,'done',label+' '+JSON.stringify(events.at(-1))+' '+JSON.stringify(gateway.routes.slice(-4)));
      const newSession=events.find(e=>e.type==='session')?.sessionId;
      assert.ok(newSession,label+' did not return a session');
      if (resume) assert.equal(newSession,sessionId,label);
      sessionId=newSession;
      const body=gateway.requests.slice(previous).find(r=>JSON.stringify(r).includes(prompt));
      assert.ok(body,label+' missing gateway request for '+prompt);
      const value=readPayload(protocol,body);
      turns.push({selected:effort || 'default',resume:!!resume,value,...(body.reasoning && {reasoning:body.reasoning}),
        ...(body.reasoning_effort !== undefined && {reasoning_effort:body.reasoning_effort}),
        ...(body.thinking && {thinking:body.thinking}),...(body.output_config && {output_config:body.output_config}),
        ...(body.generationConfig?.thinkingConfig && {thinkingConfig:body.generationConfig.thinkingConfig})});
      return value;
    }
    const initial=await run('',false);
    if (harness==='zcode') assert.equal(initial,null,label+' default override');
    for (const [index,effort] of levels.entries()) assert.equal(await run(effort,true),expected[index],label+' '+effort);
    assert.equal(await run('',harness==='zcode'),initial,label+' default changed after explicit effort');
    console.log(label+' '+cli.version+' '+JSON.stringify(turns.map(({value})=>value)));
    return {label,version:cli.version,turns,...(scenario.rejected && {rejected:scenario.rejected})};
  } catch (error) {
    throw new Error(label+' '+error.message+' '+JSON.stringify(turns),{cause:error});
  } finally {
    await gateway.close();
    await fs.rm(work,{recursive:true,force:true,maxRetries:4});
  }
}

async function verify() {
  await fs.mkdir(output,{recursive:true});
  const cases=scenarios.filter(item=>!accepted.size || accepted.has(item.harness));
  assert.ok(cases.length,'No matching harnesses');
  const results=[];
  for (let index=0;index<cases.length;index+=3) {
    results.push(...await Promise.allSettled(cases.slice(index,index+3).map(check)));
  }
  await fs.writeFile(path.join(output,'cli-wire.json'),JSON.stringify(results.map(result=>result.status==='fulfilled'
    ? result.value : {error:result.reason.message}),null,2)+'\n');
  for (const result of results.filter(result=>result.status==='rejected')) console.error(result.reason.message);
  if (results.some(result=>result.status==='rejected')) process.exitCode=1;
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

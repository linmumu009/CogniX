'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {bridgePaths,launchTurn,listHarnesses,validateRun} = require('../desktop/bridge.cjs');
const {providerProfile} = require('../desktop/provider-runtime.cjs');
const {TemporaryTurns} = require('../desktop/temporary-turn.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');
const {taskProvider} = require('./task-provider-fixture.cjs');
const {png} = require('./attachment-fixtures.cjs');

const root = path.resolve(__dirname,'..');
const evidence = path.join(root,'build','ui-refinement-0.26','10');
const image = {kind:'image',name:'dot.png',mime:'image/png',dataUrl:'data:image/png;base64,'+png};
const marker = 'COGNIX_APPROVAL_WRITE';

async function verifyCodex() {
  const dir = await fs.mkdtemp(path.join(evidence,'codex-wire-'));
  const paths = bridgePaths(root,false,'',dir);
  const codexLibrary = process.env.COGNIX_REVIEW_CODEX_LIBRARY;
  if (codexLibrary) paths.env.COGNIX_USER_HARNESS_DIR = path.resolve(codexLibrary);
  const file = path.join(dir,'cognix-approval-test.txt');
  const codexHome = path.join(dir,'codex-home');
  await fs.mkdir(codexHome);
  Object.assign(paths.env,{HOME:dir,USERPROFILE:dir,CODEX_HOME:codexHome,
    NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
  let allow = false, reviews = 0;
  const gateway = await taskProvider({planBeforeApproval:!codexLibrary,review(payload) {
    const schema = payload.text?.format?.schema;
    if (payload.client_metadata?.['x-openai-subagent'] !== 'guardian' && !schema?.properties?.risk_level) return;
    reviews++;
    return JSON.stringify({risk_level:allow ? 'low' : 'high',
      rationale:'Deterministic review of a harmless fixture command.',
      ...(schema?.properties?.outcome ? {outcome:allow ? 'allow' : 'deny',user_authorization:'high'} :
        {risk_score:allow ? 1 : 95,evidence:[]})});
  }});
  try {
    const installed = (await listHarnesses(paths)).find(item => item.id === 'codex');
    assert.equal(installed.version,process.env.COGNIX_QA_VERSION || (codexLibrary ? '0.173.0' : '0.117.0'));
    const modes = ['ask','guardian','codex-full-access','codex-custom'];
    assert.deepEqual(installed.approval,{modes:{text:modes,media:modes},interactiveRequests:true});
    const provider = {id:'codex-approval-wire',revision:'v1',protocol:'openai-responses',
      baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};
    let sessionId;
    for (const [scenario,expected] of [['GDENY',false],['GALLOW',true]]) {
      allow = expected;
      const events = [];
      const index = reviews;
      const turn = launchTurn({...paths,interactiveCodex:true},
        {runId:scenario,harness:'codex',model:gateway.model,prompt:'TASKCASE_'+scenario,approvalMode:'guardian',sessionId,
          ...(expected && {images:[image]})},dir,event=>events.push(event),provider);
      const timeout = setTimeout(()=>void turn.stop(),45000);
      try {await turn.closed;} finally {clearTimeout(timeout);}
      assert.equal(events.at(-1)?.type,'done',JSON.stringify({events,errors:gateway.errors}));
      assert.ok(reviews>index,JSON.stringify({events,errors:gateway.errors}));
      assert.equal(events.some(event=>event.type === 'request'),false);
      assert.ok(events.some(event=>event.kind === 'approval' && event.title ===
        (expected ? 'Codex 自动审核已批准' : 'Codex 自动审核已拒绝') &&
        event.detail.includes('Deterministic review')),JSON.stringify(events));
      const output = await fs.readFile(file,'utf8').catch(error=>{
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      assert.equal(output.includes('COGNIX_SAFE_APPROVAL'),expected);
      sessionId = events.find(event=>event.type === 'session')?.sessionId;
      assert.ok(sessionId);
      console.log('Codex',installed.version,'guardian',expected ? 'allowed on resumed run with image' : 'denied on new text run');
    }
    const workspace = path.join(dir,'workspace');
    const userConfig = path.join(codexHome,'config.toml');
    const original = '# unmanaged Codex installation\nsandbox_mode = "danger-full-access"\n';
    await fs.writeFile(userConfig,original);
    await fs.mkdir(workspace);
    const permissionRun = async (scenario,approvalMode,sessionId) => {
      const events = [];
      const turn = launchTurn({...paths,interactiveCodex:true},
        {runId:scenario,harness:'codex',model:gateway.model,prompt:'TASKCASE_'+scenario,approvalMode,sessionId},
        workspace,event=>events.push(event),provider);
      const timeout = setTimeout(()=>void turn.stop(),45000);
      try {await turn.closed;} finally {clearTimeout(timeout);}
      assert.equal(events.some(event=>event.type === 'request'),false,JSON.stringify(events));
      return events;
    };
    await fs.mkdir(path.dirname(paths.codexPermissionFile));
    await fs.writeFile(paths.codexPermissionFile,'sandbox_mode = "read-only"\napproval_policy = "never"\n');
    const restricted = await permissionRun('NEVER','codex-custom');
    assert.equal(restricted.at(-1)?.type,'done',JSON.stringify(restricted));
    await assert.rejects(fs.access(path.join(workspace,'cognix-approval-test.txt')),{code:'ENOENT'});
    assert.match(gateway.calls.filter(row=>row.scenario==='NEVER').at(-1)?.outputs.at(-1)?.output,/approval policy|never|reject/i);
    const full = await permissionRun('FULL','codex-full-access',restricted.find(event=>event.type === 'session')?.sessionId);
    assert.equal(full.at(-1)?.type,'done',JSON.stringify(full));
    assert.match(await fs.readFile(path.join(dir,'cognix-full-access-test.txt'),'utf8'),/COGNIX_SAFE_APPROVAL/);
    await fs.writeFile(paths.codexPermissionFile,'sandbox_mode = nope');
    const invalid = await permissionRun('BADCONFIG','codex-custom');
    assert.match(invalid.at(-1)?.message,/TOML/);
    assert.equal(gateway.counts.has('BADCONFIG'),false);
    assert.equal(await fs.readFile(userConfig,'utf8'),original);
    console.log('Codex',installed.version,'custom read-only denial, full access on resume, invalid TOML and native config isolation passed');
    const temporaryEvents = [];
    const temporary = new TemporaryTurns({directory:path.join(dir,'temporary'),bridge:()=>paths,
      connectionFor:()=>provider,emit:(_,event)=>temporaryEvents.push(event)});
    await temporary.init();
    const request = {runId:'temp-codex',harness:'codex',providerId:provider.id,providerRevision:provider.revision,
      model:gateway.model,prompt:'TASKCASE_TEMPORARY'};
    await temporary.start('qa',{...request,approvalMode:'guardian'});
    assert.equal(temporaryEvents.at(-1)?.type,'error');
    assert.equal(gateway.counts.get('TEMPORARY'),undefined);
    await temporary.start('qa',request);
    assert.equal(temporaryEvents.at(-1)?.type,'done',JSON.stringify(temporaryEvents));
    assert.deepEqual(await fs.readdir(temporary.directory),[]);
    console.log('Codex temporary rejected a selectable-mode override, replied in its default route and cleaned up');
    assert.deepEqual(gateway.errors,[]);
  } finally {
    await gateway.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}

async function verify(harness) {
  const dir = await fs.mkdtemp(path.join(evidence,'wire-'));
  const workspace = path.join(dir,'workspace');
  const file = path.join(workspace,'approval-marker.txt');
  const gemini = harness === 'gemini', step = harness === 'stepcode';
  const protocol = gemini ? 'gemini' : 'openai-chat';
  let operation;
  let attempted = false;
  const gateway = await startProviderFixture(protocol,undefined,undefined,'APPROVAL_FIXTURE_DONE',
    gemini ? {id:'gemini-3-flash-preview'} : {},payload => {
      if (!operation || attempted) return;
      const tools = gemini ? (payload.tools || []).flatMap(tool => tool.functionDeclarations || []) :
        (payload.tools || []).map(tool => tool.function);
      if (operation === 'shell') {
        attempted = true;
        assert.ok(tools.some(tool => tool?.name === 'run_shell_command'));
        return {name:'run_shell_command',args:{command:'node -v',description:'Check the Node.js version'}};
      }
      const name = 'write_file';
      const properties = tools.find(tool => tool?.name === name)?.parameters?.properties;
      const filename = gemini ? 'file_path' : step ? 'path' : 'file_path';
      attempted = true;
      return {name,args:{[properties?.path ? 'path' : filename]:file,content:marker}};
    });
  const paths = bridgePaths(root,false,'',dir);
  const env = paths.env;
  if (process.env.COGNIX_QA_LIBRARY) env.COGNIX_USER_HARNESS_DIR = path.resolve(process.env.COGNIX_QA_LIBRARY);
  const trust = path.join(dir,'trust.json');
  Object.assign(env,{HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,QWEN_HOME:dir,
    CODEX_HOME:dir,STEP_CODING_AGENT_DIR:dir,GEMINI_CLI_HOME:dir,GEMINI_CLI_TRUSTED_FOLDERS_PATH:trust,
    GEMINI_CLI_NO_RELAUNCH:'true',NO_PROXY:'127.0.0.1,localhost,::1',
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
  for (const key of ['GEMINI_CLI_TRUST_WORKSPACE','STEP_PERMISSION_PRESET','STEP_APPROVAL_MODE',
    'STEP_NON_INTERACTIVE_APPROVAL','QWEN_CODE_SAFE_MODE']) delete env[key];
  await fs.mkdir(workspace);
  const trustContents = JSON.stringify({[workspace]:'TRUST_FOLDER'});
  await fs.writeFile(trust,trustContents);
  const provider = {id:'approval-wire',revision:'v1',protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,
    modelInfo:{imageInput:true}};
  const request = {harness,model:gateway.model,providerId:provider.id,providerRevision:provider.revision,
    prompt:'This is a controlled approval check in a disposable folder.'};
  try {
    const install = (await listHarnesses(paths)).find(row => row.id === harness);
    if (process.env.COGNIX_QA_VERSION) assert.equal(install.version,process.env.COGNIX_QA_VERSION);
    else assert.ok(install.versionVerified,JSON.stringify(install));
    console.log(harness,install.version,install.approval);
    assert.throws(() => validateRun({...request,runId:'bad',approvalMode:'yolo'}),/批准/);
    async function run(approvalMode,media,write,expected,sessionId,respond) {
      const index = gateway.requests.length;
      operation = write;
      attempted = false;
      await fs.rm(file,{force:true});
      const events = [];
      let response = Promise.resolve();
      const turn = launchTurn({...paths,interactiveStep:step,interactiveApprovals:true},{...request,runId:'wire-'+index,approvalMode,sessionId,
        ...(media && {images:[image]})},workspace,event => {
        events.push(event);
        if (event.type === 'request' && respond) {
          response = turn.control({type:'respond',requestId:event.requestId,decision:respond});
        }
      },provider);
      const timeout = setTimeout(() => void turn.stop(),45000);
      try {await turn.closed;} finally {clearTimeout(timeout);}
      await response;
      const result = await fs.readFile(file,'utf8').catch(error => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      const terminal = events.at(-1);
      const calls = gateway.requests.slice(index);
      const diagnostics = JSON.stringify({harness,approvalMode,media,terminal,attempted,
        returns:calls.at(-1)?.messages?.filter(row => row.role === 'tool').map(row => row.content),
        geminiResult:calls.at(-1)?.contents?.flatMap(row=>row.parts).find(part=>part.functionResponse),
        events:events.filter(event => event.type === 'status' || event.type === 'request').slice(-4)});
      assert.ok(['done','error'].includes(terminal?.type) && calls.length,diagnostics);
      if (write) assert.ok(attempted,diagnostics);
      else assert.equal(terminal.type,'done',diagnostics);
      if (respond) assert.ok(events.some(event => event.type === 'requestResolved' && event.outcome === respond),diagnostics);
      assert.equal(result,expected ? marker : '',diagnostics);
      assert.equal(await fs.readFile(trust,'utf8'),trustContents);
      console.log(harness,media ? 'ACP/RPC' : 'text',approvalMode || 'existing CLI',expected ? 'allowed write' :
        write ? 'blocked write' : 'reply',diagnostics);
      return events.find(event => event.type === 'session')?.sessionId;
    }
    if (!step) {
      for (const media of [false,true]) await run(gemini ? 'auto_edit' : 'auto-edit',media,'shell',false,undefined,'deny');
      const approvalSession = await run('ask',false,true,false,undefined,'deny');
      await run('ask',true,true,true,approvalSession,'allow');
    }
    if (gemini) {
      await run('default',false,true,false);
      await run('auto_edit',false,true,true);
      const session = await run('auto_edit',true,true,true);
      await run('default',true,true,false,session);
    } else if (step) {
      await run('confirm',false,true,false,undefined,'deny');
      await run('confirm',true,true,true,undefined,'allow');
      await run('step-auto',false,true,true);
      await run('step-auto',true,true,true);
    } else {
      await run('auto-edit',false,true,true);
      await run('default',false,true,false);
      const {directory} = providerProfile(paths,harness,gateway.model,provider);
      const settingsFile = path.join(directory,'settings.json');
      const settings = JSON.parse(await fs.readFile(settingsFile,'utf8'));
      await fs.writeFile(settingsFile,JSON.stringify({...settings,tools:{...settings.tools,approvalMode:'auto-edit'}}));
      await run(undefined,false,true,true);
      await run('plan',false,true,false);
      const session = await run('auto-edit',true,true,true);
      await run('default',true,true,false,session);
      await run('auto',false,false,false);
      await run('auto',true,false,false);
    }
    operation = false;
    const events = [];
    const temporary = new TemporaryTurns({directory:path.join(dir,'ephemeral'),bridge:()=>paths,
      connectionFor:()=>provider,emit:(_,event)=>events.push(event)});
    await temporary.init();
    const approvalMode = step ? 'confirm' : gemini ? undefined : 'plan';
    await temporary.start('qa',{...request,runId:'temporary',approvalMode});
    assert.equal(events.at(-1)?.type,'done',JSON.stringify(events.at(-1)));
    assert.deepEqual(await fs.readdir(temporary.directory),[]);
    console.log(harness,'temporary',approvalMode || 'isolated default','replied and cleaned up');
  } finally {
    await gateway.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}

(async () => {
  await fs.mkdir(evidence,{recursive:true});
  const harnesses = ['codex','gemini','qwen','stepcode'].filter(harness => !process.argv[2] || process.argv[2] === harness);
  assert.ok(harnesses.length,'Use codex, gemini, qwen or stepcode.');
  for (const result of await Promise.allSettled(harnesses.map(harness=>harness === 'codex' ? verifyCodex() : verify(harness)))) {
    if (result.status === 'rejected') {console.error(result.reason);process.exitCode=1;}
  }
})().catch(error => {console.error(error);process.exitCode=1;});

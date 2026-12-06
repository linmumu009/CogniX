'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {supportedProtocols,supportsConnection} = require('../desktop/provider-runtime.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');

// Supply the directories containing the three installed pinned CLIs.
async function check(harness,protocol,version) {
  const base = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(base,'cognix-wire-'));
  const gateway = await startProviderFixture(protocol,version,undefined,undefined,
    protocol==='gemini' ? {id:'gemini-3-flash-preview'} : {});
  const userHarnessDir = process.env['COGNIX_VERIFY_'+harness.toUpperCase()+'_DIR'] ||
    process.env.COGNIX_USER_HARNESS_DIR;
  try {
    assert.ok(userHarnessDir,'请提供 '+harness+' 所在的 COGNIX_USER_HARNESS_DIR 或 COGNIX_VERIFY_'+harness.toUpperCase()+'_DIR。');
    const paths = bridgePaths(root,false,'',dir);
    paths.env.COGNIX_USER_HARNESS_DIR = path.resolve(userHarnessDir);
    await fs.access(path.join(paths.env.COGNIX_USER_HARNESS_DIR,harness,'distribution.json'));
    // Keep fixtures independent of the machine's normal account and project.
    Object.assign(paths.env,{HOME:dir, USERPROFILE:dir, GEMINI_CLI_NO_RELAUNCH:'true',
      NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    if (harness === 'gemini') {
      // Simulate a native CLI user trusting only this disposable directory.
      paths.env.GEMINI_CLI_HOME = path.join(dir,'original-home');
      delete paths.env.GEMINI_CLI_TRUST_WORKSPACE;
      delete paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH;
      const trustDir = path.join(paths.env.GEMINI_CLI_HOME,'.gemini');
      await fs.mkdir(trustDir,{recursive:true});
      await fs.writeFile(path.join(trustDir,'trustedFolders.json'),JSON.stringify({[dir]:'TRUST_FOLDER'}));
    }
    const effort=harness === 'gemini' ? '' : protocol === 'gemini' ? 'low' : 'high';
    const request = {harness,model:gateway.model,prompt:'Please respond OK without running tools.',runId:'verify',reasoningEffort:effort};
    const provider = {id:'local-fixture',revision:'v1',baseUrl:gateway.baseUrl,protocol,apiKey:gateway.apiKey,modelInfo:{reasoningLevels:[effort]}};
    const events = [];
    const proc = launchTurn(paths,request,dir,e => events.push(e),provider);
    const timer = setTimeout(() => proc.stop().catch(() => {}),35000);
    try {await proc.closed;} finally {clearTimeout(timer);}
    const diagnostic = [harness,protocol,JSON.stringify(gateway.routes.slice(0,8)),
      JSON.stringify(events.filter(e => e.type === 'error' || e.type === 'cancelled'))].join(' ');
    assert.ok(gateway.requests.length >= 1,diagnostic);
    assert.ok(events.some(e => e.type === 'done'),diagnostic);
    assert.match(events.filter(e => e.type === 'delta').map(e => e.text).join(''),/COGNIX-OK-\d+/,diagnostic);
    const payload=gateway.requests.find(r=>JSON.stringify(r).includes(request.prompt)) || gateway.requests.at(-1);
    if (protocol==='openai-responses') assert.equal(payload.reasoning?.effort,effort);
    if (protocol==='openai-chat') assert.equal(payload.reasoning_effort,effort);
    if (protocol==='anthropic-messages') {
      if (harness==='qwen') assert.equal(payload.output_config?.effort,effort);
      else {assert.equal(payload.thinking?.type,'enabled');assert.equal(payload.thinking.budget_tokens,15360);}
    }
    if (protocol==='gemini' && harness==='qwen') assert.equal(payload.generationConfig?.thinkingConfig?.thinkingLevel,'LOW');
    console.log(harness+' '+protocol+' '+gateway.routes.find(x => x.authorized && x.method === 'POST').pathname+' → reply');
  } finally {
    await gateway.close();
    if (path.dirname(dir) === base && path.basename(dir).startsWith('cognix-wire-')) {
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
    }
  }
}

async function verify() {
  const results = [];
  for (const harness of ['qwen','stepcode','gemini'].filter(h => !process.argv[2] || h === process.argv[2])) {
    results.push(...await Promise.allSettled(supportedProtocols[harness]
      .filter(p => !process.argv[3] || p === process.argv[3]).map(protocol => check(harness,protocol))));
    if (harness === 'gemini') {
      for (const version of ['v1','v1beta2']) {
        assert.equal(supportsConnection('qwen',{baseUrl:'https://example.invalid/'+version,protocol:'gemini'}),false);
        await check('gemini','gemini',version);
      }
    }
  }
  for (const result of results) if (result.status === 'rejected') console.error(result.reason.message);
  if (!results.length || results.some(result => result.status === 'rejected')) process.exitCode = 1;
}
verify().catch(error => {console.error(error.message);process.exitCode=1;});

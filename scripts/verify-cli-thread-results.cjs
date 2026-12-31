'use strict';

// node scripts/verify-cli-thread-results.cjs <managed CLI library> [<library> ...]
// Exercise the desktop hand-off, including CLIs without dynamic project tools.
// Ask a real isolated CLI, then forward only its selected answer to another
// fresh CLI session. The two model responses come from the loopback fixture.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const path = require('node:path');
const {launchTurn} = require('../desktop/bridge.cjs');
const {startProviderFixture,switchedGeminiProvider} = require('./provider-fixture.cjs');
const {isolatedPaths,delegation,forLibraries} = require('./verify-cli-project-threads.cjs');
const {approvalFor} = require('../desktop/approval-modes.cjs');

const models={codex:['gpt-5.4','openai-responses'],claude:['claude-sonnet-4-6','anthropic-messages'],
  zcode:['deepseek-v4-flash','anthropic-messages'],deepseek:['deepseek-v4-flash','openai-chat'],
  gemini:['gemini-2.5-flash','gemini'],antigravity:['gemini-3.1-pro-preview','gemini'],
  stepcode:['fixture-chat-2048','openai-chat'],qwen:['qwen3-coder-plus','openai-chat']};

function threadModel(harness,version) {
  return harness==='qwen' && version.startsWith('1.')?['qwen4-max','openai-chat']:models[harness];
}

async function exercise(library,harness,version,dir) {
  const {paths,cwd}=await isolatedPaths(library,harness,version,dir);
  paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH=path.join(dir,'trusted.json');
  const [model,protocol]=threadModel(harness,version);
  // Match the desktop's non-elevated route. A Step build without a verified
  // interactive mode keeps its normal CLI policy, never an assumed override.
  const modes=approvalFor(harness,version)?.modes?.text || [];
  const approvalMode=modes.includes('confirm')?'confirm':modes.includes('ask')?'ask':undefined;
  assert.ok(approvalMode || harness==='stepcode','Missing approval route for '+harness+' '+version);
  const gateway=await startProviderFixture(protocol,undefined,undefined,undefined,{id:model});
  try {
    const provider=protocol==='gemini'?await switchedGeminiProvider(dir,gateway,harness,version):
      {id:'fixture',revision:'1',protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,model};
    async function run(prompt,runId,projectThreadTools) {
      const events=[];
      const start=gateway.requests.length;
      const turn=launchTurn({...paths,projectThreadTools,projectThreadTurn:true},{harness,model,runId,prompt,approvalMode,
        approvalVersion:version,providerId:provider.id,providerRevision:provider.revision},cwd,event=>events.push(event),provider);
      const timer=setTimeout(()=>void turn.stop(),45000);
      try {await turn.closed;} finally {clearTimeout(timer);}
      const last=events.at(-1);
      assert.equal(last?.type,'done',harness+' '+version+' '+(last?.message || last?.type));
      const session=events.find(e=>e.type==='session')?.sessionId;
      const text=events.filter(e=>e.type==='delta').map(e=>e.text).join('').trim();
      assert.ok(session && /^COGNIX-OK-\d+$/.test(text),'Missing session or model response: '+harness+' '+version);
      const input=JSON.stringify(gateway.requests.slice(start));
      assert.ok(!input.includes('UNRELATED-TURN') && !JSON.stringify(events).includes(gateway.apiKey));
      return {text,session,input};
    }
    const prompt='Target question '+randomUUID(), marker='Parent report '+randomUUID();
    const target=await run(prompt,randomUUID());
    assert.ok(target.input.includes(prompt) && !target.input.includes(marker));
    const runId=randomUUID();
    const job=delegation(randomUUID(),runId,true,prompt,target.text);
    const report=await job.collect();
    const parent=await run(marker+report,runId,job.tools);
    assert.notEqual(parent.session,target.session,'Parent unexpectedly reused the child session');
    assert.ok([marker,prompt,job.chatId,job.replyId,target.text].every(value=>parent.input.includes(value)));
    assert.ok(gateway.routes.length && gateway.routes.every(r=>r.authorized));
    console.log(process.platform,process.arch,harness,version,'child → exact reply → new parent session OK',approvalMode || 'CLI default');
  } finally {await gateway.close();}
}

const ids=Object.keys(models);
if (require.main===module) forLibraries(ids,exercise).catch(error=>{console.error(error);process.exitCode=1;});
module.exports={ids,threadModel};

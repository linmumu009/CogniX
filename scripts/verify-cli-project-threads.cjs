'use strict';

// node scripts/verify-cli-project-threads.cjs <managed CLI library> [<library> ...]
// Real bridge, CLI, scoped desktop receipts and tool results. Only the model
// and already-finished target turn are fixtures. Never use a user's account.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {projectThreadRun} = require('../desktop/project-threads.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

function delegation(projectId,runId,create,prompt='Who are you?',text='Child answer '+randomUUID()) {
  const sourceId=randomUUID(), id=randomUUID(), chatId=randomUUID(), replyId=randomUUID();
  const target={chatId,replyId,create};
  const source={id:sourceId,projectId,messages:[
    {id,role:'assistant',status:'pending',pendingRunId:runId,threadLinks:[target]},
  ]};
  const question={id:randomUUID(),role:'user',text:prompt,threadSource:{chatId:sourceId,replyId:id}};
  const linked={id:chatId,projectId,headId:replyId,messages:[question,
    {id:replyId,parentId:question.id,role:'assistant',status:'done',text,
      harness:'qwen',providerId:'private-connection',model:'fixture-child',artifacts:[{evidence:'reported',path:'private-file'}]},
    {id:randomUUID(),role:'assistant',status:'done',text:'UNRELATED-TURN'},
  ]};
  const drafts=[];
  const lease={runId,threadGroup:{replyId:id,targets:[target]},...(create && {plan:{meta:{advice:true}}})};
  const shared={current:{chats:[source,linked]},leases:new Map([[sourceId,lease]]),observe:()=>()=>{}};
  const run=projectThreadRun({sourceId,lease,shared,projectName:'Study',signal:new AbortController().signal,allowed:()=>true,
    emit:event=>{if (event.threadSuggestion) drafts.push(event.threadSuggestion);}});
  return {...run,chatId,replyId,prompt,text,drafts};
}

async function isolatedPaths(library,harness,version,dir) {
  const cwd=path.join(dir,'work');
  await fs.mkdir(cwd);
  const paths=bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(path|windir|systemroot|comspec|pathext|programfiles|lang|systemdrive|os|processor_architecture|number_of_processors)$/i.test(key)));
  for (const key of ['HOME','USERPROFILE','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA','XDG_STATE_HOME','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) env[key]=dir;
  paths.env={...env,COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:library,
    COGNIX_HARNESS_DIR:harness==='codex' && version==='0.117.0'?library:path.dirname(process.execPath),
    COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),CODEX_HOME:path.join(dir,'.codex'),
    CLAUDE_CONFIG_DIR:path.join(dir,'.claude'),DISABLE_AUTOUPDATER:'1',DISABLE_TELEMETRY:'1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DO_NOT_TRACK:'1',DSH_TELEMETRY_MODE:'DISABLED',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE:'1',AGY_CLI_DISABLE_AUTO_UPDATE:'true',GEMINI_CLI_NO_RELAUNCH:'true',
    NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};
  paths.interactiveApprovals=true;
  paths.interactiveCodex=harness==='codex';
  paths.interactiveStep=harness==='stepcode';
  return {paths,cwd};
}

async function exercise(library,harness,version,create,dir) {
  const {paths,cwd}=await isolatedPaths(library,harness,version,dir);
  const project={kind:'app',projectId:randomUUID()},runId=randomUUID();
  const {tools,chatId,replyId,prompt,text,drafts}=delegation(project.projectId,runId,create);
  paths.projectThreadTools=tools;
  const sessionId='sess_'+chatId;
  const sequence=harness==='zcode' ? [
    create ? {name:'CreateSession',args:{project,prompt}} : {name:'SendToSession',args:{sessionId,prompt}},
    {name:'WaitSessions',args:{operations:[{sessionId,commandId:replyId}],mode:'all',timeoutMs:0}},
    {name:'ReadSession',args:{sessionId,view:'messages'}},
  ] : [
    create ? {name:'cognix_create_thread',args:{prompt}} : {name:'cognix_send_to_thread',args:{chatId,prompt}},
    {name:'cognix_wait_threads',args:{timeoutMs:0}},
    {name:'cognix_read_thread',args:{chatId}},
    {name:'cognix_list_agents',args:{}},
    {name:'cognix_list_models',args:{}},
    {name:'cognix_get_artifacts',args:{chatId}},
  ];
  const draft=create && harness!=='zcode', question='Which source did you use?';
  if (draft) sequence.push({name:'cognix_draft_followup',args:{chatId,prompt:question}});
  if (harness==='claude') for (const step of sequence) step.name='mcp__cognix__'+step.name;
  const protocol=harness==='codex'?'openai-responses':'anthropic-messages';
  const model={codex:'gpt-5.4',claude:'claude-sonnet-4-6',zcode:'deepseek-v4-flash'}[harness];
  let index=0,resuming=false;
  const gateway=await startProviderFixture(protocol,undefined,undefined,'COGNIX-OK',{id:model},input=>{
    if (!resuming) return sequence[index++];
    // Some Codex versions remember declarations on resume. Exercise the
    // stale name if advertised, but supply no desktop grant on this turn.
    if (index++===0 && input.tools?.some(tool=>tool.name===sequence[2].name)) return sequence[2];
  });
  try {
    const provider={id:'fixture',revision:'1',protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,model};
    const events=[];
    const run=launchTurn(paths,{harness,model,prompt:'Check this project thread.',runId,approvalMode:'ask',
      approvalVersion:version,providerId:provider.id,providerRevision:provider.revision},cwd,event=>{
      events.push(event);
      if (event.type==='request') {
        const label=harness==='zcode'?'ZCode':'Claude Code';
        const allowed=event.kind==='approval' && harness!=='codex' && sequence.some(step=>event.title===label+' · '+step.name);
        void run.control({type:'respond',requestId:event.requestId,decision:allowed?'allow':'cancel'});
      }
    },provider);
    const timer=setTimeout(()=>void run.stop(),60000);
    try {await run.closed;} finally {clearTimeout(timer);}
    assert.equal(events.at(-1)?.type,'done',events.at(-1)?.message);
    assert.ok(gateway.routes.length && gateway.routes.every(route=>route.authorized));
    assert.ok(!JSON.stringify(events).includes(provider.apiKey));
    assert.equal(gateway.requests.length,sequence.length+1);
    assert.deepEqual(drafts,draft?[{chatId,replyId,prompt:question}]:[]);
    if (!draft) assert.ok(!gateway.requests[0].tools.some(t=>t.name?.endsWith('cognix_draft_followup')));
    for (const [i,step] of sequence.entries()) {
      assert.ok(gateway.requests[0].tools.some(t=>t.name===step.name),'Not registered: '+step.name);
      const input=gateway.requests[i+1];
      const result=harness==='codex' ? input.input.find(item=>item.call_id==='call_'+(i+1) && item.type==='function_call_output') :
        input.messages.flatMap(msg=>msg.content).find(item=>item.tool_use_id==='tool_'+(i+1) && item.type==='tool_result');
      assert.ok(result && !result.is_error,step.name+' did not return a tool result');
      const output=JSON.stringify(result);
      assert.ok(output.includes(chatId) && output.includes(replyId),step.name+' receipt mismatch');
      assert.equal(output.includes(text),i===2,step.name+' unexpected reply visibility');
      if (i===3) assert.ok(output.includes('qwen') && !output.includes('fixture-child'));
      if (i===4) assert.ok(output.includes('fixture-child'));
      if (i===5) assert.ok(output.includes('artifactCount'));
      if (i===6) assert.ok(output.includes('drafted') && output.includes(question));
      assert.doesNotMatch(output,/private-file|private-connection/);
      assert.ok(!output.includes('UNRELATED-TURN'));
    }
    if (create) {
      const sessionId=events.find(event=>event.type==='session')?.sessionId;
      assert.ok(sessionId);
      index=0;
      resuming=true;
      const next=[];
      const follow=launchTurn({...paths,projectThreadTools:undefined},
        {harness,model,prompt:'Resume with no project access.',runId:randomUUID(),sessionId,
          approvalMode:'ask',approvalVersion:version,providerId:provider.id,providerRevision:provider.revision},
        cwd,event=>next.push(event),provider);
      const timer=setTimeout(()=>void follow.stop(),60000);
      try {await follow.closed;} finally {clearTimeout(timer);}
      assert.equal(next.at(-1)?.type,'done',next.at(-1)?.message);
      assert.ok(next.some(event=>event.type==='session' && event.sessionId===sessionId));
      if (index>1) {
        assert.equal(harness,'codex');
        const stale=gateway.requests.at(-1).input.find(item=>item.call_id==='call_'+(sequence.length+2) && item.type==='function_call_output');
        assert.ok(stale?.output.includes('outside the current user grant') && !stale.output.includes(text));
      }
    }
    console.log(process.platform,process.arch,harness,version,sequence.map(step=>step.name).join(' → '),
      create ? (index>1?'→ refused stale call OK':'→ resumed without tools OK') : 'OK');
  } finally {await gateway.close();}
}

async function forLibraries(ids,verify) {
  if (process.env.COGNIX_QA_AGENT) ids=ids.filter(id=>id===process.env.COGNIX_QA_AGENT);
  assert.ok(ids.length,'No matching CLI to verify');
  let checked=0;
  for (const arg of process.argv.slice(2)) {
    const library=path.resolve(arg);
    for (const harness of ids) {
      const file=path.join(library,harness,'distribution.json');
      const manifest=await fs.readFile(file,'utf8').catch(error=>{if (error.code!=='ENOENT') throw error;});
      if (!manifest) continue;
      const {version}=JSON.parse(manifest);
      // A macOS runner's default temporary path can already be 60 bytes
      // before adding Chromium and CLI socket paths. Always use a private
      // randomly named directory and resolve the system /tmp symlink first.
      const temp=await fs.realpath(process.platform==='darwin'?'/tmp':os.tmpdir());
      const dir=await fs.mkdtemp(path.join(temp,'cx-th-'));
      try {await verify(library,harness,version,dir);checked++;}
      finally {await fs.rm(dir,{recursive:true,force:true,maxRetries:4});}
    }
  }
  assert.ok(checked,'Provide a managed CLI library with '+ids.join(', '));
}

if (require.main===module) forLibraries(['codex','claude','zcode'],async (library,harness,version,dir)=>{
  for (const create of [true,false]) {
    const home=path.join(dir,create?'create':'send');
    await fs.mkdir(home);
    await exercise(library,harness,version,create,home);
  }
}).catch(error=>{console.error(error);process.exitCode=1;});

module.exports={delegation,isolatedPaths,forLibraries};

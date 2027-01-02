'use strict';

// Disposable managed CLIs + isolated loopback models. An edit in an approval
// dialog is not sufficient: verify the real bytes, native event and scope.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {isolatedPaths,forLibraries}=require('./verify-cli-project-threads.cjs');
const {threadModel}=require('./verify-cli-thread-results.cjs');
const {samples}=require('./verify-project-thread-pairs.cjs');
const {startProviderFixture,switchedApiProvider}=require('./provider-fixture.cjs');
const {taskProvider}=require('./task-provider-fixture.cjs');
const {launchTurn}=require('../desktop/bridge.cjs');
const {approvalFor}=require('../desktop/approval-modes.cjs');
const {WorkspaceReviews}=require('../desktop/workspace-review.cjs');
const {LibraryStore}=require('../desktop/library.cjs');

const pinned={codex:['0.117.0'],stepcode:['0.1.8','0.2.0'],gemini:['0.71.1'],qwen:['0.28.6','0.35.1'],
  antigravity:['1.5.28']};
const agents=['codex','claude','gemini','qwen','deepseek','antigravity','stepcode'];
async function exercise(library,harness,version,dir) {
  const source=harness+'@'+version;
  const patch=harness==='codex' && version==='0.117.0';
  const command=harness==='codex' && !patch;
  if (!(pinned[harness]?.includes(version) || samples[harness]?.includes(version))) {
    console.log('No verified native write fixture for',source);
    return;
  }
  const {paths,cwd}=await isolatedPaths(library,harness,version,dir);
  paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH=path.join(dir,'trusted.json');
  const [model,protocol]=threadModel(harness,version);
  const modes=approvalFor(harness,version)?.modes?.text || [];
  const step=harness==='stepcode',denied=step && !modes.includes('step-auto');
  const mode=step ? denied ? undefined : 'step-auto' : 'ask';
  const name=patch?'shared.txt':'undo-test.txt',file=path.join(cwd,name);
  const existing=patch || command || ['deepseek','antigravity','stepcode'].includes(harness);
  const marker=patch?'TASKCASE_REVIEWA':randomUUID();
  const original='task_seed\n';
  if (existing) await fs.writeFile(file,original);
  const events=[],errors=[];
  let issued=false;
  function tool(input) {
    if (issued || !JSON.stringify(input).includes(marker)) return;
    const tools=(input.tools || []).flatMap(t=>t.functionDeclarations || t.function_declarations || t.function || t);
    if (command && tools.some(t=>t.name==='exec_command')) {
      issued=true;
      return {name:'exec_command',args:{cmd:process.platform==='win32' ?
        "Set-Content -LiteralPath './undo-test.txt' -Value 'NEW_CONTENT'" : "printf 'NEW_CONTENT' > ./undo-test.txt",workdir:cwd}};
    }
    const write=tools.find(t=>/^write(_file)?$/i.test(t.name));
    if (!write) return;
    issued=true;
    const args=harness==='antigravity' ? {Path:file,Content:'NEW_CONTENT',Overwrite:true,Append:false} :
      step ? {path:file,content:'NEW_CONTENT'} : {file_path:file,content:'NEW_CONTENT'};
    return {name:write.name,args};
  }
  const gateway=patch ? await taskProvider() : await startProviderFixture(protocol,undefined,undefined,'OK',{id:model},tool);
  const libraryStore=new LibraryStore(path.join(dir,'review-store'));
  try {
    const provider=protocol==='gemini'?await switchedApiProvider(dir,gateway,harness,version):
      {id:'fixture',revision:'1',protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,model,
        ...(harness==='claude' && {claude:{nativeTools:true}})};
    const runId=randomUUID();
    const request={harness,model,runId,chatId:randomUUID(),prompt:marker,approvalMode:mode,approvalVersion:version,
      providerId:provider.id,providerRevision:provider.revision};
    const chat={id:request.chatId,harness,projectId:'test',cwd,model,providerId:provider.id,providerRevision:provider.revision,
      messages:[{id:'q',role:'user',text:marker,parentId:null},
        {id:'a',role:'assistant',status:'done',parentId:'q',harness,reviewId:runId}],headId:'a'};
    const reviews=new WorkspaceReviews(libraryStore);
    const review=await reviews.begin(cwd,request,{chat,replyId:'a',enabled:true});
    assert.ok(review.checkpoints);
    paths.noteFileStart=target=>reviews.beforeWrite(review,target);
    paths.noteWorkspaceRisk=risk=>{if (risk==='shell') review.shell=true; else review.checkpoints.uncertain=true;};
    const turn=launchTurn(paths,request,cwd,event=>{
      events.push(event);
      reviews.observe(review,event);
      if (event.type==='fileChange') reviews.report(review,event);
      if (event.type==='request') Promise.resolve().then(()=>turn.control({type:'respond',requestId:event.requestId,
        decision:event.kind==='approval'?'allow':'cancel'})).catch(err=>errors.push(err.message));
    },provider);
    const timer=setTimeout(()=>void turn.stop(),45000);
    try {await turn.closed;} finally {clearTimeout(timer);}
    assert.deepEqual(errors,[]);
    assert.ok(issued || patch,'No fixture tool for '+source);
    const reports=events.filter(e=>e.type==='fileChange');
    await reviews.finish(review,[file],events.at(-1)?.type || 'error');
    const ctx={entry:{},chatId:chat.id,cwd,current:()=>chat,busy:()=>false,confirm:async()=>true};
    const check=await reviews.rewind.action(ctx,{type:'rewind-preview',runId});
    const saved=await fs.readFile(file,'utf8');
    if (command) {
      assert.equal(check.canApply,false,'Never authorize shell writes');
      assert.equal(reports.length,0);
      assert.ok(saved===original || saved.trim()==='NEW_CONTENT');
      assert.ok(events.some(e=>e.type==='step' && e.title==='执行命令' && ['done','error'].includes(e.status)));
      console.log('PASS',source,saved===original?'command blocked':'shell changed the file','→ no file undo');
      return;
    }
    if (denied) {
      assert.equal(saved,original);
      assert.equal(reports.length,0);
      assert.equal(check.canApply,false);
      assert.ok(events.some(e=>e.type==='error' || e.status==='error'));
      console.log('PASS',source,'denied native write, no report or undo');
      return;
    }
    assert.equal(events.at(-1)?.type,'done',source+' '+(events.at(-1)?.message || 'no result'));
    assert.equal(saved.trim(),patch?'task_from_A':'NEW_CONTENT',source);
    assert.deepEqual(reports.map(r=>path.resolve(cwd,r.path)),[file],source);
    assert.equal(check.canApply,true,source+' '+JSON.stringify(check));
    assert.equal(await fs.readFile(file,'utf8'),saved);
    const result=await reviews.rewind.action(ctx,{type:'rewind-apply',runId,token:check.token});
    assert.equal(result.state,'applied',JSON.stringify(result));
    if (existing) assert.equal(await fs.readFile(file,'utf8'),original);
    else await assert.rejects(fs.access(file),{code:'ENOENT'});
    console.log('PASS',source,'native write → verified file → preview → confirmed undo');
  } finally {libraryStore.close();await gateway.close();}
}

if (require.main===module) forLibraries(agents,exercise).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={exercise,agents};

'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os');
const path=require('node:path');
const fs=require('node:fs/promises');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {profile}=require('../scripts/backup-fixture.cjs');
const {diff}=require('../renderer/conversation-sync.js');
const {taskText}=require('../renderer/project-thread-state.js');
const {placement}=require('./project-thread-placement.cjs');
const {ThreadWorkspaces}=require('./project-thread-workspaces.cjs');
const {SharedConversations}=require('./shared-conversations.cjs');
const {TurnOutputs}=require('./artifacts.cjs');
const {deliveryAction,digest}=require('./artifact-delivery.cjs');

const chatAt=(state,id)=>state.chats.find(c=>c.id===id);
const read=name=>fs.readFile(name,'utf8');
const owner=11,peer=12;
const report='评审.md';

// Exercise the IPC handler with the real conversation journal, workspace
// registry, project permissions and SQLite artifact evidence. Only native
// window, picker and shell interactions are replaced by test doubles.
async function fixture(t) {
  const tmp=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(tmp,'cognix-placement-'));
  const cwd=path.join(root,'当前 项目');
  await fs.mkdir(cwd);
  const c=await profile(path.join(root,'应用数据'));
  t.after(async()=>{
    c.library.close();
    if (path.dirname(root)===tmp && path.basename(root).startsWith('cognix-placement-') && await fs.realpath(root)===root)
      await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  });
  c.projects.approvedDirectories.add(cwd);
  const projectId=(await c.projects.change({type:'create',name:'评审',directory:cwd})).projects[0].id;
  const workspace=path.join(c.dataDirectory,'workspace');
  const store=c.projects.threadWorkspaces=new ThreadWorkspaces({data:c.dataDirectory,workspace});
  const ctx={...c,workspace,store,privacy:{prefs:{historyEnabled:true,internalThreads:true}},
    entry:{id:owner,win:{isDestroyed:()=>false}},t:zh=>zh,dialog:{},shell:{}};
  const {shared}=ctx;
  const chat=(id,harness='codex')=>({id,title:id,projectId,cwd,harness,messages:[],headId:null,draft:''});
  await shared.commit({edits:[{id:'source',create:chat('source')}]});
  const ipc=(action,input={},window=owner)=>placement({...ctx,entry:{...ctx.entry,id:window}},action,
    {projectId,cwd,chatId:'source',...input});
  const at=id=>chatAt(shared.current,id);
  async function reserve(ids=['left','right'],tag='first',mode='copy') {
    const targets=ids.map((chatId,i)=>({chatId,harness:['qwen','claude','codex'][i],
      runId:'run-'+chatId,replyId:'reply-'+chatId,headId:null,create:true}));
    const plan={chatId:'source',headId:at('source').headId,runId:'run-'+tag,
      threadGroup:{replyId:'answer-'+tag,targets,placement:mode}};
    await shared.reserve(plan,owner);
    return plan;
  }
  const prepare=(plan,files,extra={},window)=>ipc('prepare',{runId:plan.runId,files,...extra},window);
  async function commit(plan,spaces,files,change=()=>{},window=owner) {
    const base=await shared.read(),next=structuredClone(base);
    const {targets,replyId}=plan.threadGroup;
    function turn(c,id,runId,question,reply) {
      const user={role:'user',id:'q-'+id,parentId:c.headId,text:'核对报告',...question};
      c.messages.push(user,{role:'assistant',id,parentId:user.id,text:'',harness:c.harness,
        pendingRunId:runId,runApprovalMode:'ask',status:'pending',...reply});
      c.headId=id;
    }
    turn(chatAt(next,'source'),replyId,plan.runId,{},{
      threadBatch:{placement:plan.threadGroup.placement},threadLinks:targets.map(({chatId,replyId})=>({chatId,replyId}))});
    for (const [i,item] of targets.entries()) {
      const child={...chat(item.chatId,item.harness),threadWorkspace:structuredClone(spaces[i])};
      const threadTask={prompt:'检查',files:files[i]};
      turn(child,item.replyId,item.runId,{threadTask,text:taskText(threadTask),threadSource:{chatId:'source',replyId}});
      next.chats.push(child);
    }
    change(next);
    return shared.commit(diff(base,next),{source:window});
  }
  const close=async plan=>{
    for (const {runId} of [plan,...plan.threadGroup.targets]) await shared.finishRun(runId,owner);
  };
  return {root,cwd,ctx,shared,store,workspace,at,ipc,reserve,prepare,commit,close};
}

test('project file picker and preparation reject stale, redirected and out-of-project selections',async t=>{
  const {root,cwd,ctx,ipc,reserve,prepare,shared,store,commit,close}=await fixture(t);
  const under=path.join(cwd,'资料');
  await fs.mkdir(under);
  await fs.writeFile(path.join(under,report),'稿件');
  const outside=path.join(root,'其他.md');
  await fs.writeFile(outside,'unrelated');
  await fs.symlink(root,path.join(cwd,'jump'),process.platform==='win32' ? 'junction' : 'dir');
  await fs.writeFile(path.join(cwd,'.env'),'excluded');
  assert.equal((await ipc('inspect')).git,false);
  for (const patch of [{projectId:'other'},{cwd:root},{chatId:'other'}]) await assert.rejects(ipc('inspect',patch));
  for (const pref of ['historyEnabled','internalThreads']) {
    ctx.privacy.prefs[pref]=false;
    await assert.rejects(ipc('inspect'));
    ctx.privacy.prefs[pref]=true;
  }
  ctx.dialog.showOpenDialog=async()=>({canceled:true,filePaths:[outside]});
  assert.deepEqual(await ipc('choose'),[]);
  ctx.dialog.showOpenDialog=async()=>({filePaths:[outside]});
  await assert.rejects(ipc('choose'));
  ctx.dialog.showOpenDialog=async(win,options)=>{
    assert.equal(options.defaultPath,cwd);
    assert.ok(options.properties.includes('noResolveAliases'));
    return {filePaths:[path.join(under,report)]};
  };
  const selected=await ipc('choose');
  assert.deepEqual(selected,['资料/'+report]);
  const plan=await reserve();
  for (const files of [[selected],[selected,[],[]],[selected,[outside]],[selected,['../其他.md']],
    [selected,['jump/其他.md']],[selected,['.env']],[selected,Array(65).fill('x')]])
    await assert.rejects(prepare(plan,files));
  await assert.rejects(prepare(plan,[selected,[]],{runId:'foreign'}));
  await assert.rejects(prepare(plan,[selected,[]],{},peer));
  assert.equal(store.pending.size,0);
  const files=[selected,[]],spaces=await prepare(plan,files);
  assert.deepEqual(spaces.map(m=>Object.keys(m).sort()),[['id','mode'],['id','mode']]);
  await assert.rejects(prepare(plan,files));
  await assert.rejects(commit(plan,spaces,files,()=>{},peer));
  await assert.rejects(commit(plan,spaces,files,s=>{chatAt(s,'left').threadWorkspace=spaces[1];}));
  await assert.rejects(commit(plan,spaces,[[],selected]));
  assert.equal((await shared.file.read()).chats.length,1);
  await commit(plan,spaces,files);
  assert.equal(store.pending.size,0);
  const [a,b]=spaces.map(m=>path.join(store.root,m.id));
  assert.equal(await read(path.join(a,'资料',report)),'稿件');
  assert.deepEqual(await fs.readdir(b),['.cognix-output']);
  assert.equal(await read(outside),'unrelated');
  await close(plan);
  const before=await shared.read();
  for (const rewrite of [c=>{delete c.threadWorkspace;},c=>{c.threadWorkspace=spaces[1];},
    c=>{c.cwd=root;},c=>{c.projectId=null;}]) {
    const copy=structuredClone(before);
    rewrite(chatAt(copy,'left'));
    await assert.rejects(shared.commit(diff(before,copy),{source:peer}));
    assert.deepEqual(await shared.file.read(),before);
  }
});

test('a lease fixes the placement mode and binds the exact inspected Git baseline across restart',async t=>{
  const {cwd,store,reserve,ipc,prepare,commit,close,ctx,workspace,shared}=await fixture(t);
  const git=async(...args)=>(await exec('git',['-c','commit.gpgSign=false','-c','core.hooksPath=/dev/null',
    '-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd,windowsHide:true})).stdout.trim();
  await git('init','-b','main');
  await fs.writeFile(path.join(cwd,report),'已提交');
  await git('add',report);
  await git('commit','-m','baseline');
  await fs.writeFile(path.join(cwd,report),'未提交');
  const {head,dirty}=await ipc('inspect');
  assert.equal(head,await git('rev-parse','HEAD'));
  assert.equal(dirty,true);
  const files=[[]];
  const serial=await reserve(['sequential'],'serial','serial');
  await assert.rejects(prepare(serial,files,{mode:'git',base:head}));
  await close(serial);
  const plan=await reserve(['worktree'],'git','git');
  await assert.rejects(prepare(plan,files,{base:'main'}));
  await assert.rejects(prepare(plan,[[report]],{base:head}));
  const markers=await prepare(plan,files,{base:head});
  assert.deepEqual(markers[0],{id:markers[0].id,mode:'git',base:head});
  await assert.rejects(commit(plan,markers,files,s=>{chatAt(s,'worktree').threadWorkspace.base='0'.repeat(40);}));
  await commit(plan,markers,files);
  await close(plan);
  const restored=chatAt(await new SharedConversations(shared.file).read(),'worktree');
  ctx.projects.threadWorkspaces=new ThreadWorkspaces({workspace});
  const directory=await ctx.projects.runDirectory(restored,workspace);
  assert.equal(directory,path.join(store.root,markers[0].id));
  assert.equal(await read(path.join(directory,report)),'已提交');
  assert.equal(await read(path.join(cwd,report)),'未提交');
  assert.equal(await git('-C',directory,'rev-parse','--abbrev-ref','HEAD'),'HEAD');
});

test('losing the reservation while materializing or after preparation rolls back only that window',async t=>{
  const {ctx,store,reserve,shared,prepare}=await fixture(t);
  const first=await reserve();
  const original=store.prepare.bind(store);
  t.mock.method(store,'prepare',async input=>{
    const rows=await original(input);
    await assert.rejects(prepare(first,[[],[]]));
    await shared.interrupt(owner);
    return rows;
  },{times:1});
  await assert.rejects(prepare(first,[[],[]]));
  assert.equal(shared.leases.size,0);
  assert.deepEqual(await fs.readdir(store.root),[]);
  const second=await reserve();
  await prepare(second,[[],[]]);
  await shared.interrupt(peer);
  assert.equal(store.pending.size,2);
  await shared.interrupt(ctx.entry.id);
  assert.equal(store.pending.size,0);
  assert.deepEqual(await fs.readdir(store.root),[]);
  assert.equal((await shared.file.read()).chats.length,1);
});

for (const failure of ['write','read']) test('a failed group '+failure+' preserves the durable side of the commit',async t=>{
  const {store,reserve,shared,prepare,commit,close}=await fixture(t);
  const plan=await reserve(),files=[[],[]],markers=await prepare(plan,files);
  t.mock.method(shared.file,failure,async()=>{throw Error('simulated journal failure');},{times:1});
  await assert.rejects(commit(plan,markers,files),/simulated journal failure/);
  await close(plan);
  assert.equal(store.pending.size,0);
  assert.equal(shared.leases.size,0);
  const state=await shared.file.read();
  if (failure==='write') {
    assert.deepEqual(await fs.readdir(store.root),[]);
    assert.equal(state.chats.length,1);
  } else {
    assert.equal(state.chats.length,3);
    for (const child of state.chats.filter(c=>c.threadWorkspace)) {
      assert.equal(child.messages.at(-1).threadInterrupted,true);
      assert.ok((await fs.stat(path.join(store.root,child.threadWorkspace.id))).isDirectory());
    }
  }
});

test('cleanup rechecks the actual workspace, live run and terminal after native confirmation and persists a tombstone',async t=>{
  const {ctx,store,workspace,reserve,prepare,commit,close,at,shared,ipc,cwd}=await fixture(t);
  await fs.writeFile(path.join(cwd,report),'原件');
  const plan=await reserve(),files=[[],[]],markers=await prepare(plan,files);
  await commit(plan,markers,files);
  const left={chatId:'left',id:markers[0].id},directory=path.join(store.root,left.id);
  const right=path.join(store.root,markers[1].id);
  const opened=[];
  ctx.shell.openPath=async name=>{opened.push(name);return '';};
  await assert.rejects(ipc('show',{...left,id:markers[1].id}));
  await ipc('show',left);
  assert.deepEqual(opened,[directory]);
  ctx.dialog.showMessageBox=async()=>({response:1});
  await assert.rejects(ipc('remove',left),/停止/);
  await close(plan);
  ctx.dialog.showMessageBox=async(win,options)=>{
    assert.equal(options.defaultId,0);
    assert.equal(options.cancelId,0);
    assert.ok(options.detail.includes(directory));
    return {response:0};
  };
  assert.equal(await ipc('remove',left),false);
  ctx.dialog.showMessageBox=async()=>{
    await shared.reserve({chatId:'left',headId:at('left').headId,runId:'later'},peer);
    return {response:1};
  };
  await assert.rejects(ipc('remove',left),/停止/);
  await shared.finishRun('later',peer);
  ctx.dialog.showMessageBox=async()=>({response:1});
  ctx.terminals.sessions.set('live',{proc:{},info:{cwd:directory}});
  await assert.rejects(ipc('remove',left),/停止/);
  ctx.terminals.sessions.clear();
  assert.equal(await ipc('remove',left),true);
  const restarted=new SharedConversations(shared.file);
  const restored=chatAt(await restarted.read(),'left');
  assert.deepEqual(restored.threadWorkspace,{mode:'copy',unavailable:true});
  await assert.rejects(restarted.reserve({chatId:'left',headId:restored.headId,runId:'later'},peer));
  await assert.rejects(ctx.projects.runDirectory(restored,workspace));
  await assert.rejects(ipc('show',left));
  await assert.rejects(fs.stat(directory),{code:'ENOENT'});
  assert.ok((await fs.stat(right)).isDirectory());
  assert.equal(await read(path.join(cwd,report)),'原件');
});

async function deliveries(t) {
  const f=await fixture(t);
  const {ctx,shared,store}=f;
  const plan=await f.reserve(['left','right','unmarked']);
  const files=[[],[],[]],markers=await f.prepare(plan,files);
  await f.commit(plan,markers,files);
  const before=await shared.read(),done=structuredClone(before),refs=[];
  const result=(id,artifacts={})=>{
    const reply=chatAt(done,id).messages.at(-1);
    Object.assign(reply,{status:'done',text:'完成',...artifacts});
    delete reply.pendingRunId;
  };
  result('source');
  for (const [i,item] of plan.threadGroup.targets.entries()) {
    const {chatId,replyId}=item;
    const directory=path.join(store.root,markers[i].id);
    const job=new TurnOutputs(directory,item);
    await fs.writeFile(path.join(directory,report),chatId);
    job.add(report);
    const output=await ctx.artifacts.finish(job);
    result(chatId,output);
    refs.push({chatId,replyId,digest:digest(chatId),artifactId:output.artifacts[0].id});
  }
  await shared.commit(diff(before,done),{source:owner});
  await f.close(plan);
  const saved=await deliveryAction(ctx,'keep',refs[0]);
  await deliveryAction(ctx,'mark',refs[1]);
  await fs.writeFile(path.join(store.root,markers[0].id,report),'after delivery');
  const replyId=plan.threadGroup.replyId;
  const list=()=>f.ipc('deliveries',{replyId});
  const next=await f.reserve(['merge'],'combine');
  const combine=(items,options={})=>f.prepare(next,[[]],{merge:{replyId,items},...options});
  return {...f,refs,saved,list,combine,next,replyId,markers};
}

test('the merger uses only verified replies and versions in the chosen order, including same-name files',async t=>{
  const {refs,list,combine,next,replyId,store,commit,close}=await deliveries(t);
  const rows=await list();
  assert.deepEqual(rows.map(r=>[r.chatId,r.retained,r.current]),[['left',true,false],['right',false,true]]);
  assert.ok(rows.every(r=>r.name===report && !r.path && !r.directory && !r.data && !r.runId));
  const [left,right]=rows;
  const a={...left,version:'snapshot'},b={...right,version:'current'};
  for (const items of [
    [],[a,a],[{...a,version:'current'}],[{...b,version:'snapshot'}],[{...a,version:'latest'}],
    [{...a,name:'changed.md'}],[{...a,digest:b.digest}],[{...a,replyId:b.replyId}],
    [{...a,chatId:b.chatId}],[{...b,...refs[2]}],[{...a,artifactId:b.artifactId}],
  ]) await assert.rejects(combine(items));
  await assert.rejects(combine([a],{files:[[report]]}));
  await assert.rejects(combine([a],{merge:{replyId:replyId+'-other',items:[a]}}));
  assert.equal(store.pending.size,0);
  const markers=await combine([b,a]);
  const directory=path.join(store.root,markers[0].id);
  const inputs=['inputs/1/'+report,'inputs/2/'+report];
  assert.deepEqual(await Promise.all(inputs.map(file=>read(path.join(directory,file)))),['right','left']);
  await assert.rejects(commit(next,markers,[[inputs[0]]]));
  await commit(next,markers,[inputs]);
  await close(next);
  assert.equal(await read(path.join(directory,inputs[1])),'left');
});

test('a retained or current version withdrawn after listing is never substituted at merge time',async t=>{
  const {ctx,saved,list,combine,store,markers,close,next}=await deliveries(t);
  const [left,right]=await list();
  await deliveryAction(ctx,'forget',saved);
  await fs.writeFile(path.join(store.root,markers[1].id,report),'changed on disk');
  await assert.rejects(combine([{...left,version:'snapshot'}]));
  await assert.rejects(combine([{...right,version:'current'}]));
  assert.deepEqual(await list(),[]);
  assert.equal(store.pending.size,0);
  await close(next);
});

for (const version of ['snapshot','current']) test('revoking the selected '+version+' during preparation rolls back the pending merge',async t=>{
  const {ctx,saved,list,combine,store,close,next,markers}=await deliveries(t);
  const [left,right]=await list(),before=await fs.readdir(store.root);
  const prepare=store.prepare.bind(store);
  let changed=false;
  t.mock.method(store,'prepare',async input=>{
    const rows=await prepare(input);
    if (version==='snapshot') await deliveryAction(ctx,'forget',saved);
    else await fs.writeFile(path.join(store.root,markers[1].id,report),'changed during preparation');
    changed=true;
    return rows;
  });
  await assert.rejects(combine([{...(version==='snapshot' ? left : right),version}]));
  assert.equal(changed,true);
  assert.equal(store.pending.size,0);
  assert.deepEqual(await fs.readdir(store.root),before);
  await close(next);
});

test('revocation between successful preparation and the durable group commit prevents dispatch',async t=>{
  const {ctx,saved,list,combine,store,commit,close,next,shared}=await deliveries(t);
  const [left]=await list(),before=await fs.readdir(store.root);
  const markers=await combine([{...left,version:'snapshot'}]);
  assert.equal(store.pending.size,1);
  await deliveryAction(ctx,'forget',saved);
  await assert.rejects(commit(next,markers,[['inputs/1/'+report]]));
  await close(next);
  assert.equal(store.pending.size,0);
  assert.deepEqual(await fs.readdir(store.root),before);
  assert.equal(chatAt(await shared.file.read(),'merge'),undefined);
});

test('the same merge transaction cannot erase the originating batch or invalidate its chosen reply',async t=>{
  const {list,combine,store,commit,close,next,shared,replyId}=await deliveries(t);
  const [left]=await list(),before=await shared.file.read();
  const markers=await combine([{...left,version:'snapshot'}]);
  const files=[['inputs/1/'+report]];
  for (const change of [
    s=>{chatAt(s,'source').messages.find(m=>m.id===replyId).threadLinks=[];},
    s=>{delete chatAt(s,left.chatId).messages[0].threadSource;},
    s=>{chatAt(s,left.chatId).messages.at(-1).status='error';},
  ]) {
    await assert.rejects(commit(next,markers,files,change),String(change));
    assert.deepEqual(await shared.file.read(),before);
  }
  await close(next);
  assert.equal(store.pending.size,0);
});

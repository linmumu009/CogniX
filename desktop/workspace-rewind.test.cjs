'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {WorkspaceReviews}=require('./workspace-review.cjs');
const {LibraryStore}=require('./library.cjs');
const {writeAll}=require('./workspace-rewind-write.cjs');
const {capture,hash,shellStep}=require('./workspace-checkpoints.cjs');

const original=Buffer.from('\ufeff会议预算 42 万\r\n');
async function setup(t,harness='codex',repository=false) {
  const temp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-restore-')));
  const cwd=path.join(temp,'项目 1');
  await fs.mkdir(cwd);
  const file=name=>path.join(cwd,name);
  const read=name=>fs.readFile(file(name),'utf8');
  const write=(name,text)=>fs.writeFile(file(name),text);
  const library=new LibraryStore(path.join(temp,'library'));
  t.after(async()=>{library.close();await fs.rm(temp,{force:true,recursive:true,maxRetries:3});});
  const git=(...args)=>exec('git',['-C',cwd,...args],{windowsHide:true}).then(({stdout})=>stdout);
  await write('a.txt',original);
  await write('b.md','before');
  if (repository) {
    await git('init');
    await git('config','core.autocrlf','false');
    await git('add','.');
    await git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','before');
  }
  const store=new WorkspaceReviews(library),db=library.database();
  const runId=randomUUID();
  const chat={id:'chat',harness,projectId:'p',cwd,providerId:'custom',providerRevision:'r1',model:'example',
    messages:[{id:'q',role:'user',text:'edit',parentId:null},
      {id:'a',role:'assistant',status:'done',parentId:'q',harness,reviewId:runId,sessionId:'z-session'}],headId:'a'};
  const ctx={entry:{},chatId:chat.id,cwd,current:()=>chat,busy:()=>false,confirm:async()=>true};
  const begin=()=>store.begin(cwd,{runId,chatId:chat.id,harness},{enabled:true,chat,replyId:'a'});
  const report=(turn,name,operation='update',extra={})=>store.report(turn,{type:'fileChange',path:file(name),operation,...extra});
  const finish=(turn,observed=[],outcome='done')=>store.finish(turn,observed,outcome);
  const preview=()=>store.rewind.action(ctx,{type:'rewind-preview',runId});
  const apply=(token,who=ctx)=>store.rewind.action(who,{type:'rewind-apply',runId,token});
  return {ctx,chat,store,db,cwd,file,write,read,git,runId,begin,report,finish,preview,apply};
}
test('one confirmation restores exact BOM/CRLF bytes, handles deletion and addition, and keeps chat history unchanged',async t=>{
  const {cwd,ctx,write,read,file,chat,db,begin,report,finish,preview,apply}=await setup(t);
  const before=structuredClone(chat);
  const turn=await begin();
  await write('a.txt','changed');report(turn,'a.txt');
  await fs.unlink(file('b.md'));report(turn,'b.md','delete');
  await write('new.txt','new');report(turn,'new.txt','add');
  await finish(turn,['new.txt']);
  const check=await preview();
  assert.equal(check.canApply,true,JSON.stringify(check));
  assert.deepEqual(check.rows.map(row=>row.action),['restore','recreate','remove']);
  assert.equal(await read('a.txt'),'changed');
  assert.doesNotMatch(JSON.stringify(check),/before|base64|digest|custom|example/);
  await assert.rejects(apply(check.token,{...ctx,entry:{}}),/变化/);
  ctx.confirm=async()=>false;
  assert.equal((await apply(check.token)).reason,'cancelled');
  assert.equal(await read('new.txt'),'new');
  await assert.rejects(apply(check.token),/变化/);
  ctx.confirm=async()=>true;
  const result=await apply((await preview()).token);
  assert.equal(result.state,'applied',JSON.stringify(result));
  assert.deepEqual(result.folders,[]);
  assert.deepEqual(await fs.readFile(file('a.txt')),original);
  assert.equal(await read('b.md'),'before');
  assert.deepEqual((await fs.readdir(cwd)).sort(),['a.txt','b.md']);
  assert.equal((await preview()).reason,'applied');
  assert.equal(db.prepare('SELECT data FROM workspace_rewinds').get().data,'');
  assert.deepEqual(chat,before);
});
test('same-size edits and edits made inside confirmation block the WHOLE batch, including eligible files',async t=>{
  for (const phase of ['before-preview','inside-dialog','replace','busy','model','history','version']) {
    const {write,read,file,chat,ctx,begin,report,finish,preview,apply}=await setup(t);
    const turn=await begin();
    for (const name of ['a.txt','b.md']) {await write(name,'42 万');report(turn,name);}
    await finish(turn);
    if (phase==='before-preview') await write('b.md','38 万');
    const p=await preview();
    if (phase==='before-preview') {
      assert.equal(p.canApply,false);assert.equal(p.rows[1].reason,'changed');
    } else {
      assert.ok(p.canApply,JSON.stringify(p));
      ctx.confirm=async()=>{
        if (phase==='inside-dialog') await write('b.md','38 万');
        if (phase==='replace') {await fs.rename(file('b.md'),file('saved'));await write('b.md','42 万');}
        if (phase==='model') chat.model='other';
        if (phase==='history') chat.headId='q';
        if (phase==='version') chat.providerRevision='r2';
        if (phase==='busy') ctx.busy=()=>true;
        return true;
      };
      if (phase==='busy') await assert.rejects(apply(p.token),/变化/);
      else assert.equal((await apply(p.token)).canApply,false);
    }
    assert.equal(await read('a.txt'),'42 万');
    assert.equal(await read('b.md'),['before-preview','inside-dialog'].includes(phase) ? '38 万' : '42 万');
  }
});
test('terminal tool variants block undo even with an unrelated localized title',()=>{
  for (const name of ['PowerShell','pwsh','execute','shell_command','command_execution','commandExecution','终端命令']) {
    assert.ok(shellStep({type:'step',kind:name,title:'other'}));
    assert.ok(shellStep({type:'step',kind:'tool',title:name}));
  }
  assert.equal(shellStep({type:'step',kind:'edit',title:'shell.md'}),false);
});

test('a chained command on a Step edit blocks batch undo without logging command text',async t=>{
  const {store,write,read,begin,report,finish,preview}=await setup(t,'stepcode');
  const turn=await begin();
  const decode=require('../native/events.cjs').createDecoder('stepcode');
  const events=decode({type:'record',line:JSON.stringify({type:'tool_execution_start',
    toolName:'write_file',toolCallId:'w',args:{path:'a.txt',then_run:'PRIVATE_FOLLOWUP',content:'PRIVATE_CONTENT'}})});
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE_/);
  assert.ok(events.some(shellStep));
  for (const event of events) store.observe(turn,event);
  await write('a.txt','user');
  report(turn,'a.txt');
  await finish(turn,['a.txt'],'done');
  assert.equal((await preview()).canApply,false);
  assert.equal(await read('a.txt'),'user');
});

test('a watcher, shell, link, hidden file, missing original, interrupted turn or overlapping task never grants restoration',async t=>{
  for (const mode of ['observed','shell','hardlink','private','missing','interrupted','overlap','moved','disabled','late']) {
    const {store,cwd,write,read,file,begin,report,finish,preview}=await setup(t);
    if (mode==='hardlink') await fs.link(file('b.md'),file('hard.md'));
    if (mode==='private') await write('.env','NOT-A-CREDENTIAL');
    const turn=await begin();
    let peer;
    if (mode==='overlap') peer=await store.begin(cwd,{runId:'peer',chatId:'other',harness:'qwen'});
    await write('a.txt','edited');report(turn,'a.txt');
    if (mode==='late') {
      await turn.checkpoints.post.get('a.txt').after;
      await write('a.txt','user edit');
    }
    if (mode==='shell') store.observe(turn,{type:'step',kind:'tool',title:'Bash'});
    if (mode==='disabled') store.rewind.clear();
    const name=mode==='private' ? '.env' : mode==='missing' ? 'unknown.md' : 'b.md';
    await write(name,'other');
    if (mode!=='observed') report(turn,name,'update',mode==='moved' ? {moveTo:'other.md'} : {});
    if (peer) await store.finish(peer,[],'done');
    await finish(turn,[name],mode==='interrupted' ? 'cancelled' : 'done');
    const p=await preview();
    assert.equal(p.canApply,false,mode+': '+JSON.stringify(p));
    assert.equal(p.token,undefined);
    assert.equal(await read(name),'other');
  }
});
test('preexisting Git staged and unstaged edits are preserved exactly; a changed branch or index blocks approval',async t=>{
  for (const phase of ['unchanged','branch','index']) {
    const {git,write,read,begin,report,finish,preview,apply}=await setup(t,'codex',true);
    await write('a.txt','already staged');await git('add','a.txt');await write('a.txt','user working copy\r\n');
    const turn=await begin();
    await write('a.txt','agent');report(turn,'a.txt');
    await finish(turn);
    const p=await preview();
    assert.ok(p.canApply,JSON.stringify(p));
    if (phase==='branch') await git('checkout','-b','another');
    if (phase==='index') await git('add','a.txt');
    const result=await apply(p.token);
    if (phase==='unchanged') {
      assert.equal(result.state,'applied',JSON.stringify(result));
      assert.equal(await read('a.txt'),'user working copy\r\n');
      assert.equal(await git('show',':a.txt'),'already staged');
    } else {
      assert.equal(result.reason || result.rows[0].reason,'index');
      assert.equal(await read('a.txt'),'agent');
    }
  }
});
test('pre-write evidence proves a new path, but a user edit before permission invalidates the earlier baseline',async t=>{
  for (const edited of [false,true]) {
    const {store,file,write,begin,report,finish,preview,apply,read}=await setup(t,'qwen');
    const turn=await begin();
    const name=edited?'a.txt':'新建文件.md';
    if (edited) await write(name,'saved by user');
    store.beforeWrite(turn,file(name));
    await turn.checkpoints.pending.get(name);
    await write(name,'agent');
    report(turn,name,'write');
    await finish(turn);
    const check=await preview();
    assert.equal(check.canApply,!edited,JSON.stringify(check));
    if (!edited) {
      assert.equal(check.rows[0].action,'remove');
      assert.equal((await apply(check.token)).state,'applied');
      await assert.rejects(read(name),{code:'ENOENT'});
    } else assert.equal(check.rows[0].reason,'changed');
  }
});
test('neither a missing native ZCode session nor an ignored file can be undone',async t=>{
  for (const mode of ['no-session','no-preview','ignored']) {
    const {store,write,begin,report,finish,preview}=await setup(t,mode==='ignored'?'codex':'zcode',mode==='ignored');
    if (mode==='ignored') await write('.gitignore','ignored.md\n');
    const turn=await begin();
    if (mode==='no-preview') store.observe(turn,{type:'session',sessionId:'z-session'});
    const name=mode==='ignored'?'ignored.md':'a.txt';
    await write(name,'after');report(turn,name,mode==='ignored'?'add':'update',{nativeCheckpoint:mode==='no-session'});
    await finish(turn);
    assert.equal((await preview()).canApply,false,mode);
  }
});
test('checkpoints require matching ZCode native evidence and session; expiry and chat deletion invalidate them',async t=>{
  const {store,db,chat,write,begin,report,finish,preview}=await setup(t,'zcode');
  const turn=await begin();
  store.observe(turn,{type:'session',sessionId:'z-session'});
  await write('a.txt','changed');report(turn,'a.txt','update',{nativeCheckpoint:true});
  await finish(turn);
  assert.equal((await preview()).native,true);
  chat.messages[1].sessionId='other';
  assert.equal((await preview()).reason,'scope');
  chat.messages[1].sessionId='z-session';
  db.prepare('UPDATE workspace_rewinds SET created=?').run(Date.now()-8*86400_000);
  assert.equal((await preview()).reason,'missing');
  store.dropChat(chat.id);
  assert.equal(db.prepare('SELECT count(*) n FROM workspace_rewinds').get().n,0);
});
test('compensation restores the first file if the next changes after recheck; never overwrites a concurrent save',async t=>{
  for (const mode of ['second','commit','conflict']) {
    const {cwd,write,read}=await setup(t);
    const rows=[];
    for (const name of ['a.txt','b.md']) {
      await write(name,'after');
      const {bytes,...post}=await capture(cwd,name);
      rows.push({path:name,post,mode:post.mode,action:'restore',data:Buffer.from('before').toString('base64'),digest:hash('before')});
    }
    const marks=[];
    const result=await writeAll(cwd,rows,{
      guard(){},
      recheck:async()=>{if (mode==='second') await write('b.md','user');},
      persist(state) {
        marks.push(state);
        if (state==='applied') {
          if (mode==='conflict') require('node:fs').writeFileSync(path.join(cwd,'a.txt'),'concurrent');
          throw Error('disk full');
        }
      },
    });
    assert.equal(marks[0],'applying');
    assert.equal(result.state,mode==='conflict' ? 'recovery' : 'rolledBack',JSON.stringify(result));
    assert.equal(await read('a.txt'),mode==='conflict' ? 'concurrent' : 'after');
    assert.equal(await read('b.md'),mode==='second' ? 'user' : 'after');
    if (mode==='conflict') assert.ok(result.folders.length);
    else assert.deepEqual(result.folders,[]);
  }
});

'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {profile,seed,png}=require('../scripts/backup-fixture.cjs');
const {ChatVault,lockedChat,validateEnvelope}=require('./chat-vault.cjs');
const {artifactComments}=require('./artifact-comments.cjs');
const password='长密码 phrase 17', wrong='wrong-passphrase';

async function fixture(t) {
  const parent=await fs.realpath(os.tmpdir()),dir=await fs.mkdtemp(path.join(parent,'cognix-chat-vault-'));
  const s=await profile(path.join(dir,'profile'));
  t.after(async()=>{
    s.library.close();
    if (path.dirname(dir)===parent && path.basename(dir).startsWith('cognix-chat-vault-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  });
  await seed(s);
  s.vault=new ChatVault(s);
  return s;
}

test('locking the last branch takes the detached text out of plaintext and restores it only on unlock',async t=>{
  const s=await fixture(t),shared=s.shared;
  const source={id:'removed',messages:[{id:'q',role:'user',text:'only-in-detached-history',parentId:null},
    {id:'r',role:'assistant',text:'finished',parentId:'q',status:'done'}],headId:'r',title:'Source',draft:''};
  const c={id:'branch',messages:[],headId:null,harness:'claude',title:'Branch',draft:''};
  const {inheritExchanges,linkDisplayHistory,sideChatContext,displayConversationPath}=require('../renderer/conversation.js');
  let n=0;
  inheritExchanges(c,sideChatContext(source),()=>String(++n),source);
  linkDisplayHistory(c,source,'r');
  await shared.commit({edits:[source,c].map(create=>({id:create.id,create}))});
  await shared.commit({edits:[{id:source.id,remove:true}]});
  assert.equal((await shared.read()).historySnapshots.length,1);
  await s.vault.lock(c.id,password);
  assert.doesNotMatch(await fs.readFile(shared.file.index.filename,'utf8'),/only-in-detached-history/);
  await s.vault.unlock(c.id,password);
  const state=await shared.read();
  assert.equal(state.historySnapshots.length,1);
  assert.equal(displayConversationPath(c,state.chats,c.headId,state.historySnapshots)[0].text,'only-in-detached-history');
});

test('scrypt/GCM locks all versions, images, review and artifact metadata; read-only display never publishes plaintext',async t=>{
  const s=await fixture(t),id='chat-a';
  const original=structuredClone((await s.shared.read()).chats[0]);
  const art=original.messages[2].artifacts[0].id;
  const hash=original.draftFiles[0].imageHash;
  await assert.rejects(s.vault.lock(id,'short'),/密码/);
  s.shared.leases.set(id,{runId:'running'});
  await assert.rejects(s.vault.lock(id,password),/结束/);
  s.shared.leases.clear();
  await s.vault.lock(id,password);
  assert.deepEqual((await s.shared.read()).chats[0],lockedChat(id));
  await assert.rejects(fs.access(path.join(s.shared.file.directory,hash)));
  assert.throws(()=>s.artifacts.lookup(art));
  assert.deepEqual(s.reviews.action(null,id,{type:'list'}),[]);
  const before=await fs.readFile(s.shared.file.index.filename,'utf8');
  const dbbytes=await fs.readFile(path.join(s.library.directory,'materials.sqlite'));
  // Explicit Space pages and library copies in the seed are independent.
  for (const secret of ['新版回答','原成果旁的评论','行内批注','native-goal','fixture-identity','等候的追问',password]) {
    assert.equal(before.includes(secret),false,secret);
    assert.equal(dbbytes.includes(Buffer.from(secret)),false,secret);
  }
  await assert.rejects(s.vault.unlock(id,wrong),/密码不正确/);
  const view=await s.vault.view(id,password);
  assert.deepEqual(view.chat,original);
  assert.equal(view.images[hash],png.dataUrl);
  view.chat.title='意外修改';assert.equal(await fs.readFile(s.shared.file.index.filename,'utf8'),before);
  assert.equal((await s.shared.read()).chats[0].sealed,true);
  await s.vault.unlock(id,password);
  assert.deepEqual((await s.shared.read()).chats[0],original);
  assert.equal((await s.shared.file.loadImage(original.draftFiles[0])).dataUrl,png.dataUrl);
  assert.equal(artifactComments(s.artifacts,art)[0].text,'原成果旁的评论');
  assert.equal(s.artifacts.lookup(art).identity,'fixture-identity');
  const detail=s.reviews.action(s.dataDirectory,id,{type:'get',runId:'review-1'});
  assert.equal(detail.sameDirectory,true);assert.equal(detail.notes[0].text,'行内批注');
  assert.equal(s.vault.db().prepare('SELECT count(*) AS n FROM chat_vault').get().n,0);
});

test('original PDFs survive draft persistence, backup and encrypted chat restore with exact bytes',async t=>{
  const s=await fixture(t),id='chat-a';
  const {pdfOriginal,validateAttachment}=require('./files.cjs');
  const bytes=Buffer.from(require('../scripts/attachment-fixtures.cjs').blankPdf(),'base64');
  const pdf=pdfOriginal('scanned.pdf',bytes);
  assert.throws(()=>pdfOriginal('scan.txt',bytes),/PDF/);
  assert.throws(()=>pdfOriginal('scan.pdf',Buffer.from('plain text')),/PDF/);
  assert.throws(()=>pdfOriginal('scan.pdf',Buffer.alloc(8*1024*1024+1)),/PDF/);
  assert.throws(()=>validateAttachment({...pdf,dataUrl:pdf.dataUrl+' '}),/PDF/);
  const state=structuredClone(await s.shared.read());
  state.chats[0].draftFiles.push(pdf);
  state.chats[0].messages[0].attachments.push({...pdf,name:'copy.pdf'});
  await s.shared.file.write(state);
  s.shared.current=await s.shared.file.read();
  const ref=s.shared.current.chats[0].draftFiles.at(-1);
  assert.equal(ref.imageHash,s.shared.current.chats[0].messages[0].attachments.at(-1).imageHash);
  assert.equal(ref.dataUrl,undefined);
  const filename=path.join(path.dirname(s.dataDirectory),'original.json');
  await s.backup.exportFile(filename,{chatId:id});
  const raw=JSON.parse(await fs.readFile(filename,'utf8'));
  assert.equal(raw.chats[0].draftFiles.at(-1).kind,'document');
  assert.deepEqual(Buffer.from(raw.images[ref.imageHash],'base64'),bytes);
  assert.equal((await s.backup.inspectFile(filename)).chats,1);
  raw.chats[0].draftFiles.at(-1).name='same-hash.txt';
  await fs.writeFile(filename,JSON.stringify(raw));
  await assert.rejects(s.backup.inspectFile(filename),/PDF/);
  await s.vault.lock(id,password);
  await assert.rejects(fs.access(path.join(s.shared.file.directory,ref.imageHash)));
  await assert.rejects(s.shared.file.loadImage(ref),/找不到/);
  const view=await s.vault.view(id,password);
  assert.equal(view.images[ref.imageHash],pdf.dataUrl);
  await s.vault.unlock(id,password);
  assert.equal((await s.shared.file.loadImage(ref)).dataUrl,pdf.dataUrl);
});

test('portable cipher rejects modified metadata and bytes; imported IDs, native sessions and external file capabilities stay isolated',async t=>{
  const s=await fixture(t);
  await s.vault.lock('chat-a',password);
  const envelope=s.vault.exportEnvelope('chat-a');
  assert.equal(envelope.scope,'portable');assert.equal(envelope.kdf.name,'scrypt');
  assert.throws(()=>validateEnvelope({...envelope,scope:'local'}));
  assert.throws(()=>validateEnvelope({...envelope,kdf:{...envelope.kdf,N:2**20}}));
  assert.throws(()=>validateEnvelope({...envelope,iv:'x'}));
  const altered={...envelope,data:(envelope.data[0]==='a' ? 'A' : 'a')+envelope.data.slice(1)};
  const other='copy-id', bad='bad-id';
  s.vault.installEnvelope(other,envelope);
  s.vault.installEnvelope(bad,altered);
  await s.shared.file.write({...s.shared.current,chats:[...s.shared.current.chats,lockedChat(other,'chat-a'),lockedChat(bad)]});
  s.shared.current=await s.shared.file.read();
  await assert.rejects(s.vault.view(bad,password),/密码不正确/);
  const view=await s.vault.view(other,password);
  assert.equal(view.chat.id,other);assert.equal(view.chat.projectId,null);assert.equal(view.chat.cwd,'');
  assert.equal(view.chat.messages[2].sessionId,undefined);
  await s.vault.unlock(other,password);
  const chat=s.shared.current.chats.find(c=>c.id===other), reply=chat.messages[2];
  assert.equal(chat.providerId,'');assert.equal(reply.timeline[0].status,'closed');
  const art=reply.artifacts[0].id;
  assert.notEqual(art,view.chat.messages[2].artifacts[0].id);
  assert.equal((await s.artifacts.preview(art)).status,'missing');
  assert.equal(artifactComments(s.artifacts,art)[0].text,'原成果旁的评论');
  assert.equal(s.reviews.action(s.dataDirectory,other,{type:'get',runId:reply.reviewId}).sameDirectory,false);
  assert.equal(s.shared.current.chats.find(c=>c.id==='chat-a').sealed,true);
});

test('explicit historical missing images survive local and portable protection while a missing hash-addressed original prevents sealing',async t=>{
  const s=await fixture(t),id='chat-a';
  const state=await s.shared.read(),original=structuredClone(state.chats[0]);
  const absent={kind:'image',name:'旧图片.png',mime:'image/png',format:'png',unavailable:true};
  const bare={kind:'image',unavailable:true};
  original.messages[0].attachments.push(absent);
  original.draftFiles.push(bare);
  await s.shared.file.write({...state,chats:[original]});
  s.shared.current=await s.shared.file.read();

  const filename=path.join(path.dirname(s.dataDirectory),'backup.json');
  const legacy=s.shared.file.index.filename;
  assert.equal((await s.backup.inspectFile(legacy)).images,1);
  await s.backup.exportFile(filename,{chatId:id});
  assert.equal((await s.backup.inspectFile(filename)).images,1);
  const raw=JSON.parse(await fs.readFile(filename,'utf8'));
  assert.deepEqual(raw.chats[0].messages[0].attachments.at(-1),absent);
  assert.deepEqual(raw.chats[0].draftFiles.at(-1),{kind:'image',name:'缺失的图片',unavailable:true});
  assert.equal(Object.keys(raw.images).length,1);

  await s.vault.lock(id,password);
  const local=await s.vault.view(id,password);
  assert.deepEqual(local.chat,original);
  assert.deepEqual(Object.keys(local.images),[original.draftFiles[0].imageHash]);
  const copy='restored-copy';
  s.vault.installEnvelope(copy,s.vault.exportEnvelope(id));
  await s.shared.file.write({...s.shared.current,chats:[...s.shared.current.chats,lockedChat(copy,id)]});
  s.shared.current=await s.shared.file.read();
  await s.vault.unlock(copy,password);
  const restored=(await s.shared.read()).chats.find(c=>c.id===copy);
  assert.equal(restored.portableOriginId,id);
  assert.deepEqual(restored.messages[0].attachments.at(-1),absent);
  assert.equal(restored.messages[2].text,original.messages[2].text);
  await s.vault.unlock(id,password);
  assert.deepEqual((await s.shared.read()).chats.find(c=>c.id===id),original);

  const digest=original.draftFiles[0].imageHash;
  assert.deepEqual(await fs.readdir(s.shared.file.directory),[digest]);
  await fs.unlink(path.join(s.shared.file.directory,digest));
  await assert.rejects(s.vault.lock(id,password),/图片快照/);
  await assert.rejects(s.backup.exportFile(filename,{chatId:id}),/图片快照/);
  raw.chats[0].messages[0].attachments.at(-1).imageHash='a'.repeat(64);
  await fs.writeFile(filename,JSON.stringify(raw));
  await assert.rejects(s.backup.inspectFile(filename),/缺少图片原件/);
  assert.equal(s.vault.hasPending(),false);
});

test('locking survives crash; interrupted opening rolls back its SQL rows without a password and remains retryable',async t=>{
  const s=await fixture(t);
  const id='chat-a',art=(await s.shared.read()).chats[0].messages[2].artifacts[0].id;
  const file=s.shared.file;
  const write=file.write.bind(file);
  file.write=async()=>{throw new Error('storage offline');};
  await assert.rejects(s.vault.lock(id,password),/storage offline/);
  assert.equal((await s.shared.read()).chats[0].sealed,true);
  assert.equal(s.vault.hasPending(),true); file.write=write;
  s.library.close();
  const reopened=await profile(s.dataDirectory);
  try {
    const vault=new ChatVault(reopened);
    assert.equal(await vault.recover(),true);
    assert.equal((await reopened.shared.read()).chats[0].sealed,true);
    const currentFile=reopened.shared.file, normal=currentFile.write.bind(currentFile);
    currentFile.write=async()=>{throw new Error('storage offline');};
    await assert.rejects(vault.unlock(id,password),/storage offline/);
    assert.equal(vault.hasPending(),true);
    currentFile.write=normal;
    await vault.recover();
    assert.equal(vault.hasPending(),false);assert.throws(()=>reopened.artifacts.lookup(art));
    assert.equal((await reopened.shared.read()).chats[0].sealed,true);
    await vault.unlock(id,password);
    assert.equal(artifactComments(reopened.artifacts,art)[0].text,'原成果旁的评论');
    assert.equal((await reopened.shared.read()).chats[0].messages.length,3);
  } finally {reopened.library.close();}
});

test('a reader pinning a plaintext WAL snapshot leaves sealing or opening rollback pending until truncation succeeds',async t=>{
  const s=await fixture(t),id='chat-a';
  const filename=path.join(s.library.directory,'materials.sqlite');
  const db=s.vault.db();
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=0; PRAGMA wal_autocheckpoint=0;');
  const reader=new DatabaseSync(filename);
  function pinPlaintext() {
    reader.exec('BEGIN');
    assert.equal(reader.prepare('SELECT text FROM workspace_review_notes WHERE run=?').get('review-1').text,'行内批注');
  }
  async function checkFiles() {
    for (const name of [filename,filename+'-wal']) {
      const bytes=await fs.readFile(name);
      for (const text of ['行内批注','原成果旁的评论','fixture-identity'])
        assert.equal(bytes.includes(Buffer.from(text)),false,name+' '+text);
    }
  }
  try {
    // Put a fresh version containing the note in a WAL frame before pinning it.
    db.prepare('UPDATE workspace_review_notes SET text=? WHERE run=?').run('此前的明文','review-1');
    db.prepare('UPDATE workspace_review_notes SET text=? WHERE run=?').run('行内批注','review-1');
    pinPlaintext();
    await assert.rejects(s.vault.lock(id,password),/占用|正在|正被|busy|locked/i);
    assert.equal(s.vault.hasPending(),true);
    reader.exec('ROLLBACK');
    await s.vault.recover();
    await checkFiles();

    const file=s.shared.file,normal=file.write.bind(file);
    file.write=async()=>{throw new Error('index offline');};
    await assert.rejects(s.vault.unlock(id,password),/index offline/);
    file.write=normal;
    pinPlaintext();
    assert.equal((await fs.readFile(filename+'-wal')).includes(Buffer.from('行内批注')),true);
    await assert.rejects(s.vault.recover(),/占用|正在|正被|busy|locked/i);
    assert.equal(s.vault.hasPending(),true);
    reader.exec('ROLLBACK');
    await s.vault.recover();
    assert.equal(s.vault.hasPending(),false);
    assert.equal((await s.shared.read()).chats[0].sealed,true);
    await checkFiles();
  } finally {
    reader.close();
  }
});

test('a shared image and artifact remain usable; recovery completes an unlock whose atomic rename already succeeded',async t=>{
  const s=await fixture(t);
  const state=await s.shared.read(),chat=state.chats[0];
  const art=chat.messages[2].artifacts[0];
  const peer={id:'other-chat',title:'共享资料',draftFiles:chat.draftFiles,messages:[
    {id:'shared-answer',role:'assistant',text:'另存成果',artifacts:[art]}]};
  await s.shared.file.write({...state,chats:[chat,peer]});
  s.shared.current=await s.shared.file.read();
  await s.vault.lock(chat.id,password);
  assert.equal((await s.shared.file.loadImage(peer.draftFiles[0])).dataUrl,png.dataUrl);
  const comment={type:'add',id:require('node:crypto').randomUUID(),text:'锁定期间的新评论'};
  artifactComments(s.artifacts,art.id,comment);
  const file=s.shared.file,normal=file.write.bind(file);
  file.write=async(...args)=>{await normal(...args);throw new Error('after rename');};
  await assert.rejects(s.vault.unlock(chat.id,password),/after rename/);
  file.write=normal;
  assert.equal(s.vault.hasPending(),true);
  await s.vault.recover();
  assert.equal(s.vault.hasPending(),false);
  assert.deepEqual((await s.shared.read()).chats,[chat,peer]);
  assert.deepEqual(artifactComments(s.artifacts,art.id).map(row=>row.text),['原成果旁的评论',comment.text]);
});

test('a signed webhook result remains password-protected across export and redelivery; task sharing contains only its description',async t=>{
  const {execFile}=require('node:child_process');
  const {promisify}=require('node:util');
  const {randomBytes}=require('node:crypto');
  const {ScheduleWebhookHost}=require('./schedule-webhook-host.cjs');
  const {source}=require('./collaboration-source.cjs');
  const s=await fixture(t);
  s.backup.stores.vault=s.vault;
  // Isolate the OS credential boundary; the chat uses the real vault and KDF.
  const handle=randomBytes(32);
  let storedSecret;
  s.schedules.safeStorage={
    isEncryptionAvailable:()=>true,
    encryptString:value=>{storedSecret=value;return handle;},
    decryptString:value=>{assert.deepEqual(value,handle);return storedSecret;},
  };
  const task=await s.schedules.save({name:'测试周报',prompt:'生成已审批的本机周报',harness:'codex',
    model:'vault-fixture-model',providerId:'private-provider',providerRevision:'local-only',
    cwd:s.dataDirectory,missed:'skip',trigger:{type:'webhook',timezone:'UTC'}});
  const resultText='仅解锁后可见的 Webhook 结果',detail='本次运行的私密备注';
  let calls=0;
  const host=new ScheduleWebhookHost({filename:path.join(s.dataDirectory,'hook-port.json'),store:s.schedules,
    enabled:()=>true,accepting:()=>true,mutate:fn=>fn(),host:{windowFor:()=>true,dispatch:async ([run])=>{
      const claim=await s.schedules.begin(run.id);
      assert.equal(claim.task.id,task.id);calls++;
      const chatId='schedule-'+run.id,replyId='result-'+run.id;
      const chat={id:chatId,title:task.name,headId:replyId,draft:'',harness:task.harness,messages:[
        {id:'question',parentId:null,role:'user',text:task.prompt},
        {id:replyId,parentId:'question',role:'assistant',status:'done',text:resultText},
      ]};
      await s.shared.commit({edits:[{id:chatId,create:chat}]});
      await s.schedules.finish(run.id,{chatId,replyId,status:'done',detail});
    }}});
  t.after(()=>host.close());
  const bound=await host.change({...task,action:'bind'});
  await s.schedules.updateState({...task,revision:bound.revision,state:'active'});
  const env={COGNIX_WEBHOOK_URL:bound.endpoint,COGNIX_WEBHOOK_SECRET:bound.secret};
  if (process.env.SystemRoot) env.SystemRoot=process.env.SystemRoot;
  const send=()=>promisify(execFile)(process.execPath,
    [path.join(__dirname,'../scripts/send-schedule-webhook.cjs'),'vault-test-event'],{env,windowsHide:true,timeout:10000});
  assert.equal((await send()).stdout.trim(),'accepted');
  const [run]=(await s.schedules.list()).runs;
  assert.equal(run.source,'webhook');assert.equal(run.status,'done');assert.equal(run.detail,detail);
  const answer={kind:'answer',id:run.chatId,message:run.replyId};
  assert.equal((await source(s,answer)).blocks[0].text,resultText);

  await s.vault.lock(run.chatId,password);
  assert.deepEqual((await s.schedules.list()).runs,[]);
  assert.deepEqual((await s.shared.read()).chats.find(chat=>chat.id===run.chatId),lockedChat(run.chatId));
  await assert.rejects(source(s,answer),/解锁/);
  await assert.rejects(s.vault.view(run.chatId,wrong),/密码不正确/);
  const filename=path.join(path.dirname(s.dataDirectory),'protected-event.json');
  await s.backup.exportFile(filename);
  const raw=await fs.readFile(filename,'utf8'),backup=JSON.parse(raw);
  assert.deepEqual(backup.settings.schedules.runs,[]);
  assert.ok(backup.chats.find(chat=>chat.id===run.chatId)?.envelope);
  for (const privateValue of [resultText,detail,bound.secret,bound.endpoint,'vault-test-event'])
    assert.ok(!raw.includes(privateValue));
  assert.equal((await send()).stdout.trim(),'duplicate');
  assert.equal(calls,1);assert.deepEqual((await s.schedules.list()).runs,[]);
  assert.deepEqual(await source(s,{kind:'task',id:task.id}),{
    kind:'task',title:task.name,blocks:[{type:'content',label:'任务说明',text:task.prompt}],truncated:false,
  });
  await s.vault.unlock(run.chatId,password);
  assert.equal((await source(s,answer)).blocks[0].text,resultText);
});

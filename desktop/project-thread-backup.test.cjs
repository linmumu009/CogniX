'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {profile}=require('../scripts/backup-fixture.cjs');
const {decode}=require('./backup-format.cjs');
const {ChatVault}=require('./chat-vault.cjs');
const {describe,origin}=require('../renderer/project-thread-state.js');

function pair(projectId) {
  const chat=(id,messages)=>({id,title:id,projectId,harness:'qwen',cwd:'private-directory',messages,
    headId:messages.at(-1).id,providerId:'private-provider'});
  const ask=(id,parentId,threadSource)=>({id,parentId,role:'user',text:'Who?',threadSource});
  const reply=(id,parentId,threadLinks)=>({id,parentId,role:'assistant',text:'Answer '+id,status:'done',
    sessionId:'private-session',threadLinks});
  const link=(chatId,replyId)=>({chatId,replyId,discard:'private-metadata'});
  return [
    chat('parent',[ask('q1',null),reply('a1','q1',[link('child','a1')])]),
    chat('child',[ask('q1',null,link('parent','a1')),reply('a1','q1')]),
  ];
}
async function sandbox(t) {
  const tmp=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(tmp,'cognix-thread-backup-'));
  const src=await profile(path.join(dir,'src')),dst=await profile(path.join(dir,'dst'));
  t.after(async()=>{
    src.library.close();dst.library.close();
    if (path.dirname(dir)===tmp && path.basename(dir).startsWith('cognix-thread-backup-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const projectId=(await src.projects.change({type:'create',name:'线程备份',instructions:'',memory:''})).projects[0].id;
  const filename=path.join(dir,'线程 备份.json');
  const read=async()=>JSON.parse(await fs.readFile(filename,'utf8'));
  const restore=async(conflicts='skip')=>{
    const {digest}=await dst.backup.inspectFile(filename);
    return dst.backup.restoreFile(filename,{digest,conflicts});
  };
  const save=chats=>src.shared.commit({edits:chats.map(create=>({id:create.id,create}))});
  return {src,dst,filename,read,restore,save,projectId};
}
const noLinks=chat=>assert.ok(chat.messages.every(m=>!m.threadSource && !m.threadLinks),chat.id);
const full=chats=>({format:'cognix.backup',kind:'full',version:2,chats,catalog:{projects:[{id:'p'},{id:'other'}]}});

test('complete backup remaps only reciprocal turns, including follow-ups, concurrent targets and interrupted activity',async t=>{
  const {src,dst,filename,read,restore,save,projectId}=await sandbox(t);
  const [parent,child]=pair(projectId);
  const other=structuredClone(child);
  other.id='other';
  parent.messages[1].threadLinks.push({chatId:other.id,replyId:'a1'});
  Object.assign(other.messages[1],{status:'pending',pendingRunId:'private-run'});
  parent.messages.push({id:'q2',parentId:'a1',role:'user',text:'Follow up'},
    {id:'a2',parentId:'q2',role:'assistant',status:'done',text:'Second',threadLinks:[{chatId:'child',replyId:'a2'}]});
  child.messages.push({id:'q2',parentId:'a1',role:'user',text:'Again?',threadSource:{chatId:'parent',replyId:'a2'}},
    {id:'a2',parentId:'q2',role:'assistant',status:'done',text:'Again!'});
  parent.headId=child.headId='a2';
  await save([parent,child,other]);
  await src.backup.exportFile(filename);
  const raw=await read();
  assert.doesNotMatch(JSON.stringify(raw),/private-(session|provider|run|directory|metadata)/);
  assert.equal(raw.chats.find(c=>c.id==='other').messages[1].status,'cancelled');
  assert.equal((await src.shared.read()).chats.find(c=>c.id==='other').messages[1].status,'pending');
  const write=dst.shared.file.write;
  dst.shared.file.write=async()=>{throw new Error('simulated write failure');};
  await assert.rejects(restore(),/simulated write failure/);
  dst.shared.file.write=write;
  await dst.backup.recover();
  assert.equal((await restore()).skipped,3);
  assert.equal((await restore('copy')).imported,3);
  const chats=(await dst.shared.read()).chats;
  const roots=chats.filter(c=>c.portableOriginId==='parent');
  assert.equal(roots.length,2);
  assert.notEqual(roots[0].projectId,roots[1].projectId);
  for (const root of roots) {
    assert.ok(root.projectId && root.projectId!==projectId);
    const [first,second]=describe(chats,root,root.messages[1]);
    assert.equal(first.chat.portableOriginId,'child');
    assert.equal(first.reply.id,'a1');
    assert.equal(first.chat.cwd,'');
    assert.equal(first.chat.providerId,'');
    assert.equal(second.status,'interrupted');
    assert.equal(origin(chats,first.chat).chat,root);
    assert.equal(origin(chats,second.chat).chat,root);
    const [later]=describe(chats,root,root.messages[3]);
    assert.equal(later.chat,first.chat);
    assert.equal(later.reply.text,'Again!');
  }
});

test('single-chat exports strip both directions and a subsequent skip never links to an existing local chat',async t=>{
  const {src,dst,filename,read,restore,save,projectId}=await sandbox(t);
  await save(pair(projectId));
  for (const chatId of ['parent','child']) {
    await src.backup.exportFile(filename,{chatId});
    const raw=await read();
    noLinks(raw.chats[0]);
    if (chatId==='child') {
      raw.chats[0].messages[0].threadSource={chatId:'parent',replyId:'a1'};
      await fs.writeFile(filename,JSON.stringify(raw));
      await restore();
    }
  }
  await src.backup.exportFile(filename);
  assert.equal((await restore()).skipped,1);
  const chats=(await dst.shared.read()).chats;
  assert.equal(chats.length,2);
  for (const chat of chats) noLinks(chat);
  assert.equal(chats.find(c=>c.portableOriginId==='child').projectId,null);
});

test('partial conflict cannot grant an imported child access to an existing parent even with matching IDs',async t=>{
  const {src,dst,filename,restore,save,projectId}=await sandbox(t);
  const [parent,child]=pair(projectId);
  await save([parent,child]);
  await dst.shared.commit({edits:[{id:'parent',create:{...parent,messages:[],headId:null}}]});
  await src.backup.exportFile(filename);
  assert.equal((await restore()).skipped,1);
  for (const chat of (await dst.shared.read()).chats) noLinks(chat);
});

test('excluded, malformed, cross-project and one-way edges never become navigable',()=>{
  for (const change of [
    (a,b)=>{b.projectId='other';},
    a=>{a.temporary=true;},
    (a,b)=>{b.temporary=true;},
    (a,b)=>{b.historyOnly=true;},
    (a,b)=>{b.cwd='different-directory';},
    (a,b)=>{b.sideChat={chatId:'parent',replyId:'a1'};},
    a=>{a.messages[1].parentId=null;},
    a=>{a.messages[0].inherited=true;},
    a=>{a.messages[0].role='assistant';},
    a=>{a.messages[1].inherited=true;},
    (a,b)=>{b.messages[1].inherited=true;},
    (a,b)=>{b.messages[0].inherited=true;},
    (a,b)=>{b.messages[0].text='   ';},
    (a,b)=>{b.messages[0].text='a'.repeat(32001);},
    (a,b)=>{b.messages[0].attachments=[{kind:'text',name:'notes.txt',text:'Private'}];},
    a=>{a.messages[1].threadLinks=[null];},
    a=>{a.messages[1].threadLinks[0].replyId='missing';},
    a=>{a.messages[1].threadLinks[0].chatId='parent';},
    a=>{a.messages[1].threadLinks.push(...a.messages[1].threadLinks);},
    a=>{a.messages[1].threadLinks.push(...['a','b','c','d'].map(chatId=>({chatId,replyId:'a1'})));},
    (a,b)=>{b.messages[0].threadSource.replyId='wrong';},
    (a,b)=>{delete b.messages[0].threadSource;},
    (a,b)=>{b.messages[1].parentId=null;},
    (a,b,raw)=>{raw.catalog.projects=[];},
    (a,b,raw)=>{raw.chats.pop();},
    (a,b,raw)=>{delete raw.format;},
  ]) {
    const raw=full(pair('p'));
    change(...raw.chats,raw);
    for (const chat of decode(raw).chats) noLinks(chat);
  }
});

test('later messages cannot introduce a missing origin, change the owner, or create a circular origin',()=>{
  const [parent,child]=pair('p');
  const other=structuredClone(parent);
  other.id='other';
  other.messages[1].threadLinks[0].replyId='a2';
  child.messages.push({id:'q2',parentId:'a1',role:'user',text:'Forged',threadSource:{chatId:'other',replyId:'a1'}},
    {id:'a2',parentId:'q2',role:'assistant',text:'Second',status:'done'});
  for (const input of [[other,child],[other,child,parent],[parent,child,other]]) {
    const {chats}=decode(full(input));
    noLinks(chats.find(c=>c.id==='other'));
    const target=chats.find(c=>c.id==='child');
    assert.equal(target.messages[2].threadSource,undefined);
    if (input.length===2) noLinks(target);
    else assert.equal(origin(chats,target)?.chatId,'parent');
  }
  const cycle=pair('p');
  cycle[0].messages[0].threadSource={chatId:'child',replyId:'a1'};
  cycle[1].messages[1].threadLinks=[{chatId:'parent',replyId:'a1'}];
  decode(full(cycle)).chats.forEach(noLinks);
});

test('archived nested threads survive migration, with no inherited execution rights or automatic dispatch',async t=>{
  const {src,dst,save,projectId,filename,restore,read}=await sandbox(t);
  const [parent,child]=pair(projectId);
  child.archived=true;
  child.messages.push({id:'q2',parentId:'a1',role:'user',text:'Ask another'},
    {id:'a2',parentId:'q2',role:'assistant',text:'Second',status:'done',threadLinks:[{chatId:'leaf',replyId:'a1'}]});
  child.headId='a2';
  const leaf=pair(projectId)[1];
  leaf.id='leaf';
  leaf.messages[0].threadSource={chatId:'child',replyId:'a2'};
  Object.assign(leaf.messages[1],{runApprovalMode:'qwen-full-access',nativeTurnId:'private-turn',
    pendingRunId:'private-run',queuedFollowup:{id:'queued',text:'Review first',route:['private-route']}});
  await save([leaf,child,parent]);
  await src.backup.exportFile(filename);
  assert.doesNotMatch(JSON.stringify(await read()),/private-|full-access/);
  assert.equal((await restore()).imported,3);
  const {chats}=await dst.shared.read();
  const first=chats.find(c=>c.portableOriginId==='parent');
  const second=describe(chats,first,first.messages[1])[0].chat;
  const third=describe(chats,second,second.messages[3])[0].chat;
  assert.equal(second.archived,true);
  assert.equal(origin(chats,third).chat,second);
  assert.deepEqual(third.messages[1].queuedFollowup.route,[]);
  await assert.rejects(dst.shared.reserve({chatId:third.id,runId:'run-1',headId:'a1',queueId:'queued'},1),/排队消息/);
  await assert.rejects(dst.shared.reserve({chatId:first.id,runId:'run-2',headId:'a1',threadGroup:{replyId:'new',
    targets:[{chatId:second.id,replyId:'new-target',headId:'a2',runId:'run-3'}]}},1),/项目|对话/);
  assert.equal(dst.shared.leases.size,0);
  await dst.backup.exportFile(filename);
  const migrated=decode(await read()).chats;
  assert.equal(origin(migrated,migrated.find(c=>c.id===third.id)).chatId,second.id);
});

test('a skipped child stays unrelated without discarding a valid sibling in the same backup',async t=>{
  const {src,dst,save,projectId,filename,restore}=await sandbox(t);
  const [parent,child]=pair(projectId);
  const other={...structuredClone(child),id:'sibling'};
  parent.messages[1].threadLinks.push({chatId:other.id,replyId:'a1'});
  await save([parent,child,other]);
  await src.backup.exportFile(filename,{chatId:child.id});
  await restore();
  await src.backup.exportFile(filename);
  assert.equal((await restore()).skipped,1);
  const {chats}=await dst.shared.read();
  const root=chats.find(c=>c.portableOriginId==='parent');
  const siblings=describe(chats,root,root.messages[1]);
  assert.equal(siblings.length,1);
  assert.equal(siblings[0].chat.portableOriginId,'sibling');
  noLinks(chats.find(c=>c.portableOriginId==='child'));
});

for (const locked of ['parent','child']) test('sealed '+locked+' is excluded and remains unlinked after portable unlock',async t=>{
  const {src,dst,filename,read,restore,save,projectId}=await sandbox(t);
  await save(pair(projectId));
  const vault=src.backup.stores.vault=new ChatVault(src);
  const target=dst.backup.stores.vault=new ChatVault(dst);
  const password='temporary fixture password';
  await vault.lock(locked,password);
  await src.backup.exportFile(filename);
  noLinks((await read()).chats.find(c=>!c.sealed));
  await vault.unlock(locked,password);
  const local=(await src.shared.read()).chats;
  assert.equal(origin(local,local.find(c=>c.id==='child')).chatId,'parent');
  await restore();
  const sealed=(await dst.shared.read()).chats.find(c=>c.sealed);
  await target.unlock(sealed.id,password);
  const {chats}=await dst.shared.read();
  assert.equal(chats.find(c=>c.id===sealed.id).projectId,null);
  for (const chat of chats) noLinks(chat);
});

test('two exported copies sharing portable origins remain disjoint on a subsequent migration',async t=>{
  const {src,dst,save,projectId,filename,restore}=await sandbox(t);
  await save(pair(projectId));
  await src.backup.exportFile(filename);
  await restore();
  await restore('copy');
  await dst.backup.exportFile(filename);
  const {digest}=await src.backup.inspectFile(filename);
  assert.equal((await src.backup.restoreFile(filename,{digest,conflicts:'copy'})).imported,4);
  const {chats}=await src.shared.read();
  const roots=chats.filter(c=>c.portableOriginId==='parent');
  assert.equal(roots.length,2);
  const recipients=new Set();
  for (const root of roots) {
    const [row]=describe(chats,root,root.messages[1]);
    assert.equal(origin(chats,row.chat).chat,root);
    assert.notEqual(row.chat.id,'child');
    recipients.add(row.chat.id);
  }
  assert.equal(recipients.size,2);
  assert.equal(origin(chats,chats.find(c=>c.id==='child')).chatId,'parent');
});

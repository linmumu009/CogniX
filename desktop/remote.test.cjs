'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const net=require('node:net');
const os=require('node:os');
const path=require('node:path');
const {RemoteHost}=require('./remote-host.cjs');
const {RemoteClient}=require('./remote-client.cjs');
const {SharedConversations}=require('./shared-conversations.cjs');
const {ConversationFile}=require('./storage.cjs');
const {endpoint}=require('./remote-wire.cjs');

const image='iVBORw0KGgoAAAANSUhEUgAAAAYAAAAGCAIAAABvrngfAAAAFElEQVR4nGNkaGhgQAVMaHwqCwEAcp4BDHQCol8AAAAASUVORK5CYII=';
const security={isEncryptionAvailable:()=>true,encryptString:text=>Buffer.from(text,'utf8'),decryptString:bytes=>bytes.toString()};
const both={run:true,history:true}, onlyHistory={run:false,history:true};

async function port() {
  const server=net.createServer();
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const {port}=server.address();await new Promise(resolve=>server.close(resolve));return port;
}

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-remote-unit-'));
  const host=new RemoteHost({directory:path.join(root,'host'),allowed:()=>true,
    bridge:()=>({}),connectionFor:async()=>{}});
  t.after(async()=>{await host.close();await fs.rm(root,{recursive:true,force:true,maxRetries:3});});
  await host.init();
  await host.config({enabled:true,harness:'codex',port:await port()});
  async function client(name) {
    const shared=new SharedConversations(new ConversationFile(path.join(root,name,'conversations.json')));
    const client=new RemoteClient(path.join(root,name,'devices.json'),security,shared,()=>true);
    await client.init();return client;
  }
  async function pair(client,access=both,offer=both) {
    const {token:code,address}=host.issue(offer);
    const {hostId}=await client.preview({address,code});
    const [peer]=await client.pair({address,code,hostId,label:'Host',device:'Client',access});
    await assert.rejects(client.preview({address,code}),/已使用/);
    return peer;
  }
  return {host,client,pair};
}

const chat={id:'history:one',title:'Original',draft:'pending draft',harness:'codex',headId:'a',updated:1,
  cwd:'D:\\private',model:'configured-model',providerId:'test-connection',providerRevision:'revision-one',
  draftFiles:[{kind:'image',name:'image.png',mime:'image/png',dataUrl:'data:image/png;base64,'+image}],
  messages:[{id:'q',parentId:null,role:'user',text:'Question'},{id:'a',parentId:'q',role:'assistant',text:'Answer',
    status:'done',sessionId:'local-session',reviewId:'local-review',artifacts:[{id:'local-file',name:'private.md'}],
    research:{mode:'report',actions:[]},queuedFollowup:{id:'local-queued',text:'Next draft'},
    queuedSteer:{id:'local-guide',text:'Only here'},queuedTail:[{id:'tail',text:'Local only'}]}]};

const edit=(client,id,change)=>client.shared.commit({edits:[{id,change:{set:change,unset:[]}}]});
const get=(client,id)=>client.shared.read().then(state=>state.chats.find(row=>row.id===id));

test('HTTPS/loopback endpoints and scope preview enforce read/write and run independently on the server',async t=>{
  assert.equal(endpoint('https://host.example:8443'),'https://host.example:8443');
  assert.throws(()=>endpoint('http://host.example'));
  assert.throws(()=>endpoint('https://token@host.example'));
  const {host,client,pair}=await fixture(t);
  const a=await client('a'), b=await client('b');
  const history=await pair(a,onlyHistory), execution=await pair(b,{run:true,history:false});
  assert.deepEqual((await a.status(history.id)).access,onlyHistory);
  assert.deepEqual(await a.historyList(history.id),[]);
  await assert.rejects(a.jobs(history.id),/没有远程执行/);
  await assert.rejects(a.job(history.id,'a-job','send','Try this'),/没有远程执行/);
  assert.deepEqual(await b.jobs(execution.id),[]);
  await assert.rejects(b.historyList(execution.id),/没有同步历史/);
  await assert.rejects(b.importHistory(execution.id,'secret'),/没有同步历史/);
  const {token:code,address}=host.issue(onlyHistory);
  const preview=await a.preview({code,address});
  assert.deepEqual(preview.access,onlyHistory);
  const c=await client('c');
  await assert.rejects(c.pair({address,code,hostId:preview.hostId,label:'Host',device:'Third',access:both}),/与预览不符/);
  await host.revoke(execution.deviceId);
  await assert.rejects(b.status(execution.id),/已撤销/);
});

test('per-chat sync round trips images, PDFs and missing originals, preserves local metadata, and forks conflicts',async t=>{
  const {host,client,pair}=await fixture(t);
  const a=await client('a'),b=await client('b');
  const aa=await pair(a,onlyHistory), bb=await pair(b,onlyHistory);
  const localChat = structuredClone(chat);
  const originalPdf = {kind:'document',name:'original.pdf',mime:'application/pdf',
    dataUrl:'data:application/pdf;base64,'+require('../scripts/attachment-fixtures.cjs').blankPdf()};
  const missingPdf = {kind:'document',name:'old.pdf',mime:'application/pdf',format:'pdf',unavailable:true};
  localChat.draftFiles.push(originalPdf,missingPdf);
  localChat.sideChat = {chatId:'not-synced',replyId:'original-answer'};
  localChat.messages[1].feedback = 'helpful';
  await a.shared.commit({edits:[{id:chat.id,create:localChat},{id:'not-synced',create:{...chat,id:'not-synced',title:'Private'}}]});
  assert.equal((await a.sync(aa.id,chat.id)).kind,'pushed');
  const published=host.history(chat.id).value;
  assert.equal(published.chat.sideChat,undefined);
  assert.equal(published.chat.messages[1].feedback,undefined);
  const legacy=structuredClone(published);
  legacy.chat.messages[1].providerName='ChatGPT · old-user@example.test · Private workspace';
  const oldBytes=Buffer.from(JSON.stringify(legacy));
  host.db.prepare('UPDATE history SET body=?, revision=? WHERE id=?').run(oldBytes.toString(),
    require('node:crypto').createHash('sha256').update(oldBytes).digest('hex'),chat.id);
  const migrated=host.history(chat.id);
  assert.deepEqual(migrated.value,published);
  assert.equal(host.historyList().find(row=>row.id===chat.id).revision,migrated.revision);
  assert.doesNotMatch(host.db.prepare('SELECT body FROM history WHERE id=?').get(chat.id).body,/old-user@example\.test/);
  for (const field of ['local-session','local-review','local-file','local-queued','test-connection','D:\\\\private'])
    assert.ok(!JSON.stringify(published).includes(field),field);
  assert.deepEqual((await b.historyList(bb.id)).map(row=>row.id),[chat.id]);
  const {chatId:copy}=await b.importHistory(bb.id,chat.id);
  assert.equal((await b.shared.file.loadImage((await get(b,copy)).draftFiles[0])).dataUrl.split(',')[1],image);
  const [,pdf,missing] = (await get(b,copy)).draftFiles;
  assert.equal((await b.shared.file.loadImage(pdf)).dataUrl,originalPdf.dataUrl);
  assert.deepEqual(missing,missingPdf);
  await edit(b,copy,{title:'Remote rename'});
  assert.equal((await b.sync(bb.id,copy)).kind,'pushed');
  assert.equal((await a.sync(aa.id,chat.id)).kind,'pulled');
  const pulled=await get(a,chat.id);
  assert.equal(pulled.title,'Remote rename');
  assert.deepEqual(pulled.messages,localChat.messages);
  assert.deepEqual(pulled.sideChat,localChat.sideChat);
  assert.equal(pulled.cwd,chat.cwd);
  await edit(a,chat.id,{draft:'local edit'});await edit(b,copy,{draft:'remote edit'});
  await b.sync(bb.id,copy);
  const conflict=await a.sync(aa.id,chat.id);
  assert.equal(conflict.kind,'conflict');
  assert.equal((await get(a,chat.id)).draft,'local edit');
  const secondary=await get(a,conflict.chatId);
  assert.equal(secondary.draft,'remote edit');
  assert.ok(!secondary.messages[1].sessionId);
  assert.equal((await a.sync(aa.id,chat.id)).chatId,conflict.chatId);
  assert.equal((await a.sync(aa.id,chat.id,{localRevision:conflict.localRevision,remoteRevision:conflict.remoteRevision})).kind,'pushed');
  assert.equal(host.history(chat.id).value.chat.draft,'local edit');
  const changed=host.history(chat.id);
  changed.value.chat.messages[0].text='Replaced ancestor';
  host.putHistory(chat.id,{expected:changed.revision,value:changed.value});
  assert.throws(()=>host.putHistory(chat.id,{expected:changed.revision,value:changed.value}),/已更新/);
  assert.equal((await a.sync(aa.id,chat.id)).kind,'pulled');
  const replacement=(await get(a,chat.id)).messages[1];
  assert.equal(replacement.sessionId,undefined);
  assert.equal(replacement.reviewId,undefined);
  assert.equal(replacement.queuedFollowup,undefined);
  assert.equal(replacement.queuedTail,undefined);
  assert.equal(replacement.queuedSteer,undefined);
  assert.equal(replacement.feedback,'helpful');
  const altered=host.history(chat.id);
  altered.value.chat.messages[1].text='Edited reply';
  host.putHistory(chat.id,{expected:altered.revision,value:altered.value});
  assert.equal((await a.sync(aa.id,chat.id)).kind,'pulled');
  assert.equal((await get(a,chat.id)).messages[1].feedback,undefined);
});

test('sealing while a peer checks its head prevents upload; host refuses older and forged writes to protected IDs',async t=>{
  const {host,client,pair}=await fixture(t);
  const a=await client('sealed'), peer=await pair(a);
  await a.shared.commit({edits:[{id:chat.id,create:chat}]});
  const protectedChat=require('./chat-vault.cjs').lockedChat(chat.id);
  const {applyHistory,snapshot,write}=require('./remote-history.cjs');
  const wire=snapshot({chat:{...chat,draftFiles:[]},images:{}},chat.id);
  let uploads=0;
  const getHistory=a.getHistory.bind(a);
  a.getHistory=async(...args)=>{
    const prior=await getHistory(...args);
    await a.shared.enqueue(async()=>{
      a.shared.current={...a.shared.current,chats:[protectedChat]};
      await a.shared.file.write(a.shared.current);
    });
    return prior;
  };
  const route=host.route.bind(host);
  host.route=(device,method,...rest)=>{
    if (method==='PUT') uploads++;
    return route(device,method,...rest);
  };
  await assert.rejects(a.sync(peer.id,chat.id),/锁定/);
  assert.equal(uploads,0);
  await assert.rejects(a.sync(peer.id,chat.id),/锁定/);
  await assert.rejects(a.importHistory(peer.id,chat.id),/锁定/);
  await assert.rejects(applyHistory(a.shared,{id:chat.id,localId:chat.id,remote:wire}),/锁定/);
  await assert.rejects(write(a.shared,chat),/锁定/);
  assert.deepEqual((await a.shared.read()).chats,[protectedChat]);
  host.putHistory(chat.id,{expected:null,value:wire.value});
  host.isSealed=id=>id===chat.id;
  assert.deepEqual(await a.historyList(peer.id),[]);
  assert.throws(()=>host.history(chat.id),/没有/);
  assert.throws(()=>host.putHistory(chat.id,{expected:wire.revision,value:wire.value}),/锁定/);
  host.forgetChat(chat.id);
  assert.equal(host.db.prepare('SELECT count(*) AS n FROM history WHERE id=?').get(chat.id).n,0);
  const fake={...wire.value,chat:{...wire.value.chat,id:'forged',sealed:true}};
  assert.throws(()=>host.putHistory('forged',{expected:null,value:fake}),/锁定/);
});

test('an explicit disconnect aborts a history read before upload or local apply; reconnect can retry',async t=>{
  const {host,client,pair}=await fixture(t);
  const a=await client('a');const aa=await pair(a);
  await a.shared.commit({edits:[{id:chat.id,create:chat}]});
  let entered,release,puts=0;
  const waiting=new Promise(resolve=>{entered=resolve;}), gate=new Promise(resolve=>{release=resolve;});
  const route=host.route.bind(host);
  host.route=async (device,method,section,...rest)=>{
    if (section==='history' && method==='GET') {entered();await gate;}
    if (section==='history' && method==='PUT') puts++;
    return route(device,method,section,...rest);
  };
  const pending=assert.rejects(a.sync(aa.id,chat.id),/已主动断开/);
  try {await waiting;await a.change(aa.id,'disconnect');await pending;}
  finally {release();}
  assert.equal(puts,0);
  assert.equal((await get(a,chat.id)).remoteBinding,undefined);
  await a.change(aa.id,'reconnect');
  assert.equal((await a.sync(aa.id,chat.id)).kind,'pushed');
  assert.equal(puts,1);
});

test('host cold start reports old in-flight work as interrupted and treats resubmission as the same job',async t=>{
  const {host,client,pair}=await fixture(t);
  const a=await client('a'), peer=await pair(a);
  const prompt='Previously submitted';
  const {digest}=require('./remote-wire.cjs');
  host.db.prepare(`INSERT INTO jobs(id,device,prompt,prompt_digest,status,harness,model,created)
    VALUES(?,?,?,?,'running','codex','',?)`).run('crash-record',peer.deviceId,prompt,digest(prompt),Date.now());
  await host.close();
  await assert.rejects(a.status(peer.id),/主机暂时不可达/);
  assert.equal(a.list()[0].connected,true);
  await host.init();
  const recorded=await a.job(peer.id,'crash-record');
  assert.equal(recorded.status,'interrupted');
  assert.equal((await a.job(peer.id,'crash-record','send',prompt)).status,'interrupted');
  assert.equal((await a.jobs(peer.id)).length,1);
  assert.equal(host.jobs.size,0);
});

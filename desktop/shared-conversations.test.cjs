'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {ConversationFile} = require('./storage.cjs');
const {SharedConversations} = require('./shared-conversations.cjs');
const {diff} = require('../renderer/conversation-sync.js');

const image = {kind:'image',name:'draft.png',mime:'image/png',format:'png',
  dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGMwdArGihiGlgQAT2UxgXpwLboAAAAASUVORK5CYII='};
const chat = id => ({id,title:id,messages:[],headId:null,draft:''});
async function setup(t, chats) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-shared-'));
  t.after(() => fs.rm(dir,{force:true,recursive:true,maxRetries:4}));
  const file = new ConversationFile(path.join(dir,'conversations.json'));
  const data = {version:2,selected:chats[0].id,chats,historySort:'recent',modelDefaults:{}};
  await file.write(data);
  return {file, shared:new SharedConversations(file),data};
}
const change = (base,edit) => {
  const copy = structuredClone(base); edit(copy);
  return diff(base,copy);
};

test('simultaneous windows retain edits, draft images, branches and main selection after restart', async t => {
  const {file,shared,data} = await setup(t,[chat('a'),chat('b')]);
  const a = change(data,s => {
    s.chats[0].draft = '草稿 A';
    s.chats[0].draftFiles = [image]; s.modelDefaults.codex = {model:'A'};
  });
  const b = change(data,s => {
    s.selected = 'b'; s.chats[1].draft = '草稿 B'; s.modelDefaults.qwen = {model:'B'};
  });
  await Promise.all([shared.commit(a,{source:1,primary:true}),shared.commit(b,{source:2,primary:false})]);
  const again = new SharedConversations(file);
  const saved = await again.read();
  assert.equal(saved.selected,'a');
  assert.deepEqual(saved.modelDefaults,{codex:{model:'A'},qwen:{model:'B'}});
  assert.deepEqual(saved.chats.map(c=>c.draft),['草稿 A','草稿 B']);
  const reference = saved.chats[0].draftFiles[0];
  assert.ok(reference.imageHash); assert.ok(!reference.dataUrl);
  assert.equal((await file.loadImage(reference)).dataUrl,image.dataUrl);
  const answer = change(saved,s => {
    const c = s.chats[0];c.messages.push({id:'q',parentId:null,role:'user',text:'附件',attachments:c.draftFiles});
    c.headId='q'; delete c.draftFiles;
  });
  const rename = change(saved,s=> {s.chats[0].title = '改名';});
  await Promise.all([again.commit(rename,{source:2}),again.commit(answer,{source:1})]);
  const combined = (await again.read()).chats[0];
  assert.equal(combined.title,'改名');
  assert.equal((await file.loadImage(combined.messages[0].attachments[0])).dataUrl,image.dataUrl);
  assert.equal(combined.headId,'q');
});

test('concurrent edits to the same draft preserve both versions, and stale writes cannot resurrect deletion', async t => {
  const {shared,data} = await setup(t,[chat('a'),chat('b')]);
  await shared.commit(change(data,s=> {s.chats[0].draft = '左边';}),{source:1});
  await shared.commit(change(data,s=> {s.chats[0].draft = '右边';}),{source:2});
  const both = await shared.read();
  assert.deepEqual(both.chats.filter(c=>c.draft).map(c=>c.draft).sort(),['右边','左边']);
  await shared.commit(change(both,s=> {s.chats = s.chats.filter(c=>c.id!=='a');}),{source:1});
  await shared.commit(change(data,s=> {s.chats[0].draft='过时';}),{source:2});
  await shared.commit(diff({...data,chats:[]},data),{source:2});
  assert.ok(!(await shared.read()).chats.some(c=>c.id==='a'));
});

test('one generating owner per chat, stale heads refused, peer refresh preserves live status and restart repairs interrupted turns', async t => {
  const {file,shared,data} = await setup(t,[chat('a'),chat('b')]);
  await shared.reserve({chatId:'a',runId:'r1',headId:null},11);
  assert.ok(shared.hasOwner(11)); assert.ok(shared.owned('r1',11,'a')); assert.ok(!shared.owned('r1',12,'a'));
  await assert.rejects(shared.reserve({chatId:'a',runId:'r2',headId:null},12));
  await shared.reserve({chatId:'b',runId:'r3',headId:null},12);
  await assert.rejects(shared.commit(change(data,s=> {s.chats.shift();}),{source:12}));
  await shared.commit(change(data,s => {
    s.chats[0].headId = 'reply';
    s.chats[0].messages.push({id:'reply',role:'assistant',parentId:null,text:'部分',status:'pending',pendingRunId:'r1'});
  }),{source:11});
  assert.equal((await shared.read()).chats[0].messages[0].status,'pending');
  const staleHead = change(data,s=> {s.chats[0].headId='old-version';});
  await shared.commit(staleHead,{source:12});
  assert.equal((await shared.read()).chats[0].headId,'reply');
  shared.requestCancel('r1'); assert.ok(shared.wasCancelled('r1')); assert.ok(!shared.wasCancelled('r3'));
  const cold = new SharedConversations(file);
  assert.equal((await cold.read()).chats[0].messages[0].status,'cancelled');
  await shared.interrupt(11);
  assert.ok(!shared.hasOwner(11)); assert.ok(shared.hasOwner(12));
  await assert.rejects(shared.reserve({chatId:'a',runId:'r4',headId:null},12));
  await shared.reserve({chatId:'a',runId:'r4',headId:'reply'},12);
  assert.ok(!shared.release('r4',11));
  assert.ok(shared.release('r4',12));
});

test('over-limit concurrent save preserves both durable state and its image ownership', async t => {
  const {shared,data,file} = await setup(t,[chat('a')]);
  const oversized = change(data,s=> {s.chats[0].draft = 'x'.repeat(32 * 1024 * 1024);s.chats[0].draftFiles = [image];});
  await assert.rejects(shared.commit(oversized,{source:1}),/32 MB/);
  assert.equal((await shared.read()).chats[0].draft,'');
  assert.deepEqual(await file.read(),data);
  await assert.rejects(fs.readdir(file.directory),{code:'ENOENT'});
  await shared.commit(change(data,s=> {s.chats[0].draft='可重试';}),{source:1});
  assert.equal((await file.read()).chats[0].draft,'可重试');
});

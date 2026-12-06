'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const history = require('../renderer/history.js');
const { ConversationFile } = require('./storage.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

test('history and search include organized chats and pending-only drafts, while skipping a blank new chat', () => {
  const blank = {title:'新对话',messages:[]};
  assert.equal(history.hasHistory(blank),false);
  assert.equal(history.hasHistory(blank,2),true);
  for (const data of [{messages:[{}]},{draft:'草稿'},{pinned:true},{unread:true},
    {archived:true},{group:'文章'},{title:'改名后的聊天'}]) {
    assert.equal(history.hasHistory({...blank,...data}),true);
  }
});

test('legacy chats default to recent history and preserve messages, drafts and native session state', () => {
  const old = {title:'旧记录', messages:[{id:'r',sessionId:'native'}], draft:'继续', updated:850};
  const expected = structuredClone(old);
  history.normalize(old);
  assert.deepEqual(old,{...expected,pinned:false,archived:false,unread:false,group:''});
  Object.assign(old,{pinned:1,archived:'false',unread:null,group:{name:'旧组'}});
  history.normalize(old);
  assert.deepEqual(old,{...expected,pinned:false,archived:false,unread:false,group:''});
});

test('scoped filtering keeps archived rows separate and preserves pinned priority in all sort orders', () => {
  const chats = [
    {title:'文稿 10',updated:8,unread:true,group:'研发'},
    {title:'文稿 2',updated:4,group:'研发'},
    {title:'置顶',updated:0,pinned:true},
    {title:'留存',updated:12,archived:true,unread:true,pinned:true,group:'研发'},
    {title:'其他',updated:15,projectId:'P',group:'档案'},
  ];
  const local = history.scopedChats(chats,null);
  const select = (range,group,sort) => history.listChats(local,{range,group},sort).map(c=>c.title);
  assert.deepEqual(select('recent',null,'recent'),['置顶','文稿 10','文稿 2']);
  assert.deepEqual(select('recent',null,'oldest'),['置顶','文稿 2','文稿 10']);
  assert.deepEqual(select('recent','研发','title'),['文稿 2','文稿 10']);
  assert.deepEqual(select('unread',null,'recent'),['文稿 10']);
  assert.deepEqual(select('pinned','', 'recent'),['置顶']);
  assert.deepEqual(select('archived','研发','recent'),['留存']);
  assert.deepEqual(history.groupNames(local),['研发']);
  assert.deepEqual(history.groupNames(history.scopedChats(chats,'P')),['档案']);
  assert.deepEqual(chats.map(c=>c.title),['文稿 10','文稿 2','置顶','留存','其他']);
});

test('opening from outside the sidebar changes only incompatible filters in ordinary and pinned projects', t => {
  globalThis.state = {projectCatalog:{projects:[{id:'first',pinned:false},{id:'second',pinned:true}]}};
  t.after(() => {delete globalThis.state;});
  const chat={projectId:'first',unread:true,group:'研发'};
  const view=history.viewFor(chat.projectId), other=history.viewFor('second');
  Object.assign(view,{range:'unread',group:'研发'}); other.range='archived';
  history.reveal(chat); assert.deepEqual(view,{range:'unread',group:'研发'});
  chat.unread=false; history.reveal(chat); assert.deepEqual(view,{range:'recent',group:'研发'});
  chat.group=''; history.setArchived(chat,true); history.reveal(chat);
  assert.deepEqual(view,{range:'archived',group:null});
  history.setArchived(chat,false); history.reveal(chat);
  assert.deepEqual(view,{range:'recent',group:null});
  assert.equal(other.range,'archived');
  history.reveal({projectId:'second',group:'',archived:false});
  assert.deepEqual(other,{range:'recent',group:null});
  assert.deepEqual(view,{range:'recent',group:null});
});

test('chat organization survives a disk restart, restore keeps the draft and all answer versions', async t => {
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-history-'));
  const file=path.join(dir,'conversations.json');
  t.after(async()=>{await fs.rm(dir,{recursive:true,force:true});});
  const chat={id:'C',title:'留存',updated:900,draft:'待确认',unread:true,pinned:true,group:'评审',
    messages:[{id:'q',role:'user',text:'提问'},{id:'a1',parentId:'q',role:'assistant',text:'原稿'},
      {id:'a2',parentId:'q',role:'assistant',text:'修订'}],headId:'a2'};
  history.setArchived(chat,true);
  await new ConversationFile(file).write({version:2,chats:[chat],selected:chat.id,historySort:'title'});
  const reopened=await new ConversationFile(file).read();
  assert.equal(reopened.historySort,'title');
  const restored=reopened.chats[0]; history.normalize(restored);
  assert.deepEqual(restored,chat);
  history.setArchived(restored,false);
  assert.deepEqual(restored,{...chat,archived:false});
});

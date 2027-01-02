'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const renderer = name => fs.readFileSync(path.join(__dirname,'../renderer',name),'utf8');
const {localIndex,locate,resultNumber,occurrences,globalHits} =
  vm.compileFunction(['turn-file-evidence.js','conversation-turn.js','conversation.js','chat-search.js'].map(renderer).join('\n')+
    '\nreturn module.exports;', ['module'])({exports:{}});

test('literal search keeps original UTF-16 offsets through Unicode folding, emoji and punctuation', () => {
  assert.deepEqual([...occurrences('İ…🌳 Ab[.] aB[.]','ab[.]')], [{offset:5,length:5},{offset:11,length:5}]);
  assert.deepEqual([...occurrences('pß qK','k')],[{offset:4,length:1}]);
  assert.deepEqual([...occurrences('abc','')],[]);
});

test('global search includes archived and off-path versions, preserving separate title and message occurrences', () => {
  const messages = [
    {id:'u',role:'user',parentId:null,text:'旧'},
    {id:'a',role:'assistant',parentId:'u',text:'旧和旧'},
    {id:'b',role:'assistant',parentId:'u',text:'新'},
  ];
  const chats=[{id:'A',title:'旧标题',messages,headId:'b',updated:1},
    {id:'B',title:'归档旧聊',messages:[],archived:true,updated:2}];
  const hits = [...globalHits(chats,'旧','all')];
  assert.deepEqual(hits.map(h=>[h.chat.id,h.message?.id,h.offset,h.otherVersion]),
    [['B',undefined,2,undefined],['A',undefined,0,undefined],['A','u',0,false],
      ['A','a',0,true],['A','a',2,true]]);
  assert.deepEqual([...globalHits(chats,'旧','archived')].map(h=>h.chat.id),['B']);
  assert.deepEqual([...globalHits(chats,'','active')].map(h=>h.chat.id),['A']);
  assert.equal(chats[0].headId,'b');
});

test('global search combines project scope with archived status and distinguishes multiple projects and ordinary chats', () => {
  const chats = [
    {id:'one',title:'报告',messages:[],projectId:'P'},
    {id:'archive',title:'旧报告',messages:[],projectId:'P',archived:true},
    {id:'two',title:'报告',messages:[],projectId:'Q'},
    {id:'outside',title:'报告',messages:[],projectId:null},
  ];
  const find = (scope,project) => [...globalHits(chats,'报告',scope,project)].map(hit => hit.chat.id);
  assert.deepEqual(find('all','P'),['one','archive']);
  assert.deepEqual(find('active','P'),['one']);
  assert.deepEqual(find('archived','P'),['archive']);
  assert.deepEqual(find('all',null),['outside']);
  assert.deepEqual(find('archived','Q'),[]);
});

test('a branch matches its visible title and highlights the shared topic for legacy title searches', () => {
  const chat = {id:'old-branch',title:'续聊 · Continue · 整理湖畔交通路线',headId:'a',
    messages:[{id:'a',parentId:null,inherited:true,text:'先找公交。'}]};
  const find = query => [...globalHits([chat],query,'all')].map(hit => [hit.title,hit.offset,hit.length]);
  const title = '新分支 · 整理湖畔交通路线';
  assert.deepEqual(find('新分支'),[[title,0,3]]);
  assert.deepEqual(find('续聊'),[[title,6,0]]);
  assert.deepEqual(find('续聊 · 整理'),[[title,6,2]]);
  assert.deepEqual(find('湖畔'),[[title,8,2]]);
  const [message] = globalHits([chat],'公交','all');
  assert.equal(message.text.slice(message.offset,message.offset+message.length),'公交');
});

test('sparse chat hit index locates and recovers exact offsets across messages and checkpoints', () => {
  const messages = [{id:'a',text:'a. '.repeat(1300)},{id:'b',text:'A. A.'}];
  const cache = new WeakMap(), query = 'a.';
  const index = localIndex(messages,query,cache);
  assert.equal(index.total,1302);
  assert.ok(index.groups[0].checkpoints.length <= 11);
  for (const n of [0,127,128,255,1025,1299,1300,1301]) {
    const hit = locate(index,n,query);
    assert.equal(hit.offset,(n<1300 ? n : n-1300) * 3);
    assert.equal(resultNumber(index,hit.message.id,hit.offset,query),n);
  }
  messages[1].text += ' a.';
  assert.equal(localIndex(messages,query,cache).total,1303);
  assert.equal(resultNumber(index,'gone',0,query),-1);
  assert.equal(resultNumber(index,'b',1,query),-1);
  assert.equal(locate(index,1302,query),null);
});

test('empty default-titled chat history is searchable when organized or holding a pending attachment', () => {
  const history = require('../renderer/history.js');
  const chats = [{id:'blank'}, {id:'archived',archived:true}, {id:'pinned',pinned:true},
    {id:'unread',unread:true}, {id:'grouped',group:'资料'}, {id:'pending'}]
    .map(c => ({title:'新对话',messages:[],draft:'',...c}));
  const listed = chats.filter(c => history.hasHistory(c,c.id === 'pending'));
  for (const q of ['','新对话']) {
    assert.deepEqual([...globalHits(listed,q,'all')].map(h=>h.chat.id),['archived','pinned','unread','grouped','pending']);
  }
  assert.deepEqual([...globalHits(listed,'新对话','archived')].map(h=>h.chat.id),['archived']);
});

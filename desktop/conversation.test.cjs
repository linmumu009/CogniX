'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { conversationPath, currentWorkspacePath, messageVersions, selectVersion, restoreConversation, recentExchanges, turnPrompt,
  displayChatTitle, continuationTitle, isContinuationChat, inheritExchanges, branchSourceTitle } = require('../renderer/conversation.js');

test('branch dividers keep the immediate parent name without copying it into the model prompt',()=>{
  const source = {title:'新分支 · 项目研讨',messages:[{inherited:true}]};
  const branch = {title:'新分支 · 项目研讨',messages:[],headId:null};
  let n=0;
  inheritExchanges(branch,[{user:'first',assistant:'answer'}],()=>String(++n),source);
  source.title='changed';
  branch.title='custom name';branch.titleCustomized=true;
  const restored=JSON.parse(JSON.stringify(branch));
  restoreConversation(restored,false);
  assert.equal(branchSourceTitle(restored),'新分支 · 项目研讨');
  assert.doesNotMatch(turnPrompt('next',[],recentExchanges(restored.messages)),/项目研讨/);
  assert.equal(branchSourceTitle({messages:[],title:'新分支 · 普通对话'}),'');
  const legacy={messages:[{inherited:true}],title:'新分支 · 新分支 · 原任务'};
  assert.equal(branchSourceTitle(legacy),'原任务');
  assert.equal(branchSourceTitle({...legacy,title:'New branch · Topic'}),'Topic');
  assert.equal(branchSourceTitle({...legacy,titleCustomized:true}),'');
  assert.equal(branchSourceTitle({...legacy,title:'旁聊 · 任务'}),'');
});

test('continued chat titles collapse old prefixes without rewriting user titles', () => {
  const chat = {title:'续聊 · Continue · 续聊 · Review notes',messages:[{inherited:true}]};
  assert.equal(displayChatTitle(chat),'新分支 · Review notes');
  assert.equal(displayChatTitle(chat,{searchable:true}),'续聊 · Review notes');
  assert.equal(continuationTitle(chat,'Continue · ','New chat'),'Continue · Review notes');
  const branch = {...chat,title:'New branch · Review notes'};
  assert.equal(isContinuationChat(branch),true);
  assert.equal(displayChatTitle(branch),'New branch · Review notes');
  assert.equal(continuationTitle(branch,'新分支 · ','新对话'),'新分支 · Review notes');
  assert.equal(continuationTitle({...branch,titleCustomized:true},'新分支 · ','新对话'),'新分支 · New branch · Review notes');
  assert.equal(chat.title,'续聊 · Continue · 续聊 · Review notes');
  assert.equal(displayChatTitle({...chat,titleCustomized:true}),chat.title);
  assert.equal(displayChatTitle({...chat,messages:[{}]}),chat.title);
  assert.equal(isContinuationChat({...chat,title:'核对记录',titleCustomized:true}),true);
  assert.equal(isContinuationChat({...chat,title:'旁聊 · 核对记录',sideChat:{chatId:'original'}}),false);
  assert.equal(continuationTitle({...chat,title:'续聊 · Continue ·'},'续聊 · ','新对话'),'续聊 · 新对话');
  const long = {...chat,title:'Continue · '+('路'.repeat(100))};
  assert.equal(continuationTitle(long,'续聊 · ','新对话'),'续聊 · '+('路'.repeat(100)));
});

test('moving a chat preserves readable versions and starts an independent CLI history', () => {
  const messages = [
    {id:'old-q',parentId:null,role:'user',text:'old project'},
    {id:'old-a',parentId:'old-q',role:'assistant',text:'old answer',status:'done',sessionId:'original'},
  ];
  const chat = {messages,headId:'old-a'};
  assert.equal(currentWorkspacePath(chat).at(-1).sessionId,'original');
  chat.contextStart = messages.length;
  assert.deepEqual(currentWorkspacePath(chat),[]);
  messages.push({id:'new-q',parentId:'old-a',role:'user',text:'new project'},
    {id:'new-a',parentId:'new-q',role:'assistant',text:'new answer',status:'done',sessionId:'new'});
  chat.headId = 'new-a';
  assert.equal(conversationPath(chat).length,4);
  assert.equal(currentWorkspacePath(chat).at(-1).sessionId,'new');
  assert.deepEqual(recentExchanges(currentWorkspacePath(chat)).map(pair => pair.user),['new project']);
  assert.deepEqual(currentWorkspacePath(chat,'old-a'),[]);
});

test('switching a reply version restores that version’s downstream messages', () => {
  const messages = [
    {id:'q1',parentId:null,role:'user'},
    {id:'a1',parentId:'q1',role:'assistant'},
    {id:'q2',parentId:'a1',role:'user'},
    {id:'a2',parentId:'q2',role:'assistant'},
    {id:'retry',parentId:'q1',role:'assistant'},
  ];
  const chat = {messages,headId:'retry'};
  assert.deepEqual(messageVersions(chat,messages[1]).map(m => m.id),['a1','retry']);
  selectVersion(chat,'a1');
  assert.deepEqual(conversationPath(chat).map(m => m.id),['q1','a1','q2','a2']);
  selectVersion(chat,'retry');
  assert.deepEqual(conversationPath(chat).map(m => m.id),['q1','retry']);
});

test('legacy history keeps native resume only if the final reply completed', () => {
  const chat = {sessionId:'native-123',messages:[
    {id:'q',role:'user',text:'Question',files:['old.txt']},
    {id:'a',role:'assistant',text:'Reply',status:'done'},
  ]};
  const interrupted = structuredClone(chat);
  interrupted.messages[1].status = 'pending';
  restoreConversation(chat,true);
  restoreConversation(interrupted,true);
  assert.equal(chat.sessionId,undefined);
  assert.equal(conversationPath(chat).at(-1).sessionId,'native-123');
  assert.equal(conversationPath(interrupted).at(-1).sessionId,undefined);
  assert.equal(conversationPath(interrupted).at(-1).status,'cancelled');
  assert.deepEqual(chat.messages[0].files,['old.txt']);
});

test('a fresh CLI receives only completed text excerpts from the selected path', () => {
  const messages = [];
  for (let n = 0; n < 6; n++) {
    messages.push(
      {role:'user',text:'Question '+n,attachments:[{name:'file',text:'PRIVATE FILE'}]},
      {role:'assistant',text:'Reply '+n,status:n === 5 ? 'error' : 'done',sessionId:'private-session'},
    );
  }
  const context = recentExchanges(messages);
  assert.deepEqual(context.map(pair => pair.user),['Question 1','Question 2','Question 3','Question 4']);
  const prompt = turnPrompt('Follow-up',[],context);
  assert.ok(prompt.includes('Reply 4'));
  assert.ok(prompt.endsWith('Follow-up'));
  for (const value of ['Reply 5','PRIVATE FILE','private-session']) assert.ok(!prompt.includes(value));
});

test('citation numbers match the saved attachment order including images and project instructions', () => {
  const files = [{kind:'image',name:'图.png'}, {name:'说明',text:'简练',projectContext:{key:'instructions'}},
    {kind:'text',name:'数据.csv',text:'1,2'}];
  const prompt = turnPrompt('总结',files,[]);
  assert.ok(prompt.includes(JSON.stringify(files.map((file,i)=>({number:i+1,name:file.name})))));
  assert.ok(prompt.includes('简练') && prompt.includes('1,2'));
  assert.equal(turnPrompt('总结',[],[]),'总结');
});

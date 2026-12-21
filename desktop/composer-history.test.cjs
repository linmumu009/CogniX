'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createPromptHistory} = require('../renderer/composer-history.js');
const {conversationPath} = require('../renderer/conversation.js');

function setup() {
  const input = {value:'',selectionStart:0,selectionEnd:0,scrollTop:0,
    setSelectionRange(start,end) {this.selectionStart=start;this.selectionEnd=end;}};
  const chat = {id:'chat',draft:'',headId:'reply',messages:[
    {id:'first',role:'user',text:'原始问题'},
    {id:'a',role:'assistant',parentId:'first',text:'答复'},
    {id:'edit',role:'user',parentId:'a',text:'另一分支'},
    {id:'second',role:'user',parentId:'a',text:'第二轮\n包含换行',attachments:[{name:'文档'}]},
    {id:'b',role:'assistant',parentId:'second',text:'其他答复'},
    {id:'files',role:'user',parentId:'b',text:'请阅读所附文件。',files:['test']},
    {id:'reply',role:'assistant',parentId:'files',text:'回复'},
  ]};
  const history=createPromptHistory(input);
  const key=(key,extra={})=>{
    let handled=false;
    const result=history.key({key,...extra,preventDefault(){handled=true;}},chat,()=>conversationPath(chat));
    assert.equal(handled,result);
    return handled;
  };
  return {input,chat,history,key};
}

test('only recall visible user text, keep repeated turns distinct and stop at the oldest',()=>{
  const {input,chat,history,key}=setup();
  chat.messages.push({role:'user',id:'repeat',text:'第二轮\n包含换行',parentId:chat.headId});
  chat.headId='repeat';
  const before=structuredClone(chat);
  assert.equal(key('ArrowDown'),false);
  for (const text of ['第二轮\n包含换行','第二轮\n包含换行','原始问题','原始问题']) {
    assert.ok(key('ArrowUp'));
    assert.equal(input.value,text);
    assert.equal(history.preview(chat),text);
  }
  for (const text of ['第二轮\n包含换行','第二轮\n包含换行','']) {
    assert.ok(key('ArrowDown'));
    assert.equal(input.value,text);
  }
  assert.equal(history.preview(chat),undefined);
  assert.deepEqual(chat,before);
});

test('scope navigation to the original draft, chat and branch; leave native keys untouched',()=>{
  for (const change of [{id:'new'},{headId:'edit'},{contextStart:1},{draft:'another window'},{sealed:true}]) {
    const {chat,key,history}=setup();
    assert.ok(key('ArrowUp'));
    assert.equal(history.preview({...chat,...change}),undefined);
    assert.equal(history.preview(chat),undefined);
  }
  const {input,chat,key}=setup();
  for (const extra of [{isComposing:true},{keyCode:229},{shiftKey:true},{altKey:true},{ctrlKey:true},{metaKey:true},{defaultPrevented:true}])
    assert.equal(key('ArrowUp',extra),false);
  input.value=chat.draft='草稿';
  input.selectionEnd=2;
  assert.equal(key('ArrowUp'),false);
  input.selectionEnd=0;
  assert.ok(key('ArrowUp'));
  assert.ok(key('Escape'));
  assert.equal(input.value,chat.draft);
  assert.equal(input.selectionStart,0);
  assert.equal(key('Escape'),false);
  chat.messages=[];
  assert.equal(key('ArrowUp'),false);
});

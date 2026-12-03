'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {decodeForeignChat} = require('./foreign-chat.cjs');
const {decode} = require('./backup-format.cjs');

const message = (role,text) => ({author:{role},content:{content_type:'text',parts:[text]}});
const tree = () => ({id:'real-export-id',title:'版本',current_node:'a1',mapping:{
  a2:{id:'a2',parent:'u',message:message('assistant','再次回答'),children:[]},
  root:{id:'root',parent:null,message:null,children:['hidden']},
  hidden:{id:'hidden',parent:'root',message:message('system',''),children:['u']},
  u:{id:'u',parent:'hidden',message:message('user','问题'),children:['a1','a2']},
  a1:{id:'a1',parent:'u',message:message('assistant','初次回答'),children:[]},
}});

test('ChatGPT parent mappings keep siblings and the selected branch through the normal backup decoder',() => {
  const value = tree(), {chats:[chat]} = decode([value]);
  assert.equal(chat.title,'版本');
  const [user,first,second] = chat.messages;
  assert.deepEqual([user.text,first.text,second.text],['问题','初次回答','再次回答']);
  assert.equal(user.parentId,null);assert.equal(first.parentId,user.id);assert.equal(second.parentId,user.id);
  assert.equal(chat.headId,first.id);assert.equal(chat.id,decodeForeignChat([value]).chats[0].id);
});

test('role/content and text parts import single or grouped chats; external paths and identities are discarded',() => {
  const pair = [{role:'user',content:'Hi',attachments:[]},{role:'assistant',content:[{type:'text',text:'Hello'}]}];
  assert.equal(decodeForeignChat(pair).chats[0].messages[1].text,'Hello');
  const source = {conversations:[{id:'a',messages:pair,cwd:'C:/outside',sessionId:'old'}, {title:'Two',messages:pair}]};
  const result = decodeForeignChat(source);
  assert.equal(result.chats.length,2);assert.notEqual(result.chats[0].id,result.chats[1].id);
  assert.ok(!JSON.stringify(result).includes('C:/outside'));assert.equal(decodeForeignChat({other:true}),null);
});

test('rejects malformed branches, non-chat roles and files without silently dropping content',() => {
  const c=tree();delete c.mapping.a2;
  assert.throws(() => decodeForeignChat(c),/子节点/);
  const cyclic=tree();cyclic.mapping.loop={id:'loop',message:null,parent:'loop'};
  assert.throws(() => decodeForeignChat(cyclic),/循环/);
  for (const value of [[{role:'tool',content:'done'}], [{role:'user',content:'see image',attachments:[{url:'file://a'}]}],
    {role:'assistant',content:[{type:'image_url',image_url:{url:'file:///a'}}]}]) assert.throws(() => decodeForeignChat(value),/纯文本|角色/);
});

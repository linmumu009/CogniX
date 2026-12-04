'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const {projection,validPassphrase}=require('../renderer/vault-state.js');
const {diff}=require('../renderer/conversation-sync.js');

test('ordinary chats round-trip independently of protected placeholders and native saves leave their IDs untouched',() => {
  const protect=projection();
  const records=[
    {id:'A',title:'',messages:[],sealed:true},
    {id:'B',title:'普通对话',messages:[]},
    {id:'C',title:'',messages:[],sealed:true},
  ];
  const ordinary=protect.ordinary(records);
  assert.deepEqual(ordinary,[records[1]]);
  assert.equal(diff({chats:records},{chats:protect.withPlaceholders(ordinary)}),null);
  const edit=diff({chats:records},{chats:protect.withPlaceholders([{...records[1],draft:'仅普通草稿'}])});
  assert.deepEqual(edit.edits.map(e=>e.id),['B']);
  const stale={id:'C',title:'private',messages:[{id:'q',role:'user',text:'previously visible'}]};
  assert.deepEqual(protect.ordinary([records[0],records[1],stale],records),ordinary);
  assert.equal(protect.withPlaceholders([...ordinary,stale]).find(c=>c.id==='C'),records[2]);
  protect.ordinary([records[0],records[1],stale]);
  assert.equal(protect.has('C'),false);
  assert.deepEqual([...protect.ids()],['A']);
});

test('passphrase length uses Unicode code points and UTF-8 byte length without trimming or normalizing',() => {
  assert.equal(validPassphrase('🔥'.repeat(7)),false);
  assert.equal(validPassphrase('🔥'.repeat(8)),true);
  assert.equal(validPassphrase('🔥'.repeat(256)),true);
  assert.equal(validPassphrase('🔥'.repeat(257)),false);
  assert.equal(validPassphrase('x'.repeat(7)+'\uD800'),false);
  assert.equal(validPassphrase('Ab cdeF '),true);
});

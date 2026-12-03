'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {turnPageAccess} = require('./page-access.cjs');
const {cleanChat} = require('./backup-format.cjs');

test('a grant replaced on the same tab and origin requires a new per-turn selection',async () => {
  const page = {tabId:'tab-a',origin:'https://example.org',url:'https://example.org/a',title:'A'};
  let granted = {...page,grantId:'first'};
  const selected = {...granted};
  const browser = {grants:() => [granted],read:async () => ({url:page.url,text:'A'})};
  const access = turnPageAccess(browser,{ownerId:1,chatId:'chat'},selected,() => true);
  assert.deepEqual(access.list(),[page]);
  assert.equal((await access.read(page)).text,'A');
  granted = {...page,grantId:'second'};
  assert.deepEqual(access.list(),[]);
  await assert.rejects(access.read(page),/权限/);
  assert.throws(()=>turnPageAccess(browser,{ownerId:1,chatId:'chat'},selected,()=>true),/失效/);
});

test('research backup keeps evidence, closes unfinished actions and strips tools and connection grants',() => {
  const url='https://example.org/evidence',action={id:'item',action:'search',status:'running',
    via:'mcp',server:'documentation',tool:'search',queries:['example'],sources:[url,url],grantId:'secret'};
  const saved=cleanChat({id:'c',title:'Report',messages:[{id:'answer',parentId:null,role:'assistant',
    text:'Evidence',research:{mode:'report',actions:[action]},browserToolRegistered:true,sessionId:'run'}]}, {},false);
  const reply=saved.messages[0], restored=reply.research.actions[0];
  assert.deepEqual(restored.sources,[url]);assert.equal(restored.server,'documentation');
  assert.equal(restored.status,'error');assert.equal(restored.grantId,undefined);
  assert.equal(reply.browserToolRegistered,undefined);assert.equal(reply.sessionId,undefined);
});

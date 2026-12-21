'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {conversationPath,displayConversationPath,displayOrigin,linkDisplayHistory,sideChatContext,
  inheritExchanges,recentExchanges,turnPrompt,prepareConversationSave} = require('../renderer/conversation.js');

function makeChat(id,harness) {
  return {id,title:'任务',harness,cwd:'/work',projectId:'project',headId:null,messages:[]};
}
function append(chat,text,extra={}) {
  const q = {id:chat.id+'-q'+chat.messages.length,role:'user',parentId:chat.headId,text:'question '+text};
  const a = {id:chat.id+'-a'+chat.messages.length,role:'assistant',parentId:q.id,text,harness:chat.harness,status:'done',...extra};
  chat.messages.push(q,a);
  chat.headId = a.id;
  return a;
}
function branch(source,id,harness,headId=source.headId) {
  const next = makeChat(id,harness);
  let n = 0;
  inheritExchanges(next,sideChatContext(source,headId),()=>id+'-'+(++n),source);
  linkDisplayHistory(next,source,headId);
  return next;
}
function wire(chat) {
  return turnPrompt('next',[],recentExchanges(conversationPath(chat)));
}

test('all eight agents display complete original turns without adding history to CLI requests or stored branches',()=>{
  const agents = ['codex','claude','qwen','gemini','stepcode','antigravity','zcode','deepseek'];
  for (const origin of agents) {
    const source = makeChat('base',origin);
    append(source,'only-in-first-turn');
    source.messages[0].attachments=[{name:'private.txt',text:'attachment-body'}];
    for (let i=2;i<=5;i++) append(source,'turn'+i);
    const last = append(source,'a'.repeat(1600)+'not-in-excerpt'+'b'.repeat(1600),{
      startedAt:1000,finishedAt:12000,model:'m',providerName:'test',usage:{turn:{total:42}},
      timeline:[{name:'only-in-timeline'}],sessionId:'private-session',
      reviewId:'original-review',artifacts:[{id:'artifact',path:'doc.docx'}],
    });
    for (const target of agents) {
      const copy = branch(source,'copy',target);
      const before = structuredClone(copy);
      const visible = displayConversationPath(copy,[source,copy]);
      assert.deepEqual(visible.map(m=>m.text),source.messages.map(m=>m.text));
      assert.equal(visible.at(-1).id,copy.headId);
      assert.equal(displayOrigin(visible.at(-1)).message,last);
      assert.equal(displayOrigin(visible.at(-1)).chat,source);
      assert.equal(visible.at(-1).reviewId,last.reviewId);
      assert.deepEqual(visible.at(-1).usage,last.usage);
      assert.equal(visible[0].attachments[0].text,'attachment-body');
      assert.ok(visible.every(m=>m.inherited));
      assert.equal(displayOrigin(visible.at(-1)).dividers[0].harness,origin===target ? undefined : target);
      assert.deepEqual(copy,before);
      assert.equal(copy.messages.length,8);
      assert.equal(wire(copy),turnPrompt('next',[],sideChatContext(source)));
      const persisted = prepareConversationSave([copy]).chats;
      assert.doesNotMatch(JSON.stringify(persisted)+wire(copy),/only-in-first-turn|not-in-excerpt|only-in-timeline|original-review|private-session|attachment-body|doc\.docx/);
    }
  }
});

test('a chain of switches follows the exact ancestor versions, even after reload or later edits',()=>{
  const source = makeChat('root','codex');
  const selected = append(source,'chosen');
  append(source,'not-selected');
  const first = branch(source,'first','claude',selected.id);
  const next = branch(first,'next','qwen');
  append(next,'new answer');
  const last = branch(next,'last','codex');
  append(last,'own reply');
  append(source,'appended later');
  append(first,'hidden');
  const chats = JSON.parse(JSON.stringify([source,first,next,last]));
  const rows = displayConversationPath(chats.at(-1),chats);
  assert.deepEqual(rows.filter(m=>m.role==='assistant').map(m=>m.text),['chosen','new answer','own reply']);
  assert.deepEqual(rows.flatMap(m=>displayOrigin(m)?.dividers.map(d=>d.harness) || []),['claude','qwen','codex']);
  assert.equal(displayOrigin(rows[1]).chat.id,'root');
  assert.equal(displayOrigin(rows[3]).chat.id,'next');
  assert.equal(displayOrigin(rows[5]),undefined);
  assert.equal(new Set(rows.map(m=>m.id)).size,rows.length);
});

test('older display ids cannot shadow an actual row in the destination',()=>{
  const source = makeChat('old','codex');
  for (let i=0;i<5;i++) append(source,'turn'+i);
  const copy = branch(source,'next','claude');
  const actual = append(copy,'own reply',{id:'history-old-old-a0'});
  const rows = displayConversationPath(copy,[source,copy]);
  assert.equal(new Set(rows.map(m=>m.id)).size,rows.length);
  assert.equal(rows.find(row=>row.id===actual.id),actual);
  assert.equal(displayOrigin(rows[1]).message,source.messages[1]);
});

test('unavailable, locked, moved, altered and legacy sources degrade to the existing excerpts',()=>{
  const source = makeChat('root','codex');
  append(source,'doc',{reviewId:'verified'});
  const copy = branch(source,'next','claude');
  for (const candidate of [undefined,{...source,sealed:true},{...source,cwd:'/other'},
    {...source,projectId:'other'},{...source,contextStart:2},{...source,messages:[]},
    {...source,messages:source.messages.map(m=>({...m,text:'changed'}))},{...source,id:'different'}]) {
    const path = displayConversationPath(copy,candidate ? [copy,candidate] : [copy]);
    assert.deepEqual(path,copy.messages);
    assert.ok(!displayOrigin(path.at(-1)));
  }
  assert.deepEqual(displayConversationPath({...copy,displaySource:undefined},[source]),copy.messages);
  assert.deepEqual(displayConversationPath({...copy,contextStart:2},[source]),copy.messages);
  assert.deepEqual(displayConversationPath({...copy,headId:null,messages:[]},[source]),[]);
  assert.deepEqual(displayConversationPath({...copy,displaySource:{...copy.displaySource,chatId:copy.id}},[copy]),copy.messages);
});

test('workspace moves and privacy resets bound handoff independently of what is visible',()=>{
  const source = makeChat('source','deepseek');
  append(source,'old workspace');
  source.contextStart = source.messages.length;
  append(source,'before reset');
  append(source,'after reset',{privacyContextReset:true});
  append(source,'failed',{status:'error'});
  const copy = branch(source,'next','zcode');
  const rows = displayConversationPath(copy,[source,copy]);
  assert.deepEqual(rows.filter(m=>m.role==='assistant').map(m=>m.text),['before reset','after reset','failed']);
  assert.match(wire(copy),/after reset/);
  assert.doesNotMatch(wire(copy),/old workspace|before reset|failed/);
});

test('a display-only switch keeps a failed turn visible without creating history to send',()=>{
  const source = makeChat('source','codex');
  append(source,'failed',{status:'error'});
  const copy = branch(source,'next','claude');
  assert.deepEqual(copy.messages,[]);
  assert.equal(displayConversationPath(copy,[source,copy]).at(-1).text,'failed');
  assert.equal(wire(copy),'next');
  append(copy,'new turn');
  assert.equal(displayConversationPath(copy,[source,copy]).length,4);
  assert.doesNotMatch(wire(copy),/failed/);
});

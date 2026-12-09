'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Turn = require('../renderer/conversation-turn.js');
const {restoreConversation} = require('../renderer/conversation.js');

function fixture() {
  const attachment = {name:'notes.txt',kind:'file',format:'text',text:'Original notes'};
  const question = {id:'q',role:'user',parentId:null,text:'Read the notes.',files:['notes.txt'],attachments:[attachment]};
  const reply = {id:'a',parentId:'q',role:'assistant',text:'',status:'pending',pendingRunId:'run',timeline:[],
    research:{mode:'search',actions:[]},startedAt:1000};
  const chat = {harness:'codex',messages:[question,reply],headId:'a'};
  return {chat,reply,attachment,current:{id:'run',reply}};
}

test('a receipt keeps text, source evidence, and approval history in one reopenable reply',() => {
  const {chat,reply,attachment,current} = fixture();
  const apply = (event,at) => Turn.apply(chat,current,{runId:'run', ...event},at);
  const events = [
    {type:'session',sessionId:'native'},
    {type:'status',text:'Working'},
    {type:'delta',text:'Read '},
    {type:'step',id:'tool',kind:'tool',title:'Read file',status:'running'},
    {type:'research',id:'search',action:'search',queries:['release notes'],status:'done',via:'mcp',sources:['https://example.test/releases']},
    {type:'request',requestId:'permission',kind:'approval',title:'Allow read?',decisions:['allow','deny'],
      extensionMethod:'editor',requiresPrefill:true,ephemeralValues:{draft:['Private editor draft']}},
  ];
  for (const [i,event] of events.entries()) apply(event,1100+i);
  assert.equal(Turn.activeReply(chat),reply);
  assert.equal(Turn.status(reply),'waiting');
  assert.equal(Turn.waiting(reply)[0].requestId,'permission');
  assert.equal(apply(events.at(-1),1200),undefined);
  apply({type:'requestResolved',requestId:'permission',outcome:'allow'},1201);
  apply({type:'requestResolved',requestId:'permission',outcome:'deny'},1202);
  assert.equal(Turn.status(reply),'pending');
  apply({type:'step',id:'tool',kind:'tool',title:'Read file',status:'done'},1300);
  apply({type:'delta',text:'the notes.'},1301);
  apply({type:'request',requestId:'left-open',kind:'question',title:'One last question'},1302);
  assert.equal(apply({type:'done',usage:{turn:{total:16,input:12,output:4,cacheRead:-1},
    session:{total:32,input:24,output:8},contextUsed:11,modelContextWindow:100}},1400).terminal,true);
  assert.equal(apply({type:'error',message:'Duplicate terminal'},1500),undefined);
  assert.equal(apply({type:'delta',text:'late fragment'},1600),undefined);
  assert.equal(Turn.activeReply(chat),undefined);
  assert.equal(Turn.status(reply),'done');
  assert.equal(reply.text,'Read the notes.');
  assert.equal(reply.sessionId,'native');
  assert.equal(reply.finishedAt,1400);
  assert.deepEqual(reply.timeline.filter(step=>step.requestId).map(step=>[step.status,step.outcome]),
    [['done','allow'],['closed','expired']]);
  assert.equal(reply.research.actions[0].sources[0],'https://example.test/releases');
  assert.equal(chat.messages.length,2);
  const persisted = JSON.stringify(chat);
  assert.doesNotMatch(persisted,/Private editor draft/);
  const reopened = JSON.parse(persisted);
  restoreConversation(reopened,false);
  assert.deepEqual(reopened.messages[0].attachments,[attachment]);
  assert.equal(JSON.stringify(reopened.messages[1].timeline),JSON.stringify(reply.timeline));
  assert.equal(reopened.messages[1].status,reply.status);
  assert.deepEqual(reopened.messages[1].usage,{turn:{total:16,input:12,output:4},
    session:{total:32,input:24,output:8},contextUsed:11,modelContextWindow:100});
});

test('Step follow-up closes its previous reply and ignores duplicate or stale deliveries',() => {
  const {chat,current,reply,attachment} = fixture();
  const apply = event => Turn.apply(chat,current,{runId:'run',...event},1234);
  const delivery = {type:'nativeDelivery',mode:'follow_up',originalReplyId:'a',inputId:'input',questionId:'q2',replyId:'a2',
    attachments:[attachment],sessionId:'step-native',text:'Next prompt',previousResult:{type:'done',usage:{turn:{total:16}}}};
  apply({type:'nativeQueued',inputId:'input',mode:'follow_up'});
  apply({type:'delta',replyId:'a',text:'Segment one'});
  assert.equal(apply(delivery).previous,reply);
  assert.equal(reply.status,'done');
  assert.deepEqual(reply.usage,{turn:{total:16}});
  assert.equal(current.reply.usage,undefined);
  assert.equal(reply.timeline[0].status,'done');
  assert.equal(apply(delivery),undefined);
  assert.equal(apply({type:'done',replyId:'a'}),undefined);
  apply({type:'delta',replyId:'a2',text:'Segment two'});
  apply({type:'cancelled',replyId:'a2',sessionResumable:true});
  assert.equal(chat.messages.length,4);
  assert.deepEqual(chat.messages[2].attachments,[attachment]);
  assert.equal(current.reply.text,'Segment two');
  const restored = structuredClone(chat);
  restoreConversation(restored,false);
  assert.equal(restored.messages.at(-1).sessionId,'step-native');
});

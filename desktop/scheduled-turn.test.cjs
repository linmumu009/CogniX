'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname,'../renderer/scheduled-turn.js'),'utf8');
const job = {task:{name:'汇总变动',harness:'codex',providerId:'custom-a',providerRevision:'first',model:'a',
  projectId:'project-a',cwd:'workspace-a',prompt:'汇总项目变动'},run:{id:'occurrence'}};

function workspace({historyEnabled=true,available=true,failCatalog=false}={}) {
  const selected = {id:'selected',draft:'我的未发草稿',draftFiles:[{name:'个人笔记'}],messages:[]};
  const state={selected:selected.id,chats:[selected]},baseline=structuredClone(state);
  const failures=[],started=[];
  let listener;
  const context={state,baseline,selected:() => selected,
    window:{CognixPrivacy:{settings:{historyEnabled}}},
    api:{schedules:{onDispatch:fn => {listener=fn;},dispatchFailed:(id,reason) => failures.push({id,reason})}},
    queueSync:async () => true,createChat:task => ({...task,messages:[],headId:null}),
    availability:new Map([['codex',{available}]]),
    refreshProviderConnections:async () => {if(failCatalog) throw new Error('private upstream diagnostic');},
    startTurn:async (chat,options) => {
      started.push({chat,options});chat.messages.push({id:'result-'+options.scheduledRunId,status:'pending'});
    },uid:()=>'question',save:async () => {baseline.chats=structuredClone(state.chats);return true;},
    renderSidebar:()=>{},CognixTasks:{sync(){}},uiText:s=>s,notice:message => assert.fail(message)};
  vm.runInNewContext(source,context);
  context.window.CognixScheduledTurn.wire();
  return {state,baseline,started,failures,send:listener};
}

test('one background occurrence gets its own chat, exact route and prompt across duplicate deliveries',async () => {
  const w=workspace();
  await Promise.all([w.send(job),w.send(job)]);
  assert.equal(w.started.length,1);
  const {chat,options}=w.started[0];
  assert.equal(chat.id,'schedule-occurrence');
  for (const key of ['harness','model','providerId','providerRevision','projectId','cwd']) assert.equal(chat[key],job.task[key]);
  assert.equal(options.text,job.task.prompt);assert.equal(options.attachments.length,0);
  assert.equal(options.previousId,null);assert.equal(options.researchChoice.mode,'off');
  assert.equal(w.state.selected,'selected');assert.equal(w.state.chats[1].draft,'我的未发草稿');
  assert.equal(w.state.chats[1].draftFiles[0].name,'个人笔记');
});

test('failed catalog and missing harness leave a durable failed result without switching connections',async () => {
  for (const settings of [{failCatalog:true},{available:false}]) {
    const w=workspace(settings);await w.send(job);
    assert.equal(w.started.length,0);
    const chat=w.baseline.chats[0],reply=chat.messages.at(-1);
    assert.equal(chat.providerId,job.task.providerId);assert.equal(chat.headId,'result-occurrence');
    assert.equal(reply.status,'error');assert.match(reply.note,/连接|智能体/);
    assert.doesNotMatch(reply.note,/private upstream diagnostic/);
    assert.equal(w.failures.length,0);
  }
});

test('history-off receives a failed occurrence without starting a turn or saving its contents',async () => {
  const w=workspace({historyEnabled:false});await w.send(job);
  assert.equal(w.state.chats.length,1);assert.equal(w.started.length,0);
  assert.equal(w.failures[0].id,job.run.id);assert.match(w.failures[0].reason,/聊天历史/);
});

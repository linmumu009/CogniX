'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');
const application = readFileSync(path.join(__dirname,'../renderer/tasks.js'),'utf8');
const {record,waiting,goalOperation} = vm.compileFunction(application+'\nreturn CognixTasks;',['window','uid'])({},randomUUID);

test('per-reply updates merge steps, preserve actual decisions and expire outstanding work', () => {
  const a={status:'pending'},b={status:'pending'};
  record(a,{type:'capabilities',steer:true});
  record(a,{type:'step',id:'compile',kind:'tool',title:'构建',status:'running'});
  record(a,{type:'step',id:'compile',kind:'tool',title:'构建',detail:'完成',status:'done'});
  record(b,{type:'request',requestId:'1',kind:'approval',title:'读取文件',detail:'x.txt'});
  record(a,{type:'request',requestId:'1',kind:'approval',title:'读取文件',detail:'y.txt'});
  record(a,{type:'requestResolved',requestId:'1',outcome:'deny'});
  record(a,{type:'request',requestId:'2',kind:'question',title:'输入',questions:[{id:'secret',question:'口令',isSecret:true}]});
  record(a,{type:'requestResolved',requestId:'2',outcome:'answer',answers:{secret:'PRIVATE_INPUT'}});
  record(a,{type:'done'});
  assert.equal(a.timeline.filter(item=>item.id==='step:compile').length,1);
  assert.equal(a.timeline[0].detail,'完成');
  assert.equal(a.timeline[1].outcome,'deny');assert.equal(a.timeline[2].outcome,'answer');
  assert.equal(a.canSteer,undefined);assert.equal(JSON.stringify(a).includes('PRIVATE_INPUT'),false);
  assert.equal(waiting(b).length,1);
  record(b,{type:'cancelled'});b.status='cancelled';
  assert.equal(waiting(b).length,0);assert.equal(b.timeline[0].outcome,'expired');
});

test('activity history retains an outstanding approval when the record limit is reached', () => {
  const reply = {status:'pending'};
  record(reply,{type:'request',requestId:'active',kind:'approval',title:'批准',detail:'实际请求范围'});
  for (let i=0;i<200;i++) record(reply,{type:'status',text:'progress '+i});
  assert.ok(reply.timeline.length <= 140);
  assert.ok(reply.omittedSteps>0);assert.equal(waiting(reply)[0].detail,'实际请求范围');
});

test('only full Qwen goal commands select a goal operation, and stopping a process preserves its last native state', () => {
  assert.equal(goalOperation('/goal'),'status');
  assert.equal(goalOperation('/goal pause'),'pause');
  assert.equal(goalOperation('/goal build the index'),'set');
  assert.equal(goalOperation('Discuss /goal pause'),null);
  const reply={status:'pending'};
  record(reply,{type:'step',id:'qwen-goal',kind:'plan',status:'running',goalRecorded:true,title:'Qwen 持续目标 · 进行中'});
  record(reply,{type:'cancelled'});
  assert.equal(reply.timeline[0].status,'reported');
});

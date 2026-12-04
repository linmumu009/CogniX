'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {Schedules} = require('./schedules.cjs');
const {ScheduleHost,resultOf} = require('./schedule-host.cjs');

test('a queued renderer cannot dispatch after pause, switch its bound route, or replay after host restart',async t => {
  const temp = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(temp,'cognix-schedule-gate-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const filename=path.join(dir,'schedules.json'), snapshot={chats:[]};
  let now=Date.parse('2031-11-08T09:00Z'), calls=0;
  function setup() {
    const store=new Schedules(filename,{now:()=>now}), deliveries=[];
    const window={id:4,win:{webContents:{send:(_,item)=>deliveries.push(item)}}};
    const host=new ScheduleHost({store,allowed:()=>true,windowFor:()=>window});
    return {store,host,deliveries};
  }
  const {store,host,deliveries}=setup();
  const task=await store.save({name:'测试一轮',prompt:'测试内容',harness:'codex',model:'test',providerId:'local',
    providerRevision:'rev-1',trigger:{type:'daily',timezone:'UTC',time:'10:00'},missed:'latest'});
  const request=({run})=>({runId:run.id,chatId:'schedule-'+run.id,prompt:task.prompt,harness:task.harness,
    model:task.model,providerId:task.providerId,providerRevision:task.providerRevision});
  now+=3600000;
  await host.poll(snapshot);
  assert.equal(deliveries.length,1);
  const paused=await store.updateState({...task,state:'paused'});
  await assert.rejects(host.authorize(4,request(deliveries[0])),/暂停/);
  await store.updateState({...paused,state:'active'});
  await assert.rejects(host.authorize(4,request(deliveries[0])),/暂停/);
  now+=86400000;
  await host.poll(snapshot);
  const newTurn=request(deliveries[1]);
  await assert.rejects(host.authorize(5,newTurn),/失效/);
  await assert.rejects(host.authorize(4,{...newTurn,providerId:'wrong-target'}),/失效/);
  await assert.rejects(host.authorize(4,{...newTurn,browserTool:{tabId:'wrong'}}),/失效/);
  await host.authorize(4,newTurn);
  calls++;
  const restarted=setup();
  await restarted.store.recover(run=>resultOf(snapshot,run,true));
  now-=3600000;
  await restarted.host.poll(snapshot);
  now+=3600000;
  await restarted.host.poll(snapshot);
  await assert.rejects(restarted.host.authorize(4,newTurn),/失效/);
  assert.equal(calls,1);assert.equal(restarted.deliveries.length,0);
  assert.equal((await restarted.store.list()).runs.find(run=>run.id===newTurn.runId).status,'interrupted');
});

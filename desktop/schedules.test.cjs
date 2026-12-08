'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {Schedules,preparePortable}=require('./schedules.cjs');

const moment=value=>Date.parse(value+'Z');
const daily={type:'daily',timezone:'Asia/Shanghai',time:'08:00'};
const definition=(options={})=>({name:'每日简报',prompt:'列出待确认的问题。',harness:'codex',trigger:daily,missed:'latest',...options});
async function setup(t,start='2026-11-01T00:00:00') {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-schedules-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  let now=moment(start);
  const file=path.join(root,'schedules.json');
  const store=()=>new Schedules(file,{now:()=>now});
  return {file,store,at:value=>{now=moment(value);},s:store()};
}
test('named-zone wall clock skips spring gaps, fires once per fold, and handles non-hour offset changes',async t=>{
  const {s,at}=await setup(t,'2026-03-07T12:00:00');
  const zone='America/New_York';
  const save=trigger=>s.save(definition({trigger:{timezone:zone,...trigger}}));
  await assert.rejects(save({type:'once',date:'2026-03-08',time:'02:15'}),/时区调整/);
  assert.equal((await save({type:'daily',time:'02:15'})).nextAt,moment('2026-03-09T06:15:00'));
  assert.equal((await save({type:'weekly',weekday:0,time:'02:15'})).nextAt,moment('2026-03-15T06:15:00'));
  await assert.rejects(save({type:'once',date:'2026-02-30',time:'02:15'}),/日期不存在/);
  await assert.rejects(save({type:'daily',timezone:'invalid/zone',time:'02:15'}),/时区/);
  const fold=await save({type:'once',date:'2026-11-01',time:'01:15'});
  assert.equal(fold.nextAt,moment('2026-11-01T05:15:00'));
  at('2026-11-01T05:15:00');
  const claims=await s.tick();assert.equal(claims.filter(r=>r.taskId===fold.id).length,1);
  at('2026-11-01T06:15:00');
  assert.equal((await s.tick()).some(r=>r.taskId===fold.id),false);
  assert.equal((await save({type:'daily',timezone:'Asia/Kathmandu',time:'12:30'})).nextAt,moment('2026-11-01T06:45:00'));
  at('2026-10-03T12:00:00');
  assert.equal((await save({type:'daily',timezone:'Australia/Lord_Howe',time:'02:10'})).nextAt,moment('2026-10-04T15:10:00'));
});

test('timer coalesces multi-day downtime, consumes skipped slots and keeps its watermark through restart and clock rollback',async t=>{
  const {s,at,store}=await setup(t);
  const latest=await s.save(definition()), skipped=await s.save(definition({missed:'skip'}));
  at('2026-11-05T03:00:00');
  const [a,b]=await Promise.all([s.tick(),s.tick()]);
  assert.equal(a.length+b.length,1);assert.equal(a[0].dueAt,moment('2026-11-05T00:00:00'));
  assert.equal(a[0].taskId,latest.id);
  let saved=await s.list();
  assert.equal(saved.runs.filter(r=>r.taskId===skipped.id && r.status==='skipped').length,1);
  assert.equal(saved.tasks.find(r=>r.id===skipped.id).nextAt,moment('2026-11-06T00:00:00'));
  const cold=store();
  assert.deepEqual(await cold.tick(),[]);
  await cold.recover();
  at('2026-11-03T12:00:00');
  assert.deepEqual(await cold.tick(),[]);
  const paused=await cold.updateState({...latest,state:'paused'});
  const resumed=await cold.updateState({...paused,state:'active'});
  assert.equal(resumed.nextAt,moment('2026-11-06T00:00:00'));
  at('2026-11-06T00:00:10');
  assert.equal((await cold.tick()).length,2);
  at('2026-11-07T00:00:00');
  assert.deepEqual(await cold.tick(),[]);
  saved=await cold.list();
  assert.equal(saved.runs.filter(r=>r.status==='skipped' && r.dueAt===moment('2026-11-07T00:00:00')).length,2);
});

test('manual retry is idempotent, editing, pausing and archiving revoke queued dispatch, only one begin starts work',async t=>{
  const {s,at}=await setup(t);
  let task=await s.save(definition());
  const firstKey=task.manualKey;
  const [first,duplicate]=await Promise.all([s.manual(task.id,firstKey),s.manual(task.id,firstKey)]);
  assert.equal(first.id,duplicate.id);
  await assert.rejects(s.manual(task.id,(await s.list()).tasks[0].manualKey),/正在运行/);
  task=await s.save({...task,prompt:'改过的提示'});
  assert.equal(await s.begin(first.id),null);
  const second=await s.manual(task.id,task.manualKey);
  const stale=task;
  task=await s.updateState({...task,state:'paused'});
  assert.equal(await s.begin(second.id),null);
  await assert.rejects(s.manual(task.id,'paused-click'),/恢复/);
  await assert.rejects(s.save({...stale,name:'过期的编辑'}),/刷新/);
  at('2026-11-04T17:00:00');
  assert.deepEqual(await s.tick(),[]);
  task=await s.updateState({...task,state:'active'});
  assert.equal(task.nextAt,moment('2026-11-05T00:00:00'));
  at('2026-11-05T00:00:00');
  const [timed]=await s.tick();
  const results=await Promise.all([s.begin(timed.id),s.begin(timed.id)]);
  assert.equal(results.filter(Boolean).length,1);
  await s.updateState({...task,state:'archived'});
  assert.equal((await s.list()).runs.find(r=>r.id===timed.id).status,'running');
  await s.finish(timed.id,{status:'failed',detail:'连接已失效，请重新授权。'});
  assert.equal((await s.finish(timed.id,{status:'done'})).status,'failed');
  at('2026-11-08T00:00:00');
  assert.deepEqual(await s.tick(),[]);
});

test('a failed journal write never dispatches; restart reconciles a completed bound reply without rerunning it',async t=>{
  const {s,at,store}=await setup(t);
  const config={providerId:'test-gateway',providerRevision:'rev-2',model:'model-1'};
  const task=await s.save(definition(config));
  at('2026-11-02T00:00:00');
  const write=s.file.write.bind(s.file);
  s.file.write=async()=>{throw new Error('模拟磁盘空间不足');};
  await assert.rejects(s.tick(),/空间/);
  assert.equal((await s.list()).runs.length,0);
  s.file.write=write;
  const [due]=await s.tick();
  assert.equal((await s.begin(due.id)).task.providerRevision,config.providerRevision);
  await s.link(due.id,{chatId:'result-chat',replyId:'assistant-1'});
  const cold=store();
  await cold.recover(async r=>{
    assert.equal(r.chatId,'result-chat');
    return {status:'done',chatId:r.chatId,replyId:r.replyId};
  });
  assert.deepEqual(await cold.tick(),[]);
  const manual=await cold.manual(task.id,task.manualKey);
  const restarted=store();
  await restarted.recover();
  assert.equal((await restarted.manual(task.id,task.manualKey)).id,manual.id);
  assert.equal((await restarted.list()).runs.find(r=>r.id===manual.id).status,'interrupted');
  await restarted.clear('history');
  await assert.rejects(restarted.manual(task.id,task.manualKey),/已处理/);
  assert.equal(Object.keys((await restarted.read()).receipts).length,0);
  assert.deepEqual(await restarted.tick(),[]);
});

test('retry links to a failed legacy run, uses the current task, and leaves historical target and timing intact',async t=>{
  const {s,file,store,at}=await setup(t);
  const old=await s.save(definition({providerId:'first',providerRevision:'first-rev',model:'model-1'}));
  await fs.writeFile(file,JSON.stringify({version:1,tasks:[old],receipts:{},runs:[{
    id:'legacy-failure',taskId:old.id,taskName:old.name,source:'manual',status:'failed',detail:'Old error',
    createdAt:moment('2026-11-01T00:00:00'),finishedAt:moment('2026-11-01T00:01:00'),chatId:'original-chat',replyId:'original-reply',
  }]}));
  const cold=store();
  const running=await cold.manual(old.id,old.manualKey);
  await cold.begin(running.id);
  const updated=await cold.save({...old,model:'model-2',providerId:'second',providerRevision:'second-rev',trigger:{...daily,timezone:'UTC'}});
  assert.equal((await cold.list()).runs.find(r=>r.id===running.id).status,'running');
  await cold.finish(running.id,{status:'done'});
  await assert.rejects(cold.manual(old.id,{key:updated.manualKey,retryOf:running.id}),/只能重试/);
  await assert.rejects(cold.manual(old.id,{key:old.manualKey,retryOf:'legacy-failure'}),/已处理/);
  const request={key:updated.manualKey,retryOf:'legacy-failure'};
  at('2026-11-01T00:05:00');
  const [run,same]=await Promise.all([cold.manual(old.id,request),cold.manual(old.id,request)]);
  assert.equal(run.id,same.id);
  assert.equal(run.retryOf,'legacy-failure');
  assert.equal(run.target.model,'model-2');assert.equal(run.timezone,'UTC');
  assert.equal((await cold.begin(run.id)).task.providerId,'second');
  await cold.finish(run.id,{status:'done'});
  const rows=await cold.list();
  assert.equal(rows.runs.find(r=>r.id===running.id).target.model,'model-1');
  assert.equal(rows.runs.find(r=>r.id===running.id).timezone,'Asia/Shanghai');
  assert.equal(rows.runs.find(r=>r.id==='legacy-failure').chatId,'original-chat');
  assert.equal(rows.tasks[0].nextAt,updated.nextAt);
  const backup=await cold.exportPortable();
  assert.equal(backup.runs.find(r=>r.id===run.id).target,undefined);
  assert.equal(preparePortable(backup).runs.find(r=>r.id===run.id).retryOf,'legacy-failure');
  assert.equal((await cold.exportPortable(new Set(['original-chat']))).runs.find(r=>r.id===run.id).retryOf,undefined);
});

test('a Windows unlock is consumed once per lock cycle, ignores archived tasks and records overlap without launching again',async t=>{
  const {s,store,file}=await setup(t);
  await s.event(s.captureLock());
  await assert.rejects(fs.access(file),{code:'ENOENT'});
  const task=await s.save(definition({trigger:{type:'unlock',timezone:'UTC'}}));
  assert.equal(task.nextAt,null);
  assert.deepEqual(await s.tick(),[]);
  const cycle=s.captureLock();
  const [claim]=await s.event(cycle);
  assert.equal(claim.source,'event');
  assert.deepEqual(await s.event(cycle),[]);
  assert.deepEqual(await s.event(s.captureLock()),[]);
  assert.equal((await s.list()).runs.filter(r=>r.status==='skipped').length,1);
  const paused=await s.updateState({...task,state:'paused'});
  assert.equal(await s.begin(claim.id),null);
  const whilePaused=s.captureLock();
  await s.event(whilePaused);
  const cold=store();
  await cold.updateState({...paused,state:'active'});
  assert.deepEqual(await cold.event(whilePaused),[]);
  assert.deepEqual(await cold.event(cycle),[]);
  assert.equal((await cold.event(cold.captureLock())).length,1);
  assert.equal(Object.keys((await cold.read()).receipts).length,0);
});

test('sealing a scheduled reply retires the linked receipt and error detail without reissuing its ticket',async t=>{
  const {s,store,file}=await setup(t);
  const task=await s.save(definition());
  const run=await s.manual(task.id,task.manualKey);
  const chatId='schedule-'+run.id;
  await s.begin(run.id);
  await s.finish(run.id,{status:'failed',chatId,replyId:'result-'+run.id,detail:'fixture-private-error'});
  const hidden=new Set([chatId]);
  assert.deepEqual((await s.exportPortable(hidden)).runs,[]);
  assert.deepEqual(preparePortable(await s.exportPortable(),new Map(),hidden).runs,[]);
  const fake={...run,id:'another-id'};
  assert.equal(require('./schedule-host.cjs').resultOf({chats:[{id:'schedule-'+fake.id,sealed:true,
    messages:[{id:'result-'+fake.id,role:'assistant',status:'error',text:'fixture-private-error'}]}]},fake),null);
  await s.forgetChat(chatId);await s.forgetChat(chatId);
  const cold=store();
  const rows=await cold.list();
  assert.equal(rows.tasks.length,1);assert.deepEqual(rows.runs,[]);
  assert.equal((await fs.readFile(file,'utf8')).includes('fixture-private-error'),false);
  await assert.rejects(cold.manual(task.id,task.manualKey));
});

test('portable schedules stay inert and unbound, map only restored chats, and never overwrite a rebound definition',async t=>{
  const source=await setup(t),target=await setup(t);
  const task=await source.s.save(definition({model:'old-model',providerId:'old-connection',providerRevision:'private-revision',
    cwd:path.join(os.tmpdir(),'private-workspace'),projectId:'private-project',apiKey:'unsaved-token',command:'untrusted-executable'}));
  const run=await source.s.manual(task.id,task.manualKey);
  await source.s.begin(run.id);await source.s.link(run.id,{chatId:'source-chat',replyId:'answer-1'});
  const data=await source.s.exportPortable();
  for (const unsafe of ['old-connection','old-model','private-revision','private-project','private-workspace','unsaved-token','untrusted-executable'])
    assert.equal(JSON.stringify(data).includes(unsafe),false);
  let plan=preparePortable(data);
  assert.equal(plan.runs[0].chatId,null);assert.equal(plan.runs[0].replyId,null);
  plan=preparePortable(data,new Map([['source-chat','restored-chat']]));
  await target.s.importPortable(plan);
  const restored=(await target.s.list()).tasks[0];
  assert.equal(restored.state,'paused');assert.equal(restored.needsBinding,true);
  assert.equal(restored.providerId,'');assert.equal(restored.cwd,'');assert.equal(restored.projectId,null);
  assert.equal((await target.s.list()).runs[0].chatId,'restored-chat');
  assert.equal((await target.s.list()).runs[0].status,'interrupted');
  await assert.rejects(target.s.updateState({...restored,state:'active'}),/重新选择/);
  await assert.rejects(target.s.save(restored),/确认/);
  const bound=await target.s.save({...restored,name:'本机改名',bind:true});
  await target.s.updateState({...bound,state:'active'});
  assert.deepEqual(await target.s.importPortable(plan),{tasks:0,runs:0});
  const current=await target.s.list();
  assert.equal(current.tasks.length,1);assert.equal(current.tasks[0].name,'本机改名');
  assert.equal(current.tasks[0].state,'active');
  await target.s.clear('all-content');
  assert.deepEqual(await target.s.list(),{tasks:[],runs:[]});
});

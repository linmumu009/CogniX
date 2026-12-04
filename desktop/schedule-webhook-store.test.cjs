'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createCipheriv,createDecipheriv,randomBytes}=require('node:crypto');
const {Schedules,preparePortable}=require('./schedules.cjs');

async function setup(t) {
  const parent=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(parent,'cognix-hook-store-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  const key=randomBytes(32);
  const safeStorage={
    isEncryptionAvailable:()=>true,
    encryptString(secret) {
      const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key,iv);
      return Buffer.concat([iv,cipher.update(secret,'utf8'),cipher.final(),cipher.getAuthTag()]);
    },
    decryptString(bytes) {
      const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]).toString('utf8');
    },
  };
  const file=path.join(dir,'schedules.json');
  const reopen=()=>new Schedules(file,{safeStorage});
  const s=reopen();
  let task=await s.save({name:'本机任务',prompt:'总结测试文件',harness:'codex',
    missed:'skip',trigger:{type:'webhook',timezone:'UTC'}});
  assert.equal(task.state,'paused');
  await assert.rejects(s.updateState({...task,state:'active'}),/Webhook/);
  const bound=await s.bindWebhook({...task,action:'bind'});
  task=await s.updateState({...task,revision:bound.revision,state:'active'});
  const deliver=(store,token,eventId='event-1')=>
    store.acceptWebhook(token.bindingId,eventId,secret=>secret===token.secret);
  return {task,bound,s,deliver,dir,file,reopen,safeStorage};
}

test('one local binding atomically authenticates, claims and remembers opaque event IDs through rotation and restart',async t=>{
  const {task,bound,s,deliver,file,reopen,safeStorage}=await setup(t);
  const visible=JSON.stringify(await s.list());
  assert.ok(!visible.includes(bound.secret) && !visible.includes('ciphertext'));
  assert.ok(!(await fs.readFile(file,'utf8')).includes(bound.secret));
  assert.equal((await deliver(s,{...bound,secret:'bad'})).status,'invalid');
  const success=s.file.write.bind(s.file);
  s.file.write=async()=>{throw new Error('simulated disk failure');};
  await assert.rejects(deliver(s,bound),/disk failure/);
  assert.equal((await s.list()).runs.length,0);
  s.file.write=success;
  const both=await Promise.all([deliver(s,bound),deliver(s,bound)]);
  assert.deepEqual(both.map(row=>row.status),['accepted','duplicate']);
  const run=both[0].run;
  assert.equal(run.taskId,task.id);assert.equal(run.source,'webhook');
  assert.equal((await deliver(s,bound,'different')).status,'busy');
  const rotated=await s.bindWebhook({...task,action:'rotate'});
  assert.equal(rotated.bindingId,bound.bindingId);assert.notEqual(rotated.secret,bound.secret);
  assert.equal(await s.begin(run.id),null);
  assert.equal((await deliver(s,bound)).status,'invalid');
  const cold=reopen();
  assert.equal((await deliver(cold,rotated)).status,'duplicate');
  const next=await deliver(cold,rotated,'different');
  assert.ok(await cold.begin(next.run.id));
  await cold.finish(next.run.id,{status:'done'});
  await cold.clear('history');
  assert.deepEqual((await cold.list()).runs,[]);
  assert.equal((await deliver(cold,rotated,'different')).status,'duplicate');
  safeStorage.isEncryptionAvailable=()=>false;
  assert.equal((await deliver(cold,rotated,'third')).status,'invalid');
  await assert.rejects(cold.bindWebhook({...task,revision:rotated.revision,action:'rotate'}),/凭据存储/);
  assert.equal((await cold.list()).tasks[0].revision,rotated.revision);
  await cold.bindWebhook({...task,revision:rotated.revision,action:'unbind'});
  assert.equal((await deliver(cold,rotated,'third')).status,'invalid');
});

test('pause, change of authority and revocation fence deliveries, including stale controls from another window',async t=>{
  const {task,bound,s,deliver}=await setup(t);
  const first=await deliver(s,bound);
  const paused=await s.updateState({...task,state:'paused'});
  assert.equal(await s.begin(first.run.id),null);
  assert.equal((await deliver(s,bound,'paused-call')).status,'inactive');
  await assert.rejects(s.bindWebhook({...task,action:'rotate'}),/刷新/);
  const active=await s.updateState({...paused,state:'active'});
  const accepted=await deliver(s,bound,'new-call');
  const renamed=await s.save({...active,name:'改了标题'});
  assert.equal(renamed.webhookBindingId,bound.bindingId);assert.equal(await s.begin(accepted.run.id),null);
  const changed=await s.save({...renamed,prompt:'新的执行指令'});
  assert.equal(changed.state,'paused');assert.equal(changed.webhookBindingId,undefined);
  assert.equal(await s.hasWebhookBindings(),false);
  assert.equal((await deliver(s,bound,'new-call')).status,'invalid');
  const rebound=await s.bindWebhook({...changed,action:'bind'});
  assert.notEqual(rebound.bindingId,bound.bindingId);
  await s.updateState({...changed,revision:rebound.revision,state:'archived'});
  assert.equal(await s.hasWebhookBindings(),false);
  assert.equal((await deliver(s,rebound,'new-call')).status,'invalid');
});

test('sealing a result keeps replay protection while portable restore never imports a key, receipt or live endpoint',async t=>{
  const {bound,s,deliver,dir,safeStorage}=await setup(t);
  const {run}=await deliver(s,bound,'sender-private-id');
  await s.finish(run.id,{status:'done',chatId:'original-chat',replyId:'original-reply'});
  const portable=await s.exportPortable();
  assert.equal(portable.runs.length,1);
  const content=JSON.stringify(portable);
  for (const local of [bound.bindingId,bound.secret,'sender-private-id','ciphertext','"seen"']) assert.ok(!content.includes(local));
  await s.forgetChat('original-chat');
  assert.equal((await s.exportPortable()).runs.length,0);
  assert.equal((await deliver(s,bound,'sender-private-id')).status,'duplicate');
  const destination=new Schedules(path.join(dir,'imported.json'),{safeStorage});
  // Injected claims or keys in an untrusted backup cannot authorize a server.
  Object.assign(portable.tasks[0],{webhookBindingId:bound.bindingId,state:'active',secret:bound.secret});
  const mapped=preparePortable(portable,new Map([['original-chat','restored-id']]));
  await destination.importPortable(mapped);await destination.importPortable(mapped);
  const dest=await destination.list();
  assert.equal(dest.tasks.length,1);assert.equal(dest.runs.length,1);
  assert.equal(dest.runs[0].chatId,'restored-id');assert.equal(dest.tasks[0].state,'paused');
  assert.equal(await destination.hasWebhookBindings(),false);
  assert.equal((await deliver(destination,bound,'item-on-destination')).status,'invalid');
  await assert.rejects(destination.bindWebhook({...dest.tasks[0],action:'bind'}),/目标/);
  const configured=await destination.save({...dest.tasks[0],bind:true});
  const replacement=await destination.bindWebhook({...configured,action:'bind'});
  await destination.updateState({...configured,revision:replacement.revision,state:'active'});
  await destination.importPortable(mapped);
  assert.equal((await deliver(destination,bound,'third')).status,'invalid');
  assert.equal((await deliver(destination,replacement,'third')).status,'accepted');
  await s.clear('all-content');
  assert.equal(await s.hasWebhookBindings(),false);
  assert.equal((await deliver(s,bound,'erased')).status,'invalid');
});

test('an interrupted webhook stays spent after startup, and rotating a sender preserves unrelated manual work',async t=>{
  const {task,bound,s,deliver,reopen}=await setup(t);
  const sent=await deliver(s,bound);
  const launched=await s.begin(sent.run.id);
  assert.equal(launched.task.prompt,task.prompt);
  const cold=reopen();
  await cold.recover();
  assert.equal((await cold.list()).runs[0].status,'interrupted');
  assert.equal((await deliver(cold,bound)).status,'duplicate');
  assert.equal(await cold.begin(sent.run.id),null);
  const manual=await cold.manual(task.id,task.manualKey);
  await cold.bindWebhook({...task,action:'rotate'});
  assert.ok(await cold.begin(manual.id));
});

test('a full endpoint rejects fresh IDs without evicting earlier receipts or starting work',async t=>{
  const {s,bound,deliver}=await setup(t);
  const {run}=await deliver(s,bound,'first-id');
  await s.finish(run.id,{status:'done'});
  // Simulate a long-lived sender without performing thousands of disk fsyncs.
  await s.transaction((_data,edit)=>{
    const seen=edit().webhookBindings[bound.bindingId].seen;
    for (let i=seen.length;i<4096;i++) seen.push('previous-'+i);
  });
  assert.equal((await deliver(s,bound,'new-id')).status,'full');
  assert.equal((await deliver(s,bound,'first-id')).status,'duplicate');
  assert.equal((await s.list()).runs.length,1);
});

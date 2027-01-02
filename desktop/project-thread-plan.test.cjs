'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {preview,take,verifyStep,verifyInput,verifyDirectory,limitRun,checkDeadline}=require('./project-thread-plan.cjs');
const {planCopies}=require('./project-thread-workspaces.cjs');

async function fixture(t) {
  const tmp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-plan-')));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const directory=path.join(tmp,'project');
  await fs.mkdir(directory);
  await fs.writeFile(path.join(directory,'numbers.txt'),'420000');
  const ctx={entry:{win:{isDestroyed:()=>false}},projects:{runDirectory:async()=>directory}};
  const source={harness:'codex',providerId:'a',providerRevision:'rev1',model:'example-1',mode:'ask',version:'1',channel:'stable'};
  const chat={...source,headId:null,id:'s',projectId:'p'};
  const item={...source,slot:2,stage:'research',harness:'claude',text:'Research step only',channel:'preview',files:['numbers.txt']};
  const roster=[source,item].map(({harness,version,channel})=>({id:harness,version,update:{channel}}));
  const spec={source,headId:null,placement:'copy',total:2,revision:2,items:[item],minutes:5};
  const group={targets:[{create:true,harness:'claude'}],placement:'copy',split:true};
  async function review() {
    const ticket=await preview(ctx,chat,spec);
    group.approvalId=ticket.id;
    return ticket;
  }
  const consume=()=>take(ctx,chat,group,roster);
  return {tmp,ctx,directory,chat,spec,group,item,roster,review,consume};
}

test('the parent synthesis request is bound to the reviewed source without storing its text in a ticket',async t=>{
  const {spec,review,consume,chat}=await fixture(t);
  for (const goal of [false,' ','/command','x'.repeat(2001)]) {
    spec.goal=goal;
    await assert.rejects(review);
  }
  spec.goal='Compare findings';
  await review();
  const ticket=await consume();
  assert.ok(!JSON.stringify(ticket).includes(spec.goal));
  const verify=text=>verifyStep(ticket.source,chat,{text},{runApprovalMode:chat.mode});
  assert.doesNotThrow(()=>verify('Displayed message\n'+spec.goal));
  assert.throws(()=>verify('Displayed message\nDifferent goal'));
});

test('a checkpoint only authorizes the first slot, and each dependency is bound to a reviewed slot',async t=>{
  const {spec,item,review,consume,chat}=await fixture(t);
  spec.policy={firstOnly:true};
  await assert.rejects(review,/重新审阅/);
  const first={...item,slot:1};
  spec.items=[first,item];
  await assert.rejects(review,/重新审阅/);
  spec.items=[first];
  await review();
  assert.deepEqual((await consume()).meta.slots,[1]);
  spec.policy={};
  spec.items=[item];
  item.after=[1];
  await assert.rejects(review,/重新审阅/);
  spec.items=[first,item];
  for (const after of [[1,1],[2],[3],[0],1]) {
    item.after=after;
    await assert.rejects(review,/重新审阅/);
  }
  spec.policy={distinct:true};
  item.after=[1];
  await assert.rejects(review,/重新审阅/);
  spec.policy={isolated:true};
  await assert.rejects(review,/重新审阅/);
  spec.policy={modelRule:'different'};
  await assert.rejects(review,/重新审阅/);
  spec.policy={modelRule:'same',sameAgent:true};
  await review();
  spec.items=[item];
  item.after=undefined;
  await review();
  const plan=await consume();
  assert.throws(()=>verifyStep(plan.rows[0],{...chat,...item},{text:item.text,threadTask:{stage:'research',after:[1]}},{runApprovalMode:item.mode}));
});
test('plan tickets belong to one window and one version, expire and cannot be replayed',async t=>{
  const {ctx,chat,spec,group,roster,review,consume}=await fixture(t);
  await assert.rejects(consume,/重新审阅/);
  const first=await review();
  await assert.rejects(take({...ctx,entry:{...ctx.entry}},chat,group,roster),/重新审阅/);
  spec.revision++;
  const next=await review();
  await assert.rejects(take(ctx,chat,{...group,approvalId:first.id},roster),/重新审阅/);
  const plan=await consume();
  assert.deepEqual(plan.meta,{revision:3,total:2,minutes:5,slots:[2],stages:['research']});
  assert.equal(plan.id,next.id);
  assert.doesNotMatch(JSON.stringify(plan),/Research step only|420000/);
  await assert.rejects(consume,/重新审阅/);
  await review();
  const now=Date.now();
  t.mock.method(Date,'now',()=>now+15*60_000);
  await assert.rejects(consume,/重新审阅/);
});
test('reviewed rows bind provider revision, installed channel, mode, stage, prompt, source and workspace',async t=>{
  const {ctx,chat,group,item,roster,review,consume,directory}=await fixture(t);
  for (const [object,change] of [[chat,{headId:'other'}],[chat,{providerRevision:'rev-2'}],
    [group,{placement:'serial'}],[group,{targets:[...group.targets,{create:true,harness:'other'}]}],
    [roster[1],{update:{channel:'stable'}}],[roster[0],{version:'2'}]]) {
    const original={...object};
    await review();
    Object.assign(object,change);
    await assert.rejects(consume,/重新审阅/);
    Object.assign(object,original);
    await assert.rejects(consume,/重新审阅/);
  }
  await review();
  const plan=await consume();
  const [row]=plan.rows;
  const verify=(route={},question={},mode='ask')=>verifyStep(row,{...item,...route},
    {text:item.text,threadTask:{stage:item.stage},...question},{runApprovalMode:mode});
  verify();
  assert.throws(()=>verify({reasoningEffort:'high'}),/重新审阅/);
  assert.throws(()=>verify({model:'next'}),/重新审阅/);
  assert.throws(()=>verify({}, {text:'additional step'}),/重新审阅/);
  assert.throws(()=>verify({}, {threadTask:{stage:'write'}}),/重新审阅/);
  assert.throws(()=>verify({}, {},'never'),/重新审阅/);
  await verifyDirectory({approvedDirectory:plan},chat,directory);
  await fs.rename(directory,directory+'-old');
  await fs.mkdir(directory);
  await assert.rejects(verifyDirectory({approvedDirectory:plan},chat,directory),/重新审阅/);
  ctx.projects.runDirectory=async()=>directory+'-old';
  assert.throws(()=>verifyInput(plan,directory+'-old',{},[item]),/重新审阅/);
});
test('input timestamps or names alone cannot authorize a file replacement',async t=>{
  const {review,consume,item,directory}=await fixture(t);
  await review();
  const plan=await consume();
  assert.throws(()=>verifyInput(plan,directory,{},[{files:['different.txt']}]),/重新审阅/);
  assert.throws(()=>verifyInput(plan,directory,{merge:{}},[item]),/重新审阅/);
  const targets=[{files:item.files}];
  verifyInput(plan,directory,{},targets);
  await fs.writeFile(path.join(directory,'numbers.txt'),'380000');
  const copy=await planCopies(directory,targets);
  await assert.rejects(copy.populate([]),/计划中的材料已变更/);
});
test('invalid scopes never obtain a ticket and a time limit stops only its original lease',async t=>{
  const {ctx,chat,spec,item}=await fixture(t);
  for (const change of [{items:[]},{items:[item,item]},{minutes:1},{revision:0},{placement:'serial'},
    ...[{slot:0},{stage:'unknown'},{text:' /run'},{files:['../numbers.txt']}].map(d=>({items:[{...item,...d}]}))])
    await assert.rejects(preview(ctx,chat,{...spec,...change}));
  const lease={deadline:1000};
  checkDeadline(lease,999);
  assert.throws(()=>checkDeadline(lease,1000),/计划时限/);
  let calls=0;
  const stop=()=>calls++;
  const cancel=limitRun(lease,stop);
  cancel();
  limitRun({},stop);
  limitRun(lease,stop);
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(calls,1);
});

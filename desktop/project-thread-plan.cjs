'use strict';

const {createHash,randomUUID}=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const {stages}=require('../renderer/project-thread-state.js');
const routing=require('../renderer/project-thread-routing.js');
const {directoryKey,planCopies}=require('./project-thread-workspaces.cjs');
const pending=new WeakMap();
const stale='计划、材料或模型已变化，请重新审阅。未派发任何新任务。';
const digest=text=>createHash('sha256').update(text).digest('hex');
const route=chat=>[chat.harness,chat.providerId || '',chat.providerRevision || '',chat.model || '',chat.reasoningEffort || ''];
const sameRoute=(a,b)=>equal(route(a),route(b));
const binding=item=>({route:route(item),mode:item.mode,version:item.version || '',channel:item.channel || ''});
const allowedMinutes=[0,5,15,30,60,120];
const validMode=mode=>['copy','serial','git','read-only',''].includes(mode);

// Only the approved rows cross this boundary. No task text, file bytes or
// native session is stored in the one-time ticket. Its owner is one window.
async function preview({entry,projects,workspace},chat,spec) {
  pending.delete(entry);
  const {revision,total,minutes,placement,base,items,source,goal}=spec || {};
  if (spec?.advice!==undefined && typeof spec.advice!=='boolean') throw Error(stale);
  if (goal!==undefined && (typeof goal!=='string' || !goal.trim() || goal.includes('\0') ||
      goal.length>2000 || goal.trimStart().startsWith('/'))) throw Error(stale);
  if (!Array.isArray(items) || !items.length || items.length>4 ||
      !Number.isSafeInteger(total) || total<items.length || total>4 ||
      !Number.isSafeInteger(revision) || revision<1 || revision>10000 || !allowedMinutes.includes(minutes) ||
      !validMode(placement) || !placement && items.length>1 || !source || !sameRoute(source,chat) ||
      !source.mode || placement==='git' && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base) ||
      chat.headId!==spec.headId || !chat.projectId || chat.archived || chat.sealed) throw Error(stale);
  const slots=[],rows=[];
  const policy=routing.policy(spec.policy);
  if (policy.firstOnly && (items.length!==1 || items[0]?.slot!==1) ||
      policy.isolated && (placement==='serial' || items.some(item=>item?.after?.length)) ||
      routing.issue(items,policy)) throw Error(stale);
  for (const item of items) {
    if (!Number.isInteger(item?.slot) || item.slot<1 || item.slot>total || item.slot<=(slots.at(-1) || 0) ||
        !Object.hasOwn(stages,item.stage) || typeof item.text!=='string' || !item.text.trim() || item.text.length>32000 ||
        !item.mode || !item.harness || !Array.isArray(item.files) || item.files.length>64 ||
        placement!=='copy' && item.files.length) throw Error(stale);
    if (!routing.validInputs(item.after,slots)) throw Error(stale);
    slots.push(item.slot);
    if (item.text.trimStart().startsWith('/') || item.files.some(file=>typeof file!=='string')) throw Error(stale);
    rows.push({...binding(item),stage:item.stage,files:item.files,text:digest(item.text),after:item.after});
  }
  const directory=await projects.runDirectory({projectId:chat.projectId,cwd:chat.cwd},workspace);
  const identity=await directoryKey(directory);
  const inputs=await planCopies(directory,rows);
  const fingerprints=await inputs.fingerprints();
  const id=randomUUID();
  if (entry.win.isDestroyed() || identity!==await directoryKey(directory)) throw Error(stale);
  const meta={revision,total,minutes,slots,stages:rows.map(item=>item.stage),...(spec.advice && {advice:true})};
  pending.set(entry,{id,chatId:chat.id,projectId:chat.projectId,cwd:chat.cwd || '',headId:chat.headId,
    source:{...binding(source),...(goal && {goalLength:goal.length,goalDigest:digest(goal)})},directory,identity,meta,base,placement,operation:spec.operation,
    previous:spec.previous,rows,fingerprints,expires:Date.now()+15*60*1000});
  return {id,meta,fingerprints};
}

async function take({entry,projects,workspace},chat,group,roster) {
  if (!group.approvalId) {
    if (group.split) throw Error(stale);
    return;
  }
  const plan=pending.get(entry);
  if (!plan || plan.id!==group.approvalId) throw Error(stale);
  pending.delete(entry);
  if (!chat || chat.id!==plan.chatId || chat.projectId!==plan.projectId || (chat.cwd || '')!==plan.cwd ||
      chat.headId!==plan.headId || plan.expires<=Date.now() || !equal(plan.source.route,route(chat)) ||
      plan.placement!==(group.placement || '') || group.operation!==plan.operation || group.previous!==plan.previous ||
      plan.rows.length!==group.targets.length || group.targets.some((t,i)=>!t.create || t.harness!==plan.rows[i].route[0]) ||
      await projects.runDirectory({projectId:chat.projectId,cwd:chat.cwd},workspace)!==plan.directory ||
      await directoryKey(plan.directory)!==plan.identity) throw Error(stale);
  for (const row of [plan.source,...plan.rows]) {
    const found=roster?.find(r=>r.id===row.route[0]);
    if (row.version && row.version!==found?.version || row.channel && row.channel!==found?.update?.channel)
      throw Error(stale);
  }
  return plan;
}
async function verifyDirectory(lease,chat,directory) {
  const expected=lease?.approvedDirectory;
  if (expected && !chat.threadWorkspace &&
      (expected.directory!==directory || await directoryKey(directory)!==expected.identity)) throw Error(stale);
}
function verifyInput(plan,directory,input,targets) {
  if (!plan) return;
  if (input.merge || directory!==plan.directory || plan.base!==input.base || targets.length!==plan.rows.length)
    throw Error(stale);
  for (const [i,target] of targets.entries()) {
    if (!equal(target.files,plan.rows[i].files)) throw Error(stale);
    target.digests=plan.fingerprints[i];
  }
}
function verifyStep(binding,chat,question,reply) {
  if (!binding) return;
  if (!equal(binding.route,route(chat)) || binding.mode!==reply.runApprovalMode ||
      binding.goalDigest && (typeof question.text!=='string' || digest(question.text.slice(-binding.goalLength))!==binding.goalDigest) ||
      !equal(binding.after,question.threadTask?.after) ||
      binding.text && (digest(question.text)!==binding.text || (question.threadTask?.stage || 'task')!==binding.stage))
    throw Error(stale);
}
function checkDeadline(lease,now=Date.now()) {
  if (lease?.deadline && now>=lease.deadline) throw Error('已到计划时限，未启动后续步骤。');
}
// Timers belong to the owning lease, not to a window component. They are
// cleared at exit, and must never cancel the next turn of the same chat.
function limitRun(lease,stop) {
  if (!lease?.deadline) return ()=>{};
  const timer=setTimeout(stop,Math.max(0,lease.deadline-Date.now()));
  timer.unref?.();
  return ()=>clearTimeout(timer);
}

module.exports={preview,take,verifyInput,verifyStep,verifyDirectory,checkDeadline,limitRun};

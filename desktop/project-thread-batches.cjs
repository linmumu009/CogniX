'use strict';

const graph = require('../renderer/project-thread-state.js');
const {isDeepStrictEqual:equal} = require('node:util');

const stale = '任务或原答已变化，请重新打开本次协作。';
const same = (a,b) => a?.chatId===b?.chatId && a?.replyId===b?.replyId &&
  (a?.fromReplyId || '')===(b?.fromReplyId || '');

// Persist plain UI metadata, never a path, authority, native session or key.
function batchInfo(group,plan) {
  const {placement,operation,previous,split} = group;
  return {...(placement && {placement}),...(split && {split:true}),
    ...(plan && {approved:plan.meta}),
    ...(operation==='summary' && {summaryOf:previous}),...(operation==='retry' && {retryOf:previous})};
}
function evidence(row) {
  return [row.chatId,row.replyId,row.status,row.question?.threadSource?.replyId,row.question?.text,graph.needsFiles(row),
    row.reply?.harness,row.reply?.model,row.reply?.providerId,row.reply?.providerRevision,row.reply?.text];
}
function planBatch(chats,source,group) {
  const {operation,previous,targets,placement} = group;
  if (placement && !['copy','git','serial','read-only'].includes(placement)) throw Error(stale);
  if (targets.length>1 && !placement || source.threadWorkspace && targets.some(item=>item.create) &&
      !['copy','git'].includes(placement)) throw Error(stale);
  if (placement && targets.some(item=>!item.create) || group.split && !targets.length) throw Error(stale);
  if (!operation && !previous) {
    if (!targets.length) throw Error(stale);
    return {};
  }
  const plan=graph.recovery(chats,source,previous,operation);
  if (!plan || targets.length!==plan.replace.length || targets.some(item=>!item.create) ||
      (operation==='summary' && placement)) throw Error(stale);
  // A retry is a fresh session on the failed agent(s). Never consume a
  // follow-up, copy a grant, or shift an assignment onto another CLI.
  if (plan.replace.some((row,i)=>row.reply.harness!==targets[i].harness)) throw Error(stale);
  const required=targets.filter((_,i)=>graph.needsFiles(plan.replace[i])).map(item=>item.chatId);
  if (required.length && placement!=='copy') throw Error(stale);
  const reportTargets=graph.combine(plan,targets);
  return {reportTargets,prior:plan.rows.map(evidence),required};
}

function verifyBatch(chats,source,reply,lease) {
  const {threadGroup:group,prior}=lease;
  const targets=lease.reportTargets || group.targets;
  if (group.operation || group.placement || group.split || group.approvalId) {
    if (!equal(reply?.threadBatch,batchInfo(group,lease.plan))) throw Error(stale);
  } else if (reply?.threadBatch) throw Error(stale);
  if (!Array.isArray(reply?.threadLinks) || reply.threadLinks.length!==targets.length ||
      !reply.threadLinks.every((link,i)=>same(link,targets[i]))) throw Error(stale);
  if (prior) {
    const original={...source,headId:lease.headId};
    const fresh=planBatch(chats,original,group);
    if (!equal(prior,fresh.prior) || fresh.required.some(id=>!lease.preparedFiles?.get(id)?.length)) throw Error(stale);
  }
}
function verifyReused(rows,lease) {
  if (lease.prior && rows.some((row,i)=>lease.reportTargets[i].fromReplyId &&
      (!row.fromReplyId || !equal(evidence(row),lease.prior[i])))) throw Error(stale);
}

// Serial turns are already visible and cancellable. Hold the CLI launch,
// including its watcher and baseline, until all predecessors are durable.
function waitForPredecessors(shared,lease,signal) {
  return new Promise((resolve,reject)=>{
    let remove;
    function end(error) {
      signal.removeEventListener('abort',abort);
      remove?.();
      if (error) reject(error); else resolve();
    }
    function abort() {end(Error(stale));}
    function check({chats}) {
      if (signal.aborted || lease.cancelled) return abort();
      const source=chats.find(c=>c.id===lease.threadSource.chatId);
      const reply=source?.messages.find(m=>m.id===lease.threadSource.replyId);
      const rows=graph.describe(chats,source,reply);
      let waiting=false;
      for (const earlier of lease.after) {
        const row=rows.find(r=>same(r,earlier));
        if (!row?.reply || ['missing','unknown'].includes(row.status)) return abort();
        if (graph.active(row)) waiting=true;
      }
      if (!waiting) end();
    }
    signal.addEventListener('abort',abort,{once:true});
    remove=shared.observe(check);
    check(shared.current);
  });
}

// Never trust a renderer-supplied list of run IDs. Resolve each turn and its
// live lease from the approved batch. Mark all leases before stopping the first
// process, so an acknowledgement cannot release a serial successor.
async function cancelBatch({shared,runs},{chatId,replyId}) {
  const {chats}=await shared.read();
  const source=chats.find(chat=>chat.id===chatId);
  const message=source?.messages.find(m=>m.id===replyId && m.role==='assistant');
  const rows=graph.describe(chats,source,message);
  if (!rows.length) throw Error(stale);
  const slots=[];
  function include(chat,reply,valid) {
    if (reply?.status!=='pending' || !reply.pendingRunId) return;
    const lease=shared.leases.get(chat.id);
    if (!lease?.committed || lease.runId!==reply.pendingRunId || !valid(lease)) return;
    const run=runs.get(lease.runId);
    if (run && run.chatId!==chat.id) return;
    try {run?.checkTarget(reply.id);} catch {return;}
    slots.push({lease,run});
  }
  include(source,message,l=>l.threadGroup?.replyId===replyId);
  for (const row of rows) if (!row.fromReplyId && graph.active(row))
    include(row.chat,row.reply,l=>l.threadSource?.chatId===chatId &&
      l.threadSource.replyId===replyId && l.targetReplyId===row.replyId);
  for (const {lease} of slots) shared.requestCancel(lease.runId);
  const results=await Promise.allSettled(slots.map(async ({run})=>run?.stop()));
  return {requested:slots.length,failed:results.filter(row=>row.status==='rejected').length};
}

module.exports={batchInfo,planBatch,verifyBatch,verifyReused,waitForPredecessors,cancelBatch};

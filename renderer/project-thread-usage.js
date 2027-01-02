'use strict';

// Compute from the recorded reciprocal edges, never from current model
// settings, titles, context size, or a provider's lifetime counter.
const CognixThreadUsage=(()=>{
  const graph=typeof require==='function' ? require('./project-thread-state.js') : CognixProjectThreadState;
  const turn=typeof require==='function' ? require('./conversation-turn.js') : CognixConversationTurn;
  const pathOf=typeof require==='function' ? require('./conversation.js').currentWorkspacePath : currentWorkspacePath;
  const time=n=>Number.isSafeInteger(n) && n>=0;
  const fields=['total','input','output','cacheRead','cacheWrite','reasoning'];

  // A user can retry a failed target or summarize the original again even
  // after an earlier re-summary. Attribute both to the root on this path,
  // not just the most recent pointer. Never follow a foreign chat or branch.
  function attempts(source,reply) {
    const roots=new Map(),groups=new Map();
    for (const m of pathOf(source)) {
      if (m.role!=='assistant' || m.inherited || !m.threadLinks?.length || m.threadLinks.length>4) continue;
      const previous=m.threadBatch?.retryOf || m.threadBatch?.summaryOf;
      const root=roots.get(previous) || m.id;
      roots.set(m.id,root);
      if (!groups.has(root)) groups.set(root,[]);
      groups.get(root).push(m);
      if (m.id===reply.id) return {messages:groups.get(root),broken:!!(previous && root===m.id) ||
        Boolean(groups.get(root)[0].threadBatch?.retryOf || groups.get(root)[0].threadBatch?.summaryOf)};
    }
  }

  function task(chats,source,reply,readable=()=>true) {
    if (!graph.valid(source) || !readable(source) || !reply || reply.inherited) return;
    const group=attempts(source,reply);
    if (!group) return;
    const runs=[],seen=new Set(),sums={},coverage={},overflow=new Set(),windows=[];
    let pending=0,skipped=0,missing=0,unavailable=0,reported=0,accounts=0;
    function add(chat,row,kind,slot,attempt) {
      if (!row || row.inherited || !readable(chat)) {unavailable++;return;}
      const id=row.threadRunId || row.pendingRunId || row.reviewId || JSON.stringify([chat.id,row.id]);
      if (seen.has(id)) return;
      seen.add(id);
      const active=row.status==='pending';
      const counts=!active && turn.tokenCounts(row.usage?.turn) || undefined;
      const start=row.threadLaunchedAt ?? row.startedAt;
      const duration=!active && time(start) && time(row.finishedAt) && row.finishedAt>=start ?
        row.finishedAt-start : undefined;
      const {harness,model,providerId,providerRevision,providerName}=row;
      const account=providerId?.startsWith('chatgpt:') || providerId==='qwen:subscription';
      const status=active ? 'pending' : counts?.total ? 'reported' :
        !counts && row.threadRunId && !time(row.threadLaunchedAt) && ['cancelled','error'].includes(row.status) ? 'skipped' : 'missing';
      if (status==='pending') pending++;
      else if (status==='skipped') skipped++;
      else if (status==='reported') reported++;
      else missing++;
      if (account && status!=='skipped') accounts++;
      for (const key of fields) {
        if (!time(counts?.[key]) || overflow.has(key)) continue;
        const sum=(sums[key] || 0)+counts[key];
        if (!time(sum)) {delete sums[key];overflow.add(key);continue;}
        sums[key]=sum;
        coverage[key]=(coverage[key] || 0)+1;
      }
      if (duration!==undefined && status!=='skipped' && (time(row.threadLaunchedAt) || kind==='target'))
        windows.push([start,row.finishedAt]);
      runs.push({id,kind,attempt,slot,status,harness,model,providerName:account ? undefined : providerName,
        duration:status!=='skipped' ? duration : undefined,counts,account,
        rateKey:!account && providerId && model ? JSON.stringify([providerId,providerRevision,harness,model]) : undefined});
    }
    for (const [i,m] of group.messages.entries()) {
      const rows=graph.describe(chats,source,m);
      for (const [slot,row] of rows.entries()) {
        // A retry receipt can contain both old and new links.
        if (!row.fromReplyId) add(row.chat,row.reply,'target',slot+1,i+1);
        else if (!group.messages.some(owner=>owner.id===row.fromReplyId)) unavailable++;
      }
      add(source,m,m.threadBatch?.summaryOf ? 'resummary' : 'summary',0,i+1);
    }
    // Wall time of finished runs. Merge overlaps, excluding time between
    // attempts when the user was reading or editing the plan.
    let end=0,elapsed=0;
    for (const [a,b] of windows.sort((x,y)=>x[0]-y[0])) {
      elapsed+=Math.max(0,b-Math.max(end,a));
      end=Math.max(end,b);
    }
    return {runs,reported,missing,unavailable,pending,skipped,sums,coverage,accounts,
      partial:Boolean(missing || unavailable || group.broken || pending || overflow.size),
      overflow:overflow.size>0,broken:group.broken,elapsed:windows.length ? elapsed : undefined};
  }

  // No inferred tariff. Only allow per-million prices explicitly supplied
  // for this connection + revision + agent + model. Never mix subscriptions.
  function groups(task) {
    const map=new Map();
    for (const run of task.runs) {
      const {rateKey:key,counts:u,harness,model,providerName}=run;
      if (!key || run.status!=='reported' || !time(u.input) || !time(u.output) || u.input+u.output!==u.total) continue;
      if (!map.has(key)) map.set(key,{key,harness,model,providerName,rows:[]});
      map.get(key).rows.push(u);
    }
    return [...map.values()];
  }
  function estimate(group,rates) {
    const parse=s=>typeof s==='string' && /^\d{1,9}(?:\.\d{1,8})?$/.test(s.trim()) ? Number(s) : NaN;
    const separate=rates.separate===true;
    const input=parse(rates.input),output=parse(rates.output);
    const read=separate ? parse(rates.cacheRead) : 0,write=separate ? parse(rates.cacheWrite) : 0;
    let cost=0;
    for (const u of group.rows) {
      const r=separate ? u.cacheRead : 0,w=separate ? u.cacheWrite : 0;
      if (!time(r) || !time(w) || r+w>u.input) return;
      cost+=((u.input-r-w)*input+u.output*output+r*read+w*write)/1e6;
    }
    if (Number.isFinite(cost) && group.rows.length) return cost;
  }
  return {task,attempts,groups,estimate};
})();
if (typeof module!=='undefined') module.exports=CognixThreadUsage;

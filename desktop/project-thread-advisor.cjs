'use strict';

const {isDeepStrictEqual:equal}=require('node:util');
const capabilities=require('../build/shared/model-capabilities.js');
const {checkRoster}=require('./agent-boundary.cjs');
const {generate}=require('./thread-planning-model.cjs');
const {redact}=require('../renderer/context-handoff.js');
const intent=require('../renderer/project-thread-intent.js');
const routing=require('../renderer/project-thread-routing.js');
const graph=require('../renderer/project-thread-state.js');

const active=new WeakMap();
const known=new Set(Object.values(intent.agents));
const plain=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).every(key=>keys.includes(key));
const text=(value,limit)=>typeof value==='string' && value.length<=limit && !value.includes('\0');
const routeKeys=['harness','model','providerId','providerRevision'];
const routeOf=row=>routeKeys.map(key=>row[key] || '');
const current=t=>Error(t('项目、智能体或模型已变化，请重新打开分工。','The project, agents or models changed. Reopen the planner.'));
const invalid=t=>Error(t('分工与可用名单或要求不符。请修改要求或手动分工。','The proposal does not match the roster or constraints. Revise the brief or assign manually.'));

function connection(catalog,route,t) {
  const p=catalog.find(row=>row.id===route.providerId);
  const m=p?.models?.find(model=>model.id===route.model && model.enabled!==false);
  if (!p || p.authState==='signed-out' || route.providerRevision!==p.revision || !m ||
      !capabilities.modelAllowsProtocol(p,m)) throw current(t);
  return p;
}

// Only expose a projection of the *host's* current catalog. The UI can narrow
// this list, never add an external executable, endpoint, key or account.
function roster(source,options,items,catalog,rules,t) {
  if (!Array.isArray(options) || !options.length || options.length>96) throw invalid(t);
  checkRoster({sourceHarness:source.harness,targets:options},items,true);
  const identities=new Map(),participants=new Set([source.harness]);
  const models=options.map((row,index)=>{
    if (!plain(row,routeKeys) || !routeKeys.every(k=>text(row[k],256)) ||
        !known.has(row.harness) || rules.exclude?.includes(row.harness)) throw current(t);
    const {harness,model,providerId}=row;
    const version=items.find(item=>item.id===harness).version;
    participants.add(harness);
    const value={route:'R'+(index+1),agent:harness};
    if (providerId) {
      const p=connection(catalog,row,t);
      if (!p.harnesses?.includes(harness) || p.kind==='api' &&
          (!capabilities.supportsProtocol(harness,p.protocol,version) ||
           !capabilities.supportsConnection(harness,{...p,model})) ||
          p.kind==='qwen-subscription' && capabilities.cliCapabilities(harness,version).qwenV1) throw current(t);
      const owner=routing.owner(p.id);
      if (!identities.has(owner)) identities.set(owner,'P'+(identities.size+1));
      Object.assign(value,{model:redact(model),provider:identities.get(owner)});
    } else if (harness==='deepseek' || model || row.providerRevision) throw current(t);
    return value;
  });
  const versions=[...participants].map(id=>{
    const item=items.find(a=>a.id===id);
    return [id,item.version,item.update?.channel];
  });
  return {models,versions,agents:[...new Set(models.map(m=>m.agent))]};
}

function task(row,index,t) {
  if (!plain(row,['route','prompt','role','deliverable','stage','after']) ||
      !text(row.prompt,8000) || !row.prompt.trim() || row.prompt.trimStart().startsWith('/') ||
      !text(row.route,4) || !/^R[1-9]\d?$/.test(row.route) ||
      row.stage!==undefined && (typeof row.stage!=='string' || !Object.hasOwn(graph.stages,row.stage)) ||
      !routing.validInputs(row.after,Array.from({length:index},(_,i)=>i+1))) throw invalid(t);
  const cleaned={prompt:redact(row.prompt.trim())};
  if (row.after?.length) cleaned.after=row.after.slice();
  if (row.stage && row.stage!=='task') cleaned.stage=row.stage;
  for (const [key,limit] of [['role',100],['deliverable',2000]]) {
    if (row[key]===undefined) continue;
    if (!text(row[key],limit)) throw invalid(t);
    if (row[key].trim()) cleaned[key]=redact(row[key].trim());
  }
  return cleaned;
}

function validate(proposal,options,rules,t) {
  if (!plain(proposal,['tasks','summary']) || !Array.isArray(proposal.tasks) || !proposal.tasks.length ||
      proposal.summary!==undefined && (!text(proposal.summary,2000) || proposal.summary.trimStart().startsWith('/')) ||
      proposal.tasks.length>4 || rules.count && proposal.tasks.length!==rules.count) throw invalid(t);
  const tasks=proposal.tasks.map((row,i)=>task(row,i,t));
  const indices=proposal.tasks.map(row=>Number(row.route.slice(1))-1);
  const rows=indices.map(i=>options[i]);
  if (rows.some(row=>!row || rules.exclude?.includes(row.harness)) ||
      rules.required?.some(id=>!rows.some(row=>row.harness===id)) ||
      rules.order?.some((id,i)=>rows[i]?.harness!==id) ||
      rules.isolated && tasks.some(item=>item.after) || routing.issue(rows,rules)) throw invalid(t);
  return {tasks,indices,...(proposal.summary?.trim() && {summary:redact(proposal.summary.trim())})};
}

function evidence(ctx,chat,review,options,t) {
  if (!review) return {};
  const {replyId,selected,follow}=review;
  if (!text(replyId,200) || !Array.isArray(selected) || !selected.length || selected.length>4 ||
      new Set(selected.map(item=>item?.replyId)).size!==selected.length) throw invalid(t);
  const available=graph.excerpts(ctx.shared.current.chats,chat,replyId);
  const excerpts=selected.map(item=>{
    const row=available.find(row=>equal(row,item));
    if (!row || !known.has(row.agent)) throw current(t);
    const {slot,agent,text,truncated}=row;
    return {slot,agent,text,truncated};
  });
  if (follow) {
    const target=ctx.shared.current.chats.find(c=>c.id===follow.chatId);
    if (options.length!==1 || !target || !available.some(row=>row.chatId===target.id && row.replyId===target.headId) ||
        target.headId!==follow.headId || !graph.canFollow(ctx.shared.current.chats,chat,target) ||
        !equal(routeOf(target.providerId ? target : {harness:target.harness}),routeOf(options[0])) ||
        ctx.shared.leases.has(target.id)) throw current(t);
  }
  return {excerpts,...(follow && {followup:true})};
}

function cancel(entry,id) {
  const job=active.get(entry);
  if (!job || job.id!==id) return false;
  job.abort.abort();
  return true;
}

async function advise(ctx,input,source) {
  const {entry,shared,providers,t}=ctx;
  const {planner,requestId,brief,options,prior,textOnly}=input;
  if (active.has(entry)) throw Error(t('正在生成分工，请稍候。','A proposal is already in progress.'));
  if (!text(requestId,128) || !requestId || !text(brief,12000) || !brief.trim() || typeof textOnly!=='boolean' ||
      !plain(planner,['providerId','providerRevision','model']) ||
      !['providerId','providerRevision','model'].every(k=>text(planner[k],256) && planner[k]) ||
      !plain(input.source,routeKeys) || !routeKeys.every(k=>text(input.source[k],256))) throw invalid(t);
  const rules=intent.limits(brief);
  if (input.review?.follow) {
    if (rules.count>1) throw invalid(t);
    rules.count=1;
  }
  if (rules.count>4) throw Error(t('一次最多安排四个线程，请分批规划。','Plan at most four threads at a time.'));
  const abort=new AbortController();
  const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(60000)]);
  const stop=()=>abort.abort();
  const check=()=>{
    const chat=source();
    if (signal.aborted || entry.replacingDocument || entry.closing || !ctx.privacy.prefs.internalThreads || ctx.privacy.prefs.historyEnabled===false ||
        chat.archived || chat.draftAssistant || chat.threadWorkspace?.unavailable || chat.headId!==input.headId ||
        shared.leases.has(chat.id) || chat.messages.some(m=>m.status==='pending') ||
        !equal(routeOf(chat),routeOf(input.source))) throw current(t);
    return chat;
  };
  async function available() {
    const catalog=await ctx.catalog();
    const chat=check();
    if (connection(catalog,planner,t).kind!=='api') throw current(t);
    if (chat.providerId) connection(catalog,chat,t);
    const ready=roster(chat,options,ctx.detected(),catalog,rules,t);
    if (input.context!==undefined) {
      const context=graph.recentExchange(chat);
      if (input.review || !context || !equal(context,input.context)) throw current(t);
      ready.context=context;
    }
    return {...ready,...evidence(ctx,chat,input.review,options,t)};
  }
  active.set(entry,{abort,id:requestId});
  entry.win.once('closed',stop);
  entry.win.webContents?.once('did-start-navigation',stop);
  try {
    // Register cancellation before the asynchronous state read. Closing the
    // window while a state write drains must prevent even the first request.
    await shared.read();
    check();
    const ready=await available();
    const {models,agents,excerpts,followup}=ready;
    if (!routing.feasible(options,rules)) throw invalid(t);
    const data={brief:redact(brief.trim()),constraints:rules,list_agents:agents,list_models:models,
      ...(ready.context && {context:ready.context}),
      ...(excerpts && {excerpts}),...(followup && {followup})};
    if (prior!==undefined) {
      const {tasks,indices,summary}=validate(prior,options,{},t);
      data.prior=tasks.map((item,i)=>({...item,route:models[indices[i]].route}));
      if (summary) data.priorSummary=summary;
    }
    const connection=await providers.resolve(planner.providerId,planner.model);
    if (connection.id!==planner.providerId || connection.revision!==planner.providerRevision ||
        connection.model!==planner.model || !equal(ready,await available())) throw current(t);
    const {proposal,tokens}=await generate(connection,data,textOnly,signal,t);
    if (!equal(ready,await available())) throw current(t);
    return {...validate(proposal,options,rules,t),tokens,rules};
  } catch(error) {
    if (signal.aborted) throw Error(t('规划已停止或超时，未创建线程。','Planning stopped or timed out. No threads were created.'));
    throw error;
  } finally {
    entry.win.off('closed',stop);
    entry.win.webContents?.off('did-start-navigation',stop);
    active.delete(entry);
  }
}

module.exports={advise,cancel,validate,roster,evidence};

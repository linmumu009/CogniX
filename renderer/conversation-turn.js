'use strict';

// A reply is the saved projection of a turn. Keep process handles and private
// request drafts outside it so opening a conversation only needs this snapshot.
const CognixConversationTurn = (() => {
  const {hasResult} = typeof require === 'function' ? require('./turn-file-evidence.js') : CognixTurnFileEvidence;
  const terminal = new Set(['done','error','cancelled']);
  const seenRequests = new WeakMap();
  const entries = reply => Array.isArray(reply?.timeline) ? reply.timeline : [];
  const pending = reply => reply?.status === 'pending';
  const previews = new WeakMap();
  const displayText = reply => reply.text + (pending(reply) ? previews.get(reply) || '' : '');
  const waiting = reply => pending(reply) ? entries(reply).filter(item => item.status === 'waiting') : [];
  const status = reply => waiting(reply).length ? 'waiting' : reply?.status;
  const activeReply = chat => chat?.messages.findLast(message => message.role === 'assistant' && pending(message));
  // Keep the original head field readable by older profiles. Only the host
  // mutates the queue and transfers the remaining items on durable delivery.
  const followups = reply => [reply?.queuedFollowup,...(Array.isArray(reply?.queuedTail) ? reply.queuedTail : [])].filter(Boolean);
  const hasQueuedInput = reply => Boolean(reply?.queuedFollowup || reply?.queuedSteer || reply?.queuedTail?.length);
  const readyFollowup = reply => reply?.queuedFollowup && !reply.queuedSteer &&
    !followups(reply).some(input=>input.delivery || input.mode==='native') ? reply.queuedFollowup : null;
  const recoverable = reply => terminal.has(reply?.status) && hasQueuedInput(reply);

  const countFields = ['total','input','output','cacheRead','cacheWrite','reasoning'];
  const isCount = value => Number.isSafeInteger(value) && value >= 0;

  function tokenCounts(value) {
    const counts = {};
    for (const key of countFields) if (isCount(value?.[key])) counts[key] = value[key];
    if (!Object.values(counts).some(count => count > 0)) return;
    // Additional categories can increase a total, but the total cannot be smaller than input plus output.
    if (counts.total !== undefined && counts.total < (counts.input ?? 0) + (counts.output ?? 0)) delete counts.total;
    return counts;
  }

  function normalizeUsage(value) {
    if (!value || typeof value !== 'object') return;
    const turn = tokenCounts(value.turn), session = tokenCounts(value.session);
    const contextUsed = isCount(value.contextUsed) ? value.contextUsed : undefined;
    const modelContextWindow = isCount(value.modelContextWindow) && value.modelContextWindow > 0 ? value.modelContextWindow : undefined;
    if (!(turn || session || contextUsed !== undefined || modelContextWindow)) return;
    return {...(turn && {turn}),...(session && {session}),...(contextUsed !== undefined && {contextUsed}),
      ...(modelContextWindow && {modelContextWindow})};
  }

  // Count original, completed replies in saved conversations only. A resumed
  // session's cumulative count and its context occupancy are not new usage.
  function providerUsage(chats,providerId,since = 0) {
    const seen = new Set(), groups = new Map();
    let reported = 0, missing = 0, total = 0;
    for (const chat of chats) {
      if (chat.sealed) continue;
      for (const reply of chat.messages || []) {
        if (reply.role !== 'assistant' || reply.inherited || reply.status !== 'done' ||
            reply.providerId !== providerId || since && !(reply.finishedAt >= since)) continue;
        const id = reply.reviewId || reply.id;
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        const counts = tokenCounts(reply.usage?.turn);
        if (!counts?.total) {missing++;continue;}
        const {harness,model} = reply;
        const key = JSON.stringify([harness,model]);
        const row = groups.get(key) || {harness,model,total:0,input:0,output:0};
        for (const part of ['total','input','output']) {
          const sum = row[part] + counts[part];
          row[part] = isCount(sum) ? sum : undefined;
        }
        if (!isCount(total + counts.total)) return;
        total += counts.total;
        reported++;
        groups.set(key,row);
      }
    }
    return {total,reported,missing,groups:[...groups.values()].sort((a,b)=>b.total-a.total)};
  }

  function finish(reply,event,sessionId,at) {
    if (!pending(reply) || !terminal.has(event.type)) return false;
    reply.status = event.type;
    if (at !== undefined) reply.finishedAt = at;
    if (event.type === 'done' && event.nativeTurnId) reply.nativeTurnId = event.nativeTurnId;
    const usage = normalizeUsage(event.usage);
    if (usage) reply.usage = usage;
    delete reply.pendingRunId; delete reply.runApprovalMode; delete reply.liveModes; delete reply.threadWaitTimedOut;
    delete reply.canSteer; delete reply.canFollowUp; delete reply.nativeQueue; delete reply.controlImages; delete reply.desktopQueue;
    if (event.type === 'done' || event.sessionResumable === true) {
      if (event.sessionId || sessionId) reply.sessionId = event.sessionId || sessionId;
    } else delete reply.sessionId;
    if (event.artifacts?.length) reply.artifacts = event.artifacts;
    if (event.artifactNote) reply.artifactNote = event.artifactNote;
    if (event.reviewId) reply.reviewId = event.reviewId;
    if (event.changedPaths?.length) reply.changedPaths = event.changedPaths;
    reply.note = event.message || (event.type === 'cancelled' ? '已停止生成。' : event.type === 'error' ? '运行失败。' :
      (reply.text || hasResult(reply.artifacts) ? '' : '智能体结束了本轮任务，未返回文本。'));
    for (const item of entries(reply)) {
      if (item.status === 'waiting') {item.outcome = 'expired'; item.status = 'closed';}
      else if (item.status === 'running') item.status = 'closed';
    }
    return true;
  }

  function rememberRequest(reply,id) {
    if (typeof id !== 'string' || !id) return false;
    // A resolution can arrive first. A trimmed request must never reopen.
    if (!seenRequests.has(reply)) seenRequests.set(reply,new Set());
    const seen = seenRequests.get(reply);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }

  function recordAgents(reply,updates) {
    const agents = new Map((reply.subagents || []).map(agent => [agent.id,agent]));
    for (const {id,status} of updates) {
      const previous = agents.get(id);
      if (!previous && agents.size >= 256) {reply.subagentsTruncated = true; continue;}
      // Closing a completed agent releases it without changing its result.
      if (status !== 'closed' || !previous || previous.status === 'running') agents.set(id,{id,status});
    }
    reply.subagents = [...agents.values()];
  }

  function webAddress(raw) {
    if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw) || /[\u0000-\u0020\\\u007f]/.test(raw)) return null;
    try {
      const url = new URL(raw);
      return url.hostname && !url.username && !url.password ? url : null;
    } catch { return null; }
  }

  function recordResearch(message,event) {
    const log = message.research;
    if (!log || event.type !== 'research' || typeof event.id !== 'string' || !event.id || event.id.length > 256) return;
    const prior = log.actions.find(item => item.id === event.id);
    if (!prior && log.actions.length >= 100) return;
    const item = prior || {id:event.id,action:'unknown',queries:[],status:'running'};
    if (['search','open','find'].includes(event.action)) item.action = event.action;
    if (['running','done','error'].includes(event.status)) item.status = event.status;
    if (Array.isArray(event.queries)) item.queries = [...new Set([...item.queries,...event.queries.filter(q => typeof q === 'string' && q).map(q => q.slice(0,2048))])].slice(0,16);
    const url = typeof event.url === 'string' && event.url.length <= 8192 && webAddress(event.url);
    if (url) item.url = url.href;
    if (typeof event.pattern === 'string' && event.pattern) item.pattern = event.pattern.slice(0,2048);
    if (event.via === 'mcp') {
      item.via = 'mcp';
      if (typeof event.server === 'string') item.server = event.server.slice(0,256);
      if (typeof event.tool === 'string') item.tool = event.tool.slice(0,256);
      if (Array.isArray(event.sources)) {
        const urls = event.sources.map(raw => typeof raw === 'string' && raw.length <= 8192 ? webAddress(raw)?.href : null);
        item.sources = [...new Set([...(item.sources || []),...urls.filter(Boolean)])].slice(0,32);
      }
    }
    if (!prior) log.actions.push(item);
  }

  function markDelivered(reply,inputId) {
    const receipt = entries(reply).find(item => item.id === 'queue:'+inputId);
    if (receipt) {receipt.status = 'done'; receipt.detail = '输入已送入本次原生会话。';}
  }

  function record(reply,event,at) {
    if (!Array.isArray(reply.timeline)) reply.timeline = [];
    const list = reply.timeline;
    let update;
    if (event.type === 'request') {
      if (list.some(item => item.requestId === event.requestId) || !rememberRequest(reply,event.requestId)) return false;
      const questions = event.questions?.map(q => {
        const {id,header,question,options,isOther,isSecret,multiline,placeholder} = q;
        return {id,header,question,options:options?.map(({label,description})=>({label,description})),isOther,isSecret,multiline,placeholder,
          ...(q.optional && {optional:true}),...(q.multiSelect && {multiSelect:true})};
      });
      update = {id:'request:'+event.requestId,requestId:event.requestId,kind:event.kind,title:event.title,
        detail:event.detail || '',questions,status:'waiting',decisions:event.decisions,
        ...(event.rule ? {rule:event.rule} : {}),
        ...(event.approval ? {approval:event.approval} : {}),
        ...(event.extensionMethod ? {extensionMethod:event.extensionMethod,requiresPrefill:event.requiresPrefill === true} : {})};
    } else if (event.type === 'requestResolved') {
      rememberRequest(reply,event.requestId);
      const item = list.find(item => item.requestId === event.requestId);
      if (item?.status !== 'waiting') return false;
      item.outcome = event.outcome; item.status = event.outcome === 'expired' ? 'closed' : 'done';
      return true;
    } else if (event.type === 'nativeQueued' || event.type === 'nativeDropped') {
      update = {id:'queue:'+event.inputId,kind:'status',title:event.mode === 'steer' ? 'Step 本轮引导' : 'Step 原生追问',
        detail:event.type === 'nativeQueued' ? 'Step 已接收，等待送入对话。' : '输入尚未送入对话。',
        status:event.type === 'nativeQueued' ? 'running' : 'closed'};
    } else if (event.type === 'nativeDelivery' && event.mode === 'steer') {
      markDelivered(reply,event.inputId);
      update = {id:'native:'+event.inputId,kind:'steer',title:event.text || '图片引导',detail:'',status:'done',
        ...(event.attachments?.length ? {attachments:event.attachments} : {})};
    } else if (event.type === 'step') {
      // A persisted Qwen goal can remain active after its CLI process stops.
      const persistentGoal = event.id === 'qwen-goal' && typeof event.goalRecorded === 'boolean';
      update = {id:'step:'+event.id,kind:event.kind,title:event.title,detail:event.detail || '',
        status:persistentGoal ? 'reported' : event.status,
        ...(event.reason === 'unknownProtocolMessage' && {reason:event.reason})};
      if (event.kind === 'subtask' && event.agents?.length) recordAgents(reply,event.agents);
    } else if (event.type === 'status' || event.type === 'steered') {
      const text = event.text?.trim();
      if (!text || (event.type === 'status' && list.at(-1)?.title === text)) return false;
      update = {id:'activity:'+(list.length+(reply.omittedSteps || 0)),kind:event.type === 'steered' ? 'steer' : 'status',
        title:text.slice(0,32000),detail:'',status:'done'};
    } else return false;
    const existing = list.find(item => item.id === update.id);
    if (existing) Object.assign(existing,update);
    else {
      if (list.length >= 140) {
        const ended = item => item.status !== 'waiting' && item.status !== 'running' && item.id !== 'native:'+reply.queuedSteer?.id;
        let i = list.findIndex(item => ended(item) && !item.requestId);
        if (i < 0) i = list.findIndex(ended);
        if (i >= 0) {list.splice(i,1); reply.omittedSteps = (reply.omittedSteps || 0)+1;}
        else if (!update.requestId && !update.id.startsWith('native:')) {
          reply.omittedSteps = (reply.omittedSteps || 0)+1; return true;
        }
      }
      list.push({...update,at});
    }
    return true;
  }

  function followup(chat,current,event,at) {
    const previous = current.reply;
    if (event.originalReplyId !== previous.id || !event.questionId || !event.replyId || !event.inputId ||
        chat.headId !== previous.id || chat.messages.some(m => m.queuedFrom === event.inputId ||
          m.id === event.questionId || m.id === event.replyId)) return;
    const attachments = event.attachments || [];
    const question = {id:event.questionId,parentId:previous.id,role:'user',queuedFrom:event.inputId,
      text:event.text || '请阅读所附图片。',files:attachments.map(f=>f.name),...(attachments.length ? {attachments} : {})};
    const reply = {id:event.replyId,parentId:question.id,role:'assistant',text:'',note:'',status:'pending',
      pendingRunId:current.id,startedAt:at,timeline:[],citationScheme:1};
    for (const key of ['harness','providerId','providerName','providerRevision','model','nativeProfileModel','reasoningEffort','taskWorkspace',
      'browserToolRegistered','canSteer','nativeQueue','canFollowUp','controlImages','desktopQueue','liveModes','runApprovalMode']) {
      if (Object.hasOwn(previous,key)) reply[key] = previous[key];
    }
    if (previous.research?.mode) reply.research = {mode:previous.research.mode,actions:[]};
    const reported = event.previousResult?.type || event.previousStatus;
    markDelivered(previous,event.inputId);
    finish(previous,{...event.previousResult,type:terminal.has(reported) ? reported : 'done',
      message:event.previousResult?.message || event.previousNote},undefined,at);
    delete previous.sessionId;
    if (previous.queuedFollowup?.id === event.inputId) delete previous.queuedFollowup;
    chat.messages.push(question,reply); chat.headId = reply.id; chat.updated = at;
    current.reply = reply;
    if (event.sessionId) {current.sessionId = event.sessionId; current.seenSession = true;}
    return {reply,previous,saveNow:true};
  }

  function apply(chat,current,event,at = Date.now()) {
    const reply = current?.reply;
    if (!pending(reply) || event.runId !== current.id) return;
    if (event.type === 'nativeDelivery' && event.mode === 'follow_up') return followup(chat,current,event,at);
    if (event.replyId && event.replyId !== reply.id) return;
    if (event.type === 'previewDelta') {
      const previous = event.reset ? '' : previews.get(reply) || '';
      previews.set(reply,previous + event.text);
      return {reply,preview:true};
    }
    if (event.type === 'delta' || terminal.has(event.type)) previews.delete(reply);
    // Compaction never creates a new session or appends the slash command.
    // A rejected or interrupted request can still resume the original thread.
    if (current.compact && current.sessionId && terminal.has(event.type))
      event = {...event,sessionResumable:true,sessionId:current.sessionId};
    if (finish(reply,event,current.sessionId,at)) {
      chat.updated = at;
      return {reply,terminal:true,activity:true,saveNow:true};
    }
    if (event.type === 'session') {
      current.sessionId = event.sessionId; current.seenSession = true;
      if (event.browserToolRegistered === true) reply.browserToolRegistered = true;
      if (reply.goalRecorded) reply.goalSessionId = event.sessionId;
      return {reply,saveNow:Boolean(reply.goalRecorded),session:true};
    }
    const goal = chat.harness === 'qwen' && event.type === 'step' && event.id === 'qwen-goal' && typeof event.goalRecorded === 'boolean';
    if (goal) {
      reply.goalRecorded = event.goalRecorded;
      if (reply.goalRecorded && current.seenSession) reply.goalSessionId = current.sessionId;
      else delete reply.goalSessionId;
    }
    if (event.type === 'research') recordResearch(reply,event);
    if (event.type === 'delta') {reply.text += event.text; reply.note = '';}
    if (event.type === 'status') {
      reply.note = event.text;
      if (reply.threadBatch?.approved?.advice && event.threadSuggestion && !reply.threadSuggestion)
        reply.threadSuggestion=event.threadSuggestion;
      if (reply.threadLinks && typeof event.threadWaitTimedOut === 'boolean') {
        if (event.threadWaitTimedOut) reply.threadWaitTimedOut = true;
        else delete reply.threadWaitTimedOut;
      }
    }
    if (event.type === 'capabilities') {
      if (reply.threadRunId && isCount(event.threadLaunchedAt)) {
        reply.threadLaunchedAt ??= event.threadLaunchedAt;
        return {reply,activity:true,saveNow:true};
      }
      if (event.liveModes) reply.liveModes = event.liveModes;
      if (event.activeMode) reply.runApprovalMode = event.activeMode;
      if (typeof event.steer === 'boolean') reply.canSteer = event.steer;
      if (typeof event.desktopQueue === 'boolean') reply.desktopQueue = event.desktopQueue;
      if (typeof event.nativeQueue === 'boolean') {
        reply.nativeQueue = event.nativeQueue; reply.canFollowUp = event.followUp === true; reply.controlImages = event.controlImages === true;
      }
      return {reply,activity:true,saveNow:event.desktopQueue === true || Boolean(event.activeMode)};
    }
    const activity = record(reply,event,at);
    if (!activity && ['request','requestResolved'].includes(event.type)) return;
    return {reply,activity,saveNow:goal || ['request','requestResolved','nativeDelivery'].includes(event.type)};
  }

  function interrupt(reply,note) {return finish(reply,{type:'cancelled',message:note});}

  return {apply,interrupt,entries,waiting,status,activeReply,followups,readyFollowup,hasQueuedInput,recoverable,webAddress,tokenCounts,normalizeUsage,providerUsage,displayText};
})();

if (typeof module !== 'undefined') module.exports = CognixConversationTurn;

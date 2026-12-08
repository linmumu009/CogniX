'use strict';

const CognixTasks = (() => {
  const labels = {tool:'工具',plan:'计划',subtask:'子任务',goal:'持续目标',status:'进度',steer:'中途引导',approval:'审批',question:'追问'};
  const states = {pending:'运行中',waiting:'待处理',running:'进行中',reported:'原生状态',done:'已完成',error:'失败',closed:'已结束',cancelled:'已停止'};
  const outcomes = {allow:'已允许本次',deny:'已拒绝本次',allowSession:'已在本会话允许',answer:'已答复',cancel:'已取消',expired:'已失效'};
  const pendingActions = new Set();
  const expandedRuns = new Set();
  const changeSummaries = new WeakMap();
  const editorValues = new Map();
  const submittedResponses = new WeakMap();
  const seenRequests = new WeakMap();
  const limit = 140;
  const agentLimit = 256;
  const agentIcons = ['agent-beacon','agent-orbit','agent-signal','agent-lens','agent-sail','agent-link'];
  const entries = reply => Array.isArray(reply.timeline) ? reply.timeline : [];
  const waiting = reply => reply.status === 'pending' ? entries(reply).filter(item => item.status === 'waiting') : [];
  const responseKey = (reply,item) => 'request:'+reply.id+':'+item.requestId;
  function responseState(reply,item) {
    if (submittedResponses.get(reply)?.has(item.requestId)) return 'submitted';
    if (pendingActions.has(responseKey(reply,item))) return 'sending';
    return '';
  }
  async function respond(chatId,replyId,runId,requestId,decision,answers) {
    const current = activeIn(chatId);
    const item = current && waiting(current.reply).find(row => row.requestId === requestId);
    if (!item || current.id !== runId || current.reply.id !== replyId || stoppingRuns.has(runId)) {
      throw new Error(uiText('这条请求已处理或已过期。','This request has been answered or has expired.'));
    }
    if (!item.decisions?.includes(decision)) throw new Error(uiText('此请求不支持所选操作。','This request does not support that action.'));
    const reply = current.reply, key = responseKey(reply,item);
    if (responseState(reply,item)) return;
    pendingActions.add(key);
    try {
      syncSend();
      await api.controlRun(runId,{type:'respond',replyId,requestId,decision,...(decision === 'answer' && {answers})});
      if (waiting(reply).some(row => row.requestId === requestId)) {
        if (!submittedResponses.has(reply)) submittedResponses.set(reply,new Set());
        submittedResponses.get(reply).add(requestId);
      }
    } finally {pendingActions.delete(key);syncSend();}
  }
  const queueReady = (reply,harness) => harness !== 'stepcode' || typeof reply.nativeQueue === 'boolean';
  let detail, lastList, layout, goalFor, returnFocus, elapsedTimer;
  let listFilter = 'all', listReturn;
  let summaryPanel, summaryRun;
  const filters = [
    ['all','全部','All'],['waiting','待处理','Needs attention'],['running','运行中','Running'],['finished','已结束','Finished'],
  ];
  const groupFor = reply => waiting(reply).length ? 'waiting' : reply.status === 'pending' ? 'running' : 'finished';
  const supportsGoals = chat => chat?.harness === 'qwen' && availability.get('qwen')?.available &&
    availability.get('qwen').version === '0.28.6';
  function goalOperation(text) {
    if (!/^\/goal(?:\s|$)/.test(text)) return null;
    const word = text.slice(5).trim().split(/\s+/,1)[0];
    return !word ? 'status' : ['set','edit','pause','resume','clear'].includes(word) ? word : 'set';
  }

  function recordAgents(reply,updates) {
    const agents = new Map((reply.subagents || []).map(agent => [agent.id,agent]));
    for (const {id,status} of updates) {
      const previous = agents.get(id);
      if (!previous && agents.size >= agentLimit) {
        reply.subagentsTruncated = true;
        continue;
      }
      // Closing a completed agent releases it without changing its result.
      if (status !== 'closed' || !previous || previous.status === 'running') agents.set(id,{id,status});
    }
    reply.subagents = [...agents.values()];
  }

  function record(reply,event) {
    if (!Array.isArray(reply.timeline)) reply.timeline = [];
    if (event.type === 'capabilities') {
      reply.canSteer = event.steer === true;
      if (typeof event.nativeQueue === 'boolean') {
        reply.nativeQueue=event.nativeQueue;reply.canFollowUp=event.followUp === true;reply.controlImages=event.controlImages === true;
      }
      return true;
    }
    const list = reply.timeline;
    if (['done','error','cancelled'].includes(event.type)) {
      delete reply.canSteer;delete reply.canFollowUp;delete reply.nativeQueue;delete reply.controlImages;
      editorValues.delete(reply.id);submittedResponses.delete(reply);reply.finishedAt = Date.now();
      for (const item of list) {
        if (item.status === 'waiting') {item.outcome = 'expired';item.status = 'closed';}
        if (item.status === 'running') item.status = 'closed';
      }
      return true;
    }
    if (event.type === 'requestResolved') {
      rememberRequest(reply,event.requestId);
      editorValues.get(reply.id)?.delete(event.requestId);
      submittedResponses.get(reply)?.delete(event.requestId);
      const item = list.find(item => item.requestId === event.requestId);
      if (item?.status !== 'waiting') return false;
      item.outcome = event.outcome;item.status = event.outcome === 'expired' ? 'closed' : 'done';
      return true;
    }
    let update;
    if (event.type === 'request') {
      if (reply.status !== 'pending' || reply.finishedAt || list.some(item => item.requestId === event.requestId) ||
          !rememberRequest(reply,event.requestId)) return false;
      if (event.ephemeralValues && event.requiresPrefill) {
        if (!editorValues.has(reply.id)) editorValues.set(reply.id,new Map());
        editorValues.get(reply.id).set(event.requestId,event.ephemeralValues);
      }
      const questions = event.questions?.map(q => {
        const {id,header,question,options,isOther,isSecret,multiline,placeholder} = q;
        return {id,header,question,options:options?.map(({label,description})=>({label,description})),isOther,isSecret,multiline,placeholder};
      });
      update = {id:'request:'+event.requestId,requestId:event.requestId,kind:event.kind,title:event.title,
        detail:event.detail || '',questions,status:'waiting',decisions:event.decisions,
        ...(event.approval ? {approval:event.approval} : {}),
        ...(event.extensionMethod ? {extensionMethod:event.extensionMethod,requiresPrefill:event.requiresPrefill === true} : {})};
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
      const persistentGoal=event.id === 'qwen-goal' && typeof event.goalRecorded === 'boolean';
      update = {id:'step:'+event.id,kind:event.kind,title:event.title,detail:event.detail || '',
        status:persistentGoal ? 'reported' : event.status,
        ...(event.reason === 'unknownProtocolMessage' && {reason:event.reason})};
      if (event.kind === 'subtask' && event.agents?.length) recordAgents(reply,event.agents);
    } else if (event.type === 'status' || event.type === 'steered') {
      const text = String(event.text || '').trim();
      if (!text || (event.type === 'status' && list.at(-1)?.title === text)) return false;
      update = {id:uid(),kind:event.type === 'steered' ? 'steer' : 'status',title:text.slice(0,32000),detail:'',status:'done'};
    } else return false;
    const existing = list.find(item => item.id === update.id);
    if (existing) Object.assign(existing,update);
    else {
      if (list.length >= limit) {
        const ended = item => item.status !== 'waiting' && item.status !== 'running' && item.id !== 'native:'+reply.queuedSteer?.id;
        let i = list.findIndex(item => ended(item) && !item.requestId);
        if (i < 0) i = list.findIndex(ended);
        if (i >= 0) {list.splice(i,1);reply.omittedSteps = (reply.omittedSteps || 0)+1;}
        else if (!update.requestId && !update.id.startsWith('native:')) {
          reply.omittedSteps = (reply.omittedSteps || 0)+1;return true;
        }
      }
      list.push({...update,at:Date.now()});
    }
    return true;
  }

  function rememberRequest(reply,id) {
    if (typeof id !== 'string' || !id) return false;
    // Resolutions may arrive before a request or after its timeline row was trimmed.
    if (!seenRequests.has(reply)) seenRequests.set(reply,new Set());
    const seen = seenRequests.get(reply);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }

  function markDelivered(reply,inputId) {
    const receipt=entries(reply).find(item => item.id === 'queue:'+inputId);
    if (receipt) {receipt.status='done';receipt.detail='输入已送入本次原生会话。';}
  }

  function nativeFollowup(chat,previous,event,runId) {
    if (event.originalReplyId !== previous.id || !event.questionId || !event.replyId || !event.inputId) return;
    const seen = chat.messages.find(m => m.queuedFrom === event.inputId);
    if (seen) return chat.messages.find(m => m.id === event.replyId && m.parentId === seen.id);
    if (chat.headId !== previous.id || previous.status !== 'pending') return;
    const attachments=event.attachments || [];
    const question={id:event.questionId,parentId:previous.id,role:'user',queuedFrom:event.inputId,
      text:event.text || '请阅读所附图片。',files:attachments.map(f=>f.name),...(attachments.length ? {attachments} : {})};
    const reply={id:event.replyId,parentId:question.id,role:'assistant',text:'',note:'',status:'pending',
      pendingRunId:runId,startedAt:Date.now(),timeline:[],citationScheme:1};
    for (const key of ['harness','providerId','providerName','providerRevision','model','reasoningEffort','taskWorkspace',
      'browserToolRegistered','canSteer','nativeQueue','canFollowUp','controlImages','runApprovalMode']) {
      if (Object.hasOwn(previous,key)) reply[key]=previous[key];
    }
    if (previous.research?.mode) reply.research={mode:previous.research.mode,actions:[]};
    const reported=event.previousResult?.type || event.previousStatus;
    const status=['done','error','cancelled'].includes(reported) ? reported : 'done';
    markDelivered(previous,event.inputId);
    record(previous,{type:status});
    previous.status=status;previous.note=event.previousResult?.message || event.previousNote ||
      (previous.text || event.previousResult?.artifacts?.length ? '' : '智能体结束了本轮任务，未返回文本。');
    if (event.previousResult) for (const key of ['artifacts','artifactNote','reviewId']) {
      if (event.previousResult[key]) previous[key]=event.previousResult[key];
    }
    delete previous.pendingRunId;delete previous.runApprovalMode;delete previous.sessionId;
    if (previous.queuedFollowup?.id === event.inputId) delete previous.queuedFollowup;
    chat.messages.push(question,reply);chat.headId=reply.id;chat.updated=Date.now();
    return reply;
  }

  function composer(chat,current) {
    const reply = current?.reply || chat.messages.find(m => m.id === chat.headId && (m.queuedFollowup || m.queuedSteer));
    $('turnControls').hidden = !reply;
    if (!reply) return;
    const materials=files(chat);
    const unsupported = materials.length > 0 && !canSendImages(chat,reply,materials);
    const assistantDraft = window.CognixExtensions.activeAssistant(chat,chat.draft.trim());
    const blocked = !current || jobsFor(chat).length || (!chat.draft.trim() && !materials.length) ||
      unsupported || assistantDraft || pendingActions.has('compose:'+reply.id);
    const hint=$('controlMaterialHint');
    hint.hidden=!current || (!unsupported && !assistantDraft);
    if (current && assistantDraft) hint.textContent=uiText('助手任务已保留在草稿中。本轮结束后可确认并发送。',
      'The assistant task is saved in your draft. Review and send it when this turn finishes.');
    else if (!hint.hidden) hint.textContent=reply.controlImages ?
      uiText('本轮引导和追问可附上当前模型支持的图片。','Active-turn inputs accept supported images.') :
      uiText('当前运行只支持文字引导或追问。','This run accepts text-only guidance or follow-ups.');
    const count = waiting(reply).length;
    $('turnProgress').textContent = count ? uiText('待处理')+' · '+count : reply.queuedSteer || reply.queuedFollowup?.mode === 'native' ?
      uiText('查看排队输入','View queued inputs') : reply.queuedFollowup ? uiText('查看已排队的追问') : uiText('查看运行进度');
    $('turnProgress').onclick = () => open(chat.id,reply.id);
    const follow=$('queueFollowup');
    follow.hidden = !current || !queueReady(reply,reply.harness || chat.harness) || Boolean(reply.queuedFollowup) ||
      (reply.nativeQueue === true && !reply.canFollowUp);
    follow.disabled = blocked;
    follow.dataset.native=String(Boolean(reply.nativeQueue));
    follow.textContent=reply.nativeQueue ? uiText('原生追问','Native follow-up') : uiText('排入下一轮');
    follow.title = reply.nativeQueue ? uiText('让 Step Code 在当前工作结束后开始下一轮','Start another Step Code turn after the current work finishes') : uiText('将输入框中的文字排在本轮回复之后');
    $('steerTurn').hidden = !current || !reply.canSteer;
    $('steerTurn').disabled = blocked || Boolean(reply.queuedSteer);
    $('steerTurn').title = uiText('将输入框中的文字发送给正在运行的智能体');
    follow.onclick=() => submitText(chat,current?.id,reply,false);
    $('steerTurn').onclick=() => submitText(chat,current?.id,reply,true);
  }

  function canSendImages(chat,reply,materials) {
    return reply.nativeQueue && reply.controlImages && materials.every(f => f.kind === 'image' && !f.unavailable &&
      (!f.projectContext || f.projectContext.projectId === chat.projectId)) &&
      permittedContextFiles(materials,chat).length === materials.length && deliveryFor(chat,materials).allowed;
  }
  async function submitText(chat,runId,reply,steer) {
    const raw=chat.draft, text=raw.trim(), materials=files(chat).slice(), native=reply.nativeQueue;
    if (selected() !== chat || !runId || !queueReady(reply,reply.harness || chat.harness) || activeIn(chat.id)?.reply.id !== reply.id || (!text && !materials.length) ||
        jobsFor(chat).length || window.CognixExtensions.activeAssistant(chat,text) || (materials.length && !canSendImages(chat,reply,materials))) return;
    const key = 'compose:'+reply.id;
    if (pendingActions.has(key)) return;
    pendingActions.add(key);syncSend();
    try {
      const sameFiles=verified => CognixStateSync.equal(CognixStateSync.asReferences(materials,verified),
        CognixStateSync.asReferences(files(chat),verified));
      if (native) {
        // The new answer may have just been attached to a running Step process.
        // Its ID must be durable before the host can reserve this input.
        if (!await save(true)) throw new Error(uiText('未能保存当前轮次。','The current turn could not be saved.'));
        const hashes=await CognixStateSync.acknowledgedDraftImages(materials,files(chat));
        if (activeIn(chat.id)?.reply.id !== reply.id || chat.draft !== raw || !sameFiles(hashes) ||
            (materials.length && !canSendImages(chat,reply,materials))) {
          throw new Error(uiText('当前轮次或草稿已更改，请检查后重试。','The turn or draft changed. Review it and try again.'));
        }
        await api.controlRun(runId,{type:steer ? 'steer':'follow_up',replyId:reply.id,text,images:files(chat)});
      }
      else if (steer) await api.controlRun(runId,{type:'steer',replyId:reply.id,text});
      else await api.queueRun({chatId:chat.id,replyId:reply.id,action:'add',text});
      const verified=await CognixStateSync.acknowledgedDraftImages(materials,files(chat));
      if (chat.draft === raw && sameFiles(verified)) {
        chat.draft = '';pendingFiles.delete(chat.id);
        if (selected() === chat) {$('prompt').value='';sizePrompt();renderFiles();}
      }
      await queueSync(true);
      if (selected() === chat) notice(native ? uiText('Step Code 已接收输入，可在运行记录中查看投递状态。','Step Code accepted the input. Open run progress to check delivery.') :
        steer ? uiText('智能体已接收本轮引导。') : uiText('追问已排队。'));
    } catch (error) {notice(error.message || '操作未完成，请重试。');}
    finally {pendingActions.delete(key);syncSend();sync();}
  }

  const findChat = id => state.chats.find(chat => chat.id === id);
  const status = reply => waiting(reply).length ? uiText('待处理') : uiText(states[reply.status] || reply.status);
  const clock = time => Number.isFinite(time) ? new Date(time).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
  const questionFor = (chat,reply) => chat.messages.find(m => m.id === reply.parentId)?.text || chat.title;
  const visibleState = reply => waiting(reply).length ? 'waiting' : reply.status;
  const kindLabel = item => uiText(labels[item.kind] || '进度');
  const stateLabel = item => item.outcome === 'allowSession' ? uiText(outcomes.allowSession,'Allowed for this session') :
    item.extensionMethod === 'confirm' && item.outcome === 'allow' ? uiText('已确认','Confirmed') :
    item.extensionMethod === 'confirm' && item.outcome === 'deny' ? uiText('已选否','Answered no') :
      uiText(outcomes[item.outcome] || states[item.status] || '');
  const stepIcon = {tool:'code',plan:'list',subtask:'layers',goal:'spark',status:'list',steer:'chat',question:'chat',approval:'task-approval'};

  function subagents(reply) {
    return (reply.subagents || []).map(agent => agent.status === 'running' && reply.status !== 'pending'
      ? {...agent,status:'closed'} : agent);
  }
  function agentIcon(agent) {
    const mark = element('span','subagent-mark');
    const shape = Number.parseInt(agent.id.slice(0,4),16) % agentIcons.length;
    mark.dataset.tone = Number.parseInt(agent.id.slice(-4),16) % 5;
    mark.append(CognixIcon(agentIcons[shape]));
    mark.setAttribute('aria-hidden','true');
    return mark;
  }
  function agentCount(agents) {
    const counts = [['running','{n} 运行中','{n} running'],['done','{n} 完成','{n} completed'],
      ['error','{n} 失败','{n} failed'],['cancelled','{n} 停止','{n} stopped'],['closed','{n} 已结束','{n} closed']];
    return counts.map(([status,zh,en]) => {
      const n = agents.filter(agent => agent.status === status).length;
      return n ? uiText(zh,en,{n}) : '';
    }).filter(Boolean).join(' · ');
  }
  function agentSignature(reply,agents) {
    return JSON.stringify([document.documentElement.lang,reply.subagentsTruncated,agents]);
  }
  function renderAgentSummary(box,reply) {
    const agents = subagents(reply);
    box.hidden = !agents.length;
    if (box.hidden) return;
    const signature = agentSignature(reply,agents);
    if (box.dataset.agents === signature) return;
    box.dataset.agents=signature;
    const summary = box.querySelector('button'), icons = box.querySelector('.run-agent-icons');
    const visible = agents.slice(0,4);
    const count = agentCount(agents);
    const label = uiText('子智能体','Subagents');
    icons.replaceChildren(...visible.map(agentIcon));
    if (agents.length > visible.length) icons.append(element('span','run-agent-overflow','+'+(agents.length-visible.length)));
    summary.querySelector('.run-agent-label').textContent=label;
    summary.querySelector('.run-agent-count').textContent=count;
    box.querySelector('[role=status]').textContent=label+' · '+count;
    summary.setAttribute('aria-label',uiText('查看子智能体运行记录','View subagent run details')+' · '+count);
  }

  function duration(milliseconds) {
    const total = Math.floor(Math.max(0,milliseconds)/1000), minutes = Math.floor(total/60);
    const seconds = total%60;
    if (minutes >= 60) return uiText('{h} 小时 {m} 分','{h}h {m}m',{h:Math.floor(minutes/60),m:minutes%60});
    return minutes ? uiText('{m} 分 {s} 秒','{m}m {s}s',{m:minutes,s:seconds}) : uiText('{s} 秒','{s}s',{s:seconds});
  }
  function tickElapsed() {
    const live = document.querySelectorAll('.task-elapsed[data-start]');
    for (const node of live) node.textContent = duration(Date.now()-Number(node.dataset.start));
    if (live.length && !elapsedTimer) elapsedTimer = setInterval(tickElapsed,1000);
    else if (!live.length && elapsedTimer) {clearInterval(elapsedTimer);elapsedTimer=null;}
  }
  function elapsed(node,reply) {
    const live = reply.status === 'pending' && Number.isFinite(reply.startedAt);
    const finished = Number.isFinite(reply.startedAt) && Number.isFinite(reply.finishedAt);
    node.hidden = !live && !finished;
    if (live) node.dataset.start=reply.startedAt;
    else delete node.dataset.start;
    if (live || finished) node.textContent=duration((live ? Date.now() : reply.finishedAt)-reply.startedAt);
  }
  function statePill() {
    const badge = element('span','task-pill');
    badge.setAttribute('role','status');
    return badge;
  }
  function setState(badge,reply) {
    badge.parentElement.dataset.state = visibleState(reply);
    const text = status(reply);
    if (badge.textContent !== text) badge.textContent = text;
  }

  function agentSummaryLink(chat,reply) {
    const agents = element('div','run-agents');
    const control = button('','run-agent-link',event => open(chat.id,reply.id,event.currentTarget,true));
    control.dataset.runRecord='agents';
    control.append(element('span','run-agent-label'),element('span','run-agent-icons'),element('span','run-agent-count'),
      CognixIcon('chevron-right'));
    const announce = element('span','sr-only');
    announce.setAttribute('role','status');
    agents.append(control,announce);
    return agents;
  }

  function stepCount(reply) {
    return uiText('{n} 个步骤','{n} steps',{n:entries(reply).length+(reply.omittedSteps || 0)});
  }

  function renderRecent(list,reply) {
    const requests = waiting(reply);
    const recent = [...entries(reply).filter(item=>!requests.includes(item)).slice(-3),...requests.slice(-3)].slice(-3);
    const signature = JSON.stringify([document.documentElement.lang,recent.map(item=>[item.id,item.title,item.kind,item.status,item.outcome])]);
    if (list.dataset.activity === signature) return;
    list.dataset.activity=signature;
    list.replaceChildren(...recent.map(item => {
      const li = element('li','run-recent-item');
      li.dataset.state=item.status;
      const text = element('span','run-recent-title',item.title || kindLabel(item));
      text.title = text.textContent;
      li.append(CognixIcon(stepIcon[item.kind] || 'list'),text,element('small','',stateLabel(item)));
      return li;
    }));
    if (!recent.length) list.append(element('li','run-recent-empty',uiText('暂无步骤记录','No steps recorded')));
  }

  function renderActivity(box,chat,reply) {
    const hasTimeline = Array.isArray(reply.timeline);
    box.hidden = !hasTimeline && !reply.subagents?.length && !reply.reviewId &&
      !window.CognixAnswerResults.hasSources(reply);
    if (box.hidden) return;
    if (!box.firstChild) {
      const header = element('div','run-activity-head');
      const fold = element('details','run-fold');
      const opener = element('summary','run-fold-toggle');
      opener.append(CognixIcon('chevron-right'),statePill(),element('span','run-step-count'),element('span','task-elapsed'));
      fold.open = expandedRuns.has(reply.id);
      const recent = element('ul','run-recent');
      fold.append(opener,recent);
      fold.addEventListener('toggle',() => {
        if (!fold.isConnected) return;
        if (fold.open) expandedRuns.add(reply.id);
        else expandedRuns.delete(reply.id);
      });
      const record = button(uiText('运行记录'),'run-record',event => open(chat.id,reply.id,event.currentTarget));
      record.dataset.runRecord='';
      const summary = button('','run-summary-trigger',event => {
        if (summaryRun?.replyId === reply.id && summaryRun.chatId === chat.id) closeSummary();
        else openSummary(chat,reply,event.currentTarget);
      });
      summary.setAttribute('aria-controls','runSummary');
      summary.append(CognixIcon('panel'),element('span'));
      const controls = element('div','run-activity-actions');
      controls.append(record,summary);
      header.append(fold,controls);box.append(header,agentSummaryLink(chat,reply));
    }
    renderAgentSummary(box.querySelector('.run-agents'),reply);
    const record = box.querySelector('.run-record'), summary = box.querySelector('.run-summary-trigger');
    record.hidden = !hasTimeline;
    record.textContent=uiText('运行记录');
    summary.lastElementChild.textContent=uiText('摘要','Summary');
    summary.setAttribute('aria-label',uiText('运行摘要','Run summary'));
    summary.setAttribute('aria-expanded',String(summaryRun?.replyId === reply.id && summaryRun.chatId === chat.id));
    box.querySelector('.run-fold').hidden = !hasTimeline;
    const opener = box.querySelector('summary');
    const badge = opener.querySelector('.task-pill');
    setState(badge,reply);
    const count = stepCount(reply);
    opener.querySelector('.run-step-count').textContent=count;
    opener.setAttribute('aria-label',[uiText('运行步骤','Run steps'),status(reply),count].filter(Boolean).join(' · '));
    elapsed(opener.querySelector('.task-elapsed'),reply);
    renderRecent(box.querySelector('.run-recent'),reply);
  }

  function renderChanges(box,chat,reply) {
    if (!reply.reviewId) {box.replaceChildren();delete box.dataset.review;return;}
    const key = JSON.stringify([reply.reviewId,document.documentElement.lang,chat.cwd,chat.projectId]);
    if (box.dataset.review === key) return;
    box.dataset.review = key;
    const group = element('section','message-review');
    const heading = element('div','message-review-head');
    const title = element('h3','',uiText('代码变更','Code changes'));
    const review = button(uiText('审阅本轮改动','Review turn changes'),'message-review-open',
      () => window.CognixWorkspace.open('review',reply.reviewId));
    heading.append(title,review);
    const files = element('ul','message-review-files');
    const note = element('p','message-review-note');
    files.hidden = note.hidden = true;
    group.append(heading,files,note);
    box.replaceChildren(group);
    window.CognixAnswerResults.deferPreview(group,async () => {
      let preview = changeSummaries.get(reply);
      if (preview?.key !== key) {
        const context = {chatId:chat.id,cwd:chat.cwd || '',projectId:chat.projectId || null};
        preview = {key,request:api.workbench.review(context,{type:'summary',runId:reply.reviewId})};
        changeSummaries.set(reply,preview);
      }
      try {
        const result = await preview.request;
        if (!group.isConnected) return;
        const count = result.files.length;
        title.textContent = count ? uiText('代码变更 · {n} 个文件','Code changes · {n} files',{n:count}) :
          uiText('轮次审阅','Turn review');
        files.hidden = !count;
        for (const data of result.files.slice(0,3)) {
          const name = element('span','message-review-path',data.path);
          name.title = data.path;
          const file = element('li');
          file.append(CognixIcon('file'),name);
          if (!data.reported) file.append(element('small','',uiText('来源未确认','Unconfirmed')));
          files.append(file);
        }
        const more = count > 3 ? uiText('另有 {n} 个文件','{n} more files',{n:count-3}) : '';
        note.textContent = [more,result.limited && uiText('记录有限','Partial record')].filter(Boolean).join(' · ');
        note.hidden = !note.textContent;
      } catch {
        if (changeSummaries.get(reply) === preview) changeSummaries.delete(reply);
      }
    });
  }

  function summaryTrigger(replyId) {
    return $('message-'+replyId)?.querySelector('.run-summary-trigger');
  }

  function closeSummary(restore = true) {
    if (!summaryRun) return;
    const trigger = summaryTrigger(summaryRun.replyId);
    const chatId = summaryRun.chatId;
    const position = restore && CognixThreadView.capture();
    summaryRun = null;
    summaryPanel.hidden = true;
    summaryPanel.replaceChildren();
    trigger?.setAttribute('aria-expanded','false');
    if (restore) {
      CognixThreadView.restore(chatId,position);
      (trigger || $('thread')).focus();
    }
  }

  function openSummary(chat,reply,trigger) {
    const position = CognixThreadView.capture();
    closeSummary(false);
    const heading = element('h3','','');
    heading.id = 'runSummaryHeading';
    const close = iconButton('x',uiText('关闭运行摘要','Close run summary'),'icon-btn run-summary-close',() => closeSummary());
    const head = element('div','run-summary-head');
    head.append(heading,close);
    const meta = element('div','run-summary-meta');
    const badge = statePill(), time = element('span','task-elapsed'), count = element('span','run-step-count');
    meta.append(badge,count,time);
    const stepSection = element('section','run-summary-section');
    const stepHeading = element('h4');
    const recent = element('ul','run-recent');
    const record = button('','run-record',event => open(chat.id,reply.id,event.currentTarget));
    record.dataset.runRecord='';
    const review = button(uiText('查看代码变更','View code changes'),'run-record',
      () => window.CognixWorkspace.open('review',summaryRun?.reviewId));
    stepSection.append(stepHeading,recent,record);
    const agents = agentSummaryLink(chat,reply);
    agents.classList.add('run-summary-section');
    const sources = element('section','run-summary-section run-summary-sources');
    summaryPanel.append(head,meta,stepSection,review,agents,sources);
    summaryRun = {chatId:chat.id,replyId:reply.id,heading,badge,time,count,stepHeading,stepSection,recent,record,review,agents,sources};
    summaryPanel.hidden = false;
    trigger.setAttribute('aria-expanded','true');
    drawSummary();
    CognixThreadView.restore(chat.id,position);
    close.focus({preventScroll:true});
  }

  function drawSummary() {
    if (!summaryRun) return;
    const chat = selected();
    const reply = chat?.id === summaryRun.chatId && conversationPath(chat).find(m => m.id === summaryRun.replyId);
    if (!reply) {closeSummary(false);return;}
    const {heading,badge,time,count,stepHeading,stepSection,recent,record,review,agents,sources} = summaryRun;
    heading.textContent = uiText('运行摘要','Run summary');
    badge.hidden = !reply.status;
    setState(badge,reply);
    elapsed(time,reply);
    count.hidden = !Array.isArray(reply.timeline);
    count.textContent=stepCount(reply);
    stepSection.hidden = !Array.isArray(reply.timeline);
    stepHeading.textContent=uiText('最近步骤','Recent steps');
    record.textContent=uiText('查看运行记录','View run record');
    summaryRun.reviewId = reply.reviewId;
    review.hidden = !reply.reviewId;
    renderRecent(recent,reply);
    renderAgentSummary(agents,reply);
    window.CognixAnswerResults.renderSummarySources(sources,reply);
  }
  function collect() {
    const found = [];
    for (const chat of state.chats) for (const reply of chat.messages) {
      if (!reply.inherited && Array.isArray(reply.timeline)) found.push({chat,reply});
    }
    const priority = m => waiting(m).length ? 3 : m.status === 'pending' ? 2 : m.queuedFollowup || m.queuedSteer ? 1 : 0;
    return found.sort((a,b) => priority(b.reply)-priority(a.reply) || b.reply.startedAt-a.reply.startedAt);
  }

  function open(chatId,replyId,trigger = document.activeElement,showAgents = false,stepId) {
    goalFor=null;
    detail = chatId && replyId ? {chatId,replyId} : null;
    lastList = null;layout = null;
    const dialog = $('taskDialog');
    if (!dialog.open) {
      listReturn = null;
      returnFocus={trigger,replyId};
      dialog.showModal();
    }
    dialog.scrollTop=0;
    draw();
    const first = layout?.records.get(stepId)?.row.querySelector('.task-step-head') ||
      layout?.steps.querySelector('.task-step[data-state=waiting] .task-step-head');
    const heading = showAgents && layout?.agentHeading;
    (heading || first || (detail ? $('closeTasks') : selectedFilter())).focus();
  }
  const selectedFilter = () => $('taskBody').querySelector('.task-filter[aria-pressed=true]') || $('closeTasks');
  function backToList() {
    const from = listReturn;
    listReturn=null;
    open();
    if (from) {
      const row = [...$('taskBody').querySelectorAll('[data-reply-id]')].find(node => node.dataset.replyId === from.replyId);
      $('taskDialog').scrollTop = from.offset;
      (row || selectedFilter()).focus({preventScroll:true});
    }
  }
  function sync() {
    let total = 0,needs = 0;
    for (const chat of state.chats) for (const m of chat.messages) if (m.status === 'pending') {
      total++;needs += waiting(m).length;
    }
    const count = $('taskCount');
    count.hidden = !total;count.textContent = needs ? uiText('{n} 待处理','{n} pending').replace('{n}',needs) : String(total);
    count.classList.toggle('needs-response',Boolean(needs));
    if ($('taskDialog').open) draw();
    drawSummary();
    tickElapsed();
  }

  function draw() {
    const body = $('taskBody');
    if (goalFor) return;
    const chat = detail && findChat(detail.chatId), reply = chat?.messages.find(m => m.id === detail.replyId);
    if (reply) {drawDetail(body,chat,reply);return;}
    detail=null;layout=null;$('taskTitle').textContent=uiText('任务运行');
    const rows = collect();
    const signature = JSON.stringify([document.documentElement.lang,listFilter,selected()?.id,supportsGoals(selected()),
      rows.map(({chat,reply}) => [reply.id,chat.title,status(reply),waiting(reply).length,reply.queuedFollowup?.id,reply.queuedSteer?.id])]);
    if (signature === lastList) return;
    const focused = body.contains(document.activeElement) ? document.activeElement : null;
    const dialog = $('taskDialog'), offset = dialog.scrollTop;
    lastList=signature;body.replaceChildren();
    const tools = element('div','task-toolbar');
    const bar = element('div','task-filters');
    bar.setAttribute('role','group');bar.setAttribute('aria-label',uiText('筛选运行记录','Filter runs'));
    const counts = {all:rows.length,waiting:0,running:0,finished:0};
    for (const {reply} of rows) counts[groupFor(reply)]++;
    for (const [filter,zh,en] of filters) {
      const control = button('','task-filter',() => {
        listFilter=filter;dialog.scrollTop=0;draw();
      });
      control.dataset.filter=filter;
      control.setAttribute('aria-pressed',String(filter===listFilter));
      control.append(element('span','',uiText(zh,en)),element('small','task-filter-count',String(counts[filter])));
      bar.append(control);
    }
    tools.append(bar);
    if (supportsGoals(selected())) {
      const goal = button(uiText('管理 Qwen 持续目标'),'dialog-btn',() => openGoal(selected()));
      goal.dataset.taskGoal='true';tools.append(goal);
    }
    const list = element('ul','task-center-list');
    body.append(tools,list);
    const matches = listFilter === 'all' ? rows : rows.filter(({reply}) => groupFor(reply) === listFilter);
    if (!matches.length) {
      const message = rows.length ? {
        waiting:uiText('没有待处理的请求','No requests need attention'),
        running:uiText('没有正在运行的任务','No tasks are running'),
        finished:uiText('没有已结束的任务','No runs have finished'),
      }[listFilter] : uiText('暂无运行记录','No runs yet');
      const empty = element('li','task-center-empty');
      empty.append(CognixIcon(listFilter==='waiting' ? 'check' : 'list'),element('strong','',message));
      if (!rows.length) empty.append(element('p','',uiText('开始一段对话后，可以在这里查看本机运行记录。')));
      list.append(empty);
    }
    for (const {chat,reply} of matches) {
      const row = button('','task-list-row',() => {
        listReturn={replyId:reply.id,offset:dialog.scrollTop};
        open(chat.id,reply.id);
      });
      row.dataset.replyId = reply.id;
      const requests=waiting(reply).length;
      row.dataset.state=requests ? 'waiting' : reply.status;
      const text = element('span','task-summary');
      const question = questionFor(chat,reply).slice(0,120);
      text.append(element('strong','',chat.title));
      if (question !== chat.title) text.append(element('small','',question));
      const meta = element('span','task-list-state');
      meta.dataset.state=row.dataset.state;
      const label = requests ? uiText('{n} 项待处理','{n} pending',{n:requests}) : status(reply);
      meta.append(element('span','task-pill',label));
      if (reply.queuedFollowup || reply.queuedSteer) meta.append(element('small','',uiText('已排队','Queued')));
      const context = [provider(reply.harness || chat.harness).name,clock(reply.startedAt)].filter(Boolean).join(' · ');
      text.append(element('small','task-list-context',context));
      row.append(text,meta);
      const item=element('li');item.append(row);list.append(item);
    }
    if (focused) {
      const focus = focused.dataset.replyId ? [...list.querySelectorAll('[data-reply-id]')]
        .find(row => row.dataset.replyId === focused.dataset.replyId) : focused.dataset.taskGoal ?
        tools.querySelector('[data-task-goal]') : bar.querySelector('[data-filter="'+focused.dataset.filter+'"]');
      (focus || selectedFilter()).focus({preventScroll:true});
      dialog.scrollTop=offset;
    }
  }

  function openGoal(chat) {
    goalFor=chat.id;
    const body=$('taskBody');body.replaceChildren();$('taskTitle').textContent=uiText('Qwen 持续目标');
    body.append(button(uiText('全部任务'),'library-link',() => open()),element('h3','task-question',chat.title));
    const form=element('form','task-goal');
    const action=element('select','modal-input'), objective=element('textarea','modal-input');
    const actionLabel=element('label','task-input',uiText('操作')), goalLabel=element('label','task-input',uiText('目标内容'));
    for (const [id,title] of [['set',uiText('设置或替换目标')],['',uiText('查看目标状态')],['edit',uiText('修改目标')],['pause',uiText('暂停目标')],['resume',uiText('继续目标')],['clear',uiText('清除目标')]]) {
      const option=new Option(title,id);option.disabled=!chat.messages.length && id !== 'set';action.append(option);
    }
    action.id='goalOperation';objective.id='goalObjective';objective.maxLength=8000;objective.rows=3;
    actionLabel.append(action);goalLabel.append(objective);
    const preview=element('pre','task-detail'),feedback=element('p','task-feedback');feedback.setAttribute('role','status');
    const saveCommand=element('button','dialog-btn primary',uiText('放入对话草稿'));saveCommand.type='submit';
    const command=() => ['/goal',action.value,...(goalLabel.hidden ? [] : [objective.value.trim()])].filter(Boolean).join(' ');
    const update=() => {
      goalLabel.hidden=!['set','edit'].includes(action.value);objective.required=!goalLabel.hidden;
      preview.textContent=command();feedback.textContent='';
    };
    action.onchange=objective.oninput=update;update();
    const help=uiText('目标由 Qwen Code 保存在原生会话中。先将命令放入草稿，在对话中确认并发送。');
    form.append(element('p','modal-note',help),actionLabel,goalLabel,preview,saveCommand,feedback);body.append(form);
    form.onsubmit=async event => {
      event.preventDefault();
      const c=findChat(goalFor);
      if (!c || !supportsGoals(c)) {feedback.textContent=uiText('此对话的 Qwen 连接已更改。');return;}
      if (activeIn(c.id) || reservations.has(c.id)) {feedback.textContent=uiText('请在当前轮结束后发送目标命令。');return;}
      if (c.draft || files(c).length || jobsFor(c).length) {feedback.textContent=uiText('当前对话已有草稿或附件，请先在对话中处理。');return;}
      if (/\r|\n/.test(command())) {feedback.textContent=uiText('请把目标写成一行。');return;}
      const previous=currentWorkspacePath(c).at(-1);
      if (!previous?.sessionId && !previous?.goalSessionId && (c.messages.length || action.value !== 'set')) {
        feedback.textContent=uiText('此版本没有可续接的原生会话。请回到可续接版本，或在新对话设置目标。');return;
      }
      c.draft=command();
      $('taskDialog').close();openChat(c.id);await save(true);
    };
  }

  function drawDetail(body,chat,reply) {
    if (!layout) {
      body.replaceChildren();$('taskTitle').textContent=uiText('运行记录');
      const bar = element('div','task-bar');
      const go = button(uiText('打开对话'),'library-link',() => {
        $('taskDialog').close();
        try {openProjectSource(chat.id,reply.id);} catch(error) {notice(error.message);}
      });
      const back = button(uiText('返回任务列表','Back to runs'),'library-link task-back',backToList);
      back.prepend(CognixIcon('chevron-left'));
      bar.append(back,go);
      if (supportsGoals(chat)) bar.append(button(uiText('管理 Qwen 持续目标'),'library-link',() => openGoal(chat)));
      const title = element('h3','task-question',questionFor(chat,reply).slice(0,500));
      const scope = element('p','modal-note task-scope',[provider(reply.harness || chat.harness).name,
        reply.providerName || reply.providerId,reply.model,reply.taskWorkspace,clock(reply.startedAt)].filter(Boolean).join(' · '));
      const overview = element('section','task-overview');
      const meta = element('div','task-meta'), badge = statePill();
      badge.tabIndex=-1;
      const time = element('span','task-elapsed'), count = element('span','task-state');
      const jump = button('', 'task-jump',() => layout?.steps.querySelector('.task-step[data-state=waiting] .task-step-head')?.focus());
      const resultNote = element('p','task-result-note');
      meta.append(badge,time,count,jump);
      overview.append(title,scope,meta,resultNote);
      const agentBox = element('section','task-agents');
      const agentHeading = element('h4','task-agents-heading',uiText('子智能体','Subagents'));
      agentHeading.id='taskAgentsHeading';
      agentHeading.tabIndex=-1;
      agentBox.setAttribute('aria-labelledby',agentHeading.id);
      const agentList = element('ul','task-agent-list');
      agentBox.append(agentHeading,agentList,element('p','task-agents-note'));
      const steps = element('ol','task-steps');steps.setAttribute('aria-label',uiText('运行步骤'));
      const empty = element('p','task-empty');
      const queueBox = element('section','task-queue');
      const feedback = element('p','task-feedback');feedback.setAttribute('role','status');
      body.append(bar,overview,feedback,agentBox,empty,steps,queueBox);
      layout={steps,queueBox,badge,time,count,jump,empty,feedback,resultNote,agentBox,agentHeading,agentList,records:new Map()};
    }
    const {records,steps,badge,time,count,jump,empty,queueBox,resultNote}=layout;
    const agents = subagents(reply);
    const agentKey = agentSignature(reply,agents);
    layout.agentBox.hidden = !agents.length;
    if (agents.length && layout.agentKey !== agentKey) {
      layout.agentKey=agentKey;
      layout.agentList.replaceChildren(...agents.map((agent,index) => {
        const row = element('li','task-agent');
        row.append(agentIcon(agent),element('span','task-agent-name',uiText('子智能体 {n}','Subagent {n}',{n:index+1})),
          element('small','task-agent-status',uiText(states[agent.status] || '原生状态')));
        row.dataset.state=agent.status;
        return row;
      }));
      const note = layout.agentBox.querySelector('.task-agents-note');
      note.hidden = !reply.subagentsTruncated;
      note.textContent=uiText('这里只显示保留在本轮记录中的子智能体。','Only subagents retained in this run are shown.');
    }
    const requests = waiting(reply).length;
    setState(badge,reply);elapsed(time,reply);
    count.textContent = uiText('{n} 条记录','{n} records',{n:entries(reply).length}) +
      (reply.omittedSteps ? ' · '+uiText('省略了 {n} 条早期记录','{n} earlier records omitted',{n:reply.omittedSteps}) : '');
    jump.hidden = !requests;
    jump.textContent = uiText('查看 {n} 个待处理请求','View {n} pending requests',{n:requests});
    resultNote.hidden = !reply.note || !['error','cancelled'].includes(reply.status);
    resultNote.textContent = resultNote.hidden ? '' : reply.note;
    empty.hidden = entries(reply).length > 0;
    empty.textContent = reply.status === 'pending' ? uiText('正在等待步骤…','Waiting for steps…') : uiText('本轮没有步骤记录。','No steps were recorded for this run.');
    const retained = new Set();
    for (const item of entries(reply)) {
      retained.add(item.id);
      const previous = records.get(item.id);
      const actionable = item.status === 'waiting' && reply.status === 'pending' && Boolean(item.requestId);
      const signature = JSON.stringify([document.documentElement.lang,item.status,item.outcome,item.title,item.detail,item.approval,item.questions,
        Boolean(editorValues.get(reply.id)?.has(item.requestId)),actionable]);
      if (previous?.signature === signature) continue;
      const row = drawStep(chat,reply,item);
      if (previous) {
        const focused = previous.row.contains(document.activeElement);
        const oldFold = previous.row.querySelector('details'), nextFold = row.querySelector('details');
        if (oldFold && nextFold) nextFold.open = oldFold.open || actionable && previous.row.dataset.state !== 'waiting';
        previous.row.replaceWith(row);
        if (focused) row.querySelector('.task-step-head').focus({preventScroll:true});
      } else steps.append(row);
      records.set(item.id,{row,signature});
    }
    for (const [id,old] of records) if (!retained.has(id)) {old.row.remove();records.delete(id);}
    const queueSignature = JSON.stringify([reply.status,reply.queuedFollowup?.id,queueStatus(reply,reply.queuedFollowup),
      reply.queuedSteer?.id,queueStatus(reply,reply.queuedSteer),chat.headId === reply.id,Boolean(activeIn(chat.id))]);
    if (queueSignature !== layout.queueSignature) {
      const focused = queueBox.contains(document.activeElement);
      queueBox.replaceChildren();layout.queueSignature=queueSignature;
      drawQueue(queueBox,chat,reply);
      if (focused) (queueBox.querySelector('button') || badge).focus({preventScroll:true});
    }
    tickElapsed();
  }

  function drawStep(chat,reply,item) {
    const row = element('li','task-step');
    row.dataset.kind=item.kind;row.dataset.state=item.status;
    if (item.extensionMethod) row.dataset.method=item.extensionMethod;
    const active = item.status === 'waiting' && reply.status === 'pending' && item.requestId;
    const hasBody = Boolean(active || item.detail || item.attachments?.length || item.questions?.length);
    const line = element(hasBody ? 'summary':'div','task-step-head');
    if (!hasBody) line.tabIndex = -1;
    const symbol = element('span','task-step-icon');
    symbol.append(CognixIcon(stepIcon[item.kind] || 'list'));
    const title = element('span','task-step-title');
    title.append(element('small','task-step-kind',kindLabel(item)),
      element('strong','',item.approval ? CognixApproval.requestTitle(item) : item.title || kindLabel(item)));
    const stamp = element('span','task-step-stamp');
    stamp.append(element('small','task-step-state',stateLabel(item)));
    if (Number.isFinite(item.at) && Number.isFinite(reply.startedAt)) {
      const offset = element('small','task-step-offset','+'+duration(item.at-reply.startedAt));
      offset.title = uiText('距本轮开始','Since the run started');stamp.append(offset);
    }
    line.append(symbol,title,stamp);
    if (!hasBody) {row.append(line);return row;}
    line.append(CognixIcon('chevron-right'));
    const fold = element('details','task-step-fold');
    fold.open = Boolean(active);
    const body = element('div','task-step-body');
    fold.append(line,body);row.append(fold);
    if (item.detail) {
      const output = element('pre','task-detail',item.approval ? CognixApproval.requestDetail(item) : item.detail);
      output.tabIndex=0;
      output.setAttribute('aria-label',item.requestId ? uiText('请求详情','Request details') : uiText('步骤输出','Step output'));
      body.append(output);
    }
    for (const file of item.attachments || []) body.append(button(file.name,'library-link',() => showAttachment(file,chat,true)));
    if (!active) {
      if (item.questions?.length) {
        const questions = element('ul','task-previous-questions');
        for (const q of item.questions) questions.append(element('li','',q.question || q.header));
        body.append(questions);
      }
      return row;
    }
    const runId=reply.pendingRunId, controls=element('div','task-response'), inputs=new Map();
    const prefill=editorValues.get(reply.id)?.get(item.requestId);
    const submitted=() => element('span','modal-note',uiText('已提交，等待智能体确认。'));
    if (submittedResponses.get(reply)?.has(item.requestId)) {body.append(submitted());return row;}
    const submit = async decision => {
      if (responseState(reply,item)) return;
      const answers=Object.create(null);
      if (decision === 'answer') for (const [id,field] of inputs) {
        if (!field.reportValidity()) return;
        answers[id]=field.value;
      }
      const focused = controls.contains(document.activeElement);
      controls.inert=true;
      if (focused) line.focus({preventScroll:true});
      try {
        await respond(chat.id,reply.id,runId,item.requestId,decision,answers);
        inputs.forEach(field => {field.value='';});
        if (controls.isConnected) controls.replaceChildren(submitted());
      } catch (error) {
        if (controls.isConnected && layout) layout.feedback.textContent = error.message || '答复未提交。';
      } finally {controls.inert=false;}
    };
    const actionButton=(title,decision,cls='dialog-btn') => {
      const el=button(title,cls,() => submit(decision));el.dataset.decision=decision;return el;
    };
    const actions = element('div','task-response-actions');
    if (item.kind === 'approval') {
      for (const decision of CognixApproval.approvalActions(item)) actions.append(actionButton(
        CognixApproval.decisionLabel(item,decision),decision,decision === 'allow' ? 'dialog-btn primary' : 'dialog-btn'));
      const scope = CognixApproval.sessionScope(item);
      if (scope) controls.append(element('p','modal-note',scope));
    } else if (item.kind === 'question' && item.decisions?.includes('answer')) {
      const pages = [];
      if (item.requiresPrefill && !prefill) {
        controls.append(element('p','modal-note',uiText('请在发起本轮的窗口查看并编辑原文。','Review the original text in the window that started this run.')));
      } else for (const q of item.questions || []) {
        const label = element('label','task-input',q.question || q.header);
        const options = Array.isArray(q.options) ? q.options : [];
        let field;
        if (options.length && !q.isOther && !q.isSecret) {
          field=element('select','modal-input');field.append(new Option(uiText('请选择'),''));
          for (const option of options) field.append(new Option(option.label+(option.description ? ' · '+option.description : ''),option.label));
        } else {
          field=element(q.multiline && !q.isSecret ? 'textarea' : 'input','modal-input');
          if (field.tagName === 'INPUT') field.type=q.isSecret ? 'password' : 'text';
          else field.rows=5;
          field.maxLength=item.extensionMethod ? 32000 : 8000;
          field.autocomplete='off';
          if (q.placeholder) field.placeholder=q.placeholder;
          if (prefill && Object.hasOwn(prefill,q.id)) field.value=prefill[q.id];
          if (options.length) {
            const choices=element('datalist');choices.id='choices-'+uid();field.setAttribute('list',choices.id);
            for (const option of options) choices.append(new Option(option.description || option.label,option.label));
            controls.append(choices);
          }
        }
        field.setAttribute('aria-label',q.question || q.header);
        field.required=!item.extensionMethod || item.extensionMethod === 'select';
        inputs.set(q.id,field);label.append(field);pages.push(label);controls.append(label);
      }
      if (pages.length) {
        const submitAnswer = actionButton(uiText('提交答复'),'answer','dialog-btn primary');
        actions.append(submitAnswer);
        if (pages.length > 1) {
          let page=0;
          const count = element('span','task-question-count');
          count.setAttribute('role','status');
          controls.prepend(count);
          const back = button(uiText('上一题','Previous question'),'dialog-btn',() => showPage(page-1,true));
          const next = button(uiText('下一题','Next question'),'dialog-btn primary',() => {
            if (pages[page].lastElementChild.reportValidity()) showPage(page+1,true);
          });
          actions.prepend(back,next);
          showPage(0,false);
          function showPage(index,focus) {
            page=index;
            pages.forEach((field,i) => {field.hidden = i !== index;});
            back.hidden=index === 0;next.hidden=index === pages.length-1;submitAnswer.hidden=!next.hidden;
            count.textContent=uiText('问题 {index} / {total}','Question {index} of {total}',{index:index+1,total:pages.length});
            if (focus) pages[index].lastElementChild.focus();
          }
        }
      }
    }
    if (item.kind === 'question' && item.decisions?.includes('cancel'))
      actions.prepend(actionButton(CognixApproval.decisionLabel(item,'cancel'),'cancel'));
    if (actions.childElementCount) controls.append(actions);
    body.append(controls);return row;
  }

  function drawQueue(box,chat,reply) {
    const queued=reply.queuedFollowup;
    if (reply.status === 'pending') {
      const runId=reply.pendingRunId;
      box.append(button(uiText('停止生成'),'dialog-btn',() => stopTurn(runId,reply.id)));
    }
    if (reply.queuedSteer?.mode === 'native') drawNativeInput(box,chat,reply,reply.queuedSteer,'steer');
    if (!queued) return;
    if (queued.mode === 'native') {drawNativeInput(box,chat,reply,queued,'follow_up');return;}
    box.append(element('h3','model-heading',uiText('已排队的追问')),element('p','task-queued-text',queued.text));
    const remove = () => api.queueRun({action:'remove',chatId:chat.id,replyId:reply.id,queueId:queued.id});
    const action = fn => async () => {
      box.inert=true;
      try {await fn();await queueSync(true);}
      catch (error) {if (layout) layout.feedback.textContent=error.message || '无法更新队列。';}
      finally {box.inert=false;sync();}
    };
    if (reply.status !== 'pending' && chat.headId === reply.id && !activeIn(chat.id))
      box.append(button(uiText('发送排队追问'),'dialog-btn',action(() => startQueuedTurn(chat,reply,message => {
        if (layout) layout.feedback.textContent=message;
      }))));
    if (reply.status !== 'pending') box.append(button(uiText('复制到草稿'),'dialog-btn',action(async () => {
      chat.draft = [chat.draft,queued.text].filter(Boolean).join('\n');
      if (!await save(true)) throw new Error('草稿保存失败。');
      await remove();$('taskDialog').close();openChat(chat.id);
    })));
    box.append(button(uiText('移出队列'),'dialog-btn',action(remove)));
  }

  const queueStatus=(reply,input) => input && entries(reply).find(item => item.id === 'queue:'+input.id)?.status;
  function drawNativeInput(box,chat,reply,input,mode) {
    const section=element('section','task-native-input');section.dataset.mode=mode;
    section.append(element('h3','model-heading',mode === 'steer' ? uiText('本轮引导','Turn guidance') : uiText('原生追问','Native follow-up')));
    if (input.text) section.append(element('p','task-queued-text',input.text));
    for (const file of input.attachments || []) section.append(button(file.name,'library-link',() => showAttachment(file,chat,true)));
    box.append(section);
    if (reply.status === 'pending' || activeIn(chat.id)) {
      section.append(element('p','modal-note',queueStatus(reply,input) === 'closed' || reply.status !== 'pending' ?
        uiText('本轮结束后可取回这条输入。','Restore this input after the run ends.') :
        uiText('等待 Step Code 将输入送入对话。','Waiting for Step Code to deliver this input to the conversation.')));
      return;
    }
    section.append(element('p','modal-note',uiText('未记录投递。取回草稿后可检查并发送。','No delivery was recorded. Restore the draft to review and send it.')));
    const action = name => async () => {
      if (section.inert) return;section.inert=true;
      try {
        if (!await save(true)) throw new Error(uiText('无法保存当前草稿。','The current draft could not be saved.'));
        await api.queueRun({action:name,chatId:chat.id,replyId:reply.id,mode,queueId:input.id});
        await queueSync(true);
        if (name === 'restore') {$('taskDialog').close();openChat(chat.id);}
      } catch (error) {if (layout) layout.feedback.textContent=error.message;}
      finally {section.inert=false;sync();}
    };
    section.append(button(uiText('取回草稿','Restore to draft'),'dialog-btn',action('restore')),
      button(uiText('移除','Remove'),'dialog-btn',action('remove')));
  }

  function wire() {
    const pane = $('threadPane');
    summaryPanel = element('aside','run-summary');
    summaryPanel.id = 'runSummary';
    summaryPanel.setAttribute('aria-labelledby','runSummaryHeading');
    summaryPanel.hidden = true;
    pane.append(summaryPanel);
    pane.addEventListener('keydown',event => {
      if (event.key !== 'Escape' || !summaryRun || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      event.stopPropagation();
      closeSummary();
    });
    $('openTasks').onclick=() => open();
    $('closeTasks').onclick=() => $('taskDialog').close();
    $('taskDialog').addEventListener('cancel',event => {
      if (!detail || !listReturn) return;
      event.preventDefault();backToList();
    });
    $('taskDialog').addEventListener('close',() => {
      const source=returnFocus;returnFocus=null;
      detail=null;layout=null;lastList=null;goalFor=null;listReturn=null;$('taskBody').replaceChildren();
      if (!source || document.querySelector('dialog[open]')) return;
      const current=source.trigger?.isConnected ? source.trigger :
        source.replyId && $('message-'+source.replyId)?.querySelector(source.trigger?.dataset.runRecord === 'agents'
          ? '.run-agent-link' : '.run-record');
      if (document.activeElement === document.body || $('taskDialog').contains(document.activeElement)) current?.focus({preventScroll:true});
    });
  }
  return {wire,composer,open,openGoal,sync,record,waiting,respond,responseState,supportsGoals,goalOperation,nativeFollowup,renderActivity,renderChanges,subagents};
})();
window.CognixTasks = CognixTasks;

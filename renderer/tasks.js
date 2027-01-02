'use strict';

const CognixTasks = (() => {
  const labels = {tool:'工具',plan:'计划',subtask:'子任务',goal:'持续目标',status:'进度',steer:'中途引导',approval:'审批',question:'追问'};
  const states = {pending:'运行中',waiting:'待处理',running:'进行中',reported:'原生状态',done:'已完成',error:'失败',closed:'已结束',cancelled:'已停止'};
  const outcomes = {allow:'已允许本次',deny:'已拒绝本次',allowSession:'已在本会话允许',allowRule:'已提交匹配规则',answer:'已答复',cancel:'已取消',expired:'已失效'};
  const pendingActions = new Set();
  const expandedRuns = new Set();
  const changeSummaries = new WeakMap();
  const editorValues = new Map();
  const submittedResponses = new WeakMap();
  const agentIcons = ['agent-beacon','agent-orbit','agent-signal','agent-lens','agent-sail','agent-link'];
  const {entries,waiting,status:visibleState,hasQueuedInput,recoverable,followups,readyFollowup} = CognixConversationTurn;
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
    if (decision === 'allowRule' && (!item.rule?.text || !window.confirm(
      CognixApproval.decisionLabel(item,decision)+'？\n\n'+CognixApproval.sessionScope(item)))) return false;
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
  function followupMode(reply,harness) {
    if (harness === 'stepcode' && reply.nativeQueue === undefined) return '';
    if (reply.nativeQueue && !followups(reply).length) return reply.canFollowUp ? 'native' : '';
    return reply.desktopQueue ? 'desktop' : '';
  }
  let detail, lastList, layout, listLayout, goalFor, returnFocus, elapsedTimer;
  let listFilter = 'all', listProject, listQuery = '', listReturn;
  let summaryPanel, summaryRun;
  const filters = [
    ['all','全部','All'],['waiting','待处理','Needs attention'],['running','运行中','Running'],['finished','已结束','Finished'],
  ];
  const groupFor = reply => waiting(reply).length ? 'waiting' : reply.status === 'pending' ? 'running' : 'finished';
  const supportsGoals = chat => chat?.harness === 'qwen' && availability.get('qwen')?.available &&
    CognixModelCapabilities.cliCapabilities('qwen',availability.get('qwen').version).goals;
  function goalOperation(text) {
    if (!/^\/goal(?:\s|$)/.test(text)) return null;
    const word = text.slice(5).trim().split(/\s+/,1)[0];
    return !word ? 'status' : ['set','edit','pause','resume','clear'].includes(word) ? word : 'set';
  }

  function syncRequest(reply,event) {
    if (event.type === 'request' && event.ephemeralValues && event.requiresPrefill) {
      if (!editorValues.has(reply.id)) editorValues.set(reply.id,new Map());
      editorValues.get(reply.id).set(event.requestId,event.ephemeralValues);
    } else if (event.type === 'requestResolved') {
      editorValues.get(reply.id)?.delete(event.requestId);
      submittedResponses.get(reply)?.delete(event.requestId);
    }
  }

  function requestPrefill(reply,item) {
    return editorValues.get(reply.id)?.get(item.requestId);
  }

  function clearRequests(reply) {
    editorValues.delete(reply.id);
    submittedResponses.delete(reply);
  }

  function composer(chat,current,recalled) {
    const reply = current?.reply || chat.messages.findLast(recoverable);
    queuePanel(chat,reply,current);
    const controls = $('turnControls'), focused = document.activeElement;
    controls.hidden = !reply;
    if (!reply) {
      if (controls.contains(focused)) $('prompt').focus({preventScroll:true});
      return;
    }
    const materials=files(chat);
    const mode = current && followupMode(reply,reply.harness || chat.harness);
    const canQueue = !materials.length || (mode === 'desktop' ? canQueueFiles(chat,materials) : canSendImages(chat,reply,materials));
    const text = (recalled ?? chat.draft).trim();
    const canGuide = (!materials.length || canSendImages(chat,reply,materials)) && text.length<=8000;
    const unsupported = (mode || reply.canSteer) && !((mode && canQueue) || (reply.canSteer && canGuide));
    const assistantDraft = recalled === undefined && window.CognixExtensions.activeAssistant(chat,text);
    const blocked = !current || jobsFor(chat).length || (!text && !materials.length) ||
      assistantDraft || stoppingRuns.has(current?.id) || pendingActions.has('compose:'+reply.id);
    const hint=$('controlMaterialHint');
    hint.hidden=!current || (!unsupported && !assistantDraft);
    if (current && assistantDraft) hint.textContent=uiText('助手任务已保留在草稿中。本轮结束后可确认并发送。',
      'The assistant task is saved in your draft. Review and send it when this turn finishes.');
    else if (!hint.hidden) hint.textContent=reply.controlImages ?
      uiText('本轮引导和追问可附上当前模型支持的图片。','Active-turn inputs accept supported images.') :
      uiText('当前运行只支持文字引导或追问。','This run accepts text-only guidance or follow-ups.');
    const progress = $('turnProgress');
    const count = waiting(reply).length;
    const queued = followups(reply).length;
    progress.dataset.state = visibleState(reply);
    progress.textContent = (count ? pendingLabel(count) : status(reply)) + (!count && hasQueuedInput(reply) ?
      ' · '+(current ? uiText('已排队 {n} 条','Queued · {n}',{n:queued+Number(!!reply.queuedSteer)}) : uiText('取回草稿','Restore to draft')) : '');
    progress.onclick = () => open(chat.id,reply.id,progress,false,undefined,!current);
    const follow=$('queueFollowup');
    const full = queued >= 20;
    follow.hidden = !mode;
    follow.disabled = blocked || !canQueue || full;
    follow.dataset.native=String(mode === 'native');
    follow.textContent=mode === 'native' ? uiText('原生追问','Native follow-up') : uiText('排入下一轮');
    follow.title = full ? uiText('最多可排队 20 条消息。','The queue holds up to 20 messages.') :
      mode === 'native' ? uiText('让 Step Code 在当前工作结束后开始下一轮','Start another Step Code turn after the current work finishes') :
      reply.harness==='gemini' && !reply.canSteer ? uiText('当前 Gemini CLI 连接不支持中途引导，消息将在本轮成功后发送。','This Gemini CLI connection does not support steering. The message will be sent after this turn succeeds.') :
      uiText('本轮成功后，将草稿和附件发送为一条新消息','Send the draft and attachments as a new message after this turn succeeds');
    $('steerTurn').hidden = !current || !reply.canSteer;
    $('steerTurn').disabled = blocked || !canGuide || Boolean(reply.queuedSteer) ||
      pendingActions.has('guide:'+reply.id) || (!reply.nativeQueue && full) ||
      followups(reply).some(item=>item.delivery==='sending');
    $('steerTurn').title = text.length>8000 ? uiText('引导文字最多 8000 个字符。','Guidance is limited to 8,000 characters.') :
      !reply.nativeQueue && full ? follow.title : guideHint(reply);
    follow.onclick=() => submitText(chat,current?.id,reply,false);
    $('steerTurn').onclick=() => submitText(chat,current?.id,reply,true);
    if (focused && (focused===follow || focused===$('steerTurn')) && focused.hidden) progress.focus({preventScroll:true});
  }

  function canQueueFiles(chat,materials) {
    return materials.every(f => !f.unavailable && (!f.projectContext || f.projectContext.projectId === chat.projectId)) &&
      permittedContextFiles(materials,chat).length === materials.length && deliveryFor(chat,materials).allowed;
  }
  function canSendImages(chat,reply,materials) {
    return reply.nativeQueue && reply.controlImages && materials.every(f => f.kind === 'image') && canQueueFiles(chat,materials);
  }
  function guideHint(reply,fromQueue=false) {
    if (reply.harness==='qwen') return uiText('等待 Qwen Code 在工具执行后读取，未读取时保留消息。','Wait for Qwen Code to collect this after a tool call. Uncollected messages are kept.');
    if (reply.harness==='claude') return uiText('等到工具调用时送入本轮，仍需单独批准工具。','Wait for a tool call before sending this guidance. Tool approval is separate.');
    if (reply.harness==='zcode') return uiText('等待 ZCode 在本轮接收。没有送入时保留消息。','Wait for ZCode to collect this within the active turn. Uncollected messages are kept.');
    if (reply.harness==='deepseek') return uiText('将文字送入 DeepSeek 当前任务，等待本轮读取确认。','Send text to the active DeepSeek task and wait for it to be read within this turn.');
    if (reply.harness==='antigravity') return uiText('等待 Antigravity 在生成时接收，问答和审批仍需单独处理。','Wait for Antigravity to accept guidance during generation. Answer questions and handle approvals separately.');
    if (fromQueue) return uiText('改为本轮引导，不再作为下一轮发送','Guide this turn instead of sending a separate follow-up');
    return uiText('将输入框中的文字发送给正在运行的智能体');
  }
  async function submitText(chat,runId,reply,steer) {
    if (selected() !== chat) return;
    acceptPromptHistory(chat);
    const raw=chat.draft, text=raw.trim(), materials=files(chat).slice();
    const mode = followupMode(reply,reply.harness || chat.harness);
    const native = steer ? reply.nativeQueue : mode === 'native';
    const supported = steer ? reply.canSteer : mode;
    const allowedFiles = () => !materials.length || (!steer && mode === 'desktop' ?
      canQueueFiles(chat,materials) : canSendImages(chat,reply,materials));
    if (!runId || !supported || activeIn(chat.id)?.reply.id !== reply.id || (!text && !materials.length) ||
        stoppingRuns.has(runId) || jobsFor(chat).length || window.CognixExtensions.activeAssistant(chat,text) || !allowedFiles()) return;
    const direct = steer && !native;
    const key = (direct ? 'guide:' : 'compose:')+reply.id;
    if (pendingActions.has(key)) return;
    pendingActions.add(key);syncSend();
    try {
      const sameFiles=verified => CognixStateSync.equal(CognixStateSync.asReferences(materials,verified),
        CognixStateSync.asReferences(files(chat),verified));
      // Commit the draft and reply ID before the host can reserve this input.
      if (!await save(true)) throw new Error(uiText('未能保存当前轮次。','The current turn could not be saved.'));
      const hashes=await CognixStateSync.acknowledgedDraftImages(materials,files(chat));
      if (activeIn(chat.id)?.reply.id !== reply.id || chat.draft !== raw || !sameFiles(hashes) ||
          (!steer && mode !== followupMode(reply,reply.harness || chat.harness)) || stoppingRuns.has(runId) || !allowedFiles()) {
        throw new Error(uiText('当前轮次或草稿已更改，请检查后重试。','The turn or draft changed. Review it and try again.'));
      }
      if (direct) await api.queueRun({chatId:chat.id,replyId:reply.id,action:'steerDraft',runId,draft:raw});
      else if (native) await api.controlRun(runId,{type:steer ? 'steer':'follow_up',replyId:reply.id,text,images:files(chat)});
      else await api.queueRun({chatId:chat.id,replyId:reply.id,action:'add',text,draft:{text:raw,files:files(chat)}});
      const verified=native && await CognixStateSync.acknowledgedDraftImages(materials,files(chat));
      if (native && chat.draft === raw && sameFiles(verified)) {
        chat.draft = '';pendingFiles.delete(chat.id);
        if (selected() === chat) {$('prompt').value='';renderFiles();}
      }
      await queueSync(true);
      if (selected() === chat) {
        if (steer) notice(uiText('智能体已接收本轮引导。','The agent accepted this guidance.'),{tone:'success'});
        else $('announcer').textContent=uiText('消息已排队，共 {n} 条。','Messages queued · {n}',{n:followups(reply).length});
      }
    } catch (error) {
      if (direct) await queueSync(true);
      if (selected() === chat) notice(error.message || uiText('操作未完成，请检查待发消息。','Check your pending messages.'));
    }
    finally {pendingActions.delete(key);syncSend();sync();}
  }

  const findChat = id => state.chats.find(chat => chat.id === id);
  const status = reply => uiText(states[visibleState(reply)] || reply.status);
  const pendingLabel = count => uiText('{n} 项待处理','{n} pending',{n:count});
  const clock = time => Number.isFinite(time) ? new Date(time).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
  function questionFor(chat,reply) {
    const source = window.displayOrigin?.(reply);
    return (source?.chat || chat).messages.find(m => m.id === (source?.message || reply).parentId)?.text || chat.title;
  }
  const kindLabel = item => uiText(labels[item.kind] || '进度');
  const stateLabel = item => item.outcome === 'allowRule' ? uiText(outcomes.allowRule,'Matching rule submitted') :
    item.outcome === 'allowSession' ? uiText(outcomes.allowSession,'Allowed for this session') :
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

  function renderRecent(list,reply,showAll = false) {
    const requests = waiting(reply);
    const recent = showAll ? entries(reply) :
      [...entries(reply).filter(item=>!requests.includes(item)).slice(-3),...requests.slice(-3)].slice(-3);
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
    const hasDuration = Number.isFinite(reply.startedAt) &&
      (reply.status === 'pending' || Number.isFinite(reply.finishedAt));
    const hasSummary = hasTimeline || reply.subagents?.length || reply.reviewId ||
      window.CognixAnswerResults.hasSources(reply);
    box.hidden = !hasDuration && !hasSummary;
    if (box.hidden) return;
    if (!box.firstChild) {
      const fold = element('details','run-fold');
      const opener = element('summary','run-fold-toggle');
      const hint = element('span','run-fold-hint');
      const timing = element('span','run-fold-time');
      timing.append(element('span','run-fold-time-label'),element('span','task-elapsed'));
      opener.append(hint,timing,CognixIcon('chevron-right'));
      const runKey = JSON.stringify([chat.id,reply.id]);
      fold.open = expandedRuns.has(runKey);
      const recent = element('ul','run-recent');
      function syncExpansion() {
        if (!fold.isConnected) return;
        if (fold.open) {
          expandedRuns.add(runKey);
          renderRecent(recent,reply.inherited ? reply : chat.messages.find(message => message.id === reply.id) || reply,true);
        } else expandedRuns.delete(runKey);
      }
      // The native toggle event can arrive after a transcript redraw has
      // detached this row. Save the click (including keyboard activation) now.
      opener.addEventListener('click',event => {
        event.preventDefault();
        fold.open = !fold.open;
        syncExpansion();
      });
      fold.addEventListener('toggle',syncExpansion);
      const record = button('','run-record',event => open(chat.id,reply.id,event.currentTarget));
      record.dataset.runRecord='';
      record.append(CognixIcon('history'),element('span'));
      const summary = button('','run-summary-trigger',event => {
        if (summaryRun?.replyId === reply.id && summaryRun.chatId === chat.id) closeSummary();
        else openSummary(chat,reply,event.currentTarget);
      });
      summary.setAttribute('aria-controls','runSummary');
      summary.append(CognixIcon('panel'),element('span'));
      const controls = element('div','run-activity-actions');
      controls.append(record,summary);
      const meta = element('div','run-step-info');
      meta.append(statePill(),element('span','run-step-count'));
      const header = element('div','run-activity-head');
      header.append(meta,controls);
      const body = element('div','run-activity-detail');
      body.append(header,recent,agentSummaryLink(chat,reply));
      fold.append(opener,body);
      box.append(fold);
    }
    const fold = box.firstElementChild, opener = fold.querySelector('summary');
    const hint = opener.querySelector('.run-fold-hint');
    hint.hidden = reply.status === 'done' && hasDuration;
    hint.textContent = reply.status === 'done' ? uiText('运行过程','Run activity') : status(reply);
    opener.dataset.state = visibleState(reply);
    opener.querySelector('.run-fold-time-label').textContent = uiText('用时','Worked for');
    opener.querySelector('.run-fold-time').hidden = !hasDuration;
    elapsed(opener.querySelector('.task-elapsed'),reply);

    renderAgentSummary(box.querySelector('.run-agents'),reply);
    const record = box.querySelector('.run-record'), summary = box.querySelector('.run-summary-trigger');
    record.hidden = !hasTimeline;
    summary.hidden = !hasSummary;
    record.lastElementChild.textContent=uiText('运行记录');
    summary.lastElementChild.textContent=uiText('摘要','Summary');
    summary.setAttribute('aria-label',uiText('运行摘要','Run summary'));
    summary.setAttribute('aria-expanded',String(summaryRun?.replyId === reply.id && summaryRun.chatId === chat.id));
    const badge = box.querySelector('.task-pill');
    setState(badge,reply);
    box.querySelector('.run-step-count').textContent=hasTimeline ? stepCount(reply) : '';
    if (fold.open) renderRecent(box.querySelector('.run-recent'),reply,true);
  }

  function changeSummary(chat,reply) {
    const source = window.displayOrigin?.(reply);
    if (source) {chat = source.chat;reply = source.message;}
    const context = {chatId:chat.id,cwd:chat.cwd || '',projectId:chat.projectId || null};
    const key = JSON.stringify([context,reply.reviewId]);
    let preview = changeSummaries.get(reply);
    if (preview?.key !== key) {
      const request = api.workbench.review(context,{type:'summary',runId:reply.reviewId});
      preview = {key,request};
      changeSummaries.set(reply,preview);
      request.catch(()=>{if (changeSummaries.get(reply) === preview) changeSummaries.delete(reply);});
    }
    return preview.request;
  }

  function renderChanges(box,chat,reply) {
    if (!reply.reviewId) {box.replaceChildren();delete box.dataset.review;return;}
    const key = JSON.stringify([reply.reviewId,document.documentElement.lang,chat.cwd,chat.projectId]);
    if (box.dataset.review === key) return;
    box.dataset.review = key;
    const group = element('section','message-review');
    const heading = element('div','message-review-head');
    const title = element('h3','',uiText('文件变更','File changes'));
    const review = button(uiText('审阅本轮改动','Review turn changes'),'message-review-open',
      () => window.CognixWorkspace.open('review',reply.reviewId));
    review.title=uiText('查看差异、批注和文件撤销检查','Review changes, comments and undo eligibility');
    heading.append(title,review);
    const files = element('ul','message-review-files');
    const note = element('p','message-review-note');
    files.hidden = note.hidden = true;
    group.append(heading,files,note);
    box.replaceChildren(group);
    window.CognixAnswerResults.deferPreview(group,async () => {
      try {
        const result = await changeSummary(chat,reply);
        if (!group.isConnected) return;
        const count = result.files.length;
        title.textContent = count ? uiText('文件变更 · {n} 个文件','File changes · {n} files',{n:count}) :
          uiText('轮次审阅','Turn review');
        files.hidden = !count;
        for (const [index,data] of result.files.slice(0,3).entries()) {
          const name = data.linked ? CognixAnswerResults.changeLink(chat,reply,data,index) :
            element('span','message-review-path',data.path);
          if (!data.linked) name.title = data.path;
          const file = element('li');
          if (data.linked) name.prepend(CognixIcon('file'));
          else file.append(CognixIcon('file'));
          file.append(name);
          if (!data.reported) file.append(element('small','',uiText('本轮检测到','Detected this turn')));
          files.append(file);
        }
        CognixAnswerResults.restoreFileFocus(files);
        const more = count > 3 ? uiText('另有 {n} 个文件','{n} more files',{n:count-3}) : '';
        note.textContent = [more,result.limited && uiText('记录有限','Partial record')].filter(Boolean).join(' · ');
        note.hidden = !note.textContent;
      } catch { /* The review link stays available for a retry. */ }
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
    summaryRun = {chatId:chat.id,replyId:reply.id,sourceReply:reply,heading,badge,time,count,stepHeading,stepSection,recent,record,review,agents,sources};
    summaryPanel.hidden = false;
    trigger.setAttribute('aria-expanded','true');
    drawSummary();
    CognixThreadView.restore(chat.id,position);
    close.focus({preventScroll:true});
  }

  function drawSummary() {
    if (!summaryRun) return;
    const chat = selected();
    const reply = chat?.id === summaryRun.chatId && displayConversationPath(chat).find(m => m.id === summaryRun.replyId);
    if (!reply || displayOrigin(reply)?.chat.id !== displayOrigin(summaryRun.sourceReply)?.chat.id) {
      closeSummary(false);return;
    }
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
    // Source links are bound to the rendered object, not a freshly rebuilt projection.
    window.CognixAnswerResults.renderSummarySources(sources,reply.inherited ? summaryRun.sourceReply : reply);
  }
  function collect() {
    const found = [];
    for (const chat of state.chats) for (const reply of chat.messages) {
      if (!reply.inherited && Array.isArray(reply.timeline)) found.push({chat,reply});
    }
    const priority = m => waiting(m).length ? 3 : m.status === 'pending' ? 2 : hasQueuedInput(m) ? 1 : 0;
    return found.sort((a,b) => priority(b.reply)-priority(a.reply) || b.reply.startedAt-a.reply.startedAt);
  }

  function open(chatId,replyId,trigger = document.activeElement,showAgents = false,stepId,restoreInput=false,fromSearch=false) {
    goalFor=null;
    detail = chatId && replyId ? {chatId,replyId} : null;
    lastList = null;layout = null;listLayout = null;
    const dialog = $('taskDialog');
    if (!dialog.open) {
      listReturn = null;
      returnFocus={trigger,replyId};
      dialog.showModal();
    }
    dialog.scrollTop=0;
    draw();
    const match = layout?.records.get(stepId)?.row;
    const fold = match?.querySelector('details');
    if (fromSearch && fold) fold.open = true;
    if (fromSearch && match) match.dataset.searchTarget = '';
    const first = match?.querySelector('.task-step-head') || layout?.steps.querySelector('.task-step[data-state=waiting] .task-step-head');
    const heading = showAgents && layout?.agentHeading;
    (heading || first || (restoreInput && layout?.queueBox.querySelector('[data-restore-input]')) ||
      (detail ? $('closeTasks') : selectedFilter())).focus();
    if (fromSearch && first) first.scrollIntoView({block:'center',inline:'nearest'});
  }
  const selectedFilter = () => $('taskBody').querySelector('.task-filter[aria-pressed=true]') || $('closeTasks');
  function backToList() {
    const from = listReturn;
    listReturn=null;
    open();
    if (from) {
      const row = [...$('taskBody').querySelectorAll('[data-reply-id]')]
        .find(node => node.dataset.replyId === from.replyId && node.dataset.chatId === from.chatId);
      $('taskDialog').scrollTop = from.offset;
      (row || (listQuery.trim() && listLayout?.input) || selectedFilter()).focus({preventScroll:true});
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
    const tools = $('toggleSidebarTools');
    tools.toggleAttribute('data-needs-response',Boolean(needs));
    if (needs) tools.setAttribute('aria-description',count.textContent);
    else tools.removeAttribute('aria-description');
    if ($('taskDialog').open) draw();
    drawSummary();
    tickElapsed();
  }

  function draw() {
    const body = $('taskBody');
    if (goalFor) return;
    const chat = detail && findChat(detail.chatId);
    const reply = chat && (displayConversationPath(chat).find(m => m.id === detail.replyId) ||
      chat.messages.find(m => m.id === detail.replyId));
    if (reply && (!reply.inherited || displayOrigin(reply))) {drawDetail(body,chat,reply);return;}
    detail=null;layout=null;$('taskTitle').textContent=uiText('任务运行');
    const surfaceKey = JSON.stringify([document.documentElement.lang,supportsGoals(selected()),state.projectCatalog.projects.map(({id,name})=>[id,name])]);
    if (listLayout?.key !== surfaceKey) mountList(body,surfaceKey);
    const {bar,list,feedback,input} = listLayout;
    const rows = collect().filter(({chat}) => listProject === undefined || (chat.projectId ?? null) === listProject);
    const query = listQuery.trim();
    const found = rows.flatMap(({chat,reply}) => {
      const match = query ? runMatch(chat,reply,query) : null;
      return !query || match ? [{chat,reply,match}] : [];
    });
    const counts = {all:found.length,waiting:0,running:0,finished:0};
    for (const {reply} of found) counts[groupFor(reply)]++;
    for (const control of bar.children) {
      const key = control.dataset.filter;
      control.setAttribute('aria-pressed',String(key === listFilter));
      control.lastElementChild.textContent = counts[key];
    }
    const matches = listFilter === 'all' ? found : found.filter(({reply}) => groupFor(reply) === listFilter);
    const signature = JSON.stringify([listProject,listFilter,query,rows.length,matches.map(({chat,reply,match}) =>
      [chat.id,reply.id,chat.title,questionFor(chat,reply).slice(0,120),status(reply),waiting(reply).length,
        followups(reply).length,reply.queuedSteer?.id,provider(reply.harness || chat.harness).name,clock(reply.startedAt),match])]);
    if (signature === lastList) return;
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const dialog = $('taskDialog'), offset = dialog.scrollTop;
    lastList=signature;list.replaceChildren();
    feedback.textContent = query ? uiText('{n} 条匹配运行','{n} matching runs',{n:matches.length}) : '';
    if (!matches.length) {
      const message = query || listProject !== undefined ? uiText('此范围内没有匹配的运行记录。','No matching runs in this scope.') : rows.length ? {
        waiting:uiText('没有待处理的请求','No requests need attention'),
        running:uiText('没有正在运行的任务','No tasks are running'),
        finished:uiText('没有已结束的任务','No runs have finished'),
      }[listFilter] : uiText('暂无运行记录','No runs yet');
      const empty = element('li','task-center-empty');
      empty.append(CognixIcon(listFilter==='waiting' ? 'check' : 'list'),element('strong','',message));
      if (!rows.length && !query && listProject === undefined) empty.append(element('p','',uiText('开始一段对话后，可以在这里查看本机运行记录。')));
      list.append(empty);
    }
    for (const {chat,reply,match} of matches) {
      const row = button('','task-list-row',() => {
        listReturn={chatId:chat.id,replyId:reply.id,offset:dialog.scrollTop};
        open(chat.id,reply.id,undefined,false,match?.stepId,false,Boolean(match?.stepId));
      });
      row.dataset.chatId=chat.id;row.dataset.replyId=reply.id;
      const requests=waiting(reply).length;
      row.dataset.state=requests ? 'waiting' : reply.status;
      const text = element('span','task-summary');
      const question = questionFor(chat,reply).slice(0,120);
      text.append(element('strong','',chat.title));
      if (question !== chat.title) text.append(element('small','',question));
      const meta = element('span','task-list-state');
      meta.dataset.state=row.dataset.state;
      const label = requests ? pendingLabel(requests) : status(reply);
      meta.append(element('span','task-pill',label));
      if (hasQueuedInput(reply)) meta.append(element('small','',recoverable(reply) ? uiText('可取回草稿','Draft available') : uiText('已排队','Queued')));
      const context = [projectFor(chat)?.name,provider(reply.harness || chat.harness).name,clock(reply.startedAt)].filter(Boolean).join(' · ');
      text.append(element('small','task-list-context',context));
      if (match) {
        const preview = element('span','task-search-hit');
        preview.append(match.label+' · ');
        CognixChatSearch.snippet(preview,match.text,match.offset,match.length);
        text.append(preview);
      }
      row.append(text,meta);
      const item=element('li');item.append(row);list.append(item);
    }
    if (focused) {
      const next = [...list.querySelectorAll('.task-list-row')].find(row => row.dataset.replyId === focused.dataset.replyId && row.dataset.chatId === focused.dataset.chatId);
      (next || (query ? input : selectedFilter())).focus({preventScroll:true});
      dialog.scrollTop=offset;
    }
  }

  function runMatch(chat,reply,query) {
    const locate = (values,label,stepId) => {
      for (const text of values) {
        if (!text) continue;
        const hit = CognixChatSearch.occurrences(text,query).next().value;
        if (hit) {
          const start = Math.max(0,hit.offset-37), end = hit.offset+hit.length+37;
          return {text:text.slice(start,end),label,stepId,offset:hit.offset-start,length:hit.length};
        }
      }
    };
    for (const item of entries(reply)) {
      const values = item.approval ? [CognixApproval.requestTitle(item),CognixApproval.requestDetail(item)] :
        [item.title,item.detail,...(item.questions || []).map(q => q.question || q.header)];
      const hit = locate(values,kindLabel(item),item.id);
      if (hit) return hit;
    }
    return locate([chat.title,questionFor(chat,reply),projectFor(chat)?.name,provider(reply.harness || chat.harness).name,
      reply.providerName || reply.providerId,reply.model],uiText('运行信息','Run information'));
  }

  function mountList(body,key) {
    const dialog = $('taskDialog');
    const active = listLayout?.input === document.activeElement;
    lastList=null;body.replaceChildren();
    const search = element('div','task-search');
    search.setAttribute('role','search');search.setAttribute('aria-label',uiText('搜索运行记录','Search run records'));
    const searchLabel = element('label','task-search-field',uiText('搜索运行记录','Search run records'));
    const field = element('div','collection-search');
    const input = element('input','modal-input');input.type='search';input.id='taskSearchInput';input.maxLength=256;
    input.placeholder=uiText('运行标题、步骤或输出','Run title, step or output');input.value=listQuery;
    field.append(CognixIcon('search'),input);searchLabel.append(field);
    const project = CognixHistory.projectScopeControl(listProject);
    listProject=project.value();
    const projectLabel = element('label','task-search-field',uiText('项目范围','Project scope'));
    projectLabel.append(project.select);search.append(searchLabel,projectLabel);
    const feedback = element('div','task-search-status');feedback.setAttribute('role','status');
    const tools = element('div','task-toolbar');
    const bar = element('div','task-filters');
    bar.setAttribute('role','group');bar.setAttribute('aria-label',uiText('筛选运行记录','Filter runs'));
    for (const [filter,zh,en] of filters) {
      const control = button('','task-filter',() => {
        listFilter=filter;dialog.scrollTop=0;draw();
      });
      control.dataset.filter=filter;
      control.setAttribute('aria-pressed',String(filter===listFilter));
      control.append(element('span','',uiText(zh,en)),element('small','task-filter-count'));
      bar.append(control);
    }
    tools.append(bar);
    if (supportsGoals(selected())) {
      const goal = button(uiText('管理 Qwen 持续目标'),'dialog-btn',() => openGoal(selected()));
      goal.dataset.taskGoal='true';tools.append(goal);
    }
    const list = element('ul','task-center-list');
    body.append(search,tools,feedback,list);
    listLayout={key,bar,list,input,feedback};
    if (active) input.focus({preventScroll:true});
    project.select.onchange=() => {listProject=project.value();draw();};
    function searchNow() {listQuery=input.value;draw();}
    input.addEventListener('input',event => {if (!event.isComposing) searchNow();});
    input.addEventListener('compositionend',searchNow);
    input.addEventListener('keydown',event => {
      if (event.isComposing || !['ArrowDown','Enter'].includes(event.key)) return;
      const first=list.querySelector('.task-list-row');
      if (!first) return;
      event.preventDefault();
      if (event.key === 'Enter') first.click();
      else first.focus();
    });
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
        if (reply.inherited) {
          CognixThreadView.focusRow(reply.id,{sourceChat:chat.id,center:true});
          return;
        }
        try {openProjectSource(chat.id,reply.id);} catch(error) {notice(error.message);}
      });
      const back = button(uiText('返回任务列表','Back to runs'),'library-link task-back',backToList);
      back.prepend(CognixIcon('chevron-left'));
      bar.append(back,go);
      if (!reply.inherited && supportsGoals(chat)) bar.append(button(uiText('管理 Qwen 持续目标'),'library-link',() => openGoal(chat)));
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
      const actionable = !reply.inherited && item.status === 'waiting' && reply.status === 'pending' && Boolean(item.requestId);
      const signature = JSON.stringify([document.documentElement.lang,item.status,item.outcome,item.title,item.detail,item.approval,item.questions,
        Boolean(editorValues.get(reply.id)?.has(item.requestId)),actionable]);
      if (previous?.signature === signature) continue;
      const row = drawStep(chat,reply,item);
      if (previous) {
        const focused = previous.row.contains(document.activeElement);
        const oldFold = previous.row.querySelector('details'), nextFold = row.querySelector('details');
        if (oldFold && nextFold) nextFold.open = oldFold.open || actionable && previous.row.dataset.state !== 'waiting';
        if (previous.row.hasAttribute('data-search-target')) row.dataset.searchTarget='';
        previous.row.replaceWith(row);
        if (focused) row.querySelector('.task-step-head').focus({preventScroll:true});
      } else steps.append(row);
      records.set(item.id,{row,signature});
    }
    for (const [id,old] of records) if (!retained.has(id)) {old.row.remove();records.delete(id);}
    const queueSignature = queueKey(chat,reply,activeIn(chat.id))+JSON.stringify(queuedItems(reply).map(item=>item.text));
    if (queueSignature !== layout.queueSignature) {
      const focused = queueBox.contains(document.activeElement);
      queueBox.replaceChildren();layout.queueSignature=queueSignature;
      if (!reply.inherited) drawQueue(queueBox,chat,reply);
      if (focused) (queueBox.querySelector('button') || badge).focus({preventScroll:true});
    }
    tickElapsed();
  }

  function drawStep(chat,reply,item) {
    const row = element('li','task-step');
    row.dataset.kind=item.kind;row.dataset.state=item.status;
    if (item.extensionMethod) row.dataset.method=item.extensionMethod;
    const active = !reply.inherited && item.status === 'waiting' && reply.status === 'pending' && item.requestId;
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
    const prefill=requestPrefill(reply,item);
    const submitted=() => element('span','modal-note',uiText('已提交，等待智能体确认。'));
    if (submittedResponses.get(reply)?.has(item.requestId)) {body.append(submitted());return row;}
    const submit = async decision => {
      if (responseState(reply,item)) return;
      const answers=Object.create(null);
      if (decision === 'answer') for (const [id,field] of inputs) {
        if (!field.reportValidity()) return;
        answers[id]=field.multiple ? Array.from(field.selectedOptions,option => option.value) : field.value;
      }
      const focused = controls.contains(document.activeElement);
      controls.inert=true;
      if (focused) line.focus({preventScroll:true});
      try {
        if (await respond(chat.id,reply.id,runId,item.requestId,decision,answers) === false) return;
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
        if (options.length && (!q.isOther || q.multiSelect) && !q.isSecret) {
          field=element('select','modal-input');
          if (q.multiSelect) field.multiple = true;
          else field.append(new Option(uiText('请选择'),''));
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
        field.required=!q.optional && (!item.extensionMethod || item.extensionMethod === 'select');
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
    if (item.kind === 'question' && item.decisions?.includes('deny'))
      actions.prepend(actionButton(uiText('拒绝','Decline'),'deny'));
    if (item.kind === 'question' && item.decisions?.includes('cancel'))
      actions.prepend(actionButton(CognixApproval.decisionLabel(item,'cancel'),'cancel'));
    if (actions.childElementCount) controls.append(actions);
    body.append(controls);return row;
  }

  const queueStatus=(reply,input) => input?.mode === 'native' && entries(reply).find(item => item.id === 'queue:'+input.id)?.status;
  const queuedItems = reply => reply.queuedSteer ? [reply.queuedSteer,...followups(reply)] : followups(reply);
  const queueKey = (chat,reply,current) => JSON.stringify([document.documentElement.lang,chat.id,reply.id,chat.headId,
    reply.status,current?.id,!!reply.canSteer,stoppingRuns.has(current?.id),reply.queuedSteer?.id,
    queuedItems(reply).map(input=>[input.id,input.mode,input.delivery,queueStatus(reply,input)])]);
  const canResume = (chat,reply) => recoverable(reply) && chat.headId === reply.id && !activeIn(chat.id) && !!readyFollowup(reply);
  function queueLabel(reply,input) {
    if (input.delivery === 'sending') return ['qwen','claude'].includes(reply.harness) ?
      uiText('等待工具调用','Awaiting tool call') : uiText('等待接收','Awaiting receipt');
    if (input.delivery === 'notSent') return uiText('未送入本轮','Not delivered');
    if (input.delivery === 'uncertain') return uiText('投递未确认','Delivery unconfirmed');
    if (input.mode !== 'native') return '';
    if (recoverable(reply) || queueStatus(reply,input) === 'closed') return uiText('未送达','Undelivered');
    return input === reply.queuedSteer ? uiText('原生引导','Native guidance') : uiText('原生追问','Native follow-up');
  }

  // An item may become the next turn between a click and IPC delivery. The
  // host checks the original reply, item ID and text before making any change.
  async function updateQueue(chat,reply,item,action,options={},onError=notice) {
    const key = 'queue:'+item.id;
    if (pendingActions.has(key)) return false;
    pendingActions.add(key);
    try {
      await api.queueRun({chatId:chat.id,replyId:reply.id,queueId:item.id,action,
        ...(item === reply.queuedSteer ? {mode:'steer'} : {}),expectedText:item.text,...options});
      await queueSync(true);
      if (selected() === chat) {
        const messages={
          steer:uiText('智能体已接收本轮引导。','The agent accepted this guidance.'),
          requeue:uiText('已改为追问。','Changed to a follow-up.'),
          move:uiText('已调整发送顺序。','Queue order changed.'),
          remove:uiText('已移出队列。','Message removed from the queue.'),
          edit:uiText('已保存待发消息。','Queued message saved.'),
        };
        $('announcer').textContent=messages[action];
      }
      return true;
    } catch (error) {
      onError(error.message || uiText('无法更新队列。','Unable to update the queue.'));
      await queueSync(true);
      return false;
    } finally {
      pendingActions.delete(key);
      sync();
    }
  }

  function editQueuedInput(chat,reply,item) {
    const title=uiText('编辑待发消息','Edit queued message');
    const expectedText=item.text;
    openModal(title,body=>{
      const field=element('textarea','modal-input queue-editor');
      field.rows=5;field.maxLength=32000;field.value=item.text;
      field.setAttribute('aria-label',title);
      const hint=element('p','modal-note',uiText('保存前，原消息仍会按顺序发送。','The original message stays in the queue until you save.'));
      const feedback=element('p','queue-edit-feedback');
      feedback.setAttribute('role','alert');
      const actions=element('div','dialog-actions');
      const submit=button(uiText('保存','Save'),'dialog-btn primary',async()=>{
        const text=field.value.trim();
        if (submit.disabled || (!text && !item.attachments?.length)) return;
        submit.disabled=true;field.readOnly=true;
        const saved=await updateQueue(chat,reply,item,'edit',{text,expectedText},message=>{feedback.textContent=message;});
        if (!field.isConnected || !$('modal').open) return;
        if (saved) {
          closeModal();
          const row=Array.from($('composerQueueItems').children).find(node=>node.dataset.queueId === item.id);
          (row?.querySelector('.queue-summary') || $('prompt')).focus();
        } else {
          field.readOnly=false;field.oninput();field.focus();
        }
      });
      field.oninput=()=>{submit.disabled=(!field.value.trim() && !item.attachments?.length) || field.value.trim()===expectedText;};
      field.oninput();
      field.onkeydown=event=>{
        if (event.key==='Enter' && !event.isComposing && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();submit.click();
        }
      };
      actions.append(button(uiText('取消'),'dialog-btn',closeModal),submit);
      body.append(hint,field);
      for (const file of item.attachments || []) body.append(element('p','modal-note',file.name));
      body.append(feedback,actions);
    });
  }

  function queueRow(chat,reply,item,items,index,current) {
    const row=element('li','queue-row');
    row.dataset.queueId=item.id;
    row.dataset.delivery=item.delivery || item.mode || 'desktop';
    const files=item.attachments || [];
    const native=item.mode === 'native';
    const editable=!native && !item.delivery;
    const restore=(recoverable(reply) || item.delivery==='notSent') && item.delivery !== 'sending';
    const remove=item.delivery !== 'sending' && (!native || restore);
    const canGuide=current && reply.canSteer && !reply.queuedSteer && !stoppingRuns.has(current.id) &&
      editable && item.text && item.text.length<=8000 && !files.length && !items.some(other=>other.delivery==='sending');
    const openDetails=anchor=>open(chat.id,reply.id,anchor,false,undefined,!current);
    row.append(CognixIcon('list'));
    if (files.length) {
      const file=files[0];
      const art=element('span','material-art');
      art.append(CognixIcon(materialKind(file).icon));
      const preview=button('','queue-material',()=>showAttachment(file,chat,true));
      preview.title=uiText('预览 ','Preview ')+file.name;
      preview.setAttribute('aria-label',preview.title);
      preview.append(art);
      if (files.length>1) preview.append(element('small','','+'+(files.length-1)));
      if (file.kind==='image' && !file.unavailable) materialThumbnail(art,file);
      row.append(preview);
    }
    const text=item.text || files[0]?.name || uiText('附件','Attachment');
    const summary=button(text,'queue-summary',()=>editable ? editQueuedInput(chat,reply,item) : openDetails(summary));
    summary.title=text;
    summary.setAttribute('aria-label',(editable ? uiText('编辑','Edit') : uiText('查看','View'))+' · '+text);
    row.append(summary);
    const label=queueLabel(reply,item);
    if (label) row.append(element('span','queue-label',label));
    if (canGuide) {
      const guide=button(uiText('引导','Steer'),'queue-guide',()=>updateQueue(chat,reply,item,'steer'));
      guide.prepend(CognixIcon('branch'));
      guide.title=guideHint(reply,true);
      row.append(guide);
    }
    if (remove) row.append(iconButton('trash',uiText('移出队列','Remove from queue'),'queue-remove',()=>updateQueue(chat,reply,item,'remove')));
    const entries=[];
    if (editable) {
      entries.push({label:uiText('编辑','Edit'),icon:'edit',action:()=>editQueuedInput(chat,reply,item)});
      for (const direction of [-1,1]) {
        const other=items[index+direction];
        entries.push({label:direction<0 ? uiText('上移','Move up') : uiText('下移','Move down'),
          icon:direction<0 ? 'arrow-up' : 'arrow-down',disabled:!other || other.mode==='native' || !!other.delivery,
          action:()=>updateQueue(chat,reply,item,'move',{direction})});
      }
    }
    if (item.delivery==='notSent') entries.push({label:uiText('改为追问','Queue as follow-up'),icon:'list',
      action:()=>updateQueue(chat,reply,item,'requeue')});
    if (restore) entries.push({label:uiText('取回草稿','Restore to draft'),icon:'dock',
      action:()=>restoreInput(chat,reply,item,item===reply.queuedSteer ? 'steer' : 'follow_up',true)});
    if (files.length>1) entries.push({label:uiText('预览附件','Preview attachments'),icon:'file',
      children:files.map(file=>({label:file.name,icon:materialKind(file).icon,action:()=>showAttachment(file,chat,true)}))});
    entries.push({label:uiText('运行记录','Run details'),icon:'history',action:()=>openDetails(more)});
    const more=iconButton('more',uiText('更多操作','More actions'),'queue-more',()=>
      window.CognixSurfaces.open(more,more.title,entries,{topEnd:true,returnTo:()=>$('prompt')}));
    more.setAttribute('aria-haspopup','menu');
    more.setAttribute('aria-expanded','false');
    row.append(more);
    return row;
  }

  // Keep focus, menus and decoded image thumbnails stable while the agent
  // streams tokens or the user types. Text can change without a new queue ID.
  let queueView;
  function queuePanel(chat,reply,current) {
    const items=hasQueuedInput(reply) ? queuedItems(reply) : [];
    const panel=$('composerQueue'),list=$('composerQueueItems'),bar=$('composerQueueState');
    if (!items.length && !queueView) return;
    const key=items.length ? queueKey(chat,reply,current) : '';
    if (queueView?.key===key && items.every((item,i)=>item.text===queueView.texts[i])) return;
    const focused=document.activeElement,owner=focused?.closest('.queue-row');
    const wasFocused=panel.contains(focused);
    const oldIndex=Array.from(list.children).indexOf(owner);
    const sameTurn=queueView?.replyId===reply?.id && queueView?.chatId===chat.id;
    const scroll=sameTurn ? list.scrollTop : 0;
    const appended=sameTurn && items.length>list.children.length;
    panel.hidden=!items.length;
    list.replaceChildren();bar.replaceChildren();bar.hidden=true;
    queueView=items.length ? {replyId:reply.id,chatId:chat.id,key,texts:items.map(item=>item.text)} : null;
    if (items.length) {
      panel.setAttribute('aria-label',uiText('待发消息','Queued messages'));
      const uncertain=items.some(item=>item.delivery==='uncertain');
      const notSent=items.some(item=>item.delivery==='notSent');
      if (!current || uncertain || notSent) {
        bar.hidden=false;
        bar.append(element('span','',uncertain && current ? uiText('引导结果未确认，已暂停自动发送。','Guidance delivery is unconfirmed. Automatic sending is paused.') :
          uncertain ? uiText('引导结果未确认，请核对后取回或移除。','Guidance delivery is unconfirmed. Review, restore or remove it.') :
          notSent ? uiText('引导未送达。可在「…」中取回草稿或改为追问。','Guidance was not delivered. Use More to restore it or queue a follow-up.') :
          items.some(item=>item.mode==='native') ? uiText('队列已暂停，请先取回或移除原生消息。','Queue paused. Restore or remove native messages first.') :
          uiText('队列已暂停','Queue paused')));
        if (canResume(chat,reply)) bar.append(button(uiText('继续发送','Resume queue'),'context-link',()=>startQueuedTurn(chat,reply)));
      }
      for (const [i,item] of items.entries()) list.append(queueRow(chat,reply,item,items,i,current));
      list.scrollTop=appended && !wasFocused ? list.scrollHeight : scroll;
    }
    if (wasFocused) {
      const rows=Array.from(list.children);
      const target=rows.find(node=>node.dataset.queueId===owner?.dataset.queueId);
      const fallback=rows[Math.min(oldIndex,rows.length-1)] || rows[0];
      const action=target && Array.from(target.children).find(node=>node.className===focused.className);
      (action || (target || fallback)?.querySelector('.queue-summary') || $('prompt')).focus();
    }
    window.CognixSurfaces.reconcile();
  }

  function drawQueue(box,chat,reply) {
    if (reply.status === 'pending' && reply.pendingRunId) {
      const runId=reply.pendingRunId;
      const stopping=stoppingRuns.has(runId);
      const stop=button(stopping ? uiText('正在停止…','Stopping…') : uiText('停止生成'),'dialog-btn',() => stopTurn(runId,reply.id));
      stop.disabled=stopping;box.append(stop);
    }
    if (reply.queuedSteer?.mode === 'native') drawNativeInput(box,chat,reply,reply.queuedSteer,'steer');
    const inputs=followups(reply);
    for (const [i,queued] of inputs.entries()) {
      if (queued.mode === 'native') {drawNativeInput(box,chat,reply,queued,'follow_up');continue;}
      const section=element('section','task-queue-item');
      const suffix=inputs.length>1 ? ' · '+(i+1)+' / '+inputs.length : '';
      section.append(element('h3','model-heading',uiText('已排队的追问')+suffix));
      if (queued.delivery) section.append(element('p','modal-note',queueLabel(reply,queued)));
      drawQueuedContent(section,chat,queued);
      if (i===0 && canResume(chat,reply))
        section.append(button(uiText('发送排队追问'),'dialog-btn',()=>startQueuedTurn(chat,reply,message => {
          if (layout) layout.feedback.textContent=message;
        })));
      if (queued.delivery !== 'sending') {
        if (recoverable(reply) || queued.delivery==='notSent') section.append(restoreControl(() => restoreInput(chat,reply,queued,'follow_up')));
        section.append(button(uiText('移出队列'),'dialog-btn',()=>updateQueue(chat,reply,queued,'remove',{},message=>{
          if (layout) layout.feedback.textContent=message;
        })));
      }
      box.append(section);
    }
  }

  function drawQueuedContent(target,chat,input) {
    if (input.text) target.append(element('p','task-queued-text',input.text));
    for (const file of input.attachments || []) target.append(button(file.name,'library-link',() => showAttachment(file,chat,true)));
  }
  function restoreControl(callback) {
    const control=button(uiText('取回草稿','Restore to draft'),'dialog-btn',callback);
    control.dataset.restoreInput='';
    return control;
  }
  async function restoreInput(chat,reply,input,mode,inline=false) {
    const key='restore:'+input.id;
    if (pendingActions.has(key)) return;
    pendingActions.add(key);
    try {
      if (!await save(true)) throw new Error(uiText('无法保存当前草稿。','The current draft could not be saved.'));
      await api.queueRun({action:'restore',chatId:chat.id,replyId:reply.id,mode,queueId:input.id,expectedText:input.text});
      await queueSync(true);
      if (!inline) {$('taskDialog').close();openChat(chat.id);}
      if (selected()===chat) $('prompt').focus({preventScroll:true});
    } catch (error) {
      if (!inline && layout) layout.feedback.textContent=error.message;
      else notice(error.message);
    }
    finally {pendingActions.delete(key);sync();}
  }

  function drawNativeInput(box,chat,reply,input,mode) {
    const section=element('section','task-native-input');section.dataset.mode=mode;
    section.append(element('h3','model-heading',mode === 'steer' ? uiText('本轮引导','Turn guidance') : uiText('原生追问','Native follow-up')));
    drawQueuedContent(section,chat,input);
    box.append(section);
    if (reply.status === 'pending' || activeIn(chat.id)) {
      section.append(element('p','modal-note',queueStatus(reply,input) === 'closed' || reply.status !== 'pending' ?
        uiText('本轮结束后可取回这条输入。','Restore this input after the run ends.') :
        uiText('等待 Step Code 将输入送入对话。','Waiting for Step Code to deliver this input to the conversation.')));
      return;
    }
    section.append(element('p','modal-note',uiText('未记录投递。取回草稿后可检查并发送。','No delivery was recorded. Restore the draft to review and send it.')));
    const remove = async () => {
      if (section.inert) return;section.inert=true;
      try {
        if (!await save(true)) throw new Error(uiText('无法保存当前草稿。','The current draft could not be saved.'));
        await api.queueRun({action:'remove',chatId:chat.id,replyId:reply.id,mode,queueId:input.id});
        await queueSync(true);
      } catch (error) {if (layout) layout.feedback.textContent=error.message;}
      finally {section.inert=false;sync();}
    };
    section.append(restoreControl(() => restoreInput(chat,reply,input,mode)),
      button(uiText('移除','Remove'),'dialog-btn',remove));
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
    $('taskDialog').addEventListener('keydown',event => {
      if (!listLayout || detail || goalFor || event.isComposing || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f') return;
      event.preventDefault();listLayout.input.focus();listLayout.input.select();
    });
    $('taskDialog').addEventListener('cancel',event => {
      if (!detail || !listReturn) return;
      event.preventDefault();backToList();
    });
    $('taskDialog').addEventListener('close',() => {
      const source=returnFocus;returnFocus=null;
      detail=null;layout=null;listLayout=null;lastList=null;goalFor=null;listReturn=null;$('taskBody').replaceChildren();
      if (!source || document.querySelector('dialog[open]')) return;
      const current=source.trigger?.isConnected ? source.trigger :
        source.replyId && $('message-'+source.replyId)?.querySelector(source.trigger?.dataset.runRecord === 'agents'
          ? '.run-agent-link' : '.run-record');
      if (document.activeElement === document.body || $('taskDialog').contains(document.activeElement)) current?.focus({preventScroll:true});
    });
  }
  return {wire,composer,open,openGoal,sync,syncRequest,requestPrefill,clearRequests,waiting,status,pendingLabel,respond,responseState,supportsGoals,goalOperation,renderActivity,renderChanges,changeSummary,subagents,agentIcon,agentCount,duration};
})();
window.CognixTasks = CognixTasks;

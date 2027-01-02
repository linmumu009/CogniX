'use strict';

// Coordinator for deliberate, user-initiated project conversations. Never parse
// model output, attachments, tool results, queued text, timers or a child turn.
window.CognixProjectThreads = (() => {
  const t = (zh,en) => uiText(zh,en);
  const graph = CognixProjectThreadState;
  const changed = () => t('项目、草稿或对话已变化，请重新确认。','Your project, draft or conversation changed. Please review it.');
  function available(chat) {
    return Boolean(ready && api && graph.valid(chat) && projectFor(chat) && !chat.archived && !chat.temporary && !chat.threadWorkspace?.unavailable &&
      !window.CognixVault?.has(chat.id) && window.CognixPrivacy?.settings.historyEnabled === true &&
      state.chats.includes(chat));
  }
  const describe = (chat,reply) => graph.describe(state.chats,chat,reply);
  const checkpoints=new WeakMap();
  function nextStep(chat,reply) {
    const next=checkpoints.get(reply);
    if (!next || chat.id!==next.source || chat.headId!==reply.id || chat.projectId!==next.project ||
        !available(chat) || activeIn(chat.id) || reservations.has(chat.id)) return;
    const batch=graph.recovery(state.chats,chat,reply.id,'summary');
    const row=batch?.rows[0];
    if (batch?.reply!==reply || batch.rows.length!==1 || row.chat.archived || row.chatId!==next.chatId ||
        row.replyId!==next.replyId || row.status!=='done' || row.fromReplyId) return;
    return {resumeStep:true,requirePlan:true,reviewed:true,count:1,previous:reply.id,placement:'copy',
      include:[next.harness],modelKeys:[next.modelKey],tasks:[next.task],
      ...(next.input && {previousInputs:[[{slot:1,chatId:row.chatId,replyId:row.replyId}]]})};
  }
  // Only pin an exact return position for this visit. Opening a sidebar row
  // or extending/changing the branch should use that branch's latest link.
  let anchor;
  function enter(chat,replyId) {
    anchor = replyId && {chatId:chat.id,headId:chat.headId,replyId};
  }
  const origin = chat => graph.returnLink(state.chats,chat,
    anchor?.chatId === chat.id && anchor.headId === chat.headId ? anchor.replyId : undefined);
  function targets(source) {
    if (!available(source)) return [];
    return state.chats.filter(chat => chat.messages?.[0]?.threadSource?.chatId === source.id &&
      available(chat) && graph.canFollow(state.chats,source,chat) && !activeIn(chat.id) && !reservations.has(chat.id));
  }

  // A different agent must be chosen explicitly with a visible, ready route.
  // Looking at this menu must never create another provider or copy a key.
  function route(chat,harness) {
    return harness === chat.harness ? routeSettings(chat) : suggestedAgentRoute(chat,harness);
  }
  function snapshot(chat) {
    const installed = availability.get(chat.harness);
    return JSON.stringify([chat.id,chat.headId,chat.threadWorkspace,...turnRoute(chat),chatConnection(chat.providerId)?.revision,
      installed?.version,installed?.update?.channel,installed?.available,installed?.cognixInstalled,chat.archived,chat.sealed,
      chat.id && CognixApproval.composerMode(chat,[],{peek:true}).mode]);
  }
  const managed = id => harnessAvailable(id) && availability.get(id)?.cognixInstalled === true;
  const keyOf = r=>JSON.stringify([r.harness,r.providerId,r.providerRevision,r.model,r.reasoningEffort]);
  function providerLabel(id,name,duplicate=false) {
    if (!name || !id) return name;
    return duplicate || connectionCatalog.providers.some(item=>item.name===name && item.id!==id)
      ? name+' · '+id : name;
  }
  function models(chat,id) {
    const candidates=[route(chat,id)];
    for (const row of compatibleConnections(id)) for (const model of enabledModels(row,id)) {
      if (candidates[0].providerId===row.id && candidates[0].model===model.id &&
          candidates[0].providerRevision===row.revision) continue;
      candidates.push(routeSettings({harness:id,providerId:row.id,providerRevision:row.revision,model:model.id}));
    }
    return candidates.map(r=>{
      const connection=chatConnection(r.providerId);
      const limits=approval(r,approval(chat));
      const model=[providerLabel(r.providerId,connection?.name),r.model].filter(Boolean).join(' / ') || t('CLI 默认','CLI default');
      return {r,key:keyOf(r),snapshot:snapshot(r),model,mode:limits.mode,
        disabled:!managed(id) || Boolean(chatRouteIssue(r,connection)) || limits.invalid};
    });
  }
  function choices(chat) {
    return providers.map(({id,name}) => {
      const variants=models(chat,id);
      const best=variants.find(item=>!item.disabled) || variants[0];
      return {id,name,...best,variants,readOnly:id==='deepseek' &&
        availability.get(id)?.approval?.modes?.text?.includes('deepseek-read-only') &&
        !approval(best.r,{mode:'plan'}).invalid && !['never','default'].includes(approval(chat).mode)};
    });
  }
  function workspace(chat,action,options={}) {
    return api.threadPlacement(action,{...options,chatId:chat.id,projectId:chat.projectId,cwd:chat.cwd || ''});
  }

  // A one-off restriction on the source also limits delegated work. Never
  // inherit an automatic grant. Step Code calls its interactive mode confirm.
  function approval(chat,source) {
    const installed = availability.get(chat.harness);
    const modes = installed?.approval?.modes?.text || [];
    const current = CognixApproval.composerMode(chat,[],{peek:true});
    const limits = [current.mode,source?.mode,chat.providerId === 'qwen:subscription' ? 'default' : undefined,
      graph.readOnlyThread(chat,state.chats) ? 'deepseek-read-only' : undefined];
    const restrictions = new Set(limits.filter(m => ['plan','deepseek-read-only','never','default'].includes(m))
      .map(m => m === 'deepseek-read-only' ? 'plan' : m));
    let mode;
    if (restrictions.has('plan'))
      mode = chat.harness === 'deepseek' ? 'deepseek-read-only' : 'plan';
    else if (restrictions.has('never')) mode = 'never';
    else if (restrictions.has('default')) mode = 'default';
    else if (modes.includes('confirm')) mode = 'confirm';
    else if (modes.includes('ask')) mode = 'ask';
    const legacy = mode === 'never' && chat.harness === 'codex' && modes.includes('ask') ||
      mode === 'default' && chat.harness === 'qwen' && modes.includes('qwen-full-access');
    // A custom Codex file may be stricter than workspace-write or allow full
    // access. Neither interpretation is safe to transfer to another session.
    return {mode,version:installed?.version,invalid:current.invalid || current.unsupported || current.mode === 'codex-custom' ||
      limits.includes('deepseek-read-only') && mode!=='deepseek-read-only' ||
      restrictions.size > 1 ||
      Boolean(mode && !legacy && !modes.includes(mode))};
  }

  // A session ID on a stopped turn can refer to the session *before* the
  // unsent request. Text handoff also skips unfinished turns. Ask the user
  // to restate any missing context without replaying a discarded question.
  function needsFollowupReview(chat) {
    const head = chat.messages.find(message => message.id === chat.headId);
    return head?.role !== 'assistant' || graph.statusOf(head) !== 'done';
  }

  function intercept(chat,text) {
    const intent = CognixProjectThreadIntent.parse(text);
    if (!intent) return false;
    if (!chat.projectId || chat.sideChat || chat.draftAssistant) {
      if (!intent.suggest && !intent.distinct && !intent.include?.length && !intent.exclude?.length && !intent.unresolved) return false;
      notice(t('请在普通项目对话中分配智能体。','Choose agents from a regular project chat.'));
      return true;
    }
    if (window.CognixPrivacy?.settings.internalThreads === false) {
      notice(t('项目线程协作已关闭，请在隐私与数据中开启。','Enable project threads in Privacy and data.'));
      return true;
    }
    if (!available(chat)) {
      notice(t('请在启用历史记录的普通项目对话中发起独立线程。','Start in a project chat with history enabled.'));
      return true;
    }
    if (files(chat).length) {
      notice(t('独立线程只转发文字。请移除附件后重试，或从线程面板单独提问。',
        'Linked threads send text only. Remove the attachments or ask from the Threads panel.'));
      return true;
    }
    const linked = intent.action === 'followup';
    const dest = linked ? targets(chat) : [];
    // Ignoring a busy/archived/missing thread must never turn a multi-target
    // instruction into a silent message to the only remaining idle thread.
    const known = linked && new Set(chat.messages.flatMap(m => !m.inherited && Array.isArray(m.threadLinks) ?
      m.threadLinks.map(link => link?.chatId) : []));
    const data = {...intent,originalText:text};
    if (intent.suggest) {
      window.CognixThreadAdvisor.open(chat,data);
      return true;
    }
    if (intent.confirm || chat.threadWorkspace || intent.count !== 1 || (intent.harness && intent.harness !== chat.harness) ||
        (linked && (dest.length !== 1 || known.size !== 1 || !known.has(dest[0].id) || needsFollowupReview(dest[0]) ||
          !CognixStateSync.equal(turnRoute(dest[0]),turnRoute(chat))))) {
      window.CognixProjectThreadUI.compose(chat,undefined,data);
    } else {
      void submit(chat,{...data,direct:true,targetChatId:dest[0]?.id});
    }
    return true;
  }

  function job(chat,create = false) {
    return {chat,create,chatId:chat.id,runId:uid(),replyId:uid(),headId:chat.headId,expected:snapshot(chat)};
  }
  const idle = chat => !activeIn(chat.id) && !reservations.has(chat.id);
  const validDraft = (chat,originalText) => originalText === undefined ||
    (chat.draft.trim() === originalText && !files(chat).length && !jobsFor(chat).length && !chat.draftAssistant);
  function validJobs(jobs,originalText) {
    const source = jobs[0].chat;
    if (!available(source) || !validDraft(source,originalText)) return false;
    return jobs.every(item => {
      const c = item.chat;
      return (item.create ? !state.chats.some(x => x.id === c.id) : available(c)) &&
        !activeIn(c.id) && snapshot(c) === item.expected &&
        managed(c.harness) && !chatRouteIssue(c) && (!item.prepared || item.prepared.valid()) &&
        (source === c || (item.create ? graph.related(source,c) : graph.canFollow(state.chats,source,c)));
    });
  }

  function submission(jobs,originalText) {
    return {
      failure:t('独立线程未能保存，未向智能体发送。','Could not save the threads. No messages were sent.'),
      prepare(before) {
        if (!validJobs(jobs,originalText)) throw new Error(changed());
        const chats = before.chats.slice(), created = [];
        for (const item of jobs) {
          const i = chats.findIndex(c => c.id === item.chatId);
          const copy = structuredClone(item.create ? item.chat : chats[i]);
          item.request = item.prepared.stage(copy);
          if (item.create) created.push(copy); else chats[i] = copy;
        }
        return {...before,chats:[...created,...chats]};
      },
      confirm(data) {
        return jobs.every(item => data?.chats.find(c => c.id === item.chatId)?.messages
          .some(m => m.id === item.replyId && m.pendingRunId === item.runId));
      },
    };
  }

  async function submit(chat,{prompt,originalText,harness,harnesses,exclude=[],targetChatId,count=1,direct=false,
    tasks,modelKeys,split=false,independent=false,operation,previous,placement,base,merge,approved,summary:goal,next},onError,reviewProgress) {
    const reject = message => {
      if (onError) onError(message);
      else notice(message,{tone:'error'});
      return false;
    };
    if (!available(chat) || !validDraft(chat,originalText)) return reject(changed());
    if (!idle(chat)) return reject(t('请等当前回复结束后再发起线程。','Wait for this reply to finish first.'));
    const plan=operation && graph.recovery(state.chats,chat,previous,operation);
    const summary=operation==='summary';
    if (operation && (!plan || targetChatId || direct || count!==plan.replace.length)) return reject(changed());
    if (count>1 && !placement) placement='copy';
    if ((chat.threadWorkspace && !targetChatId && !summary && !['copy','git'].includes(placement)) ||
        (targetChatId && (placement || tasks || modelKeys)) || (merge && (placement!=='copy' || count!==1))) return reject(changed());
    if (!Number.isInteger(count) || count < (summary ? 0 : 1) || count > 4 || targetChatId && count !== 1)
      return reject(t('请选择 1 至 4 个线程。','Choose between 1 and 4 threads.'));
    const items=tasks || Array.from({length:count},()=>({prompt}));
    if (!Array.isArray(items) || items.length!==count || items.some(task=>typeof task?.prompt!=='string' ||
        !task.prompt.trim() || task.prompt.trimStart().startsWith('/') || graph.taskText(task).length>32000 ||
        (task.files?.length && placement!=='copy')))
      return reject(t('请输入最多 32,000 个字符的普通文字，暂不转发斜杠命令。',
        'Use up to 32,000 characters of plain text. Slash commands are not forwarded.'));

    const target = targetChatId && targets(chat).find(item => item.id === targetChatId);
    if (plan && plan.replace.some((row,i)=>graph.needsFiles(row) && !items[i].files?.length))
      return reject(t('重试前请重新选择项目材料。','Select the required project files again before retrying.'));
    if (targetChatId && !target) return reject(changed());
    const agents = harnesses || Array(count).fill(target?.harness || harness || chat.harness);
    if (!Array.isArray(agents) || agents.length!==count ||
        harnesses && (target || !operation && !(independent && approved) && new Set(agents).size!==count) || agents.some(id=>exclude.includes(id)) ||
        (modelKeys && (!Array.isArray(modelKeys) || modelKeys.length!==count)) ||
        (plan && plan.replace.some((row,i)=>row.reply.harness!==agents[i]))) return reject(changed());
    const routes=[];
    for (const [i,id] of agents.entries()) {
      if (!providers.some(p=>p.id===id) || !managed(id)) return reject(harnessUnavailableMessage(id));
      const choice = target || (modelKeys ? models(chat,id).find(item=>item.key===modelKeys[i] && !item.disabled)?.r : route(chat,id));
      if (!choice) return reject(changed());
      const issue = chatRouteIssue(chat) || chatRouteIssue(choice);
      if (issue) return reject(issue.text);
      routes.push(choice);
    }
    if (!managed(chat.harness) || window.CognixPrivacy?.settings.internalThreads === false) return reject(changed());
    const source = job(chat);
    const children = target ? [job(target)] : routes.map((choice,i) => {
      const c = createChat({...choice,projectId:chat.projectId,cwd:chat.cwd});
      c.scene = chat.scene || 'work';
      if (count>1 || operation || merge) c.title = (items[i].role || provider(choice.harness).name)+' · '+
        items[i].prompt.trim().replace(/\s+/g,' ').slice(0,40);
      return job(c,true);
    });
    const jobs = [source,...children];
    const link = ({chatId,replyId}) => ({chatId,replyId});
    const group = {replyId:source.replyId,targets:children.map(({chatId,replyId,runId,headId,create,chat}) =>
      ({chatId,replyId,runId,headId,create,harness:chat.harness})),sourceHarness:chat.harness,
      ...(approved && {approvalId:approved.id}),
      ...(harnesses && new Set(agents).size===count && {distinct:true}),...(split && {split:true}),
      ...(operation && {operation,previous}),...(placement && {placement})};
    // A reviewed command may have been redacted or re-routed. Its old text
    // serves only as a draft guard, never as input to the summarizing agent.
    const english=document.documentElement.lang.startsWith('en');
    const brief=(item,i)=>provider(agents[i]).name+' · '+graph.taskText(item,english,{summary:true});
    const text = summary ? t('只重新汇总本次原答','Summarize these replies again') : direct ? originalText :
      (operation ? t('仅重试失败项','Retry failed tasks only') : merge ? t('合并选定交付物','Combine selected deliveries') :
      target ? t('向关联对话追问','Ask the linked chat') :
      t('在此项目新建独立线程并提问','Ask in a new project thread')+(count > 1 ? ' × '+count : ''))+
      (split ? '\n'+items.map(brief).join('\n') :
        ' · '+[...new Set(agents)].map(id=>provider(id).name).join(' / ')+'\n'+graph.taskText(items[0],english,{summary:true}))+
      (approved && goal ? '\n\n'+t('原对话的汇总要求','Instructions for the original chat')+'\n'+goal : '');
    source.links = graph.combine(plan,children.map(link));
    source.batch = {...(placement && {placement}),...(split && {split:true}),
      ...(approved && {approved:approved.meta}),
      ...(operation==='retry' && {retryOf:previous}),...(summary && {summaryOf:previous})};
    source.consumeDraft = originalText !== undefined;
    if (placement==='read-only' && chat.harness==='deepseek') source.limit={mode:'deepseek-read-only'};
    const limit = approval(chat,source.limit);
    if (limit.invalid || children.some(child => approval(child.chat,limit).invalid))
      return reject(t('无法在这些线程中保留当前权限限制。请先选择双方都支持的批准方式。',
        'These threads cannot preserve the current restrictions. Choose an approval mode supported by both agents.'));
    for (const [i,child] of children.entries()) {
      child.source = link(source);
      child.isolated=placement==='copy' || placement==='git';
      child.limit = placement==='read-only' ? {mode:'deepseek-read-only'} : limit;
      const restriction=approval(child.chat,child.limit);
      if (placement==='read-only' && (restriction.mode!=='deepseek-read-only' || restriction.invalid ||
          ['never','default'].includes(limit.mode))) return reject(changed());
      if (count>1 && placement!=='serial' && !restriction.mode)
        return reject(t('此版本没有可核验的权限模式，请改为逐个执行。','Unverified permission mode. Choose sequential execution.'));
      child.task=items[i];
      child.text=graph.taskText(items[i],english);
      if (child.text.length>32000) return reject(t('任务过长，请缩短至 32,000 个字符以内。','Shorten this task to 32,000 characters.'));
      child.english=english;
    }

    for (const item of jobs) reservations.add(item.chatId);
    syncSend();
    let reserved = false, committed = false;
    try {
      if (!await queueSync(true) || !validJobs(jobs,originalText)) return reject(changed());
      for (const item of jobs) {
        if (reviewProgress?.()===false) return false;
        let issue;
        item.prepared = await startTurn(item.chat,{text:item === source ? text : item.text,attachments:[],
          previousId:item.headId,researchChoice:{mode:'off'},thread:item,onError:message => {issue=message;}});
        if (!item.prepared) return reject(issue || changed());
      }
      if (!validJobs(jobs,originalText)) return reject(changed());
      if (reviewProgress?.('probe')===false) return false;
      await api.reserveRun({chatId:source.chatId,runId:source.runId,headId:source.headId,threadGroup:group});
      reserved = true;
      if (reviewProgress?.()===false) return false;
      if (!validJobs(jobs,originalText)) return reject(changed());
      if (['copy','git'].includes(placement)) {
        if (reviewProgress?.('workspace')===false) return false;
        const spaces=await workspace(chat,'prepare',{runId:source.runId,base,merge,files:items.map(item=>
          merge ? [] : item.files || [])});
        if (!validJobs(jobs,originalText) || spaces.length!==children.length) return reject(changed());
        children.forEach((item,i)=>{
          item.chat.threadWorkspace=spaces[i];
          item.expected=snapshot(item.chat);
        });
      }

      // Both directions and every first message enter the same state commit.
      // No CLI sees the prompt until that exact group has been acknowledged.
      // Closing the review during the live probe or folder preparation cancels
      // the reservation. Once queued, a state write cannot be reliably undone.
      if (reviewProgress?.('commit')===false) return false;
      const transaction = submission(jobs,originalText);
      await queueSync(true,transaction);
      if (!transaction.confirm(baseline)) return false;
      committed = true;
      for (const item of jobs) {
        const id = item.runId, chatId = item.chatId;
        const reply = state.chats.find(c => c.id === chatId).messages.find(m => m.id === item.replyId);
        runningTurns.set(id,{id,chatId,reply,sessionId:item.request.sessionId});
        if (item===source && next && approved?.meta?.total===2 && children.length===1)
          checkpoints.set(reply,{...next,...link(children[0]),source:chat.id,project:chat.projectId});
        pendingForks.delete(chatId);
      }
      for (const item of jobs) {
        Promise.resolve().then(() => api.startRun(item.request)).catch(error =>
          onEvent({type:'error',runId:item.runId,message:error.message || t('未能启动智能体。','Unable to start the agent.')}));
      }
      if (source.consumeDraft && !chat.draft) {
        CognixApproval.consumeComposer(chat,[]);
        window.CognixResearch.clear(chat);
      }
      if (selected() === chat) {
        hideMentions();
        render({followThread:true});
        window.CognixProjectThreadUI.open({automatic:true});
      } else {renderSidebar();CognixTasks.sync();}
      return true;
    } catch (error) {
      if (committed) {
        notice(t('线程已提交，请在项目中查看。','Threads submitted. Open the project to view them.'));
        return true;
      }
      return reject(error.message || changed());
    } finally {
      for (const item of jobs) reservations.delete(item.chatId);
      if (reserved && !committed) await Promise.allSettled(jobs.map(item => api.releaseRun(item.runId)));
      syncSend();
    }
  }
  return {available,targets,describe,origin,enter,choices,snapshot,approval,needsFollowupReview,submit,intercept,workspace,providerLabel,nextStep};
})();

'use strict';

// Keep the project conversation, attached side chats, and the CLI's own
// subagents distinct. Only a resolved chat/turn pair can open a result.
window.CognixProjectThreadUI = (() => {
  const t = (zh,en,values) => uiText(zh,en,values);
  const core = () => window.CognixProjectThreads;
  const busyMessage = () => t('请等当前回复结束后再发起线程。','Wait for this reply to finish first.');
  const readable = chat => chat && !chat.sealed && !chat.historyOnly && !window.CognixVault?.has(chat.id) &&
    window.CognixPrivacy?.settings.historyEnabled !== false;
  const statuses = {
    starting:['启动中','Starting'], running:['运行中','Running'], approval:['等待批准','Approval needed'],
    question:['等待补充','Input needed'], done:['已完成','Completed'], error:['失败','Failed'],
    cancelled:['已停止','Stopped'], missing:['不可用','Unavailable'], interrupted:['已中断','Interrupted'],
    unknown:['状态未知','Unknown status'],
  };
  const label = status => t(...(Object.hasOwn(statuses,status) ? statuses[status] : statuses.unknown));
  const signatures = new WeakMap();

  function open({automatic = false} = {}) {
    if (automatic && (!$('workspaceDialog').hidden || $('canvas').clientWidth < 820 ||
        document.querySelector('dialog[open]:not([data-surface="project-thread"])'))) return;
    return window.CognixWorkspace.open('threads',undefined,{focus:!automatic});
  }

  function unavailable() {
    notice(t('当前对话或项目已变化，请重新选择。','The chat or project changed. Choose again.'));
  }

  function controlsFor(chat) {
    const targets = new Map(core().targets(chat).map(item =>
      [item.id,new Set(currentWorkspacePath(item).map(message => message.id))]));
    const follow = link => targets.get(link.chatId)?.has(link.replyId) === true;
    return {id:chat.id,busy:Boolean(activeIn(chat.id)),follow};
  }

  // A sync from another window can replace a chat object without changing a
  // visible label. Resolve it at click time, before opening a fresh compose form.
  function withSource(id,handler) {
    return () => {
      const source = selected();
      if (source?.id !== id || !readable(source)) return unavailable();
      return handler(source);
    };
  }

  function idleOnly(button,busy) {
    if (busy) {
      button.disabled = true;
      button.title = busyMessage();
    }
    return button;
  }

  function jump(chatId,replyId) {
    const chat = state.chats.find(item => item.id === chatId);
    if (!readable(chat) || (replyId && !chat.messages.some(item => item.id === replyId))) return unavailable();
    if (replyId && !conversationPath(chat).some(item => item.id === replyId)) {
      if (activeIn(chatId) || reservations.has(chatId))
        return notice(t('请等待目标对话结束生成后再切换版本。','Wait for the target chat to finish before switching versions.'));
      selectVersion(chat,replyId);
    }
    // A result may be outside the current sidebar filter or inside a folded
    // project. Open its tab without clearing either choice to reveal the row.
    window.CognixNavigation.openConversation(chatId,{newTab:true,reveal:false,threadReplyId:replyId});
    if (replyId) requestAnimationFrame(() => {
      if (selected()?.id === chatId) CognixThreadView.focusRow(replyId,{sourceChat:chatId,center:true});
    });
  }

  function renderComposer(chat) {
    CognixThreadActions.directory(chat);
    let entry = $('projectThreadShortcut');
    if (!core().available(chat)) {
      if (entry) entry.hidden = true;
      return;
    }
    if (!entry) {
      entry = button('','compose-context-action',() => activeIn(selected()?.id) ? open() : compose(selected()));
      entry.id = 'projectThreadShortcut';
      $('previewHandoff').before(entry);
    }
    entry.hidden = false;
    const active = Boolean(activeIn(chat.id));
    const title = active ? t('查看关联对话与子智能体') : t('新建独立线程并提问');
    if (entry.title === title) return;
    entry.title = title;
    entry.setAttribute('aria-label',title);
    if (active) entry.removeAttribute('aria-haspopup');
    else entry.setAttribute('aria-haspopup','dialog');
    entry.replaceChildren(CognixIcon('layers'),element('span','',active ? t('查看线程','View threads') : t('新建线程','New thread')));
  }

  function routes(chat,follow) {
    if (!follow) return core().choices(chat);
    return core().targets(chat).filter(readable).map(item => ({
      id:item.id,name:displayChatTitle(item),snapshot:core().snapshot(item),unfinished:core().needsFollowupReview(item),
      model:[provider(item.harness).name,core().providerLabel(item.providerId,chatConnection(item.providerId)?.name),item.model,
        item.threadWorkspace?.mode==='git' ? t('独立工作树','Worktree') :
        item.threadWorkspace?.mode==='copy' ? t('独立副本','Separate folder') : '',
        CognixProjectThreadState.readOnlyThread(item,state.chats) ? t('只读','Read only') : ''].filter(Boolean).join(' · '),
    }));
  }

  function compose(chat,targetChatId,intent = {}) {
    if (!chat || selected() !== chat || !core().available(chat)) return unavailable();
    if (activeIn(chat.id)) return notice(busyMessage());
    const sourceId = chat.id, snapshot = core().snapshot(chat), projectName = projectFor(chat)?.name;
    // The same chat can move, or a project can be rebound in another window.
    // Never reinterpret relative materials in a different working directory.
    const location = item => JSON.stringify([item.projectId,item.cwd,projectFor(item)?.directory,item.threadWorkspace]);
    const originalLocation=location(chat);
    const follow = Boolean(targetChatId || intent.action === 'followup');
    if (window.CognixPrivacy?.settings.internalThreads === false)
      return notice(t('项目线程协作已关闭，请在隐私与数据中开启。','Enable project threads in Privacy and data.'));
    const allowed = item => follow || !intent.exclude?.includes(item.id);
    const choices = routes(chat,follow).filter(allowed);
    if (follow && (!choices.length || (targetChatId && !choices.some(item => item.id === targetChatId))))
      return notice(t('该线程暂时无法追问，请打开对话查看。','Open the chat to check why it cannot receive a follow-up.'));
    const title=follow ? t('继续追问','Ask a follow-up') :
      intent.operation==='retry' ? t('仅重试失败项','Retry failed tasks only') :
      intent.merge ? t('新建合稿线程','New merge thread') : t('新建独立线程并提问');
    openModal(title,body => {
      const form=element('form','thread-form');
      const project=element('div','thread-project');
      project.append(CognixIcon('folder'),element('span','',projectName));
      const fields=element('div','thread-fields');
      const help=element('p','modal-note');
      help.id='threadSendHelp';
      help.setAttribute('role','status');
      const submit=element('button','dialog-btn primary',follow ? t('发送追问','Send follow-up') :
        intent.operation==='retry' ? t('确认重试','Confirm retry') : t('创建并发送','Create and send'));
      submit.type='submit';
      const actions=element('div','dialog-actions');
      const cancel=button(t('取消','Cancel'),'dialog-btn',closeModal);
      const review=button(t('重新确认','Review changes'),'dialog-btn',()=>{
        const current=selected();
        if (current?.id!==sourceId) return unavailable();
        if (location(current)!==originalLocation) {
          help.textContent=t('项目或工作目录已更换。请重新打开线程窗口并重新选择材料。消息尚未发送。',
            'The project or folder changed. Reopen this dialog and select your files again. Nothing was sent.');
          review.disabled=true;
          cancel.focus();
          return;
        }
        compose(current,route?.value,follow ? {...intent,prompt:prompt.value} :
          {...editor.reviewOptions(),priorPlan:planner?.previous});
      });
      review.hidden=true;
      const manage=button(t('智能体管理','Manage agents'),'dialog-btn',()=>CognixPreferences.open(null,{page:'agents'}));
      manage.hidden=true;
      actions.append(manage,cancel,review,submit);
      form.append(project,fields,help,actions);
      body.append(form);
      let busy=false,route,prompt,editor;
      if (follow) {
        route=CognixThreadEditor.field(fields,t('关联对话','Linked chat'),'threadRoute');
        if (!targetChatId && choices.length>1) route.add(new Option(t('请选择','Choose…'),''));
        for (const item of choices) route.add(new Option([item.name,item.model].filter(Boolean).join(' · '),item.id));
        route.value=targetChatId || (choices.length===1 ? choices[0].id : '');
        route.disabled=Boolean(intent.draftedFor);
        prompt=CognixThreadEditor.field(fields,t('追问内容','Follow-up message'),'threadPrompt','textarea');
        prompt.rows=4;
        prompt.value=intent.prompt || '';
        if (intent.draftedFor) {
          const usage=Number.isSafeInteger(intent.proposalTokens) ?
            t('本次规划 {n} token。','Planning used {n} tokens. ',{n:intent.proposalTokens.toLocaleString()}) : '';
          fields.append(element('p','modal-note',usage+t('请核对内容，只有点「发送追问」才会发送。','Check the draft before sending.')));
        }
        prompt.dataset.modalFocus='';
        prompt.setAttribute('aria-describedby','threadSendHelp');
      } else editor=CognixThreadEditor.create({chat,choices,intent,fields,refresh});
      const planner=!follow && CognixThreadPlan.create({fields,actions,submit,refresh,previous:intent.priorPlan});
      if (!follow && !intent.merge && !intent.operation && !intent.resumeStep) {
        const advise=button(intent.advisor ? t('修订分工','Revise plan') : t('智能分工','Plan a team'),'thread-new',()=>{
          if (busy) return;
          const current=selected();
          if (current?.id!==sourceId || core().snapshot(current)!==snapshot || location(current)!==originalLocation)
            return unavailable();
          const draft={...editor.reviewOptions(),priorPlan:planner.previous};
          window.CognixThreadAdvisor.open(current,{...intent,brief:intent.advisor?.brief ?? intent.brief ??
            intent.originalText ?? draft.tasks[0]?.prompt},draft);
        });
        advise.id='threadSuggest';
        project.append(advise);
        if (intent.advisor) {
          const {tokens,planner:route}=intent.advisor;
          const usage=Number.isSafeInteger(tokens) ? t('本次规划 {n} token','Planning used {n} tokens',{n:tokens.toLocaleString()}) :
            t('未返回规划用量','Planning usage unavailable');
          const info=element('details','thread-options thread-brief-review');
          info.append(element('summary','',t('分工要求','Brief')+' · '+route.model+' · '+usage),
            element('p','modal-note',intent.advisor.brief));
          fields.prepend(info);
        }
      }
      function read() {
        if (!follow) return editor.read();
        const chosen=choices.find(item=>item.id===route.value && (!intent.draftedFor || item.id===intent.draftedFor));
        const issue=!chosen ? t('请选择要追问的对话。','Choose the chat for this follow-up.') :
          prompt.value.trimStart().startsWith('/') ? t('请发送普通文字，暂不转发斜杠命令。','Send plain text. Slash commands cannot be forwarded.') :
          prompt.value.length>32000 ? t('请将消息缩短至 32,000 个字符以内。','Shorten the message to 32,000 characters or fewer.') : '';
        const caution=chosen?.unfinished ? t('该线程上一轮未完成，请补充要继续的任务。之前的问题不会自动重发。',
          'The last turn did not finish. Restate the task here. The previous message will not be resent automatically. ') : '';
        const message=caution+t('由 {route} 在关联对话中回答。原对话的智能体会收到本次问题和回答。',
          '{route} will answer in the linked chat. The original agent will receive this question and answer.',{route:chosen?.model});
        return {ids:[route.value],settings:{targetChatId:route.value,prompt:prompt.value},issue,caution,message,
          disabled:Boolean(issue || !prompt.value.trim())};
      }
      function refresh() {
        if (busy || !review.hidden) return;
        const row=read();
        if (planner) planner.sync(row);
        manage.hidden=!row.manage;
        submit.disabled=busy || row.disabled;
        help.classList.toggle('thread-warning',Boolean(row.issue || row.caution));
        const hint=row.issue || row.message;
        if (help.textContent!==hint) help.textContent=hint;
      }
      form.addEventListener('input',refresh);
      form.addEventListener('change',refresh);
      form.addEventListener('keydown',event=>{
        if (event.target.tagName==='TEXTAREA' && event.key==='Enter' && !event.isComposing &&
            !event.repeat && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          if (!submit.disabled) form.requestSubmit();
        }
        if (event.target.tagName==='INPUT' && event.key==='Enter') event.preventDefault();
      });
      form.addEventListener('submit',async event=>{
        event.preventDefault();
        refresh();
        if (submit.disabled || busy || !review.hidden) return;
        const data=read();
        const {settings,ids,models}=data;
        const current=selected();
        const valid=current?.id===sourceId && core().available(current) && !activeIn(sourceId) &&
          core().snapshot(current)===snapshot && projectFor(current)?.name===projectName && location(current)===originalLocation;
        const updated=valid && routes(current,follow).filter(allowed);
        const stale=ids.some(id=>{
          const before=choices.find(c=>c.id===id);
          const next=updated && updated.find(c=>c.id===id);
          return !next || next.disabled || !before || next.snapshot!==before.snapshot || next.model!==before.model ||
            next.name!==before.name || next.unfinished!==before.unfinished;
        }) || models?.some((v,i)=>v && !updated.find(c=>c.id===(ids[i] || ids[0]))?.variants?.some(next=>
          next.key===v.key && next.snapshot===v.snapshot && next.model===v.model && next.mode===v.mode && !next.disabled));
        if (stale) {
          if (planner) planner.edit();
          submit.hidden=submit.disabled=true;
          review.hidden=false;
          help.classList.add('thread-warning');
          help.textContent=t('项目、对话或模型已变化。消息尚未发送，请重新确认。',
            'The project, chat or model changed. Nothing was sent. Review the changes before sending.');
          review.focus();
          return;
        }
        busy=true;
        form.setAttribute('aria-busy','true');
        const controls=[...form.elements].filter(control=>!control.disabled && control!==cancel);
        for (const control of controls) control.disabled=true;
        let problem,committing=false;
        const open=()=>form.isConnected && $('modal').open;
        const progress=stage=>{
          if (!open()) return false;
          if (stage==='probe') help.textContent=t('正在核对本次参与的智能体…','Checking the selected agents…');
          if (stage==='workspace') help.textContent=t('正在准备工作目录和材料…','Preparing folders and inputs…');
          if (stage==='commit') {
            committing=true;
            cancel.textContent=t('关闭','Close');
            help.textContent=t('正在保存并发送。关闭此窗口不会取消任务。','Saving and sending. Closing this window will not cancel the tasks.');
          }
          return true;
        };
        help.classList.remove('thread-warning');
        help.textContent=t('正在核对任务和模型…','Checking tasks and models…');
        try {
          if (data.planner && !planner.active) {
            await planner.preview(current,data,()=>open() && selected()?.id===sourceId);
            return;
          }
          if (planner?.active) settings.approved=planner.grant(current,data);
          const ok=await core().submit(current,{...settings,originalText:intent.originalText,next:data.next},message=>{problem=message;},progress);
          if (ok && open()) closeModal();
          if (!ok && !problem && (committing || open())) problem=t('未能确认保存，请先在项目中查看。','Could not confirm the save. Check the project before retrying.');
        } catch (error) {problem=error.message;}
        finally {
          busy=false;
          form.removeAttribute('aria-busy');
          cancel.textContent=t('取消','Cancel');
          for (const control of controls) control.disabled=false;
          if (problem && planner) planner.edit();
          refresh();
          if (problem) {
            help.textContent=problem;
            help.classList.add('thread-warning');
            if (committing && !open()) notice(problem,{tone:'error'});
          }
        }
      });
      refresh();
    },{surface:'project-thread'});
  }

  // Avoid replacing controls on token-by-token repaints. When a status does
  // change, keep keyboard focus on the same operation where possible.
  function paint(host,model,build) {
    const key = JSON.stringify([document.documentElement.lang,model]);
    if (signatures.get(host) === key) return;
    const active = host.contains(document.activeElement) && document.activeElement.dataset.threadControl;
    const scroll = host.scrollTop;
    const expanded = new Set([...host.querySelectorAll('details[open]')].map(item => item.dataset.threadPreview));
    const rows = build();
    host.replaceChildren(...rows);
    if (expanded.size) for (const item of host.querySelectorAll('details[data-thread-preview]'))
      item.open = expanded.has(item.dataset.threadPreview);
    signatures.set(host,key);
    if (active) {
      const controls = [...host.querySelectorAll('[data-thread-control]:not(:disabled)')];
      (controls.find(control => control.dataset.threadControl === active) || controls[0] || document.querySelector('#workspaceDialog [role=tab][aria-selected=true]')).focus({preventScroll:true});
    }
    host.scrollTop = scroll;
  }

  function action(node,key) {
    node.dataset.threadControl = key;
    node.dataset.answerAnchor = 'thread:'+key;
    return node;
  }

  function excerpt(value) {
    // Keep text as one plain text node for the live Streamer Mode highlighter.
    // Redact credentials and avoid cutting a sensitive span or Unicode pair.
    const text = CognixHandoff.redact((value || '').slice(0,1024)).trim();
    const chars = Array.from(text);
    if (chars.length <= 240) return text;
    const end = chars.slice(0,239).join('').length;
    const crossing = CognixDisplayTools.privateRanges(text).find(([a,b]) => a < end && end < b);
    return text.slice(0,crossing?.[0] ?? end).trimEnd()+'…';
  }

  function linksFor(chat,message,inline = false) {
    if (!message.threadLinks?.length || message.inherited || !readable(chat)) return [];
    return core().describe(chat,message).map((link,index,group) => {
      if (!readable(link.chat)) return {chatId:link.chatId,replyId:link.replyId,status:'missing'};
      const {reply,question,chat:target} = link;
      const duplicate=reply?.providerName && group.some(row=>readable(row.chat) &&
        row.reply?.providerName===reply.providerName && row.reply.providerId!==reply.providerId);
      return {chatId:link.chatId,replyId:link.replyId,status:link.status,
        title:displayChatTitle(target),harness:reply?.harness || target.harness,reused:Boolean(link.fromReplyId),
        deliverable:link.status==='done' && Boolean(reply?.artifacts?.length),
        model:[core().providerLabel(reply?.providerId,reply?.providerName,duplicate),reply ? reply.model : target.model]
          .filter(Boolean).join(' / '),
        question:inline && excerpt(question?.text),number:inline && group.length>1 ? index+1 : null,
        preview:inline && link.status==='done' && excerpt(reply?.text),
        runId:reply?.status === 'pending' && reply.pendingRunId || null};
    });
  }

  function turnRow(controls,link,inline) {
    const {chatId,replyId,status,harness,model,title,question,runId} = link;
    const item = element('div','thread-item');
    item.dataset.state = status;
    const open = button('','thread-visit',() => jump(chatId,replyId));
    open.disabled = !title;
    open.append(harness ? providerMark(provider(harness)) : CognixIcon('chat'));
    const text = element('span','thread-text');
    const topic = inline && question ? (link.number ? link.number+' · ' : '')+question : title;
    const name = element('span','thread-title',topic || t('关联对话不可用','Linked chat unavailable'));
    if (topic) name.title = topic;
    text.append(name);
    if (title) {
      const agent = [harness && provider(harness).name,model,link.reused && t('沿用原答','Original result')].filter(Boolean).join(' · ');
      const line = element('span','thread-route',agent);
      line.title = agent;
      text.append(line);
    }
    open.append(text,element('span','thread-status',label(status)));
    item.append(action(open,'open-'+replyId));
    const control = (key,icon,caption,handler) => {
      const trigger = iconButton(icon,caption,'icon-btn thread-action',handler);
      if (title) trigger.setAttribute('aria-label',caption+' · '+title);
      item.append(action(trigger,key+replyId));
      return trigger;
    };
    if (status==='approval' || status==='question') control('request-','task-approval',t('查看待处理请求','View pending request'),
      event => CognixTasks.open(chatId,replyId,event.currentTarget));
    if (runId) {
      control('stop-','stop',t('停止此轮','Stop this turn'),() => {
        const current = activeIn(chatId);
        if (current?.id !== runId || current.reply?.id !== replyId || !readable(state.chats.find(c => c.id === chatId))) return unavailable();
        void stopTurn(runId,replyId);
      });
    } else if (title && controls.follow(link)) {
      const follow = control('follow-','chat',t('继续追问','Ask a follow-up'),withSource(controls.id,chat => compose(chat,chatId)));
      idleOnly(follow,controls.busy);
    }
    return item;
  }

  function result(controls,link) {
    const box = element('div','thread-result');
    box.append(turnRow(controls,link,true));
    if (link.preview) {
      const panel = element('details','thread-preview');
      panel.dataset.threadPreview = link.replyId;
      const toggle = action(element('summary'),'preview-'+link.replyId);
      toggle.append(CognixIcon('chevron-right'),element('span','',t('原答预览','Preview original reply')));
      if (link.number) toggle.setAttribute('aria-label',t('第 {n} 条原答预览','Preview original reply {n}',{n:link.number}));
      const full = button(t('打开全文','Open full reply'),'thread-full',() => jump(link.chatId,link.replyId));
      panel.append(toggle,element('p','',link.preview),action(full,'full-'+link.replyId));
      box.append(panel);
    }
    return box;
  }

  // Keep the actual batch outcome above a potentially long model summary.
  // Only use the current, readable receipt. Never copy task text into a notice.
  function showIncomplete(row,links,actions) {
    let note=row.querySelector('.thread-incomplete');
    const done=actions?.totals.done;
    if (!done || actions.pending || done===links.length) {note?.remove();return;}
    const missing=links.flatMap((link,i)=>link.status==='done' ? [] :
      [['#'+(i+1),link.harness && provider(link.harness).name,label(link.status)].filter(Boolean).join(' ')]);
    const text=t('部分完成 · 成功 {n}/{total}','Partially completed · {n}/{total} succeeded',
      {n:done,total:links.length})+' · '+missing.join(' · ');
    if (!note) {
      note=element('div','thread-incomplete');
      note.setAttribute('role','status');
      row.insertBefore(note,row.querySelector('.message-content'));
    }
    if (note.textContent!==text) note.textContent=text;
  }

  function renderReply(row,chat,message,controls) {
    let host = row.querySelector('.thread-receipt');
    const links = linksFor(chat,message,true);
    if (!links.length) {host?.remove();row.querySelector('.thread-incomplete')?.remove();return;}
    if (!host) {
      host = element('section','thread-receipt');
      row.insertBefore(host,row.querySelector('.reply-footer'));
    }
    controls ||= controlsFor(chat);
    const actions=CognixThreadActions.controls(chat,message,links,controls.busy);
    showIncomplete(row,links,actions);
    const usage=CognixThreadUsage.task(state.chats,chat,message,readable);
    const approved=message.threadBatch?.approved;
    paint(host,[controls.id,controls.busy,message.status,message.threadWaitTimedOut,links,links.map(controls.follow),actions,usage,approved],() => {
      host.setAttribute('aria-label',t('关联对话','Linked chats'));
      const header = button('','thread-panel-link',() => open());
      header.append(CognixIcon('layers'),element('span','',t('关联对话','Linked chats')),CognixIcon('chevron-right'));
      const stopped=message.status==='cancelled';
      if (actions.pending && !actions.stopping && (stopped || message.status==='pending' && message.threadWaitTimedOut)) {
        const note = element('span','thread-wait-note',stopped ? t('已停止等待','No longer waiting') : t('仍在等待','Still waiting'));
        note.title = stopped ? t('独立线程仍在运行或等待处理，可选择停止本次全部。','Linked threads remain active. You can stop this entire batch.') :
          t('原对话仍在等待，全部线程结束后将自动汇总。','The original chat will summarize the results when all linked threads finish.');
        header.append(note);
      }
      header.setAttribute('aria-controls','workspaceDialog');
      const [totals,commands]=CognixThreadActions.bar(chat,message,actions,action);
      return [action(header,'panel'),...CognixThreadPlan.receipt(approved),totals,...links.map(link => result(controls,link)),
        ...CognixThreadUsageUI.render(usage,message.id,action),commands];
    });
  }

  function group(title,content,empty,command) {
    const node = element('section','thread-section');
    const head = element('div','thread-section-head');
    head.append(element('h3','',title));
    if (command) head.append(command);
    node.append(head,...(content.length ? content : [element('p','thread-empty',empty)]));
    return node;
  }

  function chatRow(item,inspect) {
    const link = button('','thread-visit',() => inspect ? inspect('side',item.id,item.title) : jump(item.id,item.replyId));
    const title = element('span','thread-title',item.title);
    title.title = item.title;
    link.append(CognixIcon(item.replyId ? 'branch' : 'chat'),title);
    if (item.status) link.append(element('span','thread-status',item.status));
    return action(link,'visit-'+item.id);
  }

  function renderPanel(node,chat,controls,inspect) {
    if (!readable(chat)) {
      paint(node,null,() => [element('p','thread-empty',t('当前无法显示关联对话。','Linked chats are unavailable here.'))]);
      return;
    }
    const origin = core().origin(chat);
    const source = readable(origin?.chat) && {id:origin.chatId,replyId:origin.replyId,title:displayChatTitle(origin.chat)};
    const linked = new Map(), runs = [];
    const path = conversationPath(chat);
    for (const reply of path) {
      if (reply.role !== 'assistant' || reply.inherited) continue;
      // Keep only the latest delegated turn per chat in the rail. The
      // transcript retains a separate, precise link for every prior request.
      for (const link of linksFor(chat,reply)) {
        if (link.reused && linked.has(link.chatId)) continue;
        linked.delete(link.chatId);
        linked.set(link.chatId,link);
      }
      if (reply.subagents?.length) runs.push({id:reply.id,agents:CognixTasks.subagents(reply).map(({id,status}) => ({id,status}))});
    }
    const links = [...linked.values()].reverse();
    const available = core().available(chat);
    controls ||= controlsFor(chat);
    const sides = state.chats.filter(item => item.sideChat?.chatId===chat.id && !item.archived && readable(item))
      .map(item => {
        const run = activeIn(item.id);
        return {id:item.id,title:displayChatTitle(item),status:run ? CognixTasks.status(run.reply) :
          item.unread ? t('未读','Unread') : ''};
      });
    paint(node,[chat.id,source,links,links.map(controls.follow),controls.busy,available,sides,runs],() => {
      const sections = [];
      if (source) sections.push(group(t('来源对话','Original chat'),[chatRow(source)]));
      let create;
      if (available) {
        create = action(button('','thread-new',withSource(chat.id,compose)),'create');
        idleOnly(create,controls.busy);
        create.append(CognixIcon('plus'),element('span','',t('新建并提问','New thread')));
      }
      sections.push(group(t('关联对话','Linked chats'),links.map(item => turnRow(controls,item,false)),
        available ? t('暂无关联对话','No linked chats yet') :
        t('在项目对话中可新建独立线程。','Start independent threads in a project chat.'),create));
      const aside = action(iconButton('plus',t('开启旁聊'),'icon-btn thread-action',
        withSource(chat.id,window.CognixChatActions.openSideChat)),'aside');
      sections.push(group(t('旁聊','Side chats'),sides.map(item=>chatRow(item,inspect)),t('暂无旁聊','No side chats yet'),aside));
      const agents = runs.reverse().map(({id,agents}) => {
        const link = button('','thread-visit',event => inspect ? inspect('agents',id,t('子智能体','Subagents')) : CognixTasks.open(chat.id,id,event.currentTarget,true));
        const icons = element('span','run-agent-icons');
        icons.append(...agents.slice(0,4).map(CognixTasks.agentIcon));
        link.append(icons,element('span','thread-agent-count',CognixTasks.agentCount(agents)),CognixIcon('chevron-right'));
        return action(link,'run-'+id);
      });
      sections.push(group(t('子智能体','Subagents'),agents,t('暂无子智能体','No subagents yet')));
      return sections;
    });
  }

  function renderRelated(node,chat,{kind,id}) {
    const missing=()=>paint(node,null,()=>[element('p','thread-empty',t('此记录已不可用。','This record is unavailable.'))]);
    if (!readable(chat)) return missing();
    if (kind==='side') {
      const side=state.chats.find(item=>item.id===id && item.sideChat?.chatId===chat.id);
      if (!readable(side) || side.archived) return missing();
      const path=conversationPath(side).filter(item=>!item.inherited && ['assistant','user'].includes(item.role)).slice(-8);
      const rows=path.map(item=>({role:item.role,text:excerpt(item.text)}));
      paint(node,[id,rows],()=>{
        const visit=action(button(t('打开完整旁聊','Open side chat'),'wb-link',()=>jump(id)),'side');
        const turns=rows.map(item=>{
          const turn=element('section','wb-side-turn');
          turn.append(element('h4','',item.role==='user' ? t('你','You') : t('回复','Reply')),element('p','',item.text));
          return turn;
        });
        return [group(t('旁聊摘录','Side chat excerpts'),turns,t('暂无消息','No messages yet'),visit)];
      });
      return;
    }
    const reply=conversationPath(chat).find(item=>item.id===id && !item.inherited);
    if (!reply?.subagents?.length) return missing();
    const agents=CognixTasks.subagents(reply);
    paint(node,[id,agents],()=>{
      const details=action(button(t('查看运行记录','View run'),'wb-link',
        event=>CognixTasks.open(chat.id,id,event.currentTarget,true)),'run');
      const rows=agents.map((agent,index)=>{
        const row=element('div','thread-visit');
        row.append(CognixTasks.agentIcon(agent),element('span','thread-title',t('子智能体 {n}','Subagent {n}',{n:index+1})),
          element('span','thread-status',agent.status==='closed' ? t('已结束','Closed') : label(agent.status)));
        return row;
      });
      return [group(CognixTasks.agentCount(agents),rows,'',details)];
    });
  }

  function sync() {
    const chat = selected();
    if (!chat) return;
    renderComposer(chat);
    const panel = $('wbPanel-threads');
    const visible = panel && !panel.hidden && !$('workspaceDialog').hidden;
    const rows = $('messages').querySelectorAll('.message.assistant:has(.thread-receipt)');
    if (!visible && !rows.length) return;
    const controls = controlsFor(chat);
    if (visible) renderPanel(panel,chat,controls);
    if (!rows.length) return;
    const byId = new Map(chat.messages.map(item => [item.id,item]));
    for (const row of rows) {
      const reply = byId.get(row.dataset.id);
      if (reply) renderReply(row,chat,reply,controls);
    }
  }

  return {compose,open,jump,renderComposer,renderReply,renderPanel,renderRelated,sync,stopWaiting:CognixThreadActions.stopWaiting};
})();

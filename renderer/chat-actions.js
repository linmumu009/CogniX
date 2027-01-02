'use strict';

window.CognixChatActions = (() => {
  const t = (zh,en) => uiText(zh,en);
  const historyOn = () => window.CognixPrivacy?.settings.historyEnabled !== false;
  let sourceDisplay = '';

  function openSideChat(source,replyId) {
    if (source?.sealed || window.CognixVault?.has(source?.id)) return;
    if (!source || !historyOn()) {
      notice(t('旁聊需要开启历史记录。要进行不保存的对话，可打开临时聊天。',
        'Side chats require chat history. Use Temporary Chat for a conversation that stays unsaved.'));
      return;
    }
    const path = conversationPath(source,replyId ?? source.headId);
    const anchor = path.findLast(m => m.role === 'assistant' && m.status === 'done');
    const exchanges = sideChatContext(source,replyId);
    openModal(t('开启旁聊','Start a side chat'),body => {
      body.append(element('p','modal-note',t(
        '旁聊使用独立草稿、会话和默认工作目录。原对话可以继续运行。',
        'The side chat has its own draft, conversation and default folder. The original can keep running.')));
      if (exchanges.length) {
        body.append(element('p','modal-note',t(
          '可带入以下已完成问答的文字。原附件、项目资料、原生会话和运行权限留在原对话。',
          'You can bring the completed turns below as text. Attachments, project materials, native sessions and run permissions stay with the original.')),
        contextPreview(exchanges));
      }
      const actions = element('div','dialog-actions');
      actions.append(button(t('取消','Cancel'),'dialog-btn',closeModal),
        button(t('打开空白旁聊','Open a blank side chat'),exchanges.length ? 'dialog-btn' : 'dialog-btn primary',() => create(false)));
      if (exchanges.length) actions.append(button(t('带上文字开旁聊','Start with these excerpts'),
        'dialog-btn primary',() => create(true)));
      body.append(actions);
    });

    function create(carry) {
      if (!historyOn() || source.sealed || window.CognixVault?.has(source.id) || selected() !== source || !state.chats.includes(source)) {
        closeModal();notice(t('原对话或历史设置已变化，请重新打开旁聊。','The original chat or history setting changed. Open the side chat again.'));
        return;
      }
      const chat = createChat({harness:source.harness,model:source.model,providerId:source.providerId,
        providerRevision:source.providerRevision,reasoningEffort:source.reasoningEffort});
      chat.title = t('旁聊','Side chat') + ' · ' + source.title.slice(0,80);
      chat.scene = source.scene || (source.projectId ? 'work' : 'chat');
      chat.sideChat = {chatId:source.id,replyId:anchor?.id || null};
      if (carry) inheritExchanges(chat,exchanges.map(pair => ({...pair,harness:pair.harness || source.harness})),uid);
      state.chats.unshift(chat);
      closeModal();window.CognixNavigation.openConversation(chat.id,{newTab:true});
      void save(true);
    }
  }

  function renderSideChat(chat) {
    $('openSideChat').hidden = !historyOn();
    window.CognixProjectThreadUI?.renderComposer(chat);
    const place = $('sideChatSource');
    // Both share a return link, but only independently verified project
    // edges may reveal a source outside the attached side-chat path.
    const origin = chat.sideChat || window.CognixProjectThreads?.origin(chat);
    if (!origin || !historyOn()) {place.hidden = true;place.replaceChildren();sourceDisplay = '';return;}
    const {chatId,replyId} = origin;
    const source = state.chats.find(c => c.id === chatId);
    const answer = source?.messages.find(m => m.id === replyId);
    const protectedSource = source?.sealed || window.CognixVault?.has(chatId);
    const signature = JSON.stringify([Boolean(chat.sideChat),chatId,replyId,protectedSource,source?.title,Boolean(answer),document.documentElement.lang]);
    place.hidden = false;
    if (signature === sourceDisplay) return;
    sourceDisplay = signature;
    const label = element('span','',chat.sideChat ? t('旁聊','Side chat') : t('独立线程','Independent thread'));
    if (protectedSource) {place.replaceChildren(label,element('span','',t('原对话已受保护','The original chat is protected')));return;}
    if (!source) {place.replaceChildren(label,element('span','',t('本机找不到原对话','Original chat is unavailable on this device')));return;}
    const link = button(t('返回原对话','Return to original chat')+' · '+source.title,'context-link',() => {
      if (!chat.sideChat) return window.CognixProjectThreadUI.jump(chatId,replyId);
      window.CognixNavigation.openConversation(source.id);
      if (answer) {
        try {openProjectSource(source.id,answer.id);}
        catch (error) {notice(error.message);}
      } else if (replyId) {
        notice(t('原回答版本已不可用。','The original reply version is unavailable.'));
      }
    });
    place.replaceChildren(label,link);
  }

  function addFeedback(actions,chat,reply) {
    if (!historyOn()) return;
    const group = element('div','reply-feedback');
    group.setAttribute('role','group');
    group.setAttribute('aria-label',t('此回答版本的本机反馈','Local feedback for this reply version'));
    for (const [value,icon,label] of [['helpful','thumb-up',t('有帮助','Helpful')],['unhelpful','thumb-down',t('无帮助','Not helpful')]]) {
      const control = messageIconAction(icon,label,async () => {
        if (group.getAttribute('aria-busy') === 'true' || !historyOn() || !state.chats.includes(chat) || !chat.messages.includes(reply)) return;
        const previous = reply.feedback;
        const next = previous === value ? undefined : value;
        group.setAttribute('aria-busy','true');
        if (next) reply.feedback = next;else delete reply.feedback;
        if (await save(true)) {
          if (selected() === chat) {
            render();
            notice(next ? t('已保存此回答版本的反馈。','Saved feedback for this reply version.') : t('已清除此反馈。','Feedback removed.'));
          }
        } else {
          if (reply.feedback === next) {if (previous) reply.feedback = previous;else delete reply.feedback;}
          if (selected() === chat) render();
        }
      });
      control.setAttribute('aria-pressed',String(reply.feedback === value));
      group.append(control);
    }
    actions.append(group);
  }

  function commands(chat,query) {
    const rows = [];
    const add = (name,label,action) => rows.push({name,label,action});
    if (historyOn()) {
      add('aside',t('开启旁聊','Start a side chat'),() => openSideChat(chat));
      if (window.CognixProjectThreads?.available(chat)) {
        add('thread',t('新建独立线程并提问','Ask in a new thread'),() => window.CognixProjectThreadUI.compose(chat));
        if (window.CognixPrivacy?.settings.internalThreads)
          add('team',t('智能分工，先看方案','Plan a team before sending'),() => window.CognixThreadAdvisor.open(chat));
      }
      add('threads',t('查看关联对话与子智能体','View linked chats and subagents'),() => window.CognixProjectThreadUI.open());
      add('tasks',t('运行记录与审批','Runs and approvals'),() => CognixTasks.open());
      add('remote',t('远程运行与按对话同步','Remote runs and chat sync'),() => window.CognixRemote.open());
      if (chat.messages.length) add('share',t('预览并分享当前分支','Preview and share current branch'),
        () => window.CognixCollaboration.share({kind:'chat',id:chat.id}));
      add('projects',t('项目与 Space','Projects and Space'),() => openProjects());
      if (chat.projectId) add('context',t('选择本轮项目上下文','Choose project context for this turn'),showTurnContext);
      add('schedule',t('计划任务','Schedules'),() => window.CognixSchedules.open());
      add('workspace',t('打开代码工作区','Open code workspace'),() => window.CognixWorkspace.open('files'));
      if (!chat.sideChat && !activeIn(chat.id) &&
          currentWorkspacePath(chat).at(-1)?.sessionId && supportsSessionCompact(chat) &&
          /^\/[^\s]*$/.test($('prompt').value)) {
        add('compact',t('压缩当前会话上下文','Compact current session'),() => {
          const input = $('prompt');
          input.value = '/compact';
          input.dispatchEvent(new Event('input'));
          input.focus();
        });
      }
      if (chat.harness === 'codex' && !activeIn(chat.id) && window.CognixResearch?.available)
        add('web',t('本轮网页工具','Web tools for this turn'),() => CognixResearch.options(chat));
      const folder = $(chat.projectId ? 'composerProject' : 'pickFolder');
      if (!folder.disabled && folder.getClientRects().length)
        add('folder',t('选择工作目录','Choose working folder'),() => {folder.focus();void chooseComposerFolder(folder);});
      if (CognixTasks.supportsGoals(chat))
        add('goal',t('管理 Qwen 持续目标','Manage Qwen persistent goals'),() => CognixTasks.openGoal(chat));
    }
    add('temporary',t('临时聊天','Temporary Chat'),() => window.CognixTemporary.open());
    const needle = query.toLocaleLowerCase();
    return rows.filter(row => row.name.includes(needle) || row.label.toLocaleLowerCase().includes(needle))
      .map(row => ({...row,label:'/'+row.name+' · '+row.label}));
  }

  return {openSideChat,renderSideChat,addFeedback,commands};
})();

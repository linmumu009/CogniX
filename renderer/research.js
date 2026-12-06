'use strict';

window.CognixResearch = (() => {
  let choices = new WeakMap();
  const t = (zh,en,values) => window.CognixI18n.t(zh,en,values);
  const idle = () => ({mode:'native'});
  function choice(chat) {
    const saved = choices.get(chat);
    if (chat.harness !== 'codex' || !saved || saved.providerId !== chat.providerId ||
        saved.model !== chat.model || saved.revision !== chat.providerRevision) return idle();
    return saved.value;
  }
  const label = mode => mode === 'report' ? t('多来源报告','Multi-source report') :
    mode === 'search' ? t('联网检索','Web search') : mode === 'native' ? t('沿用 Codex 检索设置','Use Codex search settings') : t('关闭','Off');
  const errorText = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  async function openBrowser(chat,url) {
    if (!chat || !api?.browser || $('temporaryDialog').open) throw new Error(t('请从普通聊天打开网页浏览器。','Open the web browser from a regular chat.'));
    if (!await save(true)) throw new Error(t('请先保存当前对话后再打开浏览器。','Save the conversation before opening the browser.'));
    await api.browser.open({chatId:chat.id,...(url ? {url} : {})});
  }

  async function reference({chatId,attachment}) {
    if (window.CognixPrivacy.settings.historyEnabled === false || $('temporaryDialog').open) {
      throw new Error(t('临时聊天或关闭历史时无法向草稿添加网页。','Web references cannot be saved while using Temporary Chat or while chat history is off.'));
    }
    const chat = state.chats.find(c => c.id === chatId);
    if (!chat) throw new Error(t('目标聊天已删除。','The target chat was deleted.'));
    if (attachment?.kind !== 'text' || attachment.format !== 'url' || typeof attachment.name !== 'string' ||
        typeof attachment.text !== 'string' || !webAddress(attachment.text.split('\n')[0])) {
      throw new Error(t('网页引用无效。','Invalid web reference.'));
    }
    const file = {kind:'text',format:'url',name:attachment.name,text:attachment.text};
    attachToDraft(chat,file);
    if (!await save(true)) {
      const items = files(chat);
      if (items.includes(file)) {
        pendingFiles.set(chat.id,items.filter(item => item !== file));
        refreshMaterials(chat);
      }
      throw new Error(t('未能保存网页引用，请重试。','Could not save the reference. Try again.'));
    }
    if (!state.chats.includes(chat)) throw new Error(t('目标聊天已删除。','The target chat was deleted.'));
    if (chat === selected()) notice(t('已将网页快照加入本轮草稿。','Page snapshot added to this draft.'));
  }

  function webAddress(raw) {
    return window.CognixAnswerResults.webAddress(raw);
  }

  function modeSelect(id,initial) {
    const field = element('label','research-setting',t('Codex 内置联网检索','Built-in Codex web search'));
    const select = element('select','modal-input');
    select.id = id;
    for (const key of ['native','off','search','report']) {
      const option = element('option','',label(key));
      option.value = key;
      select.append(option);
    }
    select.value = initial;
    field.append(select);
    return {field,select};
  }

  function retryChoice(form,chat) {
    if (chat.harness !== 'codex') return () => ({mode:'off'});
    const {field,select} = modeSelect('retryResearchMode','off');
    form.append(field);
    return () => ({mode:select.value});
  }

  function options(chat) {
    openModal(t('本轮网页工具','Web tools for this turn'),body => {
      const pane = element('div','research-settings');
      body.append(pane);
      if (chat.harness === 'codex') {
        const current = choice(chat);
        const {field,select} = modeSelect('researchMode',current.mode);
        pane.append(field,element('p','modal-note',t('「关闭」会禁用本轮 Codex 内置检索。MCP 检索服务使用「扩展与助手」中的开关。多来源报告会要求对照独立来源并列出依据。','Off disables built-in Codex search for this turn. Manage MCP search services in Extensions and assistants. A multi-source report asks Codex to compare independent sources and cite its evidence.')));
        const toolField = element('label','research-setting',t('允许 Codex 读取和定位文字的标签','Tab Codex may read and highlight text in'));
        const tabs = element('select','modal-input');
        tabs.id = 'researchTab';
        const noTab = element('option','',t('不使用标签工具','No browser tab tools'));
        noTab.value = '';
        tabs.append(noTab);toolField.append(tabs);pane.append(toolField);
        const help = element('p','modal-note');
        const last = conversationPath(chat).at(-1);
        const older = Boolean(last?.sessionId && !last.browserToolRegistered);
        help.textContent = older ? t('这个已有的 Codex 会话尚未登记网页工具。可在新聊天或分支使用标签读取。当前会话仍可检索和手工引用。','This Codex session predates the browser tool. Start a new or branched chat to read tabs. Search and manual references are available here.') :
          t('在浏览器的权限面板授权标签，再为本轮选择它。Codex 可读取可见文字，或在页内查找并标亮短文本。可随时撤销。','Grant access to a tab in the browser and select it for this turn. Codex may read visible text or find and highlight a short passage. You can revoke access at any time.');
        pane.append(help);
        let available = [];
        tabs.disabled = true;
        const feedback = element('p','form-error'); feedback.setAttribute('role','status');
        if (!older && api?.browser) api.browser.grants({chatId:chat.id}).then(rows => {
          if (!tabs.isConnected) return;
          available = rows;
          for (const row of rows) {
            const option = element('option','',[row.title,row.origin].filter(Boolean).join(' · '));
            option.value = row.tabId;
            tabs.append(option);
          }
          tabs.disabled = !rows.length;
          if (current.browserTool && rows.some(row => row.tabId === current.browserTool.tabId && row.origin === current.browserTool.origin &&
              row.grantId === current.browserTool.grantId)) {
            tabs.value = current.browserTool.tabId;
          }
        }).catch(e => {feedback.textContent = errorText(e);});
        const apply = button(t('应用到本轮','Apply to this turn'),'dialog-btn primary',() => {
          const tab = available.find(row => row.tabId === tabs.value);
          const value = {mode:select.value,...(tab ? {browserTool:{tabId:tab.tabId,origin:tab.origin,grantId:tab.grantId}} : {})};
          choices.set(chat,{providerId:chat.providerId,model:chat.model,revision:chat.providerRevision,value});
          closeModal();syncSend();$('prompt').focus();
        });
        apply.id = 'applyResearch';
        pane.append(feedback,apply);
      } else pane.append(element('p','modal-note',t('当前版本已为 Codex 接入逐轮检索、标签读取与页内定位。这个智能体可以接收手工引用的网页快照。','This version offers turn-by-turn search, tab reading and text highlighting with Codex. This harness can receive manually attached web snapshots.')));
      const actions = element('div','dialog-actions');
      actions.append(button(t('网页浏览器','Web browser'),'dialog-btn',() => {
        openBrowser(chat).then(closeModal).catch(e => notice(errorText(e)));
      }),button(t('研究记录','Research history'),'dialog-btn',history));
      pane.append(actions);
    },{anchor:$('researchOptions')});
  }

  function sync(chat,busy) {
    const control = $('researchOptions'), current = choice(chat);
    control.disabled = busy;
    const detail = [
      current.mode === 'off' ? t('检索已关','Search off') : current.mode !== 'native' && label(current.mode),
      current.browserTool && t('标签工具','Tab tools'),
    ].filter(Boolean).join(' · ');
    control.dataset.active = String(Boolean(detail));
    if (detail) control.setAttribute('aria-description',detail);
    else control.removeAttribute('aria-description');
    const hint = [control.getAttribute('aria-label'),detail].filter(Boolean).join(' · ');
    control.dataset.surfaceHint = hint;
    if (busy) control.title = hint;
    else control.removeAttribute('title');
  }

  function brief(mode,prompt) {
    if (!['search','report'].includes(mode)) return prompt;
    const instruction = mode === 'report' ?
      'Use web search to compare independent sources relevant to this question. Write a report in the user’s language with findings, supporting links next to claims, disagreements and gaps. If search or evidence is unavailable, say so.' :
      'Use web search for this question. Cite the pages you used with Markdown links and clearly identify anything you could not verify.';
    return instruction+'\n\n'+prompt;
  }

  function record(message,event) {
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

  function history() {
    openModal(t('研究记录','Research history'),body => {
      const items = state.chats.flatMap(chat => chat.messages.filter(m => m.research)
        .map(message => ({chat,message}))).sort((a,b) => (b.message.startedAt || 0)-(a.message.startedAt || 0));
      const list = element('div','research-records');
      if (!items.length) list.append(element('p','modal-note',t('还没有研究记录。可在输入框的网页工具中选择联网检索或多来源报告。','No research history yet. Choose Web search or Multi-source report in the composer’s Web tools.')));
      for (const {chat,message} of items) {
        const question = chat.messages.find(m => m.id === message.parentId);
        const control = button('','dialog-option',() => report(chat,message));
        const when = Number.isFinite(message.startedAt) ? new Date(message.startedAt).toLocaleString(window.CognixI18n.language) : '';
        const summary = [chat.title,label(message.research.mode),when,status(message)].filter(Boolean).join(' · ');
        control.append(element('strong','',question?.text || chat.title),element('small','',summary));
        list.append(control);
      }
      body.append(list);
    });
  }

  function status(message) {
    if (message.status === 'pending') return t('研究进行中','Research in progress');
    if (message.status === 'cancelled') return t('研究已中断','Research interrupted');
    if (message.status === 'error') return t('本轮运行失败','This turn failed');
    if (message.research.actions.some(item => item.status === 'done')) return t('已收到回复和上游检索记录','Reply and harness search activity received');
    return t('已收到回复，尚无已完成的上游检索记录','Reply received without a completed search event from the harness');
  }

  let reportView;

  function updateReport(message) {
    const view = reportView;
    if (!view?.pane.isConnected || view.message.id !== message.id || !$('modal').open) return;
    const count = message.research.actions.length;
    const description = status(message);
    if (view.status.textContent !== description) view.status.textContent = description;
    const label = count ? t('检索步骤 {n}','Search steps {n}',{n:count}) : '';
    if (view.count.textContent !== label) view.count.textContent = label;
    if (view.pending && message.status !== 'pending') {
      view.pending = false;
      queueMicrotask(() => {
        if (view.pane.isConnected && $('modal').open)
          report(view.chat,message,{scroll:$('modal').scrollTop,activityOpen:view.activity.open});
      });
    }
  }

  function report(chat,message,reading = {}) {
    const heading = message.research.mode === 'report' ? t('研究报告','Research report') : t('研究记录','Research history');
    openModal(heading,body => {
      const pane = element('section');pane.id = 'researchReport';
      const question = chat.messages.find(m => m.id === message.parentId && m.role === 'user');
      const attachments = question?.attachments || [];
      const summary = element('div','research-summary');
      const stateLine = element('div','research-state-line');
      const stateText = element('span','research-status',status(message));
      stateText.setAttribute('role','status');
      const count = element('span','research-count');
      if (message.research.actions.length) count.textContent = t('检索步骤 {n}','Search steps {n}',{n:message.research.actions.length});
      stateLine.dataset.state = message.status || 'done';
      stateLine.append(CognixIcon(message.status === 'error' ? 'alert' : message.status === 'pending' ? 'history' : 'globe'),stateText,count);
      const title = element('p','research-question',question?.text || chat.title);
      title.tabIndex = -1;title.dataset.modalFocus = '';
      summary.append(title,stateLine);
      if (message.status === 'pending') {
        const progress = element('progress','research-progress');
        progress.setAttribute('aria-label',t('研究进行中','Research in progress'));
        summary.append(progress);
      }
      if (message.note && message.status === 'error') summary.append(element('p','form-error',message.note));

      function viewSource(control,open) {
        const dialog = $('modal');
        const scroll = dialog.scrollTop;
        open(() => {
          openModal(heading,container => container.append(pane),{surface:'research-report'});
          reportView = view;
          control.focus({preventScroll:true});
          dialog.scrollTop = scroll;
          updateReport(message);
        });
      }

      const columns = element('div','research-columns');
      const article = element('article','research-reading');
      const evidence = element('aside','research-evidence');
      evidence.setAttribute('aria-label',t('报告来源','Report sources'));
      evidence.tabIndex = -1;
      const sources = new Map();
      function link(name,address,listed = false) {
        const url = webAddress(address);
        if (!url) return null;
        if (listed && !sources.has(url.href)) sources.set(url.href,name);
        return button(name,'answer-link',event => viewSource(event.currentTarget,onReturn =>
          window.CognixAnswerResults.showWeb(url,name,'',chat,null,null,{onReturn})));
      }
      function snapshot(file,label,style) {
        return button(label,style,event => viewSource(event.currentTarget,onReturn =>
          showAttachment(file,chat,true,{onReturn})));
      }
      if (message.text) article.append(window.CognixMarkdown.render(message.text,{
        link:(name,address) => link(name,address,true),
        citation:(index,literal) => attachments[index-1] ? snapshot(attachments[index-1],literal,'answer-citation') : null,
      }));
      else article.append(element('p','research-empty',message.status === 'pending' ?
        t('收到正文后会显示在这里。','The report will appear here as text becomes available.') :
        t('这一轮没有可阅读的正文。','There is no report text for this turn.')));

      function list(parent,title,css) {
        const ul = element('ul','research-list '+css);
        parent.append(element('h3','',title),ul);
        return ul;
      }
      const activity = element('details','research-trace');
      activity.open = reading.activityOpen ?? message.status === 'pending';
      activity.append(element('summary','',t('上游检索过程','Harness search activity')));
      if (message.research.actions.length) {
        const steps = element('ol','research-list research-activity');
        const verbs = {search:t('搜索','Search'),open:t('打开网页','Open page'),find:t('页内查找','Find on page'),unknown:t('网页检索','Web search')};
        for (const item of message.research.actions) {
          const row = element('li');
          const state = item.status === 'done' ? t('完成','Completed') : item.status === 'error' ? t('失败','Failed') :
            message.status === 'pending' ? t('进行中','In progress') : t('未收到完成事件','Completion unconfirmed');
          const meta = element('div','research-step');
          meta.append(element('strong','',verbs[item.action]),element('span','research-step-status',state));
          row.append(meta);
          if (item.via === 'mcp') row.append(element('small','','MCP · '+[item.server,item.tool].filter(Boolean).join(' / ')));
          for (const query of item.queries) row.append(element('small','',query));
          if (item.pattern) row.append(element('small','',item.pattern));
          const url = item.url && webAddress(item.url);
          if (url) row.append(link(url.href,url.href));
          if (item.sources?.length) {
            const details = element('details','answer-sources');
            details.append(element('summary','',t('搜索返回的候选网页','Pages returned by search')+' · '+item.sources.length));
            const ul = element('ul');
            for (const raw of item.sources) {
              const candidate = webAddress(raw);
              if (!candidate) continue;
              const li = element('li');li.append(link(candidate.href,candidate.href));
              ul.append(li);
            }
            details.append(ul);row.append(details);
          }
          steps.append(row);
        }
        activity.append(steps);
      } else activity.append(element('p','research-empty',t('暂未收到检索步骤。','No search steps have been received.')));
      article.append(activity);

      if (sources.size) {
        const links = list(evidence,t('回答列出的网页来源','Web sources cited in the reply'),'research-report-sources');
        for (const [address,name] of sources) {
          const url = webAddress(address);
          const row = element('li');
          const control = link(name,address);
          control.prepend(CognixIcon('globe'));
          row.append(control,element('small','',url.hostname));
          links.append(row);
        }
      }
      const sent = attachments.filter(f => f.format === 'url');
      if (sent.length) {
        const inputs = list(evidence,t('发送时的网页快照','Web snapshots sent with the question'),'research-input-sources');
        for (const file of sent) {
          const row = element('li'),control=snapshot(file,file.name,'answer-source');
          control.prepend(CognixIcon('quote'));
          row.append(control);inputs.append(row);
        }
      }
      const actions = element('div','research-footer');
      if (message.status === 'pending') actions.append(button(t('刷新研究记录','Refresh research history'),'dialog-btn',
        () => report(chat,message,{scroll:$('modal').scrollTop,activityOpen:activity.open})));
      actions.append(button(t('全部研究记录','All research history'),'dialog-btn',history));

      columns.append(article);
      if (evidence.childElementCount) {
        columns.append(evidence);
        const jump = button(t('查看来源','Go to sources'),'dialog-btn research-jump',() => {
          evidence.focus({preventScroll:true});
          evidence.scrollIntoView({block:'start'});
        });
        jump.prepend(CognixIcon('arrow-down'));summary.append(jump);
      }
      pane.append(summary,columns,actions);body.append(pane);
      const view = {pane,chat,message,activity,status:stateText,count,pending:message.status === 'pending'};
      reportView = view;
    },{surface:'research-report'});
    $('modal').scrollTop = reading.scroll || 0;
  }

  function wire() {
    $('modal').addEventListener('close',() => {if (!$('modal').open) reportView = null;});
    $('modal').addEventListener('cancel',event => {
      const back = $('modalBody').querySelector('[data-research-return]');
      if (!back || $('modal').dataset.surface !== 'research-source') return;
      event.preventDefault();back.click();
    });
    $('openBrowser').onclick = () => openBrowser(selected()).catch(e => notice(errorText(e)));
    const control = $('researchOptions');
    if (api?.browser) {
      control.hidden = false;
      control.onclick = () => options(selected());
    }
    document.addEventListener('cognix:privacy',event => {
      if (event.detail?.historyEnabled === false) {
        choices = new WeakMap();
        if (selected()) syncSend();
      }
    });
    api?.browser?.onReference(reference);
  }
  return {openBrowser,history,report,retryChoice,choice,clear:chat => choices.delete(chat),sync,brief,record,updateReport,wire};
})();

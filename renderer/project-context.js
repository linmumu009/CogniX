'use strict';

function memoryPermitted(chat) {
  return !chat?.temporary && globalThis.CognixPrivacy?.settings.memoryEnabled !== false;
}

function permittedContextFiles(items, chat, allowMemory = memoryPermitted(chat)) {
  return allowMemory ? items : items.filter(file => !['memory','personal'].includes(file.projectContext?.key));
}

function projectContextChoices(project, personalMemory, libraryItems, allowMemory = true) {
  const choices = [];
  function addText(key, label, text, source) {
    if (text?.trim()) choices.push({key,label,text,source});
  }
  if (project) {
    addText('instructions','项目指令',project.instructions);
    if (allowMemory) addText('memory','项目记忆',project.memory);
    const linked = new Set(project.materialIds);
    for (const item of libraryItems) {
      if (!item.trashed && linked.has(item.id)) {
        choices.push({key:'material:' + item.id,label:'共享资料 · ' + item.name,materialId:item.id});
      }
    }
    for (const page of project.pages) {
      addText('page:' + page.id,(page.source ? '回答来源 · ' : 'Space 页面 · ') + page.title,page.text,page.source);
    }
  }
  if (allowMemory) addText('personal','个人记忆',personalMemory);
  return choices;
}

async function projectSnapshot(choice, project, libraryGet) {
  const file = choice.materialId ? await libraryGet(choice.materialId) :
    {kind:'text',name:choice.label,text:choice.text};
  const projectContext = {key:choice.key,projectId:project?.id || null,projectName:project?.name || ''};
  if (choice.source) projectContext.source = {...choice.source};
  return {...file,projectContext};
}

function renderProjectContext(chat) {
  const control = $('pickProjectContext');
  const count = permittedContextFiles(files(chat),chat).filter(file => file.projectContext).length;
  control.hidden = !api || Boolean(chat.projectId) || (!(memoryPermitted(chat) && state.projectCatalog?.personalMemory) && !count);
  const target = provider(chat.harness).name;
  const selection = count ? uiText('已选 {count} 项','{count} selected').replace('{count}',count) : uiText('未选择','None selected');
  control.firstElementChild.textContent = uiText('本轮上下文','Turn context') + (count ? ' · ' + count : '');
  control.title = uiText('发给 {agent} 的本轮上下文','Turn context for {agent}').replace('{agent}',target) + ' · ' + selection;
  control.setAttribute('aria-label',control.title);
}

function wireProjectContext() {
  document.addEventListener('cognix:privacy',() => {
    if (selected()) renderFiles();
  });
  $('pickProjectContext').onclick = showTurnContext;
}

function showTurnContext() {
  const chat = selected(), catalog = state.projectCatalog;
  if (!chat || !catalog) {notice(uiText('未能读取项目上下文，请重新打开项目。','Could not load project context. Reopen the project.')); return;}
  const project = catalog.projects.find(item => item.id === chat.projectId);
  if (chat.projectId && !project) {notice(uiText('当前项目不可用，请重新选择项目。','This project is unavailable. Choose a project again.')); return;}
  openProjectContext(chat,project,catalog.personalMemory);
}

function openProjectContext(chat, project, personalMemory) {
  const projectId = project?.id || null;
  const target = provider(chat.harness).name;
  const original = new Map(permittedContextFiles(files(chat),chat).filter(f => f.projectContext?.projectId === projectId)
    .map(f => [f.projectContext.key,f]));
  openModal(uiText('选择本轮上下文','Choose context for this turn'), body => {
    const list = element('div','project-context-list');
    const error = element('p','form-error');
    error.setAttribute('role','alert');
    const summary = element('p','modal-note');
    summary.setAttribute('role','status');
    const selectedChoices = new Map();
    const apply = button(uiText('应用到本轮','Apply to this turn'),'dialog-btn primary',applySelection);
    apply.disabled = true;
    const actions = element('div','dialog-actions');
    actions.append(button(uiText('取消','Cancel'),'dialog-btn',closeModal),apply);
    body.append(element('p','modal-note',(project ? uiText('项目「'+project.name+'」','Project “'+project.name+'”') : uiText('独立对话','Standalone chat')) +
      uiText(' · 勾选的材料将随下一条消息发给 '+target+'。同一 CLI 会话可能保留此前收到的内容。',
        ' · Checked items will be sent to '+target+' with your next message. An existing CLI session may retain earlier context.')),list,summary,error,actions);
    const current = () => list.isConnected && $('modal').open &&
      selected() === chat && (chat.projectId || null) === projectId;
    let preview, previewButton;

    const snapshot = choice => original.get(choice.key) || projectSnapshot(choice,project,id => api.libraryGet(id));
    const report = err => {error.textContent = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');};
    function selectionSummary() {
      const other = files(chat).filter(f => !f.projectContext).length;
      summary.textContent = uiText('已选 '+selectedChoices.size+' 项上下文',selectedChoices.size+' context items selected') +
        (other ? uiText('，另有 '+other+' 份草稿附件',', plus '+other+' draft attachments') : '') +
        uiText('。每轮最多 5 份，文字合计 256 KiB。','. Each turn supports five attachments and 256 KiB of text.');
    }

    async function togglePreview(row, control, choice) {
      const wasOpen = previewButton === control;
      previewButton?.setAttribute('aria-expanded','false');
      preview?.remove();
      previewButton = null;
      if (wasOpen) return;
      previewButton = control;
      control.setAttribute('aria-expanded','true');
      const pane = element('div','project-context-preview',uiText('正在读取…','Loading…'));
      preview = pane;
      row.append(pane);
      try {
        const file = await snapshot(choice);
        if (!current() || !pane.isConnected) return;
        if (file.kind === 'image') {
          const img = element('img','attachment-image');
          img.alt = file.name;
          img.src = file.dataUrl || (await api.loadImage(file)).dataUrl;
          if (!current() || !pane.isConnected) return;
          pane.replaceChildren(element('p','modal-note',deliveryFor(chat,[file]).note),img);
        } else if (file.kind === 'document') {
          pane.replaceChildren(); previewOriginalPdf(file,pane);
        } else {
          const pre = element('pre','attachment-text',file.text);
          pre.tabIndex = 0;
          pane.replaceChildren(pre);
        }
      } catch (err) {pane.textContent = ''; report(err);}
    }

    function addChoice(choice) {
      const row = element('div','project-context-row');
      const label = element('label','project-context-label');
      const check = element('input');
      check.type = 'checkbox';
      check.checked = original.has(choice.key);
      if (check.checked) selectedChoices.set(choice.key,choice);
      check.onchange = () => {
        if (check.checked) selectedChoices.set(choice.key,choice);
        else selectedChoices.delete(choice.key);
        error.textContent = '';
        selectionSummary();
      };
      // Translate the application-owned label before its separator, leaving titles and filenames intact.
      const split = choice.label.indexOf(' · ');
      const prefix = split < 0 ? choice.label : choice.label.slice(0,split);
      const labels = {'项目指令':'Project instructions','项目记忆':'Project memory','个人记忆':'Personal memory',
        '共享资料':'Shared material','回答来源':'Reply source','Space 页面':'Space page','已选快照':'Selected snapshot'};
      const display = uiText(prefix,labels[prefix])+(split < 0 ? '' : choice.label.slice(split));
      label.append(check,element('span','',display));
      const control = button(uiText('预览','Preview'),'message-action',() => togglePreview(row,control,choice));
      control.setAttribute('aria-label',uiText('预览','Preview ') + display);
      control.setAttribute('aria-expanded','false');
      row.append(label,control);
      list.append(row);
    }

    async function populate() {
      let items = [];
      if (project?.materialIds.length) {
        list.textContent = uiText('正在读取共享资料…','Loading shared materials…');
        try {items = (await api.libraryList()).items;}
        catch (err) {report(err);}
        if (!current()) return;
      }
      list.replaceChildren();
      const choices = projectContextChoices(project,personalMemory,items,memoryPermitted(chat));
      const available = new Set(choices.map(choice => choice.key));
      for (const [key,file] of original) {
        if (!available.has(key)) choices.push({key,label:'已选快照 · ' + file.name});
      }
      for (const choice of choices) addChoice(choice);
      if (!choices.length) list.append(element('p','modal-note',uiText('暂无可选内容。可在「项目与 Space」中添加资料或填写记忆。','No context is available. Add materials or memory in Projects and Spaces.')));
      selectionSummary();
      apply.disabled = false;
    }

    async function applySelection() {
      if (!current() || apply.disabled) return;
      if (selectedChoices.size > maxAttachments) {error.textContent = uiText('每条消息最多添加 5 份材料。','A message can include up to five attachments.'); return;}
      apply.disabled = true;
      list.inert = true;
      error.textContent = '';
      try {
        const next = await Promise.all([...selectedChoices.values()].map(snapshot));
        if (!current()) return;
        const retained = files(chat).filter(file => !file.projectContext);
        replaceDraftFiles(chat,[...retained,...permittedContextFiles(next,chat)]);
        closeModal();
      } catch (err) {report(err);}
      finally {list.inert = false; apply.disabled = false;}
    }
    void populate();
  });
}

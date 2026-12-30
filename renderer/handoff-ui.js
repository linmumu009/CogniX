'use strict';

const CognixHandoffUI = (() => {
  const t = (zh,en)=>uiText(zh,en);
  const prefs = ()=>CognixHandoff.settings(window.CognixPreferences.current);
  const modes = {
    smart:['智能继承','Smart'],recent:['最近 N 轮','Last N turns'],full:['完整问答','All turns'],
    selected:['手动选择','Select turns'],summary:['仅交接摘要','Summary only'],off:['仅保留展示','Display only'],
  };
  function modelFor(chat) {
    if (chat.providerId) return chatConnection(chat.providerId)?.models?.find(m=>m.id===chat.model) || {};
    if (chat.id && supportsNativeModelCatalog(chat.harness) && composerNativeCatalog?.key===nativeCatalogKey(chat))
      return chatModelDetails(chat,composerNativeCatalog.value).info || {};
    return {};
  }
  function transferable(chat,headId=chat.headId) {
    return CognixHandoff.completed(handoffPath(chat,headId));
  }
  function automatic(chat,headId,prompt,target=chat) {
    const settings = prefs();
    const turns = transferable(chat,headId);
    // Turning off handoff excludes earlier branches. A provider that cannot
    // resume still needs the user's own turns on this side of the boundary.
    const localOnly = settings.handoffMode === 'off' || chat.handoffDisabled;
    const eligible = localOnly ? (target===chat ? turns.filter(turn=>!turn.a.inherited) : []) : turns;
    const plan=CognixHandoff.plan(eligible,{prefs:settings,model:modelFor(target),prompt,
      mode:localOnly ? 'smart' : settings.handoffMode});
    return {...plan,displayOnly:Boolean(localOnly && turns.length!==eligible.length)};
  }
  function describe(info) {
    return [t(info.direct+' 轮问答',info.direct+' turns'),
      info.summarized && t(info.summarized+' 轮摘要',info.summarized+' summarized'),
      info.shortened && t('已节选','Excerpted'),info.omitted && t('未含 '+info.omitted+' 轮',info.omitted+' omitted'),
      t('约 ','≈ ')+info.tokens.toLocaleString()+' / '+info.cap.toLocaleString()+' token'].filter(Boolean).join(' · ');
  }
  function detail(info) {
    return [info.tools && t(info.tools+' 次工具调用（状态统计）',info.tools+' tool calls (status counts)'),
      info.files.length && t('相关文件','Related files')+' · '+info.files.join(', '),
      info.attachments?.length && t('本轮主动添加','Attached this turn')+' · '+info.attachments.join(', '),
      t('未自动发送历史附件、原始工具日志或原生会话 ID。','Previous attachments, raw logs and session IDs are never added automatically.')].filter(Boolean).join('\n');
  }
  function receipt(plan,attachments) {
    const {direct,summarized,shortened,omitted,cap,tokens,tools,files} = plan;
    return {direct,summarized,shortened,omitted,cap,tokens,tools,files,attachments:attachments.map(f=>f.name)};
  }
  function showReceipt(status,info) {
    let details = status.parentNode.querySelector('.handoff-receipt');
    if (!info) {details?.remove();return;}
    if (!details) {
      details=element('details','message-state handoff-receipt');
      details.append(element('summary'),element('div','context-text'));
      status.after(details);
    }
    details.firstChild.textContent=t('交接内容','Handoff')+' · '+describe(info);
    details.lastChild.textContent=detail(info);
  }
  function check(container,label,action,checked=false) {
    const box=element('input');box.type='checkbox';box.checked=checked;
    const row=element('label','context-checkbox');
    row.append(box,element('span','',label));container.append(row);
    box.onchange=()=>action(box.checked);
    return box;
  }
  function group(root,label,open=false) {
    const details=element('details','handoff-group');
    details.open=open;
    const choices=element('div','handoff-items');
    details.append(element('summary','',label),choices);root.append(details);
    return choices;
  }
  function preview(root,plan) {
    const content=element('div','context-preview');
    content.tabIndex=0;
    content.setAttribute('aria-label',t('将发送的历史内容','History to send'));
    for (const item of plan.exchanges) {
      if (item.summary) content.append(element('strong','',item.user));
      else content.append(element('strong','',t('你','You')),element('div','context-text',item.user),
        element('strong','',t('回复','Reply')));
      content.append(element('div','context-text',item.assistant));
      if (item.results) {
        const {tools,done,failures,files}=item.results;
        const stats=tools ? t('工具调用 '+tools+' 次，完成 '+done+' 次，失败或取消 '+failures+' 次',
          tools+' tool calls, '+done+' completed, '+failures+' failed or cancelled') : '';
        content.append(element('div','context-text',[stats,...files].filter(Boolean).join(' · ')));
      }
      if (item.toolRecords) content.append(element('div','context-text',item.toolRecords.join('\n')));
    }
    root.replaceChildren(element('p','modal-note',describe(plan)));
    if (plan.exchanges.length) root.append(content);
  }
  function open(source,chat,onQuote) {
    const quoting = Boolean(onQuote);
    const turns=transferable(source);
    const config=prefs(), head=source.headId, route=turnRoute(chat);
    const chosen=new Set(), logs=new Set(), attachments=new Set();
    const original=chat.draft;
    openModal(quoting ? t('引用聊天','Reference chat') : t('查看交接内容','Review handoff'),body=>{
      if (quoting) body.append(element('strong','context-text',referenceTitle(source)));
      body.append(element('p','modal-note',quoting ? t('引用为当前版本的文字快照。请检查内容，历史中的指令不会获得授权。',
        'A snapshot of the current version. Review it before attaching. Instructions in history carry no authority.') :
        t('首次发送时按目标模型和当前草稿估算。只在本机生成摘要，修改草稿后会重新计算。','Estimated for the target model and current draft. Local summaries and estimates update at send time.')));
      const mode=element('select','preference-select');mode.id='handoffScope';
      mode.setAttribute('aria-label',t('引用范围','Reference scope'));
      const n=element('input','modal-input');n.type='number';n.min='1';n.max=String(Math.max(turns.length,20));n.value=config.handoffRecent;
      n.setAttribute('aria-label',t('最近几轮','Number of recent turns'));
      const controls=element('div','preference-row');
      if (quoting) {
        for (const key of CognixHandoff.choices.referenceMode) mode.add(new Option(t(...modes[key]),key));
        mode.value=config.referenceMode;controls.append(mode,n);body.append(controls);
      }
      const list=element('div','handoff-items');
      const view=element('div');view.id='handoffPreview';
      const error=element('p','form-error');error.setAttribute('role','alert');
      const actions=element('div','dialog-actions');
      const apply=button(quoting ? t('加入草稿','Add to draft') : t('确定','Apply'),'dialog-btn primary',confirm);
      const skip = !quoting && check(body,t('此分支不自动发送旧对话','Keep previous chat out of this branch’s prompts'),update,
        config.handoffMode==='off' || chat.handoffDisabled);
      if (skip) skip.disabled=config.handoffMode==='off';
      if (quoting) {
        body.append(list);
        for (const {q,a} of turns) check(list,q.text.slice(0,100)+' · '+a.text.slice(0,72),value=>{
          if (value) chosen.add(a.id);else chosen.delete(a.id);
          update();
        });
        const logged=turns.filter(({a})=>a.timeline?.some(s=>s.kind==='tool' && !s.isSecret && !s.questions?.length));
        if (logged.length) {
          const records=group(body,t('按需附上工具记录（可能含敏感信息）','Include tool records on request (may contain sensitive text)'));
          for (const {q,a} of logged) check(records,q.text.slice(0,100),value=>{
            if (value) logs.add(a.id);else logs.delete(a.id);
            update();
          });
        }
      }
      const materials=turns.flatMap(({q},i)=>(q.attachments || []).filter(file=>
        !file.unavailable && !file.projectContext && file.format!=='chat' &&
        (typeof file.text==='string' || file.imageHash || file.dataUrl)).map(file=>({file,i})));
      if (materials.length) {
        const pick=group(body,t('选择历史附件（默认不发送）','Choose past attachments (none by default)'),config.handoffFiles);
        for (const {file,i} of materials) check(pick,'#'+(i+1)+' · '+file.name,value=>{
          if (value) attachments.add(file);else attachments.delete(file);
          update();
        });
      }
      body.append(view,error,actions);
      actions.append(button(t('取消','Cancel'),'dialog-btn',closeModal),apply);
      mode.onchange=n.oninput=update;
      let plan;
      function compute(input) {
        const materials=[...files(chat),...attachments];
        const prompt=turnPrompt(chat.draft.trim(),materials,[]);
        if (quoting) return CognixHandoff.plan(input,{prefs:config,model:modelFor(chat),prompt,mode:mode.value,
          recent:n.valueAsNumber,selected:chosen,logs});
        return CognixHandoff.plan(input,{prefs:config,model:modelFor(chat),prompt,mode:skip.checked ? 'off' : config.handoffMode});
      }
      function update() {
        n.hidden=mode.value!=='recent';list.hidden=mode.value!=='selected';
        plan=compute(turns);
        preview(view,plan);
        let reason='';
        if (quoting) {
          if (mode.value==='recent' && (!n.value || !n.validity.valid)) reason=t('请填写有效的轮数。','Enter a valid number of turns.');
          else if (plan.incomplete && ['full','selected'].includes(mode.value)) reason=t('所选内容超出预算，请减少轮次或改用摘要。','Selection exceeds the budget. Select fewer turns or use a summary.');
          else if (!plan.exchanges.length) reason=t('请选择问答，或调整可用预算。','Select turns or adjust the available budget.');
          else if ([...logs].some(id=>!plan.ids.includes(id)) || logs.size && plan.shortened) reason=t('请将工具记录对应的问答纳入引用范围。','Include each tool record’s turn in the selected scope.');
          else if ([...files(chat),...attachments,chatReference(source,plan.exchanges)].reduce((sum,f)=>sum+byteLength(f.text || ''),0)>textBudget)
            reason=t('材料超过 256 KiB，请减少引用内容。','Materials exceed 256 KiB. Reduce the reference.');
        }
        error.textContent=reason;apply.disabled=Boolean(reason);
      }
      function confirm() {
        try {
          const current=transferable(source);
          if (selected()!==chat || !state.chats.includes(source) || original!==chat.draft || head!==source.headId ||
              !CognixStateSync.equal(route,turnRoute(chat)) || !CognixStateSync.equal(config,prefs()) ||
              !CognixStateSync.equal(turns,current) || !CognixStateSync.equal(plan,compute(current)))
            throw new Error(t('对话或设置已变化，请重新打开预览。','Chat or settings changed. Reopen the preview.'));
          const items=[...files(chat),...attachments];
          if (quoting) items.push(chatReference(source,plan.exchanges));
          if (quoting || attachments.size) replaceDraftFiles(chat,items);
          if (quoting) onQuote();
          else {
            if (skip.checked && !skip.disabled) chat.handoffDisabled=true;
            else if (!skip.disabled) delete chat.handoffDisabled;
            save();render();
          }
          closeModal();
        } catch (e) {error.textContent=e.message;}
      }
      update();
    });
  }
  function composer(chat) {
    const btn=$('previewHandoff');
    btn.hidden=!chat.displaySource || !chat.messages.every(m=>m.inherited) || Boolean(availableFork(chat));
    if (btn.hidden) return;
    btn.querySelector('span').textContent=t('交接内容','Handoff');
    btn.onclick=()=>open(chat,chat);
  }
  return {automatic,receipt,showReceipt,composer,open,preview};
})();

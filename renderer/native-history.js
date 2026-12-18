'use strict';

window.CognixNativeHistory = (() => {
  const t = (zh,en) => uiText(zh,en);
  const listTitle = () => t('导入原生会话','Import native sessions');
  const titleOf = item => item.title || provider(item.harness).name+' · '+t('原生会话','Native session');
  const shown = node => $('modal').open && node.isConnected;
  const note = (zh,en) => element('p','modal-note',t(zh,en));

  function preview(entry,query) {
    openModal(t('预览会话','Preview session'),body=>{
      const status = note('正在读取问答…','Reading messages…');
      status.setAttribute('role','status');
      const transcript = element('div','context-preview');
      transcript.tabIndex = 0;
      transcript.hidden = true;
      transcript.setAttribute('aria-label',t('待导入的纯文字','Text to import'));
      const actions = element('div','dialog-actions');
      const back = button(t('返回列表','Back to list'),'dialog-btn',()=>open(query));
      let data;
      const confirm = button(t('导入为新对话','Import as new chat'),'dialog-btn primary',async ()=>{
        if (!data || confirm.disabled) return;
        confirm.disabled = back.disabled = true;
        try {
          // The file may have changed, been moved or become protected while
          // previewing. Re-check IPC policy and the exact preview before save.
          const current = await api.nativeHistoryRead(entry.id);
          if (!shown(status)) return;
          if (JSON.stringify(current) !== JSON.stringify(data) || window.CognixPrivacy?.settings.historyEnabled === false)
            throw new Error(t('会话或历史记录设置已变化，请重新预览。','The transcript or history settings changed. Preview again.'));
          const chat = createChat({harness:data.harness});
          chat.title = titleOf(data);
          chat.titleCustomized = true;
          for (const {role,text} of data.messages) {
            const message = {id:uid(),parentId:chat.headId,role,text,inherited:true};
            if (role === 'assistant') Object.assign(message,{status:'done',harness:chat.harness});
            chat.messages.push(message);
            chat.headId = message.id;
          }
          state.chats.unshift(chat);
          if (!await save(true)) {
            const index = state.chats.indexOf(chat);
            if (index >= 0) state.chats.splice(index,1);
            throw new Error(t('导入未保存，请检查本机存储。','Could not save the imported chat. Check local storage.'));
          }
          if (!shown(status)) return;
          closeModal();
          window.CognixNavigation.openConversation(chat.id,{newTab:true});
        } catch (error) {
          status.textContent = error.message;
          back.disabled = false;
        }
      });
      confirm.disabled = true;
      actions.append(back,confirm);
      body.append(note('只导入下方问答文字。原会话保持不变，工作目录、授权和附件不会带入。请先检查敏感内容。续聊时会把最近最多四轮文字节选发给所选智能体。',
        'Only the text below is copied. The original session, folders, permissions and attachments stay separate. Check for private details. Continuing sends excerpts from up to four recent exchanges to the agent.'),status,transcript,actions);
      api.nativeHistoryRead(entry.id).then(result=>{
        if (!shown(status)) return;
        data = result;
        const label = provider(result.harness).name;
        status.textContent = label+' · '+t(result.messages.length+' 条消息',result.messages.length+' messages')+
          (result.truncated ? t(' · 长记录已截取，请核对预览。',' · Some messages were truncated or omitted. Check the preview.') : '');
        for (const {role,text} of result.messages) {
          transcript.append(element('strong','',role === 'user' ? t('你','You') : label),
            element('div','context-text',text));
        }
        transcript.hidden = false;
        confirm.disabled = !result.messages.length;
      }).catch(error=>{ status.textContent = error.message; });
    });
  }

  function open(query='') {
    openModal(listTitle(),body=>{
      const status = note('正在查找原生会话…','Looking for native sessions…');
      status.setAttribute('role','status');
      const filter = element('input','modal-input');
      filter.type = 'search';
      filter.placeholder = t('按标题或智能体筛选','Filter by title or agent');
      filter.setAttribute('aria-label',filter.placeholder);
      filter.value = query;
      const list = element('div','search-list');
      const actions = element('div','dialog-actions');
      if (window.CognixNativeCleanup)
        actions.append(button(t('清理与恢复…','Clean up or restore…'),'dialog-btn',()=>window.CognixNativeCleanup.open()));
      const refresh = button(t('刷新','Refresh'),'dialog-btn',()=>open(filter.value));
      refresh.disabled = true;
      actions.append(refresh);
      body.append(note('仅查看 CogniX 管理的 Codex、Claude Code、Qwen Code、Gemini CLI 和 Step Code 文字记录。选择一条进行预览。',
        'Browse text transcripts in CogniX-managed Codex, Claude Code, Qwen Code, Gemini CLI and Step Code profiles. Select a session to preview.'),filter,status,list,actions);
      api.nativeHistoryList().then(({items,truncated})=>{
        if (!shown(status)) return;
        const draw = () => {
          list.replaceChildren();
          const term = filter.value.trim().toLowerCase();
          for (const item of items) {
            const label = provider(item.harness).name, title = titleOf(item);
            if (!(label+' '+title).toLowerCase().includes(term)) continue;
            const row = button('','dialog-option session-search-result',()=>preview(item,filter.value));
            const when = new Date(item.updated).toLocaleString(window.CognixI18n?.language);
            row.append(element('b','',title),element('small','',label+' · '+when+' · '+Math.ceil(item.size/1024)+' KiB'));
            list.append(row);
          }
          status.textContent = !items.length ? t('没有找到可读取的原生记录。','No readable managed sessions found.') :
            !list.childElementCount ? t('没有匹配的会话。','No matching sessions.') :
              truncated ? t('已达到扫描或显示上限，最多显示 200 条。','Scan or display limit reached. Showing up to 200 sessions.') : '';
        };
        filter.oninput = draw;
        draw();
      }).catch(error=>{ status.textContent = error.message; }).finally(()=>{refresh.disabled = false;});
    });
  }
  return {open};
})();

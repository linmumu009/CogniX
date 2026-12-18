'use strict';

window.CognixNativeCleanup = (() => {
  function details(file) {
    const date = new Date(file.updated).toLocaleString(window.CognixI18n?.language);
    const size = file.size < 1024 ? file.size+' B' : file.size < 1048576 ?
      (file.size/1024).toFixed(1)+' KiB' : (file.size/1048576).toFixed(1)+' MiB';
    return [provider(file.harness).name,date,size].join(' · ');
  }

  function open() {
    openModal(uiText('清理原生会话','Manage native transcripts'),body=>{
      const panel = element('div','maintenance');
      body.append(panel);
      const client = window.cognix.nativeCleanup;
      let trashed = false;
      const back = () => button(uiText('返回导入','Back to import'),'dialog-btn',()=>window.CognixNativeHistory.open());
      const note = text => element('p','modal-note',text);
      const status = element('p','maintenance-status');
      status.setAttribute('role','status');
      function errorMessage(error) {
        panel.replaceChildren(back(),status,button(uiText('刷新','Refresh'),'dialog-btn',()=>refresh()));
        status.textContent = error.message || uiText('无法读取会话。','Could not read transcripts.');
      }
      function confirm(file,returnToList) {
        const cancel = button(uiText('取消','Cancel'),'dialog-btn',returnToList);
        const apply = button(file.trashed ? uiText('确认恢复','Restore') : uiText('移入回收区','Move to recovery'),
          file.trashed ? 'dialog-btn primary' : 'dialog-btn danger', async ()=>{
            cancel.disabled = apply.disabled = true;
            try {
              await client.apply({token:file.token,restore:file.trashed});
              if (!panel.isConnected) return;
              trashed = !file.trashed;
              await refresh(file.trashed ? uiText('已恢复原生会话文件。','Transcript restored.') :
                uiText('已移入回收区。可在此恢复。','Transcript moved. You can restore it here.'));
            } catch (error) { errorMessage(error); }
          });
        const actions = element('div','dialog-actions');
        actions.append(cancel,apply);
        panel.replaceChildren(element('h3','',file.title || details(file)),
          ...(file.title ? [note(details(file))] : []),element('p','maintenance-status',file.sessionId),
          note(file.trashed ? uiText('将记录放回原来的位置，已有同名文件时停止。','Restore the original file without overwriting an existing one.') :
            uiText('移入回收区后，智能体无法再用这份记录续聊。CogniX 聊天、账号和配置保持不变。','The agent can no longer resume this transcript until restored. Your CogniX chats, accounts and settings stay intact.')),
          actions);
        cancel.focus();
      }
      function render({files,truncated,protectedCount},message) {
        const controls = element('div','maintenance-controls');
        const list = element('div','search-list');
        const available = files.filter(f=>!f.trashed);
        const recoverable = files.filter(f=>f.trashed);
        const active = button(uiText('可清理','Available')+' · '+available.length,'dialog-btn',()=>show(false));
        const recovery = button(uiText('回收区','Recovery')+' · '+recoverable.length,'dialog-btn',()=>show(true));
        controls.append(active,recovery);
        const filter = element('input','modal-input');
        filter.type = 'search';
        filter.placeholder = uiText('搜索标题、智能体或会话 ID','Search by title, agent or session ID');
        filter.setAttribute('aria-label',filter.placeholder);
        filter.addEventListener('input',()=>show(trashed));
        function show(next) {
          trashed = next;
          for (const [control,on] of [[active,!trashed],[recovery,trashed]]) {
            control.classList.toggle('primary',on);
            control.setAttribute('aria-pressed',String(on));
          }
          const query = filter.value.trim().toLowerCase();
          list.replaceChildren();
          for (const file of trashed ? recoverable : available) {
            const label = details(file);
            if (query && !(file.title+' '+label+' '+file.sessionId).toLowerCase().includes(query)) continue;
            const row = button('','dialog-option session-search-result',()=>{
              const position = list.scrollTop;
              confirm(file,()=>{mount();list.scrollTop = position;row.focus();});
            });
            row.append(element('b','',file.title || label));
            if (file.title) row.append(element('small','',label));
            row.append(element('small','',file.sessionId));
            list.append(row);
          }
          if (!list.childElementCount) list.append(note(query ? uiText('未找到匹配的记录。','No matches.') :
            trashed ? uiText('回收区为空。','Recovery is empty.') : uiText('没有可清理的记录。','No eligible transcripts.')));
        }
        function mount() {
          const actions = element('div','dialog-actions');
          actions.append(back(),button(uiText('刷新','Refresh'),'dialog-btn',()=>refresh()));
          panel.replaceChildren(note(uiText('只列出 CogniX 管理且聊天不再引用的会话文件。移入回收区后可恢复，文件仍占用磁盘空间。','Only unreferenced CogniX-managed transcripts are listed. Files in recovery still use disk space.')),
            controls,filter,list,status,actions);
        }
        status.textContent = [message,protectedCount ? uiText('已保护 '+protectedCount+' 条仍有引用或标识重复的记录。',protectedCount+' referenced or duplicate records protected.') : '',
          truncated ? uiText('仅列出部分记录，最多 500 条。搜索范围限于本次列表。','Showing up to 500 records. Search covers only these results.') : ''].filter(Boolean).join(' ');
        mount();
        show(trashed);
        filter.focus();
      }
      async function refresh(message) {
        status.textContent = uiText('正在核对会话引用…','Checking transcript references…');
        panel.replaceChildren(status);
        try {
          const data = await client.list();
          if (panel.isConnected) render(data,message);
        } catch (error) { errorMessage(error); }
      }
      void refresh();
    });
  }
  return {open};
})();

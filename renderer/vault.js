'use strict';

// Keep locked records out of the working conversation model. Ordinary saves
// still include the server-owned placeholders when computing their delta.
window.CognixVault = (() => {
  const api=window.cognix?.vault;
  const dialog=document.getElementById('vaultDialog'), body=document.getElementById('vaultBody');
  let generation=0, privateView=null;
  const projection=CognixVaultState.projection();
  const {has,ordinary,withPlaceholders}=projection;
  const description=(zh,en) => element('p','modal-note',uiText(zh,en));

  function discard() {
    generation++;
    privateView=null;
    for (const input of body.querySelectorAll('input')) input.value='';
    for (const img of body.querySelectorAll('img')) img.removeAttribute('src');
    body.replaceChildren();
    dialog.removeAttribute('data-mode');
  }
  function close() {
    discard();
    if (dialog.open) dialog.close();
  }
  function page(zh,en,mode) {
    if ($('modal').open) closeModal();
    discard();
    $('vaultTitle').textContent=uiText(zh,en);
    $('vaultClose').setAttribute('aria-label',uiText('关闭','Close'));
    dialog.dataset.mode=mode;
    if (!dialog.open) dialog.showModal();
    $('vaultClose').focus();
  }
  function entryId(id) {
    // The identifier is deliberately independent of the protected title.
    return uiText('受保护对话 · {id}','Protected chat · {id}',{id:id.slice(-8)});
  }
  function list() {
    page('受保护的对话','Protected chats','list');
    const container=element('div','vault-list');container.id='vaultList';
    const ids=[...projection.ids()];
    if (!ids.length) container.append(description('还没有受保护的对话。可在历史中打开一段对话的管理菜单，选择「锁定这段对话」。',
      'No protected chats yet. Open a chat’s menu in history and choose “Lock this chat”.'));
    for (const id of ids) {
      const row=element('section','vault-entry');row.dataset.chatId=id;
      const controls=element('div','privacy-actions');
      const view=button(uiText('私密查看','View privately'),'dialog-btn',() => prompt(id,'view'));
      const unlock=button(uiText('解除保护…','Remove protection…'),'dialog-btn',() => prompt(id,'unprotect'));
      const status=element('span','privacy-status');status.setAttribute('role','status');
      const backup=button(uiText('导出加密副本…','Export encrypted copy…'),'dialog-btn',async () => {
        backup.disabled=true;
        try {
          const result=await window.cognix.privacy.export({chatId:id});
          if (result) status.textContent=uiText('已导出到 {file}。','Exported to {file}.',{file:result.fileName});
        } catch (error) {status.textContent=uiText(String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));}
        finally {backup.disabled=false;}
      });
      view.dataset.action='view';unlock.dataset.action='unprotect';backup.dataset.action='export';controls.append(view,backup,unlock);
      row.append(element('strong','',entryId(id)),controls,status);container.append(row);
    }
    body.append(container);container.querySelector('button')?.focus();
  }
  function passField(zh,en,id,creating) {
    const field=element('label','vault-field',uiText(zh,en));
    const input=element('input','modal-input');input.id=id;input.type='password';
    input.required=true;input.spellcheck=false;input.autocomplete=creating?'new-password':'current-password';
    field.append(input);return {field,input};
  }
  function prompt(chatId,mode) {
    const creating=mode==='lock', viewing=mode==='view';
    if (!creating && !has(chatId)) return;
    const titles=creating ? ['锁定这段对话','Lock this chat'] : viewing ? ['私密查看','View privately'] : ['解除保护','Remove protection'];
    page(...titles,mode);
    const turn=generation;
    const form=element('form','vault-form');form.autocomplete='off';
    if (creating) {
      const chat=state.chats.find(c=>c.id===chatId);
      if (!chat) {close();return;}
      form.append(element('strong','',chat.title),description('请设置至少 8 个字符的口令。请保管好口令，遗失后无法还原受保护内容。可在「隐私与数据 → 受保护的对话」中找回这段对话。',
        'Set a passphrase of at least 8 characters. Keep it safe. Lost passphrases cannot be recovered. Find this chat in Privacy and data → Protected chats.'),
        description('锁定会清理这段聊天关联的计划运行记录和本机托管的同步副本，并撤销待发布的分享预览。此前复制到其他聊天、资料库、Space、其他设备或备份的内容，以及已发布分享、CLI 记录、服务商记录和工作文件，需分别管理。',
          'Locking clears this chat’s schedule receipts and locally hosted sync copy, and cancels unpublished previews. Manage earlier copies in chats, the library, Spaces, other devices or backups, published shares, CLI and provider records, and working files separately.'));
    } else {
      form.append(element('strong','',entryId(chatId)), viewing ?
        description('仅在此窗口只读查看。关闭查看后，需要再次输入口令。','Read in this window only. You’ll need the passphrase again after closing the viewer.') :
        description('解除保护后，聊天会重新出现在普通历史中，可搜索、引用、导出和继续编辑。重启后也会保持普通聊天状态。','This returns the chat to ordinary history. It can be searched, referenced, exported and edited, including after restart.'));
    }
    const password=passField('口令','Passphrase','vaultPassword',creating);
    form.append(password.field);
    const confirm=creating ? passField('确认口令','Confirm passphrase','vaultConfirmPassword',true) : null;
    if (confirm) form.append(confirm.field);
    const status=element('p','form-error');status.setAttribute('role','alert');
    const actions=element('div','dialog-actions');
    const cancel=button(uiText('取消','Cancel'),'dialog-btn',close);
    const submit=element('button','dialog-btn primary',creating ? uiText('锁定对话','Lock chat') :
      viewing ? uiText('只读查看','View read-only') : uiText('恢复到普通聊天','Restore to ordinary history'));
    submit.id='vaultSubmit';submit.type='submit';actions.append(cancel,submit);
    form.append(status,actions);body.append(form);
    password.input.focus();
    form.onsubmit=async event => {
      event.preventDefault();
      if (submit.disabled) return;
      const value=password.input.value;
      if (creating && !CognixVaultState.validPassphrase(value)) {
        status.textContent=uiText('口令至少 8 个字符，最多 1024 个 UTF-8 字节。','Use at least 8 characters and at most 1024 UTF-8 bytes.');return;
      }
      if (confirm && value!==confirm.input.value) {
        status.textContent=uiText('两次输入的口令不同。','The passphrases do not match.');confirm.input.focus();return;
      }
      submit.disabled=true;status.textContent='';
      try {
        if (viewing) {
          const result=await api.view({chatId,password:value});
          if (turn!==generation || !dialog.open) return;
          page('私密查看','View privately','read');
          privateView=result;drawChat();
        } else {
          if (creating && !await save(true)) throw new Error(uiText('请先保存草稿。','Save the draft first.'));
          if (turn!==generation || !dialog.open) return;
          await api[mode]({chatId,password:value});
          if (turn===generation) close();
        }
      } catch (error) {
        if (turn!==generation) return;
        password.input.value='';
        if (confirm) confirm.input.value='';
        const message=String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
        status.textContent=uiText(message);password.input.focus();
      } finally {submit.disabled=false;}
    };
  }
  function attachment(file,images) {
    const details=element('details','vault-attachment');
    details.append(element('summary','',file.name));
    if (file.kind==='image') {
      const url=file.dataUrl || images?.[file.imageHash];
      if (typeof url==='string' && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(url)) {
        const img=element('img');img.alt=file.name;img.src=url;details.append(img);
      } else details.append(description('图片快照不可用。','Image snapshot unavailable.'));
    } else if (file.kind==='document') {
      const dataUrl=file.dataUrl || images?.[file.imageHash];
      if (!file.unavailable && typeof dataUrl==='string' && dataUrl.startsWith('data:application/pdf;base64,'))
        previewOriginalPdf({...file,dataUrl},details);
      else details.append(description('本机缺少这份 PDF 原件。','The original PDF is unavailable.'));
    } else if (typeof file.text==='string') details.append(element('pre','vault-text',file.text));
    return details;
  }
  function drawChat() {
    const {chat,images}=privateView;
    const box=element('div','vault-reader');box.id='vaultReadOnly';
    box.append(element('h3','',chat.title));
    for (const m of conversationPath(chat)) {
      const item=element('article','vault-message');
      item.append(element('strong','',m.role==='user' ? uiText('你','You') : uiText('回答','Reply')));
      const versions=messageVersions(chat,m);
      if (versions.length>1) {
        const nav=element('div','vault-versions'),index=versions.indexOf(m);
        function arrow(delta) {
          const next=versions[index+delta];
          const control=button(delta<0?'‹':'›','icon-btn',() => {if (privateView && next) {selectVersion(chat,next.id);drawChat();}});
          control.disabled=!next;control.dataset.direction=String(delta);
          control.setAttribute('aria-label',delta<0 ? uiText('上一版本','Previous version') : uiText('下一版本','Next version'));
          return control;
        }
        nav.append(arrow(-1),element('span','',(index+1)+' / '+versions.length),arrow(1));item.append(nav);
      }
      item.append(element('pre','vault-text',m.text));
      if (m.attachments?.length) for (const f of m.attachments) item.append(attachment(f,images));
      else for (const name of m.files || []) item.append(element('small','',name));
      box.append(item);
    }
    if (chat.draft || chat.draftFiles?.length) {
      const draft=element('section','vault-message');
      draft.append(element('strong','',uiText('草稿','Draft')),element('pre','vault-text',chat.draft || ''));
      for (const f of chat.draftFiles || []) draft.append(attachment(f,images));box.append(draft);
    }
    body.replaceChildren(box);
  }
  dialog.addEventListener('cancel',event => {event.preventDefault();close();});
  dialog.addEventListener('close',() => {if (!dialog.open) discard();});
  document.getElementById('vaultClose').onclick=close;
  document.addEventListener('visibilitychange',() => {if (document.hidden && dialog.open) close();});
  window.addEventListener('pagehide',close);
  api?.onChanged(() => {
    close();
    // The main process reloads every workspace after sealing. Cover previous
    // message bubbles, open dialogs and attachment previews until it finishes.
    document.body.inert=true;
    document.documentElement.style.visibility='hidden';
  });
  window.cognix?.privacy?.onChanged(() => {
    // Invalidate a still-decrypting request as well as a visible transcript.
    if (dialog.open) close();
  });
  return {has,ordinary,withPlaceholders,list,open:id => prompt(id,'view'),lock:id => prompt(id,'lock'),close};
})();

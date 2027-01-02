'use strict';

(() => {
  const t = window.CognixI18n?.t || (text => text);
  const previews = new Set();
  // Tabs stay alive while a different chat is visible. Invalidate them too
  // when another window removes a saved copy or confirms a delivery.
  window.cognix?.onArtifactDeliveryChanged?.(id=>{
    for (const {pane,resource} of previews) if (resource==='artifact:'+id)
      pane.querySelector('.delivery-strip')?.dispatchEvent(new Event('delivery-change'));
  });
  let previewSequence = 0;
  let dismissHint, hintOwner;
  let previewObserver;
  const waitingPreviews = new Map();
  const replySources = new WeakMap();
  const summaryItems = new WeakMap();
  const expandedSources = new Set();
  const artifactStates = new Map();
  const deliveryFolder = /^\.cognix-output\/[\da-f-]{36}\//i;

  function deferPreview(node,load) {
    queueMicrotask(() => {
      if (!node.isConnected) return;
      // The sidebar sits outside the transcript observer's root.
      if (node.closest('#workspaceDialog')) {load();return;}
      previewObserver ??= new IntersectionObserver(entries => {
        for (const {target,isIntersecting} of entries) {
          if (!isIntersecting) continue;
          const action = waitingPreviews.get(target);
          waitingPreviews.delete(target);
          previewObserver.unobserve(target);
          if (target.isConnected) action?.();
        }
      },{root:$('thread'),rootMargin:'80px'});
      waitingPreviews.set(node,load);
      previewObserver.observe(node);
    });
  }

  function discardPreviews(container) {
    for (const node of waitingPreviews.keys()) {
      if (node.isConnected && !container?.contains(node)) continue;
      waitingPreviews.delete(node);
      previewObserver.unobserve(node);
    }
  }

  function sourceHint(control, title, description) {
    const show = () => {
      dismissHint?.();
      const hint = element('div','answer-source-hint');
      hint.id = 'answerSourceHint';
      hint.setAttribute('role','tooltip');
      hint.append(element('strong','',title));
      if (description) hint.append(element('span','',description));
      document.body.append(hint);
      control.setAttribute('aria-describedby',hint.id);
      const anchor = control.getBoundingClientRect(), box = hint.getBoundingClientRect();
      hint.style.left = Math.max(8,Math.min(anchor.left,window.innerWidth-box.width-8))+'px';
      hint.style.top = (anchor.bottom+box.height+14 > window.innerHeight
        ? Math.max(8,anchor.top-box.height-6) : anchor.bottom+6)+'px';
      const events = new AbortController();
      let leaving;
      dismissHint = () => {
        clearTimeout(leaving);
        events.abort();hint.remove();control.removeAttribute('aria-describedby');
        dismissHint = null;hintOwner = null;
      };
      const options = {signal:events.signal};
      hintOwner = control;
      function leave() {
        clearTimeout(leaving);
        leaving = setTimeout(() => {
          if (!hint.matches(':hover') && !control.matches(':hover,:focus-visible')) dismissHint?.();
        },140);
      }
      control.addEventListener('blur',leave,options);
      control.addEventListener('pointerleave',leave,options);
      control.addEventListener('click',dismissHint,options);
      hint.addEventListener('pointerenter',() => clearTimeout(leaving),options);
      hint.addEventListener('pointerleave',leave,options);
      document.addEventListener('keydown',event => {
        if (event.key !== 'Escape') return;
        if (!control.closest('.run-summary')) {event.preventDefault();event.stopPropagation();}
        dismissHint?.();
      },{...options,capture:true});
      window.addEventListener('resize',dismissHint,options);
      document.addEventListener('scroll',dismissHint,{...options,capture:true});
    };
    control.addEventListener('pointerenter',show);
    control.addEventListener('focus',show);
  }

  function previewState(body,feedback,state,heading,detail = '') {
    body.parentElement.setAttribute('aria-busy',String(state === 'loading'));
    const placeholder = element('div','answer-preview-placeholder');
    placeholder.dataset.state = state;
    placeholder.append(CognixIcon(state === 'error' ? 'alert' : 'file'),element('strong','',heading));
    if (detail) placeholder.append(element('p','',detail));
    body.replaceChildren(placeholder);
    feedback.dataset.placeholder = 'true';
    feedback.textContent = detail || heading;
  }

  function clearPreviewState(body,feedback) {
    body.parentElement.setAttribute('aria-busy','false');
    body.replaceChildren();
    delete feedback.dataset.placeholder;
    feedback.textContent = '';
  }

  const {webAddress} = CognixConversationTurn;

  function showWeb(url, title, excerpt, chat, message, opener, {onReturn} = {}) {
    if (chat && message && !onReturn) {
      const frame = previewFrame(chat,message,{name:title,path:url.href},opener,{resource:'web:'+url.href,excerpt});
      if (!frame) return;
      const {body,toolbar,feedback} = frame;
      body.append(element(excerpt ? 'pre' : 'p',excerpt ? 'attachment-text' : 'answer-preview-note',
        excerpt || t('打开原网页阅读全文。','Open the source page to read the full text.')));
      previewAction(toolbar,feedback,t('打开网页','Open web page'),() => api.openSource(url.href));
      if (window.CognixResearch) previewAction(toolbar,feedback,t('在内置浏览器查看','View in built-in browser'),
        () => window.CognixResearch.openBrowser(chat,url.href));
      return;
    }
    const finished = onReturn || closeModal;
    openModal(t('网页来源','Web source'), body => {
      const status = element('p','form-error');
      status.setAttribute('role','alert');
      if (onReturn) body.append(element('p','research-source-kind',t('当前网页','Live page')));
      if (title !== url.href) body.append(element('strong','',title));
      body.append(element('p','answer-web-address',url.href));
      if (excerpt) body.append(element('pre','attachment-text',excerpt));
      const open = button(t('打开网页','Open web page'),'dialog-btn primary',async () => {
        open.disabled = true;
        try { await api.openSource(url.href); if (open.isConnected && $('modal').open) finished(); }
        catch (err) { status.textContent = cleanError(err); }
        finally { open.disabled = false; }
      });
      const actions = element('div','dialog-actions');
      const back = button(onReturn ? t('返回研究报告','Back to research report') : t('取消','Cancel'),'dialog-btn',finished);
      back.toggleAttribute('data-research-return',Boolean(onReturn));
      actions.append(back,open);
      if (window.CognixResearch && chat) {
        const live = button(t('在内置浏览器查看','View in built-in browser'),'dialog-btn',async () => {
          live.disabled = true;
          try {await window.CognixResearch.openBrowser(chat,url.href);if (live.isConnected) finished();}
          catch (error) {status.textContent = cleanError(error);}
          finally {live.disabled = false;}
        });
        live.id = 'openLiveSource';
        actions.append(live);
      }
      body.append(status,actions);
    },{surface:onReturn ? 'research-source' : undefined});
  }

  function cleanError(error) {
    return String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  function previewAction(toolbar,feedback,label,action,success = '') {
    const control = button(label,'dialog-btn',async () => {
      if (control.hasAttribute('aria-disabled')) return;
      control.setAttribute('aria-disabled','true');
      try {
        await action();
        if (control.isConnected) feedback.textContent = success;
      } catch (error) {
        if (control.isConnected) feedback.textContent = cleanError(error);
      } finally {control.removeAttribute('aria-disabled');}
    });
    toolbar.append(control);
    return control;
  }

  function previewNote(note) {
    if (!note) return '';
    const changed = '文件已有修改，显示当前磁盘内容。';
    const labels = {
      '原位置找不到该文件，可能已移动或删除。':'The file is missing from its original location. It may have been moved or deleted.',
      '文件或所在目录已被替换，无法确认原成果。':'The file or its folder was replaced. The original output could not be verified.',
      '无法访问该文件，请检查读取权限。':'The file is inaccessible. Check its read permissions.',
      '文件超过 8 MiB，无法在应用内预览。':'This file exceeds the 8 MiB preview limit.',
    };
    const prefix = note.startsWith(changed) ? t(changed,'This file has changed. Showing its current contents.') : '';
    const rest = note.slice(prefix ? changed.length : 0);
    const failed = '无法预览：';
    const detail = rest.startsWith(failed) ? t(failed,'Preview unavailable: ')+rest.slice(failed.length) :
      Object.hasOwn(labels,rest) ? t(rest,labels[rest]) : rest;
    return [prefix,detail].filter(Boolean).join(t('',' '));
  }

  function publishSite(id, file) {
    openModal(t('发布网站','Publish website'), body => {
      const panel = element('div');
      body.append(panel);
      const status = element('p','modal-note');
      status.setAttribute('role','status');
      const directory = file.path.slice(0,file.path.length - file.name.length);
      const input = element('input','modal-input');
      input.type = 'url';
      input.maxLength = 8192;
      input.id = 'sitePublicationUrl';
      input.placeholder = 'https://';
      const label = element('label','model-heading',t('托管服务提供的发布网址','Published URL from your hosting provider'));
      label.htmlFor = input.id;
      const record = element('p','modal-note');
      const actions = element('div','site-actions');
      const links = element('div','site-actions');
      const reveal = button(t('定位源文件','Show source file'),'dialog-btn',() => run(() => api.artifactAction(id,'reveal')));
      const host = button(t('打开 Netlify Drop','Open Netlify Drop'),'dialog-btn primary',() => run(async () => {
        await api.openSource('https://app.netlify.com/drop');
        status.textContent = t('请在浏览器中选择站点文件夹。发布完成后可在下方登记网址。','Choose your site folder in the browser. Enter its published URL below.');
      }));
      reveal.disabled = file.status !== 'available';
      host.disabled = file.status !== 'available';
      actions.append(reveal,host);
      panel.append(element('p','model-heading',t('源文件所在目录','Source folder')),element('p','answer-web-address',directory),
        element('p','modal-note', t('准备一个只包含公开文件的站点文件夹，将首页命名为 index.html 放在根目录，并带上需要的图片和样式。打开 Netlify Drop 后，手动将该文件夹拖入网页发布。','Place index.html at the root of a folder containing the files you want to publish. Include the images and stylesheets it uses, then drag the folder onto Netlify Drop.')),
        actions,label,input,record,links,status);
      let address = '';
      const reopen = button(t('打开登记的网址','Open saved URL'),'dialog-btn',() => run(() => api.openSource(address)));
      const update = button(t('保存网址','Save URL'),'dialog-btn',() => run(async () => {
        const url = webAddress(input.value.trim());
        if (!url) throw new Error(t('请输入完整的 HTTP 或 HTTPS 网站地址。','Enter a complete HTTP or HTTPS site URL.'));
        display(await api.artifactSiteAddress(id,url.href));
        status.textContent = t('已在本机保存网址。','URL saved on this device.');
      }));
      const remove = button(t('移除网址记录','Remove saved URL'),'message-action',() => run(async () => {
        display(await api.artifactSiteAddress(id,''));
        status.textContent = t('已移除本机记录。','Saved URL removed.');
      }));
      links.append(update,reopen,remove);
      function display(value) {
        address = value;
        input.value = address;
        reopen.hidden = remove.hidden = !address;
        record.textContent = address ? t('此网址由你登记。线上发布状态以托管服务为准。','You saved this address. Check publication status with the hosting provider.') : t('本机尚未登记此成果的发布网址。','No published URL has been saved for this file.');
      }
      async function run(work) {
        panel.inert = true;
        status.textContent = '';
        try { await work(); }
        catch (error) { status.textContent = cleanError(error); }
        finally { panel.inert = false; }
      }
      display('');
      void run(async () => display(await api.artifactSiteAddress(id)));
    });
  }

  function captureOrigin(chat,message,opener) {
    const thread = $('thread');
    const inThread = thread.contains(opener);
    const row = document.getElementById('message-'+message.id);
    const viewport = thread.getBoundingClientRect();
    const offset = node => {
      const bounds = node?.getBoundingClientRect();
      return bounds?.bottom > viewport.top && bounds.top < viewport.bottom ? bounds.top-viewport.top : null;
    };
    const source = window.displayOrigin?.(message);
    return {chatId:chat.id,messageId:message.id,sourceChatId:source?.chat.id,sourceReplyId:source?.message.id,
      opener,inThread,anchor:opener?.dataset.answerAnchor,
      offset:inThread ? offset(opener) : null,rowOffset:offset(row),place:CognixThreadView.capture()};
  }

  // File mentions and change links may be inserted after a transcript
  // refresh. Restore only while focus is still on that same message.
  function restoreFileFocus(container) {
    const row=container.closest?.('#messages .message');
    if (!row || document.activeElement!==row || !row.dataset.pendingAnswerAnchor) return;
    const target=[...container.querySelectorAll('[data-answer-anchor]')]
      .find(item=>item.dataset.answerAnchor===row.dataset.pendingAnswerAnchor);
    if (target) {
      delete row.dataset.pendingAnswerAnchor;
      target.focus({preventScroll:true});
    }
  }

  function returnToOrigin(origin) {
    if (!origin || selected()?.id !== origin.chatId) return;
    const {opener,anchor,messageId,place,inThread}=origin;
    const thread = $('thread');
    const row = CognixThreadView.ensureRow(messageId);
    const replacement = anchor && [...(row?.querySelectorAll('[data-answer-anchor]') || [])]
      .find(node => node.dataset.answerAnchor === anchor);
    const target = inThread ? (row?.contains(opener) ? opener : replacement || row) : row;
    if (row && target===row && inThread && anchor) row.dataset.pendingAnswerAnchor=anchor;
    const offset = target === row ? origin.rowOffset : origin.offset;
    const details = target?.closest('details');
    if (details && details !== target && !target.matches('summary')) details.open = true;
    if (target?.getClientRects().length && offset != null) {
      thread.scrollTop += target.getBoundingClientRect().top - thread.getBoundingClientRect().top - offset;
    } else if (place && !target) CognixThreadView.restore(origin.chatId,place);
    else if (target) target.scrollIntoView({block:'nearest',inline:'nearest'});
    (target?.getClientRects().length ? target : $('openWorkbench')).focus({preventScroll:true});
  }

  function activePreview() {
    for (const item of previews) if (CognixWorkspace.isActivePreview(item.pane)) return item;
  }

  function closeAllPreviews() {
    for (const {pane} of [...previews]) CognixWorkspace.closePreview(pane);
  }

  function closePreview(restoreFocus = true,{returnToMessage = false} = {}) {
    const current = activePreview();
    if (!current) return false;
    const {pane,origin} = current;
    CognixWorkspace.closePreview(pane);
    if (!restoreFocus) return true;
    const {opener,inThread}=origin;
    if (returnToMessage) {
      CognixWorkspace.close({focus:false});
      returnToOrigin(origin);
    } else if (!inThread && opener?.isConnected && opener.getClientRects().length) {
      opener.focus({preventScroll:true});
    }
    return true;
  }

  function refreshPreview() {
    const refresh = activePreview()?.refresh;
    if (!refresh || refresh.hidden || refresh.disabled) return false;
    refresh.click();
    return true;
  }

  function previewBody(snapshot) {
    const file = snapshot.preview;
    if (file.kind === 'image') {
      const img = element('img','answer-preview-image');
      img.alt = snapshot.name;
      img.onload = () => img.parentElement?.style.setProperty('--preview-natural-width',img.naturalWidth+'px');
      img.src = file.dataUrl;
      return img;
    }
    if (['html','htm'].includes(file.format) && window.CognixSitePreview) return window.CognixSitePreview.render(file.text);
    if (['markdown','md','tex'].includes(file.format)) return window.CognixMarkdown.render(file.text);
    const pre = element('pre','answer-preview-text',file.text);
    pre.tabIndex = 0;
    return pre;
  }

  function renderPreviewFile(frame,snapshot) {
    const {body,controls}=frame;
    const file=snapshot.preview;
    body.append(previewBody(snapshot));
    if (!['md','markdown','tex','html','htm'].includes(file.format) || file.kind!=='text') return;
    const rendered=[...body.childNodes];
    const source=element('pre','answer-preview-text',file.text);
    source.tabIndex=0;
    const toggle=iconButton('code',t('查看源码','View source'),'icon-btn answer-source-toggle',()=>{
      const raw=!body.contains(source);
      if (raw) body.replaceChildren(source);
      else body.replaceChildren(...rendered);
      toggle.setAttribute('aria-pressed',String(raw));
      toggle.title=raw ? t('返回预览','Show preview') : t('查看源码','View source');
      toggle.setAttribute('aria-label',toggle.title);
    });
    toggle.setAttribute('aria-pressed','false');
    controls.prepend(toggle);
    frame.sourceToggle=toggle;
  }

  function previewFrame(chat,message,item,opener,{resource,excerpt,onRefresh,origin=captureOrigin(chat,message,opener)}) {
    dismissHint?.();
    if (chat.sealed || selected()?.id !== chat.id || window.CognixVault?.has(chat.id)) return;
    if (origin.sourceChatId && (window.displayOrigin?.(message)?.chat.sealed || window.CognixVault?.has(origin.sourceChatId))) return;
    // Keep URLs, excerpts and source IDs out of tab keys. Even identical paths
    // in two replies may have different permissions or point to different files.
    for (const saved of previews) {
      const from = saved.origin;
      if (from.chatId !== origin.chatId || from.messageId !== origin.messageId ||
          from.sourceChatId !== origin.sourceChatId || from.sourceReplyId !== origin.sourceReplyId ||
          saved.resource !== resource || saved.excerpt !== excerpt) continue;
      if (CognixWorkspace.activatePreview(chat,saved.key)) {
        saved.origin = origin;
        return;
      }
    }
    const key = 'preview-' + (++previewSequence);
    const pane = element('aside','answer-preview');
    const title = element('h2','sr-only',item.name);
    function onVisibilityChange(visible) {
      pane.id = visible ? 'answerPreview' : key;
      title.id = pane.id+'Title';
      pane.setAttribute('aria-labelledby',title.id);
    }
    onVisibilityChange(false);
    const heading = element('div','answer-preview-head');
    const close = iconButton('x',t('关闭预览','Close preview'),'icon-btn',() => closePreview());
    const refresh = iconButton('refresh',t('刷新','Refresh'),'icon-btn',onRefresh);
    refresh.hidden = !onRefresh;
    const location = element('p','answer-preview-path',item.path);
    location.title = item.path;
    const back = iconButton('arrow-up',t('返回原消息','Return to message'),'icon-btn answer-preview-return',
      () => closePreview(true,{returnToMessage:true}));
    const identity = element('div','answer-preview-identity');
    identity.append(title,location);
    const controls = element('div','answer-preview-controls');
    controls.append(back,refresh,close);
    heading.append(identity,controls);
    const viewport = element('div','answer-preview-body');
    const body = element('div','answer-preview-sheet');
    viewport.append(body);
    viewport.tabIndex = 0;
    viewport.setAttribute('role','region');
    viewport.setAttribute('aria-label',t('预览正文','Preview content'));
    const feedback = element('p','answer-preview-status');
    feedback.setAttribute('role','status');
    const toolbar = element('div','answer-preview-actions');
    pane.append(heading,viewport,feedback,toolbar);
    const entry = {key,resource,excerpt,pane,origin,refresh};
    previews.add(entry);
    CognixWorkspace.mountPreview(chat,pane,{key,title:item.name,onVisibilityChange,onClose:() => previews.delete(entry)});
    if (!previews.has(entry)) return;
    close.focus({preventScroll:true});
    // The workspace detaches a chat while it is cached. Pending loads may
    // finish offscreen, but must not update a closed or revoked preview.
    return {pane,body,feedback,toolbar,refresh,location,controls,alive:() => previews.has(entry)};
  }

  function addPreviewZoom({body,controls}) {
    const zoom = CognixDocumentView.zoom(body);
    zoom.hidden = true;
    controls.prepend(zoom);
    return (kind) => {
      body.dataset.content = kind || '';
      body.style.removeProperty('--preview-natural-width');
      zoom.hidden = !kind;
    };
  }

  function openImage(chat,message,image,opener) {
    const info = {id:image.imageHash,name:image.name,path:t('保存在对话中的图片原件','Original image saved with this chat')};
    const frame = previewFrame(chat,message,info,opener,{resource:image.imageHash ? 'image:'+image.imageHash : image,onRefresh:load});
    if (!frame) return;
    const {pane,body,feedback,toolbar,refresh,alive} = frame;
    pane.classList.add('media-image-viewer');
    const zoom = addPreviewZoom(frame);
    async function load() {
      refresh.disabled = true;toolbar.replaceChildren();zoom('');
      previewState(body,feedback,'loading',t('正在读取图片…','Loading image…'));
      try {
        const original = image.dataUrl ? image : await api.loadImage(image);
        if (!alive()) return;
        clearPreviewState(body,feedback);
        body.append(previewBody({name:image.name,preview:original}));
        zoom('image');
        for (const [label,action,success] of [
          [t('保存到资料库','Save to library'),() => api.librarySave(original),t('已保存到本机资料库。','Saved to the local library.')],
          [t('另存为…','Save as…'),() => api.media.saveImage(image),t('已另存副本。','Copy saved.')],
        ]) {
          toolbar.append(button(label,'dialog-btn',async () => {
            toolbar.inert = true;
            try {if (await action()) feedback.textContent = success;}
            catch (error) {feedback.textContent = cleanError(error);}
            finally {toolbar.inert = false;}
          }));
        }
      } catch (error) {
        if (alive()) previewState(body,feedback,'error',t('无法预览图片','Image preview unavailable'),cleanError(error));
      }
      finally {refresh.disabled = false;}
    }
    void load();
  }

  async function showDocumentAttachment(file,{body,feedback,alive}) {
    if (!window.CognixOfficePreview) {previewOriginalPdf(file,body);return;}
    previewState(body,feedback,'loading',t('正在读取文件…','Reading file…'));
    try {
      const original = file.dataUrl ? file : await api.loadImage(file);
      if (!alive()) return;
      const documentView = window.CognixOfficePreview.render({format:'pdf',dataUrl:original.dataUrl,text:file.text || ''});
      clearPreviewState(body,feedback);
      body.dataset.content = 'office';
      body.append(documentView);
    } catch (error) {
      if (!alive()) return;
      clearPreviewState(body,feedback);
      feedback.textContent = cleanError(error);
      previewOriginalPdf(file,body);
    }
  }

  function openAttachment(chat,message,file,opener) {
    if (file.kind === 'image' && !file.unavailable) {openImage(chat,message,file,opener);return;}
    if (file.format === 'url' && !file.unavailable) {
      const [address,...excerpt]=(file.text || '').split('\n');
      const url=webAddress(address);
      if (url) {showWeb(url,file.name,excerpt.join('\n').trim(),chat,message,opener);return;}
    }
    const snapshotPath=file.kind==='document' ? t('原件随消息保存','Original saved with this message') :
      t('快照随消息保存','Snapshot saved with this message');
    const resource=file.nameOnly ? 'missing:'+opener?.dataset.answerAnchor : file;
    const frame=previewFrame(chat,message,{name:file.name,path:snapshotPath},opener,{resource});
    if (!frame) return;
    const {body,feedback,toolbar}=frame;
    if (file.unavailable) {
      previewState(body,feedback,'error',t('附件快照不可用','Attachment snapshot unavailable'),file.nameOnly ?
        t('这条旧消息仅保存了文件名。','This older message saved only the file name.') :
        t('本机缺少这份附件的快照。','The attachment snapshot is missing from this device.'));
      return;
    }
    if (file.kind==='document') void showDocumentAttachment(file,frame);
    else if (['markdown','md','tex'].includes(file.format)) {
      renderPreviewFile(frame,{name:file.name,preview:file});
      addPreviewZoom(frame)('text');
    }
    else {
      const text = element('pre','attachment-text',file.text);
      text.tabIndex = 0;
      body.append(text);
    }
    const source = file.projectContext?.source || (file.sourceChatId && {chatId:file.sourceChatId});
    if (source) {
      const reply = Boolean(source.messageId);
      const label=reply ? t('查看来源回答','View source reply') : t('查看来源聊天','View source chat');
      previewAction(toolbar,feedback,label,() => {
        if (window.CognixVault?.has(source.chatId)) throw new Error(t('来源聊天已锁定。仍可查看已保存的快照。','The source chat is locked. The saved snapshot is still available.'));
        const original=state.chats.find(item => item.id === source.chatId);
        if (!original || (reply && !original.messages.some(entry => entry.id === source.messageId)))
          throw new Error(t('原消息已移除或不在本机。仍可查看已保存的快照。','The original message is gone or is not on this device. The saved snapshot is still available.'));
        if (reply && activeIn(original.id) && !conversationPath(original).some(entry => entry.id === source.messageId))
          throw new Error(t('请等来源对话结束生成后再切换版本。','Wait for the source chat to finish before switching versions.'));
        closePreview(true,{returnToMessage:true});
        if (reply) openProjectSource(source.chatId,source.messageId);
        else openChat(original.id);
      });
    }
    previewAction(toolbar,feedback,t('保存到资料库','Save to library'),async () => {
      const original = file.kind==='document' && !file.dataUrl ? await api.loadImage(file) : file;
      await api.librarySave(original);
    },t('已保存到本机资料库。','Saved to the local library.'));
  }

  function showLinkFailure(chat,message,name,detail,opener,origin) {
    const frame=previewFrame(chat,message,{name,path:name},opener,{resource:'error:'+name,origin});
    if (!frame) return;
    const {body,feedback}=frame;
    previewState(body,feedback,'error',t('无法预览文件','File preview unavailable'),detail);
  }

  // The DOM anchor and preview belong to the displayed branch. File access
  // instead belongs to the persisted source reply and its original workspace.
  function currentOrigin(chatId,message) {
    const original = window.displayOrigin?.(message);
    if (!original) return;
    const active = selected();
    const row = active?.id === chatId && displayConversationPath(active).find(m => m.id === message.id);
    const source = row && displayOrigin(row);
    if (!source || source.chat.id !== original.chat.id || source.message.id !== original.message.id ||
        source.message.reviewId !== message.reviewId || source.chat.cwd !== original.chat.cwd || source.chat.projectId !== original.chat.projectId)
      throw new Error(t('来源对话或工作目录已变化，请重新打开。','The source chat or workspace changed. Please reopen.'));
    return source;
  }

  function fileRequest(chat,message,file) {
    const source = currentOrigin(chat.id,message);
    if (source) ({chat,message} = source);
    return {chatId:chat.id,replyId:message.id,cwd:chat.cwd || '',projectId:chat.projectId || null,
      ...(file.review ? {runId:message.reviewId,index:file.index} : {artifactId:file.id})};
  }

  function fileMenu(control,chat,message,file) {
    control.addEventListener('contextmenu',async event => {
      event.preventDefault();
      event.stopPropagation();
      try {await api.artifactAction(fileRequest(chat,message,file),'menu');}
      catch (error) {
        if (control.isConnected) showLinkFailure(chat,message,file.name,cleanError(error),control);
      }
    });
    return control;
  }

  function reviewFile(message,data,index) {
    return {id:'review:'+message.reviewId+':'+index,path:data.path,name:data.path.split('/').pop(),review:true,index,
      evidence:data.reported ? 'reported' : 'observed'};
  }

  function fileLink(chat,message,file,label,cls,anchor) {
    const control = button(label,cls,()=>openArtifact(chat,message,file,control));
    control.title = file.path;
    control.dataset.answerAnchor = anchor;
    return fileMenu(control,chat,message,file);
  }

  function changeLink(chat,message,data,index) {
    const file = reviewFile(message,data,index);
    return fileLink(chat,message,file,data.path,'message-review-path','change:'+file.id);
  }

  // Only bind complete literals to existing turn records. Never guess paths
  // from a command, a code block, a partial basename or a different folder.
  function linkMentions(content,chat,message,artifacts,changes) {
    const files = new Map(), aliases = new Map();
    for (const [index,data] of changes.entries()) {
      files.set(data.path,data.linked ? reviewFile(message,data,index) : null);
    }
    for (const artifact of artifacts) files.set(artifact.path,artifact);
    for (const [path,file] of files) {
      const relative = path.replace(deliveryFolder,'');
      for (const alias of new Set([path,relative,relative.split('/').pop()])) {
        aliases.set(alias,aliases.has(alias) ? null : file);
      }
    }
    let serial = 0;
    // An isolated thread retains the project's *logical* cwd. Its physical
    // directory belongs to the host. Never alias a parent absolute pathname
    // to the same relative name inside that thread's independent copy.
    const owner = window.displayOrigin?.(message)?.chat || chat;
    const root = !owner.threadWorkspace && owner.cwd?.replaceAll('\\','/').replace(/\/?$/,'/');
    const find = (value,explicit = false) => {
      const path = value.replaceAll('\\','/');
      if (root && path.startsWith(root)) return files.get(path.slice(root.length));
      if (path.startsWith('./')) return files.get(path.slice(2));
      // Authored Markdown links refer to a specific workspace path.
      // Only plain mentions can use a unique short name.
      return explicit ? files.get(path) : aliases.get(path);
    };
    const make = (file,label) => {
      const link = fileLink(chat,message,file,label,'answer-link turn-file-link','mention:'+file.id+':'+serial++);
      link.prepend(CognixIcon('file'));
      return link;
    };
    for (const node of content.querySelectorAll('code.cx-md-inline,[data-turn-path]')) {
      const target = node.dataset.turnPath || node.textContent;
      const file = find(target,node.hasAttribute('data-turn-path'));
      if (file) node.replaceWith(make(file,node.textContent));
    }
    const walker = document.createTreeWalker(content,NodeFilter.SHOW_TEXT);
    const parts = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.data.includes('.') && !node.parentElement.closest('pre,code,button,a,math,.katex,.cx-md-url,.answer-artifacts'))
        parts.push(node);
    }
    for (const node of parts) {
      const chunks = [];
      let position = 0;
      // Quoted paths may contain spaces. Unquoted prose must match a whole
      // token, including its relative directory, rather than a substring.
      for (const match of node.data.matchAll(/“([^”\n]*)”|"([^"\n]*)"|'([^'\n]*)'|[^\s，。？！：；、（）【】《》“”‘’"'(),!?;]+/gu)) {
        const quoted = match[1] ?? match[2] ?? match[3];
        const label = quoted ?? match[0].replace(/\.$/,'');
        const start = match.index + Number(quoted !== undefined);
        const file = find(label);
        if (!file || !label.includes('.')) continue;
        chunks.push(node.data.slice(position,start),make(file,label));
        position = start+label.length;
      }
      if (chunks.length) node.replaceWith(...chunks,node.data.slice(position));
    }
  }

  function openArtifact(chat, message, artifact, opener) {
    if (!artifact.review && !message.artifacts?.some(file=>file?.id===artifact.id && file.path===artifact.path)) return;
    const scoped = artifact.review || artifact.evidence || chat.threadWorkspace || message.reviewId || window.displayOrigin?.(message);
    const requestId = () => scoped ? fileRequest(chat,message,artifact) : artifact.id;
    const frame = previewFrame(chat,message,artifact,opener,{resource:'artifact:'+artifact.id,onRefresh:load});
    if (!frame) return;
    const {pane,body,feedback,toolbar,refresh,location,alive} = frame;
    const type = artifactType(artifact);
    const meta = element('div','artifact-preview-meta');
    const status = element('span','artifact-status');
    const folder = artifactDirectory(artifact);
    location.replaceWith(meta);
    meta.append(element('span','artifact-format',type.label),status);
    if (artifact.review) meta.append(element('small','artifact-evidence',CognixArtifactDelivery.evidence(artifact.evidence)));
    if (folder) meta.append(element('span','artifact-card-location',folder));
    location.classList.add('sr-only');
    meta.append(location);
    toolbar.classList.add('artifact-preview-toolbar');
    const originals = element('div','artifact-original-actions');
    const extras = element('div','artifact-extra-actions');
    const zoom = addPreviewZoom(frame);
    const delivery = !artifact.review && window.CognixArtifactDelivery?.panel(frame,chat,message,artifact,load);
    if (!artifact.review) pane.append(renderArtifactComments(artifact.id));
    let request = 0;

    function fileAction(action,label,primary = false) {
      const control = button(label,'dialog-btn'+(primary ? ' primary' : ''),async () => {
        const returnFocus = document.activeElement === control;
        toolbar.inert = true;
        refresh.disabled = true;
        try {
          const ok = action==='saveCopy' ? await delivery.saveCopy() : await api.artifactAction(requestId(),action);
          if (ok && (action === 'saveAs' || action === 'saveCopy')) {
            delete feedback.dataset.placeholder;
            feedback.textContent = t('已另存副本。','Copy saved.');
          }
        } catch (err) {
          if (!alive() || !CognixWorkspace.isActivePreview(pane)) return;
          await load();
          feedback.textContent = [cleanError(err),feedback.textContent].filter(Boolean).join(' ');
        } finally {
          toolbar.inert = false;
          refresh.disabled = false;
          if (alive() && returnFocus && CognixWorkspace.isActivePreview(pane) && document.activeElement === document.body)
            (control.isConnected ? control : refresh).focus({preventScroll:true});
        }
      });
      originals.append(control);
    }

    async function load() {
      const sequence = ++request;
      const returnFocus = document.activeElement === refresh;
      refresh.disabled = true;
      toolbar.replaceChildren(originals,extras);
      originals.replaceChildren();extras.replaceChildren();
      frame.sourceToggle?.remove();frame.sourceToggle=null;
      setArtifactStatus(status,'');
      zoom('');
      previewState(body,feedback,'loading',t('正在读取文件…','Reading file…'));
      try {
        // The optional copy belongs to the original reply. A missing or
        // detached workspace must not make that verified copy inaccessible.
        const record = delivery && await delivery.inspect();
        if (!alive() || sequence !== request) return;
        if (delivery?.snapshot && !record?.retained) delivery.reset();
        const snapshot = delivery?.snapshot;
        let data;
        try {
          data = snapshot ? await delivery.preview() :
            scoped ? await api.artifactAction(requestId(),'preview') : await api.artifactPreview(artifact.id);
        } catch (err) {
          if (delivery && alive() && sequence===request) delivery.render(record);
          throw err;
        }
        if (!alive() || sequence !== request) return;
        if (delivery) delivery.render(record,data);
        meta.title = location.title = location.textContent = snapshot ? t('交付时版本','Delivered version') : data.path || artifact.path;
        const office = data.office && window.CognixOfficePreview;
        const differs = record?.digest && data.digest && record.digest!==data.digest;
        const state = data.status !== 'available' ? data.status : snapshot ? '' :
          data.changed || differs ? 'changed' : !data.preview && !office ? 'original' : '';
        setArtifactStatus(status,state);
        if (!snapshot && selected()?.id === chat.id) rememberArtifactState(artifact.id,state);
        if (!snapshot && !artifact.review && /\.html?$/i.test(data.name)) {
          const publish = button(t('发布网站…','Publish website…'),'dialog-btn',() => publishSite(artifact.id,data));
          publish.setAttribute('aria-haspopup','dialog');
          extras.append(publish);
        }
        if (data.status !== 'available') {
          const detail = previewNote(data.note) || (data.status === 'missing'
            ? t('原位置找不到文件，可能已移动或删除。','The file may have been moved or deleted.') : t('当前无法访问此文件。','The file is currently inaccessible.'));
          previewState(body,feedback,'error',t('无法预览文件','File preview unavailable'),detail);
          return;
        }
        clearPreviewState(body,feedback);
        if (office) {
          body.dataset.content = 'office';
          body.append(office.render(data.office));
        } else if (data.preview) {
          renderPreviewFile(frame,data);
          zoom(data.preview.kind);
        }
        else {
          const originalHint = snapshot ? t('可另存交付时版本后查看。','Save the delivered version to view it.') :
            data.canOpen ? t('可使用下方操作打开原文件。','Use the actions below to open the file.') :
            t('可在文件夹中找到原件，或另存副本。','Find the original in its folder or save a copy.');
          previewState(body,feedback,'empty',t('没有内嵌预览','No inline preview'),[previewNote(data.note),originalHint].filter(Boolean).join(' '));
        }
        if (snapshot) {
          fileAction('saveCopy',t('另存交付时版本…','Save delivered version…'),true);
          return;
        }
        if (data.canOpen) fileAction('open',t('打开原件','Open original'),true);
        fileAction('reveal',t('在文件夹中显示','Show in folder'),!data.canOpen);
        fileAction('saveAs',t('另存为…','Save as…'));
        if (!artifact.review && data.preview) extras.append(button(t('分享成果预览','Share artifact preview'),'dialog-btn',
          ()=>window.CognixCollaboration.share({kind:'artifact',id:artifact.id})));
        const extracted = ['pdf','docx','pptx','xlsx'].includes(data.preview?.format);
        if (data.preview && !office) feedback.textContent = previewNote(data.note) || (extracted ? t('已提取文档文字。','Document text extracted.') : '');
        if (data.preview?.kind === 'text') {
          const edit = button(t('在 Space 中编辑副本','Edit a copy in Space'),'dialog-btn',() => {
            const text = ['html','htm'].includes(data.preview.format) ? body.innerText : data.preview.text;
            openProjects({title:data.name,text,returnToPreview:() => edit.focus({preventScroll:true})});
          });
          extras.prepend(edit);
        }
      } catch (err) {
        if (alive() && sequence === request) {
          setArtifactStatus(status,'unavailable');
          if (!delivery?.snapshot && selected()?.id === chat.id) rememberArtifactState(artifact.id,'unavailable');
          previewState(body,feedback,'error',t('无法预览文件','File preview unavailable'),cleanError(err));
        }
      } finally {
        if (sequence === request) {
          refresh.disabled = false;
          if (alive() && returnFocus && CognixWorkspace.isActivePreview(pane) && document.activeElement === document.body) refresh.focus({preventScroll:true});
        }
      }
    }
    void load();
  }

  function sync(chat, path) {
    dismissHint?.();
    discardPreviews();
    for (const {origin,pane} of previews) {
      if (window.CognixVault?.has(origin.chatId) || (origin.sourceChatId && window.CognixVault?.has(origin.sourceChatId))) {
        CognixWorkspace.closePreview(pane);
        continue;
      }
      if (chat.id !== origin.chatId) continue;
      const row = path.find(m => m.id === origin.messageId);
      const source = row && window.displayOrigin?.(row);
      if (chat.sealed || !row || source?.chat.id !== origin.sourceChatId ||
          source?.message.id !== origin.sourceReplyId) CognixWorkspace.closePreview(pane);
    }
  }

  function renderOutputs(panel,chat) {
    let list=panel.querySelector('.wb-output-list');
    if (!list) {list=element('div','wb-output-list');panel.prepend(list);}
    const outputs=new Map();
    for (const reply of displayConversationPath(chat).slice().reverse()) {
      for (const file of reply.artifacts || []) {
        if (!file?.id || typeof file.name!=='string' || typeof file.path!=='string' || outputs.has(file.id) ||
          CognixTurnFileEvidence.related(file)) continue;
        outputs.set(file.id,{reply,file});
      }
    }
    const key=JSON.stringify([...outputs.values()].map(({reply,file})=>{
      const source = window.displayOrigin?.(reply);
      return [reply.id,source?.chat.id,source?.message.id,reply.reviewId,file.id,file.name,file.path,file.evidence];
    }));
    if (list.dataset.items===key) return;
    list.dataset.items=key;
    const rows=[...outputs.values()].map(({reply,file}) => artifactCard(chat,reply,file,true));
    list.replaceChildren(...(rows.length ? rows : [element('p','wb-muted',t('此对话暂无成果文件。','No output files from this chat yet.'))]));
  }

  function workspaceLink(raw) {
    let path=raw;
    try {path=decodeURIComponent(raw);} catch { /* A path can contain a literal percent. */ }
    const location=/(?:#L|:)([1-9]\d{0,6})$/i.exec(path);
    if (location) path=path.slice(0,location.index);
    path=path.replaceAll('\\','/').replace(/^\.\//,'');
    const directory=path.endsWith('/');
    const relative=path.replace(/^(?:[a-z]:\/|\/)/i,'').replace(/\/$/,'');
    if (!relative || path.length>2048 || /[\x00-\x1f:*?<>|#]/.test(relative) || relative.split('/').some(part=>!part || part==='.' || part==='..')) return null;
    if (directory ? location : !/(?:\.[^./\s]+|(?:^|\/)(?:README|Makefile|Dockerfile))$/i.test(relative)) return null;
    return {path,line:location ? Number(location[1]) : undefined};
  }

  function inlineArtifact(chat,message,file,label,index) {
    const frame = element('figure','answer-inline-image');
    const name = label || file.name;
    const open = button('','answer-inline-open',() => openArtifact(chat,message,file,open));
    fileMenu(open,chat,message,file);
    open.dataset.answerAnchor = 'inline:' + file.id + ':' + index;
    open.setAttribute('aria-label',t('预览图片','Preview image')+' · '+name);
    const placeholder = element('span','answer-image-placeholder');
    const status = element('span','',t('正在读取图片…','Loading image…'));
    status.setAttribute('role','status');
    placeholder.append(CognixIcon('image'),status);
    open.append(placeholder);
    frame.append(open,element('figcaption','',name));
    deferPreview(frame,async () => {
      try {
        const data = file.evidence || chat.threadWorkspace || window.displayOrigin?.(message) ?
          await api.artifactAction(fileRequest(chat,message,file),'preview') :
          await api.artifactPreview(file.id);
        if (!frame.isConnected) return;
        if (data.preview?.kind !== 'image') throw new Error();
        const img = element('img');
        img.alt = name;
        img.src = data.preview.dataUrl;
        await img.decode();
        if (frame.isConnected) open.replaceChildren(img);
      } catch {
        if (frame.isConnected) status.textContent = t('图片不可用，打开查看详情','Image unavailable. Open for details.');
      }
    });
    return frame;
  }

  function render(content, chat, message, sourceArea = content) {
    if (hintOwner && content?.contains(hintOwner)) dismissHint?.();
    if (content) discardPreviews(content);
    const source = window.displayOrigin?.(message);
    const original = source?.message || message;
    const parent = original.citationScheme === 1 && !original.inherited
      ? (source?.chat || chat).messages.find(m => m.id === original.parentId && m.role === 'user') : null;
    const materials = parent?.attachments || [];
    const artifacts = (Array.isArray(message.artifacts) ? message.artifacts : [])
      .filter(item => item && typeof item.id === 'string' && typeof item.path === 'string' && typeof item.name === 'string');
    const sources = new Map();

    let referenceIndex = 0, imageCount = 0;

    function reference(key,name,label,action,cls,description,file) {
      if (!sources.has(key)) sources.set(key,{name,action,description,file});
      const control = button(label,cls,() => action(control));
      control.dataset.answerAnchor = 'source:' + key + ':' + referenceIndex++;
      sourceHint(control,name,description);
      return control;
    }

    function citation(index,literal) {
      const file = materials[index-1];
      if (!file) return null;
      const show = opener => openAttachment(chat,message,file,opener);
      const description = file.unavailable ? t('快照缺失','Snapshot missing') : file.format === 'chat'
        ? t('打开已发送的线程快照','Open the saved thread snapshot') : t('打开本轮材料','Open the material from this turn');
      const control = reference(index,'['+index+'] '+file.name,literal,show,'answer-citation',description,file);
      control.setAttribute('aria-label',t('来源','Source')+' '+index+' · '+file.name);
      return control;
    }

    function artifactFor(raw) {
      let relative = raw;
      try { relative = decodeURIComponent(raw); } catch { /* A literal percent is valid in a file name. */ }
      relative = relative.replaceAll('\\','/').replace(/^\.\//,'');
      const matches = artifacts.filter(item => {
        const path = item.path.replaceAll('\\','/');
        return (Array.isArray(item.links) && item.links.includes(raw)) || path === relative ||
          path.replace(deliveryFolder,'') === relative;
      });
      return matches.length === 1 ? matches[0] : null;
    }

    function link(label, raw) {
      const url = webAddress(raw);
      if (url) return reference(url.href,url.href,label,opener => showWeb(url,label,'',chat,message,opener),'answer-link',url.hostname);
      if (!content) return null;
      const file = artifactFor(raw);
      if (!file) {
        const target=window.cognix?.workbench && window.CognixWorkspace && workspaceLink(raw);
        if (!target) return null;
        const control=button(label,'answer-link',() => {
          let owner;
          try {owner = currentOrigin(chat.id,message);}
          catch (error) {showLinkFailure(chat,message,target.path,cleanError(error),control);return;}
          const folder = owner?.chat || chat;
          const privateFolder = owner && !chat.cwd && !chat.projectId && (folder.sideChat || chat.sideChat);
          if (privateFolder || folder.threadWorkspace?.id!==chat.threadWorkspace?.id ||
              folder.messages.indexOf(owner?.message || message) < (folder.contextStart || 0)) {
            showLinkFailure(chat,message,target.path,t('这条链接属于此前的工作目录。','This link belongs to the previous working folder.'),control);
            return;
          }
          void CognixWorkspace.openLink(chat,target.path,target.line,control,message);
        });
        control.dataset.answerAnchor='workspace-link:'+target.path+':'+(target.line ?? '')+':'+referenceIndex++;
        control.setAttribute('aria-description',t('引用工作区文件或目录','Workspace file or folder reference'));
        control.title=target.path;
        if (!target.line) control.dataset.turnPath=target.path;
        return control;
      }
      return fileLink(chat,message,file,label,'answer-link','artifact-link:' + file.id + ':' + referenceIndex++);
    }

    function image(label, raw) {
      if (!content || imageCount >= 4 || webAddress(raw)) return null;
      const file = artifactFor(raw);
      if (!file || artifactType(file).icon !== 'image') return null;
      return inlineArtifact(chat,message,file,label,imageCount++);
    }
    const markdown=window.CognixMarkdown.render(message.text,{citation,link,image});
    // A displayed branch can reuse the same persisted reply as another chat,
    // but the source actions and return anchors belong to this chat alone.
    if (!replySources.has(chat)) replySources.set(chat,new WeakMap());
    replySources.get(chat).set(original,{items:sources,id:message.id,text:message.text,lang:document.documentElement?.lang});
    if (!content) return sources;
    content.replaceChildren(markdown);
    if (artifacts.length || message.reviewId) {
      const first = content.firstChild;
      deferPreview(content,async () => {
        const summary = message.reviewId && await window.CognixTasks.changeSummary(chat,message).catch(()=>null);
        if (content.isConnected && content.firstChild === first) {
          linkMentions(content,chat,message,artifacts,summary?.files || []);
          restoreFileFocus(content);
        }
      });
    }
    for (const related of [false,true]) {
      const items=artifacts.filter(file=>CognixTurnFileEvidence.related(file)===related);
      if (!items.length) continue;
      const group = element('section',related ? 'answer-artifacts answer-references' : 'answer-artifacts answer-outputs');
      const label = related ? t('引用与观察到的文件','Referenced and observed files') : t('本轮文件','Files from this turn');
      group.setAttribute('aria-label',label);
      group.append(element('h3','',label));
      for (const file of items) group.append(artifactCard(chat,message,file));
      content.append(group);
    }
    if (sourceArea !== content) sourceArea.replaceChildren();
    if (sources.size) {
      const details = element('details','answer-sources');
      const summary = element('summary','',t('来源 · ','Sources · ')+sources.size);
      summary.dataset.answerAnchor = 'sources';
      details.open = expandedSources.has(message.id);
      details.ontoggle = () => {
        if (!details.isConnected) return;
        if (details.open) expandedSources.add(message.id);
        else expandedSources.delete(message.id);
      };
      details.append(summary,sourceList(sources));
      sourceArea.append(details);
    }
  }

  function sourceList(sources, compact = false) {
    const list = element('ul');
    for (const [key,{name,action,description,file}] of sources) {
      const row = element('li');
      const control = button('','answer-source',() => action(control));
      control.dataset.answerAnchor = 'source-list:' + key;
      const icon = element('span','answer-source-icon');
      icon.append(CognixIcon(file ? materialKind(file).icon : 'globe'));
      control.append(icon,element('span','answer-source-name',name));
      sourceHint(control,name,description);
      if (compact && file?.kind === 'image' && !file.unavailable) materialThumbnail(icon,file);
      row.append(control);
      list.append(row);
    }
    return list;
  }

  function cachedSources(chat,reply) {
    const entry=replySources.get(chat)?.get(window.displayOrigin?.(reply)?.message || reply);
    if (entry && entry.id===reply.id && entry.text===reply.text && entry.lang===document.documentElement?.lang) return entry.items;
  }

  function renderSummarySources(box,replies,chat=selected()) {
    let items;
    for (const reply of Array.isArray(replies) ? replies : [replies]) {
      if (!reply || reply.status==='pending') continue;
      items=cachedSources(chat,reply);
      // An older answer may be outside the rendered transcript. Use the same
      // Markdown parser so quoted code and invented citations stay inert.
      if (!items && /https?:\/\/|\[(?:来源\s*)?\d/i.test(reply.text)) items=render(null,chat,reply);
      if (items?.size) break;
    }
    box.hidden = !items?.size;
    if (summaryItems.get(box) === items && summaryItems.has(box)) return;
    summaryItems.set(box,items);
    const focus = box.contains(document.activeElement) ? document.activeElement.dataset.answerAnchor : null;
    box.replaceChildren();
    if (!box.hidden) box.append(element('h4','',t('来源 · ','Sources · ')+items.size),sourceList(items,true));
    if (focus) ([...box.querySelectorAll('button')].find(el => el.dataset.answerAnchor === focus) ||
      box.closest('.run-summary')?.querySelector('.run-summary-close'))?.focus({preventScroll:true});
  }

  function artifactType(file) {
    const extension = /\.(tar\.gz|[a-z\d]{1,8})$/i.exec(file.name)?.[1].toLowerCase();
    if (['png','jpg','jpeg','webp','gif'].includes(extension)) return {icon:'image',label:t('图片','Image')};
    if (['html','htm'].includes(extension)) return {icon:'globe',label:t('网页','Web page')};
    const format = extension?.toUpperCase();
    if (['csv','tsv','xlsx','xls','ods'].includes(extension)) return {icon:'table',label:t('{format} 表格','{format} spreadsheet',{format})};
    if (['zip','7z','tar','tar.gz','rar','gz','tgz'].includes(extension)) return {icon:'archive',label:t('{format} 压缩包','{format} archive',{format})};
    return {icon:'file',label:format ? t('{format} 文件','{format} file',{format}) : t('文件','File')};
  }

  function setArtifactStatus(node,state = '') {
    const labels = {missing:['原文件缺失','Original missing'],unavailable:['无法访问','Unavailable'],
      changed:['内容已更新','Contents updated'],original:['仅原件','Original only']};
    node.hidden = !Object.hasOwn(labels,state);
    node.dataset.state = state;
    node.textContent = node.hidden ? '' : t(...labels[state]);
  }

  function rememberArtifactState(id,state) {
    artifactStates.delete(id);
    if (state) artifactStates.set(id,state);
    if (artifactStates.size > 128) artifactStates.delete(artifactStates.keys().next().value);
    for (const card of document.querySelectorAll('.artifact-card[data-artifact-id]')) {
      if (card.dataset.artifactId === id) setArtifactStatus(card.querySelector('.artifact-status'),state);
    }
  }

  function artifactCard(chat,message,file,inOutputs = false) {
    const card = button('','artifact-card '+(inOutputs ? 'wb-output-item' : 'answer-artifact'),() => openArtifact(chat,message,file,card));
    card.dataset.artifactId = file.id;
    card.dataset.answerAnchor = 'artifact-card:' + file.id;
    card.title = file.path;
    const type = artifactType(file);
    const icon = element('span','answer-file-icon');
    icon.append(CognixIcon(type.icon));
    const summary = element('span','artifact-card-copy');
    const typeLine = element('span','artifact-preview-meta');
    const status = element('span','artifact-status');
    setArtifactStatus(status,artifactStates.get(file.id));
    typeLine.append(element('span','artifact-format',type.label),status);
    if (window.CognixArtifactDelivery) typeLine.append(CognixArtifactDelivery.badge(chat,message,file));
    summary.append(element('strong','answer-artifact-name',file.name),typeLine);
    const folder = artifactDirectory(file);
    if (folder) summary.append(element('small','artifact-card-location',folder));
    const preview = element('span','artifact-card-preview',t('预览','Preview'));
    preview.append(CognixIcon('chevron-right'));
    card.append(icon,summary,preview);
    return fileMenu(card,chat,message,file);
  }

  function artifactDirectory(file) {
    const path = file.path.replaceAll('\\','/');
    const relative = path.replace(deliveryFolder,'');
    const directory = relative.slice(0,Math.max(0,relative.lastIndexOf('/')));
    return [relative !== path && t('交付目录','Delivery folder'),directory].filter(Boolean).join(' / ');
  }
  window.CognixAnswerResults = Object.freeze({render,sync,webAddress,showWeb,openImage,openAttachment,showLinkFailure,captureOrigin,returnToOrigin,
    deferPreview,restoreFileFocus,renderSummarySources,renderOutputs,openArtifact,closePreview,closeAllPreviews,refreshPreview,changeLink,currentOrigin,
    hasSources:reply => Boolean(cachedSources(selected(),reply)?.size)});
})();

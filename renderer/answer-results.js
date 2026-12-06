'use strict';

(() => {
  const t = window.CognixI18n?.t || (text => text);
  let currentPreview = null;
  let previewWidth = .44;
  let dismissHint, hintOwner;
  let previewObserver;
  const waitingPreviews = new Map();
  const replySources = new WeakMap();
  const expandedSources = new Set();
  const deliveryFolder = /^\.cognix-output\/[\da-f-]{36}\//i;

  function deferPreview(node,load) {
    queueMicrotask(() => {
      if (!node.isConnected) return;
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

  function webAddress(raw) {
    if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw) || /[\u0000-\u0020\\\u007f]/.test(raw)) return null;
    try {
      const url = new URL(raw);
      return url.hostname && !url.username && !url.password ? url : null;
    } catch { return null; }
  }

  function showWeb(url, title, excerpt, chat, message, opener, {onReturn} = {}) {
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
      if (chat && message) actions.prepend(button(t('在右侧查看','View in side panel'),'dialog-btn',() => {
        closeModal();
        const {body,toolbar,feedback} = previewFrame(chat,message,{name:title,path:url.href},opener);
        body.append(element(excerpt ? 'pre' : 'p',excerpt ? 'attachment-text' : 'answer-preview-note',
          excerpt || t('打开原网页阅读全文。','Open the source page to read the full text.')));
        toolbar.append(button(t('打开网页','Open web page'),'dialog-btn',() =>
          api.openSource(url.href).catch(error => {feedback.textContent = cleanError(error);})));
      }));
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

  function closePreview(restoreFocus = true) {
    if (!currentPreview) return;
    const {pane,messageId,opener,place,divider,observer,events} = currentPreview;
    currentPreview = null;
    events.abort();
    observer.disconnect();
    divider.remove();
    pane.remove();
    const canvas = $('canvas');
    canvas.classList.remove('answer-preview-open');
    delete canvas.dataset.previewMode;
    $('main').style.removeProperty('--preview-width');
    for (const content of [$('thread'),canvas.querySelector('.compose-area')]) content.inert = false;
    if (!restoreFocus) return;
    const row = document.getElementById('message-' + messageId);
    const replacement = [...(row?.querySelectorAll('[data-answer-anchor],[data-artifact-id]') || [])]
      .find(node => opener?.dataset.answerAnchor ? node.dataset.answerAnchor === opener.dataset.answerAnchor
        : opener?.dataset.artifactId && node.dataset.artifactId === opener.dataset.artifactId);
    const thread = $('thread');
    const target = opener?.isConnected ? opener : replacement;
    if (target?.closest('details')) target.closest('details').open = true;
    if (place?.offset != null && target?.getClientRects().length) {
      thread.scrollTop += target.getBoundingClientRect().top - thread.getBoundingClientRect().top - place.offset;
    } else if (place) thread.scrollTop = place.top;
    (target || row || thread).focus({preventScroll:true});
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

  function previewFrame(chat,message,item,opener,onRefresh) {
    closePreview(false);
    dismissHint?.();
    const thread = $('thread');
    const place = {top:thread.scrollTop,offset:thread.contains(opener)
      ? opener.getBoundingClientRect().top-thread.getBoundingClientRect().top : null};
    const pane = element('aside','answer-preview');
    pane.id = 'answerPreview';
    pane.setAttribute('aria-labelledby','answerPreviewTitle');
    const title = element('h2','',item.name);
    title.id = 'answerPreviewTitle';
    title.title = item.name;
    title.tabIndex = -1;
    const heading = element('div','answer-preview-head');
    const close = iconButton('x',t('关闭预览','Close preview'),'icon-btn',() => closePreview());
    const refresh = iconButton('refresh',t('刷新','Refresh'),'icon-btn',onRefresh);
    refresh.hidden = !onRefresh;
    let full = false;
    const expand = iconButton('expand',t('展开为全宽','Expand to full width'),'icon-btn',() => {full = !full; layout();});
    expand.id = 'expandAnswerPreview';
    expand.setAttribute('aria-controls',pane.id);
    const location = element('p','answer-preview-path',item.path);
    location.title = item.path;
    const identity = element('div','answer-preview-identity');
    identity.append(title,location);
    const controls = element('div','answer-preview-controls');
    controls.append(refresh,expand,close);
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
    const canvas = $('canvas');
    const divider = element('div','workspace-divider');
    divider.id = 'previewDivider';
    divider.tabIndex = 0;
    divider.setAttribute('role','separator');
    divider.setAttribute('aria-orientation','vertical');
    divider.setAttribute('aria-controls',pane.id);
    divider.setAttribute('aria-label',t('调整预览宽度','Resize preview'));
    canvas.append(divider,pane);
    canvas.classList.add('answer-preview-open');
    const observer = new ResizeObserver(layout);
    observer.observe(canvas);
    const events = new AbortController();
    currentPreview = {pane,divider,observer,events,chatId:chat.id,messageId:message.id,opener,place};

    function limits() {
      const width = canvas.clientWidth;
      return {width,min:300,max:Math.max(300,width-354)};
    }
    function setWidth(value,remember = false) {
      const {width,min,max} = limits();
      const pixels = Math.round(Math.min(max,Math.max(min,value)));
      if (remember) previewWidth = pixels / width;
      $('main').style.setProperty('--preview-width',pixels+'px');
      for (const [key,val] of [['min',min],['max',max],['now',pixels]]) divider.setAttribute('aria-value'+key,String(val));
      divider.setAttribute('aria-valuetext',Math.round(pixels/width*100)+'%');
    }
    function layout() {
      if (!pane.isConnected) return;
      const width = canvas.clientWidth;
      const narrow = width < 690;
      const mode = narrow ? 'compact' : full ? 'full' : 'split';
      const moveFocus = (narrow && expand === document.activeElement) || (mode !== 'split' &&
        (divider === document.activeElement || document.activeElement?.closest('#thread,.compose-area')));
      canvas.dataset.previewMode = mode;
      for (const content of [$('thread'),canvas.querySelector('.compose-area')]) content.inert = mode !== 'split';
      divider.hidden = mode !== 'split';
      expand.hidden = narrow;
      expand.setAttribute('aria-pressed',String(full));
      expand.setAttribute('aria-label',full ? t('还原分屏','Restore split view') : t('展开为全宽','Expand to full width'));
      expand.title = expand.getAttribute('aria-label');
      expand.replaceChildren(CognixIcon(full ? 'collapse' : 'expand'));
      if (mode === 'split') setWidth(width*previewWidth);
      if (moveFocus) title.focus({preventScroll:true});
    }
    divider.addEventListener('pointerdown',event => {
      if (event.button !== 0) return;
      divider.setPointerCapture(event.pointerId);
      divider.focus({preventScroll:true});
      divider.dataset.resizing = 'true';
    });
    divider.addEventListener('pointermove',event => {
      if (divider.hasPointerCapture(event.pointerId)) setWidth(canvas.getBoundingClientRect().right-event.clientX,true);
    });
    divider.addEventListener('lostpointercapture',() => {delete divider.dataset.resizing;});
    divider.addEventListener('keydown',event => {
      const {min,max} = limits();
      const now = Number(divider.getAttribute('aria-valuenow'));
      const width = {ArrowLeft:now+16,ArrowRight:now-16,Home:min,End:max}[event.key];
      if (width === undefined) return;
      event.preventDefault();setWidth(width,true);
    });
    canvas.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closePreview(); }
    },{signal:events.signal});
    layout();
    close.focus({preventScroll:true});
    return {pane,body,feedback,toolbar,refresh,location,controls};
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
    const frame = previewFrame(chat,message,info,opener,load);
    const {pane,body,feedback,toolbar,refresh} = frame;
    pane.classList.add('media-image-viewer');
    const zoom = addPreviewZoom(frame);
    async function load() {
      refresh.disabled = true;toolbar.replaceChildren();zoom('');
      previewState(body,feedback,'loading',t('正在读取图片…','Loading image…'));
      try {
        const original = image.dataUrl ? image : await api.loadImage(image);
        if (!pane.isConnected) return;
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
        if (pane.isConnected) previewState(body,feedback,'error',t('无法预览图片','Image preview unavailable'),cleanError(error));
      }
      finally {refresh.disabled = false;}
    }
    void load();
  }

  function openArtifact(chat, message, artifact, opener) {
    const frame = previewFrame(chat,message,artifact,opener,load);
    const {pane,body,feedback,toolbar,refresh,location} = frame;
    const zoom = addPreviewZoom(frame);
    pane.append(renderArtifactComments(artifact.id));
    let request = 0;

    async function load() {
      const sequence = ++request;
      refresh.disabled = true;
      toolbar.replaceChildren();
      zoom('');
      previewState(body,feedback,'loading',t('正在读取文件…','Reading file…'));
      try {
        const data = await api.artifactPreview(artifact.id);
        if (!pane.isConnected || sequence !== request) return;
        location.title = location.textContent = data.path || artifact.path;
        if (/\.html?$/i.test(data.name)) {
          const publish = button(t('发布网站…','Publish website…'),'dialog-btn',() => publishSite(artifact.id,data));
          publish.setAttribute('aria-haspopup','dialog');
          toolbar.append(publish);
        }
        if (data.status !== 'available') {
          const detail = previewNote(data.note) || (data.status === 'missing'
            ? t('原位置找不到文件，可能已移动或删除。','The file may have been moved or deleted.') : t('当前无法访问此文件。','The file is currently inaccessible.'));
          previewState(body,feedback,'error',t('无法预览文件','File preview unavailable'),detail);
          return;
        }
        clearPreviewState(body,feedback);
        if (data.preview) {
          body.append(previewBody(data));
          zoom(data.preview.kind);
        }
        else previewState(body,feedback,'empty',t('没有内嵌预览','No inline preview'),previewNote(data.note) ||
          t('可使用下方操作打开原文件。','Use the actions below to open the file.'));
        if (data.preview) toolbar.append(button(t('分享成果预览','Share artifact preview'),'dialog-btn',
          ()=>window.CognixCollaboration.share({kind:'artifact',id:artifact.id})));
        const extracted = ['pdf','docx','pptx','xlsx'].includes(data.preview?.format);
        if (data.preview) feedback.textContent = previewNote(data.note) || (extracted ? t('已提取文档文字。','Document text extracted.') : '');
        if (data.preview?.kind === 'text') {
          const edit = button(t('在 Space 中编辑副本','Edit a copy in Space'),'dialog-btn primary',() => {
            const text = ['html','htm'].includes(data.preview.format) ? body.innerText : data.preview.text;
            openProjects({title:data.name,text,returnToPreview:() => edit.focus({preventScroll:true})});
          });
          toolbar.prepend(edit);
        }
        for (const [action,label] of [['open',t('用默认应用打开','Open in default app')],['reveal',t('在文件夹中显示','Show in folder')],['saveAs',t('另存为…','Save as…')]]) {
          if (action === 'open' && !data.canOpen) continue;
          toolbar.append(button(label,'dialog-btn',async () => {
            toolbar.inert = true;
            refresh.disabled = true;
            try {
              const ok = await api.artifactAction(artifact.id,action);
              if (ok && action === 'saveAs') {
                delete feedback.dataset.placeholder;
                feedback.textContent = t('已另存副本。','Copy saved.');
              }
            } catch (err) {
              if (!pane.isConnected) return;
              await load();
              feedback.textContent = [cleanError(err),feedback.textContent].filter(Boolean).join(' ');
            } finally {
              toolbar.inert = false;
              refresh.disabled = false;
            }
          }));
        }
      } catch (err) {
        if (pane.isConnected && sequence === request)
          previewState(body,feedback,'error',t('无法预览文件','File preview unavailable'),cleanError(err));
      } finally {
        if (sequence === request) refresh.disabled = false;
      }
    }
    void load();
  }

  function sync(chat, path) {
    dismissHint?.();
    discardPreviews();
    if (currentPreview && (currentPreview.chatId !== chat.id ||
        !path.some(m => m.id === currentPreview.messageId))) closePreview(false);
  }

  function inlineArtifact(chat,message,file,label,index) {
    const frame = element('figure','answer-inline-image');
    const name = label || file.name;
    const open = button('','answer-inline-open',() => openArtifact(chat,message,file,open));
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
        const data = await api.artifactPreview(file.id);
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
    if (hintOwner && content.contains(hintOwner)) dismissHint?.();
    discardPreviews(content);
    const parent = message.citationScheme === 1 && !message.inherited
      ? chat.messages.find(m => m.id === message.parentId && m.role === 'user') : null;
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
      const show = opener => {
        if (file.format === 'url') {
          const [address,...excerpt] = (file.text || '').split('\n');
          const url = webAddress(address);
          if (url) { showWeb(url,file.name,excerpt.join('\n').trim(),chat,message,opener); return; }
        }
        showAttachment(file,chat,true);
      };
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
      const file = artifactFor(raw);
      if (!file) return null;
      const control = button(label,'answer-link',() => openArtifact(chat,message,file,control));
      control.dataset.answerAnchor = 'artifact-link:' + file.id + ':' + referenceIndex++;
      return control;
    }

    function image(label, raw) {
      if (imageCount >= 4 || webAddress(raw)) return null;
      const file = artifactFor(raw);
      if (!file || artifactType(file).icon !== 'image') return null;
      return inlineArtifact(chat,message,file,label,imageCount++);
    }
    content.replaceChildren(window.CognixMarkdown.render(message.text,{citation,link,image}));
    if (artifacts.length) {
      const group = element('section','answer-artifacts');
      group.setAttribute('aria-label',t('本轮成果','Files from this turn'));
      group.append(element('h3','',t('本轮成果','Files from this turn')));
      for (const file of artifacts) {
        const control = button('','answer-artifact',() => openArtifact(chat,message,file,control));
        control.dataset.artifactId = file.id;
        control.dataset.answerAnchor = 'artifact-card:' + file.id;
        control.title = file.path;
        const name = element('span','answer-artifact-name',file.name);
        const relative = file.path.replace(deliveryFolder,'');
        const type = artifactType(file);
        name.append(element('small','',relative !== file.name ? type.label+' · '+relative : type.label));
        const mark = element('span','answer-file-icon');
        mark.append(CognixIcon(type.icon));
        control.append(mark,name,CognixIcon('chevron-right'));
        group.append(control);
      }
      content.append(group);
    }
    replySources.set(message,sources);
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

  function renderSummarySources(box,reply) {
    const items = reply.status !== 'pending' ? replySources.get(reply) : undefined;
    const key = JSON.stringify([document.documentElement.lang,[...items || []].map(([id,value]) => [id,value.name,value.description])]);
    box.hidden = !items?.size;
    if (box.dataset.sources === key) return;
    box.dataset.sources = key;
    const focus = box.contains(document.activeElement) ? document.activeElement.dataset.answerAnchor : null;
    box.replaceChildren();
    if (!box.hidden) box.append(element('h4','',t('来源 · ','Sources · ')+items.size),sourceList(items,true));
    if (focus) ([...box.querySelectorAll('button')].find(el => el.dataset.answerAnchor === focus) ||
      box.closest('.run-summary').querySelector('.run-summary-close')).focus({preventScroll:true});
  }

  function artifactType(file) {
    const extension = /\.([a-z\d]{1,8})$/i.exec(file.name)?.[1].toLowerCase();
    if (['png','jpg','jpeg','webp','gif'].includes(extension)) return {icon:'image',label:t('图片','Image')};
    if (['html','htm'].includes(extension)) return {icon:'globe',label:t('网页','Web page')};
    return {icon:'file',label:extension?.toUpperCase() || t('文件','File')};
  }
  window.CognixAnswerResults = Object.freeze({render,sync,webAddress,showWeb,openImage,deferPreview,renderSummarySources,
    hasSources:reply => Boolean(replySources.get(reply)?.size)});
})();

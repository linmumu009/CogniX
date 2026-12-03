'use strict';

(() => {
  let currentPreview = null;
  const deliveryFolder = /^\.cognix-output\/[\da-f-]{36}\//i;

  function webAddress(raw) {
    if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw) || /[\u0000-\u0020\\\u007f]/.test(raw)) return null;
    try {
      const url = new URL(raw);
      return url.hostname && !url.username && !url.password ? url : null;
    } catch { return null; }
  }

  function showWeb(url, title, excerpt) {
    openModal('网页来源', body => {
      const status = element('p','form-error');
      status.setAttribute('role','alert');
      if (title !== url.href) body.append(element('strong','',title));
      body.append(element('p','answer-web-address',url.href));
      if (excerpt) body.append(element('pre','attachment-text',excerpt));
      const open = button('打开网页','dialog-btn primary',async () => {
        open.disabled = true;
        try { await api.openSource(url.href); if (open.isConnected && $('modal').open) closeModal(); }
        catch (err) { status.textContent = cleanError(err); }
        finally { open.disabled = false; }
      });
      const actions = element('div','dialog-actions');
      actions.append(button('取消','dialog-btn',closeModal),open);
      body.append(status,actions);
    });
  }

  function cleanError(error) {
    return String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  function publishSite(id, file) {
    openModal('发布网站', body => {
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
      const label = element('label','model-heading','托管服务提供的发布网址');
      label.htmlFor = input.id;
      const record = element('p','modal-note');
      const actions = element('div','site-actions');
      const links = element('div','site-actions');
      const reveal = button('定位源文件','dialog-btn',() => run(() => api.artifactAction(id,'reveal')));
      const host = button('打开 Netlify Drop','dialog-btn primary',() => run(async () => {
        await api.openSource('https://app.netlify.com/drop');
        status.textContent = '请在浏览器中选择站点文件夹。发布完成后可在下方登记网址。';
      }));
      reveal.disabled = file.status !== 'available';
      host.disabled = file.status !== 'available';
      actions.append(reveal,host);
      panel.append(element('p','model-heading','源文件所在目录'),element('p','answer-web-address',directory),
        element('p','modal-note', '准备一个只包含公开文件的站点文件夹，将首页命名为 index.html 放在根目录，并带上需要的图片和样式。打开 Netlify Drop 后，手动将该文件夹拖入网页发布。'),
        actions,label,input,record,links,status);
      let address = '';
      const reopen = button('打开登记的网址','dialog-btn',() => run(() => api.openSource(address)));
      const update = button('保存网址','dialog-btn',() => run(async () => {
        const url = webAddress(input.value.trim());
        if (!url) throw new Error('请输入完整的 HTTP 或 HTTPS 网站地址。');
        display(await api.artifactSiteAddress(id,url.href));
        status.textContent = '已在本机保存网址。';
      }));
      const remove = button('移除网址记录','message-action',() => run(async () => {
        display(await api.artifactSiteAddress(id,''));
        status.textContent = '已移除本机记录。';
      }));
      links.append(update,reopen,remove);
      function display(value) {
        address = value;
        input.value = address;
        reopen.hidden = remove.hidden = !address;
        record.textContent = address ? '此网址由你登记。线上发布状态以托管服务为准。' : '本机尚未登记此成果的发布网址。';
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
    const {pane,messageId,artifactId,opener} = currentPreview;
    currentPreview = null;
    pane.remove();
    $('canvas').classList.remove('answer-preview-open');
    if (!restoreFocus) return;
    const row = document.getElementById('message-' + messageId);
    const replacement = [...(row?.querySelectorAll('.answer-artifact') || [])]
      .find(node => node.dataset.artifactId === artifactId);
    (opener.isConnected ? opener : replacement || $('thread')).focus({preventScroll:true});
  }

  function previewBody(snapshot) {
    const file = snapshot.preview;
    if (!file) return element('p','answer-preview-note',snapshot.note || '此文件格式暂不支持内嵌预览。');
    if (file.kind === 'image') {
      const img = element('img','answer-preview-image');
      img.alt = snapshot.name;
      img.src = file.dataUrl;
      return img;
    }
    if (['html','htm'].includes(file.format) && window.CognixSitePreview) return window.CognixSitePreview.render(file.text);
    if (['markdown','md','tex'].includes(file.format)) return window.CognixMarkdown.render(file.text);
    const pre = element('pre','answer-preview-text',file.text);
    pre.tabIndex = 0;
    return pre;
  }

  function openArtifact(chat, message, artifact, opener) {
    closePreview(false);
    const pane = element('aside','answer-preview');
    pane.id = 'answerPreview';
    pane.setAttribute('aria-labelledby','answerPreviewTitle');
    const title = element('h2','',artifact.name);
    title.id = 'answerPreviewTitle';
    title.tabIndex = -1;
    const heading = element('div','answer-preview-head');
    const close = iconButton('x','关闭预览','icon-btn',() => closePreview());
    const refresh = iconButton('refresh','刷新','icon-btn',() => load());
    heading.append(title,refresh,close);
    const location = element('p','answer-preview-path',artifact.path);
    const body = element('div','answer-preview-body');
    const feedback = element('p','answer-preview-status');
    feedback.setAttribute('role','status');
    const toolbar = element('div','answer-preview-actions');
    pane.append(heading,location,body,feedback,toolbar,renderArtifactComments(artifact.id));
    const canvas = $('canvas');
    canvas.append(pane);
    canvas.classList.add('answer-preview-open');
    currentPreview = {pane,chatId:chat.id,messageId:message.id,artifactId:artifact.id,opener};
    pane.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); closePreview(); }
    });
    title.focus({preventScroll:true});
    let request = 0;

    async function load() {
      const sequence = ++request;
      refresh.disabled = true;
      feedback.textContent = '正在读取文件…';
      toolbar.replaceChildren();
      body.replaceChildren();
      try {
        const data = await api.artifactPreview(artifact.id);
        if (!pane.isConnected || sequence !== request) return;
        location.textContent = data.path || artifact.path;
        if (/\.html?$/i.test(data.name)) {
          const publish = button('发布网站…','dialog-btn',() => publishSite(artifact.id,data));
          publish.setAttribute('aria-haspopup','dialog');
          toolbar.append(publish);
        }
        if (data.status !== 'available') {
          feedback.textContent = data.note || (data.status === 'missing'
            ? '原位置找不到文件，可能已移动或删除。' : '当前无法访问此文件。');
          return;
        }
        body.append(previewBody(data));
        const extracted = ['pdf','docx','pptx','xlsx'].includes(data.preview?.format);
        feedback.textContent = data.preview ? (data.note || (extracted ? '已提取文档文字。' : '')) : '';
        if (data.preview?.kind === 'text') {
          toolbar.append(button('在 Space 中编辑副本','dialog-btn',() => {
            const text = ['html','htm'].includes(data.preview.format) ? body.innerText : data.preview.text;
            openProjects({title:data.name, text});
          }));
        }
        for (const [action,label] of [['open','用默认应用打开'],['reveal','在文件夹中显示'],['saveAs','另存为…']]) {
          if (action === 'open' && !data.canOpen) continue;
          toolbar.append(button(label,'dialog-btn',async () => {
            toolbar.inert = true;
            refresh.disabled = true;
            try {
              const ok = await api.artifactAction(artifact.id,action);
              if (ok && action === 'saveAs') feedback.textContent = '已另存副本。';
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
        if (sequence === request) feedback.textContent = cleanError(err);
      } finally {
        if (sequence === request) refresh.disabled = false;
      }
    }
    void load();
  }

  function sync(chat, path) {
    if (currentPreview && (currentPreview.chatId !== chat.id ||
        !path.some(m => m.id === currentPreview.messageId))) closePreview(false);
  }

  function render(content, chat, message) {
    const parent = message.citationScheme === 1 && !message.inherited
      ? chat.messages.find(m => m.id === message.parentId && m.role === 'user') : null;
    const materials = parent?.attachments || [];
    const artifacts = (Array.isArray(message.artifacts) ? message.artifacts : [])
      .filter(item => item && typeof item.id === 'string' && typeof item.path === 'string' && typeof item.name === 'string');
    const sources = new Map();

    function reference(key,name,label,action,cls) {
      if (!sources.has(key)) sources.set(key,{name,action});
      const control = button(label,cls,action);
      control.title = name;
      return control;
    }

    function citation(index,literal) {
      const file = materials[index-1];
      if (!file) return null;
      const show = () => {
        if (file.format === 'url') {
          const [address,...excerpt] = (file.text || '').split('\n');
          const url = webAddress(address);
          if (url) { showWeb(url,file.name,excerpt.join('\n').trim()); return; }
        }
        showAttachment(file,chat,true);
      };
      return reference(index,'['+index+'] '+file.name,literal,show,'answer-citation');
    }

    function link(label, raw) {
      const url = webAddress(raw);
      if (url) return reference(url.href,url.href,label,() => showWeb(url,label),'answer-link');
      let relative = raw;
      try { relative = decodeURIComponent(raw); } catch { /* A literal percent is valid in a file name. */ }
      relative = relative.replaceAll('\\','/').replace(/^\.\//,'');
      const matches = artifacts.filter(item => {
        const path = item.path.replaceAll('\\','/');
        return (Array.isArray(item.links) && item.links.includes(raw)) || path === relative ||
          path.replace(deliveryFolder,'') === relative;
      });
      if (matches.length !== 1) return null;
      const file = matches[0];
      return button(label,'answer-link',e => openArtifact(chat,message,file,e.currentTarget));
    }
    content.replaceChildren(window.CognixMarkdown.render(message.text,{citation,link}));
    if (sources.size) {
      const details = element('details','answer-sources');
      details.append(element('summary','','来源 · '+sources.size));
      const list = element('ul');
      for (const {name,action} of sources.values()) {
        const row = element('li');
        row.append(button(name,'answer-source',action));
        list.append(row);
      }
      details.append(list);
      content.append(details);
    }
    if (artifacts.length) {
      const group = element('section','answer-artifacts');
      group.setAttribute('aria-label','本轮成果');
      group.append(element('h3','','本轮成果'));
      for (const file of artifacts) {
        const control = button('','answer-artifact',e => openArtifact(chat,message,file,e.currentTarget));
        control.dataset.artifactId = file.id;
        control.title = file.path;
        const name = element('span','answer-artifact-name',file.name);
        const relative = file.path.replace(deliveryFolder,'');
        if (relative !== file.name) name.append(element('small','',relative));
        control.append(CognixIcon('layers'),name,CognixIcon('chevron-right'));
        group.append(control);
      }
      content.append(group);
    }
  }
  window.CognixAnswerResults = Object.freeze({render,sync});
})();

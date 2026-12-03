'use strict';

window.CognixMediaImages = (() => {
  const t = (zh,en) => uiText(zh,en);
  const isResult = m => m?.role === 'assistant' && m.attachments?.some(item => item.kind === 'image');
  const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
  const variationPrompt = () => t('以这张图为参考，保留主题和风格，创作一张构图不同的变体。','Keep the subject and style of the reference image and create a variation with a different composition.');
  const imageInputs = chat => [...files(chat),...conversationPath(chat).slice().reverse().flatMap(m => m.attachments || [])]
    .filter((f,i,items) => f.kind === 'image' && !f.unavailable && ['image/png','image/jpeg','image/webp'].includes(f.mime) &&
      items.findIndex(other => (f.imageHash || f.dataUrl) === (other.imageHash || other.dataUrl)) === i);
  function field(title,input) {
    const label = element('label','image-field');
    label.append(element('span','',title),input);return label;
  }
  function option(value,label) {return new Option(label,value);}

  function open(chat,initial = {}) {
    if (!chat || chat !== selected()) return;
    if (activeIn(chat.id)) {notice(t('请等当前回复完成后再创建图片。','Wait for the current reply before creating an image.'));return;}
    openModal(t('图像工作室','Image studio'),body => {
      const form = element('form','image-studio');
      body.append(form);
      const mode = element('select','modal-input'),size = element('select','modal-input');
      mode.id = 'imageMode';size.id = 'imageSize';
      mode.append(option('generate',t('生成','Generate')),option('edit',t('编辑参考图','Edit a reference image')),option('variation',t('创建变体','Create a variation')));
      mode.value = initial.mode || 'generate';
      for (const item of ['auto','1024x1024','1536x1024','1024x1536'])
        size.append(option(item,item === 'auto' ? t('自动','Automatic') : item.replace('x',' × ')));
      size.value = initial.size || 'auto';
      const settings = element('div','image-choices');
      settings.append(field(t('操作','Action'),mode),field(t('尺寸','Size'),size));
      const connections = element('div','image-connections');
      const sources = imageInputs(chat);
      if (initial.source && !sources.some(s => (s.imageHash || s.dataUrl) === (initial.source.imageHash || initial.source.dataUrl))) sources.unshift(initial.source);
      const refs = element('div','image-references');
      const pick = element('select','modal-input');pick.id = 'imageReference';
      pick.append(option('',t('选择一张图片','Choose an image')));
      sources.forEach((f,i) => pick.append(option(String(i),f.name)));
      if (initial.source) pick.value = String(sources.findIndex(f => (f.imageHash || f.dataUrl) === (initial.source.imageHash || initial.source.dataUrl)));
      else if (sources.length) pick.value = '0';
      const input = element('input');input.type = 'file';input.hidden = true;input.id = 'imageReferenceFile';input.accept = 'image/png,image/jpeg,image/webp';
      const local = button(t('从本机选择…','Choose from device…'),'dialog-btn',() => input.click());
      refs.append(field(t('参考图','Reference image'),pick),local,input);
      const prompt = element('textarea','modal-input image-prompt');
      prompt.id = 'imagePrompt';prompt.required = true;prompt.maxLength = 32000;
      prompt.value = initial.prompt || '';
      const billing = element('p','modal-note',t('发送描述及所选参考图到图像供应商，按所选模型计费。结果保存在本次对话中。','The description and selected reference image go to the image provider. Its model rates apply. The result is saved in this chat.'));
      const status = element('p','modal-note');status.id = 'imageStatus';status.setAttribute('role','status');
      const submit = element('button','dialog-btn primary',t('创建图片','Create image'));submit.type = 'submit';submit.id = 'imageSubmit';
      const cancel = button(t('取消请求','Cancel request'),'dialog-btn',() => {
        cancelled = true;
        void api.media.cancel('image').catch(e => {status.textContent = errorText(e);});
      });
      cancel.id = 'imageCancel';cancel.hidden = true;
      const actions = element('div','dialog-actions');actions.append(cancel,submit);
      const controls = element('fieldset','image-controls');
      controls.append(connections,settings,refs,field(t('图像描述','Image description'),prompt));
      form.append(controls,billing,status,actions);
      let selector,working = false,loadingFile = false,cancelled = false;
      function sync() {
        refs.hidden = mode.value === 'generate';
        if (mode.value === 'variation' && !prompt.value.trim()) prompt.value = variationPrompt();
        submit.disabled = !selector || working || loadingFile;
        controls.disabled = working;
        cancel.hidden = !working;
      }
      mode.onchange = sync;
      input.onchange = async () => {
        const file = input.files[0];if (!file) return;
        loadingFile = true;sync();status.textContent = '';
        try {
          if (file.size > 8 * 1024 * 1024) throw new Error(t('图片超过 8 MiB。','This image exceeds 8 MiB.'));
          const att = await api.importAttachment(file.name,new Uint8Array(await file.arrayBuffer()));
          if (!['image/png','image/jpeg','image/webp'].includes(att.mime)) throw new Error(t('请选择 PNG、JPEG 或 WebP 图片。','Choose a PNG, JPEG or WebP image.'));
          const bitmap = await createImageBitmap(file);bitmap.close();
          sources.push(att);pick.append(option(String(sources.length-1),att.name));pick.value = String(sources.length-1);
        } catch (e) {status.textContent = errorText(e);}
        finally {loadingFile = false;input.value = '';sync();}
      };
      // The menu and studio reuse one dialog. Its queued "close" event can
      // belong to the previous screen, so observe the lifetime of this form.
      const dialog = $('modal');
      const lifetime = new MutationObserver(() => {
        if (dialog.open && form.isConnected) return;
        lifetime.disconnect();cancelled = true;
        if (working) void api.media.cancel('image').catch(() => {});
      });
      lifetime.observe(dialog,{attributes:true,attributeFilter:['open']});
      lifetime.observe(body,{childList:true});
      form.onsubmit = async event => {
        event.preventDefault();if (working || !selector) return;
        try {
          if (selected() !== chat || activeIn(chat.id)) throw new Error(t('当前对话已变化，请重新打开图像工作室。','The chat changed. Reopen the image studio.'));
          const source = pick.value === '' ? null : sources[Number(pick.value)];
          if (mode.value !== 'generate' && !source) throw new Error(t('请选择参考图。','Select a reference image.'));
          const route=selector.value();
          working = true;cancelled = false;sync();status.textContent = t('正在请求图像服务…','Requesting an image…');
          if (!await save(true)) throw new Error(t('当前草稿未能保存。','The current draft could not be saved.'));
          if (cancelled) throw new Error(t('图像请求已取消。','Image request cancelled.'));
          if (!form.isConnected || !$('modal').open) return;
          await api.media.run('image',{...route,chatId:chat.id,headId:chat.headId,mode:mode.value,size:size.value,
            prompt:prompt.value,source:mode.value === 'generate' ? undefined : source});
          await window.CognixShared.refresh();
          working = false;
          if (form.isConnected && $('modal').open) closeModal();
          if (selected() === chat) notice(t('图片已保存到对话。','Image saved in this chat.'));
        } catch (e) {status.textContent = errorText(e);}
        finally {working = false;sync();}
      };
      window.CognixMedia.connectionControls(connections,{kind:'image',providerId:initial.providerId || chat.providerId,model:initial.model})
        .then(control => {selector=control;sync();}).catch(e => {status.textContent=errorText(e);});
      sync();
    });
  }

  function retry(chat,m) {
    const original = chat.messages.find(q => q.id === m.parentId), source = original?.attachments?.find(f => f.kind === 'image');
    open(chat,{prompt:original?.text || '',mode:m.imageOperation || (source ? 'edit':'generate'),size:m.imageSize || 'auto',
      source,providerId:m.providerId,model:m.model});
  }

  function renderResult(content,chat,m) {
    if (!isResult(m)) return;
    const image = m.attachments.find(f => f.kind === 'image');
    const card = element('figure','media-image-result');
    const preview = button('','media-image-preview',() => window.CognixAnswerResults.openImage(chat,m,image,preview));
    preview.dataset.artifactId=image.imageHash || '';
    preview.title = t('预览原图','Preview original image');
    const img = element('img');img.alt = image.name;img.loading = 'lazy';preview.append(img);
    const status = element('span','modal-note');status.setAttribute('role','status');
    img.onerror = () => {status.textContent = t('无法解码此图片，请检查供应商返回的文件。','The image could not be decoded. Check the file returned by the provider.');};
    const actions = element('figcaption','image-result-actions');
    const saveAs = button(t('图片另存为…','Save image as…'),'message-action',async () => {
      saveAs.disabled = true;
      try {if (await api.media.saveImage(image)) status.textContent=t('图片已保存。','Image saved.');}
      catch (e) {status.textContent = errorText(e);} finally {saveAs.disabled = false;}
    });
    saveAs.classList.add('image-save-as');
    const edit = button(t('编辑图片','Edit image'),'message-action',() => open(chat,{source:image,mode:'edit',providerId:m.providerId,model:m.model}));
    edit.classList.add('image-edit');
    const vary = button(t('创建变体','Create variation'),'message-action',() => open(chat,{source:image,mode:'variation',providerId:m.providerId,model:m.model}));
    vary.classList.add('image-variation');
    const reuse = button(t('加入本轮附件','Attach to draft'),'message-action',() => {
      try {attachToDraft(chat,image);status.textContent=t('已添加到草稿。','Added to draft.');} catch (e) {status.textContent=errorText(e);}
    });
    actions.append(saveAs,edit,vary,reuse);card.append(preview,actions,status);content.append(card);
    if (image.unavailable) status.textContent = t('此设备缺少图片原件。','The image is missing on this device.');
    else if (image.dataUrl) img.src = image.dataUrl;
    else {
      // Resolve only visible previews. Long histories can hold many 8 MiB images.
      const observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer.disconnect();
        api.loadImage(image).then(original => {if (img.isConnected) img.src=original.dataUrl;})
          .catch(e => {status.textContent=errorText(e);});
      });
      observer.observe(img);
    }
  }
  return {open,isResult,renderResult,retry};
})();

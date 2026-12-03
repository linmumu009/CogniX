'use strict';

// An unfinished import belongs to the chat where the user started it.
const fileJobs = new Map();
const jobsFor = chat => fileJobs.get(chat.id) || [];
const textBudget = 256 * 1024;
const maxAttachments = 5;
const byteLength = value => new TextEncoder().encode(value).byteLength;

function attachToDraft(chat, attachment, job) {
  const reserved = jobsFor(chat).filter(other => other !== job).length;
  replaceDraftFiles(chat,[...files(chat), attachment],reserved);
}

function replaceDraftFiles(chat, items, reserved = jobsFor(chat).length) {
  if (!state.chats.includes(chat)) throw new Error('这段对话已删除。');
  if (items.length + reserved > maxAttachments) throw new Error('每条消息最多添加 5 份材料。');
  if (items.reduce((total,item) => total + byteLength(item.text || ''),0) > textBudget) {
    throw new Error('本轮材料的文字合计超过 256 KiB，请移除材料或缩短内容。');
  }
  pendingFiles.set(chat.id,items);
  save();
  refreshMaterials(chat);
}

function refreshMaterials(chat) {
  if (selected() === chat) {renderFiles(); syncSend();}
  renderSidebar();
}

function forgetJob(chat, job) {
  const remaining = jobsFor(chat).filter(other => other !== job);
  if (remaining.length) fileJobs.set(chat.id,remaining); else fileJobs.delete(chat.id);
}

async function runImport(chat, job) {
  job.error = '';
  refreshMaterials(chat);
  try {
    const attachment = await job.read();
    if (!jobsFor(chat).includes(job)) return;
    if (attachment) attachToDraft(chat,attachment,job);
    forgetJob(chat,job);
  } catch (error) {
    job.error = String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }
  refreshMaterials(chat);
}

function queueImport(chat, name, read) {
  if (files(chat).length + jobsFor(chat).length >= maxAttachments) {
    notice('每条消息最多添加 5 份材料。'); return;
  }
  const job = {name,read,error:''};
  fileJobs.set(chat.id,[...jobsFor(chat),job]);
  void runImport(chat,job);
}

function importBrowserFiles(chat, incoming) {
  const available = maxAttachments - files(chat).length - jobsFor(chat).length;
  if (incoming.length > available) {
    notice('本轮还可添加 ' + available + ' 份材料，请重新选择。'); return;
  }
  for (const file of incoming) {
    queueImport(chat,file.name,async () => {
      if (file.size > 8 * 1024 * 1024) throw new Error('单个文件超过 8 MiB。');
      const attachment = await api.importAttachment(file.name,new Uint8Array(await file.arrayBuffer()));
      if (attachment.kind === 'image') {
        try {const bitmap = await createImageBitmap(file); bitmap.close();}
        catch {throw new Error('图片无法解码，请重新导出后再添加。');}
      }
      return attachment;
    });
  }
}

function deliveryFor(chat) {
  return imageDelivery(chat.harness,chat.model,availability.get(chat.harness)?.imageModels);
}

function showAttachment(attachment, chat, historical = false) {
  openModal(attachment.name,body => {
    if (attachment.unavailable) {
      body.append(element('p','modal-note','本机缺少这份附件的快照。')); return;
    }
    const image = attachment.kind === 'image';
    const target = provider(chat.harness).name;
    const note = historical ? '这条消息保存的附件快照' : '本轮将交给 ' + target + ' 的文字';
    body.append(element('p','modal-note',image ? (historical ? '这条消息保存的原图' : deliveryFor(chat).note) : note));
    let original = attachment;
    let imageElement;
    if (image) {
      const img = element('img','attachment-image');
      img.alt = attachment.name;
      if (attachment.dataUrl) img.src = attachment.dataUrl;
      else img.hidden = true;
      imageElement = img; body.append(img);
    } else {
      const pre = element('pre','attachment-text',attachment.text);
      pre.tabIndex = 0; body.append(pre);
    }
    const feedback = element('span','modal-note');
    feedback.setAttribute('role','status');
    const saveToLibrary = button('保存到资料库','dialog-btn',async () => {
      saveToLibrary.disabled = true;
      try {await api.librarySave(original); feedback.textContent = '已保存到本机资料库。';}
      catch (error) {feedback.textContent = error.message; saveToLibrary.disabled = false;}
    });
    if (image && !attachment.dataUrl) {
      saveToLibrary.disabled = true;
      feedback.textContent = '正在读取图片…';
      api.loadImage(attachment).then(snapshot => {
        if (!imageElement.isConnected) return;
        original = snapshot; imageElement.src = snapshot.dataUrl; imageElement.hidden = false;
        saveToLibrary.disabled = false; feedback.textContent = '';
      }).catch(error => {feedback.textContent = error.message;});
    }
    const actions = element('div','dialog-actions');
    const context = attachment.projectContext;
    if (context) body.append(element('p','modal-note','选自' + (context.key === 'personal' ? '个人记忆' : '项目「' + context.projectName + '」') + '。'));
    if (context?.source) {
      actions.append(button('查看来源回答','dialog-btn',() => {
        try {openProjectSource(context.source.chatId,context.source.messageId); closeModal();}
        catch (error) {feedback.textContent = error.message;}
      }));
    } else {
      const source = attachment.sourceChatId && state.chats.find(c => c.id === attachment.sourceChatId);
      if (source) actions.append(button('查看来源聊天','dialog-btn',() => {closeModal(); openChat(source.id);}));
    }
    actions.append(saveToLibrary,button('关闭预览','dialog-btn',closeModal));
    body.append(feedback,actions);
  });
}

function showMaterials(chat) {
  const box = $('attachments');
  box.replaceChildren();
  const items = files(chat);
  box.hidden = !items.length;
  for (const f of items) {
    const chip = element('span','file-chip');
    const preview = button(f.name,'attachment-name',() => showAttachment(f,chat));
    preview.title = '预览 ' + f.name;
    chip.append(preview,iconButton('x','移除 ' + f.name,'',() => {
      pendingFiles.set(chat.id,files(chat).filter(item => item !== f)); refreshMaterials(chat); save();
    }));
    box.append(chip);
  }
  const jobs = $('importJobs');
  jobs.replaceChildren();
  for (const job of jobsFor(chat)) {
    const row = element('div','import-row');
    row.append(element('span','',job.name + ' · ' + (job.error || '正在导入…')));
    if (job.error) row.append(button('重试','message-action',() => runImport(chat,job)));
    row.append(button('移除','message-action',() => {forgetJob(chat,job); refreshMaterials(chat);}));
    jobs.append(row);
  }
  jobs.hidden = !jobs.childElementCount;
  const hint = $('deliveryNote');
  hint.hidden = !items.some(f => f.kind === 'image');
  if (!hint.hidden) {
    const delivery = deliveryFor(chat);
    hint.textContent = delivery.note;
    hint.classList.toggle('blocked',!delivery.allowed);
  }
}

function openLibrary(chat, query = '', afterUse) {
  window.CognixLibrary.open({query,onUse:async attachment => {
    if (chat !== selected()) throw new Error('请在当前对话重新选择资料。');
    attachToDraft(chat,attachment);
    afterUse?.();
  }});
}

function chatReference(chat) {
  const exchanges = recentExchanges(conversationPath(chat));
  const text = ['来源聊天：' + chat.title, ...exchanges.map(pair => '用户：' + pair.user + '\n回复：' + pair.assistant)].join('\n\n');
  return {kind:'text', format:'chat', name:'聊天 · ' + chat.title, sourceChatId:chat.id, text};
}

function pageReference(url, excerpt) {
  const parsed = new URL(url);
  if (!['http:','https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('请输入有效的 HTTP 或 HTTPS 网页地址。');
  }
  return {kind:'text', format:'url', name:'网页 · ' + parsed.hostname,
    text:parsed.href + (excerpt.trim() ? '\n\n' + excerpt.trim() : '')};
}

function addPage(chat) {
  openModal('引用浏览器标签页',body => {
    const form = element('form');
    const url = element('input','modal-input');
    url.type = 'url'; url.required = true; url.placeholder = 'https://';
    url.setAttribute('aria-label','标签页网址');
    const excerpt = element('textarea','modal-input attachment-url-text');
    excerpt.placeholder = '粘贴要引用的网页选文（可选）'; excerpt.setAttribute('aria-label','网页选文');
    const error = element('div','form-error'); error.setAttribute('role','alert');
    const submit = element('button','dialog-btn primary','添加引用'); submit.type = 'submit';
    form.append(element('p','modal-note','发送下方的网址和选文。也可以从浏览器拖入网址。'),url,excerpt,error,submit);
    form.onsubmit = event => {
      event.preventDefault();
      try {attachToDraft(chat,pageReference(url.value,excerpt.value)); closeModal();}
      catch (e) {error.textContent = e.message;}
    };
    body.append(form);
  });
}

function chooseCapture(chat) {
  openModal('截取屏幕或应用窗口',body => {
    const status = element('p','modal-note','正在查找屏幕和窗口…');
    body.append(status);
    api.captureSources().then(sources => {
      if (!status.isConnected) return;
      status.textContent = sources.length ? '选择要截取的画面。添加后可预览、移除或发送。' : '未找到可截取的屏幕或窗口。';
      for (const source of sources) {
        body.append(button(source.name,'dialog-option',() => {
          closeModal(); queueImport(chat,source.name,() => api.captureSource(source.id));
        }));
      }
    }).catch(e => {status.textContent = e.message;});
  });
}

function addMaterials() {
  if (!api) {notice('请在桌面应用中添加材料。'); return;}
  const chat = selected();
  openModal('添加附件或引用',body => {
    body.append(button('选择文件…','dialog-option',() => {closeModal(); $('fileInput').click();}),
      button('截取屏幕或应用窗口…','dialog-option',() => chooseCapture(chat)),
      button('引用文件夹清单…','dialog-option',() => {
        closeModal(); queueImport(chat,'文件夹清单',() => api.chooseFolderSnapshot());
      }),
      button('引用聊天…','dialog-option',() => {
        closeModal(); const input = $('prompt'); input.focus();
        const prefix = /[A-Za-z0-9_@]$/.test(input.value.slice(0,input.selectionStart)) ? ' @' : '@';
        input.setRangeText(prefix,input.selectionStart,input.selectionEnd,'end');
        input.dispatchEvent(new Event('input'));
      }),
      button('引用浏览器标签页…','dialog-option',() => addPage(chat)),
      button('从资料库添加…','dialog-option',() => {closeModal(); openLibrary(chat);}),
      element('p','modal-note','也可拖入文件或在输入框粘贴图片。每轮最多 5 份，文字合计 256 KiB。'));
  });
}

let mentionIndex = 0;
function hideMentions() {
  $('mentions').hidden = true; $('prompt').removeAttribute('aria-activedescendant');
}
function renderMentions() {
  const input = $('prompt'), list = $('mentions'), chat = selected();
  hideMentions(); list.replaceChildren();
  if (input.selectionStart !== input.selectionEnd) return;
  const end = input.selectionStart;
  const match = /(?:^|[^A-Za-z0-9_@])@([^@\s]{0,80})$/u.exec(input.value.slice(0,end));
  if (!match) return;
  const query = match[1], start = end - query.length - 1, original = input.value;
  const removeToken = () => {
    if (selected() === chat && input.value === original) {
      input.setRangeText('',start,end,'end'); chat.draft = input.value; sizePrompt(); syncSend(); save();
    }
    hideMentions();
  };
  const q = query.toLocaleLowerCase();
  const candidates = state.chats.filter(c => c !== chat && recentExchanges(conversationPath(c)).length)
    .filter(c => c.title.toLocaleLowerCase().includes(q) || conversationPath(c).some(m => m.text.toLocaleLowerCase().includes(q)))
    .sort((a,b) => b.updated-a.updated).slice(0,8);
  function option(label, action) {
    const b = button(label,'',action);
    b.setAttribute('role','option'); b.tabIndex = -1;
    b.id = 'mention-' + list.childElementCount;
    b.onmousedown = e => e.preventDefault();
    list.append(b);
  }
  for (const c of candidates) option('聊天 · ' + c.title,() => {
    try {attachToDraft(chat,chatReference(c)); removeToken(); input.focus();}
    catch (e) {notice(e.message);}
  });
  option(query ? '在资料库中查找「' + query + '」' : '从资料库引用…',() => {
    hideMentions(); openLibrary(chat,query,removeToken);
  });
  if (!query) {
    option('选择本机文件…',() => {removeToken(); $('fileInput').click();});
    option('引用文件夹清单…',() => {removeToken(); queueImport(chat,'文件夹清单',() => api.chooseFolderSnapshot());});
    option('引用浏览器标签页…',() => {removeToken(); addPage(chat);});
  }
  mentionIndex = 0; list.hidden = false; highlightMention();
}
function highlightMention() {
  const options = [...$('mentions').children];
  options.forEach((option,index) => option.setAttribute('aria-selected',String(index === mentionIndex)));
  $('prompt').setAttribute('aria-activedescendant',options[mentionIndex].id);
  options[mentionIndex].scrollIntoView({block:'nearest'});
}
function mentionKey(event) {
  if ($('mentions').hidden || event.isComposing || event.keyCode === 229) return false;
  const options = $('mentions').children;
  if (event.key === 'Escape') hideMentions();
  else if (event.key === 'Enter' && !event.shiftKey) options[mentionIndex].click();
  else if (['ArrowDown','ArrowUp'].includes(event.key)) {
    mentionIndex = (mentionIndex + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    highlightMention();
  } else return false;
  event.preventDefault(); return true;
}

function wireMaterials() {
  $('openLibrary').onclick = () => openLibrary(selected());
  $('pickFiles').onclick = addMaterials;
  $('fileInput').onchange = e => {
    importBrowserFiles(selected(),[...e.target.files]); e.target.value = '';
  };
  const composer = $('composer');
  document.addEventListener('dragover',e => e.preventDefault());
  document.addEventListener('drop',e => e.preventDefault());
  composer.ondragover = e => {e.preventDefault(); composer.classList.add('is-dragging');};
  composer.ondragleave = e => {if (!composer.contains(e.relatedTarget)) composer.classList.remove('is-dragging');};
  composer.ondrop = e => {
    e.preventDefault(); composer.classList.remove('is-dragging');
    const transfer = e.dataTransfer;
    if (transfer.files.length) importBrowserFiles(selected(),[...transfer.files]);
    else {
      const uri = transfer.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#'));
      if (uri) {
        try {attachToDraft(selected(),pageReference(uri,''));} catch (error) {notice(error.message);}
      } else {
        const text = transfer.getData('text/plain');
        if (text) {const input = $('prompt'); input.setRangeText(text,input.selectionStart,input.selectionEnd,'end'); input.dispatchEvent(new Event('input'));}
      }
    }
  };
  $('prompt').onpaste = e => {
    const images = [...e.clipboardData.items].filter(item => item.kind === 'file' && item.type.startsWith('image/'))
      .map(item => item.getAsFile()).filter(Boolean);
    if (images.length) {e.preventDefault(); importBrowserFiles(selected(),images);}
  };
  $('prompt').addEventListener('click',renderMentions);
  $('prompt').addEventListener('keyup',e => {if (['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) renderMentions();});
  document.addEventListener('focusin',e => {if (e.target !== $('prompt') && !$('mentions').contains(e.target)) hideMentions();});
}

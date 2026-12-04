'use strict';

const materialText = typeof uiText === 'function' ? uiText : text => text;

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
  if (!state.chats.includes(chat)) throw new Error(materialText('这段对话已删除。','This chat has been deleted.'));
  if (items.length + reserved > maxAttachments) throw new Error(materialText('每条消息最多添加 5 份材料。','A message can include up to five attachments.'));
  if (items.reduce((total,item) => total + byteLength(item.text || ''),0) > textBudget) {
    throw new Error(materialText('本轮材料的文字合计超过 256 KiB，请移除材料或缩短内容。','The attachments exceed 256 KiB of text. Remove one or shorten its contents.'));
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
    notice(materialText('每条消息最多添加 5 份材料。','A message can include up to five attachments.')); return;
  }
  const job = {name,read,error:''};
  fileJobs.set(chat.id,[...jobsFor(chat),job]);
  void runImport(chat,job);
}

function importBrowserFiles(chat, incoming, asPdf = false) {
  const available = maxAttachments - files(chat).length - jobsFor(chat).length;
  if (incoming.length > available) {
    notice(materialText('本轮还可添加 ' + available + ' 份材料，请重新选择。','Choose up to '+available+' more attachments for this turn.')); return;
  }
  for (const file of incoming) {
    queueImport(chat,file.name,async () => {
      if (file.size > 8 * 1024 * 1024) throw new Error(materialText('单个文件超过 8 MiB。','This file exceeds 8 MiB.'));
      const attachment = await api.importAttachment(file.name,new Uint8Array(await file.arrayBuffer()),asPdf);
      if (attachment.kind === 'image') {
        try {const bitmap = await createImageBitmap(file); bitmap.close();}
        catch {throw new Error(materialText('图片无法解码，请重新导出后再添加。','This image could not be decoded. Export it again and retry.'));}
      }
      return attachment;
    });
  }
}

function deliveryFor(chat, materials = []) {
  const connection = chat.providerId && chatConnection(chat.providerId);
  const model = connection?.models?.find(m => m.id === chat.model);
  const imageInput = chat.providerId ? model?.imageInput : availability.get(chat.harness)?.imageModels?.[chat.model];
  const delivery = imageDelivery(chat.harness,imageInput,materials,connection?.protocol,model?.pdfInput);
  return {...delivery,note:materialText(delivery.note,delivery.english)};
}

function previewOriginalPdf(file,pane) {
  const output = element('pre','attachment-text');
  output.hidden = true;
  const show = button(materialText('预览 PDF 文字层','Preview PDF text'),'dialog-btn',async () => {
    show.disabled = true;
    try {
      const original = file.dataUrl ? file : await api.loadImage(file);
      const bytes = Uint8Array.fromBase64(original.dataUrl.slice(original.dataUrl.indexOf(',')+1));
      const preview = await api.importAttachment(file.name,bytes);
      output.textContent = preview.text;
    } catch (error) {output.textContent = String(error.message || error).replace(/^Error invoking remote method .*?: Error: /,'');}
    output.hidden = false;
  });
  pane.append(element('p','modal-note',materialText('PDF 原件包含所有页面、扫描图和内嵌内容。','The original PDF includes all pages, scans and embedded content.')),show,output);
}

function showAttachment(attachment, chat, historical = false) {
  openModal(attachment.name,body => {
    if (attachment.unavailable) {
      body.append(element('p','modal-note',materialText('本机缺少这份附件的快照。','The attachment snapshot is missing from this device.'))); return;
    }
    const image = attachment.kind === 'image';
    const target = provider(chat.harness).name;
    const note = historical ? materialText('这条消息保存的附件快照','Attachment snapshot saved with this message') : materialText('本轮将交给 '+target+' 的文字','Text to send to '+target);
    const pdf = attachment.kind === 'document';
    body.append(element('p','modal-note',image || pdf ? (historical ? materialText('这条消息保存的原件','Original saved with this message') : deliveryFor(chat,[attachment]).note) : note));
    let original = attachment;
    let imageElement;
    if (image) {
      const img = element('img','attachment-image');
      img.alt = attachment.name;
      if (attachment.dataUrl) img.src = attachment.dataUrl;
      else img.hidden = true;
      imageElement = img; body.append(img);
    } else if (pdf) {
      previewOriginalPdf(attachment,body);
    } else {
      const pre = element('pre','attachment-text',attachment.text);
      pre.tabIndex = 0; body.append(pre);
    }
    const feedback = element('span','modal-note');
    feedback.setAttribute('role','status');
    const saveToLibrary = button(materialText('保存到资料库','Save to library'),'dialog-btn',async () => {
      saveToLibrary.disabled = true;
      try {
        if (pdf && !original.dataUrl) original = await api.loadImage(original);
        await api.librarySave(original); feedback.textContent = materialText('已保存到本机资料库。','Saved to the local library.');
      }
      catch (error) {feedback.textContent = error.message; saveToLibrary.disabled = false;}
    });
    if (image && !attachment.dataUrl) {
      saveToLibrary.disabled = true;
      feedback.textContent = materialText('正在读取图片…','Loading image…');
      api.loadImage(attachment).then(snapshot => {
        if (!imageElement.isConnected) return;
        original = snapshot; imageElement.src = snapshot.dataUrl; imageElement.hidden = false;
        saveToLibrary.disabled = false; feedback.textContent = '';
      }).catch(error => {feedback.textContent = error.message;});
    }
    const actions = element('div','dialog-actions');
    if (attachment.format === 'url' && window.CognixResearch) {
      const url = window.CognixAnswerResults.webAddress(attachment.text?.split('\n')[0]);
      if (url) {
        const live = button(materialText('在内置浏览器查看','View in built-in browser'),'dialog-btn',async () => {
          try {await window.CognixResearch.openBrowser(chat,url.href);if (live.isConnected) closeModal();}
          catch (error) {feedback.textContent = error.message;}
        });
        live.id = 'openLiveSource';actions.append(live);
      }
    }
    const context = attachment.projectContext;
    if (context) body.append(element('p','modal-note',context.key === 'personal' ? materialText('选自个人记忆。','From personal memory.') : materialText('选自项目「'+context.projectName+'」。','From project “'+context.projectName+'”.')));
    if (context?.source) {
      actions.append(button(materialText('查看来源回答','View source reply'),'dialog-btn',() => {
        try {openProjectSource(context.source.chatId,context.source.messageId); closeModal();}
        catch (error) {feedback.textContent = error.message;}
      }));
    } else {
      const source = attachment.sourceChatId && state.chats.find(c => c.id === attachment.sourceChatId);
      if (source) actions.append(button(materialText('查看来源聊天','View source chat'),'dialog-btn',() => {closeModal(); openChat(source.id);}));
    }
    actions.append(saveToLibrary,button(materialText('关闭预览','Close preview'),'dialog-btn',closeModal));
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
    const blocked = !permittedContextFiles([f],chat).length;
    const preview = button(f.name + (blocked ? materialText(' · 本轮停用',' · Excluded from this turn') : ''),
      'attachment-name',() => showAttachment(f,chat));
    preview.title = materialText('预览 ','Preview ') + f.name;
    chip.append(preview,iconButton('x',materialText('移除 ','Remove ') + f.name,'',() => {
      pendingFiles.set(chat.id,files(chat).filter(item => item !== f)); refreshMaterials(chat); save();
    }));
    box.append(chip);
  }
  const jobs = $('importJobs');
  jobs.replaceChildren();
  for (const job of jobsFor(chat)) {
    const row = element('div','import-row');
    row.append(element('span','',job.name + ' · ' + (job.error || materialText('正在导入…','Importing…'))));
    if (job.error) row.append(button(materialText('重试','Retry'),'message-action',() => runImport(chat,job)));
    row.append(button(materialText('移除','Remove'),'message-action',() => {forgetJob(chat,job); refreshMaterials(chat);}));
    jobs.append(row);
  }
  jobs.hidden = !jobs.childElementCount;
  const hint = $('deliveryNote');
  const permitted = permittedContextFiles(items,chat);
  hint.hidden = !permitted.some(f => f.kind === 'image' || f.kind === 'document');
  if (!hint.hidden) {
    const delivery = deliveryFor(chat,permitted);
    hint.textContent = delivery.note;
    hint.classList.toggle('blocked',!delivery.allowed);
  }
}

function openLibrary(chat, query = '', afterUse) {
  window.CognixLibrary.open({query,onUse:async attachment => {
    if (chat !== selected()) throw new Error(materialText('请在当前对话重新选择资料。','Select the attachment again in the current chat.'));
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
    throw new Error(materialText('请输入有效的 HTTP 或 HTTPS 网页地址。','Enter a valid HTTP or HTTPS URL.'));
  }
  return {kind:'text', format:'url', name:'网页 · ' + parsed.hostname,
    text:parsed.href + (excerpt.trim() ? '\n\n' + excerpt.trim() : '')};
}

function addPage(chat) {
  openModal(materialText('引用浏览器标签页','Reference a browser tab'),body => {
    const form = element('form');
    const url = element('input','modal-input');
    url.type = 'url'; url.required = true; url.placeholder = 'https://';
    url.setAttribute('aria-label',materialText('标签页网址','Tab URL'));
    const excerpt = element('textarea','modal-input attachment-url-text');
    excerpt.placeholder = materialText('粘贴要引用的网页选文（可选）','Paste selected text from the page (optional)'); excerpt.setAttribute('aria-label',materialText('网页选文','Selected page text'));
    const error = element('div','form-error'); error.setAttribute('role','alert');
    const submit = element('button','dialog-btn primary',materialText('添加引用','Add reference')); submit.type = 'submit';
    if (window.CognixResearch) body.append(button(materialText('从内置浏览器选择标签或选文','Choose a tab or selection in the browser'),'dialog-option',async () => {
      try {await window.CognixResearch.openBrowser(chat);if (form.isConnected) closeModal();}
      catch (e) {error.textContent = e.message;}
    }));
    form.append(element('p','modal-note',materialText('发送下方的网址和选文。也可以从浏览器拖入网址。','Send the URL and selected text below. You can also drag a URL from your browser.')),url,excerpt,error,submit);
    form.onsubmit = event => {
      event.preventDefault();
      try {attachToDraft(chat,pageReference(url.value,excerpt.value)); closeModal();}
      catch (e) {error.textContent = e.message;}
    };
    body.append(form);
  });
}

function chooseCapture(chat) {
  openModal(materialText('截取屏幕或应用窗口','Capture a screen or window'),body => {
    const status = element('p','modal-note',materialText('正在查找屏幕和窗口…','Looking for screens and windows…'));
    body.append(status);
    api.captureSources().then(sources => {
      if (!status.isConnected) return;
      status.textContent = sources.length ? materialText('选择要截取的画面。添加后可预览、移除或发送。','Choose a screen or window. Preview or remove the capture before sending.') : materialText('未找到可截取的屏幕或窗口。','No screens or windows available for capture.');
      for (const source of sources) {
        body.append(button(source.name,'dialog-option',() => {
          closeModal(); queueImport(chat,source.name,() => api.captureSource(source.id));
        }));
      }
    }).catch(e => {status.textContent = e.message;});
  });
}

function addMaterials() {
  if (!api) {notice(materialText('请在桌面应用中添加材料。','Use the desktop app to add attachments.')); return;}
  const chat = selected();
  openModal(materialText('添加附件或引用','Add attachments or references'),body => {
    body.append(button(materialText('选择文件…','Choose files…'),'dialog-option',() => {closeModal(); $('fileInput').click();}),
      button(materialText('添加 PDF 原件…','Attach original PDF…'),'dialog-option',() => {closeModal(); $('pdfInput').click();}),
      button(materialText('截取屏幕或应用窗口…','Capture a screen or window…'),'dialog-option',() => chooseCapture(chat)),
      button(materialText('引用文件夹清单…','Reference a folder listing…'),'dialog-option',() => {
        closeModal(); queueImport(chat,materialText('文件夹清单','Folder listing'),() => api.chooseFolderSnapshot());
      }),
      button(materialText('引用聊天…','Reference a chat…'),'dialog-option',() => {
        closeModal(); const input = $('prompt'); input.focus();
        const prefix = /[A-Za-z0-9_@]$/.test(input.value.slice(0,input.selectionStart)) ? ' @' : '@';
        input.setRangeText(prefix,input.selectionStart,input.selectionEnd,'end');
        input.dispatchEvent(new Event('input'));
      }),
      button(materialText('引用浏览器标签页…','Reference a browser tab…'),'dialog-option',() => addPage(chat)),
      button(materialText('从资料库添加…','Add from library…'),'dialog-option',() => {closeModal(); openLibrary(chat);}),
      button(materialText('生成或编辑图片…','Generate or edit an image…'),'dialog-option',() => {
        closeModal(); Promise.resolve(window.CognixMediaImages.open(chat)).catch(error => notice(error.message));
      }),
      element('p','modal-note',materialText('也可拖入文件或在输入框粘贴图片。每轮最多 5 份，文字合计 256 KiB。','Drag files here or paste images into the composer. Each turn supports five attachments and 256 KiB of text.')));
  },{anchor:$('pickFiles')});
}

let mentionIndex = 0, mentionGeneration = 0;
function hideMentions() {
  mentionGeneration++;
  $('mentions').hidden = true; $('prompt').removeAttribute('aria-activedescendant');
}
function mentionOption(label,action) {
  const list = $('mentions'), b = button(label,'',action);
  b.setAttribute('role','option'); b.tabIndex = -1;
  b.id = 'mention-' + list.childElementCount;
  b.onmousedown = event => event.preventDefault();
  list.append(b);return b;
}
function renderMentions() {
  const input = $('prompt'), list = $('mentions'), chat = selected();
  hideMentions(); list.replaceChildren();
  if (input.selectionStart !== input.selectionEnd) return;
  const end = input.selectionStart;
  const slash = /(?:^|\n)\/([^/\s]{0,80})$/u.exec(input.value.slice(0,end));
  if (slash && !(chat.harness === 'qwen' && CognixTasks.goalOperation(input.value.trim()))) {
    const generation = mentionGeneration, query = slash[1], start = end - query.length - 1;
    const original = input.value;
    const current = () => selected() === chat && input.value === original && mentionGeneration === generation;
    const replaceToken = text => {
      input.setRangeText(text,start,end,'end');
      chat.draft = input.value;sizePrompt();syncSend();save();hideMentions();
    };
    const local = window.CognixChatActions.commands(chat,query);
    for (const row of local) mentionOption(row.label,async () => {
      if (!current()) return;
      replaceToken('');
      try {await row.action();} catch (error) {notice(error.message);}
    });
    const extensions = window.cognix?.extensions;
    if (!local.length && extensions) {
      mentionOption(uiText('正在查找工具与预设…','Finding tools and presets…'),() => {}).disabled = true;
    }
    mentionIndex = 0;
    if (list.childElementCount) {list.hidden = false;highlightMention();}
    if (!extensions) return;
    window.CognixExtensions.suggestions(chat,query).then(rows => {
      if (!current()) return;
      if (!local.length) list.replaceChildren();
      for (const row of rows) mentionOption(row.label,async () => {
        try {
          const pick = await row.resolve();
          if (!current()) return;
          if (pick.assistant) {
            window.CognixExtensions.applyAssistant(chat,pick.assistant,original.slice(0,start)+original.slice(end));
            return;
          }
          replaceToken(pick.preset || pick.open ? '' : pick.text + ' ');
          if (pick.open) {window.CognixExtensions.open();return;}
          if (pick.preset) await window.CognixNavigation.startPreset(pick.preset);
          else input.focus();
        } catch (error) {if (current()) hideMentions();notice(error.message);}
      });
      if (list.childElementCount) {list.hidden = false;highlightMention();} else hideMentions();
    }).catch(error => {if (current() && !local.length) {hideMentions();notice(error.message);}});
    return;
  }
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
  const candidates = state.chats.filter(c => !c.sealed && c !== chat && recentExchanges(conversationPath(c)).length)
    .filter(c => c.title.toLocaleLowerCase().includes(q) || conversationPath(c).some(m => m.text.toLocaleLowerCase().includes(q)))
    .sort((a,b) => b.updated-a.updated).slice(0,8);
  for (const c of candidates) mentionOption(materialText('聊天 · ','Chat · ') + c.title,() => {
    try {attachToDraft(chat,chatReference(c)); removeToken(); input.focus();}
    catch (e) {notice(e.message);}
  });
  mentionOption(query ? materialText('在资料库中查找「'+query+'」','Search the library for “'+query+'”') : materialText('从资料库引用…','Reference a library item…'),() => {
    hideMentions(); openLibrary(chat,query,removeToken);
  });
  if (!query) {
    mentionOption(materialText('选择本机文件…','Choose a local file…'),() => {removeToken(); $('fileInput').click();});
    mentionOption(materialText('引用文件夹清单…','Reference a folder listing…'),() => {removeToken(); queueImport(chat,materialText('文件夹清单','Folder listing'),() => api.chooseFolderSnapshot());});
    mentionOption(materialText('引用浏览器标签页…','Reference a browser tab…'),() => {removeToken(); addPage(chat);});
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
  $('pdfInput').onchange = e => {
    importBrowserFiles(selected(),[...e.target.files],true); e.target.value = '';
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

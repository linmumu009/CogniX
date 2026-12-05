'use strict';

(() => {
  const t = (zh,en) => uiText(zh,en);
  const el = (tag,cls,value) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (value !== undefined) node.textContent = value;
    return node;
  };
  const control = (label,action,primary = false) => {
    const node = el('button','dialog-btn'+(primary ? ' primary' : ''),label);
    node.type = 'button'; node.onclick = action;
    return node;
  };
  const errorText = error => String(error.message || error).replace(/^Error invoking remote method .*?: Error: /,'');
  const nameFrom = (title,fallback) =>
    title.replace(/[<>:"\\/|?*\x00-\x1f]/g,' ').trim().slice(0,CognixFlashcardsModel.maxTitle) || fallback;
  const questionFrom = (chat,reply) => chat.messages.find(m => m.id === reply.parentId && m.role === 'user')?.text;

  function progress(label,completed,total) {
    const detail = el('div','study-progress');
    const caption = el('span','',label);
    const bar = el('progress');
    bar.max = total;
    bar.value = completed;
    bar.setAttribute('aria-label',t('练习进度','Practice progress'));
    detail.append(caption,bar);
    return detail;
  }

  function field(label,value,limit,write,area = false) {
    const wrap = el('label','flashcards-field',label);
    const input = el(area ? 'textarea' : 'input','modal-input');
    input.value = value;input.required = true;input.maxLength = limit;
    input.oninput = () => write(input.value);
    wrap.append(input);
    return wrap;
  }

  function create(kind,data,renderRound) {
    const id = kind === 'quiz' ? 'quizDialog' : 'flashcardsDialog';
    if (document.querySelector('#quizDialog, #flashcardsDialog')) return null;
    const api = window.cognix.study;
    const previousFocus = document.activeElement;
    const previousReply = previousFocus?.closest('#messages .message')?.id;
    const previousLabel = previousFocus?.getAttribute('aria-label') || previousFocus?.textContent;
    const dialog = el('dialog','flashcards-dialog');
    dialog.id = id;
    const heading = el('h2');
    heading.id = id+'Heading';
    dialog.setAttribute('aria-labelledby',heading.id);
    const close = iconButton('x',t('关闭','Close'),'icon-btn study-close',() => requestClose());
    const status = el('p','flashcards-status');
    status.setAttribute('role','status');
    status.tabIndex = -1;
    const body = el('div','flashcards-body');
    let session = data, busy = false, confirmClose = false;
    const head = el('div','modal-head flashcards-head');
    const name = el('div','study-heading');
    const badge = el('i','study-mark');
    badge.append(CognixIcon(kind === 'quiz' ? 'list' : 'layers'));
    name.append(badge,heading);
    head.append(name,close);
    dialog.append(head,status,body);
    document.body.append(dialog);
    dialog.addEventListener('cancel',event => {event.preventDefault();requestClose();});
    dialog.addEventListener('close',() => {
      dialog.remove();
      const originalReply = previousReply && document.getElementById(previousReply);
      const restored = previousFocus?.isConnected ? previousFocus : originalReply &&
        [...originalReply.querySelectorAll('button')].find(button =>
          (button.getAttribute('aria-label') || button.textContent) === previousLabel);
      (restored || originalReply)?.focus({preventScroll:true});
    },{once:true});
    dialog.showModal();

    function requestClose() {
      if (busy) return;
      if (session.id || confirmClose) {dialog.close();return;}
      confirmClose = true;
      status.dataset.state = 'warning';
      status.textContent = t('本次练习尚未保存。再次关闭将放弃内容和进度。',
        'This practice is unsaved. Close again to discard the content and your progress.');
      status.focus();
    }

    async function commit(work) {
      if (busy) return;
      busy = true;close.disabled = true;body.inert = true;
      status.dataset.state = 'busy';
      status.textContent = t('正在保存进度…','Saving progress…');
      try {
        const updated = await work();
        if (!dialog.open) return;
        session = updated;renderRound();
        status.dataset.state = updated.conflict ? 'warning' : 'saved';
        if (updated.conflict) status.textContent = t('另一窗口已更新进度，已打开该窗口保存的练习。',
          'Another window updated this material. Its saved progress has been loaded.');
        else if (updated.existing) status.textContent = t('资料库已有相同内容，已载入之前保存的练习。',
          'The Library already contains this material. Its saved progress has been loaded.');
        else status.textContent = t('进度已保存到资料库。','Progress saved to the Library.');
      } catch (error) {
        if (dialog.open) {
          status.dataset.state = 'error';
          status.textContent = errorText(error);
          queueMicrotask(() => status.focus());
        }
      } finally {busy = false;close.disabled = false;body.inert = false;}
    }

    function change(round) {
      confirmClose = false;
      if (session.id) void commit(() => api.update(kind,session.id,session.revision,round));
      else {session = {...session,round};renderRound();}
    }

    function focusCurrent() {
      queueMicrotask(() => {
        if (!dialog.open) return;
        dialog.scrollTop = 0;
        body.querySelector('[data-focus]')?.focus({preventScroll:true});
      });
    }

    return {heading,status,body,change,focusCurrent,progress,get session() {return session;},
      set session(value) {session = value;confirmClose = false;},
      resetClose() {
        if (confirmClose) status.textContent = '';
        confirmClose = false;
      },
      save:() => commit(() => api.save(kind,session)),
    };
  }

  window.CognixStudyDialog = {el,control,t,errorText,nameFrom,questionFrom,field,create};
})();

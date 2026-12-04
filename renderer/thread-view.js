'use strict';

window.CognixThreadView = (() => {
  const thread = document.getElementById('thread');
  const messages = document.getElementById('messages');
  const bottom = document.getElementById('threadBottom');
  const saved = new Map();
  const bottomGap = 28;
  let visibleChat, following = true, measuredTop = 0, source, paintedSource, sourceTimer;

  function row(id) {
    return id && document.getElementById('message-'+id);
  }

  function nearBottom() {
    return thread.scrollHeight - thread.clientHeight - thread.scrollTop <= bottomGap;
  }

  function capture() {
    if (thread.clientHeight === 0) return saved.get(visibleChat);
    const top = thread.scrollTop, edge = thread.getBoundingClientRect().top;
    if (nearBottom()) return {tail:true,top};
    // Locate the first visible element without measuring every reply.
    const items = messages.children;
    let first = 0, end = items.length;
    while (first < end) {
      const middle = (first+end) >>> 1;
      if (items[middle].getBoundingClientRect().bottom <= edge) first = middle+1;
      else end = middle;
    }
    const candidate = items[first]?.dataset.id ? items[first] : items[first]?.nextElementSibling;
    return candidate ? {top,id:candidate.dataset.id,offset:candidate.getBoundingClientRect().top - edge} : {top};
  }

  function syncButton() {
    if (thread.clientHeight === 0) return;
    measuredTop = thread.scrollTop;
    following = nearBottom();
    if (following && bottom === document.activeElement) thread.focus({preventScroll:true});
    bottom.hidden = following;
  }

  function restore(chatId,position,forceTail = false) {
    if (chatId !== visibleChat) {
      if (visibleChat && position) saved.set(visibleChat,position);
      visibleChat = chatId;
      position = saved.get(chatId);
    }
    if (thread.clientHeight === 0) return;
    if (forceTail || !position || position.tail) thread.scrollTop = thread.scrollHeight;
    else {
      const anchor = row(position.id);
      thread.scrollTop = anchor ? thread.scrollTop + anchor.getBoundingClientRect().top -
        thread.getBoundingClientRect().top - position.offset : position.top;
    }
    syncButton();
    paintSource();
  }

  function paintSource() {
    const target = source && source.chatId === visibleChat ? row(source.id) : null;
    if (paintedSource === target) return;
    paintedSource?.classList.remove('message-source-target');
    target?.classList.add('message-source-target');
    paintedSource = target || null;
  }

  function focusRow(id,{sourceChat,center = false} = {}) {
    const target = row(id);
    if (!target || thread.clientHeight === 0) return;
    target.focus({preventScroll:true});
    if (center) {
      const box = target.getBoundingClientRect(), viewport = thread.getBoundingClientRect();
      const inset = Math.max(12,(thread.clientHeight-box.height)/2);
      thread.scrollTop += box.top - viewport.top - inset;
    } else target.scrollIntoView({block:'nearest',inline:'nearest'});
    if (sourceChat) {
      clearTimeout(sourceTimer);
      source = {chatId:sourceChat,id};
      paintSource();
      sourceTimer = setTimeout(() => {source = null;paintSource();},5000);
    }
    syncButton();
  }

  function jumpToBottom() {
    thread.scrollTop = thread.scrollHeight;
    thread.focus({preventScroll:true});
    syncButton();
  }

  thread.addEventListener('scroll',syncButton,{passive:true});
  bottom.addEventListener('click',jumpToBottom);
  thread.parentElement.addEventListener('keydown',event => {
    if (event.key !== 'End' || !event.ctrlKey || event.altKey || event.shiftKey ||
        event.target.closest('input,textarea,[contenteditable]')) return;
    event.preventDefault();
    jumpToBottom();
  });
  // Composer resizing and late embedded content should keep an already-following view at the end.
  const resize = new ResizeObserver(() => {
    if (thread.clientHeight === 0) return;
    const limit = Math.max(0,thread.scrollHeight - thread.clientHeight);
    // A wheel or keyboard scroll can have changed scrollTop before its event arrives.
    if (following && Math.abs(thread.scrollTop - Math.min(measuredTop,limit)) < 1)
      thread.scrollTop = limit;
    syncButton();
  });
  resize.observe(thread);
  resize.observe(messages);

  function appendDate(container,at,previous) {
    if (!Number.isFinite(at) || at <= 0 || !Number.isFinite(new Date(at).getTime())) return previous;
    const date = new Date(at);
    const day = date.toDateString();
    if (day === previous) return previous;
    const marker = document.createElement('div');
    marker.className = 'thread-date';
    const label = document.createElement('time');
    label.dateTime = date.toISOString();
    label.textContent = new Intl.DateTimeFormat(document.documentElement.lang,{dateStyle:'medium'}).format(date);
    marker.append(label);
    container.append(marker);
    return day;
  }

  return {capture,restore,focusRow,appendDate};
})();

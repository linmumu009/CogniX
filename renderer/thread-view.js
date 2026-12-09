'use strict';

window.CognixThreadView = (() => {
  const thread = document.getElementById('thread');
  const pane = thread.parentElement;
  const messages = document.getElementById('messages');
  const bottom = document.getElementById('threadBottom');
  const saved = new Map();
  const bottomGap = 28;
  const pageSize = 48;
  const searchSize = 16;
  const overlap = 8;
  let visibleChat, following = true, measuredTop = 0, source, paintedSource, sourceTimer;
  let transcript, readingAnchor;

  function row(id) {
    return id && document.getElementById('message-'+id);
  }

  function nearBottom() {
    return (!transcript || transcript.end === transcript.path.length) &&
      thread.scrollHeight - thread.clientHeight - thread.scrollTop <= bottomGap;
  }

  function capture() {
    if (thread.clientHeight === 0) return readingAnchor || saved.get(visibleChat);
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
    while (first < items.length && !items[first].dataset.id) first++;
    const candidate = items[first];
    return candidate?.dataset.id ? {top,id:candidate.dataset.id,index:transcript?.indexes.get(candidate.dataset.id),
      offset:candidate.getBoundingClientRect().top - edge} : {top};
  }

  function syncButton() {
    if (thread.clientHeight === 0) return;
    measuredTop = thread.scrollTop;
    readingAnchor = capture();
    following = Boolean(readingAnchor?.tail);
    // The scroll range includes the space after the last message. Fade only
    // while a message (or the history paging control) crosses the visible edge.
    const contentBottom = messages.lastElementChild?.getBoundingClientRect().bottom;
    const clipped = contentBottom > thread.getBoundingClientRect().bottom + 1;
    pane.toggleAttribute('data-bottom-clipped',clipped);
    const hideBottom = following && !clipped;
    if (hideBottom && bottom === document.activeElement) thread.focus({preventScroll:true});
    bottom.hidden = hideBottom;
  }

  function align(position) {
    const target = row(position.id) || row(transcript?.path[position.index]?.id);
    thread.scrollTop = target ? thread.scrollTop + target.getBoundingClientRect().top -
      thread.getBoundingClientRect().top - position.offset : position.top;
  }

  function restore(chatId,position,forceTail = false) {
    if (chatId !== visibleChat) {
      if (visibleChat && position) saved.set(visibleChat,position);
      visibleChat = chatId;
      position = saved.get(chatId);
    }
    if (thread.clientHeight === 0) return;
    if (forceTail || !position || position.tail) thread.scrollTop = thread.scrollHeight;
    else align(position);
    syncButton();
    paintSource();
  }

  function mount(start,size = pageSize) {
    const {path,draw} = transcript;
    const maxStart = Math.max(0,path.length-size);
    transcript.start = Math.max(0,Math.min(maxStart,start));
    transcript.end = Math.min(path.length,transcript.start+size);
    const {end} = transcript;
    const previous = transcript.start;
    const newer = path.length-end;
    const pageButton = (label,direction,index,nextStart) => {
      const control = button(label,'thread-history-page',() => {
        mount(nextStart);
        focusRow(path[index].id,{center:true});
      });
      control.dataset.direction = direction;
      control.prepend(CognixIcon(direction==='older' ? 'arrow-up' : 'arrow-down'));
      return control;
    };
    // Release observers for the previous segment before starting the next one.
    messages.replaceChildren();
    const content = draw(previous,end);
    if (previous) content.prepend(pageButton(
      uiText('较早消息 · 还有 {count} 条','Earlier messages · {count} more',{count:previous}),'older',previous-1,previous-pageSize+overlap));
    if (newer) content.append(pageButton(
      uiText('较新消息 · 还有 {count} 条','Newer messages · {count} more',{count:newer}),'newer',end,end-overlap));
    messages.replaceChildren(content);
    window.CognixSurfaces.reconcile();
    paintSource();
  }

  function renderTranscript(chatId,path,draw,position,forceTail) {
    const previous = transcript;
    const target = chatId === visibleChat ? position : saved.get(chatId);
    const indexes = new Map(path.map((message,index) => [message.id,index]));
    const index = indexes.get(target?.id) ?? target?.index;
    transcript = {chatId,path,draw,indexes,start:0,end:0};
    let start = path.length-pageSize;
    if (!forceTail && !target?.tail && index !== undefined) {
      const inPrevious = previous?.chatId === chatId && index >= previous.start && index < previous.end;
      start = inPrevious ? previous.start : index-overlap;
    }
    mount(start);
  }

  function hasMessage(id) {return transcript?.indexes.has(id) || false;}
  function ensureRow(id,{search = false} = {}) {
    const found = row(id);
    if (found) return found;
    const index = transcript?.indexes.get(id);
    if (index === undefined) return null;
    if (search && transcript.path.length > pageSize) mount(index-4,searchSize);
    else mount(index-overlap);
    return row(id);
  }

  function paintSource() {
    const target = source && source.chatId === visibleChat ? row(source.id) : null;
    if (paintedSource === target) return;
    paintedSource?.classList.remove('message-source-target');
    target?.classList.add('message-source-target');
    paintedSource = target || null;
  }

  function focusRow(id,{sourceChat,center = false} = {}) {
    const target = ensureRow(id);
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
    return target;
  }

  function jumpToBottom() {
    if (transcript && transcript.end !== transcript.path.length) mount(transcript.path.length-pageSize);
    thread.scrollTop = thread.scrollHeight;
    thread.focus({preventScroll:true});
    syncButton();
  }

  thread.addEventListener('scroll',syncButton,{passive:true});
  bottom.addEventListener('click',jumpToBottom);
  pane.addEventListener('keydown',event => {
    if (event.key !== 'End' || !event.ctrlKey || event.altKey || event.shiftKey ||
        event.target.closest('input,textarea,[contenteditable]')) return;
    event.preventDefault();
    jumpToBottom();
  });
  // Preserve the visible message when an image or panel changes the geometry above it.
  const resize = new ResizeObserver(() => {
    if (thread.clientHeight === 0) return;
    const limit = Math.max(0,thread.scrollHeight - thread.clientHeight);
    // A wheel or keyboard scroll can have changed scrollTop before its event arrives.
    if (Math.abs(thread.scrollTop - Math.min(measuredTop,limit)) < 1) {
      if (following) thread.scrollTop = limit;
      else if (readingAnchor?.id) align(readingAnchor);
    }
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

  return {capture,restore,focusRow,appendDate,renderTranscript,hasMessage,ensureRow};
})();

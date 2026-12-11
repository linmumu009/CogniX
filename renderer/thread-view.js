'use strict';

window.CognixThreadView = (() => {
  const thread = document.getElementById('thread');
  const pane = thread.parentElement;
  const messages = document.getElementById('messages');
  const bottom = document.getElementById('threadBottom');
  const turnNav = document.getElementById('threadTurnNav');
  const turnList = document.getElementById('threadTurnList');
  const turnPreview = document.getElementById('threadTurnPreview');
  const saved = new Map();
  const bottomGap = 28;
  const pageSize = 48;
  const searchSize = 16;
  const overlap = 8;
  let visibleChat, following = true, measuredTop = 0, source, paintedSource, sourceTimer;
  let transcript, readingAnchor;
  let currentMarker, tabMarker, previewMarker;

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
    syncTurnNav();
  }

  function turnExcerpt(message,limit) {
    let text = message?.text?.slice(0,limit+64) || '';
    if (message?.role === 'assistant') text = text.replace(/^[ \t]{0,3}(?:#{1,6}|>)[ \t]+/gm,'');
    const excerpt = text.replace(/\s+/g,' ').trim() || message?.files?.slice(0,3).join(' · ') || '';
    return excerpt.length > limit ? excerpt.slice(0,limit).trimEnd()+'…' : excerpt;
  }

  function setTurnTabStop(marker) {
    if (tabMarker === marker) return;
    if (tabMarker) tabMarker.tabIndex = -1;
    tabMarker = marker;
    if (marker) marker.tabIndex = 0;
  }

  function revealTurnMarker(marker) {
    const item = marker.getBoundingClientRect(), list = turnList.getBoundingClientRect();
    if (item.top < list.top) turnList.scrollTop += item.top-list.top;
    else if (item.bottom > list.bottom) turnList.scrollTop += item.bottom-list.bottom;
  }

  function syncTurnNav() {
    const wasHidden = turnNav.hidden;
    turnNav.hidden = !transcript || transcript.turns.length < 3 || thread.clientWidth < 560 ||
      ['quick','mini'].includes(document.documentElement.dataset.windowKind);
    if (turnNav.hidden) {
      hideTurnPreview();
      if (turnNav.contains(document.activeElement)) thread.focus({preventScroll:true});
      return;
    }
    const turn = transcript.turnAt[readingAnchor?.index] ?? transcript.turns.length-1;
    const marker = turnList.children[turn];
    if (currentMarker !== marker || wasHidden) {
      currentMarker?.removeAttribute('aria-current');
      marker.setAttribute('aria-current','true');
      currentMarker = marker;
      if (!turnNav.contains(document.activeElement)) {
        setTurnTabStop(marker);
        if (!turnNav.matches(':hover')) revealTurnMarker(marker);
      }
    }
    if (previewMarker) showTurnPreview(previewMarker);
  }

  function hideTurnPreview() {
    previewMarker?.removeAttribute('aria-describedby');
    previewMarker = null;
    turnPreview.hidden = true;
  }

  function showTurnPreview(marker) {
    const index = Number(marker.dataset.turnIndex);
    const turn = transcript?.turns[index];
    if (!turn || turnNav.hidden) return;
    const item = marker.getBoundingClientRect(), list = turnList.getBoundingClientRect();
    if (item.bottom <= list.top || item.top >= list.bottom) {hideTurnPreview();return;}
    if (previewMarker !== marker) {
      hideTurnPreview();
      previewMarker = marker;
      marker.setAttribute('aria-describedby',turnPreview.id);
    }
    const heading = turnPreview.firstElementChild;
    const label = uiText('第 {count} 轮','Turn {count}',{count:index+1});
    const question = turnExcerpt(turn.question,160);
    const reply = turnExcerpt(turn.reply,320) || (turn.reply?.status === 'pending' ? uiText('正在回复','Reply in progress') : '');
    const title = question || (turn.question ? uiText('消息附件','Message attachments') : uiText('回复','Reply'));
    if (heading.firstElementChild.textContent !== label) heading.firstElementChild.textContent = label;
    if (heading.lastElementChild.textContent !== title) heading.lastElementChild.textContent = title;
    if (turnPreview.lastElementChild.textContent !== reply) turnPreview.lastElementChild.textContent = reply;
    turnPreview.lastElementChild.hidden = !reply;
    turnPreview.hidden = false;
    const view = thread.getBoundingClientRect(), height = turnPreview.offsetHeight;
    const center = item.top + item.height/2 - height/2;
    const top = Math.max(view.top+8,Math.min(center,view.bottom-height-8));
    turnPreview.style.insetBlockStart = (top-turnNav.getBoundingClientRect().top)+'px';
  }

  function renderTurnMarkers(previous) {
    const {turns,chatId,language} = transcript;
    let unchanged = 0;
    if (previous?.chatId === chatId && previous.language === language) {
      while (unchanged < turns.length && previous.turns[unchanged]?.id === turns[unchanged].id) unchanged++;
    }
    if (unchanged === turns.length && unchanged === turnList.children.length) return;
    hideTurnPreview();
    while (turnList.children.length > unchanged) turnList.lastElementChild.remove();
    const appended = document.createDocumentFragment();
    for (let i=unchanged;i<turns.length;i++) {
      const marker = document.createElement('button');
      marker.type = 'button'; marker.className = 'thread-turn-marker'; marker.tabIndex = -1;
      marker.dataset.turnIndex = i;
      const label = uiText('跳到第 {count} 轮','Jump to turn {count}',{count:i+1});
      const question = turnExcerpt(turns[i].question,80);
      marker.setAttribute('aria-label',question ? label+' · '+question : label);
      appended.append(marker);
    }
    turnList.append(appended);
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
    const turns = [], turnAt = [];
    for (const message of path) {
      if (message.role === 'user' || !turns.length) turns.push({id:message.id});
      const turn = turns.at(-1);
      if (message.role === 'user') turn.question = message;
      else turn.reply = message;
      turnAt.push(turns.length-1);
    }
    transcript = {chatId,path,draw,indexes,turns,turnAt,language:document.documentElement.lang,start:0,end:0};
    renderTurnMarkers(previous);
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

  function focusRow(id,{sourceChat,center = false,start = false} = {}) {
    const target = ensureRow(id);
    if (!target || thread.clientHeight === 0) return;
    target.focus({preventScroll:true});
    if (start || center) {
      const box = target.getBoundingClientRect(), viewport = thread.getBoundingClientRect();
      const inset = start ? 12 : Math.max(12,(thread.clientHeight-box.height)/2);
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
  turnList.addEventListener('click',event => {
    const marker = event.target.closest('.thread-turn-marker');
    if (!marker) return;
    hideTurnPreview();
    focusRow(transcript.turns[Number(marker.dataset.turnIndex)].id,{start:true});
  });
  turnList.addEventListener('pointerover',event => {
    const marker = event.target.closest('.thread-turn-marker');
    if (marker && event.pointerType !== 'touch') showTurnPreview(marker);
  });
  turnNav.addEventListener('pointerleave',() => {
    const focused = document.activeElement;
    if (turnList.contains(focused) && focused.matches(':focus-visible')) showTurnPreview(focused);
    else hideTurnPreview();
  });
  turnList.addEventListener('scroll',() => {if (previewMarker) showTurnPreview(previewMarker);},{passive:true});
  turnList.addEventListener('focusin',event => {
    if (!event.target.matches('.thread-turn-marker')) return;
    setTurnTabStop(event.target);
    if (event.target.matches(':focus-visible')) showTurnPreview(event.target);
  });
  turnList.addEventListener('focusout',event => {
    if (turnList.contains(event.relatedTarget)) return;
    setTurnTabStop(currentMarker);
    hideTurnPreview();
  });
  turnList.addEventListener('keydown',event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const index = Number(event.target.dataset.turnIndex), last = turnList.children.length-1;
    const next = {ArrowUp:Math.max(0,index-1),ArrowDown:Math.min(last,index+1),Home:0,End:last}[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    const marker = turnList.children[next];
    revealTurnMarker(marker);
    marker.focus({preventScroll:true});
  });
  document.addEventListener('keydown',event => {if (event.key === 'Escape') hideTurnPreview();});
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

'use strict';

(() => {
  function literalPattern(query) {
    return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
  }

  // JS RegExp returns UTF-16 offsets in the original string, even when
  // Unicode case folding changes a character (for example the Kelvin sign).
  function* occurrences(text, query) {
    if (!query) return;
    const pattern = literalPattern(query);
    let match;
    while ((match = pattern.exec(text))) yield {offset:match.index,length:match[0].length};
  }

  function* globalHits(chats, query, scope, projectId) {
    const ordered = chats.filter(c => (projectId === undefined || (c.projectId ?? null) === projectId) &&
      (scope === 'archived' ? c.archived : scope === 'active' ? !c.archived : true))
      .sort((a,b) => (b.updated || 0) - (a.updated || 0));
    for (const chat of ordered) {
      const title = displayChatTitle(chat);
      if (!query) {yield {chat,title}; continue;}
      const indexedTitle = displayChatTitle(chat,{searchable:true});
      const titleHits = [...occurrences(title,query)];
      for (const hit of titleHits) yield {chat,title,...hit};
      if (!titleHits.length && indexedTitle !== title) {
        const shownTopic = title.indexOf(' · ') + 3;
        const indexedTopic = indexedTitle.indexOf(' · ') + 3;
        for (const hit of occurrences(indexedTitle,query)) {
          const start = Math.max(0,hit.offset-indexedTopic);
          const length = Math.max(0,hit.offset+hit.length-indexedTopic-start);
          yield {chat,title,offset:shownTopic+start,length};
        }
      }
      let path;
      for (const message of chat.messages) {
        let number = 0;
        for (const hit of occurrences(message.text,query)) {
          path ??= new Set(conversationPath(chat).map(m => m.id));
          yield {chat,title,message,text:message.text,otherVersion:!path.has(message.id),number:++number,...hit};
        }
      }
    }
  }

  // Index every occurrence while retaining just one offset per 128 matches.
  // This bounds the cost of stepping through large messages and common words.
  const stride = 128;
  function indexMessage(message, query) {
    const checkpoints = [];
    let count = 0;
    for (const hit of occurrences(message.text,query)) {
      if (count++ % stride === 0) checkpoints.push(hit.offset);
    }
    return {text:message.text,count,checkpoints};
  }

  function localIndex(messages, query, cache = new WeakMap()) {
    const groups = [];
    let total = 0;
    if (query) for (const message of messages) {
      let group = cache.get(message);
      if (!group || group.text !== message.text) {
        group = indexMessage(message,query);
        cache.set(message,group);
      }
      if (group.count) {
        groups.push({...group,message,start:total});
        total += group.count;
      }
    }
    return {groups,total};
  }

  function locate(index, number, query) {
    const group = index.groups.find(g => number >= g.start && number < g.start + g.count);
    if (!group) return null;
    const ordinal = number - group.start;
    const pattern = literalPattern(query);
    pattern.lastIndex = group.checkpoints[Math.floor(ordinal / stride)];
    let match;
    for (let n = 0; n <= ordinal % stride; n++) match = pattern.exec(group.text);
    return {message:group.message,offset:match.index,length:match[0].length,ordinal,count:group.count};
  }

  function resultNumber(index, messageId, offset, query) {
    const group = index.groups.find(g => g.message.id === messageId);
    if (!group) return -1;
    const block = group.checkpoints.findLastIndex(start => start <= offset);
    if (block < 0) return -1;
    const pattern = literalPattern(query);
    pattern.lastIndex = group.checkpoints[block];
    for (let n = 0; n < stride; n++) {
      const match = pattern.exec(group.text);
      if (!match || match.index > offset) break;
      if (match.index === offset) return group.start + block * stride + n;
    }
    return -1;
  }

  function snippet(target, text, offset, length, radius = 36) {
    const begin = Math.max(0,offset-radius), end = Math.min(text.length,offset+length+radius);
    const mark = element('mark','',text.slice(offset,offset+length));
    target.append((begin ? '…' : '') + text.slice(begin,offset),mark,
      text.slice(offset+length,end) + (end < text.length ? '…' : ''));
    return mark;
  }

  function openGlobal({projectId, scope:initialScope='all'} = {}) {
    openModal(uiText('搜索对话'), body => {
      const surface = element('div','global-search-surface');
      const controls = element('div','global-search-tools collection-tools');
      const input = element('input','modal-input'); input.type = 'search';
      input.id = 'globalSearchInput'; input.placeholder = uiText('搜索标题或消息内容');
      input.setAttribute('aria-label',input.placeholder);
      const field = element('div','collection-search');
      field.append(CognixIcon('search'),input);
      const scope = element('select','modal-input'); scope.setAttribute('aria-label',uiText('搜索范围'));
      for (const [value,label] of [['all',uiText('所有对话')],['active',uiText('未归档')],['archived',uiText('已归档')]]) {
        scope.append(new Option(label,value));
      }
      scope.value = initialScope;
      const projectScope = window.CognixHistory.projectScopeControl(projectId);
      const list = element('div','search-list');
      list.setAttribute('role','region'); list.setAttribute('aria-label',uiText('搜索结果','Search results'));
      const feedback = element('div','global-search-status'); feedback.setAttribute('role','status');
      const projectLabel = element('label','global-search-filter',uiText('项目范围','Project scope'));
      const statusLabel = element('label','global-search-filter',uiText('归档状态','Archive status'));
      projectLabel.append(projectScope.select); statusLabel.append(scope);
      const scopeNote = element('p','modal-note',uiText('在本机对话的标题和消息中搜索。','Search titles and messages across local chats.'));
      controls.append(field,projectLabel,statusLabel); surface.append(scopeNote,controls,feedback,list); body.append(surface);
      function filter() {
        const query = input.value.trim();
        list.replaceChildren(); list.scrollTop = 0; feedback.textContent = '';
        const chats = state.chats.filter(c => window.CognixHistory.hasHistory(c,files(c).length || jobsFor(c).length));
        const hits = globalHits(chats,query,scope.value,projectScope.value());
        const sections = new Map();
        const currentChatId = selected()?.id;
        let next = hits.next(), shown = 0;
        let markedCurrent = false;
        function group(chat) {
          const project = projectFor(chat);
          const key = project?.id || '';
          if (!sections.has(key)) {
            const section = element('section','global-search-group');
            const heading = element('h3','collection-group-heading');
            heading.append(CognixIcon(project ? 'folder' : 'chat'),element('span','',project?.name || uiText('普通对话')));
            section.setAttribute('aria-label',project?.name || uiText('普通对话'));
            section.append(heading); list.append(section); sections.set(key,section);
          }
          return sections.get(key);
        }
        function page() {
          let first;
          for (let i = 0; i < 50 && !next.done; i++, shown++, next = hits.next()) {
            const hit = next.value, {chat,message} = hit;
            const row = button('','session-search-result',() => {
              if (message && activeIn(chat.id) && !conversationPath(chat).some(m => m.id === message.id)) {
                feedback.textContent = uiText('生成结束后可打开这条命中所在的版本。'); return;
              }
              closeModal(); closeLocal(false);
              if (message && !conversationPath(chat).some(m => m.id === message.id)) selectVersion(chat,message.id);
              openChat(chat.id);
              if (message) openLocal(query,hit);
            });
            row.dataset.chatId = chat.id; row.dataset.messageId = message?.id || '';
            if (hit.offset !== undefined) row.dataset.offset = hit.offset;
            const title = element('b','',hit.title);
            if (!message && hit.length) {title.replaceChildren(); snippet(title,hit.title,hit.offset,hit.length,80);}
            const summary = element('span','global-search-summary'); summary.append(title);
            if (query) summary.append(element('span','search-match-kind',message ?
              uiText('正文匹配','Message match') : uiText('标题匹配','Title match')));
            if (chat.pinned) summary.append(element('span','collection-state',uiText('已置顶','Pinned')));
            if (chat.archived) summary.append(element('span','collection-state archived',uiText('已归档')));
            if (!markedCurrent && currentChatId === chat.id) {
              row.setAttribute('aria-current','true'); markedCurrent = true;
            }
            row.append(summary);
            if (message) {
              const preview = element('span','global-search-excerpt');
              snippet(preview,hit.text,hit.offset,hit.length); row.append(preview);
            }
            const labels = [provider(chat.harness).name];
            if (isContinuationChat(chat)) labels.push(chatContinuationLabel());
            if (message) {
              labels.push(message.role === 'user' ? uiText('提问') : uiText('回答'));
              if (hit.otherVersion) labels.push(uiText('其他版本'));
              labels.push(uiText('第 '+hit.number+' 处','Match '+hit.number));
            }
            const metadata = element('small');
            metadata.append(element('span','sr-only',(projectFor(chat)?.name || uiText('普通对话'))+' · '),labels.join(' · '));
            row.append(metadata);
            group(chat).append(row);
            first ??= row;
          }
          if (!next.done) {
            const more = button(uiText('显示更多结果'),'dialog-btn',() => {
              more.remove(); page()?.focus();
            });
            list.append(more);
          }
          feedback.textContent = next.done ? uiText(shown+' 条结果',shown+' results') :
            uiText('已显示 '+shown+' 条结果','Showing '+shown+' results');
          return first;
        }
        page();
        if (!shown) {
          feedback.textContent = '';
          const empty = element('div','collection-empty'); empty.setAttribute('role','status');
          empty.append(element('p','',query ? uiText('没有匹配的结果。') : uiText('暂无聊天记录。')));
          if (query || scope.value !== 'all' || projectScope.value() !== undefined) empty.append(button(uiText('清除筛选','Clear filters'),'dialog-btn',() => {
            input.value = ''; scope.value = 'all'; projectScope.select.value = 'all'; filter(); input.focus();
          }));
          list.append(empty);
        }
      }
      input.addEventListener('input',filter); scope.addEventListener('change',filter);
      projectScope.select.addEventListener('change',filter);
      body.addEventListener('keydown',event => {
        if (event.key === 'Escape' && !event.isComposing) {
          event.preventDefault(); event.stopPropagation(); closeModal();
        }
      });
      input.addEventListener('keydown',event => {
        if (event.isComposing) return;
        const first = list.querySelector('.session-search-result');
        if (event.key === 'ArrowDown' && first) {event.preventDefault(); first.focus();}
        if (event.key === 'Enter' && first) {event.preventDefault(); first.click();}
      });
      list.addEventListener('keydown',event => {
        if (event.isComposing || !['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
        const rows = [...list.querySelectorAll('.session-search-result')];
        const index = rows.indexOf(event.target);
        if (index < 0) return;
        event.preventDefault();
        const target = event.key === 'Home' ? rows[0] : event.key === 'End' ? rows.at(-1) :
          event.key === 'ArrowDown' ? rows[index+1] || rows[index] : rows[index-1] || input;
        target.focus();
      });
      filter();
    });
  }

  let finder = null;

  function clearMark() {
    const mark = finder?.mark;
    if (!mark) return;
    const excerpt = mark.closest('.chat-find-excerpt');
    if (excerpt) excerpt.remove();
    else if (mark.isConnected) {
      const parent = mark.parentNode;
      mark.replaceWith(document.createTextNode(mark.textContent));
      parent.normalize();
    }
    finder.mark = null;
  }

  function closeLocal(restoreFocus = true) {
    if (!finder) return;
    clearMark();
    finder.bar.remove();
    finder = null;
    if (restoreFocus) $('findInChat')?.focus();
  }

  function highlight(hit, scroll) {
    const row = document.getElementById('message-'+hit.message.id);
    if (!row) return;
    const body = hit.message.role === 'user' ? row.querySelector('.bubble') :
      row.querySelector('.message-content .cx-md, .message-content.live');
    const walker = body && document.createTreeWalker(body,NodeFilter.SHOW_TEXT);
    let node, candidate, exact, visible = 0, contextChecks = 0;
    while (walker && (node = walker.nextNode())) {
      if (node.parentElement.closest('.cx-md-toolbar, .math-inline, .math-display')) continue;
      if (node.data === hit.message.text) {
        exact = {node,offset:hit.offset,length:hit.length}; break;
      }
      for (const match of occurrences(node.data,finder.query)) {
        if (visible++ === hit.ordinal) candidate = {node,...match};
        // Unique surrounding text identifies a visible occurrence even when
        // other occurrences in this message only appear in Markdown syntax.
        // Limit whole-source comparisons on long, repetitive Markdown. The
        // ordinal and source-excerpt paths below handle the remaining cases.
        if (contextChecks < 4 && node.length > match.length) {
          const start = hit.offset - match.offset;
          if (start >= 0 && start + node.length <= hit.message.text.length) {
            contextChecks++;
            if (hit.message.text.startsWith(node.data,start) && hit.message.text.indexOf(node.data) === start &&
                hit.message.text.lastIndexOf(node.data) === start) {exact = {node,...match}; break;}
          }
        }
      }
      if (exact) break;
    }
    // Rendered Markdown can hide a URL, a formula source or delimiters. When
    // the visible sequence cannot identify the raw occurrence unambiguously,
    // show its exact source excerpt inside the matching message.
    let mark;
    const selected = exact || (visible === hit.count ? candidate : null);
    if (selected) {
      const part = selected.node.splitText(selected.offset);
      part.splitText(selected.length);
      mark = element('mark','',part.data);
      part.replaceWith(mark);
    } else {
      const excerpt = element('div','chat-find-excerpt');
      excerpt.append(element('small','',uiText('原文命中')));
      mark = snippet(excerpt,hit.message.text,hit.offset,hit.length);
      row.append(excerpt);
    }
    mark.className = 'chat-find-current'; mark.dataset.offset = hit.offset;
    finder.mark = mark;
    if (scroll) mark.scrollIntoView({block:'center',inline:'nearest'});
  }

  function show(number, navigate, scroll) {
    const f = finder, chat = selected();
    let hit = locate(f.index,number,f.query);
    if (hit && !CognixThreadView.hasMessage(hit.message.id)) {
      if (navigate && !activeIn(chat.id)) {
        f.switching = true;
        try {selectVersion(chat,hit.message.id); render(); save(true);}
        finally {f.switching = false;}
      } else {
        hit = null;
        f.feedback.textContent = activeIn(chat.id) ? uiText('生成结束后可打开其他版本。') : '';
      }
    }
    if (hit && navigate) CognixThreadView.ensureRow(hit.message.id,{search:true});
    const sameMark = hit && f.mark?.isConnected && f.current?.message.id === hit.message.id &&
      f.current.offset === hit.offset && f.current.length === hit.length;
    if (!sameMark) clearMark();
    f.position = number;
    f.current = hit;
    f.count.textContent = f.query ? (f.index.total ? (number+1)+' / '+f.index.total : '0 / 0') : '';
    f.previous.disabled = f.next.disabled = f.index.total <= 1;
    if (sameMark && scroll) f.mark.scrollIntoView({block:'center',inline:'nearest'});
    else if (hit && !sameMark) highlight(hit,scroll);
  }

  function refresh(preferred, navigate = false, scroll = false) {
    const f = finder, chat = selected();
    const query = f.input.value.trim();
    if (f.query !== query) {f.cache = new WeakMap(); f.query = query;}
    const path = displayConversationPath(chat);
    const searchable = chat.displaySource ?
      [...path.filter(m => m.inherited),...chat.messages.filter(m => !m.inherited)] : chat.messages;
    f.index = localIndex(searchable,query,f.cache);
    f.feedback.textContent = query && !f.index.total ? uiText('没有匹配的结果。') : '';
    let number = preferred && resultNumber(f.index,preferred.message.id,preferred.offset,query);
    if (typeof number !== 'number' || number < 0) {
      const visible = new Set(path.map(m => m.id));
      number = f.index.groups.find(g => visible.has(g.message.id))?.start || 0;
    }
    show(number,navigate,scroll);
  }

  function step(delta) {
    const f = finder;
    if (!f.index.total) return;
    const number = (f.position + delta + f.index.total) % f.index.total;
    f.feedback.textContent = '';
    show(number,true,true);
  }

  function openLocal(query, hit) {
    const chat = selected();
    if (!chat) return;
    if (finder?.chatId === chat.id && query === undefined) {
      finder.input.focus(); finder.input.select(); return;
    }
    closeLocal(false);
    const bar = element('div','chat-find-bar'); bar.id = 'chatFindBar';
    const scope = uiText('在当前对话查找','Find in current chat');
    bar.setAttribute('role','search'); bar.setAttribute('aria-label',scope);
    const input = element('input','modal-input'); input.type = 'search'; input.id = 'chatFindInput';
    input.placeholder = scope; input.setAttribute('aria-label',scope);
    input.value = query || '';
    const count = element('span','chat-find-count'); count.id = 'chatFindCount'; count.setAttribute('role','status');
    const previous = iconButton('chevron-left',uiText('上一处'),'icon-btn',() => step(-1));
    const next = iconButton('chevron-right',uiText('下一处'),'icon-btn',() => step(1));
    const close = iconButton('x',uiText('关闭聊天查找'),'icon-btn',() => closeLocal());
    const feedback = element('span','chat-find-status'); feedback.setAttribute('role','status');
    bar.append(input,count,previous,next,close,feedback);
    $('main').insertBefore(bar,$('canvas'));
    finder = {chatId:chat.id,bar,input,count,previous,next,feedback};
    input.addEventListener('input',() => refresh(null,true,true));
    input.addEventListener('keydown',event => {
      if (!event.isComposing && event.key === 'Enter') {event.preventDefault(); step(event.shiftKey ? -1 : 1);}
    });
    bar.addEventListener('keydown',event => {
      if (!event.isComposing && event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); closeLocal();}
    });
    refresh(hit,true,true); input.focus({preventScroll:true});
  }

  let scheduled = false;
  function sync() {
    if (!finder || finder.switching) return;
    if (selected()?.id !== finder.chatId) {closeLocal(false); return;}
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (!finder || finder.chatId !== selected()?.id) return;
      const current = finder.current;
      const stillVisible = current && document.getElementById('message-'+current.message.id);
      refresh(stillVisible ? current : null,false,Boolean(stillVisible) && !finder.mark?.isConnected);
    });
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = {occurrences,globalHits,localIndex,locate,resultNumber};
  else window.CognixChatSearch = Object.freeze({openGlobal,openLocal,sync,occurrences,snippet});
})();

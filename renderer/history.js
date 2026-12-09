'use strict';

(() => {
  const chatTitle = typeof module !== 'undefined' ? require('./conversation.js').displayChatTitle : displayChatTitle;
  const ranges = [['recent','最近对话'],['pinned','已置顶'],['unread','未读'],['archived','已归档']];
  const orders = [['recent','最近更新'],['oldest','最早更新'],['title','按标题']];
  const collator = new Intl.Collator('zh-CN', {numeric:true});
  const views = new Map();
  const initialView = () => ({range:'recent',group:null});

  function groupName(value) {
    if (typeof value !== 'string') return '';
    const name = value.trim().normalize('NFC');
    return name.length <= 48 && !/[\x00-\x1f\x7f]/.test(name) ? name : '';
  }

  function normalize(chat) {
    for (const key of ['pinned','unread','archived']) chat[key] = chat[key] === true;
    chat.group = groupName(chat.group);
  }

  function viewFor(projectId) {
    const key = projectId ?? null;
    if (!views.has(key)) views.set(key,initialView());
    return views.get(key);
  }

  function matchesRange(chat, range) {
    if (range === 'archived') return chat.archived === true;
    if (chat.archived) return false;
    return (range !== 'pinned' || chat.pinned === true) && (range !== 'unread' || chat.unread === true);
  }

  function reveal(chat, {restoring = false} = {}) {
    if (projectFilter !== undefined && projectFilter !== (chat.projectId ?? null)) projectFilter = undefined;
    const view = viewFor(chat.projectId);
    if (!matchesRange(chat,view.range)) view.range = chat.archived ? 'archived' : 'recent';
    if (view.group !== null && view.group !== (chat.group || '')) view.group = null;
    if (!restoring) {
      openDestination(chat.projectId);
      if (chat.pinned) setTreeValue('pinned',true);
    }
    revealId = chat.id;
  }

  function setArchived(chat, archived) {
    chat.archived = archived;
  }

  function scopedChats(chats, projectId) {
    return chats.filter(c => (c.projectId ?? null) === (projectId ?? null));
  }

  function listChats(chats, view, order) {
    const changed = chat => Number.isFinite(chat.updated) ? chat.updated : 0;
    return chats.filter(c => matchesRange(c,view.range) && (view.group === null || (c.group || '') === view.group))
      .sort((a,b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        if (order === 'title') {
          const comparison = collator.compare(chatTitle(a),chatTitle(b));
          if (comparison) return comparison;
        }
        return order === 'oldest' ? changed(a) - changed(b) : changed(b) - changed(a);
      });
  }

  function groupNames(chats) {
    return [...new Set(chats.map(c=>c.group).filter(Boolean))].sort(collator.compare);
  }

  function hasHistory(chat, hasPending = false) {
    return Boolean(chat.messages?.length || chat.draft || chat.pinned || chat.unread || chat.archived ||
      chat.group || hasPending || (chat.title && chat.title !== '新对话'));
  }

  function selectable(label, options, current) {
    const select = element('select','history-select');
    select.setAttribute('aria-label',uiText(label));
    for (const [value,name] of options) select.append(new Option(value.startsWith('group:') ? name : uiText(name),value));
    select.value = current;
    return select;
  }

  function projectScopeControl(current, {sidebar = false} = {}) {
    const select = element('select',sidebar ? 'history-select' : 'modal-input');
    select.setAttribute('aria-label',uiText('项目范围','Project scope'));
    select.append(new Option(uiText('所有项目和普通对话','All projects and unassigned chats'),'all'),
      new Option(uiText('仅普通对话','Unassigned chats only'),'none'));
    for (const {id,name} of state.projectCatalog.projects) select.add(new Option(name,'project:'+id));
    const choice = current === null ? 'none' : current === undefined ? 'all' : 'project:'+current;
    select.value = Array.from(select.options).some(item => item.value === choice) ? choice : 'all';
    return {select,value:() => select.value === 'none' ? null : select.value.startsWith('project:') ? select.value.slice(8) : undefined};
  }

  function filterDialog() {
    const chat = selected();
    openModal(uiText('筛选与排序'), body => {
      const form = element('form','history-form');
      const scope = projectScopeControl(projectFilter,{sidebar:true});
      const range = selectable('历史范围',ranges,'recent'); range.id='historyFilter';
      const group = selectable('历史分组', [], 'all');
      function updateScope() {
        const scopeId = scope.value() === undefined ? chat.projectId : scope.value();
        const view = viewFor(scopeId), groups = groupNames(scopedChats(state.chats,scopeId));
        range.value = view.range;
        group.replaceChildren(new Option(uiText('全部分组'),'all'),new Option(uiText('未分组'),'none'),
          ...groups.map(name => new Option(name,'group:'+name)));
        group.value = view.group === null ? 'all' : view.group === '' ? 'none' : 'group:'+view.group;
      }
      scope.select.addEventListener('change',updateScope);
      updateScope();
      const sort = selectable('历史排序',orders,state.historySort || 'recent');
      const rangeLabel = element('label','history-field',uiText('历史范围')); rangeLabel.append(range);
      const scopeLabel = element('label','history-field',uiText('项目范围','Project scope')); scopeLabel.append(scope.select);
      const groupLabel = element('label','history-field',uiText('分组')); groupLabel.append(group);
      const sortLabel = element('label','history-field',uiText('排序')); sortLabel.append(sort);
      const actions = element('div','dialog-actions');
      const apply = element('button','dialog-btn primary',uiText('应用')); apply.type='submit';
      actions.append(button(uiText('取消'),'dialog-btn',closeModal),apply);
      form.append(scopeLabel,rangeLabel,groupLabel,sortLabel,actions); body.append(form);
      form.onsubmit = event => {
        event.preventDefault();
        projectFilter = scope.value();
        const view = viewFor(projectFilter === undefined ? chat.projectId : projectFilter);
        view.range = range.value;
        view.group = group.value === 'all' ? null : group.value === 'none' ? '' : group.value.slice(6);
        const changedOrder = state.historySort !== sort.value;
        state.historySort = sort.value;
        closeModal(); renderSidebar();
        if (changedOrder) save(true);
      };
    });
  }

  function updateToolbar(view) {
    const filters = $('historyFilters'), settings = $('historySettings'), search = $('searchChats');
    const searchLabel = uiText('搜索对话');
    const shortcut = navigator.platform.toLowerCase().includes('mac') ? '⌘ K' : 'Ctrl+K';
    search.setAttribute('aria-label',searchLabel);
    search.title = searchLabel+' ('+shortcut+')';
    settings.title = uiText('筛选与排序');
    settings.setAttribute('aria-label',settings.title);
    settings.onclick = filterDialog;
    const active = [];
    function chip(id,name,label,reset) {
      const control = button('','history-filter-chip',() => {
        reset(); renderSidebar(); settings.focus({preventScroll:true});
      });
      control.id = id; control.title = label;
      control.setAttribute('aria-label',label);
      const remove = element('span','history-filter-remove','×'); remove.setAttribute('aria-hidden','true');
      control.append(element('span','history-filter-name',name),remove);
      active.push(control);
    }
    if (view.range !== 'recent') {
      const name = uiText(ranges.find(([id]) => id === view.range)[1]);
      chip('historyRangeFilter',name,uiText('清除历史范围：{name}','Clear history filter: {name}',{name}),() => {view.range='recent';});
    }
    if (projectFilter !== undefined) {
      const name = projectFilter === null ? uiText('普通对话') : projectFor({projectId:projectFilter}).name;
      chip('historyProjectFilter',name,uiText('清除项目筛选：{name}','Clear project filter: {name}',{name}),() => {projectFilter=undefined;});
    }
    if (view.group !== null) {
      const name = view.group || uiText('未分组');
      chip('historyGroupFilter',name,uiText('清除分组筛选：{name}','Clear group filter: {name}',{name}),() => {view.group=null;});
    }
    if (active.length !== filters.childElementCount || active.some((chip,index) => !chip.isEqualNode(filters.children[index]))) {
      const focus = filters.contains(document.activeElement) ? document.activeElement.id : null;
      filters.replaceChildren(...active);
      if (focus) ($(focus) || settings).focus({preventScroll:true});
    }
    filters.hidden = !active.length;
    settings.toggleAttribute('data-filtered',active.length > 0);
  }

  const projectPreviewSize = 5;
  const treeState = new Map();
  let projectFilter;
  let dragId = null;
  let savedPosition = {top:0,key:null,offset:0};
  let revealId = null;

  function filteredProject(chat) {return projectFilter === undefined ? chat.projectId : projectFilter;}

  function treeValue(key, fallback) {
    if (treeState.has(key)) return treeState.get(key);
    try {
      const saved = localStorage.getItem('cognix.sidebar-tree.v1.'+key);
      if (saved === '1' || saved === '0') return saved === '1';
    } catch {}
    return fallback;
  }

  function setTreeValue(key, value, persist = false) {
    treeState.set(key,value);
    if (persist) try {localStorage.setItem('cognix.sidebar-tree.v1.'+key,value ? '1' : '0');} catch {}
  }

  function openDestination(projectId) {
    if (projectId != null) {
      setTreeValue(projectKey(projectId),true);
      const pinned = state.projectCatalog.projects.some(project => project.id === projectId && project.pinned);
      setTreeValue(pinned ? 'pinned' : 'projects',true);
    }
    else setTreeValue('recent',true);
  }

  function projectKey(id) {return 'project:'+id;}
  function findKey(key) {
    return key && $('sessions').querySelector('[data-history-key="'+CSS.escape(key)+'"]');
  }

  function selectedControl() {
    const chat = selected();
    return findKey('chat:'+chat?.id)?.querySelector('.session-open') ||
      findKey(projectKey(chat?.projectId)) || $('historySettings');
  }

  function rememberPosition() {
    const list = $('sessions');
    if (!list.clientHeight) return savedPosition;
    const top = list.getBoundingClientRect().top;
    const anchor = [...list.querySelectorAll('[data-history-key]')].find(node => node.getBoundingClientRect().bottom > top+1);
    savedPosition = {top:list.scrollTop,key:anchor?.dataset.historyKey,offset:anchor ? anchor.getBoundingClientRect().top-top : 0};
    return savedPosition;
  }

  function restorePosition(position = savedPosition) {
    const list = $('sessions');
    if (!list.clientHeight) return;
    const node = findKey(position.key);
    list.scrollTop = position.top;
    if (node) list.scrollTop += node.getBoundingClientRect().top-list.getBoundingClientRect().top-position.offset;
  }

  function scrollWithinList(control) {
    if (!control || !control.getClientRects().length) return;
    const list = $('sessions'), bounds = list.getBoundingClientRect(), row = control.getBoundingClientRect();
    if (row.top < bounds.top+3) list.scrollTop += row.top-bounds.top-3;
    else if (row.bottom > bounds.bottom-3) list.scrollTop += row.bottom-bounds.bottom+3;
  }

  function revealCurrent() {
    if (!revealId || !$('sessions').clientHeight) return;
    if (selected()?.id === revealId) scrollWithinList(findKey('chat:'+revealId));
    revealId = null;
  }

  function canDrag(chat) {
    return chat && !chat.archived && !activeIn(chat.id) && !jobsFor(chat).length && !window.CognixVault.has(chat.id);
  }

  function dropTarget(control, accepts, apply) {
    let current;
    const clear = () => {control.removeAttribute('data-drop-ready'); current = null;};
    control.ondragover = event => {
      const chat = state.chats.find(c => c.id === dragId);
      if (!canDrag(chat) || !accepts(chat)) {clear(); return;}
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      current = chat.id;
      control.setAttribute('data-drop-ready','');
    };
    control.ondragleave = event => {
      if (!control.contains(event.relatedTarget)) clear();
    };
    control.ondrop = event => {
      const chat = state.chats.find(c => c.id === current && c.id === dragId);
      clear();
      if (!canDrag(chat) || !accepts(chat)) return;
      event.preventDefault();
      dragId = null;
      control.focus({preventScroll:true});
      apply(chat);
    };
  }

  function threadRow(chat, current, projectChild = false) {
    const title = chatTitle(chat);
    const continued = isContinuationChat(chat);
    const row = element('div','session-row' + (current.id === chat.id ? ' selected':''));
    row.dataset.chatId = chat.id;
    row.dataset.projectId = chat.projectId || '';
    row.dataset.historyKey = 'chat:'+chat.id;
    const open = button('','session-open',() => openChat(chat.id,{reveal:false,focusSidebar:true}));
    const copy = element('span','session-copy');
    copy.append(element('span','session-title',title));
    const icon = chat.archived ? 'archive' : chat.pinned ? 'pin' : 'chat';
    if (!projectChild && (!continued || chat.archived || chat.pinned)) open.append(CognixIcon(icon));
    if (continued) open.append(chatContinuationIcon());
    open.append(copy);
    const labels = continued ? [chatContinuationLabel()] : [];
    const running = CognixConversationTurn.activeReply(chat);
    const head = running || chat.messages.findLast(m => m.id === chat.headId && m.role === 'assistant');
    const runState = CognixConversationTurn.status(head);
    const waiting = runState === 'waiting';
    const canRestore = !running && chat.messages.some(CognixConversationTurn.recoverable);
    if (runState) {
      row.dataset.runState = runState;
      const label = waiting ? CognixTasks.pendingLabel(CognixTasks.waiting(head).length) : CognixTasks.status(head);
      if (waiting) copy.append(element('small','session-task',label));
      labels.push(label);
    }
    if (canRestore) labels.push(uiText('可取回草稿','Draft available'));
    if (chat.pinned) {
      if (projectChild) open.append(CognixIcon('pin'));
      labels.push(uiText('已置顶'));
    }
    if (!running && chat.unread) {row.classList.add('unread'); labels.push(uiText('未读'));}
    if (chat.group) {
      copy.append(element('small','session-group',chat.group));
      labels.push(uiText('分组','Group')+' · '+chat.group);
    }
    open.title = [title,...labels].join(' · ');
    open.setAttribute('aria-label',title);
    if (labels.length) open.setAttribute('aria-description',labels.join('，'));
    if (chat.id === current.id) open.setAttribute('aria-current','page');
    const live = () => state.chats.find(c => c.id === chat.id);
    const menu = iconButton('more',uiText('管理「{title}」','Manage “{title}”',{title}),'session-menu',
      () => showActions(live(),menu));
    menu.removeAttribute('title');
    menu.dataset.surfaceHint = uiText('对话操作','Chat actions');
    menu.setAttribute('aria-haspopup','menu');
    menu.setAttribute('aria-expanded','false');
    row.oncontextmenu = event => {
      event.preventDefault();
      showActions(live(),open,event.button === 2 ? {x:event.clientX,y:event.clientY} : undefined);
    };
    row.onkeydown = event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        showActions(live(),event.target === menu ? menu : open);
      }
    };
    open.draggable = canDrag(chat);
    open.ondragstart = event => {
      if (!canDrag(live())) {event.preventDefault();return;}
      dragId = chat.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-cognix-thread','move');
      row.dataset.dragging = '';
    };
    open.ondragend = () => {
      dragId = null;
      delete row.dataset.dragging;
      for (const target of $('sessions').querySelectorAll('[data-drop-ready]')) target.removeAttribute('data-drop-ready');
      renderSidebar();
    };
    if (running || chat.unread || canRestore || runState === 'error' || runState === 'cancelled') {
      const indicator = element('span','session-indicator');
      indicator.setAttribute('aria-hidden','true');
      const symbol = waiting || runState === 'error' ? 'alert' : canRestore ? 'edit' : runState === 'cancelled' ? 'stop' : null;
      indicator.dataset.status = waiting ? 'waiting' : running ? 'running' : canRestore ? 'restore' :
        runState === 'error' || runState === 'cancelled' ? runState : 'unread';
      indicator.append(symbol ? CognixIcon(symbol) : element('span',running ? 'session-spinner' : 'session-unread'));
      open.append(indicator);
    }
    row.append(open,menu);
    return row;
  }

  function disclosure(key, label, open, onToggle, icon) {
    const section = element('section','history-section');
    const heading = element('h3','history-section-heading');
    const trigger = button('','history-disclosure',() => {
      onToggle(!open); renderSidebar();
    });
    trigger.dataset.historyKey = key;
    trigger.title = label;
    trigger.setAttribute('aria-expanded',String(open));
    const body = element('div','history-section-body');
    body.id = 'history-'+key;
    body.hidden = !open;
    trigger.setAttribute('aria-controls',body.id);
    const chevron = CognixIcon('chevron-right');
    chevron.classList.add('history-chevron');
    trigger.append(chevron);
    if (icon) trigger.append(CognixIcon(icon));
    trigger.append(element('span','history-disclosure-label',label));
    trigger.onkeydown = event => {
      if ((event.key === 'ArrowRight' && !open) || (event.key === 'ArrowLeft' && open)) {
        event.preventDefault(); trigger.click();
      }
    };
    heading.append(trigger);
    section.append(heading,body);
    return {section, trigger, body};
  }

  function projectRow(project, chat, chats) {
    const active = project.id === chat.projectId;
    const key = projectKey(project.id);
    const open = treeValue(key,active || project.pinned);
    const item = disclosure(key,project.name,open,value => setTreeValue(key,value,true),'folder');
    item.section.classList.add('history-project');
    if (active) item.trigger.classList.add('history-project-current');
    if (!open) {
      collapsedActivity(item.trigger,chats,active && uiText('当前对话位于此项目','The current chat is in this project'));
    }
    const menu = iconButton('more',uiText('管理项目「{title}」','Manage project “{title}”',{title:project.name}),
      'session-menu project-history-menu',() => projectActions(menu));
    menu.removeAttribute('title');
    menu.dataset.surfaceHint = uiText('项目操作','Project actions');
    menu.setAttribute('aria-haspopup','menu');
    menu.setAttribute('aria-expanded','false');
    const start = iconButton('plus',uiText('在「{title}」新建对话','New chat in “{title}”',{title:project.name}),
      'project-history-new',() => newProjectChat(project.id));
    start.removeAttribute('title');
    start.dataset.surfaceHint = uiText('在项目中开始对话','New project chat');
    function projectActions(anchor, point) {
      const current = state.projectCatalog.projects.find(entry => entry.id === project.id);
      if (!current) return;
      const pinned = !current.pinned;
      const returnTo = () => {
        const trigger = findKey(key);
        const selector = anchor === menu ? '.project-history-menu' : anchor === start ? '.project-history-new' : '';
        return (selector ? trigger?.parentElement.querySelector(selector) : trigger) || selectedControl();
      };
      const reportError = error => notice(String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      CognixSurfaces.open(anchor,uiText('项目操作','Project actions'),[{
        label:uiText('编辑项目','Edit project'),icon:'edit',
        action:() => {
          const editor = CognixProjects.edit(current,snapshot => {
            state.projectCatalog = snapshot;
            render();
            $('announcer').textContent = uiText('已保存项目设置。');
          });
          editor.addEventListener('close',() => {
            const control = returnTo();
            control?.focus({preventScroll:true});
            scrollWithinList(control);
          },{once:true});
        },
      },{
        label:uiText('在资源管理器中打开目录','Open folder in File Explorer'),icon:'folder',
        disabled:!current.directory,
        action:() => api.projectOpenDirectory(current.id).catch(reportError),
      },{
        label:uiText('搜索此项目的对话','Search chats in this project'),icon:'search',
        action:() => CognixChatSearch.openGlobal({projectId:current.id}),
      },{
        label:uiText('查看项目已归档对话','View archived project chats'),icon:'archive',
        action:() => CognixChatSearch.openGlobal({projectId:current.id,scope:'archived'}),
      },{
        label:uiText('归档项目对话…','Archive project chats…'),icon:'archive',
        disabled:!projectChats(current.id).length,
        action:() => archiveProjectChats(current),
      },{
        label:pinned ? uiText('置顶项目','Pin project') : uiText('取消置顶项目','Unpin project'),icon:'pin',
        action:async () => {
          try {
            state.projectCatalog = await api.projectsChange({type:'setPinned',projectId:project.id,pinned});
            if (pinned) {
              setTreeValue(key,true,true);
              setTreeValue('pinned',true,true);
            } else setTreeValue('projects',true,true);
            renderSidebar();
            const control = returnTo();
            if (control === document.activeElement) scrollWithinList(control);
            $('announcer').textContent = pinned ? uiText('已置顶项目。','Project pinned.') : uiText('已取消置顶项目。','Project unpinned.');
          } catch (error) {
            reportError(error);
          }
        },
      }],{point,returnTo});
    }
    const heading = item.trigger.parentElement;
    heading.append(start,menu);
    heading.oncontextmenu = event => {
      event.preventDefault();
      const anchor = event.target.closest('button') || item.trigger;
      projectActions(anchor,event.button === 2 ? {x:event.clientX,y:event.clientY} : undefined);
    };
    heading.onkeydown = event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        projectActions(event.target);
      }
    };
    dropTarget(item.trigger,other => other.projectId !== project.id,other => moveChatDialog(other,project.id));
    if (!open) return item.section;
    const rows = chats;
    if (!rows.length) {
      item.body.append(element('p','history-placeholder',uiText('项目内暂无对话。','No chats in this project.')));
      return item.section;
    }
    const preview = rows.filter((row,index) => index < projectPreviewSize || row.id === chat.id ||
      CognixTasks.waiting(CognixConversationTurn.activeReply(row)).length);
    const full = treeValue(key+':more',false);
    const visible = full ? rows : preview;
    const count = rows.length-preview.length;
    for (const row of visible) item.body.append(threadRow(row,chat,true));
    if (count) {
      const more = button(full ? uiText('收起较早的对话','Show fewer chats') :
        uiText('显示其余 {count} 条对话','Show {count} more chats',{count}),'history-more',() => {
          setTreeValue(key+':more',!full,true);
          renderSidebar();
          scrollWithinList(findKey(key+':more'));
        });
      more.dataset.historyKey = key+':more';
      more.setAttribute('aria-expanded',String(full));
      item.body.append(more);
    }
    return item.section;
  }

  function collapsedActivity(trigger,chats,extra) {
    const active = chats.map(CognixConversationTurn.activeReply).filter(Boolean);
    const requests = active.reduce((count,reply)=>count+CognixTasks.waiting(reply).length,0);
    const unread = chats.some(row => row.unread);
    const description = [extra,requests ? CognixTasks.pendingLabel(requests) : active.length ? uiText('运行中') : '',
      unread && uiText('包含未读对话','Contains unread chats')].filter(Boolean);
    if (description.length) trigger.setAttribute('aria-description',description.join(' · '));
    if (!active.length && !unread) return;
    const mark = requests ? CognixIcon('alert') : element('span',active.length ? 'session-spinner' : 'session-unread');
    mark.classList.add('session-group-indicator');mark.setAttribute('aria-hidden','true');
    if (requests) mark.dataset.status='waiting';
    trigger.append(mark);
  }

  function groupDisclosure(key, label, chats) {
    const open = treeValue(key,true);
    const group = disclosure(key,label,open,value => setTreeValue(key,value,true));
    group.section.classList.add('history-group');
    if (!open) collapsedActivity(group.trigger,chats);
    return group;
  }

  function newProjectChat(projectId) {
    if (window.CognixPrivacy?.settings.historyEnabled === false) return window.CognixTemporary.open();
    const project = projectFor({projectId});
    if (!project) return;
    const current = selected();
    const route = {...current,...state.modelDefaults[current?.harness || 'codex']};
    const chat = createChat({...route,projectId,cwd:project.directory});
    state.chats.unshift(chat);
    openChat(chat.id);
  }

  function projectChats(projectId) {
    return state.chats.filter(chat => chat.projectId === projectId && !chat.archived && hasHistory(chat));
  }

  function archiveProjectChats(project) {
    const requested = new Set(projectChats(project.id).map(chat => chat.id));
    openModal(uiText('归档项目对话','Archive project chats'),body => {
      body.append(element('p','modal-note',uiText('归档「{name}」的 {count} 条对话？可稍后从已归档记录恢复。',
        'Archive {count} chats in “{name}”? You can restore them from Archived.',{name:project.name,count:requested.size})));
      const actions = element('div','dialog-actions');
      actions.append(button(uiText('取消'),'dialog-btn',closeModal),button(uiText('归档对话'),'dialog-btn primary',async event => {
        const chats = projectChats(project.id).filter(chat => requested.has(chat.id));
        if (chats.some(chat => activeIn(chat.id) || reservations.has(chat.id) || jobsFor(chat).length)) {
          notice(uiText('请先等待项目中的任务或文件处理结束。','Wait for running turns or file processing in this project.'));
          return;
        }
        event.currentTarget.disabled = true;
        const current = selected();
        for (const chat of chats) setArchived(chat,true);
        closeModal();
        if (chats.includes(current)) openRecentChat(project.id);
        else renderSidebar();
        if (await save(true)) notice(uiText('已归档 {count} 条项目对话。','Archived {count} project chats.',{count:chats.length}),{tone:'success'});
      }));
      body.append(actions);
    });
  }

  function createFromSidebar() {
    let returnKey = 'add-project';
    const editor = CognixProjects.create((snapshot,id) => {
      state.projectCatalog = snapshot;
      setTreeValue('projects',true,true);
      returnKey = projectKey(id);
      renderSidebar();
      $('announcer').textContent = uiText('已创建项目。','Project created.');
    });
    editor.addEventListener('close',() => {
      const control = findKey(returnKey) || selectedControl();
      control?.focus({preventScroll:true});
      scrollWithinList(control);
    },{once:true});
  }

  function renderTree(fragment,chat,ordinary,byProject) {
    const sorted = rows => listChats(rows,initialView(),state.historySort);
    const catalog = state.projectCatalog.projects.filter(project => projectFilter === undefined || projectFilter === project.id);
    const pinnedProjects = catalog.filter(project => project.pinned);
    const pinnedIds = new Set(pinnedProjects.map(project => project.id));
    const standalonePins = sorted([...byProject].flatMap(([id,rows]) => pinnedIds.has(id) ? [] : rows.filter(row => row.pinned)));
    const rowsIn = project => (byProject.get(project.id) || []).filter(row => !row.archived);
    const pin = groupDisclosure('pinned',uiText('置顶','Pinned'),[...pinnedProjects.flatMap(rowsIn),...standalonePins]);
    dropTarget(pin.trigger,other => !other.pinned,other => {
      setTreeValue('pinned',true,true); other.pinned=true;
      finishEdit(other,uiText('已置顶对话。','Chat pinned.'));
    });
    if (!pin.body.hidden) {
      for (const project of pinnedProjects) pin.body.append(projectRow(project,chat,sorted(byProject.get(project.id) || [])));
      for (const row of standalonePins) pin.body.append(threadRow(row,chat));
    }
    fragment.append(pin.section);

    const otherProjects = catalog.filter(project => !project.pinned);
    const projects = groupDisclosure('projects',uiText('项目','Projects'),otherProjects.flatMap(rowsIn).filter(row => !row.pinned));
    projects.section.classList.add('history-projects');
    const add = iconButton('plus',uiText('添加项目','Add project'),'history-add-project',createFromSidebar);
    add.dataset.historyKey = 'add-project';
    add.setAttribute('aria-haspopup','dialog');
    projects.trigger.parentElement.append(add);
    if (!projects.body.hidden) {
      for (const project of otherProjects) {
        projects.body.append(projectRow(project,chat,sorted(byProject.get(project.id) || []).filter(row => !row.pinned)));
      }
    }
    fragment.append(projects.section);

    const recentRows = sorted(ordinary).filter(row => !row.pinned);
    const recent = groupDisclosure('recent',uiText('最近','Recent'),recentRows);
    dropTarget(recent.trigger,other => other.projectId != null || other.pinned,other => {
      setTreeValue('recent',true,true);
      if (other.projectId != null) moveChatDialog(other,null);
      else {other.pinned=false; finishEdit(other,uiText('已取消置顶。','Chat unpinned.'));}
    });
    if (!recent.body.hidden) {
      for (const row of recentRows) recent.body.append(threadRow(row,chat));
      if (!recentRows.length) recent.body.append(element('p','history-placeholder',uiText('暂无最近对话。')));
    }
    fragment.append(recent.section);
  }

  function renderList(chat) {
    // Keep the native drag source attached until the gesture ends.
    if (dragId) return;
    if (typeof projectFilter === 'string' && !projectFor({projectId:projectFilter})) projectFilter = undefined;
    const el = $('sessions'), view = viewFor(filteredProject(chat));
    const visible = state.chats.filter(c => hasHistory(c,files(c).length || jobsFor(c).length));
    const scoped = scopedChats(visible,filteredProject(chat));
    if (view.group && !scoped.some(c=>c.group === view.group)) view.group = null;
    updateToolbar(view);
    const focus = document.activeElement;
    const focusKey = el.contains(focus) && (focus.closest('[data-history-key]') ||
      focus.closest('.history-section-heading')?.querySelector('.history-disclosure'))?.dataset.historyKey;
    const action = focus.classList.contains('project-history-new') ? 'new' : focus.classList.contains('session-menu') ? 'menu' : '';
    const position = rememberPosition();
    const list = document.createDocumentFragment();
    if (view.range === 'recent' && view.group === null) {
      const byProject = new Map();
      for (const item of projectFilter === undefined ? visible : scoped) {
        const key = item.projectId ?? null;
        if (!byProject.has(key)) byProject.set(key,[]);
        byProject.get(key).push(item);
      }
      renderTree(list,chat,byProject.get(null) || [],byProject);
    } else {
      const rows = listChats(scoped,view,state.historySort);
      for (const row of rows) list.append(threadRow(row,chat));
      if (!rows.length) {
        const empty = {recent:'暂无最近对话。',archived:'暂无已归档对话。',pinned:'暂无置顶对话。',unread:'暂无未读对话。'};
        list.append(element('p','history-placeholder',uiText(view.group === null ? empty[view.range] : '这个分组中没有符合条件的对话。')));
      }
    }
    // Popup state belongs to the live anchor. A state refresh with identical
    // rows should keep that anchor connected until the user chooses an action.
    const openMenu = el.querySelector('.session-menu[aria-expanded=true]');
    const menuKey = (openMenu?.closest('.session-row') || openMenu?.parentElement.querySelector('.history-disclosure'))?.dataset.historyKey;
    const nextAnchor = menuKey && list.querySelector('[data-history-key="'+CSS.escape(menuKey)+'"]');
    const nextMenu = nextAnchor && (nextAnchor.matches('.session-row') ? nextAnchor : nextAnchor.parentElement).querySelector('.session-menu');
    nextMenu?.setAttribute('aria-expanded','true');
    const unchanged = list.children.length === el.children.length &&
      [...list.children].every((node,index) => node.isEqualNode(el.children[index]));
    if (!unchanged) {
      nextMenu?.setAttribute('aria-expanded','false');
      el.replaceChildren(list);
      restorePosition(position);
      if (focusKey) focusInRow(findKey(focusKey),action);
      window.CognixSurfaces.reconcile();
    }
    revealCurrent();
  }

  function focusInRow(row,action) {
    const control = row?.matches('.history-disclosure') && action ?
      row.parentElement.querySelector(action === 'new' ? '.project-history-new' : '.project-history-menu') || row :
      row?.matches('button') ? row : row?.querySelector(action === 'menu' ? '.session-menu' : '.session-open');
    (control || selectedControl())?.focus({preventScroll:true});
  }

  function keys(event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
    if (!['ArrowUp','ArrowDown','Home','End'].includes(event.key)) return;
    const control = event.target.closest('.history-disclosure,.session-open,.session-menu,.history-more,.project-history-new');
    if (!control) return;
    const rows = [...$('sessions').querySelectorAll('.history-disclosure,.session-open,.history-more')];
    const disclosure = control.closest('.history-section-heading')?.querySelector('.history-disclosure');
    const index = rows.indexOf(disclosure || (control.matches('.session-menu') ? control.previousElementSibling : control));
    const offset = event.key === 'ArrowUp' ? -1 : 1;
    const target = event.key === 'Home' ? rows[0] : event.key === 'End' ? rows.at(-1) : rows[index+offset];
    event.preventDefault();
    if (target) {target.focus({preventScroll:true});scrollWithinList(target);}
  }

  function finishEdit(chat, message, full = false) {
    closeModal();
    if (full) render(); else renderSidebar();
    save(true);
    focusInRow(findKey('chat:'+chat.id),'menu');
    $('announcer').textContent = message;
  }

  function moveGroup(chat,name) {
    chat.group = name;
    finishEdit(chat,name ? uiText('已移入分组「{name}」。','Moved to “{name}”.',{name}) :
      uiText('已移出分组。','Removed from the group.'));
  }

  function newGroup(chat) {
    openModal(uiText('新建分组','New group'),body => {
      const form = element('form','history-form');
      const input = element('input','modal-input'); input.maxLength=48; input.required=true;
      const label = element('label','history-field',uiText('新分组名称')); label.append(input);
      const actions=element('div','dialog-actions');
      const submit=element('button','dialog-btn primary',uiText('新建并移入')); submit.type='submit';
      actions.append(button(uiText('取消'),'dialog-btn',closeModal),submit);
      form.append(label,actions); body.append(form);
      form.onsubmit = event => {
        event.preventDefault();
        const name=groupName(input.value);
        if (!name) {input.setCustomValidity(uiText('请输入 1–48 个字符的分组名称。','Enter a group name of 1–48 characters.')); input.reportValidity(); return;}
        moveGroup(chat,name);
      };
      input.oninput = () => input.setCustomValidity('');
    });
  }

  function viewArchived(id) {
    const chat = state.chats.find(item => item.id === id && item.archived);
    if (chat && chat.projectId !== selected().projectId) openChat(chat.id);
    if (chat && projectFilter !== undefined && projectFilter !== (chat.projectId ?? null)) projectFilter = undefined;
    const view = viewFor(filteredProject(selected()));
    view.range = 'archived';
    view.group = null;
    renderSidebar();
    const sidebar = $('sidebar');
    if (!sidebar.getClientRects().length) $('toggleSidebar').click();
    $('historySettings').focus({preventScroll:true});
  }

  function archiveChat(chat) {
    if (activeIn(chat.id)) {notice(uiText('请先停止生成或等待回复结束。'));return;}
    setArchived(chat,!chat.archived);
    if (selected()?.id === chat.id) {
      if (chat.archived) openRecentChat(chat.projectId);
      else {reveal(chat); render();}
    } else renderSidebar();
    save(true);
    if (chat.archived) {
      notice(uiText('已归档。可从侧栏的「已归档」恢复。','Archived. Find the chat in Archived in the sidebar.'),{
        tone:'success',label:uiText('查看已归档','View archived'),action:() => viewArchived(chat.id),
      });
    } else notice(uiText('已恢复到最近对话。','Restored to recent chats.'),{tone:'success'});
  }

  function showActions(chat,anchor,point) {
    if (!chat) return;
    const groups = groupNames(scopedChats(state.chats,chat.projectId)).map(name => ({
      label:name,current:chat.group === name,disabled:chat.group === name,action:() => moveGroup(chat,name),
    }));
    if (chat.group) groups.push({label:uiText('移出分组'),action:() => moveGroup(chat,'')});
    if (groups.length) groups.push({separator:true});
    groups.push({label:uiText('新建分组…','New group…'),icon:'plus',action:() => newGroup(chat)});
    const busy = Boolean(activeIn(chat.id));
    const entries = [
      {label:uiText('重命名…','Rename…'),icon:'edit',action:() => renameChatDialog(chat)},
      {label:uiText(chat.pinned ? '取消置顶' : '置顶对话'),icon:'pin',action:() => {
        chat.pinned = !chat.pinned;
        finishEdit(chat,uiText(chat.pinned ? '已置顶对话。' : '已取消置顶。'));
      }},
      {label:uiText(chat.unread ? '标为已读' : '标为未读'),icon:'chat',action:() => {
        chat.unread = !chat.unread;
        finishEdit(chat,uiText(chat.unread ? '对话已标为未读。' : '对话已标为已读。'));
      }},
      {label:uiText('移动到分组…'),icon:'layers',children:groups},
    ];
    if (state.projectCatalog.projects.length) entries.push({
      label:uiText('移动到项目…'),icon:'folder',disabled:busy || Boolean(jobsFor(chat).length),action:() => moveChatDialog(chat),
    });
    entries.push({separator:true},
      {label:uiText('分享这段对话…','Share this conversation…'),icon:'link',
        action:() => window.CognixCollaboration.share({kind:'chat',id:chat.id})},
      {label:uiText('导出这段对话…'),icon:'file',id:'exportManagedChat',action:() => window.CognixPrivacy.exportChat(chat.id)},
      {label:uiText('锁定这段对话…','Lock this chat…'),icon:'lock',id:'vaultLockChat',action:() => window.CognixVault.lock(chat.id)},
      {label:uiText(chat.archived ? '恢复对话' : '归档对话'),icon:'archive',disabled:busy,action:() => archiveChat(chat)},
      {label:uiText('删除对话'),icon:'trash',disabled:busy,danger:true,action:() => deleteChatDialog(chat)});
    const selector = anchor.matches('.session-menu') ? '.session-menu' : '.session-open';
    window.CognixSurfaces.open(anchor,uiText('对话操作','Chat actions'),entries,{
      point,returnTo:() => findKey('chat:'+chat.id)?.querySelector(selector) || selectedControl(),
    });
  }

  const history = {normalize,reveal,setArchived,hasHistory,renderList,
    rememberPosition,openDestination,finishEdit,keys,projectScopeControl,
    showSidebar() {restorePosition();revealCurrent();}};
  if (typeof module !== 'undefined' && module.exports) module.exports = {...history,viewFor,listChats,scopedChats,groupNames};
  else window.CognixHistory = Object.freeze(history);
})();

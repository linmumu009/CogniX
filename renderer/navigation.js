'use strict';

(() => {
  let view, tabs = [], current = '', published = '', previousDrawing = '', booted = false, translateCommands;
  let movingTab = false;
  const compact = () => view?.kind === 'quick' || view?.kind === 'mini';
  const storageKey = () => 'cognix.navigation.v1.' + view.windowKey;
  const tab = () => tabs.find(item => item.key === current);
  const chat = id => state.chats.find(item => item.id === id);
  const makeTab = id => ({key:uid(),trail:[id],cursor:0});
  const currentId = item => item?.trail[item.cursor];
  const native = () => window.cognix.desktop;
  const t = (text,en) => window.CognixI18n?.t(text,en) ?? text;
  const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const presets = [
    {scene:'chat',name:'普通对话',hint:'在无项目状态下开始',icon:'chat'},
    {scene:'work',name:'项目对话',hint:'选择项目与 Space',icon:'folder'},
    {scene:'codex',name:'代码任务',hint:'代码与工作目录',icon:'code'},
  ];

  function persistTabs() {
    if (view?.windowKey !== 'main') return;
    try { localStorage.setItem(storageKey(),JSON.stringify({current,tabs})); } catch {}
  }

  function restoreTabs() {
    if (view.windowKey !== 'main') return;
    try {
      const data = JSON.parse(localStorage.getItem(storageKey()));
      if (!Array.isArray(data?.tabs)) return;
      for (const saved of data.tabs) {
        if (!Array.isArray(saved?.trail) || typeof saved.key !== 'string' || !Number.isInteger(saved.cursor)) continue;
        const id = currentId(saved);
        if (!chat(id)) continue;
        // Deleted visits disappear without altering which occurrence was selected.
        const before = saved.trail.slice(0,saved.cursor).filter(id => chat(id));
        const after = saved.trail.slice(saved.cursor+1).filter(id => chat(id));
        tabs.push({key:saved.key,trail:[...before,id,...after],cursor:before.length});
      }
      if (tabs.some(item => item.key === data.current)) current = data.current;
    } catch { tabs = []; }
  }

  function historyIndex(direction) {
    const item = tab();
    if (item) {
      for (let n = item.cursor + direction; n >= 0 && n < item.trail.length; n += direction) {
        if (chat(item.trail[n])) return n;
      }
    }
    return -1;
  }
  function travel(direction) {
    const n = historyIndex(direction);
    if (n === -1) return;
    const item = tab();
    item.cursor = n; persistTabs(); openChat(currentId(item));
  }
  function pickTab(key,options) {
    const item = tabs.find(item => item.key === key);
    if (!item || !chat(currentId(item))) return;
    current = key; persistTabs(); openChat(currentId(item),options);
  }

  function openConversation(id,{newTab = false,reveal = true,threadReplyId} = {}) {
    const existing = tabs.find(item => currentId(item) === id);
    if (existing) {pickTab(existing.key,{reveal,threadReplyId});return;}
    if (newTab && booted && !compact()) {
      const item = makeTab(id);tabs.push(item);current = item.key;persistTabs();
    }
    openChat(id,{reveal,threadReplyId});
  }
  function closeTab(key = current) {
    const n = tabs.findIndex(item => item.key === key);
    if (n < 0) return;
    if (tabs.length === 1) {void run(() => desktopAction('hide',false))();return;}
    tabs.splice(n,1);
    if (key === current) {
      pickTab(tabs[Math.min(n,tabs.length-1)].key);
    } else { persistTabs(); sync(); }
  }

  async function moveTab(key, docking = false) {
    if (movingTab || compact()) return;
    const index = tabs.findIndex(item => item.key === key);
    const item = tabs[index];
    const conversation = chat(currentId(item));
    if (!conversation) return;
    if (activeIn(conversation.id) || jobsFor(conversation).length) {
      notice(t('请等待当前回复或附件导入结束，再移动标签。','Wait for the reply or attachment import before moving this tab.'));
      return;
    }
    movingTab = true;
    $('windowTabs').dataset.moving = 'true';
    try {
      const moved = await native().action({type:docking ? 'dockTab' : 'detachTab',tab:item,index,
        before:tabs[index-1]?.key,after:tabs[index+1]?.key});
      if (!moved) return;
      if (docking) view.detachedTab = null;
      if (!tabs.some(tab => tab.key === key)) return;
      if (tabs.length === 1) {
        if (view.kind === 'window') return await desktopAction('hide',false);
        tabs = [];current = '';
        fresh();
      } else closeTab(key);
    } finally {
      movingTab = false;
      delete $('windowTabs').dataset.moving;
      drawTabs();
    }
  }

  async function dockTab(route) {
    let accepted = false;
    try {
      if (compact() || !await window.CognixShared.refresh()) return;
      const id = currentId(route.tab);
      if (!chat(id) || window.CognixVault.has(id)) return;
      tabs = tabs.filter(item => item.key !== route.tab.key && currentId(item) !== id);
      const following = tabs.findIndex(item => item.key === route.after);
      const previous = tabs.findIndex(item => item.key === route.before);
      const index = following >= 0 ? following : previous >= 0 ? previous + 1 : route.index;
      tabs.splice(index,0,route.tab);
      pickTab(route.tab.key);
      $('tabList').querySelector('[aria-selected=true]')?.focus({preventScroll:true});
      accepted = true;
    } finally {await native().action({type:'tabDockReceipt',token:route.token,ok:accepted});}
  }

  function dragTab(select,item) {
    let start, suppressClick = false;
    select.addEventListener('click',event => {
      if (!suppressClick || event.detail === 0) return;
      suppressClick = false;
      event.stopImmediatePropagation();
    },true);
    select.addEventListener('pointerdown',event => {
      suppressClick = false;
      if (event.button !== 0 || movingTab || view.detachedTab?.key === item.key) return;
      start = {id:event.pointerId,x:event.clientX,y:event.clientY,armed:false};
      select.setPointerCapture(event.pointerId);
    });
    function outside(event) {
      const bar = $('windowTabs').getBoundingClientRect();
      const frame = $('workspaceHeader').getBoundingClientRect();
      return event.clientY > bar.bottom + 18 || event.clientY < bar.top - 18 ||
        event.clientX < frame.left - 22 || event.clientX > frame.right + 22;
    }
    select.addEventListener('pointermove',event => {
      if (!start || event.pointerId !== start.id) return;
      start.armed = Math.hypot(event.clientX-start.x,event.clientY-start.y) > 18 && outside(event);
      const hint = $('tabDragHint');
      hint.textContent = t('松开以移到独立窗口','Release to move into a separate window');
      hint.hidden = !start.armed;
    });
    function reset() {start = null;$('tabDragHint').hidden = true;}
    select.addEventListener('lostpointercapture',reset);
    select.addEventListener('keydown',event => {
      if (!start || event.key !== 'Escape') return;
      event.preventDefault();
      suppressClick = true;
      if (select.hasPointerCapture(start.id)) select.releasePointerCapture(start.id);
      reset();
    });
    select.addEventListener('pointerup',event => {
      if (!start || event.pointerId !== start.id) return;
      const detached = start.armed && outside(event);
      reset();
      if (detached) {
        suppressClick = true;
        void run(() => moveTab(item.key))();
      }
    });
  }

  function fresh(options = {}, addTab = false) {
    if (window.CognixPrivacy?.settings.historyEnabled === false) return window.CognixTemporary.open();
    const old = selected();
    const harness = options.harness || old?.harness || 'codex';
    const choice = modelRouteForHarness(old,harness);
    const created = createChat({...choice,harness,projectId:null,cwd:'',...options});
    if (options.draft) {
      created.draft = options.draft;
      created.title = options.title || created.title;
    }
    created.scene = options.scene || 'chat';
    state.chats.unshift(created);
    if (addTab) {
      const next = makeTab(created.id); tabs.push(next); current = next.key; persistTabs();
    }
    openChat(created.id);
  }
  function freshTab() {
    const c = selected();
    fresh({projectId:c?.projectId,cwd:c?.cwd,scene:c?.scene || (c?.projectId ? 'work' : 'chat')},true);
  }
  function startScene(scene,harness) {
    if (window.CognixPrivacy?.settings.historyEnabled === false) return window.CognixTemporary.open();
    if (scene === 'work') {
      CognixProjects.open({activeId:selected()?.projectId, onChange:catalog => {state.projectCatalog=catalog; render();},
        onSource:openProjectSource,onSelect:id => {
          const project = state.projectCatalog.projects.find(item => item.id === id);
          fresh({scene:project ? 'work' : 'chat',projectId:id,cwd:project?.directory});
        }});
    } else if (scene === 'codex') {
      fresh({scene,...(harness && {harness}),cwd:selected()?.cwd,projectId:selected()?.projectId});
    } else fresh({scene:'chat'});
  }
  function openPresets() {
    const control = $('newChatPresets');
    const source = selected();
    const entries = presets.map(({scene,name,icon}) => ({
      id:'newChatPreset-'+scene,label:t(name),icon,action:run(() => startScene(scene)),
    }));
    if (window.CognixProjectThreads?.available(source)) entries.push({
      id:'newChatPreset-thread',label:t('新建独立线程并提问'),icon:'layers',action:run(() => window.CognixProjectThreadUI.compose(source)),
    });
    CognixSurfaces.open(control,t('新建对话选项'),entries,{matchWidth:control.parentElement});
  }

  function setKind(kind) {
    view.kind = kind;
    document.documentElement.dataset.windowKind = kind;
    $('windowTabs').hidden = compact();
    document.documentElement.toggleAttribute('data-native-caption',Boolean(navigator.windowControlsOverlay?.visible));
    if (compact()) {
      $('canvas').removeAttribute('role');$('canvas').removeAttribute('aria-labelledby');
    } else $('canvas').setAttribute('role','tabpanel');
    $('companionStrip').hidden = $('openInMain').hidden = $('companionMode').hidden = $('companionName').hidden = !compact();
    $('companionName').textContent = kind === 'mini' ? 'Mini' : 'Quick Chat';
    const mode = $('companionMode');
    mode.querySelector('i').replaceChildren(CognixIcon(kind === 'mini' ? 'expand' : 'collapse'));
    mode.title = kind === 'mini' ? t('展开为 Quick Chat','Expand to Quick Chat') : t('切换到 Mini','Switch to Mini');
    mode.setAttribute('aria-label',mode.title);
    syncCompactDock(view.dock);
  }

  function syncCompactDock(side) {
    view.dock = side;
    const control = $('companionDock');
    const title = side === 'left' ? t('左侧停靠','Docked left') : side === 'right' ?
      t('右侧停靠','Docked right') : t('置顶','On top');
    control.dataset.side = side || '';
    control.querySelector('span').textContent = title;
    control.querySelector('i').replaceChildren(CognixIcon(side ? 'dock-'+side : 'pin'));
    control.title = t('拖动标题栏到屏幕边缘，或选择停靠位置。','Drag the title bar to a screen edge, or choose a side.');
    $('companionDockStatus').textContent = title;
  }

  function compactDockMenu() {
    const anchor = $('companionDock');
    CognixSurfaces.open(anchor,t('小窗停靠','Window docking'),['left','right'].map(side => ({
      label:side === 'left' ? t('停靠左侧','Dock left') : t('停靠右侧','Dock right'),
      icon:'dock-'+side,current:view.dock === side,disabled:view.dock === side,
      action:run(() => native().action({type:'compactDock',side})),
    })));
  }

  function compactRecents() {
    const anchor = $('companionRecents');
    const history = window.CognixPrivacy?.settings.historyEnabled !== false;
    const entries = [{label:t('新建快速对话','New quick chat'),icon:'square-plus',action:run(async () => {
      if (await save(true)) newChat();
    })},{separator:true}];
    const recent = history ? state.chats.filter(c => !c.archived && !c.sealed && (c.messages.length || c.draft || files(c).length))
      .sort((a,b) => b.updated-a.updated).slice(0,6) : [];
    if (!recent.length) entries.push({label:history ? t('暂无最近对话','No recent chats') :
      t('聊天历史已关闭','Chat history is off'),disabled:true});
    for (const c of recent) {
      const prefix = activeIn(c.id) ? t('运行中','Running') : c.draft || files(c).length ? t('草稿','Draft') : '';
      const question = c.draft.trim().replace(/\s+/g,' ').slice(0,96);
      const title = c.title === '新对话' ? question || t('新对话','New chat') : displayChatTitle(c);
      const current = c.id === selected()?.id;
      entries.push({label:[prefix,title].filter(Boolean).join(' · '),icon:current ? 'check' : 'chat',current,
        action:run(async () => {if (await save(true)) openConversation(c.id);})});
    }
    CognixSurfaces.open(anchor,t('最近对话','Recent chats'),entries);
  }
  function drawTabs() {
    if (!view || compact()) return;
    const list = $('tabList');
    const info = tabs.map(item => {
      const id = currentId(item), conversation = chat(id);
      const title = !conversation || (!conversation.messages.length && conversation.title === '新对话') ?
        t('新对话','New chat') : displayChatTitle(conversation);
      return {item,title,continued:isContinuationChat(conversation),
        draft:Boolean(conversation && (conversation.draft || files(conversation).length || jobsFor(conversation).length))};
    });
    $('dockTab').hidden = view.detachedTab?.key !== current;
    const mode = info.length > 1 ? 'multiple' : 'single';
    $('workspaceHeader').dataset.tabs = mode;
    const project = mode === 'single' ? projectFor(selected())?.name : '';
    $('tabProject').hidden = !project;
    if ($('tabProjectName').textContent !== (project || '')) {
      $('tabProjectName').textContent = project || '';
      $('tabProject').title = project || '';
    }
    const signature = JSON.stringify([current,document.documentElement.lang,info]);
    if (signature === previousDrawing) return;
    previousDrawing = signature;
    const focused = document.activeElement?.closest('[role=tab]')?.dataset.key;
    list.replaceChildren();
    for (const {item,title,continued,draft} of info) {
      const holder = element('div','workspace-tab');
      holder.classList.toggle('chosen',item.key === current);
      const select = button('','tab-trigger',() => pickTab(item.key));
      if (continued) select.append(chatContinuationIcon());
      select.append(element('span','tab-caption',title));
      select.dataset.key = item.key; select.id = 'cognix-tab-'+item.key;
      select.setAttribute('role','tab'); select.setAttribute('aria-selected',String(item.key === current));
      select.setAttribute('aria-controls','canvas'); select.tabIndex = item.key === current ? 0 : -1;
      const descriptions = continued ? [chatContinuationLabel()] : [];
      select.title = [title,...descriptions].join(' · ');
      if (draft) {
        descriptions.push(t('有未发送的草稿','Has an unsent draft'));
        const dot = element('span','tab-draft');
        dot.setAttribute('aria-hidden','true');
        select.append(dot);
      }
      if (descriptions.length) select.setAttribute('aria-description',descriptions.join(' · '));
      dragTab(select,item);
      const close = iconButton('x',t('关闭标签','Close tab')+' · '+title,'tab-close',() => closeTab(item.key));
      if (item.key !== current) close.tabIndex = -1;
      holder.addEventListener('auxclick',event => {
        if (event.button === 1) {event.preventDefault(); closeTab(item.key);}
      });
      holder.append(select,close);list.append(holder);
      if (item.key === current) $('canvas').setAttribute('aria-labelledby',select.id);
      if (focused === item.key) select.focus({preventScroll:true});
    }
    list.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }

  function sync() {
    const c = selected();
    if (!c) return;
    const scene = c.scene || (c.projectId ? 'work' : 'chat');
    window.CognixHome.sync(c,scene,view?.kind);
    if (!booted) return;
    if (published !== c.id) {
      published = c.id;
      native().action({type:'selected',chatId:c.id}).catch(error => notice(errorText(error)));
    }
    if (compact()) {document.title = 'CogniX · '+$('companionName').textContent;return;}
    tabs = tabs.filter(item => item.key === current || chat(currentId(item)));
    let item = tab();
    if (!item) {
      item = makeTab(c.id);current = item.key;tabs.push(item);persistTabs();
    } else if (currentId(item) !== c.id) {
      item.trail = [...item.trail.slice(0,item.cursor+1),c.id].slice(-100);
      item.cursor = item.trail.length-1;persistTabs();
    }
    $('navBack').disabled = historyIndex(-1) < 0;
    $('navForward').disabled = historyIndex(1) < 0;
    drawTabs();
  }

  async function desktopAction(type, includeChat = true) {
    if (!await save(true)) return;
    return native().action({type,...(includeChat ? {chatId:selected().id} : {})});
  }
  async function copyLink() {
    if (!await save(true)) return;
    await navigator.clipboard.writeText('cognix://chat/'+encodeURIComponent(selected().id));
    notice(t('已复制本机对话链接。'));
  }
  function run(action) {
    return () => Promise.resolve().then(action).catch(error => notice(errorText(error)));
  }

  async function receive(route) {
    if (!route) return;
    if (route.type === 'endTemporary') {window.CognixTemporary.end();return;}
    if (route.type === 'mode') {setKind(route.kind);sync();return;}
    if (route.type === 'compactDock') {if (compact()) syncCompactDock(route.side);return;}
    if (route.type === 'missing') {notice(t('此对话已删除，或未保存在本机。'));return;}
    if (route.type === 'settings') {settings();return;}
    if (route.type === 'dockTab') return dockTab(route);
    if (route.type === 'focus') {
      if (!document.querySelector('dialog[open]')) $('prompt').focus();
      return;
    }
    if (route.type === 'chat' && route.chatId) {
      if (!chat(route.chatId)) await window.CognixShared?.refresh();
      if (window.CognixVault.has(route.chatId)) {window.CognixVault.open(route.chatId);return;}
      if (!chat(route.chatId)) {notice(t('此对话已删除，或未保存在本机。'));return;}
      for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
      openConversation(route.chatId);
      if (route.replyId) {
        const hasReply = () => chat(route.chatId)?.messages.some(m => m.id === route.replyId);
        if (!hasReply()) await window.CognixShared?.refresh();
        if (hasReply()) openProjectSource(route.chatId,route.replyId);
        else notice(uiText('找不到这次运行的回答。','The reply for this run is unavailable.'));
      }
    } else if (route.type === 'directory') fresh({scene:'codex',harness:'codex',cwd:route.cwd});
    else if (route.type === 'new') fresh();
    else if (route.type === 'scenario') startScene(route.scenario,route.scenario === 'codex' ? 'codex' : undefined);
  }

  function commands() {
    const items = [
      ['新建对话','Ctrl+Shift+O',newChat],
      ...presets.map(({scene,name,hint}) => [name,hint,() => startScene(scene)]),
      ...(window.CognixProjectThreads?.available(selected()) ?
        [['新建独立线程并提问','在当前项目中后台运行',() => window.CognixProjectThreadUI.compose(selected())]] : []),
      ['查看关联对话与子智能体','打开线程面板',() => window.CognixProjectThreadUI.open()],
      ['开启旁聊','独立对话与上下文预览',() => window.CognixChatActions.openSideChat(selected())],
      ['新建临时聊天','仅在此窗口保留',() => window.CognixTemporary.open()],
      ['隐私与数据','历史、记忆和备份',() => window.CognixPrivacy.open()],
      ['打开代码工作区','文件、Git、轮次审阅和终端',() => window.CognixWorkspace.open('files')],
      ['网页浏览器','浏览、批注与引用',() => window.CognixResearch.openBrowser(selected())],
      ['研究记录','检索过程、报告与来源',() => window.CognixResearch.history()],
      ['搜索对话','Ctrl+K',searchChats],
      ['查看任务运行','进度、待处理与运行记录',() => CognixTasks.open()],
      ['资料库',t('收藏的文件、闪卡和测验','Saved files, flashcards, and quizzes'),() => openLibrary(selected())],
      ['计划任务','定时执行与运行记录',() => window.CognixSchedules.open()],
      ['远程设备','主机配对、云端运行和聊天同步',() => window.CognixRemote.open()],
      ['分享与协作','链接、工作区与成员权限',() => window.CognixCollaboration.open()],
      ['分享当前对话','先预览要发布的内容',() => window.CognixCollaboration.share({kind:'chat',id:selected().id})],
      ['选择模型','供应商和账号',editModel],
      ['扩展与助手','工具、技能与任务预设',() => window.CognixExtensions.open()],
      ['复制当前对话链接','cognix://',copyLink],
      ['在独立窗口打开','Ctrl+Shift+N',() => desktopAction('window')],
      ['在主窗口打开','当前对话',() => desktopAction('main')],
      ['打开 Quick Chat','快速提问',() => desktopAction('quick')],
      ['打开 Mini','紧凑小窗',() => desktopAction('mini')],
      ['桌面设置','快捷键、托盘和系统入口',settings],
      ['帮助与诊断','版本、更新与连接修复',() => window.CognixMaintenance.open()],
      ['隐藏当前窗口','',() => desktopAction('hide',false)],
      ['退出 CogniX','关闭所有窗口',() => desktopAction('quit',false)],
    ];
    if (!compact()) items.splice(1+presets.length,0,['新建标签页','Ctrl+T',freshTab],['关闭当前标签页','Ctrl+W',() => closeTab()],
      view.detachedTab?.key === current ? ['停靠回原窗口',t('返回原标签组','Return to the original tab group'),() => moveTab(current,true)] :
        ['将标签移到独立窗口',t('保留当前对话','Keep the current chat'),() => moveTab(current)]);
    if (historyIndex(-1) >= 0) items.push(['后退','Alt+←',() => travel(-1)]);
    if (historyIndex(1) >= 0) items.push(['前进','Alt+→',() => travel(1)]);
    openModal(t('命令面板'),body => {
      const input = element('input','modal-input');input.type = 'search';
      input.id = 'commandQuery';input.setAttribute('role','combobox');
      input.setAttribute('aria-expanded','true');input.setAttribute('aria-controls','commandOptions');
      input.setAttribute('aria-autocomplete','list');input.setAttribute('autocomplete','off');
      const search = element('div','command-search');
      search.append(CognixIcon('search'),input);
      const list = element('div','command-list');list.id='commandOptions';list.setAttribute('role','listbox');
      const empty = element('p','command-empty');
      empty.setAttribute('role','status');
      const footer = element('div','command-footer');
      body.append(search,list,empty,footer);
      let index = 0, found = [];
      function choose(n) {
        const action = found[n]?.[2];
        if (action) {closeModal();void run(action)();}
      }
      function highlight(n,scroll = true) {
        if (!found.length) {input.removeAttribute('aria-activedescendant');return;}
        index = (n+found.length)%found.length;
        Array.from(list.children).forEach((row,i) => row.setAttribute('aria-selected',String(i === index)));
        input.setAttribute('aria-activedescendant',list.children[index].id);
        if (scroll) list.children[index].scrollIntoView({block:'nearest'});
      }
      function filter() {
        const words = input.value.trim().toLocaleLowerCase().split(/\s+/);
        found = items.filter(([name,hint]) => {
          const text = [name,hint,t(name),t(hint)].join(' ').toLocaleLowerCase();
          return words.every(word => text.includes(word));
        });
        list.replaceChildren();
        found.forEach(([name,hint],i) => {
          const row = button('','command-option',() => choose(i));
          row.id = 'command-'+i;row.tabIndex = -1;row.setAttribute('role','option');
          row.append(element('span','',t(name)));
          if (hint) row.append(element(/^(Ctrl|Alt)\+/.test(hint) ? 'kbd' : 'small','',t(hint)));
          row.addEventListener('pointermove',() => {if (index !== i) highlight(i,false);});
          list.append(row);
        });
        empty.hidden = Boolean(found.length);
        highlight(0);
      }
      input.addEventListener('input',filter);
      input.addEventListener('keydown',event => {
        if (event.isComposing) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();highlight(index+(event.key === 'ArrowDown' ? 1 : -1));
        } else if (event.key === 'Enter') {event.preventDefault();choose(index);}
        else if (event.key === 'Escape' && input.value) {
          event.preventDefault();
          input.value = '';
          filter();
        }
      });
      translateCommands = () => {
        if (!input.isConnected) {translateCommands = null;return;}
        $('modalTitle').textContent = t('命令面板');
        input.placeholder = t('搜索命令或快捷键');
        input.setAttribute('aria-label',t('搜索命令'));
        list.setAttribute('aria-label',t('可用命令','Available commands'));
        empty.textContent = t('没有匹配的命令。');
        footer.replaceChildren();
        for (const [keys,zh,en] of [['↑ ↓','选择','Select'],['Enter','执行','Run'],['Esc','返回','Back']]) {
          const hint = element('span');
          hint.append(element('kbd','',keys),document.createTextNode(t(zh,en)));
          footer.append(hint);
        }
        filter();
      };
      translateCommands();
    },{surface:'commands'});
  }

  const settings = () => window.CognixPreferences.open();

  function wireNavigation() {
    function commandHint() {
      $('openCommands').dataset.surfaceHint = t('命令面板','Command palette')+' · Ctrl+Shift+P';
    }
    commandHint();
    document.addEventListener('cognix:language',() => {
      commandHint();
      translateCommands?.();
      if (booted) {setKind(view.kind);sync();}
    });
    $('openCommands').onclick = commands;
    $('desktopSettings').onclick = settings;
    $('navBack').onclick = () => travel(-1);
    $('navForward').onclick = () => travel(1);
    $('newTab').onclick = freshTab;
    $('dockTab').onclick = run(() => moveTab(current,true));
    navigator.windowControlsOverlay?.addEventListener('geometrychange',() => {
      document.documentElement.toggleAttribute('data-native-caption',navigator.windowControlsOverlay.visible);
    });
    $('openInMain').onclick = run(() => desktopAction('main'));
    $('companionMode').onclick = run(() => desktopAction(view.kind === 'mini' ? 'quick' : 'mini'));
    $('companionRecents').onclick = compactRecents;
    $('companionDock').onclick = compactDockMenu;
    $('newChatPresets').onclick = openPresets;
    $('newChatPresets').onkeydown = event => {
      if (event.key !== 'ArrowDown' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();openPresets();
    };
    $('tabList').onkeydown = event => {
      if (!event.target.matches('[role=tab]')) return;
      const i = tabs.findIndex(item => item.key === current);
      const jump = {ArrowLeft:(i+tabs.length-1)%tabs.length, ArrowRight:(i+1)%tabs.length,Home:0,End:tabs.length-1};
      if (!Object.hasOwn(jump,event.key) || event.altKey || event.ctrlKey) return;
      event.preventDefault();pickTab(tabs[jump[event.key]].key);
      $('tabList').querySelector('[aria-selected=true]')?.focus();
    };
    document.addEventListener('keydown',event => {
      if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
      const key=event.key.toLowerCase(), mod=event.ctrlKey || event.metaKey;
      let action;
      if (mod && event.shiftKey && key==='p') action=commands;
      else if (mod && event.shiftKey && key==='n') action=() => desktopAction('window');
      else if (!compact() && mod && !event.shiftKey && key==='t') action=freshTab;
      else if (mod && !event.shiftKey && key==='w') action=compact() ? () => desktopAction('hide',false) : () => closeTab();
      else if (!compact() && mod && key==='tab') {
        const i=tabs.findIndex(item => item.key===current), n=event.shiftKey?-1:1;
        action=() => pickTab(tabs[(i+n+tabs.length)%tabs.length].key);
      } else if (!compact() && event.altKey && (key==='arrowleft' || key==='arrowright')) action=() => travel(key==='arrowleft'?-1:1);
      else if (compact() && key==='escape' && $('mentions').hidden) action=() => desktopAction('hide',false);
      if (action) {event.preventDefault();void run(action)();}
    });
  }

  async function boot(initialView) {
    if (!initialView) return;
    native().onSettingsChanged(settings => window.CognixPreferences.apply(settings));
    view = initialView;
    wireNavigation();setKind(view.kind);
    restoreTabs();
    if (view.detachedTab && chat(currentId(view.detachedTab))) {
      tabs.push(view.detachedTab);
      current = view.detachedTab.key;
    }
    const initial = view.initialChatId || currentId(tab());
    // A new companion's first 'new' event owns its separate conversation.
    // Do not publish the primary window's temporary selection during startup.
    if (compact() && !initial) published = state.selected;
    booted = true;
    if (initial && chat(initial)) {
      const existing = currentId(tab()) === initial ? tab() : tabs.find(item => currentId(item) === initial);
      if (existing) pickTab(existing.key,{restoring:true}); else openChat(initial,{restoring:true});
    } else {
      sync();
      if (window.CognixVault.has(initial)) window.CognixVault.open(initial);
    }
    let scheduled = Promise.resolve();
    native().onNavigate(route => {
        if (route?.type === 'endVault') {window.CognixVault.close();return;}
      scheduled = scheduled.then(() => receive(route)).catch(error => notice(errorText(error)));
    });
    await native().ready();
  }
  function startPreset(preset) {
    if (window.CognixPrivacy?.settings.historyEnabled === false) return window.CognixTemporary.open({preset});
    const current = selected();
    fresh({title:preset.name,draft:preset.prompt,harness:preset.harness,projectId:current?.projectId,
      cwd:current?.cwd,scene:current?.scene},!compact());
  }
  window.CognixNavigation = {boot,sync,startPreset,openConversation,refreshTabs:drawTabs};
})();

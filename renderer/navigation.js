'use strict';

(() => {
  let view, tabs = [], current = '', published = '', previousDrawing = '', booted = false;
  const compact = () => view?.kind === 'quick' || view?.kind === 'mini';
  const storageKey = () => 'cognix.navigation.v1.' + view.windowKey;
  const tab = () => tabs.find(item => item.key === current);
  const chat = id => state.chats.find(item => item.id === id);
  const makeTab = id => ({key:uid(),trail:[id],cursor:0});
  const currentId = item => item?.trail[item.cursor];
  const native = () => window.cognix.desktop;
  const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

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
  function pickTab(key) {
    const item = tabs.find(item => item.key === key);
    if (!item || !chat(currentId(item))) return;
    current = key; persistTabs(); openChat(currentId(item));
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

  function fresh(options = {}, addTab = false) {
    const old = selected();
    const harness = options.harness || old?.harness || 'codex';
    const choice = old?.harness === harness ? old : state.modelDefaults[harness];
    const created = createChat({...choice,harness,projectId:null,cwd:'',...options});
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
  function startScene(scene) {
    if (scene === 'work') {
      CognixProjects.open({activeId:selected()?.projectId, onChange:catalog => {state.projectCatalog=catalog; render();},
        onSource:openProjectSource,onSelect:id => {
          const project = state.projectCatalog.projects.find(item => item.id === id);
          fresh({scene:project ? 'work' : 'chat',projectId:id,cwd:project?.directory});
        }});
    } else if (scene === 'codex') {
      fresh({scene,harness:'codex',cwd:selected()?.cwd,projectId:selected()?.projectId});
    } else fresh({scene:'chat'});
  }

  function setKind(kind) {
    view.kind = kind;
    document.documentElement.dataset.windowKind = kind;
    $('windowTabs').hidden = compact();
    if (compact()) {
      $('canvas').removeAttribute('role');$('canvas').removeAttribute('aria-labelledby');
    } else $('canvas').setAttribute('role','tabpanel');
    $('openInMain').hidden = $('companionMode').hidden = $('companionName').hidden = !compact();
    $('companionName').textContent = kind === 'mini' ? 'Mini' : 'Quick Chat';
    $('companionMode').textContent = kind === 'mini' ? '展开' : 'Mini';
    $('companionMode').title = kind === 'mini' ? '展开为 Quick Chat' : '切换到 Mini';
  }
  function drawTabs() {
    const list = $('tabList');
    const signature = JSON.stringify([current,tabs.map(item => [item.key,currentId(item),chat(currentId(item))?.title])]);
    if (signature === previousDrawing) return;
    previousDrawing = signature;
    const focused = document.activeElement?.closest('[role=tab]')?.dataset.key;
    list.replaceChildren();
    for (const item of tabs) {
      const title = chat(currentId(item))?.title || '新对话';
      const holder = element('div','workspace-tab');
      holder.classList.toggle('chosen',item.key === current);
      const select = button(title,'tab-trigger',() => pickTab(item.key));
      select.dataset.key = item.key; select.id = 'cognix-tab-'+item.key;
      select.setAttribute('role','tab'); select.setAttribute('aria-selected',String(item.key === current));
      select.setAttribute('aria-controls','canvas'); select.tabIndex = item.key === current ? 0 : -1;
      select.title = title;
      const close = iconButton('x','关闭标签 · '+title,'tab-close',() => closeTab(item.key));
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
    if (!booted || !c) return;
    if (published !== c.id) {
      published = c.id;
      native().action({type:'selected',chatId:c.id}).catch(error => notice(errorText(error)));
    }
    const scene = c.scene || (c.projectId ? 'work' : 'chat');
    for (const el of $('sceneNav').children) el.setAttribute('aria-pressed',String(el.dataset.scene === scene));
    $('welcome').querySelector('h1').textContent = compact() ? (view.kind === 'mini' ? 'Mini' : '快速提问') :
      scene === 'work' ? '接下来要推进什么？' : scene === 'codex' ? '要处理哪个代码问题？' : '今天想做点什么？';
    $('welcome').querySelector('p').textContent = compact() ? '' : scene === 'work' ? (projectFor(c)?.name || '项目与 Space') :
      scene === 'codex' ? '选择工作目录，从一段代码或一个问题开始。' : '选择一个智能体，从一句话开始。';
    if (compact()) return;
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
    notice('已复制本机对话链接。');
  }
  function run(action) {
    return () => Promise.resolve().then(action).catch(error => notice(errorText(error)));
  }

  async function receive(route) {
    if (!route) return;
    if (route.type === 'mode') {setKind(route.kind);sync();return;}
    if (route.type === 'missing') {notice('此对话已删除，或未保存在本机。');return;}
    if (route.type === 'settings') {settings();return;}
    if (route.type === 'focus') {
      if (!document.querySelector('dialog[open]')) $('prompt').focus();
      return;
    }
    if (route.type === 'chat' && route.chatId) {
      if (!chat(route.chatId)) await window.CognixShared?.refresh();
      if (!chat(route.chatId)) {notice('此对话已删除，或未保存在本机。');return;}
      for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
      const existing = tabs.find(item => currentId(item) === route.chatId);
      if (existing) pickTab(existing.key); else openChat(route.chatId);
    } else if (route.type === 'directory') fresh({scene:'codex',harness:'codex',cwd:route.cwd});
    else if (route.type === 'new') fresh();
    else if (route.type === 'scenario') startScene(route.scenario);
  }

  function commands() {
    const items = [
      ['开始 Chat 对话','日常提问',() => startScene('chat')],
      ['进入 Work 项目','选择项目与 Space',() => startScene('work')],
      ['开始 Codex 编码','代码与工作目录',() => startScene('codex')],
      ['打开代码工作区','文件、Git、轮次审阅和终端',() => window.CognixWorkspace.open()],
      ['搜索对话','Ctrl+K',searchChats],
      ['查看任务运行','进度、待处理与运行记录',() => CognixTasks.open()],
      ['选择模型','供应商和账号',editModel],
      ['复制当前对话链接','cognix://',copyLink],
      ['在独立窗口打开','Ctrl+Shift+N',() => desktopAction('window')],
      ['在主窗口打开','当前对话',() => desktopAction('main')],
      ['打开 Quick Chat','快速提问',() => desktopAction('quick')],
      ['打开 Mini','紧凑小窗',() => desktopAction('mini')],
      ['桌面设置','快捷键、托盘和系统入口',settings],
      ['隐藏当前窗口','',() => desktopAction('hide',false)],
      ['退出 CogniX','关闭所有窗口',() => desktopAction('quit',false)],
    ];
    if (!compact()) items.splice(3,0,['新建标签页','Ctrl+T',freshTab],['关闭当前标签页','Ctrl+W',() => closeTab()]);
    if (historyIndex(-1) >= 0) items.push(['后退','Alt+←',() => travel(-1)]);
    if (historyIndex(1) >= 0) items.push(['前进','Alt+→',() => travel(1)]);
    openModal('命令面板',body => {
      const input = element('input','modal-input');input.type = 'search';input.placeholder = '搜索命令或快捷键';
      input.id = 'commandQuery';input.setAttribute('aria-label','搜索命令');input.setAttribute('role','combobox');
      input.setAttribute('aria-expanded','true');input.setAttribute('aria-controls','commandOptions');
      const list = element('div','command-list');list.id='commandOptions';list.setAttribute('role','listbox');
      body.append(input,list);
      let index = 0, found = [];
      function choose(n) {
        const action = found[n]?.[2];
        if (action) {closeModal();void run(action)();}
      }
      function highlight(n) {
        if (!found.length) {input.removeAttribute('aria-activedescendant');return;}
        index = (n+found.length)%found.length;
        Array.from(list.children).forEach((row,i) => row.setAttribute('aria-selected',String(i === index)));
        input.setAttribute('aria-activedescendant',list.children[index].id);
        list.children[index].scrollIntoView({block:'nearest'});
      }
      function filter() {
        const query = input.value.trim().toLowerCase();
        found = items.filter(([name,hint]) => (name+' '+hint).toLowerCase().includes(query));
        list.replaceChildren();
        found.forEach(([name,hint],i) => {
          const row = button('','command-option',() => choose(i));
          row.id = 'command-'+i;row.tabIndex = -1;row.setAttribute('role','option');
          row.append(element('span','',name));if (hint) row.append(element('small','',hint));
          list.append(row);
        });
        if (!found.length) list.append(element('p','modal-note','没有匹配的命令。'));
        highlight(0);
      }
      input.addEventListener('input',filter);
      input.addEventListener('keydown',event => {
        if (event.isComposing) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();highlight(index+(event.key === 'ArrowDown' ? 1 : -1));
        } else if (event.key === 'Enter') {event.preventDefault();choose(index);}
      });
      filter();
    });
  }

  function settings() {
    openModal('桌面设置',body => {
      const section = element('section','desktop-preferences');
      const status = element('p','connection-status');status.setAttribute('role','status');
      body.append(section,status);
      async function show() {
        const {settings:current} = await native().info();
        if (!body.contains(section)) return;
        section.replaceChildren();
        const input = element('input','modal-input');
        input.id = 'globalShortcut';input.type='text';input.autocomplete='off';input.value=current.hotkey || '';
        const label = element('label','model-heading','全局快捷键 · Quick Chat');label.htmlFor=input.id;
        const row = element('div','hotkey-edit');
        const apply = button('保存快捷键','dialog-btn',() => update({hotkey:input.value.trim()}));
        input.onkeydown = event => {if(event.key === 'Enter' && !event.isComposing) {event.preventDefault();apply.click();}};
        row.append(input,apply);
        const note = current.hotkeyError || (current.hotkeyActive ? '已注册。清空并保存可关闭全局快捷键。' :
          '可输入 Ctrl+Alt+Space 等组合，留空关闭。');
        section.append(label,row,element('p','modal-note',note));
        for (const [key,title,detail] of [
          ['tray','系统托盘','从托盘打开主窗或快速提问。'],
          ['pet','浮动伙伴','从桌面浮动入口唤起 Quick Chat。'],
          ['notifications','任务通知','任务等待审批、需要答复、失败或完成时，点击通知回到对应对话。'],
          ['windowsIntegration','Windows 入口','注册开始菜单、目录右键和本机对话链接。'],
        ]) {
          const option = element('label','desktop-option');
          const desc = element('span');
          const message = key === 'windowsIntegration' ? (current.windowsError ||
            (!current.canIntegrate ? '使用 Windows 便携版后可注册系统入口。' : detail)) :
            key === 'tray' ? current.trayError || detail : detail;
          desc.append(element('strong','',title),element('small','',message));
          const toggle = element('input');toggle.type='checkbox';toggle.checked=Boolean(current[key]);
          toggle.dataset.setting = key;toggle.setAttribute('aria-label',title);
          toggle.disabled=key === 'windowsIntegration' && !current.canIntegrate;
          toggle.onchange=() => update({[key]:toggle.checked});
          option.append(desc,toggle);section.append(option);
        }
      }
      async function update(patch) {
        section.inert=true;
        try {await native().update(patch);await show();status.textContent='桌面设置已保存。';}
        catch (error) {await show().catch(() => {});status.textContent=errorText(error);}
        finally {section.inert=false;}
      }
      show().catch(error => {status.textContent=errorText(error);});
    });
  }

  function wireNavigation() {
    $('openCommands').onclick = commands;
    $('desktopSettings').onclick = settings;
    $('navBack').onclick = () => travel(-1);
    $('navForward').onclick = () => travel(1);
    $('newTab').onclick = freshTab;
    $('openInMain').onclick = run(() => desktopAction('main'));
    $('companionMode').onclick = run(() => desktopAction(view.kind === 'mini' ? 'quick' : 'mini'));
    for (const b of $('sceneNav').children) b.onclick = () => startScene(b.dataset.scene);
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

  async function boot() {
    if (!window.cognix?.desktop) return;
    view = await native().info();
    wireNavigation();setKind(view.kind);
    restoreTabs();
    const initial = view.initialChatId || currentId(tab());
    // A new companion's first 'new' event owns its separate conversation.
    // Do not publish the primary window's temporary selection during startup.
    if (compact() && !initial) published = state.selected;
    booted = true;
    if (initial && chat(initial)) {
      const existing = currentId(tab()) === initial ? tab() : tabs.find(item => currentId(item) === initial);
      if (existing) pickTab(existing.key); else openChat(initial);
    } else sync();
    let scheduled = Promise.resolve();
    native().onNavigate(route => {
      scheduled = scheduled.then(() => receive(route)).catch(error => notice(errorText(error)));
    });
    await native().ready();
  }
  window.CognixNavigation = {boot,sync};
})();

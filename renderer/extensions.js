'use strict';

window.CognixExtensions = (() => {
  const service = () => window.cognix.extensions;
  const t = (...args) => uiText(...args);
  const names = {
    mcp:['MCP 服务','MCP server'],skill:['技能','Skill'],tool:['工具','Tool'],plugin:['插件','Plugin'],
    extension:['扩展','Extension'],hook:['Hook','Hook'],agent:['助手','Assistant'],preset:['任务预设','Task preset'],
    command:['命令','Command'],template:['提示词模板','Prompt template'],marketplace:['插件目录','Plugin catalog'],
  };
  const verbs = {
    enable:['启用','Enable'],disable:['停用','Disable'],remove:['移除','Remove'],install:['安装','Install'],
    update:['更新','Update'],reconnect:['重新连接','Reconnect'],authorize:['授权 / 重新登录','Authorize / sign in again'],
    cancelAuth:['取消授权','Cancel authorization'],logout:['断开本机授权','Disconnect local authorization'],
  };
  const kindName = kind => names[kind] ? t(...names[kind]) : kind;
  const categories = [
    ['all','全部','All'],
    ['apps','应用与扩展','Apps and extensions',['plugin','extension','marketplace']],
    ['connections','MCP 服务','MCP servers',['mcp']],
    ['skills','技能与工具','Skills and tools',['skill','tool','hook','command','template']],
    ['assistants','助手','Assistants',['agent']],
  ];
  const kindIcons = {plugin:'puzzle',extension:'puzzle',marketplace:'puzzle',mcp:'link',agent:'assistant',
    skill:'spark',tool:'terminal',command:'terminal',hook:'settings',template:'file',preset:'list'};
  const errorMessage = err => t(String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  const context = (chat,harness = chat.harness) => ({chatId:chat.id,harness});
  const routeKey = chat => JSON.stringify([chat.id,chat.harness,chat.providerId,chat.providerRevision,chat.model,chat.cwd,
    chat.projectId,projectFor(chat)?.directory]);
  const pane = () => element('section','extension-pane');
  let manager, suggestionsCache;

  const scopes = {workspace:['当前工作目录','Current working folder'],user:['CLI 用户配置','CLI user profile'],
    system:['系统配置','System configuration'],admin:['管理员配置','Admin configuration'],bundled:['CLI 内置','Built into the CLI'],
    effective:['当前生效的 CLI 配置','Effective CLI configuration']};
  const registrations = {installed:['本地已安装','Installed locally'],['not-installed']:['未安装','Not installed'],
    bundled:['随 CLI 提供','Bundled with CLI'],configured:['有配置声明','Declared in configuration']};
  const discoveries = {cli:['已由 CLI 发现','Discovered by CLI'],local:['已读到本地声明','Local declaration found'],
    connected:['上次连接已探测','Probed on last connection']};
  const scopeLabel = row => t(...(scopes[row.scope] || scopes.effective));

  function usage(row,data,inChat) {
    if (data.readOnly) return t('只读，无法插入对话','Read-only, unavailable for chat');
    if (!inChat) return t('当前聊天使用其他智能体','This chat uses another agent');
    if (row.ambiguous) return t('同名技能，需在官方 CLI 核对','Duplicate skill name. Check the official CLI');
    if (canInsert(row) && data.available && data.manageable !== false) {
      if (data.harness === 'codex' && row.kind === 'skill' || data.harness === 'gemini' && row.kind === 'agent')
        return t('可插入原生调用','Native invocation');
      return t('可插入提示词引用','Prompt reference');
    }
    if (row.kind === 'template') return t('在官方 CLI 交互界面使用','Use in the official CLI interface');
    if (row.kind === 'mcp' && row.enabled !== false) return t('工具由 CLI 连接后加载','Tools load after the CLI connects');
    return t('当前不可从 / 插入','Unavailable from /');
  }

  function catalogLabel(value) {
    if (!value || window.CognixI18n.language !== 'en') return value;
    if (value === '仅显示本地声明，未启动扩展或检查连接。此版本尚不支持在 CogniX 中更改或调用扩展。')
      return 'Showing local declarations only. Extensions have not been started or probed. CogniX cannot edit or invoke extensions with this version yet.';
    if (value === '已发现本地声明，实际状态由 CLI 确认') return 'Local declaration found. Runtime status is determined by the CLI.';
    return value.split(' · ').map(part => t(part)
      .replace(/^此插件还需要连接账号$/,'This plugin still requires an account connection')
      .replace(/^上次连接发现 (\d+) 个工具$/,'Tools discovered on last connection: $1')
      .replace(/^工具白名单：/,'Allowed tools: ').replace(/^工具排除：/,'Excluded tools: ')
      .replace(/^清单声明的 MCP：/,'Declared MCP servers: ')).join(' · ');
  }
  function localPreset(row) {
    if (!row.builtin || window.CognixI18n.language !== 'en') return row;
    const content = {
      'builtin-project-guide':['Project guide','Understand the project entry points and how to run it.',
        'Read the project documentation and entry points in the current folder. Explain the purpose, main directories, and how to run and test it. Cite the file paths you used.'],
      'builtin-meeting-notes':['Meeting notes','Extract decisions, actions and open questions from meeting materials.',
        'Summarize decisions, owners, deadlines and open questions from the meeting materials below. Mark unspecified details as pending confirmation.\n\nMeeting materials:'],
      'builtin-code-walkthrough':['Code walkthrough','Explain the supplied code and its edge cases.',
        'Explain the inputs, outputs and key steps of the following code. Give one typical example and one edge case.\n\nCode:'],
      'builtin-change-summary':['Change summary','Explain user-visible changes and their verification.',
        'Summarize the following changes, including affected areas, user-visible behavior and available verification evidence.\n\nChanges:'],
    }[row.id];
    return content ? {...row,name:content[0],description:content[1],prompt:content[2]} : row;
  }

  function action(label,handler,style = '') {
    return button(label,'dialog-btn '+style,handler);
  }
  function field(text,control) {
    const label = element('label','extension-field');
    label.append(element('span','',text),control); return label;
  }
  const note = text => element('p','modal-note',text);
  function extensionIcon(kind) {
    const icon = element('span','extension-icon');
    icon.dataset.kind = kind;
    icon.append(CognixIcon(kindIcons[kind] || 'layers'));
    return icon;
  }
  function itemState(row,connectionHint) {
    const actions = row.actions || [];
    if (row.registration === 'not-installed' || row.kind === 'plugin' && (actions.includes('install') || row.status === '可发现，未安装'))
      return ['idle',t('未安装','Not installed')];
    if (row.kind === 'agent' && row.acknowledged === false && row.status?.startsWith('当前连接尚未确认'))
      return ['attention',t('待确认','Needs review')];
    if (row.enabled === false) return ['disabled',t('已停用','Disabled')];
    if (row.ambiguous) return ['attention',t('同名待核对','Duplicate name')];
    if (actions.includes('cancelAuth')) return ['working',t('等待授权','Awaiting authorization')];
    if (connectionHint || (actions.includes('authorize') && !actions.includes('logout')))
      return ['attention',t('需要连接','Connection required')];
    if (row.kind === 'mcp' && row.status?.startsWith('上次连接发现 '))
      return ['ready',t('已就绪','Ready')];
    if (row.kind === 'mcp' && row.status?.includes('未发现可调用工具'))
      return ['attention',t('未发现可用工具','No tools discovered')];
    if (row.kind === 'mcp') return ['idle',t('已配置','Configured')];
    if (row.enabled === true) return ['ready',t('已启用','Enabled')];
    return ['idle',t('已发现','Discovered')];
  }
  function stateBadge(state) {
    const badge = element('span','extension-badge',state[1]);
    badge.dataset.state = state[0];return badge;
  }
  function feedback(m,message,tone = '') {
    m.status.textContent = message;m.status.dataset.tone = tone;
  }
  function actions(...controls) {
    const row = element('div','extension-actions');row.append(...controls);return row;
  }
  function textInput(id,multi = false) {
    const input = element(multi ? 'textarea' : 'input','modal-input');
    input.id = id;if (multi) input.rows = 3;
    return input;
  }
  function open(previous) {
    const chat = previous?.chat || selected();
    if (!chat || !window.cognix?.extensions) return;
    openModal(t('扩展与助手'),body => {
      const root = element('div','extension-manager');
      const picker = element('select','modal-input');picker.id = 'extensionHarness';
      for (const agent of providers) picker.add(new Option(agent.name,agent.id));
      picker.value = previous?.picker.value || chat.harness;
      const tabs = element('div','extension-tabs');tabs.setAttribute('role','group');
      tabs.setAttribute('aria-label',t('扩展与助手'));
      const view = pane(), status = element('p','extension-status');status.setAttribute('role','status');
      const instance = {root,chat,picker,tabs,view,status,mode:previous?.mode || 'items',
        views:previous?.views || new Map(),sequence:0,editing:false,busy:false};
      manager = instance;
      for (const [mode,label] of [['items',t('扩展目录','Extensions')],['presets',t('任务预设','Task presets')]]) {
        const tab = button(label,'extension-tab',() => {
          if (instance.mode === mode) return;
          instance.mode = mode;void load(instance);
        });
        tab.dataset.mode = mode;tabs.append(tab);
      }
      const refresh = action(t('刷新','Refresh'),() => load(instance));
      refresh.id = 'refreshExtensions';refresh.title = t('重新读取官方配置和预设','Read native configuration and presets again');
      const bar = element('div','extension-toolbar');
      bar.append(field(t('智能体','Agent'),picker),refresh);
      root.append(bar,tabs,view);body.append(root);
      picker.onchange = () => load(instance);
      void load(instance,previous?.selection?.detail ? 'detail' : '');
    },{surface:'extensions'});
  }
  function live(m) {return manager === m && m.root.isConnected && $('modal').open;}
  function setBusy(m,busy) {
    m.busy = busy;
    if (busy) {
      m.locked = [...m.root.querySelectorAll('button:enabled,input:enabled,textarea:enabled,select:enabled')];
      m.locked.forEach(control => {control.disabled = true;});
    } else {
      m.locked?.forEach(control => {control.disabled = false;});m.locked = null;
    }
  }
  function currentView(m) {
    const key = JSON.stringify([routeKey(m.chat),m.picker.value,m.mode]);
    if (!m.views.has(key)) m.views.set(key,{query:'',category:'all',id:'',detail:false,scroll:0,connections:new Map()});
    return m.views.get(key);
  }
  function catalogContext(m) {return context(m.chat,m.picker.value);}
  const change = (m,op) => service().change(catalogContext(m),{...op,scopeKey:m.data.scopeKey});
  async function load(m,focus = '') {
    const seq = ++m.sequence;
    const route = routeKey(m.chat);
    clearTimeout(m.authTimer);
    m.editing = false;m.selection = currentView(m);
    if (!focus && m.view.contains(document.activeElement)) {
      focus = document.activeElement.id === 'extensionSearch' ? 'search' : m.selection.detail ? 'detail' : 'selected';
    }
    for (const tab of m.tabs.children) tab.setAttribute('aria-pressed',String(tab.dataset.mode === m.mode));
    m.view.replaceChildren(m.status);feedback(m,t('正在读取目录…','Loading catalog…'),'working');
    try {
      if (!await save(true)) throw new Error(t('请先保存当前草稿后重试。','Save the current draft and try again.'));
      const result = m.mode === 'presets' ? await service().presets() : await service().list(catalogContext(m));
      if (live(m) && seq === m.sequence) {
        if (route !== routeKey(m.chat)) {void load(m,focus);return;}
        display(m,result,focus);
      }
    } catch (error) {
      if (live(m) && seq === m.sequence) {
        feedback(m,errorMessage(error),'error');
        const recovery = m.picker.value === m.chat.harness && m.chat.providerId ?
          action(t('检查当前聊天模型','Check this chat’s model'),() => editModel()) :
          action(t('打开智能体管理','Open agent management'),showManager);
        m.view.append(actions(recovery));
        if (focus) m.root.querySelector('#refreshExtensions').focus();
      }
    }
  }
  function display(m,data,focus = '') {
    m.editing = false;m.data = data;
    const presets = m.mode === 'presets';
    const selection = m.selection;
    const rows = presets ? data.filter(row => row.harness === m.picker.value).map(localPreset) : data.items;
    for (const id of selection.connections.keys()) {
      if (data.readOnly || !rows.some(row => row.id === id && !row.actions?.includes('install') && row.status !== '可发现，未安装'))
        selection.connections.delete(id);
    }
    feedback(m,'');
    m.view.replaceChildren();
    if (!presets) {
      const origin = element('dl','extension-context');
      const agent = provider(m.picker.value).name;
      fact(origin,t('智能体','Agent'),[agent,data.version].filter(Boolean).join(' · '));
      const project = projectFor(m.chat);
      fact(origin,t('项目','Project'),project?.name || t('无项目','No project'));
      fact(origin,t('工作目录','Working folder'),data.workspace || m.chat.cwd || project?.directory);
      fact(origin,t('CLI 配置','CLI profile'),catalogLabel(data.scope));
      if (m.picker.value !== m.chat.harness) fact(origin,t('当前聊天','Active chat'),
        t('正在预览其他智能体的 CLI 默认配置 · 当前聊天使用 {agent}','Previewing another agent’s CLI defaults · Chat uses {agent}',{agent:provider(m.chat.harness).name}));
      m.view.append(origin);
      const associated = new Set([...selection.connections.values()].flat());
      const notices = (data.notices || []).filter(message => !associated.has(message));
      if (notices.length) {
        const noticesPanel = element('details','extension-notices');
        const usable = data.available && data.manageable !== false;
        noticesPanel.open = !usable;
        noticesPanel.append(element('summary','',data.readOnly ? t('本地扩展 · 只读','Local extensions · Read-only') :
          usable ? t('目录提示','Catalog notices') : t('当前 CLI 不可管理','CLI unavailable for management')),
          ...notices.map(message => note(catalogLabel(message))));
        if (!usable && !data.readOnly) noticesPanel.append(actions(action(t('打开智能体管理','Open agent management'),showManager)));
        m.view.append(noticesPanel);
      }
    }
    const layout = element('div','extension-layout'), catalog = element('section','extension-catalog');
    const detail = pane();detail.classList.add('extension-detail');
    const tools = element('div','extension-tools');
    const query = element('input','modal-input');query.type = 'search';
    query.id = 'extensionSearch';query.value = selection.query;
    query.placeholder = query.ariaLabel = presets ? t('搜索预设','Search presets') : t('搜索扩展','Search extensions');
    const search = element('div','extension-search');search.append(CognixIcon('search'),query);tools.append(search);
    if (presets) tools.append(action(t('新建预设','New preset'),() => presetForm(m)));
    else if (data.available && data.manageable !== false) {
      if (data.addKinds.includes('agent')) tools.append(action(t('新建工作区助手','New workspace assistant'),() => assistantForm(m)));
      if (data.addKinds.some(kind => kind !== 'agent')) tools.append(action(t('添加扩展','Add extension'),() => addForm(m)));
    }
    const filters = element('div','extension-filters');
    filters.setAttribute('role','group');filters.setAttribute('aria-label',t('扩展分类','Extension categories'));
    if (!presets) for (const [key,zh,en] of categories) {
      const filter = button(t(zh,en),'extension-filter',() => {
        selection.category = key;selection.scroll = 0;selection.detail = false;draw();
      });
      filter.dataset.category = key;filters.append(filter);
    }
    const list = element('div','extension-list');
    list.addEventListener('scroll',() => {
      if (layout.dataset.detail !== 'true' && list.getClientRects().length) selection.scroll = list.scrollTop;
    });
    catalog.append(tools,filters,list);layout.append(catalog,detail);m.view.append(layout);
    function draw(moveFocus = '') {
      const listPosition = selection.scroll;
      list.replaceChildren();detail.replaceChildren();
      const needle = selection.query.trim().toLocaleLowerCase();
      const kinds = categories.find(category => category[0] === selection.category)?.[3];
      const shown = rows.filter(row => (!kinds || kinds.includes(row.kind)) &&
        [row.name,row.description,kindName(row.kind),row.source].some(value => value?.toLocaleLowerCase().includes(needle)));
      const choice = shown.find(row => row.id === selection.id);
      const open = selection.detail && !!choice;
      if (!choice) selection.detail = false;
      layout.dataset.detail = String(open);detail.hidden = !open;
      for (const filter of filters.children) filter.setAttribute('aria-pressed',String(filter.dataset.category === selection.category));
      if (!shown.length) {
        const empty = element('div','extension-empty');
        empty.append(CognixIcon(needle ? 'search' : 'puzzle'),element('p','',needle ? t('没有匹配项。','No matches.') :
          presets ? t('这个智能体还没有任务预设。','This agent has no task presets yet.') :
          t('当前分类未发现扩展。','No extensions found in this category.')));
        if (needle || selection.category !== 'all') empty.append(action(t('清除筛选','Clear filters'),() => {
          selection.query = query.value = '';selection.category = 'all';selection.scroll = 0;draw();query.focus();
        }));
        list.append(empty);
      }
      for (const row of shown) {
        const select = button('','extension-item',() => {
          feedback(m,'');selection.id = row.id;selection.detail = true;draw('detail');
        });
        select.dataset.id = row.id;
        const sub = presets ? (row.builtin ? t('内置预设','Built-in preset') : t('我的预设','My preset')) :
          [kindName(row.kind),provider(m.picker.value).name,scopeLabel(row)].join(' · ');
        select.setAttribute('aria-current',String(row === choice));select.setAttribute('aria-controls','extensionDetail');
        const copy = element('span','extension-item-copy');
        copy.append(element('strong','',row.name),element('small','extension-kind',sub));
        if (row.description) copy.append(element('small','extension-summary',row.description));
        if (!presets) {
          const evidence = [registrations[row.registration],discoveries[row.discovery]].filter(Boolean).map(value => t(...value));
          if (evidence.length) copy.append(element('small','extension-kind',evidence.join(' · ')));
          copy.append(element('small','extension-use',usage(row,data,m.picker.value === m.chat.harness)));
        }
        select.append(extensionIcon(presets ? 'preset' : row.kind),copy);
        if (!presets) select.append(stateBadge(itemState(row,selection.connections.has(row.id))));
        select.append(CognixIcon('chevron-right'));
        list.append(select);
      }
      detail.id = 'extensionDetail';
      if (open) {
        const back = button(t('返回目录','Back to catalog'),'extension-back',() => {
          feedback(m,'');selection.detail = false;draw('selected');
        });
        back.prepend(CognixIcon('chevron-left'));
        const title = element('h3','',choice.name);title.tabIndex = -1;title.id = 'extensionDetailTitle';
        detail.setAttribute('aria-labelledby',title.id);
        const heading = element('div','extension-detail-heading'), copy = element('div','');
        const kind = element('p','extension-kind',presets ? kindName('preset') : kindName(choice.kind));
        const headingLine = element('div','extension-title-line');headingLine.append(title);
        if (!presets) headingLine.append(stateBadge(itemState(choice,selection.connections.has(choice.id))));
        copy.append(kind,headingLine);heading.append(extensionIcon(presets ? 'preset' : choice.kind),copy);
        detail.append(back,heading);
        if (choice.description) detail.append(note(choice.description));
        if (presets) presetDetail(m,detail,choice);else itemDetail(m,detail,choice);
      } else catalog.insertBefore(m.status,list);
      if (list.getClientRects().length) list.scrollTop = listPosition;
      if (moveFocus === 'detail' && open) detail.querySelector('h3').focus();
      else if (moveFocus === 'search') query.focus();
      else if (moveFocus) (list.querySelector('[aria-current=true]') || query).focus();
    }
    query.oninput = () => {selection.query = query.value;selection.scroll = 0;selection.detail = false;draw();};
    draw(focus);
    if (!presets) watchAuthorization(m,data);
  }
  function watchAuthorization(m,data) {
    clearTimeout(m.authTimer);
    const pending = rows => rows.filter(row => row.actions?.includes('cancelAuth')).map(row => row.id).sort().join('|');
    const before = pending(data.items);
    if (!before) return;
    const current = () => live(m) && m.mode === 'items' && !m.busy && !m.editing && m.data === data;
    m.authTimer = setTimeout(async () => {
      if (!current()) return;
      try {
        const next = await service().list(catalogContext(m));
        if (!current()) return;
        if (pending(next.items) === before) watchAuthorization(m,data);
        else {
          display(m,next,m.view.contains(document.activeElement) ? 'detail' : '');
          feedback(m,t('授权状态已更新。','Authorization status updated.'));
        }
      } catch (error) {if (current()) feedback(m,errorMessage(error),'error');}
    },2500);
  }
  function fact(dl,label,value) {
    if (value) dl.append(element('dt','',label),element('dd','',value));
  }
  function canInsert(row) {
    return row.enabled !== false && !row.ambiguous && row.insertText && !row.actions?.includes('acknowledge');
  }
  function itemDetail(m,detail,row) {
    const controls = actions(), operations = m.data.manageable === false ? [] : row.actions || [];
    const operationBox = element('div','extension-operation');
    operationBox.append(controls,m.status);
    detail.append(operationBox);
    const connectionHint = m.selection.connections.get(row.id);
    const state = itemState(row,connectionHint);
    if (connectionHint?.length || state[0] === 'attention' || operations.includes('cancelAuth')) {
      const hint = element('div','extension-state-note'), messages = element('div','');
      messages.append(...(connectionHint || [row.status]).filter(Boolean).map(message => note(catalogLabel(message))));
      hint.append(CognixIcon(state[0] === 'working' ? 'history' : 'alert'),messages);
      detail.append(hint);
    }
    const facts = element('dl','extension-facts');
    fact(facts,t('所属智能体','Agent'),provider(m.picker.value).name);
    fact(facts,t('来源','Source'),row.source);
    fact(facts,t('生效范围','Scope'),scopeLabel(row));
    if (registrations[row.registration]) fact(facts,t('安装与配置','Installation and configuration'),t(...registrations[row.registration]));
    if (discoveries[row.discovery]) fact(facts,t('发现状态','Discovery'),t(...discoveries[row.discovery]));
    fact(facts,t('输入框 /','Composer /'),usage(row,m.data,m.picker.value === m.chat.harness));
    fact(facts,t('状态','Status'),catalogLabel(row.status));
    permissionFact(facts,row.permissions);
    if (canInsert(row)) fact(facts,t('插入到草稿的内容','Draft insertion'),row.insertText);
    if (facts.children.length) detail.append(facts);

    if (m.picker.value === 'qwen' && row.kind === 'agent' && row.scope === 'workspace' && m.data.qwenSettings) {
      const settings = element('details','extension-prompt-preview');
      settings.append(element('summary','',t('Qwen 委派权限','Qwen delegation permissions')),
        note(t('若非交互委派被拒，可在当前连接的 settings.json 中将 tools.approvalMode 设为 default（Ask Permissions），并在 permissions.allow 中仅添加需要的助手。更严格的 CLI 策略仍然生效。',
          'If non-interactive delegation is denied, set tools.approvalMode to default (Ask Permissions) in this connection’s settings.json. Add only the assistants you need to permissions.allow. Stricter CLI policies still apply.')),
        element('pre','extension-preview',m.data.qwenSettings+'\n\npermissions.allow → Agent('+row.name+')'));
      detail.append(settings);
    }
    if (m.picker.value === 'codex' && operations.includes('reconnect')) {
      detail.append(note(t('重新连接时，Codex 会探测当前配置中所有启用的 MCP 服务。本地程序会被启动。',
        'Reconnecting probes all enabled MCP servers in this Codex configuration and starts any local server programs.')));
    }
    if (row.kind === 'agent' && m.picker.value !== m.chat.harness && canInsert(row)) {
      detail.append(note(t('在使用此智能体的对话中打开目录，即可把助手加入该对话的草稿。',
        'Open the catalog from a chat using this agent to draft a task for the assistant.')));
    }
    if (row.promptPreview) {
      const preview = element('details','extension-prompt-preview');
      preview.append(element('summary','',t('预览助手指令','Preview assistant instructions')),element('pre','extension-preview',row.promptPreview));
      detail.append(preview);
    }

    const primary = ['acknowledge','install','enable','cancelAuth'].find(verb => operations.includes(verb)) ||
      (state[0] === 'attention' && operations.includes('authorize') ? 'authorize' :
        row.kind === 'mcp' && operations.includes('reconnect') ? 'reconnect' : '');
    if (canInsert(row) && m.data.available && m.data.manageable !== false && m.picker.value === m.chat.harness &&
        selected()?.id === m.chat.id && window.CognixPrivacy?.settings.historyEnabled !== false) {
      controls.append(action(row.kind === 'agent' ? t('将任务交给此助手','Draft a task for this assistant') : t('在当前对话中使用','Use in this chat'),async () => {
        const route = routeKey(m.chat);
        try {
          const text = await insertion(row,catalogContext(m),m.data.scopeKey);
          if (!live(m) || selected()?.id !== m.chat.id || route !== routeKey(m.chat) || m.picker.value !== m.chat.harness ||
              window.CognixPrivacy?.settings.historyEnabled === false) return;
          closeModal();
          const input = $('prompt'), end = input.value.length;
          if (row.kind === 'agent') {applyAssistant(m.chat,assistantRef(row,m.chat,m.data.scopeKey,text),input.value);return;}
          input.setRangeText((end && !/\s$/.test(input.value) ? ' ' : '') + text + ' ',end,end,'end');
          input.dispatchEvent(new Event('input'));input.focus();
        } catch (error) {if (live(m)) feedback(m,errorMessage(error),'error');}
      },primary ? '' : 'primary'));
    }
    for (const verb of operations) {
      if (row.kind === 'agent' && verb === 'acknowledge' && row.definition) {
        controls.prepend(action(t('确认此版本','Review and approve'),() => reviewAssistant(m,row),'primary'));
        continue;
      }
      if (row.kind === 'agent' && verb === 'edit' && row.definition) {
        controls.append(action(t('编辑助手','Edit assistant'),() => assistantForm(m,row)));
        continue;
      }
      if (!verbs[verb]) continue;
      const style = verb === primary ? 'primary' : verb === 'remove' ? 'danger' : '';
      const control = action(t(...verbs[verb]),() => {
        const apply = trigger => mutate(m,async () => {
          const result = await change(m,{type:verb,id:row.id,
            ...(row.kind === 'agent' && {kind:'agent',revision:row.revision})});
          if (row.kind === 'plugin' && ['install','update'].includes(verb)) {
            const needed = (result.notices || []).filter(value => value.startsWith('此插件还需要连接账号 · '));
            if (needed.length) m.selection.connections.set(row.id,needed);
          }
          return result;
        },{verb,trigger});
        if (['remove','install','update','logout'].includes(verb)) {
          const explanation = verb === 'logout' ? t('官方 CLI 将清除本机凭据。服务端授权可在服务商的账号设置中撤回。',
            'The CLI will clear local credentials. Use the provider’s account settings to revoke the server-side grant.') :
            verb === 'remove' ? t('将从当前智能体配置中移除此项。','Remove this item from the selected agent configuration.') :
            t('官方 CLI 会从下方来源加载此项，权限取决于扩展内容。','The CLI will load this item from the listed source with the permissions its contents require.');
          confirmItem(m,operationBox,controls,control,row,verb,explanation,apply);
        } else void apply(control);
      },style);
      if (verb === primary) controls.prepend(control);else controls.append(control);
    }
    if (!controls.children.length) controls.hidden = true;
  }
  function permissionFact(facts,permissions,label = t('权限与访问范围','Permissions and access')) {
    if (!permissions?.length) return;
    const list = element('ul','extension-permissions');
    list.append(...permissions.map(permission => element('li','',catalogLabel(permission))));
    const body = element('dd','');body.append(list);
    facts.append(element('dt','',label),body);
  }
  function confirmItem(m,operationBox,controls,origin,row,verb,explanation,apply) {
    m.editing = true;feedback(m,'');controls.hidden = true;
    const confirm = element('div','extension-confirm');
    const title = element('h4','',t(...verbs[verb])+' · '+row.name);
    const facts = element('dl','extension-facts');
    fact(facts,t('来源','Source'),row.source);
    permissionFact(facts,row.permissions);
    const cancel = action(t('取消','Cancel'),() => {
      m.editing = false;feedback(m,'');confirm.remove();controls.hidden = false;
      applyItemState(m,itemState(row,m.selection.connections.has(row.id)));
      origin.focus();
    });
    const submit = action(t(...verbs[verb]),() => apply(submit),'primary');
    confirm.append(title,note(explanation));
    if (facts.children.length) {
      const review = element('div','extension-confirm-review');
      review.tabIndex = 0;review.setAttribute('role','region');
      review.setAttribute('aria-label',t('来源与权限','Source and permissions'));
      review.append(facts);confirm.append(review);
    }
    confirm.append(actions(cancel,submit));
    operationBox.prepend(confirm);
    cancel.focus();
  }
  function applyItemState(m,[state,label]) {
    for (const badge of m.view.querySelectorAll('.extension-detail-heading .extension-badge, .extension-item[aria-current=true] .extension-badge')) {
      badge.dataset.state = state;badge.textContent = label;
    }
  }
  function reviewAssistant(m,row) {
    m.editing = true;
    const definition = row.definition;
    const facts = element('dl','extension-facts');
    fact(facts,t('当前模型连接','Model connection'),catalogLabel(m.data.scope));
    fact(facts,t('工作目录','Working folder'),m.data.workspace);
    fact(facts,t('助手名称','Assistant name'),definition.name);
    fact(facts,t('来源','Source'),row.source);
    fact(facts,t('适用任务说明','When to delegate'),definition.description);
    permissionFact(facts,row.permissions,t('工具权限','Tool access'));
    const cancel = cancelEdit(m), approve = action(t('确认并允许此版本','Approve this version'),() =>
      mutate(m,() => change(m,{type:'acknowledge',kind:'agent',id:row.id,revision:row.revision})),'primary');
    m.view.replaceChildren(element('h3','',t('确认 Gemini 助手版本','Review Gemini assistant version')),
      note(t('确认后，Gemini 可在当前连接和工作区加载这个版本。修改声明后需要重新确认。',
        'Approving allows Gemini to load this version for the current connection and workspace. Changes to the declaration require a new review.')),
      m.status,facts,element('h4','',t('完整助手指令','Full assistant instructions')),
      element('pre','extension-preview',definition.prompt),actions(cancel,approve));
    cancel.focus();
  }
  function presetDetail(m,detail,preset) {
    const controls = actions(action(t('从预设开始对话','Start chat from preset'),async () => {
      try {
        const current = await latestPreset(preset);
        if (!live(m)) return;
        closeModal();await window.CognixNavigation.startPreset(current);
      } catch (error) {if (live(m)) feedback(m,errorMessage(error),'error');}
    },'primary'));
    if (!preset.builtin) controls.append(action(t('编辑','Edit'),() => presetForm(m,preset)),
      action(t('移除','Remove'),() => confirmAction(m,preset.name,
        t('将移除本机保存的预设。','Remove this saved preset from this device.'),t('移除','Remove'),
        () => mutate(m,() => service().removePreset({id:preset.id,revision:preset.revision}))), 'danger'));
    controls.append(action(t('分享助手预设','Share assistant preset'),()=>{
      closeModal();window.CognixCollaboration.share({kind:'preset',id:preset.id});
    }));
    detail.append(controls,m.status,element('h4','',t('发送前预览','Prompt preview')),element('pre','extension-preview',preset.prompt));
  }
  function cancelEdit(m) {return action(t('返回目录','Back to catalog'),() => load(m));}
  function confirmAction(m,title,description,verb,confirm,row) {
    m.editing = true;
    m.view.replaceChildren(element('h3','',title),note(description),m.status);
    if (row) {
      const facts = element('dl','extension-facts');
      fact(facts,t('来源','Source'),row.source);permissionFact(facts,row.permissions);
      m.view.append(facts);
    }
    const cancel = cancelEdit(m);m.view.append(actions(cancel,action(verb,confirm,'primary')));cancel.focus();
  }
  async function mutate(m,change,{verb,trigger = document.activeElement} = {}) {
    if (m.busy) return;
    const originalLabel = trigger?.textContent;
    const pending = verb === 'install' ? t('正在安装…','Installing…') :
      verb === 'authorize' ? t('正在启动授权…','Starting authorization…') :
      verb === 'reconnect' ? t('正在检查连接…','Checking connection…') : t('正在应用更改…','Applying changes…');
    if (verb) {trigger.textContent = pending;trigger.dataset.pending = 'true';}
    if (verb === 'install') applyItemState(m,['working',t('安装中','Installing')]);
    setBusy(m,true);feedback(m,verb === 'install' ? t('正在等待官方 CLI 的安装结果。','Waiting for the CLI to finish installation.') : pending,'working');
    try {
      const next = await change();
      suggestionsCache = null;
      if (!live(m)) return;
      setBusy(m,false);display(m,next,'detail');
      feedback(m,t('已重新读取当前状态。','Current state reloaded.'),'success');
    } catch (error) {
      if (live(m)) {
        setBusy(m,false);
        if (verb === 'install') applyItemState(m,['error',t('安装失败','Installation failed')]);
        if (verb) {
          delete trigger.dataset.pending;
          trigger.textContent = verb === 'install' ? t('重试安装','Retry installation') : originalLabel;
        }
        feedback(m,errorMessage(error),'error');
        if (trigger?.isConnected) trigger.focus();
      }
    }
    finally {if (live(m)) setBusy(m,false);}
  }
  function presetForm(m,row) {
    m.editing = true;const form = element('form','extension-form');
    const name = textInput('presetName'), summary = textInput('presetDescription'), prompt = textInput('presetPrompt',true);
    name.required = prompt.required = true;prompt.rows = 7;
    name.value = row?.name || '';summary.value = row?.description || '';prompt.value = row?.prompt || '';
    const submit = action(t('保存预设','Save preset'),() => {},'primary');submit.type = 'submit';
    form.append(element('h3','',row ? t('编辑预设','Edit preset') : t('新建预设','New preset')),
      field(t('预设名称','Preset name'),name),field(t('说明（可选）','Description (optional)'),summary),
      field(t('起始提示词','Starting prompt'),prompt),actions(cancelEdit(m),submit));
    form.onsubmit = event => {
      event.preventDefault();
      const draft = {harness:m.picker.value,name:name.value.trim(),description:summary.value.trim(),prompt:prompt.value.trim()};
      if (row) Object.assign(draft,{id:row.id,revision:row.revision});
      void mutate(m,async () => {
        const result = await service().savePreset(draft);
        const saved = row || result.find(item => item.harness === draft.harness && item.name === draft.name && item.prompt === draft.prompt);
        if (saved) showCreated(m,saved);
        return result;
      });
    };
    showForm(m,form);name.focus();
  }
  function showCreated(m,row) {
    const filter = categories.find(category => category[0] === m.selection.category)?.[3];
    if (filter && !filter.includes(row.kind)) m.selection.category = 'all';
    const needle = m.selection.query.trim().toLocaleLowerCase();
    if (needle && ![row.name,row.description,row.source,kindName(row.kind)].some(text => text?.toLocaleLowerCase().includes(needle)))
      m.selection.query = '';
    m.selection.id = row.id;m.selection.detail = true;
  }
  function showForm(m,form) {
    feedback(m,'');
    form.firstChild.after(m.status);m.view.replaceChildren(form);
  }
  function assistantForm(m,row) {
    m.editing = true;
    const gemini = m.picker.value === 'gemini', old = row?.definition;
    const form = element('form','extension-form'), name = textInput('nativeAssistantName');
    const description = textInput('nativeAssistantDescription',true), prompt = textInput('nativeAssistantPrompt',true);
    const toolMode = element('select','modal-input'), tools = textInput('nativeAssistantTools',true);
    toolMode.id = 'nativeAssistantToolMode';
    name.required = description.required = prompt.required = true;
    name.maxLength = gemini ? 160 : 50;name.readOnly = Boolean(row);
    name.pattern = gemini ? '[a-z0-9_\\-]+' : '[\\p{L}\\p{N}][\\p{L}\\p{N}_\\-]*[\\p{L}\\p{N}]';
    name.placeholder = gemini ? 'project_guide' : 'project-guide';
    name.title = gemini ? t('使用不超过 160 个小写字母、数字、短横线或下划线。','Use up to 160 lowercase letters, digits, hyphens or underscores.') :
      t('使用 2 至 50 个字母、数字、短横线或下划线，以字母或数字开头和结尾。','Use 2–50 letters, digits, hyphens or underscores. Start and end with a letter or digit.');
    description.maxLength = 1600;prompt.maxLength = 32000;prompt.minLength = gemini ? 1 : 10;
    prompt.rows = 7;description.rows = 2;
    name.value = old?.name || '';description.value = old?.description || '';prompt.value = old?.prompt || '';
    toolMode.add(new Option(t('列出允许的工具','List allowed tools'),'list'));
    toolMode.add(new Option(t('继承 CLI 的可用工具','Inherit available CLI tools'),'inherit'));
    if (gemini) toolMode.add(new Option(t('不授予额外工具','No additional tools'),'none'));
    toolMode.value = !row ? 'list' : old.tools?.length ? 'list' : gemini && Array.isArray(old.tools) ? 'none' : 'inherit';
    tools.value = old?.tools?.join('\n') || '';
    tools.placeholder = 'read_file';
    const toolsField = field(t('原生工具名（每行一个）','Native tool names (one per line)'),tools);
    const toolHint = note('');
    function mode() {
      const listed = toolMode.value === 'list';toolsField.hidden = !listed;tools.required = listed;tools.disabled = !listed;
      toolHint.textContent = listed ? t('实际可用的工具还取决于 CLI 的工作区信任、模型连接和审批策略。','Available tools also depend on CLI workspace trust, model connection and approvals.') :
        toolMode.value === 'inherit' ? t('子助手将使用父会话允许的工具。','The assistant inherits the parent session’s allowed tools.') :
        t('Gemini 将收到空工具列表。CLI 自身用于结束任务的工具仍可出现。','Gemini receives an empty tool list. Its own task completion tool can still appear.');
    }
    toolMode.onchange = mode;mode();
    const submit = action(t('保存助手','Save assistant'),() => {},'primary');submit.type = 'submit';
    const target = row?.source || (gemini ? '.gemini/agents/' : '.qwen/agents/');
    form.append(element('h3','',row ? t('编辑工作区助手','Edit workspace assistant') : t('新建工作区助手','New workspace assistant')),
      note(t('工作目录','Working folder')+' · '+m.data.workspace),
      note(t('工作区声明','Workspace declaration')+' · '+target),
      field(t('助手名称','Assistant name'),name),field(t('适用任务说明','When to delegate'),description),
      field(t('助手指令','Assistant instructions'),prompt),field(t('工具权限','Tool access'),toolMode),
      toolsField,toolHint,actions(cancelEdit(m),submit));
    form.onsubmit = event => {
      event.preventDefault();
      const allow = toolMode.value === 'inherit' ? null : toolMode.value === 'none' ? [] : tools.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      if (toolMode.value === 'list' && !allow.length) {feedback(m,t('请填写工具名，或选择其他权限方式。','Enter a tool name or choose a different access mode.'),'error');tools.focus();return;}
      const op = {type:row ? 'edit' : 'add',kind:'agent',name:name.value.trim(),description:description.value.trim(),
        prompt:prompt.value.trim(),tools:allow,...(row && {id:row.id,revision:row.revision})};
      void mutate(m,async () => {
        const result = await change(m,op);
        const saved = result.items.find(item => item.kind === 'agent' && item.scope === 'workspace' && item.name === op.name);
        if (saved) showCreated(m,saved);
        return result;
      });
    };
    showForm(m,form);(row ? description : name).focus();
  }
  function addForm(m) {
    m.editing = true;
    const form = element('form','extension-form'), kind = element('select','modal-input'), fields = pane();
    kind.id = 'extensionKind';
    for (const type of m.data.addKinds.filter(type => type !== 'agent')) kind.add(new Option(kindName(type),type));
    const name = textInput('extensionName'), transport = element('select','modal-input'), command = textInput('extensionCommand');
    const args = textInput('extensionArgs',true), url = textInput('extensionUrl'), source = textInput('extensionSource');
    transport.id = 'extensionTransport';source.readOnly = true;
    transport.add(new Option(t('本机程序（stdio）','Local program (stdio)'),'stdio'));
    transport.add(new Option(t('HTTP 服务','HTTP server'),'http'));
    url.type = 'url';name.required = command.required = url.required = true;
    const browse = action(t('选择目录…','Choose folder…'),async () => {
      try {const path = await service().chooseSource();if (path && live(m)) source.value = path;}
      catch (error) {if (live(m)) feedback(m,errorMessage(error),'error');}
    });
    function renderFields() {
      fields.replaceChildren();
      if (kind.value === 'mcp') {
        fields.append(field(t('服务名称','Server name'),name),field(t('传输方式','Transport'),transport));
        if (transport.value === 'stdio') fields.append(field(t('程序绝对路径','Absolute executable path'),command),
          field(t('启动参数（每行一个）','Arguments (one per line)'),args),
          note(t('连接时，CLI 将以当前用户身份运行这个程序。','On connection, the CLI runs this program as the current user.')));
        else fields.append(field(t('服务地址','Server URL'),url),
          note(t('调用工具时，所选 CLI 会将工具参数发送到这个端点。','When a tool runs, the selected CLI sends its arguments to this endpoint.')));
      } else fields.append(field(t('本机来源目录','Local source folder'),source),browse,
        note(t('请检查来源目录中的清单、脚本和权限。','Review the manifests, scripts and permissions in the source folder.')));
    }
    kind.onchange = transport.onchange = renderFields;
    const submit = action(t('添加到智能体','Add to agent'),() => {},'primary');submit.type = 'submit';
    form.append(element('h3','',t('添加扩展','Add extension')),field(t('类型','Type'),kind),fields,actions(cancelEdit(m),submit));
    form.onsubmit = event => {
      event.preventDefault();
      let op = {type:'add',kind:kind.value};
      if (kind.value === 'mcp') {
        Object.assign(op,{name:name.value.trim(),transport:transport.value});
        if (transport.value === 'stdio') Object.assign(op,{command:command.value.trim(),args:args.value.split(/\r?\n/).filter(Boolean)});
        else op.url = url.value.trim();
      } else {
        if (!source.value) {feedback(m,t('请选择来源目录。','Choose a source folder.'),'error');browse.focus();return;}
        op.path = source.value;
      }
      void mutate(m,async () => {
        const result = await change(m,op);
        const added = result.items.find(item => item.kind === op.kind && (item.name === op.name || item.source === op.path));
        if (added) showCreated(m,added);
        return result;
      });
    };
    renderFields();showForm(m,form);kind.focus();
  }
  async function latestPreset(row) {
    const fresh = (await service().presets()).find(preset => preset.id === row.id);
    if (!fresh || fresh.revision !== row.revision) throw new Error(t('预设已更改或移除，请刷新后重选。','This preset changed or was removed. Refresh and choose it again.'));
    return localPreset(fresh);
  }
  async function insertion(row,ctx,scopeKey) {
    const latest = await service().list(ctx);
    if (latest.scopeKey !== scopeKey) throw new Error(t('扩展配置范围已变化，请刷新后重试。'));
    const active = latest.items.find(item => item.id === row.id && canInsert(item));
    if (row.kind === 'agent' && (!active || active.revision !== row.revision)) {
      throw new Error(t('助手已更改、停用或移除。请重新选择助手，或删除草稿开头的助手调用后发送。',
        'The assistant changed, was disabled or was removed. Select it again or remove its invocation from the start of the draft.'));
    }
    if (!latest.available || latest.manageable === false || !active)
      throw new Error(t('此工具或技能已停用或不可用。','This tool or skill is disabled or unavailable.'));
    return active.insertText;
  }
  function assistantRef(row,chat,scopeKey,text) {
    return {kind:'agent',id:row.id,revision:row.revision,harness:chat.harness,scopeKey,text};
  }
  function startsWithInvocation(text,ref) {
    return ref?.text && (text === ref.text || (text.startsWith(ref.text) && /\s/u.test(text[ref.text.length] || '')));
  }
  function applyAssistant(chat,ref,task) {
    if (window.CognixPrivacy?.settings.historyEnabled === false || selected() !== chat) return;
    const old = chat.draftAssistant;
    if (startsWithInvocation(task,old)) task = task.slice(old.text.length).trimStart();
    chat.draftAssistant = ref;
    const input = $('prompt');
    input.value = ref.text+' '+task;
    input.setSelectionRange(input.value.length,input.value.length);
    input.dispatchEvent(new Event('input'));hideMentions();input.focus();
  }
  function activeAssistant(chat,text,ref = chat.draftAssistant) {
    return startsWithInvocation(text,ref) ? ref : null;
  }
  async function validateAssistant(ref,chat) {
    if (ref.harness !== chat.harness) throw new Error(t('助手所属智能体已变化，请重新选择助手。','The selected agent changed. Choose the assistant again.'));
    await insertion(ref,context(chat),ref.scopeKey);
  }
  async function suggestions(chat,query) {
    const ctx = context(chat);
    const key = routeKey(chat);
    if (!suggestionsCache || suggestionsCache.key !== key || Date.now() - suggestionsCache.time > 10000) {
      const promise = save(true).then(saved => {
        if (!saved) throw new Error(t('请先保存当前草稿后重试。','Save the current draft and try again.'));
        // Local presets also work when native configuration needs repair.
        return Promise.all([service().list(ctx).catch(error => ({available:false,items:[],error:errorMessage(error)})),service().presets()]);
      });
      suggestionsCache = {key,time:Date.now(),promise};
      promise.catch(() => {if (suggestionsCache?.promise === promise) suggestionsCache = null;});
    }
    const [catalog,presets] = await suggestionsCache.promise, result = [];
    const agent = provider(ctx.harness).name;
    const project = projectFor(chat);
    const title = [agent,project?.name || t('无项目','No project')].join(' · ');
    const matches = row => [row.name,row.kind,row.description].filter(Boolean).some(text => text.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    for (const row of catalog.items) {
      if (!catalog.available || catalog.manageable === false || !canInsert(row) || !matches(row)) continue;
      result.push({label:kindName(row.kind)+' · '+row.name,kind:row.kind,group:title,
        detail:scopeLabel(row),description:usage(row,catalog,true),resolve:async () => {
        const text = await insertion(row,ctx,catalog.scopeKey);
        return {text,...(row.kind === 'agent' && {assistant:assistantRef(row,chat,catalog.scopeKey,text)})};
      }});
    }
    for (const preset of presets.map(localPreset)) {
      if (preset.harness === chat.harness && matches(preset)) result.push({label:t('预设 · ','Preset · ')+preset.name,kind:'preset',
        group:t('任务预设','Task presets'),detail:agent,description:t('从预设开始对话','Start a chat from the preset'),
        resolve:async () => ({preset:await latestPreset(preset)})});
    }
    const problem = catalog.error || ((!catalog.available || catalog.manageable === false) && catalog.notices?.[0]);
    if (!query || problem) result.push({label:t('管理扩展与预设…','Manage extensions and presets…'),kind:'manage',
      group:t('扩展目录','Extensions'),detail:agent,description:t('查看当前配置','View the current configuration'),
      issue:catalogLabel(problem),resolve:async () => ({open:true})});
    return result;
  }
  function changed(kind) {
    suggestionsCache = null;
    const m = manager;
    if (m && live(m) && !m.busy && kind === (m.mode === 'presets' ? 'presets' : 'extensions')) {
      if (m.editing) feedback(m,t('其他窗口已更改目录。返回目录可查看最新状态。','Another window changed the catalog. Return to the catalog to see the latest state.'));
      else void load(m);
    }
    if (!$('mentions').hidden && $('prompt') === document.activeElement) renderMentions();
  }
  document.addEventListener('cognix:language',() => {
    if (manager && live(manager) && !manager.editing && !manager.busy) open(manager);
  });
  return {open,changed,suggestions,routeKey,clearSuggestions:() => {suggestionsCache = null;},applyAssistant,activeAssistant,validateAssistant};
})();

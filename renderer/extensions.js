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
  const errorMessage = err => t(String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  const context = (chat,harness = chat.harness) => ({chatId:chat.id,harness});
  const pane = () => element('section','extension-pane');
  let manager, suggestionsCache;

  function catalogLabel(value) {
    if (!value || window.CognixI18n.language !== 'en') return value;
    return value.split(' · ').map(part => t(part)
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
      const instance = {root,chat,picker,tabs,view,status,mode:previous?.mode || 'items',id:previous?.id || '',sequence:0,editing:false,busy:false};
      manager = instance;
      for (const [mode,label] of [['items',t('扩展目录','Extensions')],['presets',t('任务预设','Task presets')]]) {
        const tab = button(label,'extension-tab',() => {instance.mode = mode;instance.id = '';load(instance);});
        tab.dataset.mode = mode;tabs.append(tab);
      }
      const refresh = action(t('刷新','Refresh'),() => load(instance));
      refresh.id = 'refreshExtensions';refresh.title = t('重新读取官方配置和预设','Read native configuration and presets again');
      const bar = element('div','extension-toolbar');
      bar.append(field(t('智能体','Agent'),picker),refresh);
      root.append(bar,tabs,status,view);body.append(root);
      picker.onchange = () => {instance.id = '';load(instance);};
      void load(instance);
    });
  }
  function live(m) {return manager === m && m.root.isConnected && $('modal').open;}
  function setBusy(m,busy) {
    m.busy = busy;
    m.picker.disabled = busy;m.tabs.inert = busy;
    m.root.querySelector('#refreshExtensions').disabled = busy;
    m.view.inert = busy;m.view.setAttribute('aria-busy',String(busy));
  }
  function catalogContext(m) {return context(m.chat,m.picker.value);}
  const change = (m,op) => service().change(catalogContext(m),{...op,scopeKey:m.data.scopeKey});
  async function load(m) {
    const seq = ++m.sequence;
    clearTimeout(m.authTimer);
    m.editing = false;
    for (const tab of m.tabs.children) tab.setAttribute('aria-pressed',String(tab.dataset.mode === m.mode));
    m.view.replaceChildren();m.status.textContent = t('正在读取…','Loading…');
    try {
      if (!await save(true)) throw new Error(t('请先保存当前草稿后重试。','Save the current draft and try again.'));
      const result = m.mode === 'presets' ? await service().presets() : await service().list(catalogContext(m));
      if (live(m) && seq === m.sequence) {m.status.textContent = '';display(m,result);}
    } catch (error) {if (live(m) && seq === m.sequence) m.status.textContent = errorMessage(error);}
  }
  function display(m,data) {
    m.editing = false;m.data = data;
    const presets = m.mode === 'presets';
    const rows = presets ? data.filter(row => row.harness === m.picker.value).map(localPreset) : data.items;
    m.view.replaceChildren();
    if (!presets) {
      const origin = element('p','extension-scope',[provider(m.picker.value).name,data.version,t(data.scope)].filter(Boolean).join(' · '));
      m.view.append(origin);
      for (const message of data.notices || []) m.view.append(note(catalogLabel(message)));
    }
    const tools = element('div','extension-tools');
    const query = element('input','modal-input');query.type = 'search';
    query.placeholder = query.ariaLabel = presets ? t('搜索预设','Search presets') : t('搜索扩展','Search extensions');
    tools.append(query);
    if (presets) tools.append(action(t('新建预设','New preset'),() => presetForm(m)));
    else if (data.available) {
      if (data.addKinds.includes('agent')) tools.append(action(t('新建工作区助手','New workspace assistant'),() => assistantForm(m)));
      if (data.addKinds.some(kind => kind !== 'agent')) tools.append(action(t('添加扩展','Add extension'),() => addForm(m)));
    }
    const layout = element('div','extension-layout');
    const list = element('div','extension-list'), detail = pane();detail.classList.add('extension-detail');
    layout.append(list,detail);m.view.append(tools,layout);
    function draw() {
      list.replaceChildren();detail.replaceChildren();
      const needle = query.value.trim().toLocaleLowerCase();
      const shown = rows.filter(row => [row.name,row.description,kindName(row.kind)].filter(Boolean).some(s => s.toLocaleLowerCase().includes(needle)));
      if (!shown.length) {
        detail.append(note(needle ? t('没有匹配项。','No matches.') : presets ? t('这个智能体还没有任务预设。','This agent has no task presets yet.') :
          t('当前配置未发现扩展。','No extensions found in this configuration.')));return;
      }
      const choice = shown.find(row => row.id === m.id) || shown[0];
      m.id = choice.id;
      for (const row of shown) {
        const select = button('','extension-item',() => {
          m.id = row.id;draw();list.querySelector('[aria-current=true]')?.focus({preventScroll:true});
        });
        const sub = presets ? (row.builtin ? t('内置预设','Built-in preset') : t('我的预设','My preset')) : kindName(row.kind);
        select.setAttribute('aria-current',String(row === choice));
        select.append(element('strong','',row.name),element('small','',sub));
        list.append(select);
      }
      detail.append(element('h3','',choice.name));
      if (choice.description) detail.append(note(choice.description));
      if (presets) presetDetail(m,detail,choice);else itemDetail(m,detail,choice);
    }
    query.oninput = draw;draw();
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
          display(m,next);
          m.status.textContent = t('授权状态已更新。','Authorization status updated.');
        }
      } catch (error) {if (current()) m.status.textContent = errorMessage(error);}
    },2500);
  }
  function fact(dl,label,value) {
    if (value) dl.append(element('dt','',label),element('dd','',value));
  }
  function canInsert(row) {
    return row.enabled !== false && row.insertText && !row.actions?.includes('acknowledge');
  }
  function itemDetail(m,detail,row) {
    const facts = element('dl','extension-facts');
    const awaitingReview = row.kind === 'agent' && row.acknowledged === false && row.status?.startsWith('当前连接尚未确认');
    const enabled = row.enabled === true ? t('已启用','Enabled') : row.enabled === false && !awaitingReview ? t('已停用','Disabled') : '';
    fact(facts,t('来源','Source'),row.source);
    if (row.kind === 'agent' && row.scope) fact(facts,t('生效范围','Scope'),row.scope === 'workspace' ?
      t('当前工作目录','Current working folder') : t('当前 CLI 用户配置','Current CLI user profile'));
    fact(facts,t('状态','Status'),Array.from(new Set([enabled,catalogLabel(row.status)].filter(Boolean))).join(' · '));
    if (row.permissions?.length) fact(facts,t('权限与访问范围','Permissions and access'),row.permissions.map(catalogLabel).join('\n'));
    if (m.picker.value === 'qwen' && row.kind === 'agent' && row.scope === 'workspace' && m.data.qwenSettings) {
      const settings = element('details','extension-prompt-preview');
      settings.append(element('summary','',t('Qwen 委派权限','Qwen delegation permissions')),
        note(t('若非交互委派被拒，可在当前连接的 settings.json 中将 tools.approvalMode 设为 default（Ask Permissions），并在 permissions.allow 中仅添加需要的助手。更严格的 CLI 策略仍然生效。',
          'If non-interactive delegation is denied, set tools.approvalMode to default (Ask Permissions) in this connection’s settings.json. Add only the assistants you need to permissions.allow. Stricter CLI policies still apply.')),
        element('pre','extension-preview',m.data.qwenSettings+'\n\npermissions.allow → Agent('+row.name+')'));
      detail.append(settings);
    }
    if (m.picker.value === 'codex' && row.actions.includes('reconnect')) {
      detail.append(note(t('重新连接时，Codex 会探测当前配置中所有启用的 MCP 服务。本地程序会被启动。',
        'Reconnecting probes all enabled MCP servers in this Codex configuration and starts any local server programs.')));
    }
    if (canInsert(row)) fact(facts,t('插入到草稿的内容','Draft insertion'),row.insertText);
    detail.append(facts);
    if (row.kind === 'agent' && m.picker.value !== m.chat.harness && canInsert(row)) {
      detail.append(note(t('在使用此智能体的对话中打开目录，即可把助手加入该对话的草稿。',
        'Open the catalog from a chat using this agent to draft a task for the assistant.')));
    }
    if (row.promptPreview) {
      const preview = element('details','extension-prompt-preview');
      preview.append(element('summary','',t('预览助手指令','Preview assistant instructions')),element('pre','extension-preview',row.promptPreview));
      detail.append(preview);
    }
    const controls = actions();
    if (canInsert(row) && m.data.available && m.picker.value === m.chat.harness &&
        selected()?.id === m.chat.id && window.CognixPrivacy?.settings.historyEnabled !== false) {
      controls.append(action(row.kind === 'agent' ? t('将任务交给此助手','Draft a task for this assistant') : t('在当前对话中使用','Use in this chat'),async () => {
        try {
          const text = await insertion(row,catalogContext(m),m.data.scopeKey);
          if (!live(m) || selected()?.id !== m.chat.id || window.CognixPrivacy?.settings.historyEnabled === false) return;
          closeModal();
          const input = $('prompt'), end = input.value.length;
          if (row.kind === 'agent') {applyAssistant(m.chat,assistantRef(row,m.chat,m.data.scopeKey,text),input.value);return;}
          input.setRangeText((end && !/\s$/.test(input.value) ? ' ' : '') + text + ' ',end,end,'end');
          input.dispatchEvent(new Event('input'));input.focus();
        } catch (error) {if (live(m)) m.status.textContent = errorMessage(error);}
      }));
    }
    for (const verb of row.actions || []) {
      if (row.kind === 'agent' && verb === 'acknowledge' && row.definition) {
        controls.append(action(t('确认此版本','Review and approve'),() => reviewAssistant(m,row),'primary'));
        continue;
      }
      if (row.kind === 'agent' && verb === 'edit' && row.definition) {
        controls.append(action(t('编辑助手','Edit assistant'),() => assistantForm(m,row)));
        continue;
      }
      if (!verbs[verb]) continue;
      controls.append(action(t(...verbs[verb]),() => {
        const apply = () => mutate(m,() => change(m,{type:verb,id:row.id,
          ...(row.kind === 'agent' && {kind:'agent',revision:row.revision})}));
        if (['remove','install','update','logout'].includes(verb)) {
          const explanation = verb === 'logout' ? t('官方 CLI 将清除本机凭据。服务端授权可在服务商的账号设置中撤回。',
            'The CLI will clear local credentials. Use the provider’s account settings to revoke the server-side grant.') :
            verb === 'remove' ? t('将从当前智能体配置中移除此项。','Remove this item from the selected agent configuration.') :
            t('官方 CLI 会从下方来源加载此项，权限取决于扩展内容。','The CLI will load this item from the listed source with the permissions its contents require.');
          confirmAction(m,row.name,explanation,
            t(...verbs[verb]),apply,row);
        } else void apply();
      },verb === 'remove' ? 'danger' : ''));
    }
    detail.append(controls);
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
    fact(facts,t('工具权限','Tool access'),(row.permissions || []).map(catalogLabel).join('\n'));
    const cancel = cancelEdit(m), approve = action(t('确认并允许此版本','Approve this version'),() =>
      mutate(m,() => change(m,{type:'acknowledge',kind:'agent',id:row.id,revision:row.revision})),'primary');
    m.view.replaceChildren(element('h3','',t('确认 Gemini 助手版本','Review Gemini assistant version')),
      note(t('确认后，Gemini 可在当前连接和工作区加载这个版本。修改声明后需要重新确认。',
        'Approving allows Gemini to load this version for the current connection and workspace. Changes to the declaration require a new review.')),
      facts,element('h4','',t('完整助手指令','Full assistant instructions')),
      element('pre','extension-preview',definition.prompt),actions(cancel,approve));
    cancel.focus();
  }
  function presetDetail(m,detail,preset) {
    detail.append(element('h4','',t('发送前预览','Prompt preview')),element('pre','extension-preview',preset.prompt));
    const controls = actions(action(t('从预设开始对话','Start chat from preset'),async () => {
      try {
        const current = await latestPreset(preset);
        if (!live(m)) return;
        closeModal();await window.CognixNavigation.startPreset(current);
      } catch (error) {if (live(m)) m.status.textContent = errorMessage(error);}
    },'primary'));
    if (!preset.builtin) controls.append(action(t('编辑','Edit'),() => presetForm(m,preset)),
      action(t('移除','Remove'),() => confirmAction(m,preset.name,
        t('将移除本机保存的预设。','Remove this saved preset from this device.'),t('移除','Remove'),
        () => mutate(m,() => service().removePreset({id:preset.id,revision:preset.revision}))), 'danger'));
    controls.append(action(t('分享助手预设','Share assistant preset'),()=>{
      closeModal();window.CognixCollaboration.share({kind:'preset',id:preset.id});
    }));
    detail.append(controls);
  }
  function cancelEdit(m) {return action(t('返回目录','Back to catalog'),() => load(m));}
  function confirmAction(m,title,description,verb,confirm,row) {
    m.editing = true;
    m.view.replaceChildren(element('h3','',title),note(description));
    if (row) {
      const facts = element('dl','extension-facts');
      fact(facts,t('来源','Source'),row.source);fact(facts,t('权限与访问范围','Permissions and access'),row.permissions?.map(catalogLabel).join('\n'));
      m.view.append(facts);
    }
    const cancel = cancelEdit(m);m.view.append(actions(cancel,action(verb,confirm,'primary')));cancel.focus();
  }
  async function mutate(m,change) {
    if (m.busy) return;
    setBusy(m,true);m.status.textContent = t('正在应用更改…','Applying changes…');
    try {
      const next = await change();
      suggestionsCache = null;
      if (!live(m)) return;
      setBusy(m,false);display(m,next);m.status.textContent = t('已重新读取当前状态。','Current state reloaded.');
      m.view.querySelector('[aria-current=true],input,button')?.focus();
    } catch (error) {if (live(m)) m.status.textContent = errorMessage(error);}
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
        if (saved) m.id = saved.id;
        return result;
      });
    };
    m.view.replaceChildren(form);name.focus();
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
      if (toolMode.value === 'list' && !allow.length) {m.status.textContent = t('请填写工具名，或选择其他权限方式。','Enter a tool name or choose a different access mode.');tools.focus();return;}
      const op = {type:row ? 'edit' : 'add',kind:'agent',name:name.value.trim(),description:description.value.trim(),
        prompt:prompt.value.trim(),tools:allow,...(row && {id:row.id,revision:row.revision})};
      void mutate(m,async () => {
        const result = await change(m,op);
        const saved = result.items.find(item => item.kind === 'agent' && item.scope === 'workspace' && item.name === op.name);
        if (saved) m.id = saved.id;
        return result;
      });
    };
    m.view.replaceChildren(form);(row ? description : name).focus();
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
      catch (error) {if (live(m)) m.status.textContent = errorMessage(error);}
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
        if (!source.value) {m.status.textContent = t('请选择来源目录。','Choose a source folder.');browse.focus();return;}
        op.path = source.value;
      }
      void mutate(m,async () => {
        const result = await change(m,op);
        const added = result.items.find(item => item.kind === op.kind && (item.name === op.name || item.source === op.path));
        if (added) m.id = added.id;
        return result;
      });
    };
    renderFields();m.view.replaceChildren(form);kind.focus();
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
    if (!latest.available || !active) throw new Error(t('此工具或技能已停用或不可用。','This tool or skill is disabled or unavailable.'));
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
    const key = JSON.stringify([ctx,chat.providerId,chat.providerRevision,chat.model,chat.cwd,chat.projectId]);
    if (!suggestionsCache || suggestionsCache.key !== key || Date.now() - suggestionsCache.time > 10000) {
      const promise = save(true).then(saved => {
        if (!saved) throw new Error(t('请先保存当前草稿后重试。','Save the current draft and try again.'));
        // Local presets also work when native configuration needs repair.
        return Promise.all([service().list(ctx).catch(() => ({available:false,items:[]})),service().presets()]);
      });
      suggestionsCache = {key,time:Date.now(),promise};
      promise.catch(() => {if (suggestionsCache?.promise === promise) suggestionsCache = null;});
    }
    const [catalog,presets] = await suggestionsCache.promise, result = [];
    const matches = row => [row.name,row.kind,row.description].filter(Boolean).some(text => text.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    for (const row of catalog.items) {
      if (!catalog.available || !canInsert(row) || !matches(row)) continue;
      result.push({label:kindName(row.kind)+' · '+row.name,kind:row.kind,resolve:async () => {
        const text = await insertion(row,ctx,catalog.scopeKey);
        return {text,...(row.kind === 'agent' && {assistant:assistantRef(row,chat,catalog.scopeKey,text)})};
      }});
    }
    for (const preset of presets.map(localPreset)) {
      if (preset.harness === chat.harness && matches(preset)) result.push({label:t('预设 · ','Preset · ')+preset.name,kind:'preset',
        resolve:async () => ({preset:await latestPreset(preset)})});
    }
    if (!query) result.push({label:t('管理扩展与预设…','Manage extensions and presets…'),kind:'manage',resolve:async () => ({open:true})});
    return result;
  }
  function changed(kind) {
    suggestionsCache = null;
    const m = manager;
    if (m && live(m) && !m.busy && kind === (m.mode === 'presets' ? 'presets' : 'extensions')) {
      if (m.editing) m.status.textContent = t('其他窗口已更改目录。返回目录可查看最新状态。','Another window changed the catalog. Return to the catalog to see the latest state.');
      else void load(m);
    }
    if (!$('mentions').hidden && $('prompt') === document.activeElement) renderMentions();
  }
  document.addEventListener('cognix:language',() => {
    if (manager && live(manager) && !manager.editing && !manager.busy) open(manager);
  });
  return {open,changed,suggestions,applyAssistant,activeAssistant,validateAssistant};
})();

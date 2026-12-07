'use strict';

const connectionCatalog = {providers:[], templates:[], protocols:[], compatibility:{}};
let latestCatalogRead;

function refreshProviderConnections() {
  if (!api?.providers) return;
  const read = Promise.all([api.providers.list(), api.providers.info()]).then(([rows,info]) => {
    if (latestCatalogRead !== read) return latestCatalogRead;
    Object.assign(connectionCatalog, info, {providers:rows});
  },error => {
    if (latestCatalogRead !== read) return latestCatalogRead;
    throw error;
  });
  latestCatalogRead = read;
  return read;
}

function compatibleConnections(harness) {
  const protocols = connectionCatalog.compatibility[harness] || [];
  return connectionCatalog.providers.filter(row => row.kind === 'chatgpt'
    ? harness === 'codex' : (row.harnesses ? row.harnesses.includes(harness) : protocols.includes(row.protocol)));
}

function chatConnection(id) {
  return connectionCatalog.providers.find(row => row.id === id);
}

function enabledModels(row) {
  return (row?.models || []).filter(model => model.enabled !== false);
}

function availableModelDefaults(choice) {
  return chatConnection(choice?.providerId)?.models.some(model => model.id === choice.model && model.enabled === false)
    ? {...choice,model:'',providerId:'',providerRevision:'',reasoningEffort:''} : choice;
}

function modelDetails(harness,id,model,native,row=chatConnection(id)) {
  const installed=availability.get(harness);
  const requested=model || (!id && native?.model) || '';
  const resolved=!id && !Object.hasOwn(native?.models || {},requested) && Object.hasOwn(native?.aliases || {},requested)
    ? native.aliases[requested] : requested;
  const info=id ? CognixModelCapabilities.withProviderReasoning(enabledModels(row).find(m=>m.id===resolved),row) :
    Object.hasOwn(native?.models || {},resolved) ? native.models[resolved] : undefined;
  const levels=resolved && (!id || info) ? CognixModelCapabilities.available(harness,info,row?.protocol,{
    model:resolved,version:installed?.version,baseUrl:row?.baseUrl,connected:Boolean(id),
  }) : [];
  const automatic=CognixModelCapabilities.automaticEffort(levels,resolved,info?.defaultReasoningEffort);
  return {row,info,levels,resolved,automatic};
}

function selectedEffort(preference,details) {
  return details.levels.includes(preference) ? preference : details.automatic || '';
}

function modelControls({context,nativeInput,requiresConnection=false} = {}) {
  const container=element('div','model-limits');
  const input=element('select','modal-input model-effort');
  input.id='model-effort-'+uid();
  const caption=element('label','model-effort-caption',uiText('思考强度','Reasoning effort'));
  caption.htmlFor=input.id;
  const status=element('span','model-effort-status');status.setAttribute('role','status');
  const field=element('div','model-effort-field');field.append(caption,input,status);
  const limits=element('p','modal-note');
  const alias=element('p','modal-note model-effort-alias');
  container.append(field,alias,limits);
  const captions={
    none:uiText('关闭','Off'),off:uiText('关闭','Off'),minimal:uiText('最低','Minimal'),
    low:uiText('低','Low'),medium:uiText('中','Medium'),high:uiText('高','High'),
    xhigh:uiText('极高','Extra high'),max:uiText('最高','Maximum'),
  };
  let target='',effort='',native,pending,refresh,locked=false;
  let current={model:'',resolved:'',levels:[],automatic:''};
  function reason(harness,id,model,row,info,installed,native,loading) {
    if (loading) return uiText('正在读取模型连接…','Loading model connections…');
    if (requiresConnection && !id) return uiText('请选择模型连接','Select a model connection');
    if (id && !row) return uiText('连接不可用','Connection unavailable');
    if (id && !model) return row.models.length ? uiText('请选择可用模型','Select an available model') :
      uiText('连接未加载模型目录','No model catalog loaded for this connection');
    if (!installed) return detectionError ? uiText('无法检测 CLI','Could not detect the CLI') : uiText('正在检测 CLI…','Detecting the CLI…');
    if (!installed.available) return uiText('CLI 不可用','CLI unavailable');
    if (!id && harness !== 'codex') return uiText('沿用 CLI 设置','Uses CLI settings');
    if (!CognixModelCapabilities.verifiedVersions[harness]?.includes(installed.version))
      return uiText('当前 CLI 版本无法在此调整','Adjusting effort is unavailable for this CLI version');
    if (!id && !native) return uiText('正在读取 CLI 模型设置…','Reading CLI model settings…');
    if (!id && native.status==='cli') return uiText('沿用 CLI 设置 · 自定义连接','Uses CLI settings · custom connection');
    if (!info && !id && (native.status==='unavailable' || !model)) return uiText('无法检测 CLI 模型档位','Could not detect CLI model levels');
    if (info?.reasoningAlternativeProtocol==='openai-chat') return uiText('百炼为此模型公布了 Chat Completions 档位。可在该协议的连接中使用。','Bailian documents effort levels for this model on Chat Completions. Use a connection with that protocol.');
    if (info?.reasoningLevels?.length) return uiText('当前 CLI 或协议不支持已声明的档位','The CLI or protocol does not support the declared levels');
    if (Array.isArray(info?.reasoningLevels)) return uiText('当前模型没有可调档位','This model has no adjustable levels');
    return uiText('模型未声明可用档位','The model has no declared reasoning levels');
  }
  function update(harness,id,model,preferred='',connection,loading=false) {
    const installed=availability.get(harness);
    if (!id && harness==='codex' && context && api?.codexModelSettings &&
        CognixModelCapabilities.verifiedVersions.codex.includes(installed?.version) && native===undefined) {
      native=null;
      const reading=api.codexModelSettings(context).catch(() => ({status:'unavailable'}));
      pending=reading;
      reading.then(value => {
        if (reading!==pending) return;
        native=value;
        if (container.isConnected) refresh?.();
      });
    }
    const nativeRoute=!id && harness==='codex' ? native : undefined;
    const {row,info,levels,resolved,automatic}=modelDetails(harness,id,model,nativeRoute,connection);
    const next=JSON.stringify([harness,id,row?.revision,model]);
    if (next!==target) effort=preferred;
    target=next;
    refresh=()=>update(harness,id,model,preferred,connection,loading);
    const defaultEffort=automatic || nativeRoute?.effort || info?.defaultReasoningEffort;
    const defaultLabel=automatic ? uiText('自动','Auto') : uiText('沿用智能体默认值','Harness default');
    const inherited=defaultEffort && captions[defaultEffort];
    const placeholder=uiText('沿用 CLI 默认模型','Use CLI default model');
    if (nativeInput) nativeInput.placeholder=nativeRoute?.model ? placeholder+' · '+nativeRoute.model : placeholder;
    if (levels.length || (installed && (id || harness!=='codex' || nativeRoute))) {
      if (!levels.includes(effort)) effort='';
    }
    input.replaceChildren(optionFor('',inherited ? defaultLabel+' · '+inherited : defaultLabel),...levels.map(x=>optionFor(x,captions[x])));
    input.value=levels.includes(effort) ? effort : '';
    input.hidden=!levels.length;
    input.disabled=input.hidden || locked;
    status.hidden=!input.hidden;
    status.textContent=status.hidden ? '' : [!id && inherited && defaultLabel+' · '+inherited,
      reason(harness,id,model || nativeRoute?.model,row,info,installed,nativeRoute,loading)].filter(Boolean).join(' · ');
    alias.textContent=!id && model && resolved!==model ? uiText('CLI 模型','CLI model')+' · '+resolved : '';
    alias.hidden=!alias.textContent;
    limits.textContent=[
      info?.maxInputTokens && uiText('输入上限','Input limit')+' '+info.maxInputTokens.toLocaleString(),
      info?.contextWindow && uiText('上下文窗口','Context window')+' '+info.contextWindow.toLocaleString(),
    ].filter(Boolean).join(' · ');
    limits.hidden=!limits.textContent;
    if (!limits.hidden) limits.textContent+=' (tokens)';
    current={model,resolved,levels,automatic};
  }
  input.onchange=()=>{effort=input.value;};
  container.addEventListener('cognix:harness-catalog',()=>{native=pending=undefined;refresh?.();});
  return {container,update,input,
    selection:() => ({model:input.value ? current.resolved : current.model,reasoningEffort:effort || ''}),
    runSelection() {
      const reasoningEffort=selectedEffort(effort,current);
      return {model:reasoningEffort ? current.resolved : current.model,reasoningEffort};
    },
    settled:() => pending,
    sameNativeModel(first,second) {
      const resolve=value => modelDetails('codex','',value,native).resolved;
      return Boolean(native && resolve(first) && resolve(first)===resolve(second));
    },
    lock(value) {locked=value;input.disabled=input.hidden || locked;}};
}

function connectionModelLabel(row, model) {
  return row?.models.find(item => item.id === model)?.name || model;
}

function providerError(error) {
  const message = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  return CognixI18n.errorMessage(message);
}

function optionFor(value, text) {
  const option = element('option', '', text);
  option.value = value;
  return option;
}

function providerField(text, control) {
  const label = element('label', 'connection-field');
  const caption = element('span', '', text);
  caption.id = 'connection-label-'+uid();
  control.setAttribute('aria-labelledby',caption.id);
  label.append(caption, control);
  return label;
}

function connectionPicker(harness, initialId, initialModel, onChange, expectedRevision) {
  const container = element('div','connection-picker');
  const source = element('select','modal-input');
  source.append(optionFor('',uiText('沿用 CLI 配置')));
  const available = compatibleConnections(harness);
  for (const item of available) source.append(optionFor(item.id,item.name || item.id));
  if (initialId && !available.some(item => item.id === initialId)) {
    const missing = optionFor(initialId,uiText('连接不可用 · ')+initialId);
    missing.disabled = true; source.append(missing);
  }
  source.value = initialId || '';
  const model = element('select','modal-input');
  const modelField = providerField(uiText('连接中的模型'), model);
  const selection = () => ({providerId:source.value,model:source.value ? model.value : '',
    providerRevision:available.find(row => row.id === source.value)?.revision || ''});
  function update() {
    const row = available.find(item => item.id === source.value);
    const candidates = enabledModels(row);
    model.replaceChildren();
    modelField.hidden = !source.value;
    for (const m of candidates) model.append(optionFor(m.id,m.name && m.name !== m.id ? m.name+' · '+m.id : m.id));
    const current = source.value === initialId && row?.models.find(item => item.id === initialModel);
    const stale = source.value === initialId && row && (current?.enabled === false ||
      (expectedRevision && (row.revision !== expectedRevision || !current)));
    if (stale) {
      const hint = current?.enabled === false
        ? uiText('当前模型已停用，请重新选择模型','The current model is disabled. Select a model again.')
        : uiText('连接或模型已更改，请重新选择模型','Connection or model changed. Select a model again.');
      const confirm = optionFor('',hint);
      confirm.disabled = true;model.prepend(confirm);model.value = '';
    } else if (current) model.value = initialModel;
    if (source.value && !model.length) {
      model.append(optionFor('',row?.models.length
        ? uiText('该供应商没有启用的模型','This provider has no enabled models')
        : uiText('请先在设置中连接账号或添加模型')));
    }
    onChange?.(selection());
  }
  container.append(providerField(uiText('模型连接'),source),modelField);
  source.onchange = update;
  model.onchange = () => onChange?.(selection());
  update();
  return {container,selection};
}

function openProviderSettings(back = showManager,selectedId = null,savedMessage = '',onUse) {
  CognixPreferences.open(null,{page:'providers',back,selectedId,savedMessage,onUse});
}

function renderProviderSettings(body,selectedId = null,savedMessage = '',context = {}) {
  const layout = element('div', 'connection-settings');
  layout.addEventListener('input',() => {layout.dataset.edited = '';},{once:true});
  const directory = element('div','connection-directory');
  const nav = element('nav', 'connection-nav');
  nav.setAttribute('aria-label', uiText('模型供应商','Model providers'));
  const editor = element('section', 'connection-editor');
  editor.setAttribute('aria-label',uiText('供应商配置','Provider configuration'));
  directory.append(element('h3','connection-directory-title',uiText('供应商','Providers')),nav);
  layout.append(directory,editor);
  body.replaceChildren(layout);
  editor.append(element('p','modal-note',uiText('正在读取供应商…','Loading providers…')));
  const init = async () => {
    try {
      await refreshProviderConnections();
      if (!layout.isConnected) return;
      const rows = connectionCatalog.providers.filter(row => row.kind !== 'chatgpt');
      const chatgpt = api?.chatgpt && {id:'chatgpt:signin',name:'ChatGPT'};
      const panels = new Map();
      let activeId;
      const select = (row,message = '') => {
        const id = row?.id || '';
        if (activeId === id) return;
        activeId = id;
        for (const item of nav.querySelectorAll('[data-id]')) {
          item.setAttribute('aria-current', String(item.dataset.id === id));
        }
        if (chatgpt && row === chatgpt) {
          editor.replaceChildren();
          CognixChatGPT.mount(editor,{
            onUse:context.onUse,
            accountId:selectedId,
          });
          return;
        }
        if (!panels.has(id)) {
          const panel = element('div','connection-panel');
          providerEditor(panel,row,async (savedId,notice) => {
            await refreshProviderConnections();
            if (selected()) render();
            if (layout.isConnected) renderProviderSettings(body,savedId,notice,context);
          },message);
          panels.set(id,panel);
        }
        editor.replaceChildren(panels.get(id));
      };
      for (const row of (chatgpt ? [chatgpt,...rows] : rows)) {
        const item = button('', 'connection-nav-item', () => select(row));
        const label = element('span','connection-nav-label');
        label.append(element('strong','',row.name || row.id));
        const method = row === chatgpt ? uiText('账号登录','Account sign-in') : 'API';
        label.append(element('small','',row !== chatgpt && row.name && row.name !== row.id ? method+' · '+row.id : method));
        item.append(CognixIcon(row === chatgpt ? 'assistant' : 'layers'),label);
        item.dataset.id = row.id;
        nav.append(item);
      }
      const add = button(uiText('＋ 添加供应商'),'connection-nav-item add',() => select(null));
      add.dataset.id = '';
      nav.append(add);
      const initial = selectedId === '' ? null : rows.find(row => row.id === selectedId) ||
        (selectedId?.startsWith('chatgpt:') ? chatgpt : rows[0] || chatgpt);
      select(initial,savedMessage);
      if (savedMessage && !layout.closest('[hidden]')) nav.querySelector('[aria-current=true]')?.focus();
    } catch (error) {
      if (layout.isConnected) editor.replaceChildren(element('p','form-error',providerError(error)),
        button(uiText('重试'),'dialog-btn',() => renderProviderSettings(body,selectedId,savedMessage,context)));
    }
  };
  void init();
}

function openProviderModel(model, anchor, persist, onSave, discovered, provider) {
  const sheet = element('dialog','connection-model-dialog');
  const form = element('form','connection-model-edit');
  const head = element('div','modal-head');
  const heading = element('h2','',uiText('模型配置','Model configuration'));
  heading.id = 'connection-model-title';
  sheet.setAttribute('aria-labelledby',heading.id);
  const close = () => sheet.close();
  const closeButton = iconButton('x',uiText('关闭'),'icon-btn',close);
  head.append(heading,closeButton);
  const content = element('div','connection-model-fields');
  const alias = element('input','modal-input');
  alias.value = model.name;
  alias.placeholder = model.id;
  const identity = element('input','modal-input'); identity.readOnly = true; identity.value = model.id;
  content.append(providerField(uiText('模型 ID'),identity),providerField(uiText('显示名称'),alias));

  const limits = element('div','connection-pair');
  const numbers = [
    ['contextWindow',uiText('上下文窗口（token）','Context window (tokens)')],
    ['maxInputTokens',uiText('最大输入 token 数','Maximum input tokens')],
  ].map(([key,label]) => {
    const field = element('input','modal-input');
    field.type = 'number'; field.min = '1'; field.step = '1'; field.max = String(Number.MAX_SAFE_INTEGER);
    field.placeholder = uiText('未知','Unknown'); field.value = model[key] || '';
    limits.append(providerField(label,field));
    return [key,field];
  });
  content.append(limits);
  const inputs = element('fieldset','connection-input-types');
  inputs.append(element('legend','',uiText('输入类型','Input types')));
  const choices = element('div','connection-input-choices');
  const capabilities = [
    ['imageInput',uiText('图片','Images')],['pdfInput',uiText('PDF 原件','Original PDF')],
  ].map(([key,label]) => {
    const field = element('input'); field.type = 'checkbox';
    field.checked = model[key] === true;
    field.indeterminate = typeof model[key] !== 'boolean';
    const choice = element('label');
    choice.append(field,document.createTextNode(label));
    choices.append(choice);
    return [key,field];
  });
  const hint = element('small','',uiText('横线表示未知','A dash means unknown'));
  hint.id = 'connection-input-hint';
  inputs.setAttribute('aria-describedby',hint.id);
  const reset = button(uiText('重置为未知','Reset to unknown'),'connection-input-reset',() => {
    for (const [,field] of capabilities) {
      field.checked = false;
      field.indeterminate = true;
    }
    updateInputHint();
    capabilities[0][1].focus();
  });
  function updateInputHint() {
    hint.hidden = capabilities.every(([,field]) => !field.indeterminate);
    reset.disabled = capabilities.every(([,field]) => field.indeterminate);
  }
  choices.addEventListener('change',updateInputHint);
  choices.append(hint,reset);
  inputs.append(choices);
  updateInputHint();
  content.append(inputs);

  const advanced = element('details','connection-model-advanced');
  advanced.append(element('summary','',uiText('推理强度','Reasoning effort')));
  const levels = element('fieldset','connection-levels');
  levels.setAttribute('aria-label',uiText('模型支持的推理强度','Supported reasoning levels'));
  const follow = element('input'); follow.type = 'checkbox';
  follow.checked = CognixModelCapabilities.followsCatalog(model);
  const directory = discovered || (follow.checked ? model : {});
  const effectiveModel = CognixModelCapabilities.withProviderReasoning(model,provider);
  const effectiveDirectory = CognixModelCapabilities.withProviderReasoning({id:model.id,...directory},provider);
  const source = element('label');
  source.append(follow,document.createTextNode(uiText('随供应商目录更新','Use provider catalog levels')));
  levels.append(source);
  const checkboxes = CognixModelCapabilities.levels.map(level => {
    const checkbox = element('input'); checkbox.type = 'checkbox'; checkbox.value = level;
    checkbox.checked = effectiveModel.reasoningLevels?.includes(level) || false;
    checkbox.onchange = () => {follow.checked = false;};
    const label = element('label');
    label.append(checkbox,document.createTextNode(level)); levels.append(label);
    return checkbox;
  });
  follow.onchange = () => {
    if (follow.checked) {
      for (const checkbox of checkboxes) checkbox.checked = effectiveDirectory.reasoningLevels?.includes(checkbox.value) || false;
    }
  };
  advanced.append(levels);
  content.append(advanced);
  const status = element('p','settings-feedback'); status.setAttribute('role','status');
  const actions = element('div','dialog-actions');
  const cancel = button(uiText('取消'),'dialog-btn',close);
  const save = element('button','dialog-btn primary',uiText('保存模型','Save model')); save.type = 'submit';
  actions.append(cancel,save);
  if (!persist) content.append(element('p','modal-note',uiText('新模型随供应商一起保存。','New models take effect when the provider is saved.')));
  content.append(status);
  form.append(head,content,actions); sheet.append(form); $('modal').append(sheet);

  let pending = false;
  sheet.addEventListener('cancel',event => {if (pending) event.preventDefault();});
  let returnTo = anchor;
  sheet.addEventListener('close',() => {
    sheet.remove();
    returnTo?.focus();
  },{once:true});
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending) return;
    const reasoningLevels=checkboxes.filter(field => field.checked).map(field => field.value);
    const next = {id:model.id,name:alias.value.trim()};
    if (!follow.checked || Array.isArray(directory.reasoningLevels)) {
      next.reasoningLevels=reasoningLevels;
      if (follow.checked) next.reasoningLevelsSource='catalog';
    }
    const defaultEffort=(follow.checked ? directory : model).defaultReasoningEffort;
    if (reasoningLevels.includes(defaultEffort)) next.defaultReasoningEffort=defaultEffort;
    for (const [key,field] of numbers) if (field.value) next[key] = field.valueAsNumber;
    for (const [key,field] of capabilities) if (!field.indeterminate) next[key] = field.checked;
    pending = closeButton.disabled = cancel.disabled = save.disabled = true;
    try {
      returnTo = onSave(persist ? await persist(next) : next);
      sheet.close();
    } catch (error) {
      status.dataset.state = 'error'; status.textContent = providerError(error);
      save.disabled = false; save.focus();
    } finally {pending = closeButton.disabled = cancel.disabled = save.disabled = false;}
  };
  sheet.showModal(); alias.focus();
}

function providerEditor(container, row, onSave, savedMessage) {
  const form = element('form','connection-form');
  container.replaceChildren(form);
  form.append(element('h3','',row ? row.name || row.id : uiText('添加供应商')));
  const status = element('p','connection-status settings-feedback');
  status.setAttribute('role','status');
  const report = (text,state = 'info') => {status.dataset.state = state; status.textContent = text;};
  const id = element('input','modal-input');
  id.value = row?.id || ''; id.required = true; id.readOnly = Boolean(row); id.placeholder = uiText('例如 aliyun-chat');
  const name = element('input','modal-input');
  name.value = row?.name || ''; name.placeholder = uiText('例如 阿里云 · Chat');
  const base = element('input','modal-input'); base.required = true; base.type = 'url';
  base.value = row?.baseUrl || ''; base.placeholder = 'https://gateway.example/v1';
  const protocol = element('select','modal-input');
  connectionCatalog.protocols.forEach(item => protocol.append(optionFor(item.id,item.name)));
  protocol.value = row?.protocol || 'openai-chat';
  const key = element('input','modal-input'); key.type = 'password'; key.autocomplete = 'new-password';
  key.placeholder = row?.hasKey ? uiText('已保存，留空保留') : uiText('API 密钥');
  const clear = element('input'); clear.type = 'checkbox';
  if (!row) {
    const preset = element('select','modal-input');
    preset.append(optionFor('', uiText('自定义模型 API')));
    connectionCatalog.templates.forEach(item => preset.append(optionFor(item.id,item.name)));
    form.append(providerField(uiText('供应商预设'),preset));
    preset.onchange = () => {
      const item = connectionCatalog.templates.find(entry => entry.id === preset.value);
      id.value = item?.id || ''; name.value = item?.name || ''; base.value = item?.baseUrl || '';
      protocol.value = item?.protocol || 'openai-chat';
      key.value = ''; entries.clear(); discovered = []; rebuildModels(); invalidateDirectory();
    };
  }
  const pair = element('div','connection-pair');
  pair.append(providerField(uiText('供应商 ID'), id), providerField(uiText('显示名称'), name));
  const preview = element('p','connection-preview');
  preview.id = 'provider-endpoint-'+uid();
  base.setAttribute('aria-describedby',preview.id);
  const supported = element('p','modal-note');
  form.append(pair, providerField(uiText('API 地址'),base), providerField(uiText('API 协议'),protocol), supported, preview, providerField(uiText('API 密钥'),key));
  if (row?.hasKey) {
    const erase = element('label','context-checkbox');
    erase.append(clear,document.createTextNode(uiText('清除已保存的密钥')));
    form.append(erase);
  }
  const entries = new Map((row?.models || []).map(model => [model.id,{...model}]));
  const savedModels = new Map((row?.models || []).map(model => [model.id,model]));
  async function persistModel(next) {
    const saved = await api.providers.updateModel(row.id,row.revision,savedModels.get(next.id),next);
    savedModels.set(saved.id,saved);
    const latest = chatConnection(row.id);
    if (latest?.revision === row.revision) {
      latest.models = latest.models.map(model => model.id === saved.id ? saved : model);
    }
    return saved;
  }
  let discovered = [], requestNumber = 0, previewNumber = 0;
  const results = element('div','connection-discovery');
  const included = element('div','connection-model-list');
  const find = button(uiText('获取可用模型'),'login-btn', discover);
  const heading = element('div','connection-heading');
  const modelTitle = element('h4','',uiText('模型目录'));
  const count = element('span','connection-model-count');
  const titleGroup = element('div','connection-title-group');
  titleGroup.append(modelTitle,count);
  heading.append(titleGroup, find);
  const manual = element('input','modal-input');
  manual.placeholder = uiText('输入模型 ID'); manual.setAttribute('aria-label',uiText('手动添加模型 ID')); manual.maxLength = 256;
  const add = button(uiText('添加模型'),'dialog-btn',() => {
    const value = manual.value.trim();
    if (!value || !manual.reportValidity()) return;
    if (entries.has(value)) {report(uiText('该模型已在目录中。'),'error'); return;}
    entries.set(value,{id:value,name:''}); manual.value = ''; rebuildModels(); updateResults();
    report(uiText('模型已加入，保存后生效。'));
  });
  manual.pattern = modelPattern;
  manual.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) {event.preventDefault(); add.click();}
  };
  const manualRow = element('div','connection-model-add');
  manualRow.append(manual,add);
  form.append(heading,results,included,manualRow);

  function draft() {
    return {id:id.value.trim(),name:name.value.trim(),baseUrl:base.value.trim(),protocol:protocol.value,
      apiKey:key.value,clearKey:clear.checked,models:[...entries.values()].map(model => ({...model,name:model.name.trim()}))};
  }
  async function updatePreview() {
    const version = ++previewNumber;
    const harnesses = providers.filter(p => connectionCatalog.compatibility[p.id]?.includes(protocol.value));
    supported.textContent = uiText('兼容的智能体：')+harnesses.map(p => p.name).join('、');
    preview.textContent = '';
    base.removeAttribute('aria-invalid');
    preview.removeAttribute('data-state');
    if (!base.value.trim()) return;
    try {
      const target = await api.providers.preview(base.value.trim(), protocol.value, entries.keys().next().value);
      if (version === previewNumber) {
        preview.textContent = uiText('请求地址　')+target.requestUrl;
        if (target.harnesses) supported.textContent = target.harnesses.length
          ? uiText('兼容的智能体：')+target.harnesses.map(id => provider(id).name).join('、')
          : uiText('当前支持的智能体无法使用此协议与版本路径。');
      }
    } catch (error) {
      if (version === previewNumber) {
        base.setAttribute('aria-invalid','true');
        preview.dataset.state = 'error';
        preview.textContent = providerError(error);
      }
    }
  }
  function invalidateDirectory() {
    requestNumber++; discovered = []; results.replaceChildren(); find.disabled = false; report('');
    void updatePreview();
  }
  for (const field of [base,protocol,key,clear]) field.addEventListener('input', invalidateDirectory);
  function rebuildModels() {
    included.replaceChildren();
    count.textContent = String(entries.size);
    for (const model of entries.values()) {
      const line = element('div','connection-model');
      line.classList.toggle('model-disabled',model.enabled === false);
      const details = element('div','connection-model-identity');
      if (model.name && model.name !== model.id) details.append(element('strong','',model.name));
      details.append(element('code','',model.id));
      const badges = element('div','connection-model-badges');
      if (model.contextWindow) {
        const compact = new Intl.NumberFormat('en',{notation:'compact',maximumFractionDigits:1}).format(model.contextWindow);
        const context = element('span','connection-model-badge',uiText('上下文','Context')+' '+compact);
        context.title = uiText('上下文窗口（token）','Context window (tokens)')+' '+model.contextWindow.toLocaleString();
        badges.append(context);
      }
      if (model.imageInput === true) badges.append(element('span','connection-model-badge',uiText('图像','Image')));
      if (model.pdfInput === true) badges.append(element('span','connection-model-badge','PDF'));
      const actions = element('div','connection-model-actions');
      const edit = iconButton('edit',uiText('编辑模型 {model}','Edit model {model}',{model:model.id}),'icon-btn connection-edit-model',() => {
        const latest = entries.get(model.id);
        const persist = savedModels.has(model.id) ? next => persistModel({...next,enabled:latest.enabled}) : null;
        const apply = updated => {
          entries.set(updated.id,updated); rebuildModels();
          report(persist ? uiText('模型已保存。','Model saved.') : uiText('模型已更新，保存供应商后生效。','Model updated. Save the provider to apply it.'),
            persist ? 'success' : 'info');
          return [...included.querySelectorAll('.connection-edit-model')]
            .find(candidate => candidate.dataset.modelId === model.id) || manual;
        };
        openProviderModel(latest,edit,persist,updated => apply({...updated,enabled:latest.enabled}),
          discovered.find(item=>item.id===model.id),{baseUrl:base.value.trim(),protocol:protocol.value});
      });
      edit.dataset.modelId = model.id;
      const remove = iconButton('trash',uiText('移除 {model}','Remove {model}',{model:model.id}),'icon-btn',() => {
        const index = [...included.children].indexOf(line);
        entries.delete(model.id); rebuildModels(); updateResults();
        const buttons = included.querySelectorAll('.connection-edit-model');
        (buttons[Math.min(index,buttons.length-1)] || manual).focus();
        report(uiText('模型已移出，保存供应商后生效。','Model removed. Save the provider to apply it.'));
      });
      const toggle = element('input','settings-switch');
      toggle.type = 'checkbox';
      toggle.setAttribute('role','switch');
      toggle.setAttribute('aria-label',uiText('启用模型 {model}','Enable model {model}',{model:model.id}));
      toggle.checked = model.enabled !== false;
      toggle.onchange = async () => {
        const enabled = toggle.checked;
        const previous = savedModels.get(model.id);
        toggle.disabled = edit.disabled = remove.disabled = saveButton.disabled = true;
        try {
          if (previous) await persistModel({...previous,enabled});
          const current = entries.get(model.id);
          if (current) current.enabled = enabled;
          line.classList.toggle('model-disabled',!enabled);
          if (previous && selected()) render();
          report(previous ? (enabled ? uiText('模型已启用。','Model enabled.') : uiText('模型已停用。','Model disabled.')) :
            uiText('保存供应商后应用模型状态。','Save the provider to apply this model status.'),previous ? 'success' : 'info');
        } catch (error) {
          toggle.checked = !enabled;
          report(providerError(error),'error');
        } finally {
          toggle.disabled = edit.disabled = remove.disabled = saveButton.disabled = false;
          if (toggle.isConnected && document.activeElement === document.body) toggle.focus();
        }
      };
      actions.append(edit,remove,toggle);
      line.append(details,badges,actions); included.append(line);
    }
    if (!entries.size) included.append(element('p','modal-note',uiText('尚未选择模型。可以获取供应商目录，或手动输入模型 ID。')));
    void updatePreview();
  }
  const search = element('input','modal-input');
  search.type = 'search'; search.placeholder = uiText('搜索供应商模型'); search.setAttribute('aria-label',search.placeholder);
  const choices = element('div','connection-checks');
  function updateResults() {
    if (!discovered.length) {results.replaceChildren();return;}
    if (!results.contains(search)) results.replaceChildren(search,choices);
    const term = search.value.trim().toLowerCase();
    const matches = discovered.filter(item => (item.id+' '+item.name).toLowerCase().includes(term));
    choices.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (const item of matches) {
      const input = element('input'); input.type = 'checkbox'; input.checked = entries.has(item.id);
      const label = element('label');
      label.append(input,document.createTextNode(item.name && item.name !== item.id ? item.name+' · '+item.id : item.id));
      input.onchange = () => {
        if (input.checked) entries.set(item.id,CognixModelCapabilities.refreshCatalogModel({id:item.id,name:item.name || ''},item));
        else entries.delete(item.id);
        rebuildModels();
      };
      fragment.append(label);
    }
    if (!matches.length) fragment.append(element('p','modal-note',uiText('没有匹配的模型。')));
    choices.append(fragment);
  }
  search.oninput = updateResults;
  async function discover() {
    if (!id.reportValidity() || !base.reportValidity()) return;
    const version = ++requestNumber;
    find.disabled = true; report(uiText('正在获取供应商目录…'),'busy');
    try {
      const list = await api.providers.discover(draft(),row?.id);
      if (version !== requestNumber) return;
      discovered = list;
      for (const item of list) {
        const selectedModel=entries.get(item.id);
        if (selectedModel) entries.set(item.id,CognixModelCapabilities.refreshCatalogModel(selectedModel,item));
      }
      rebuildModels();search.value = ''; updateResults();
      report(list.length ? uiText('发现 {n} 个模型，勾选后保存。','Found {n} models. Select models to keep, then save.').replace('{n}',list.length) : uiText('供应商返回了空目录，可以手动添加模型。'));
    } catch (error) {
      if (version === requestNumber) {discovered = []; updateResults();report(providerError(error),'error');}
    } finally {if (version === requestNumber) find.disabled = false;}
  }
  const footer = element('div','connection-save');
  const actions = element('div','dialog-actions');
  if (row) {
    const remove = button(uiText('删除供应商'),'dialog-btn danger',() => {
      remove.disabled = true;
      const confirm = element('div','connection-confirm');
      confirm.append(element('span','',uiText('删除后，使用该供应商的对话需要重新选择连接。')),
        button(uiText('取消'),'login-btn',() => {remove.disabled = false;confirm.remove();remove.focus();}),
        button(uiText('确认删除'),'dialog-btn danger',async () => {
          form.inert = true;
          report(uiText('正在删除供应商…','Removing provider…'),'busy');
          try {await api.providers.remove(row.id);await onSave('',uiText('供应商已删除。','Provider removed.'));}
          catch (error) {report(providerError(error),'error');}
          finally {form.inert = false;remove.disabled = false;confirm.remove();}
        }));
      form.insertBefore(confirm,footer);
      confirm.querySelector('button').focus();
    });
    actions.append(remove);
  }
  const saveButton = element('button','dialog-btn primary',uiText('保存供应商'));
  saveButton.type = 'submit'; actions.append(saveButton);
  footer.append(status,actions); form.append(footer);
  if (savedMessage) report(savedMessage,'success');
  form.addEventListener('invalid',event => {
    report(event.target.validationMessage,'error');
  },true);
  form.onsubmit = async event => {
    event.preventDefault();
    if (manual.value.trim()) {report(uiText('请先点击「添加模型」，或清空未添加的模型 ID。'),'error');manual.focus();return;}
    if (!entries.size) {report(uiText('请至少选择或添加一个模型。'),'error');manual.focus();return;}
    form.inert = true;
    report(uiText('正在保存供应商…','Saving provider…'),'busy');
    try {
      const expected = row && {revision:row.revision,name:row.name,models:[...savedModels.values()]};
      await api.providers.save(draft(),row?.id,expected);
      await onSave(id.value.trim(),uiText('供应商已保存。','Provider saved.'));
    }
    catch (error) {
      report(providerError(error),'error');
      form.inert = false;
      saveButton.focus();
    } finally {form.inert = false;}
  };
  rebuildModels();
}

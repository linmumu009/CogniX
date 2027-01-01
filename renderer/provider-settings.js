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

function apiProtocols(harness) {
  return CognixModelCapabilities.protocolsForHarness(harness,availability.get(harness)?.version);
}

function compatibleConnections(harness) {
  return connectionCatalog.providers.filter(row => canUseConnection(harness,row));
}

function canUseConnection(harness,row) {
  if (row.authState === 'signed-out' || (row.harnesses && !row.harnesses.includes(harness))) return false;
  if (row.kind === 'qwen-subscription') return harness === 'qwen' &&
    !CognixModelCapabilities.cliCapabilities(harness,availability.get(harness)?.version).qwenV1;
  if (row.kind && row.kind !== 'api') return !!row.harnesses?.includes(harness);
  return apiProtocols(harness).includes(row.protocol);
}

function chatConnection(id) {
  return connectionCatalog.providers.find(row => row.id === id);
}

function connectionLabel(row) {
  if (!row?.routes?.length) return row?.name || row?.id;
  const protocol = connectionCatalog.protocols.find(option => option.id === row.protocol);
  return (row.name || row.id)+' · '+(protocol?.name || row.protocol);
}

const shortProtocolNames = {'openai-chat':'Chat','openai-responses':'Responses','anthropic-messages':'Messages',gemini:'Gemini'};

function modelAvailableFor(harness,row,model) {
  return CognixModelCapabilities.modelAllowsProtocol(row,model) && (harness !== 'antigravity' ||
    CognixModelCapabilities.supportsConnection(harness,{protocol:row.protocol,baseUrl:row.baseUrl,
      model:typeof model === 'string' ? model : model?.id}));
}

function enabledModels(row,harness) {
  return row?.authState === 'signed-out' ? [] : (row?.models || []).filter(model =>
    model.enabled !== false && modelAvailableFor(harness,row,model));
}

function chatRouteIssue(chat, connection = chatConnection(chat.providerId)) {
  const label = connection?.name || chat.providerId;
  const agent = provider(chat.harness).name;
  const issue = (action,zh,en) => ({action,text:uiText(zh,en).replaceAll('{provider}',() => label).replaceAll('{agent}',() => agent)});
  if (availability.get(chat.harness)?.update?.state === 'missing' && api?.installHarness)
    return issue('install','使用 {agent} 前，请先下载对应的 CLI。','Download the CLI to use {agent}.');
  if (availability.get(chat.harness)?.available === false)
    return issue('harness','{agent} CLI 不可用。','{agent} CLI is unavailable.');
  if (!chat.providerId && chat.harness==='deepseek')
    return issue(compatibleConnections(chat.harness).some(row => enabledModels(row).length) ? 'model' : 'settings',
      '请为 DeepSeek Harness 选择 API 连接和模型。','Choose an API connection and model for DeepSeek Harness.');
  if (!chat.providerId) return;
  if (CognixModelCapabilities.cliCapabilities(chat.harness,availability.get(chat.harness)?.version).qwenV1 &&
      (chat.providerId === 'qwen:subscription' || connection && !apiProtocols(chat.harness).includes(connection.protocol)))
    return issue('model','Qwen Code 1.0 需要 OpenAI Chat 或 Responses 连接。使用千问订阅请切回 0.x。',
      'Qwen Code 1.0 requires OpenAI Chat or Responses. Switch back to 0.x for Qwen subscriptions.');
  if (!connection && chat.providerId === 'qwen:subscription')
    return issue('settings','Qwen 订阅连接已断开。请在模型设置中重新登录。','The Qwen subscription is disconnected. Sign in again in Model settings.');
  if (!connection) return issue('model','原供应商「{provider}」已不可用。','The original provider “{provider}” is unavailable.');
  if (connection.authState === 'signed-out')
    return issue('settings','ChatGPT 账号已断开。','The ChatGPT account is disconnected.');
  const compatible = compatibleConnections(chat.harness);
  if (!modelAvailableFor(chat.harness,connection,chat.model))
    return issue('model','当前模型在此供应商上不支持该协议，请重新选择。','This provider does not offer the selected model over this protocol. Choose another route.');
  if (!compatible.includes(connection)) {
    const protocols = apiProtocols(chat.harness);
    const required = protocols.length === 1 && connectionCatalog.protocols.find(item => item.id === protocols[0])?.name;
    const action = compatible.some(row => enabledModels(row).length) ? 'model' : 'settings';
    if (required) return issue(action,'当前连接不兼容。{agent} 需要 '+required+' 连接。','Incompatible connection. {agent} requires '+required+'.');
    return issue(protocols.length ? action : 'model','请为 {agent} 重新选择模型连接。','Choose a compatible connection for {agent}.');
  }
  const model = connection.models.find(item => item.id === chat.model);
  if (model?.enabled === false)
    return issue('model','当前模型已停用。','The current model is disabled.');
  if (!model)
    return issue(enabledModels(connection).length ? 'model' : 'settings',
      '「{provider}」没有此对话可用的模型。','“{provider}” has no available model for this chat.');
  if (chat.providerRevision && chat.providerRevision !== connection.revision)
    return issue('model','原模型连接已更改。请重新确认模型。','The original model connection changed. Confirm the model again.');
}

function supportsNativeModelCatalog(harness) {
  const installed=availability.get(harness);
  return harness==='codex' && installed?.available && CognixModelCapabilities.supportsVersion(harness,installed.version);
}

function modelDetails(harness,id,model,native,row=chatConnection(id),preference='') {
  const installed=availability.get(harness);
  return {row,...CognixModelCapabilities.resolveReasoning(harness,{
    model,preference,provider:row,native:id ? undefined : native,
    version:installed?.available ? installed.version : undefined,
  })};
}

function chatModelDetails(chat,native) {
  const row=compatibleConnections(chat.harness).find(item => item.id===chat.providerId &&
    (!chat.providerRevision || item.revision===chat.providerRevision));
  return modelDetails(chat.harness,chat.providerId,chat.model,native,row || null,chat.reasoningEffort);
}

function reasoningUnavailable(harness,id,model,row,info,installed,native,loading,requiresConnection=false) {
  if (loading) return uiText('正在读取模型连接…','Loading model connections…');
  if (requiresConnection && !id) return uiText('请选择模型连接','Select a model connection');
  if (id && !row) return uiText('连接不可用','Connection unavailable');
  if (id && !model) return row.models.length ? uiText('请选择可用模型','Select an available model') :
    uiText('连接未加载模型目录','No model catalog loaded for this connection');
  if (!installed) return detectionError ? uiText('无法检测 CLI','Could not detect the CLI') : uiText('正在检测 CLI…','Detecting the CLI…');
  if (!installed.available) return uiText('CLI 不可用','CLI unavailable');
  if (!id && harness !== 'codex') return uiText('沿用 CLI 设置','Uses CLI settings');
  if (!CognixModelCapabilities.supportsVersion(harness,installed.version))
    return uiText('当前 CLI 版本无法在此调整','Adjusting effort is unavailable for this CLI version');
  if (!id && !native) return uiText('正在读取 CLI 模型设置…','Reading CLI model settings…');
  if (!id && native.status==='cli') return uiText('沿用 CLI 设置 · 自定义连接','Uses CLI settings · custom connection');
  if (!info && !id && (native.status==='unavailable' || !model)) return uiText('无法检测 CLI 模型档位','Could not detect CLI model levels');
  if (info?.reasoningAlternativeProtocol==='openai-chat') return uiText('百炼为此模型公布了 Chat Completions 档位。可在该协议的连接中使用。','Bailian documents effort levels for this model on Chat Completions. Use a connection with that protocol.');
  if (info?.reasoningLevels?.length) return uiText('当前 CLI 或协议不支持已声明的档位','The CLI or protocol does not support the declared levels');
  if (Array.isArray(info?.reasoningLevels)) return uiText('当前模型没有可调档位','This model has no adjustable levels');
  return uiText('模型未声明可用档位','The model has no declared reasoning levels');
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
  let current={model:'',resolved:'',effort:''}, resolve;
  function update(harness,id,model,preferred='',connection,loading=false) {
    const installed=availability.get(harness);
    if (!id && context && api?.codexModelSettings && supportsNativeModelCatalog(harness) && native===undefined) {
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
    const row=connection===undefined ? chatConnection(id) : connection;
    const next=JSON.stringify([harness,id,row?.revision,model]);
    if (next!==target) effort=preferred;
    target=next;
    refresh=()=>update(harness,id,model,preferred,connection,loading);
    resolve=preference => ({model,...modelDetails(harness,id,model,nativeRoute,row,preference)});
    current=resolve(effort);
    const {info,levels,resolved,explicit}=current;
    const defaultEffort=current.inherited;
    const defaultLabel=id ? uiText('沿用模型默认值','Model default') : uiText('沿用智能体默认值','Harness default');
    const inherited=defaultEffort && captions[defaultEffort];
    const placeholder=uiText('沿用 CLI 默认模型','Use CLI default model');
    if (nativeInput) nativeInput.placeholder=nativeRoute?.model ? placeholder+' · '+nativeRoute.model : placeholder;
    if (levels.length || (installed && (id || harness!=='codex' || nativeRoute))) {
      effort=explicit;
    }
    input.replaceChildren(optionFor('',inherited ? defaultLabel+' · '+inherited : defaultLabel),...levels.map(x=>optionFor(x,captions[x])));
    input.value=explicit;
    input.hidden=!levels.length;
    input.disabled=input.hidden || locked;
    status.hidden=!input.hidden;
    status.textContent=status.hidden ? '' : [!id && inherited && defaultLabel+' · '+inherited,
      reasoningUnavailable(harness,id,model || nativeRoute?.model,row,info,installed,nativeRoute,loading,requiresConnection)].filter(Boolean).join(' · ');
    alias.textContent=!id && model && resolved!==model ? uiText('CLI 模型','CLI model')+' · '+resolved : '';
    alias.hidden=!alias.textContent;
    limits.textContent=[
      info?.maxInputTokens && uiText('输入上限','Input limit')+' '+info.maxInputTokens.toLocaleString(),
      info?.maxOutputTokens && uiText('输出上限','Output limit')+' '+info.maxOutputTokens.toLocaleString(),
      info?.contextWindow && uiText('上下文窗口','Context window')+' '+info.contextWindow.toLocaleString(),
    ].filter(Boolean).join(' · ');
    limits.hidden=!limits.textContent;
    if (!limits.hidden) limits.textContent+=' (tokens)';
  }
  input.onchange=()=>{effort=input.value;current=resolve(effort);};
  container.addEventListener('cognix:harness-catalog',()=>{native=pending=undefined;refresh?.();});
  return {container,update,input,
    selection:() => ({model:input.value ? current.resolved : current.model,reasoningEffort:effort || ''}),
    runSelection() {
      const reasoningEffort=current.effort;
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

function switchConnectionLabel(item) {
  const owner = item.ownerId || item.id;
  const duplicate = item.name && connectionCatalog.providers.some(row =>
    row.name === item.name && (row.ownerId || row.id) !== owner);
  const protocol = connectionCatalog.protocols.find(option => option.id === item.protocol);
  return [item.name || owner,duplicate && owner,protocol?.name || item.protocol].filter(Boolean).join(' · ');
}

function connectionPicker(harness, initialId, initialModel, onChange, expectedRevision, {temporary=false,switching=false} = {}) {
  const container = element('div','connection-picker');
  const source = element('select','modal-input');
  const placeholder=optionFor('',harness==='deepseek' ? uiText('选择 API 连接','Choose an API connection') : uiText('沿用 CLI 配置'));
  placeholder.disabled=harness==='deepseek';
  source.append(placeholder);
  const available = compatibleConnections(harness).filter(row =>
    (!temporary || row.kind !== 'qwen-subscription') && ((!switching && row.id === initialId) || enabledModels(row,harness).length));
  const label = switching ? switchConnectionLabel : connectionLabel;
  for (const item of available) source.append(optionFor(item.id,label(item)));
  if (switching) {
    const required = apiProtocols(harness).map(id => shortProtocolNames[id] || id).join(' / ');
    for (const item of connectionCatalog.providers) {
      if (available.includes(item)) continue;
      const reason = item.authState === 'signed-out' ? uiText('未登录','Signed out') :
        canUseConnection(harness,item) ? uiText('暂无可用模型','No available models') :
        !required ? uiText('仅支持 CLI 模型','CLI models only') :
        item.kind && item.kind !== 'api' ? uiText('不支持此账号','Unsupported account') :
        apiProtocols(harness).includes(item.protocol) ? uiText('该智能体不支持此连接','Unsupported by this agent') :
          uiText('需要 ','Requires ')+required;
      const disabled = optionFor(item.id,label(item)+' · '+reason);
      disabled.disabled = true;
      source.append(disabled);
    }
  }
  const initialMissing = initialId && !available.some(item => item.id === initialId);
  if (initialMissing && (!switching || !chatConnection(initialId))) {
    const missing = optionFor(initialId,chatConnection(initialId) ? uiText('请选择兼容的连接','Choose a compatible connection') :
      uiText('连接不可用 · ')+initialId);
    missing.disabled = true; source.append(missing);
  }
  source.value = initialId || '';
  const model = element('select','modal-input');
  const modelField = providerField(uiText('连接中的模型'), model);
  const selection = () => ({providerId:source.value,model:source.value ? model.value : '',
    providerRevision:available.find(row => row.id === source.value)?.revision ||
      (initialMissing && source.value === initialId ? expectedRevision : '') || ''});
  function update() {
    const row = available.find(item => item.id === source.value);
    const candidates = enabledModels(row,harness);
    model.replaceChildren();
    modelField.hidden = !source.value || !row;
    model.disabled = !row;
    for (const m of candidates) model.append(optionFor(m.id,m.name && m.name !== m.id ? m.name+' · '+m.id : m.id));
    if (switching && row) {
      const allowed = new Set(candidates);
      for (const m of row.models) {
        if (m.enabled === false || allowed.has(m)) continue;
        const disabled = optionFor(m.id,m.id+' · '+uiText('模型协议不兼容','Model protocol mismatch'));
        disabled.disabled = true;
        model.append(disabled);
      }
    }
    if (!row && source.value === initialId && initialModel) {
      model.append(optionFor(initialModel,connectionModelLabel(chatConnection(initialId),initialModel)));
    }
    const current = source.value === initialId && row?.models.find(item => item.id === initialModel);
    const stale = source.value === initialId && row && (current?.enabled === false ||
      (expectedRevision && row.revision !== expectedRevision) || (initialModel && !candidates.includes(current)));
    if (stale) {
      const hint = current?.enabled === false
        ? uiText('当前模型已停用，请重新选择模型','The current model is disabled. Select a model again.')
        : uiText('连接或模型已更改，请重新选择模型','Connection or model changed. Select a model again.');
      const confirm = optionFor('',hint);
      confirm.disabled = true;model.prepend(confirm);model.value = '';
    } else if (current) model.value = initialModel;
    else if (harness === 'claude' && candidates.some(m => m.id === row?.claude?.main)) model.value = row.claude.main;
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

function openProviderSettings({back,selectedId,onUse,agentSwitch,temporary,harness} = {}) {
  CognixPreferences.open(null,{page:'providers',back,selectedId,onUse,agentSwitch,temporary,providerHarness:harness});
}

// Copy only public, reusable settings. The new form never gets an existing ID
// for save/discovery, so even a changed host cannot reuse the original key.
function providerCopy(source, taken, harness) {
  let id, name, index = 0;
  do {
    const suffix = '-copy'+(++index === 1 ? '' : '-'+index);
    id = source.id.slice(0,64-suffix.length)+suffix;
    const label = uiText(' 副本',' copy')+(index === 1 ? '' : ' '+index);
    name = (source.name || source.id).slice(0,200-label.length)+label;
  } while (taken.some(item => item.id === id || item.name === name));
  const allowed = harness && apiProtocols(harness);
  const routes = [source,...(source.routes || [])]
    .filter(route => !allowed?.length || allowed.includes(route.protocol))
    .map(({protocol,baseUrl}) => ({protocol,baseUrl}));
  if (!routes.length) {
    const protocol = allowed[0];
    routes.push({protocol,baseUrl:CognixModelCapabilities.siblingEndpoint(source.baseUrl,source.protocol,protocol)});
  }
  return {id,name,sourceId:source.id,...routes[0],routes:routes.slice(1),models:structuredClone(source.models),
    claude:routes.some(route => route.protocol === 'anthropic-messages') ? structuredClone(source.claude) : undefined};
}

async function dictationSettings(editor,addProvider) {
  const form = element('section','connection-form');
  const status = element('p','settings-feedback');
  status.setAttribute('role','status');
  form.append(element('h3','',uiText('听写模型','Dictation model')),status);
  editor.replaceChildren(form);
  try {
    const [rows,saved] = await Promise.all([api.providers.list(),api.media.dictation()]);
    if (!form.isConnected) return;
    const connections = rows.filter(row => row.kind === 'api' && ['openai-chat','openai-responses'].includes(row.protocol));
    const service = element('select','modal-input');
    service.id = 'dictationProvider';
    service.add(new Option(uiText('选择 API 供应商','Choose an API provider'),''));
    for (const row of connections) service.add(new Option(row.name+' · '+row.id,row.id));
    service.value = saved?.providerId || '';
    const model = element('input','modal-input');
    model.id = 'dictationModel';
    model.value = saved?.model || '';
    model.placeholder = uiText('例如 whisper-1','For example, whisper-1');
    model.autocomplete = 'off';
    model.spellcheck = false;
    const list = element('datalist');
    list.id = 'dictationModels';
    model.setAttribute('list',list.id);
    const destination = element('p','modal-note');
    destination.style.overflowWrap = 'anywhere';
    const help = element('p','modal-note',uiText(
      '选择支持 /audio/transcriptions 的 OpenAI 兼容 API，填写供应商提供的转写模型 ID。无需加入聊天模型列表。',
      'Choose an OpenAI-compatible API with /audio/transcriptions and enter its transcription model ID. It need not be in your chat model list.'));
    const field = (title,input) => {
      const label = element('label','connection-field');
      label.append(element('span','',title),input);
      return label;
    };
    const controls = element('div','connection-section');
    const add = button(uiText('＋ 添加供应商'),'login-btn',addProvider);
    const actions = element('div','connection-test-actions');
    const save = button(uiText('保存听写设置','Save dictation settings'),'dialog-btn primary',() => update(false));
    save.id = 'saveDictation';
    const clear = button(uiText('清除配置','Clear configuration'),'dialog-btn',() => update(true));
    clear.id = 'clearDictation';
    clear.hidden = !saved;
    const selectedRoute = () => connections.find(row => row.id === service.value);
    const validate = () => {
      save.disabled = !selectedRoute() || !model.value.trim();
      status.textContent = '';
    };
    function refresh() {
      const row = selectedRoute();
      model.disabled = !row;
      destination.textContent = row ? uiText('结束并转写时，录音会发送到 ','Finishing sends the recording to ')+row.baseUrl :
        uiText('请先选择或添加支持录音转写的 API 供应商。','Select or add an API provider that supports transcription.');
      const suggestions = (row?.models || []).filter(m => /whisper|transcrib|speech-to-text|asr/i.test(m.id)).map(m => m.id);
      list.replaceChildren(...[...new Set([...suggestions,'whisper-1','gpt-4o-mini-transcribe','gpt-4o-transcribe'])].map(id => new Option(id,id)));
      validate();
    }
    async function update(reset) {
      const row = selectedRoute();
      save.disabled = clear.disabled = service.disabled = model.disabled = true;
      try {
        const value = await api.media.setDictation(reset ? null : {
          providerId:row.id,providerRevision:row.revision,model:model.value.trim(),
        });
        clear.hidden = !value;
        service.value = value?.providerId || '';
        model.value = value?.model || '';
        refresh();
        status.dataset.state = 'success';
        status.textContent = value ? uiText('听写设置已保存。点发送键旁的麦克风开始录音。','Saved. Click the microphone beside Send to record.') :
          uiText('已清除听写配置。','Dictation configuration cleared.');
      } catch (error) {
        status.dataset.state = 'error';
        status.textContent = providerError(error);
      } finally {
        clear.disabled = false;
        service.disabled = !connections.length;
        model.disabled = !selectedRoute();
        save.disabled = model.disabled || !model.value.trim();
      }
    }
    service.disabled = !connections.length;
    service.onchange = refresh;
    model.oninput = validate;
    actions.append(save,clear);
    if (!connections.length) actions.append(add);
    controls.append(help,field(uiText('供应商','Provider'),service),field(uiText('转写模型 ID','Transcription model ID'),model),list,destination,actions);
    form.insertBefore(controls,status);
    refresh();
  } catch (error) {status.textContent = providerError(error);}
}

function renderProviderSettings(body,{selectedId,onUse,agentSwitch,temporary=false,harness} = {}) {
  const layout = element('div', 'connection-settings');
  layout.addEventListener('input',() => {layout.dataset.edited = '';},{once:true});
  const directory = element('div','connection-directory');
  const nav = element('nav', 'connection-nav');
  nav.setAttribute('aria-label', uiText('模型供应商','Model providers'));
  const editor = element('section', 'connection-editor');
  editor.setAttribute('aria-label',uiText('供应商配置','Provider configuration'));
  editor.tabIndex = -1;
  directory.append(element('h3','connection-directory-title',uiText('供应商','Providers')),nav);
  if (agentSwitch) {
    directory.append(element('p','modal-note',uiText('请为 {agent} 添加可用的模型连接。','Add a compatible model connection for {agent}.',{agent:provider(harness).name})));
    if (agentSwitch.useNative) directory.append(button(uiText('使用 CLI 自身配置','Use CLI settings'),'login-btn switch-native',agentSwitch.useNative));
  }
  layout.append(directory,editor);
  body.replaceChildren(layout);
  let chooseProvider;
  const visible = () => layout.isConnected && $('modal').open && !layout.closest('[hidden]');
  const init = async (restoreFocus = false) => {
    editor.replaceChildren(element('p','modal-note',uiText('正在读取供应商…','Loading providers…')));
    try {
      await refreshProviderConnections();
      if (!layout.isConnected) return;
      const apiRows = () => connectionCatalog.providers.filter(row => !row.ownerId && (!row.kind || row.kind === 'api'));
      const chatgpt = (!harness || harness==='codex') && api?.chatgpt && {id:'chatgpt:signin',name:'ChatGPT'};
      const qwen = !temporary && api?.qwenSubscription && (!harness || harness==='qwen' &&
        !CognixModelCapabilities.cliCapabilities('qwen',availability.get('qwen')?.version).qwenV1) &&
        {id:'qwen:subscription',name:'Qwen Plus / Pro'};
      const accountEntries = [chatgpt,qwen].filter(Boolean);
      const dictation = !temporary && !agentSwitch && api?.media?.dictation && {id:'media:dictation',name:uiText('听写模型','Dictation model')};
      const panels = new Map();
      const copies = new Map();
      let activeId, activeAccount;
      const markActive = () => {
        for (const item of nav.querySelectorAll('[data-id]'))
          item.setAttribute('aria-current', String(item.dataset.id === activeId));
        if (nav.scrollWidth > nav.clientWidth) nav.querySelector('[aria-current=true]')?.scrollIntoView({
          block:'nearest',inline:'nearest',container:'nearest',
        });
      };
      const select = (row,message = '',accountId,copy) => {
        const id = copy ? 'draft:'+copy.id : row?.id || '';
        if (activeId === id && activeAccount === accountId) return;
        activeId = id;
        activeAccount = accountId;
        markActive();
        if (dictation && row === dictation) {
          void dictationSettings(editor,() => select(null));
          return;
        }
        if (chatgpt && row === chatgpt) {
          editor.replaceChildren();
          CognixChatGPT.mount(editor,{onUse,accountId});
          return;
        }
        if (qwen && row === qwen) {
          editor.replaceChildren();
          mountQwenSubscription(editor,onUse);
          return;
        }
        if (!panels.has(id)) {
          const panel = element('div','connection-panel');
          const duplicate = () => {
            const source = apiRows().find(item => item.id === id);
            if (!source) return;
            const next = providerCopy(source,[...apiRows(),...copies.values()],harness);
            copies.set('draft:'+next.id,next);
            layout.dataset.edited = '';
            drawNavigation();
            select(null,'',undefined,next);
            editor.querySelector('.connection-name')?.select();
          };
          const discard = () => {
            panels.delete(id);
            copies.delete(id);
            drawNavigation();
            select(apiRows().find(item => item.id === copy.sourceId) || null);
            nav.querySelector('[aria-current=true]')?.focus();
          };
          providerEditor(panel,row,async (savedId,notice) => {
            await refreshProviderConnections();
            if (selected()) render();
            if (!layout.isConnected) return;
            const wasEditing = activeId === id;
            panels.delete(id);
            copies.delete(id);
            // Opening a different connection while saving must leave that form in place.
            drawNavigation();
            if (wasEditing) {
              const saved=apiRows().find(candidate => candidate.id === savedId);
              const models=enabledModels(saved);
              if (agentSwitch && visible() && agentSwitch.saved(savedId)) return;
              if (!row && !copy && onUse && visible() && models.length === 1 && await onUse({
                providerId:saved.id,providerRevision:saved.revision,model:models[0].id,
              }) !== false) return;
              activeId = undefined;
              select(saved,notice);
              if (visible())
                (editor.querySelector('.connection-test-actions button:enabled') || editor.querySelector('.connection-form h3'))?.focus();
            }
          },message,harness,{copy,duplicate,discard});
          panels.set(id,panel);
        }
        editor.replaceChildren(panels.get(id));
      };
      function drawNavigation() {
        const focused = nav.contains(document.activeElement) ? document.activeElement.dataset.id : undefined;
        const rows = apiRows();
        nav.replaceChildren();
        for (const row of [...accountEntries,...rows]) {
          const item = button('', 'connection-nav-item', () => select(row));
          const label = element('span','connection-nav-label');
          label.append(element('strong','',row.name || row.id));
          const account = accountEntries.includes(row);
          const method = account ? uiText('账号登录','Account sign-in') : 'API';
          label.append(element('small','',!account && row.name && row.name !== row.id ? method+' · '+row.id : method));
          item.append(CognixIcon(account ? 'assistant' : 'layers'),label);
          item.dataset.method = account ? 'account' : 'api';
          item.dataset.id = row.id;
          nav.append(item);
        }
        for (const [id,copy] of copies) {
          const item = button(copy.name,'connection-nav-item',() => select(null,'',undefined,copy));
          item.dataset.id = id;
          item.append(element('small','',uiText('草稿','Draft')));
          nav.append(item);
        }
        const add = button(uiText('＋ 添加供应商'),'connection-nav-item add',() => select(null));
        add.dataset.id = '';
        add.dataset.method = 'api';
        nav.append(add);
        if (dictation) {
          const item = button('', 'connection-nav-item', () => select(dictation));
          item.dataset.id = dictation.id;
          item.dataset.method = 'dictation';
          item.append(CognixIcon('microphone'),element('span','connection-nav-label',dictation.name));
          nav.append(item);
        }
        markActive();
        if (focused !== undefined) [...nav.children].find(item => item.dataset.id === focused)?.focus({preventScroll:true});
      }
      drawNavigation();
      chooseProvider = () => {
        const accountId = selectedId?.startsWith('chatgpt:') && selectedId !== chatgpt?.id ? selectedId : undefined;
        const owner = chatConnection(selectedId)?.ownerId || selectedId;
        const initial = selectedId === '' ? null : dictation && selectedId === dictation.id ? dictation : [...accountEntries,...apiRows()].find(row => row.id === owner) ||
          (selectedId?.startsWith('chatgpt:') ? chatgpt : apiRows()[0] || accountEntries[0]);
        select(initial,'',accountId);
      };
      chooseProvider();
      if (restoreFocus && visible() && document.activeElement === editor)
        nav.querySelector('[aria-current=true]')?.focus({preventScroll:true});
    } catch (error) {
      if (!layout.isConnected) return;
      const retry = button(uiText('重试'),'dialog-btn',() => {
        const focused = document.activeElement === retry;
        if (focused) editor.focus({preventScroll:true});
        void init(focused);
      });
      editor.replaceChildren(element('p','form-error',providerError(error)),retry);
      if (restoreFocus && visible() && document.activeElement === editor) retry.focus({preventScroll:true});
    }
  };
  void init();
  return id => {
    if (id === undefined) return;
    selectedId=id;chooseProvider?.();
  };
}

function openProviderModel(model, anchor, persist, onSave, discovered, routes) {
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
    ['maxOutputTokens',uiText('最大输出 token 数','Maximum output tokens')],
  ].map(([key,label]) => {
    const field = element('input','modal-input');
    field.type = 'number'; field.min = '1'; field.step = '1'; field.max = String(Number.MAX_SAFE_INTEGER);
    field.placeholder = uiText('未知','Unknown'); field.value = model[key] || '';
    limits.append(providerField(label,field));
    return [key,field];
  });
  content.append(limits,element('p','modal-note',uiText(
    '最大输出 token 数用于 DeepSeek Harness 自定义模型。其他智能体沿用各自的输出设置。',
    'Maximum output tokens applies to custom models in DeepSeek Harness. Other agents use their own output settings.')));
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
  const meta = element('div','connection-input-meta');
  meta.append(hint,reset);
  choices.append(meta);
  inputs.append(choices);
  updateInputHint();
  content.append(inputs);

  const protocols = element('fieldset','connection-input-types connection-model-protocols');
  protocols.append(element('legend','',uiText('可用协议','Allowed protocols')));
  const automatic = element('input');
  automatic.type = 'checkbox';
  automatic.checked = !model.protocols;
  const mode = element('label');
  mode.append(automatic,uiText('自动使用供应商的兼容协议','Use compatible provider protocols automatically'));
  const protocolChoices = element('div','connection-input-choices');
  const protocolFields = connectionCatalog.protocols.flatMap(({id,name}) => {
    const route = routes.find(item => item.protocol === id);
    // Retain explicit choices even when an endpoint has been removed or the
    // provider was copied for another agent. Never silently broaden access.
    if (!route && !model.protocols?.includes(id)) return [];
    const field = element('input');
    field.type = 'checkbox'; field.value = id;
    field.checked = model.protocols ? model.protocols.includes(id) :
      CognixModelCapabilities.modelAllowsProtocol(route,model);
    const label = element('label');
    label.append(field,name);
    if (!route) label.append(element('small','',uiText('未配置','Not configured')));
    protocolChoices.append(label);
    return [field];
  });
  automatic.onchange = () => {protocolChoices.hidden = automatic.checked;};
  automatic.onchange();
  const modeRow = element('div','connection-input-choices');
  modeRow.append(mode);
  protocols.append(modeRow,protocolChoices);
  content.append(protocols);

  const advanced = element('details','connection-model-advanced');
  advanced.append(element('summary','',uiText('推理强度','Reasoning effort')));
  const levels = element('fieldset','connection-levels');
  levels.setAttribute('aria-label',uiText('模型支持的推理强度','Supported reasoning levels'));
  const follow = element('input'); follow.type = 'checkbox';
  follow.checked = CognixModelCapabilities.followsCatalog(model);
  const directory = discovered || (follow.checked ? model : {});
  const firstRoute = routes.find(route => CognixModelCapabilities.modelAllowsProtocol(route,model));
  const effectiveModel = CognixModelCapabilities.withProviderReasoning(model,firstRoute);
  const effectiveDirectory = CognixModelCapabilities.withProviderReasoning({id:model.id,...directory},firstRoute);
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
  const summary=element('div','modal-note');
  summary.setAttribute('role','status');
  function previewEfforts() {
    const declared=checkboxes.filter(box=>box.checked).map(box=>box.value);
    const row={id:model.id};
    if (!follow.checked || Array.isArray(directory.reasoningLevels)) row.reasoningLevels=declared;
    if (!automatic.checked) row.protocols=protocolFields.filter(box=>box.checked).map(box=>box.value);
    const lines=[];
    for (const route of routes) {
      if (!CognixModelCapabilities.modelAllowsProtocol(route,row)) continue;
      const connection={...route,models:[row]};
      for (const [id,installed] of availability) {
        if (!installed.available || !CognixModelCapabilities.supportsConnection(id,{...route,model:model.id})) continue;
        const details=modelDetails(id,'preview',model.id,undefined,connection);
        const label=details.levels.join(' / ') ||
          reasoningUnavailable(id,'preview',model.id,connection,details.info,installed);
        const name=connectionCatalog.protocols.find(item=>item.id===route.protocol)?.name || route.protocol;
        lines.push(element('div','',provider(id).name+' · '+name+' · '+label));
      }
    }
    summary.replaceChildren(element('div','',uiText(
      '勾选表示模型支持的档位。聊天中未选择时沿用默认值，实际可选档位取决于协议和已安装的 CLI。',
      'Checked levels describe model support. Chats use defaults until you choose a level. Available levels depend on the protocol and installed CLI.')), ...lines);
  }
  advanced.ontoggle=()=>{
    if (!advanced.open) return;
    previewEfforts();
    advanced.scrollIntoView({block:'nearest'});
  };
  for (const field of [levels,protocols]) field.addEventListener('change',previewEfforts);
  advanced.append(levels,summary);
  content.append(advanced);
  const status = element('p','settings-feedback'); status.setAttribute('role','status');
  form.addEventListener('input',() => {status.textContent = '';});
  const actions = element('div','dialog-actions');
  const cancel = button(uiText('取消'),'dialog-btn',close);
  const save = element('button','dialog-btn primary',uiText('保存模型','Save model')); save.type = 'submit';
  actions.append(cancel,save);
  if (!persist) content.append(element('p','modal-note',uiText('保存供应商后，模型配置生效。','Save the provider to apply these model settings.')));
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
    if (!automatic.checked) {
      next.protocols = protocolFields.filter(field => field.checked).map(field => field.value);
      if (!next.protocols.length) {
        status.dataset.state = 'error';
        status.textContent = uiText('至少选择一种协议，或改为自动。','Choose at least one protocol or switch to automatic.');
        protocolFields[0]?.focus();
        return;
      }
    }
    if (!follow.checked || Array.isArray(directory.reasoningLevels)) {
      next.reasoningLevels=reasoningLevels;
      if (follow.checked) next.reasoningLevelsSource='catalog';
    }
    const defaultEffort=(follow.checked ? directory : model).defaultReasoningEffort;
    if (reasoningLevels.includes(defaultEffort)) next.defaultReasoningEffort=defaultEffort;
    for (const [key,field] of numbers) if (field.value) next[key] = field.valueAsNumber;
    if (next.contextWindow && next.maxOutputTokens > next.contextWindow) {
      status.dataset.state = 'error';
      status.textContent = uiText('最大输出 token 数不能超过上下文窗口。','The output limit cannot exceed the context window.');
      numbers.find(([key]) => key === 'maxOutputTokens')[1].focus();
      return;
    }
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

function providerProtocolHint(vendor,gemini) {
  if (!vendor && !gemini) return uiText('请按网关文档选择协议，保存后可点「测试模型」验证。',
    'Choose a protocol listed by your gateway, then save and select Test model.');
  if (!vendor) return uiText('请确认网关支持 Gemini 原生接口 streamGenerateContent，保存后可点「测试模型」。',
    'Check that the gateway supports Gemini streamGenerateContent, then save and select Test model.');
  if (vendor === 'Google') return uiText('Google 提供原生 Gemini API，另有独立的 Chat Completions 兼容地址。',
    'Google offers the Gemini API and a separate Chat Completions endpoint.');
  const name = {Bailian:uiText('百炼','Bailian'),Zhipu:uiText('智谱','Zhipu'),
    Ark:uiText('火山方舟','Volcengine Ark'),SiliconFlow:uiText('硅基流动','SiliconFlow')}[vendor] || vendor;
  const labels = {name:uiText(/[a-z]$/i.test(name) ? name+' ' : name,name)};
  if (gemini) return uiText('{name}官方文档暂未列出 Gemini API，可改用 Google 或兼容网关。',
    '{name} does not list the Gemini API. Use Google or a compatible gateway.',labels);
  if (vendor === 'OpenAI') return uiText('OpenAI 提供 Chat Completions 和 Responses，未列出 Messages 或 Gemini API。',
    'OpenAI lists Chat Completions and Responses. Messages and Gemini API are not listed.');
  if (vendor === 'Anthropic') return uiText('Anthropic 提供 Messages 和 Chat 兼容接口，不支持 Responses，未列出 Gemini API。',
    'Anthropic offers Messages and Chat compatibility. Responses is unsupported and Gemini API is unlisted.');
  return uiText('{name}支持 Chat、Responses 和 Messages，官方文档暂未列出 Gemini API。',
    '{name} lists Chat, Responses and Messages. Gemini API is not listed.',labels);
}

function providerEditor(container, row, onSave, savedMessage, contextHarness, {copy,duplicate,discard} = {}) {
  const initial = row || copy;
  // Existing providers can serve several agents. Keep all of their saved routes editable.
  const allowed = contextHarness && apiProtocols(contextHarness);
  const options = !row && allowed?.length
    ? connectionCatalog.protocols.filter(item => allowed.includes(item.id)) : connectionCatalog.protocols;
  const defaultProtocol = options[0].id;
  const form = element('form','connection-form');
  container.replaceChildren(form);
  const header = element('div','connection-heading connection-header');
  const title = element('h3','',row ? row.name || row.id : copy ? uiText('复制供应商','Duplicate provider') : uiText('添加供应商'));
  title.tabIndex = -1;
  const setup = element('section','connection-section');
  header.append(title);
  if (row && duplicate) {
    const action = button(uiText('复制供应商','Duplicate provider'),'login-btn',duplicate);
    action.prepend(CognixIcon('copy'));
    action.title = uiText('复制已保存的配置，不含密钥','Duplicate saved settings without the key');
    header.append(action);
  }
  setup.append(element('h4','',uiText('供应商信息','Provider details')));
  if (copy) setup.append(element('p','modal-note',uiText(
    '已复制协议地址和模型配置。密钥需重新填写，保存后副本独立生效。',
    'Endpoints and model settings copied. Enter a new key if needed. Saving creates a separate provider.')));
  const endpoints = element('section','connection-section connection-protocols');
  form.append(header,setup,endpoints);
  const status = element('p','connection-status settings-feedback');
  status.setAttribute('role','status');
  const report = (text,state = 'info') => {status.dataset.state = state; status.textContent = text;};
  const id = element('input','modal-input');
  id.value = initial?.id || ''; id.required = true; id.readOnly = Boolean(row); id.placeholder = uiText('例如 aliyun','e.g. aliyun');
  const name = element('input','modal-input connection-name');
  name.value = initial?.name || ''; name.placeholder = uiText('例如 阿里云百炼','e.g. Model Studio');
  const base = element('input','modal-input'); base.required = true; base.type = 'url';
  base.value = initial?.baseUrl || ''; base.placeholder = 'https://gateway.example/v1';
  const protocol = element('select','modal-input');
  options.forEach(item => protocol.append(optionFor(item.id,item.name)));
  protocol.value = initial?.protocol || defaultProtocol;
  const key = element('input','modal-input'); key.type = 'password'; key.autocomplete = 'new-password';
  key.placeholder = row?.hasKey ? uiText('已保存，留空保留') : uiText('API 密钥');
  const clear = element('input'); clear.type = 'checkbox';
  const permits = type => options.some(option => option.id === type);
  const routeOptions = () => currentPreset ? options.filter(item => currentPreset.endpoints[item.id]) : options;
  let currentPreset;
  if (!initial) {
    const preset = element('select','modal-input');
    preset.append(optionFor('', uiText('自定义模型 API')));
    connectionCatalog.templates.filter(item => Object.keys(item.endpoints).some(permits))
      .forEach(item => preset.append(optionFor(item.id,item.name)));
    setup.append(providerField(uiText('供应商预设'),preset));
    preset.onchange = () => {
      const item = connectionCatalog.templates.find(entry => entry.id === preset.value);
      if (!id.value || id.value === currentPreset?.id) id.value = item?.id || '';
      if (!name.value || name.value === currentPreset?.name) name.value = item?.name || '';
      currentPreset = item;
      const types = Object.keys(item?.endpoints || {}).filter(permits);
      const chosen = types.includes(protocol.value) && protocolEdited ? protocol.value : types[0] || defaultProtocol;
      protocol.replaceChildren(...routeOptions().map(item => optionFor(item.id,item.name)));
      protocol.value = chosen;
      base.value = item?.endpoints[chosen] || '';
      key.value = '';
      extraRows.replaceChildren();
      rememberBase();
      invalidateDirectory();
      refreshTest();
    };
  }
  const pair = element('div','connection-pair');
  const identifier = providerField(uiText('供应商 ID'),id);
  if (!row) pair.append(identifier);
  pair.append(providerField(uiText('显示名称'),name));
  const addressError = element('p','connection-address-error');
  addressError.id = 'provider-address-error-'+uid();
  addressError.setAttribute('role','status');
  const protocolHint = element('p','modal-note connection-protocol-hint');
  protocolHint.id = 'provider-protocol-hint-'+uid();
  protocol.setAttribute('aria-describedby',protocolHint.id);
  base.setAttribute('aria-describedby',protocolHint.id+' '+addressError.id);
  const supported = element('p','modal-note');
  const route = element('div','connection-pair');
  const protocolField = providerField(uiText('API 协议'),protocol);
  route.append(protocolField);
  route.append(providerField(uiText('API 地址'),base));
  const keyField = providerField(uiText('API 密钥'),key);
  if (row) pair.append(keyField);
  setup.append(pair);
  if (!row) setup.append(keyField);

  // Remember hand-entered paths per protocol within this draft.
  const addresses = new Map();
  let priorType, protocolEdited = false;
  function rememberBase() {
    addresses.clear();
    priorType = protocol.value;
  }
  rememberBase();
  // A manually edited URL may point at a different host. Do not later
  // restore an old host alongside a key typed for the new one.
  base.addEventListener('input',rememberBase);
  protocol.addEventListener('input',() => {
    protocolEdited = true;
    addresses.set(priorType,base.value);
    const next = protocol.value;
    const sibling = CognixModelCapabilities.siblingEndpoint(base.value,priorType,next);
    base.value = addresses.get(next) ?? (sibling || base.value);
    priorType = next;
  });

  const extraRows = element('div','connection-routes');
  const addRoute = button(uiText('＋ 添加协议','＋ Add protocol'),'login-btn',() => {
    const used = new Set(routeDrafts().map(route => route.protocol));
    const next = [...(allowed || []),'anthropic-messages','openai-responses','openai-chat','gemini']
      .find(id => !used.has(id) && routeOptions().some(option => option.id === id));
    if (!next) return;
    const field = appendRoute(next,CognixModelCapabilities.siblingEndpoint(base.value,protocol.value,next));
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.focus();
  });
  const routeHelp = element('p','modal-note');
  // Existing route IDs belong to saved chats. Only a new provider or copy
  // can promote another endpoint without changing a conversation's identity.
  const removeFirst = iconButton('trash',uiText('移除协议','Remove protocol'),'icon-btn',() => {
    const first = extraRows.firstElementChild;
    protocol.value = first.querySelector('select').value;
    base.value = first.querySelector('input').value;
    first.remove();
    base.dispatchEvent(new Event('input',{bubbles:true}));
    protocol.focus();
  });
  if (!row) route.append(removeFirst);
  function appendRoute(initial,address) {
    const line = element('div','connection-extra');
    const type = element('select','modal-input');
    routeOptions().forEach(item => type.append(optionFor(item.id,item.name)));
    type.value = initial;
    const field = element('input','modal-input');
    field.type = 'url'; field.required = true; field.value = address;
    type.setAttribute('aria-describedby',protocolHint.id);
    field.setAttribute('aria-describedby',protocolHint.id+' '+addressError.id);
    field.placeholder = uiText('同一域名的协议地址','Endpoint on the same host');
    let last = initial;
    type.addEventListener('input',() => {
      const suggestion = to => CognixModelCapabilities.siblingEndpoint(base.value,protocol.value,to);
      if (!field.value || field.value === suggestion(last)) field.value = suggestion(type.value);
      last = type.value;
    });
    const remove = iconButton('trash',uiText('移除协议','Remove protocol'),'icon-btn',() => {
      line.remove();
      extraRows.dispatchEvent(new Event('input',{bubbles:true}));
      addRoute.focus();
    });
    line.append(providerField(uiText('附加协议','Additional protocol'),type),
      providerField(uiText('API 地址'),field),remove);
    extraRows.append(line);
    return field;
  }
  for (const route of initial?.routes || []) appendRoute(route.protocol,route.baseUrl);
  function routeDrafts() {
    return [{protocol:protocol.value,baseUrl:base.value.trim()},...[...extraRows.children].map(line => ({
      protocol:line.querySelector('select').value,baseUrl:line.querySelector('input').value.trim(),
    }))];
  }
  const savedRoutes = routeDrafts();
  const endpointHeading = element('div','connection-heading');
  endpointHeading.append(element('h4','',uiText('协议与地址','Protocols and endpoints')),addRoute);
  endpoints.append(endpointHeading,route,extraRows,addressError,protocolHint,supported,routeHelp);

  const advanced = element('details','connection-advanced');
  const advancedTitle = element('summary','',uiText('高级连接','Advanced connection'));
  const advancedFields = element('div','connection-advanced-fields');
  const endpoint = element('div','connection-endpoint');
  const preview = element('code','connection-preview');
  endpoint.append(element('p','connection-advanced-label',uiText('请求地址','Request URL')),preview);
  endpoint.hidden = true;
  if (row) advancedFields.append(identifier);
  advancedFields.append(endpoint);
  if (row?.hasKey) {
    const erase = element('label','context-checkbox');
    erase.append(clear,document.createTextNode(uiText('清除已保存的密钥')));
    const pendingClear = element('span','connection-advanced-state',uiText('保存后清除密钥','Clear key on save'));
    pendingClear.hidden = true;
    clear.addEventListener('input',() => {pendingClear.hidden = !clear.checked;});
    advancedTitle.append(pendingClear);
    advancedFields.append(erase);
  }
  advanced.append(advancedTitle,advancedFields);
  endpoints.append(advanced);
  const entries = new Map((initial?.models || []).map(model => [model.id,{...model}]));
  const savedModels = new Map((row?.models || []).map(model => [model.id,model]));
  async function persistModel(next) {
    const saved = await api.providers.updateModel(row.id,row.revision,savedModels.get(next.id),next);
    savedModels.set(saved.id,saved);
    if (chatConnection(row.id)?.revision === row.revision) {
      for (const latest of connectionCatalog.providers) if ((latest.ownerId || latest.id) === row.id)
        latest.models = latest.models.map(model => model.id === saved.id ? saved : model);
    }
    return saved;
  }
  let discovered = [], requestNumber = 0, previewNumber = 0;
  const results = element('div','connection-discovery');
  const included = element('div','connection-model-list');
  const find = button(uiText('获取可用模型'),'login-btn',discover);
  const directoryStatus = element('p','connection-status settings-feedback');
  directoryStatus.setAttribute('role','status');
  function reportDirectory(message,state = 'info') {
    directoryStatus.dataset.state = state;
    directoryStatus.textContent = message;
    find.textContent = state === 'error' ? uiText('重试获取可用模型','Retry fetching models') : uiText('获取可用模型');
  }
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
  const catalog = element('section','connection-section connection-catalog');
  const catalogProtocol = element('select','modal-input');
  const catalogRouteField = providerField(uiText('获取模型使用的协议','Protocol for fetching models'),catalogProtocol);
  catalog.append(heading,catalogRouteField,directoryStatus,results,included,manualRow);
  form.append(catalog);

  const claudePanel = element('details','connection-section connection-claude');
  claudePanel.append(element('summary','',uiText('Claude Code 模型分配','Claude Code models')),
    element('p','modal-note',uiText('切换到 Claude Code 时优先使用默认主模型。对话中可另选模型。','The default main model is used when switching to Claude Code. You can choose another model in a chat.')));
  const roleGrid = element('div','connection-pair');
  const roles = new Map();
  for (const [role,label] of [['main',uiText('默认主模型','Default main model')],['haiku','Haiku'],['sonnet','Sonnet'],
    ['opus','Opus'],['subagent',uiText('子智能体','Subagent')]]) {
    const select = element('select','modal-input');
    select.dataset.role = role;
    roles.set(role,select);
    roleGrid.append(providerField(label,select));
  }
  const longContext = element('input');
  longContext.type = 'checkbox'; longContext.checked = Boolean(initial?.claude?.longContext);
  const contextLabel = element('label','context-checkbox');
  contextLabel.append(longContext,uiText('主模型使用 1M 上下文','Use a 1M context window for the main model'));
  claudePanel.append(roleGrid,contextLabel,element('p','modal-note',uiText(
    '仅适用于支持 1M 的模型和服务商。更长的输入可能增加费用。',
    'Requires support from the model and provider. Longer inputs may cost more.')));
  const nativeTools = element('input');
  nativeTools.type = 'checkbox'; nativeTools.checked = initial?.claude?.nativeTools === true;
  const nativeLabel = element('label','context-checkbox');
  nativeLabel.append(nativeTools,uiText('启用更多 Claude Code 内置工具','Enable more built-in Claude Code tools'));
  claudePanel.append(nativeLabel,element('p','modal-note',uiText(
    '仅用于这条 API 连接。可使用搜索、子智能体等内置工具，继续隔离个人配置和项目扩展。关闭时使用精简模式。切换后将启用新的会话配置。',
    'Only for this API connection. Use built-in tools such as search and subagents with personal settings and project extensions isolated. Turn off for minimal mode. Switching starts a new session profile.')));
  form.append(claudePanel);
  claudePanel.addEventListener('toggle',() => {if (claudePanel.open) updateRoles();});
  function updateRoles() {
    // A large catalog should not create five hidden copies of every option.
    const usable = item => item && item.enabled !== false &&
      CognixModelCapabilities.modelAllowsProtocol({protocol:'anthropic-messages'},item);
    const available = claudePanel.open ? [...entries.values()].filter(usable) : null;
    for (const [role,select] of roles) {
      const previous = select.length ? select.value : initial?.claude?.[role];
      const selectedModel = entries.get(previous);
      const choices = available || (usable(selectedModel) ? [selectedModel] : []);
      select.replaceChildren(optionFor('',role === 'main' ? uiText('沿用当前模型','Keep current model') : uiText('跟随主模型','Use main model')),
        ...choices.map(item => optionFor(item.id,item.name && item.name !== item.id ? item.name+' · '+item.id : item.id)));
      if (usable(selectedModel)) select.value = previous;
    }
  }
  function claudeDraft() {
    if (claudePanel.hidden) return {};
    const config = {};
    for (const [role,select] of roles) if (select.value) config[role] = select.value;
    if (longContext.checked) config.longContext = true;
    if (nativeTools.checked) config.nativeTools = true;
    return config;
  }

  const emptyCatalog = element('p','modal-note');
  const defaultCatalogHelp = uiText('可先保存供应商，添加模型后即可用于对话。','You can save this provider now and add models later to use it in chats.');
  const savedConnections = row ? connectionCatalog.providers.filter(item => item.id === row.id || item.ownerId === row.id) : [];
  const tester = element('section','connection-section connection-test');
  const testHint = element('p','modal-note');
  const testStatus = element('p','settings-feedback connection-status');
  testStatus.setAttribute('role','status');
  const testModel = element('select','modal-input');
  const testHarness = element('select','modal-input');
  const testFields = element('div','connection-pair');
  testFields.append(providerField(uiText('测试模型选择','Model to test'),testModel),
    providerField(uiText('测试智能体','Agent for the test'),testHarness));
  const testProtocol = element('select','modal-input');
  const testRouteField = providerField(uiText('测试协议','Protocol to test'),testProtocol);
  const networkButton = button(uiText('检测网络','Check network'),'login-btn',runProbe);
  const testButton = button(uiText('测试模型','Test model'),'login-btn',runTest);
  const testActions = element('div','connection-test-actions');
  testActions.append(testButton,networkButton,testStatus);
  let testing = false;
  tester.append(element('h4','',uiText('连接测试','Connection test')),testFields,testRouteField,testHint,testActions);
  form.append(tester);

  function hasDraft() {
    return !row || id.value.trim() !== row.id || name.value.trim() !== row.name ||
      base.value.trim() !== row.baseUrl || protocol.value !== row.protocol || key.value !== '' || clear.checked ||
      !CognixStateSync.equal(routeDrafts(),savedRoutes) || !CognixStateSync.equal(claudeDraft(),row.claude || {}) ||
      Boolean(manual.value.trim()) || entries.size !== savedModels.size ||
      [...entries].some(([id,model]) => !CognixStateSync.equal(model,savedModels.get(id)));
  }
  function refreshTest() {
    const model = testModel.value, harness = testHarness.value;
    const drafts = routeDrafts();
    const types = new Set(drafts.map(route => route.protocol));
    claudePanel.hidden = !types.has('anthropic-messages');
    addRoute.hidden = drafts.length >= routeOptions().length;
    removeFirst.hidden = drafts.length < 2;
    route.className = !row && drafts.length > 1 ? 'connection-extra' : 'connection-pair';
    for (const select of extraRows.querySelectorAll('select')) for (const option of select.options)
      option.disabled = option.value !== select.value && types.has(option.value);
    for (const option of protocol.options) option.disabled = option.value !== protocol.value && types.has(option.value);
    routeHelp.textContent = drafts.length < 2 ? '' : uiText(
      '各协议共用密钥，新增或更改地址后请重新填写。点模型旁的铅笔可限定可用协议。',
      'Re-enter the shared key after adding or changing an endpoint. Edit a model to limit its protocols.');
    const dirty = hasDraft();
    const routesByAgent = new Map();
    for (const agent of providers) {
      const routes = savedConnections.filter(item => canUseConnection(agent.id,item));
      if (routes.length || agent.id === contextHarness && allowed.length) routesByAgent.set(agent.id,routes);
    }
    const preferred = harness || contextHarness || selected()?.harness;
    testHarness.replaceChildren(...[...routesByAgent.keys()].map(id => optionFor(id,provider(id).name)));
    if ([...testHarness.options].some(option => option.value === preferred)) testHarness.value = preferred;
    // Network probes also work before saving, without a model or credentials.
    const agentRoutes = routesByAgent.get(testHarness.value) || [];
    const available = [...entries.values()].filter(item => item.enabled !== false &&
      (dirty || agentRoutes.some(route => modelAvailableFor(testHarness.value,route,item))));
    testModel.replaceChildren(...available.map(item => optionFor(item.id,item.name || item.id)));
    const current = selected();
    const activeModel = ['gemini','antigravity'].includes(testHarness.value) && current?.harness === testHarness.value &&
      agentRoutes.some(route => route.id === current.providerId) && current.model;
    const preferredModel = model || activeModel || (testHarness.value === 'claude' && row?.claude?.main);
    if (available.some(item => item.id === preferredModel)) testModel.value = preferredModel;
    const choices = dirty ? drafts : agentRoutes
      .filter(route => modelAvailableFor(testHarness.value,route,entries.get(testModel.value)));
    const preferredProtocol = testProtocol.value || savedConnections.find(item => item.id === selected()?.providerId)?.protocol;
    testProtocol.replaceChildren(...choices.map(route => optionFor(route.protocol,
      connectionCatalog.protocols.find(option => option.id === route.protocol).name)));
    if (choices.some(item => item.protocol === preferredProtocol)) testProtocol.value = preferredProtocol;
    testRouteField.hidden = !choices.length || drafts.length < 2;
    const activeRoute = agentRoutes.find(route => route.protocol === testProtocol.value);
    const savedMessages = activeRoute && CognixModelCapabilities.bailianMessagesRoute(activeRoute);
    form.dataset.hasDraft = String(dirty);
    testProtocol.disabled = testing || choices.length < 2;
    networkButton.disabled = testing || !drafts.find(route => route.protocol === testProtocol.value)?.baseUrl;
    testFields.hidden = !row;
    testHarness.disabled = testModel.disabled = testing || dirty;
    testButton.disabled = testing || dirty || !activeRoute || !testModel.value || !testHarness.value || Boolean(savedMessages?.needsCorrection);
    const missing = apiProtocols(testHarness.value).map(id => options.find(option => option.id === id)?.name).filter(Boolean);
    testHint.textContent = dirty ? uiText('检测网络无需密钥。保存后可测试模型。','Network checks need no key. Save to test a model.') :
      savedMessages?.needsCorrection ? uiText('请先在上方改用百炼 Messages 地址并保存。','Use the Model Studio Messages URL above and save before testing.') :
      !agentRoutes.length && missing.length ? uiText('请先添加兼容协议。','Add a compatible protocol first.')+' '+missing.join(' / ') :
      !activeRoute && testModel.value ? uiText('该模型没有可用于此智能体的协议。','This agent has no compatible protocol for the model.') :
      !activeRoute || !testModel.value || !testHarness.value ? uiText('测试需要已启用的模型和兼容智能体。','Enable a model and use a compatible agent to run a test.') :
        uiText('检测网络只检查地址是否可达。测试模型会发送一条简短消息，可能使用账号额度。','Network checks only verify reachability. Testing a model sends a short message and may use account credit.');
  }
  testProtocol.onchange = () => {refreshTest(); clearTestStatus();};
  testModel.onchange = () => {refreshTest(); clearTestStatus();};
  testHarness.onchange = () => {
    if (testHarness.value === 'claude' && row?.claude?.main) testModel.value = row.claude.main;
    refreshTest(); clearTestStatus();
  };
  function clearTestStatus() {if (!testing) testStatus.textContent = '';}
  form.addEventListener('input',event => {
    if (!testFields.contains(event.target) && event.target !== testProtocol) refreshTest();
    clearTestStatus();
  });
  async function runProbe() {
    if (testing) return;
    const route = routeDrafts().find(item => item.protocol === testProtocol.value);
    if (!route?.baseUrl) return;
    testing = true; refreshTest();
    testStatus.dataset.state = 'busy';
    testStatus.textContent = uiText('正在检测网络…','Checking network…');
    try {
      const result = await api.providers.probe(route.baseUrl,route.protocol);
      testStatus.dataset.state = 'success';
      testStatus.textContent = uiText('网络可达 · HTTP {status} · {elapsedMs} ms。尚未验证密钥和模型。',
        'Reachable · HTTP {status} · {elapsedMs} ms. Key and model not verified.',result);
    } catch (error) {
      testStatus.dataset.state = 'error'; testStatus.textContent = providerError(error);
    } finally {
      testing = false; refreshTest();
      if (!routeDrafts().some(item => CognixStateSync.equal(item,route))) clearTestStatus();
    }
  }
  async function runTest() {
    if (testing || hasDraft() || !testModel.value || !testHarness.value) return;
    const harness = testHarness.value, model = testModel.value;
    const connection = savedConnections.find(item => item.protocol === testProtocol.value);
    if (!connection || !compatibleConnections(harness).includes(connection) ||
        !CognixModelCapabilities.modelAllowsProtocol(connection,model)) return;
    const savedMessages = CognixModelCapabilities.bailianMessagesRoute(connection);
    const {effort} = modelDetails(harness,connection.id,model);
    testing = true;
    if (status.dataset.state === 'success') report('');
    refreshTest();
    testStatus.dataset.state = 'busy';
    testStatus.textContent = uiText('正在通过所选智能体发送测试请求…','Sending a test request through the selected agent…');
    try {
      await api.providers.test({harness,model,providerId:connection.id,providerRevision:connection.revision,reasoningEffort:effort});
      testStatus.dataset.state = 'success';
      testStatus.textContent = uiText('{agent} 已收到模型回复。','{agent} received a model response.',{agent:provider(harness).name});
    } catch (error) {
      testStatus.dataset.state = 'error';
      const message = providerError(error);
      testStatus.textContent = harness === 'claude' && savedMessages && message.includes("There's an issue with the selected model")
        ? uiText('Claude Code 无法使用「{model}」。请在百炼控制台核对模型 ID、API 密钥所属地域和业务空间的模型权限。',
          'Claude Code could not use “{model}”. Check the model ID, API key region and workspace model access in the Model Studio console.',{model})
        : message;
    } finally {
      testing = false;
      refreshTest();
      if (testButton.isConnected && !hasDraft() && [testButton,document.body].includes(document.activeElement)) {
        testButton.focus({preventScroll:true});
        testActions.scrollIntoView({block:'nearest'});
      } else if (hasDraft()) clearTestStatus();
    }
  }

  function draft() {
    return {id:id.value.trim(),name:name.value.trim(),baseUrl:base.value.trim(),protocol:protocol.value,
      routes:routeDrafts().slice(1),claude:claudeDraft(),apiKey:key.value,clearKey:clear.checked,models:[...entries.values()].map(model => ({...model,name:model.name.trim()}))};
  }
  async function updatePreview() {
    const version = ++previewNumber;
    const routes = routeDrafts();
    updateProtocolLabels();
    const inputs = [base,...extraRows.querySelectorAll('input')];
    const vendor = CognixModelCapabilities.documentedProvider(routes[0].baseUrl);
    const hasGemini = routes.some(route => route.protocol === 'gemini');
    protocolHint.textContent = routes[0].baseUrl ? providerProtocolHint(vendor,hasGemini) :
      uiText('Google 提供 Gemini API，百炼和 DeepSeek 的官方文档暂未列出该接口。',
        'Google offers the Gemini API. Bailian and DeepSeek do not currently list it.');
    // A manually entered, undocumented protocol should not advertise compatible
    // agents or hide the other routes. Never disable manual endpoint testing.
    const listed = type => {
      if (!vendor || type === 'openai-chat') return true;
      if (type === 'gemini') return vendor === 'Google';
      if (type === 'openai-responses') return vendor !== 'Google' && vendor !== 'Anthropic';
      return vendor !== 'Google' && vendor !== 'OpenAI';
    };
    const harnesses = providers.filter(p => routes.some(route => listed(route.protocol) && apiProtocols(p.id).includes(route.protocol)));
    supported.hidden = !routes.some(route => listed(route.protocol));
    supported.textContent = uiText('兼容的智能体：')+harnesses.map(p => p.name).join('、');
    endpoint.hidden = true;
    preview.textContent = '';
    for (const input of inputs) input.removeAttribute('aria-invalid');
    addressError.textContent = '';
    find.hidden = false;
    emptyCatalog.textContent = defaultCatalogHelp;
    catalogRouteField.hidden = true;
    const targets = await Promise.all(routes.map(async route => {
      if (!route.baseUrl) return {};
      try { return await api.providers.preview(route.baseUrl,route.protocol,entries.keys().next().value); }
      catch (error) { return {error:providerError(error)}; }
    }));
    if (version !== previewNumber) return;
    protocolHint.hidden = targets.some(target => target.error);
    const urls = [], catalogs = [], agents = new Set();
    for (const [i,target] of targets.entries()) {
      const input = inputs[i], type = routes[i].protocol;
      const label = connectionCatalog.protocols.find(option => option.id === type).name;
      const messages = CognixModelCapabilities.bailianMessagesRoute({protocol:type,baseUrl:target.baseUrl});
      if (!messages) catalogs.push(optionFor(type,label));
      if (target.error) {
        input.setAttribute('aria-invalid','true');
        addressError.append(target.error);
      } else if (messages?.needsCorrection) {
        input.setAttribute('aria-invalid','true');
        addressError.append(uiText('百炼的 Anthropic Messages 地址应以 /apps/anthropic 结尾，请保留原域名并修改路径。'),
          button(uiText('改用百炼 Messages 地址','Use Model Studio Messages URL'),'login-btn',() => {
            input.value = messages.baseUrl;
            input.dispatchEvent(new Event('input',{bubbles:true}));
            if (row?.hasKey && !key.value) {
              report(uiText('地址已修改。请重新输入此地址的 API 密钥并保存。','URL updated. Re-enter the API key for this URL and save.'));
              key.focus();
            } else input.focus();
          }));
      } else if (target.requestUrl) {
        urls.push((routes.length > 1 ? label+' · ' : '')+target.requestUrl);
        if (!listed(type)) continue;
        for (const id of target.harnesses || []) if (apiProtocols(id).includes(type)) agents.add(id);
      }
    }
    const previous = catalogProtocol.value;
    catalogProtocol.replaceChildren(...catalogs);
    if (catalogs.some(option => option.value === previous)) catalogProtocol.value = previous;
    catalogRouteField.hidden = catalogs.length < 2;
    find.hidden = !catalogs.length;
    if (!catalogs.length) emptyCatalog.textContent = uiText('百炼 Messages 不提供模型列表，请手动添加模型 ID。');
    preview.textContent = urls.join('\n');
    endpoint.hidden = !urls.length;
    if (urls.length) supported.textContent = agents.size
      ? uiText('兼容的智能体：')+[...agents].map(id => provider(id).name).join('、')
      : uiText('当前支持的智能体无法使用此协议与版本路径。');
  }
  function updateProtocolLabels() {
    const routes = routeDrafts();
    for (const label of included.querySelectorAll('.connection-model-routes')) {
      const model = entries.get(label.dataset.modelId);
      const types = routes.filter(route => CognixModelCapabilities.modelAllowsProtocol(route,model)).map(route => route.protocol);
      label.textContent = types.length ? types.map(type => shortProtocolNames[type]).join(' · ') :
        uiText('没有匹配的协议，请编辑模型','No matching protocol. Edit model settings.');
      label.classList.toggle('unmatched',!types.length);
      label.hidden = types.length === 1 && routes.length === 1 && !model.protocols;
    }
  }
  function invalidateDirectory() {
    requestNumber++; discovered = []; results.replaceChildren(); find.disabled = false; reportDirectory('');
    void updatePreview();
  }
  for (const field of [base,protocol,extraRows,catalogProtocol,key,clear]) field.addEventListener('input', invalidateDirectory);
  function rebuildModels() {
    updateRoles();
    included.replaceChildren();
    count.textContent = String(entries.size);
    for (const model of entries.values()) {
      const line = element('div','connection-model');
      line.classList.toggle('model-disabled',model.enabled === false);
      const details = element('div','connection-model-identity');
      if (model.name && model.name !== model.id) details.append(element('strong','',model.name));
      const routeLabel = element('small','connection-model-routes');
      routeLabel.dataset.modelId = model.id;
      details.append(element('code','',model.id),routeLabel);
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
        const persist = savedModels.has(model.id) && CognixStateSync.equal(routeDrafts(),savedRoutes) &&
          CognixStateSync.equal(claudeDraft(),row.claude || {}) ? next => persistModel({...next,enabled:latest.enabled}) : null;
        const apply = updated => {
          entries.set(updated.id,updated); rebuildModels();
          report(persist ? uiText('模型已保存。','Model saved.') : uiText('模型已更新，保存供应商后生效。','Model updated. Save the provider to apply it.'),
            persist ? 'success' : 'info');
          return [...included.querySelectorAll('.connection-edit-model')]
            .find(candidate => candidate.dataset.modelId === model.id) || manual;
        };
        openProviderModel(latest,edit,persist,updated => apply(latest.enabled === false ? {...updated,enabled:false} : updated),
          discovered.find(item=>item.id===model.id),routeDrafts());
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
        const previous = CognixStateSync.equal(entries.get(model.id),savedModels.get(model.id)) && savedModels.get(model.id);
        toggle.disabled = edit.disabled = remove.disabled = saveButton.disabled = true;
        try {
          if (previous) await persistModel({...previous,enabled});
          const current = entries.get(model.id);
          if (current) {
            if (enabled) delete current.enabled;
            else current.enabled = false;
          }
          line.classList.toggle('model-disabled',!enabled);
          updateRoles();
          if (previous && selected()) render();
          report(previous ? (enabled ? uiText('模型已启用。','Model enabled.') : uiText('模型已停用。','Model disabled.')) :
            uiText('保存供应商后应用模型状态。','Save the provider to apply this model status.'),previous ? 'success' : 'info');
        } catch (error) {
          toggle.checked = !enabled;
          report(providerError(error),'error');
        } finally {
          toggle.disabled = edit.disabled = remove.disabled = saveButton.disabled = false;
          refreshTest();
          if (toggle.isConnected && document.activeElement === document.body) toggle.focus();
        }
      };
      actions.append(edit,remove,toggle);
      line.append(details,badges,actions); included.append(line);
    }
    if (!entries.size) included.append(emptyCatalog);
    refreshTest();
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
    if (!base.reportValidity()) return;
    const version = ++requestNumber;
    find.disabled = true; reportDirectory(uiText('正在获取供应商目录…'),'busy');
    try {
      const source = routeDrafts().find(item => item.protocol === catalogProtocol.value);
      if (!source) return;
      if (new URL(source.baseUrl).origin !== new URL(base.value).origin)
        throw new Error(uiText('共用密钥的协议必须使用相同的域名和端口。其他地址请单独添加供应商。'));
      const list = await api.providers.discover({...source,id:id.value.trim(),apiKey:key.value,clearKey:clear.checked},row?.id);
      if (version !== requestNumber) return;
      discovered = list;
      for (const item of list) {
        const selectedModel=entries.get(item.id);
        if (selectedModel) entries.set(item.id,CognixModelCapabilities.refreshCatalogModel(selectedModel,item));
      }
      rebuildModels();search.value = ''; updateResults();
      reportDirectory(list.length ? uiText('发现 {n} 个模型，勾选后保存。','Found {n} models. Select models to keep, then save.',{n:list.length}) : uiText('供应商返回了空目录，可以手动添加模型。'));
    } catch (error) {
      if (version === requestNumber) reportDirectory(providerError(error),'error');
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
  if (copy) actions.append(button(uiText('放弃副本','Discard copy'),'dialog-btn',discard));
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
    form.inert = true;
    report(uiText('正在保存供应商…','Saving provider…'),'busy');
    try {
      const expected = row && {revision:row.revision,name:row.name,routes:row.routes,models:[...savedModels.values()]};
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

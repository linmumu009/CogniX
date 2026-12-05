'use strict';

const connectionCatalog = {providers:[], templates:[], protocols:[], compatibility:{}};

async function refreshProviderConnections() {
  if (!api?.providers) return;
  const [rows, info] = await Promise.all([api.providers.list(), api.providers.info()]);
  Object.assign(connectionCatalog, info, {providers:rows});
}

function compatibleConnections(harness) {
  const protocols = connectionCatalog.compatibility[harness] || [];
  return connectionCatalog.providers.filter(row => row.kind === 'chatgpt'
    ? harness === 'codex' : (row.harnesses ? row.harnesses.includes(harness) : protocols.includes(row.protocol)));
}

function chatConnection(id) {
  return connectionCatalog.providers.find(row => row.id === id);
}

function modelControls() {
  const container=element('div','model-limits');
  const input=element('select','modal-input');
  const limits=element('p','modal-note');
  container.append(providerField(uiText('推理强度','Reasoning effort'),input),limits);
  let target='';
  function update(harness,id,model,preferred='') {
    const row=chatConnection(id);
    const info=id ? row?.models.find(m => m.id===model) : availability.get(harness)?.modelCapabilities?.[model];
    const levels=CognixModelCapabilities.available(harness,info,row?.protocol);
    const next=JSON.stringify([harness,id,model]);
    const keep=next===target ? input.value : preferred;
    target=next;
    input.replaceChildren(optionFor('',uiText('沿用智能体默认值','Harness default')),...levels.map(x=>optionFor(x,x)));
    input.value=levels.includes(keep) ? keep : '';
    input.disabled=!levels.length;
    const unknown=uiText('未知','Unknown');
    limits.textContent=uiText('输入上限','Input limit')+' '+(info?.maxInputTokens?.toLocaleString() || unknown)+
      ' · '+uiText('上下文窗口','Context window')+' '+(info?.contextWindow?.toLocaleString() || unknown)+' (tokens)';
    return input.value;
  }
  return {container,update,input};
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
    model.replaceChildren();
    modelField.hidden = !source.value;
    for (const m of row?.models || []) model.append(optionFor(m.id,m.name && m.name !== m.id ? m.name+' · '+m.id : m.id));
    if (source.value === initialId && row && expectedRevision &&
        (row.revision !== expectedRevision || !row.models.some(item => item.id === initialModel))) {
      const confirm = optionFor('',uiText('连接或模型已更改，请重新选择模型','Connection or model changed. Select a model again.'));
      confirm.disabled = true;model.prepend(confirm);model.value = '';
    } else if (source.value === initialId && initialModel && row?.models.some(item => item.id === initialModel)) model.value = initialModel;
    if (source.value && !model.length) {
      model.append(optionFor('',uiText('请先在设置中连接账号或添加模型')));
    }
    onChange?.(selection());
  }
  container.append(providerField(uiText('模型连接'),source),modelField);
  source.onchange = update;
  model.onchange = () => onChange?.(selection());
  update();
  return {container,selection};
}

function openProviderSettings(back = showManager, selectedId = null, savedMessage = '') {
  openModal(uiText('模型供应商'), body => {
    const layout = element('div', 'connection-settings');
    const nav = element('nav', 'connection-nav');
    nav.setAttribute('aria-label', uiText('模型供应商'));
    const editor = element('section', 'connection-editor');
    layout.append(nav,editor);
    const backButton = button(uiText('返回'), 'login-btn', back);
    body.append(backButton, layout);
    editor.append(element('p','modal-note',uiText('正在读取供应商…','Loading providers…')));
    const init = async () => {
      try {
        await refreshProviderConnections();
        if (!body.contains(layout)) return;
        const rows = connectionCatalog.providers.filter(row => row.kind !== 'chatgpt');
        let selectedIdNow = selectedId;
        const select = (row,message = '') => {
          selectedIdNow = row?.id || '';
          for (const item of nav.querySelectorAll('[data-id]')) {
            item.setAttribute('aria-current', String(item.dataset.id === selectedIdNow));
          }
          providerEditor(editor, row, async (id,notice) => {
            await refreshProviderConnections();
            if (selected()) render();
            if (body.contains(layout)) openProviderSettings(back, id, notice);
          },message);
        };
        for (const row of rows) {
          const item = button('', 'connection-nav-item', () => select(row));
          item.append(element('strong','',row.name || row.id), element('small','',row.id));
          item.dataset.id = row.id;
          nav.append(item);
        }
        const add = button(uiText('＋ 添加供应商'),'connection-nav-item add',() => select(null));
        add.dataset.id = '';
        nav.append(add);
        select(rows.find(row => row.id === selectedIdNow) || (selectedIdNow === '' ? null : rows[0]),savedMessage);
        if (savedMessage) nav.querySelector('[aria-current=true]')?.focus();
      } catch (error) {
        if (body.contains(layout)) editor.replaceChildren(element('p','form-error',providerError(error)),
          button(uiText('重试'),'dialog-btn',() => openProviderSettings(back,selectedId)));
      }
    };
    void init();
  },{surface:'settings'});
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
  preview.id = 'provider-endpoint-preview';
  base.setAttribute('aria-describedby',preview.id);
  const supported = element('p','modal-note');
  form.append(pair, providerField(uiText('API 地址'),base), providerField(uiText('API 协议'),protocol), supported, preview, providerField(uiText('API 密钥'),key));
  if (row?.hasKey) {
    const erase = element('label','context-checkbox');
    erase.append(clear,document.createTextNode(uiText('清除已保存的密钥')));
    form.append(erase);
  }
  const entries = new Map((row?.models || []).map(model => [model.id,{...model}]));
  let discovered = [], requestNumber = 0, previewNumber = 0;
  const results = element('div','connection-discovery');
  const included = element('div','connection-model-list');
  const find = button(uiText('获取可用模型'),'login-btn', discover);
  const heading = element('div','connection-heading');
  heading.append(element('h4','',uiText('模型目录')), find);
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
    for (const model of entries.values()) {
      const line = element('div','connection-model');
      const alias = element('input','modal-input');
      alias.placeholder = uiText('显示名称'); alias.value = model.name || '';
      alias.setAttribute('aria-label',uiText('{model} 的显示名称','Display name for {model}').replace('{model}',() => model.id));
      alias.oninput = () => {model.name = alias.value;};
      const remove = iconButton('x',uiText('移除 {model}','Remove {model}').replace('{model}',() => model.id),'icon-btn',() => {
        entries.delete(model.id); rebuildModels(); updateResults();
      });
      const details = element('details','connection-model-caps');
      details.append(element('summary','',uiText('模型能力与上限','Model capabilities and limits')));
      for (const [key,title] of [['imageInput',uiText('图像输入','Image input')],['pdfInput',uiText('PDF 原件','Original PDF')]]) {
        const support = element('select','modal-input');
        support.append(optionFor('',uiText('未知','Unknown')),optionFor('yes',uiText('支持','Supported')),optionFor('no',uiText('不支持','Unsupported')));
        support.value = typeof model[key] === 'boolean' ? (model[key] ? 'yes' : 'no') : '';
        support.onchange = () => {if (support.value) model[key] = support.value === 'yes'; else delete model[key];};
        details.append(providerField(title,support));
      }
      for (const [key,title] of [['maxInputTokens',uiText('最大输入 token 数','Maximum input tokens')],
        ['contextWindow',uiText('上下文窗口（token）','Context window (tokens)')]]) {
        const input = element('input','modal-input');input.type='number';input.min='1';input.step='1';
        input.placeholder=uiText('未知','Unknown');input.value=model[key] || '';
        input.oninput=() => {if (input.value) model[key]=Number(input.value);else delete model[key];};
        details.append(providerField(title,input));
      }
      const set = element('fieldset','connection-levels');set.append(element('legend','',uiText('模型支持的推理强度','Supported reasoning levels')));
      for (const level of CognixModelCapabilities.levels) {
        const checkbox = element('input');checkbox.type='checkbox';checkbox.checked=model.reasoningLevels?.includes(level) || false;
        const label=element('label');label.append(checkbox,document.createTextNode(level));set.append(label);
        checkbox.onchange=() => {
          const old = model.reasoningLevels || [];
          model.reasoningLevels=checkbox.checked ? [...old,level] : old.filter(x => x !== level);
        };
      }
      details.append(set);
      line.append(element('code','',model.id),alias,remove); included.append(line,details);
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
        if (input.checked) entries.set(item.id,{...item,name:item.name || ''});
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
        if (selectedModel) Object.assign(selectedModel,CognixModelCapabilities.normalize(item));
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
    try {await api.providers.save(draft(), row?.id);await onSave(id.value.trim(),uiText('供应商已保存。','Provider saved.'));}
    catch (error) {
      report(providerError(error),'error');
      form.inert = false;
      saveButton.focus();
    } finally {form.inert = false;}
  };
  rebuildModels();
}

'use strict';

(() => {
  const node = id => document.getElementById(id);
  const dialog = node('temporaryDialog');
  const input = node('temporaryPrompt');
  const promptHistory = createPromptHistory(input);
  const messages = node('temporaryMessages');
  const status = node('temporaryStatus');
  const send = node('temporarySend');
  const t = (zh,en) => uiText(zh,en);
  let session,closing = Promise.resolve();

  function applyHistory(enabled) {
    document.documentElement.dataset.historyEnabled = String(enabled);
    node('historyOffCompose').hidden = enabled;
    node('historyOffCompose').textContent = t('在临时聊天中提问','Ask in Temporary Chat');
  }
  function clear() {
    const old = session;
    session = null;
    promptHistory.reset();
    CognixApproval.clearTemporary();
    input.value = '';
    messages.replaceChildren();node('temporaryRoute').replaceChildren();status.textContent = '';
    if (old?.active) closing = window.cognix.temporary.stop().catch(error => notice(error.message));
  }
  function end() {
    clear();
    if (dialog.open) dialog.close();
  }
  function refresh() {
    if (!session) return;
    CognixApproval.temporary(session,refresh);
    const busy = Boolean(session.active);
    send.textContent = busy ? t('停止','Stop') : t('发送','Send');
    send.disabled = busy ? session.stopping : !input.value.trim() || !session.connection || !session.model?.value;
    for (const control of [session.harness,session.provider,session.model]) {
      control.disabled = busy || session.history.some(m => m.status === 'done');
    }
    session.effort.lock(busy);
    session.settings.hidden=busy || session.history.length>0 || !session.effort.input.hidden;
  }
  function append(role,text) {
    const row = element('article','temporary-message '+role);
    row.append(element('strong','',role === 'user' ? t('你','You') : session.harness.selectedOptions[0].textContent));
    const content = element('div','temporary-message-text',text);row.append(content);
    messages.append(row);messages.scrollTop = messages.scrollHeight;
    return content;
  }
  function addSelect(id,label) {
    const wrap = element('label','temporary-field'), control = element('select');
    control.id = id;wrap.append(element('span','',label),control);node('temporaryRoute').append(wrap);
    return control;
  }
  function options(select,rows,preferred) {
    select.replaceChildren();
    for (const {id,name} of rows) select.add(new Option(name || id,id));
    if (rows.some(row => row.id === preferred)) select.value = preferred;
  }
  function selectedRoute(current) {
    return {harness:current.harness.value,providerId:current.provider.value,providerRevision:current.connection?.revision,
      model:current.model.value,reasoningEffort:current.effort.selection().reasoningEffort};
  }
  function chooseRoute(current,connections,preferred) {
    const usable = connections.filter(connection => connection.kind !== 'qwen-subscription' && enabledModels(connection).length);
    const canRun = providers.filter(p => harnessAvailable(p.id) &&
      CognixModelCapabilities.cliCapabilities(p.id,availability.get(p.id)?.version).temporary &&
      usable.some(c => c.harnesses.includes(p.id)));
    options(current.harness,canRun,preferred?.harness);
    const updateEffort = (effort='') => current.effort.update(current.harness.value,current.provider.value,
      current.model.value,effort,current.connection);
    const chooseModel = (preferredModel,preferredEffort='') => {
      current.unavailableRoute = null;
      current.connection = usable.find(c => c.id === current.provider.value);
      options(current.model,enabledModels(current.connection),preferredModel);
      updateEffort(current.model.value===preferredModel ? preferredEffort : '');
      status.textContent = '';
      refresh();
    };
    const chooseProvider = (providerId,modelId,preferredEffort) => {
      options(current.provider,usable.filter(c => canUseConnection(current.harness.value,c))
        .map(row => ({id:row.id,name:connectionLabel(row)})),providerId);
      chooseModel(current.provider.value === providerId ? modelId : undefined,
        usable.find(c => c.id===providerId)?.revision===preferred?.providerRevision ? preferredEffort : '');
    };
    current.harness.onchange = () => {
      const harness = current.harness.value;
      const modelRoute = current.unavailableRoute || selectedRoute(current);
      chooseRoute(current,connections,{...modelRouteForHarness(modelRoute,harness),harness});
    };
    current.provider.onchange = () => chooseModel();
    current.model.onchange = () => {current.unavailableRoute = null;updateEffort();status.textContent = '';refresh();};
    if (current.harness.value===preferred?.harness) chooseProvider(preferred.providerId,preferred.model,preferred.reasoningEffort);
    else chooseProvider();
    if (preferred?.providerId === 'qwen:subscription') {
      const prompt = new Option(t('请选择临时聊天连接','Select a temporary chat connection'),'');
      prompt.disabled = true;current.provider.prepend(prompt);current.provider.value = '';
      current.model.replaceChildren();current.connection = null;current.unavailableRoute = null;
      updateEffort();refresh();
      status.textContent = t('Qwen 订阅使用持久化 CLI 档案。临时聊天请选择其他连接。',
        'The Qwen subscription uses a persistent CLI profile. Select another connection for Temporary Chat.');
      return;
    }
    const previousConnection=usable.find(row => row.id===preferred?.providerId && row.harnesses.includes(preferred.harness));
    if (preferred?.providerId && (!previousConnection || !canRun.some(row => row.id===preferred.harness))) {
      current.unavailableRoute = preferred;
      const connection = connections.find(row => row.id === preferred.providerId);
      const unavailable = new Option(connection ? t('请选择兼容的连接','Choose a compatible connection') : preferred.providerId,preferred.providerId);
      unavailable.disabled = true;current.provider.prepend(unavailable);current.provider.value = preferred.providerId;
      current.model.replaceChildren();
      current.connection = null;
      updateEffort();
      status.textContent = chatRouteIssue(preferred)?.text ||
        t('先前的模型连接不可用。请在「模型设置」中检查供应商。','The previous connection is unavailable. Check the provider in Model settings.');
      refresh();
    } else if (!canRun.length) {
      status.textContent = t('请在「模型设置」中配置供应商并启用模型。','Configure a provider and enable a model in Model settings.');
    } else if (previousConnection && ((preferred.providerRevision && previousConnection.revision !== preferred.providerRevision) ||
      (preferred.model && !enabledModels(previousConnection).some(model => model.id === preferred.model)))) {
      current.unavailableRoute = preferred;
      const placeholder = new Option(t('请选择模型','Select a model'),'');
      placeholder.disabled = true;
      current.model.prepend(placeholder); current.model.value = '';
      updateEffort();
      const disabled=previousConnection.models.some(model => model.id===preferred.model && model.enabled===false);
      status.textContent = disabled
        ? t('先前的模型已停用，请选择一个启用的模型。','The previous model is disabled. Select an enabled model.')
        : t('连接或模型已更改，请重新选择模型。','Connection or model changed. Select a model again.');
      refresh();
    }
  }
  async function open({preset,route} = {}) {
    if (dialog.open) {input.focus();return;}
    const current = {history:[],active:null,stopping:false};
    session = current;
    node('temporaryTitle').textContent = t('临时聊天','Temporary Chat');
    node('endTemporary').textContent = t('结束聊天','End chat');
    node('temporaryLabel').textContent = t('消息','Message');
    messages.setAttribute('aria-label',t('临时消息','Temporary messages'));
    node('temporaryBoundary').textContent = t(
      '只在此窗口保留消息。续聊会发送最近四轮文字节选。每轮用所选连接在隔离目录运行，结束后清理；服务商仍可能保留请求。',
      'Messages stay in this window. Follow-ups include excerpts of the last four turns. Each turn runs in a disposable folder with the selected connection. Providers may retain requests.');
    current.harness = addSelect('temporaryHarness',t('智能体','Agent'));
    current.provider = addSelect('temporaryProvider',t('模型连接','Model connection'));
    current.model = addSelect('temporaryModel',t('模型','Model'));
    current.effort=modelControls({requiresConnection:true});
    current.effort.update('','','','',undefined,true);
    current.settings=button(t('模型设置','Model settings'),'library-link',() => {
      const draft={...(current.unavailableRoute || selectedRoute(current)),prompt:input.value};
      const resume=choice => {
        if ($('modal').open) closeModal();
        return open({preset,route:{...draft,...choice}});
      };
      end();
      openProviderSettings({back:() => resume(),harness:draft.harness,selectedId:draft.providerId || null,temporary:true,
        onUse:choice => resume({...choice,reasoningEffort:''})});
    });
    node('temporaryRoute').append(current.effort.container,current.settings);
    input.value = route?.prompt ?? preset?.prompt ?? '';
    dialog.showModal();input.focus();refresh();
    let catalog;
    current.effort.container.addEventListener('cognix:harness-catalog',() => {
      if (catalog && !current.harness.disabled) current.syncConnections(catalog);
      else refresh();
    });
    current.syncConnections = connections => {
      const previous = selected();
      const preferred = catalog && current.harness.value ? current.unavailableRoute || selectedRoute(current) :
        route || (!preset || previous?.harness === preset.harness ? previous : {...state.modelDefaults[preset.harness],harness:preset.harness});
      catalog = connections;
      chooseRoute(current,connections,preferred);
      if (preset && current.harness.value !== preset.harness) {
        current.harness.value = '';current.provider.replaceChildren();current.model.replaceChildren();
        current.connection = null;current.effort.update('','','');refresh();
        status.textContent = t('此预设的智能体尚无可用模型连接。请选择其他智能体或在「模型设置」中添加连接。',
          'This preset’s agent has no available model connection. Choose another agent or add a connection in Model settings.');
      }
    };
    try {
      const connections = await window.cognix.providers.list();
      if (session === current && !catalog) current.syncConnections(connections);
    } catch (error) {
      if (session === current) {current.effort.update('','','');status.textContent = error.message;refresh();}
    }
  }
  function event(value) {
    const current = session, active = current?.active;
    if (!active || active.id !== value.runId) return;
    if (value.type === 'delta') {
      active.reply.text += value.text;
      window.CognixMarkdown.renderStream(active.body,active.reply.text);
      messages.scrollTop = messages.scrollHeight;return;
    }
    if (!['done','cancelled','error'].includes(value.type)) return;
    active.reply.status = value.type;
    window.CognixMarkdown.endStream(active.body);
    if (active.reply.text) active.body.replaceChildren(window.CognixMarkdown.render(active.reply.text));
    status.textContent = value.type === 'done' ? t('回复已完成。','Reply complete.') :
      value.type === 'cancelled' ? t('已停止。','Stopped.') : value.message;
    current.active = null;current.stopping = false;refresh();
  }
  async function submit() {
    const current = session;
    if (!current) return;
    if (current.active) {
      current.stopping = true;refresh();
      try {await window.cognix.temporary.stop();} catch (error) {
        if (current === session) {current.stopping=false;status.textContent=error.message;refresh();}
      }
      return;
    }
    const text = input.value.trim();
    if (!text || !current.connection || !current.model.value) return;
    const prompt = turnPrompt(text,[],recentExchanges(current.history));
    const {mode:approvalMode,invalid:approvalInvalid,version:approvalVersion} = CognixApproval.temporaryMode(current);
    if (approvalInvalid) {status.textContent = CognixApproval.invalidMessage();return;}
    CognixApproval.clearTemporary();
    const route={...selectedRoute(current),...current.effort.runSelection()};
    const id = uid(), reply = {role:'assistant',harness:current.harness.value,text:'',status:'pending'};
    promptHistory.reset();
    current.history.push({role:'user',text},reply);
    append('user',text);
    current.active = {id,reply,approvalMode,body:append('assistant','')};
    input.value='';status.textContent=t('正在生成…','Generating…');refresh();
    try {
      await closing;
      if (session !== current || current.stopping || !current.active) {
        event({type:'cancelled',runId:id});return;
      }
      await window.cognix.temporary.start({runId:id,...route,prompt,approvalMode,approvalVersion:approvalMode && approvalVersion});
    } catch (error) {event({type:'error',message:error.message,runId:id});}
  }
  node('historyOffCompose').onclick = open;
  node('endTemporary').onclick = end;
  dialog.addEventListener('close',() => {if (!dialog.open) clear();});
  node('temporaryForm').onsubmit = e => {e.preventDefault();void submit();};
  input.oninput = () => {promptHistory.reset();refresh();};
  input.onkeydown = e => {
    if (promptHistory.key(e,session,()=>session.history)) {refresh();return;}
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey) return;
    const modified = e.ctrlKey || e.metaKey;
    if (modified === (window.CognixPreferences?.current.sendKey === 'ctrl-enter')) {
      e.preventDefault();if (!session?.active) void submit();
    }
  };
  window.cognix?.temporary?.onEvent(event);
  document.addEventListener('cognix-providers-changed',() => session?.syncConnections?.(connectionCatalog.providers));
  window.CognixTemporary = {open,end,applyHistory};
})();

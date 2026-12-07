'use strict';

window.CognixFirstConnection = (() => {
  const t = (zh,en) => uiText(zh,en);

  function sync() {
    const entry = $('firstConnection');
    entry.textContent = t('配置第一条模型连接','Set up your first model connection');
    $('homeSetup').hidden = !window.cognix?.providers || window.CognixPreferences?.current.firstConnectionConfigured ||
      window.CognixPrivacy?.settings.historyEnabled === false || Object.keys(state.modelDefaults).length > 0 ||
      state.chats.some(c => c.messages.length > 0 || c.providerId || c.model);
  }

  async function useRoute(route) {
    const old = selected();
    if (window.CognixPrivacy?.settings.historyEnabled !== false) {
      state.modelDefaults[route.harness] = {model:route.model,providerId:route.providerId,
        providerRevision:route.providerRevision,reasoningEffort:route.reasoningEffort || ''};
      const empty = old && !old.messages.length && !old.archived && !old.task && !old.sideChat;
      const options = {harness:route.harness,...state.modelDefaults[route.harness]};
      const chat = empty ? Object.assign(old,options) : createChat(options);
      if (!empty) state.chats.unshift(chat);
      openChat(chat.id);
      if (!await save(true)) throw new Error(t('无法保存默认连接，请重试。','Could not save the default connection. Try again.'));
    }
    const prefs = await api.desktop.update({firstConnectionConfigured:true});
    window.CognixPreferences.apply(prefs);
  }

  function open(draft) {
    const current = selected();
    draft ||= {harness:current?.harness || 'codex',providerId:current?.providerId || '',
      model:current?.model || '',providerRevision:current?.providerRevision || '',reasoningEffort:current?.reasoningEffort || ''};
    openModal(t('配置聊天连接','Set up a chat connection'),body => {
      const temporary = window.CognixPrivacy?.settings.historyEnabled === false;
      const panel = element('section','maintenance settings-setup');
      const harness = element('select','modal-input');
      harness.id = 'setupHarness';
      for (const p of providers) harness.append(optionFor(p.id,p.name));
      harness.value = draft.harness;
      const cli = element('p','provider-detail'), install = element('div','connection-links');
      const choose = element('div'), links = element('div','connection-links');
      const nativeModel = element('input','modal-input');nativeModel.id='setupNativeModel';nativeModel.maxLength=256;
      const useCurrent=!temporary && current && !current.messages.length && !current.archived && !current.task && !current.sideChat;
      const controls=modelControls({nativeInput:nativeModel,requiresConnection:temporary,
        context:useCurrent ? {cwd:current.cwd,projectId:current.projectId} : {}});
      controls.input.addEventListener('change',()=>{draft.reasoningEffort=controls.input.value;});
      const stateLabel = element('p','provider-detail settings-feedback'); stateLabel.setAttribute('role','status');
      function report(message,state = 'info') {stateLabel.dataset.state=state;stateLabel.textContent=message;}
      const test = button(t('发送测试请求','Send test request'),'dialog-btn',() => perform(async () => {
        report(t('正在等待模型回复…','Waiting for a reply…'),'busy');
        await api.providers.test({...draft,...controls.selection(),useCliConfig:!draft.providerId});
        report(t('已收到模型回复。可以开始聊天。','Model replied. You can start chatting.'),'success');
      }));
      const finish = button(temporary ? t('开始临时聊天','Start a temporary chat') : t('保存并开始聊天','Save and start chatting'),'dialog-btn primary',() => perform(async () => {
        const route={...draft,...controls.selection()};
        await useRoute(route);
        if (panel.isConnected) {
          closeModal();
          if (temporary) await window.CognixTemporary.open({route});
          else $('prompt').focus();
        }
      }));
      test.id='setupTest'; finish.id='setupFinish';
      const actions = element('div','dialog-actions');actions.append(test,finish);
      panel.append(providerField(t('使用哪个智能体','Choose an agent'),harness),choose,cli,install,links,
        element('p','modal-note',t('测试会通过所选 CLI 发送一条简短消息，可能使用账号额度。你也可以直接保存。',
          'Testing sends a short message through this CLI and may use account credit. You can also save directly.')),stateLabel,actions);
      body.append(panel);
      let detected = false, valid = false, busy = false;
      function buttons() {
        test.disabled = !detected || !valid || busy;
        finish.disabled = test.disabled || (temporary && !draft.providerId);
      }
      function setBusy(value) { busy=value; panel.inert=value; panel.setAttribute('aria-busy',String(value));buttons(); }
      async function perform(work) {
        if (busy) return;
        const focus = document.activeElement;
        setBusy(true);
        try { await work(); }
        catch (error) { report(providerError(error),'error'); }
        finally {
          setBusy(false);
          if (panel.isConnected && panel.contains(focus) &&
              [document.body,$('modal'),$('closeModal')].includes(document.activeElement)) {
            (focus.isConnected ? focus : harness).focus();
          }
        }
      }
      function currentRoute() {
        const info = availability.get(draft.harness);
        detected = Boolean(info?.available);
        cli.textContent = [provider(draft.harness).name, info?.version, info?.detail || t('尚未检测到 CLI','CLI not detected')].filter(Boolean).join(' · ');
        install.replaceChildren(); links.replaceChildren(); choose.replaceChildren();
        if (!detected) {
          const get = button(t('获取官方 CLI','Get official CLI'),'login-btn',() => perform(async () => {
            report(t('正在安装官方 CLI…','Installing the official CLI…'),'busy');
            await api.installHarness(draft.harness,'install'); await detect();
            if (panel.isConnected) {report('');currentRoute();}
          }));
          install.append(get);
        }
        install.append(button(t('重新检测','Check again'),'login-btn',() => perform(load)));
        if (detected) links.append(button(t('打开官方 CLI 登录','Sign in through the official CLI'),'login-btn',() => perform(async () => {
          await api.openHarnessLogin(draft.harness);
          report(t('请在官方 CLI 中完成登录，再回到这里测试。','Finish sign-in in the official CLI, then return here to test.'));
        })));
        links.append(button(t('添加或编辑供应商','Add or edit a provider'),'login-btn',() => {
          const before = new Set(connectionCatalog.providers.map(row => row.id));
          openProviderSettings(() => {
            const added=compatibleConnections(draft.harness).filter(row => !before.has(row.id) && enabledModels(row).length);
            if (added.length === 1) Object.assign(draft,{
              providerId:added[0].id,providerRevision:added[0].revision,model:enabledModels(added[0])[0].id,reasoningEffort:''});
            open(draft);
          });
        }));
        if (draft.harness === 'codex') links.append(button(t('连接 ChatGPT 账号','Connect a ChatGPT account'),'login-btn',() =>
          CognixChatGPT.open(refreshProviderConnections,{back:() => open(draft),onUse:route => open({...route})})));
        nativeModel.value = draft.providerId ? '' : draft.model;
        const field = providerField(t('CLI 模型 ID','CLI model ID'),nativeModel);
        const initial={...draft};
        let opening=true;
        const picker = connectionPicker(draft.harness,draft.providerId,draft.model,selection => {
          Object.assign(draft,selection);
          field.hidden = Boolean(selection.providerId);
          if (!selection.providerId) draft.model=nativeModel.value.trim();
          const same=opening && ['model','providerId','providerRevision'].every(key => (draft[key] || '')===(initial[key] || ''));
          controls.update(draft.harness,draft.providerId,draft.model,same ? initial.reasoningEffort : '');
          draft.reasoningEffort=controls.selection().reasoningEffort;
          valid = selection.providerId ? Boolean(selection.model && chatConnection(selection.providerId)) :
            !draft.model || /^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,255}$/.test(draft.model);
          report(temporary && !selection.providerId
            ? t('临时聊天需要选择供应商连接或 ChatGPT 账号。','Select a provider connection or ChatGPT account for Temporary Chat.')
            : t('当前选择尚未测试。','This selection has not been tested.'));buttons();
        },draft.providerRevision);
        opening=false;
        nativeModel.oninput = () => {
          draft.model=nativeModel.value.trim();
          controls.update(draft.harness,'',draft.model);
          draft.reasoningEffort=controls.selection().reasoningEffort;
          valid = !draft.model || /^[a-zA-Z0-9][a-zA-Z0-9_./:@+-]{0,255}$/.test(draft.model);
          report(t('当前选择尚未测试。','This selection has not been tested.'));buttons();
        };
        choose.append(picker.container,field,controls.container);buttons();
      }
      async function load() {
        await Promise.all([detect(),refreshProviderConnections()]);
        if (panel.isConnected) currentRoute();
      }
      harness.onchange = () => {
        const stored=state.modelDefaults[harness.value];
        Object.assign(draft,{harness:harness.value,model:'',providerId:'',providerRevision:'',reasoningEffort:''},stored);
        currentRoute();
      };
      currentRoute(); void perform(load);
    },{surface:'settings'});
  }
  document.addEventListener('cognix:preferences',() => {if (typeof ready !== 'undefined' && ready) sync();});
  return {open,sync};
})();

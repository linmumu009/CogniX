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

  async function useRoute(route,remember) {
    if (!harnessAvailable(route.harness)) throw new Error(harnessUnavailableMessage(route.harness));
    const old = selected();
    if (window.CognixPrivacy?.settings.historyEnabled !== false) {
      if (remember) rememberModelRoute(route);
      const empty = old && !old.messages.length && !old.archived && !old.task && !old.sideChat;
      const chat = empty ? Object.assign(old,route) : createChat(route);
      if (!empty) state.chats.unshift(chat);
      openChat(chat.id);
      if (!await save(true)) throw new Error(t('无法保存聊天连接，请重试。','Could not save the chat connection. Try again.'));
    }
    const prefs = await api.desktop.update({firstConnectionConfigured:true});
    window.CognixPreferences.apply(prefs);
  }

  function open(draft,{remember=true,focus,back,modelText} = {}) {
    const current = selected();
    draft = {...(draft || {harness:current?.harness || 'codex',providerId:current?.providerId || '',
      model:current?.model || '',providerRevision:current?.providerRevision || '',reasoningEffort:current?.reasoningEffort || ''})};
    openModal(t('配置聊天连接','Set up a chat connection'),body => {
      const temporary = window.CognixPrivacy?.settings.historyEnabled === false;
      const panel = element('section','maintenance settings-setup');
      const harness = element('select','modal-input');
      harness.id = 'setupHarness';
      for (const p of providers) harness.append(optionFor(p.id,p.name));
      harness.value = draft.harness;
      const cli = element('p','provider-detail'), install = element('div','connection-links');
      const choose = element('div'), links = element('div','connection-links');
      const defaultLabel = element('label','context-checkbox');
      const defaultCheck = element('input');defaultCheck.type='checkbox';defaultCheck.checked=remember;
      const defaultHelp = element('span');defaultLabel.append(defaultCheck,defaultHelp);
      const nativeModel = element('input','modal-input');nativeModel.id='setupNativeModel';nativeModel.maxLength=256;
      const useCurrent=!temporary && current && !current.messages.length && !current.archived && !current.task && !current.sideChat;
      const controls=modelControls({nativeInput:nativeModel,requiresConnection:temporary,
        context:useCurrent ? {cwd:current.cwd,projectId:current.projectId} : {}});
      controls.input.addEventListener('change',()=>{draft.reasoningEffort=controls.input.value;});
      const stateLabel = element('p','provider-detail settings-feedback'); stateLabel.setAttribute('role','status');
      function report(message,state = 'info') {stateLabel.dataset.state=state;stateLabel.textContent=message;}
      const test = button(t('发送测试请求','Send test request'),'dialog-btn',() => perform(async () => {
        report(t('正在等待模型回复…','Waiting for a reply…'),'busy');
        await controls.settled();
        await api.providers.test({...draft,...controls.runSelection(),useCliConfig:!draft.providerId});
        report(t('已收到模型回复。可以开始聊天。','Model replied. You can start chatting.'),'success');
      }));
      const finish = button(temporary ? t('开始临时聊天','Start a temporary chat') : t('保存并开始聊天','Save and start chatting'),'dialog-btn primary',() => perform(async () => {
        const route={...draft,...controls.selection()};
        await useRoute(route,defaultCheck.checked);
        if (panel.isConnected) {
          closeModal();
          if (temporary) await window.CognixTemporary.open({route});
          else $('prompt').focus();
        }
      }));
      test.id='setupTest'; finish.id='setupFinish';
      const actions = element('div','dialog-actions');actions.append(test,finish);
      panel.append(providerField(t('智能体（Harness）','Harness'),harness),choose,links,cli,install);
      if (!temporary) panel.append(defaultLabel);
      panel.append(stateLabel,actions);
      test.title=t('可选。测试会向模型发送一条简短消息，可能使用账号额度。',
        'Optional. Testing sends a short message and may use account credit.');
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
        if (temporary && draft.providerId === 'qwen:subscription') {
          Object.assign(draft,{providerId:'',providerRevision:'',model:'',reasoningEffort:''});
          modelText='';
        }
        const previousFocus = links.contains(document.activeElement) ? document.activeElement.id : '';
        const rawModel = modelText ?? (nativeModel.isConnected && !draft.providerId ? nativeModel.value : draft.model);
        const info = availability.get(draft.harness);
        detected = harnessAvailable(draft.harness);
        cli.textContent = [provider(draft.harness).name, info?.version, info?.detail || t('尚未检测到 CLI','CLI not detected')].filter(Boolean).join(' · ');
        defaultHelp.textContent=t('设为 {agent} 新对话的默认连接','Set as the default connection for new {agent} chats').replace('{agent}',() => provider(draft.harness).name);
        install.replaceChildren(); links.replaceChildren(); choose.replaceChildren();
        if (!detected && api?.installHarness) {
          const get = button(t('下载并安装 ','Download and install ')+provider(draft.harness).name,'login-btn',() => perform(async () => {
            report(t('正在安装官方 CLI…','Installing the official CLI…'),'busy');
            await api.installHarness(draft.harness,'install'); await detect();
            if (panel.isConnected) {report('');currentRoute();}
          }));
          install.append(get);
        }
        install.append(button(t('重新检测','Check again'),'login-btn',() => perform(load)));
        if (detected && !['codex','deepseek'].includes(draft.harness)) links.append(button(t('打开官方 CLI 登录','Sign in through the official CLI'),'login-btn',() => perform(async () => {
          await api.openHarnessLogin(draft.harness);
          report(t('请在官方 CLI 中完成登录，再回到这里测试。','Finish sign-in in the official CLI, then return here to test.'));
        })));
        const settings = (selectedId,opener) => {
          const before = new Set(connectionCatalog.providers.map(row => row.id));
          const snapshot = {...draft};
          const options = {remember:defaultCheck.checked,focus:opener.id,back,modelText:nativeModel.value};
          const resume = (route = snapshot) => {
            if (selected()?.id !== current?.id) {closeModal();return false;}
            open(route,options);
            return true;
          };
          const returnToSetup = () => {
            const added=compatibleConnections(draft.harness).filter(row => !before.has(row.id) && enabledModels(row).length);
            if (selectedId === '' && added.length === 1) Object.assign(snapshot,{
              providerId:added[0].id,providerRevision:added[0].revision,model:enabledModels(added[0])[0].id,reasoningEffort:''});
            resume();
          };
          openProviderSettings({back:returnToSetup,selectedId,temporary,harness:snapshot.harness,onUse:route => {
            if (!compatibleConnections(snapshot.harness).includes(chatConnection(route.providerId))) return false;
            return resume({...snapshot,...route,reasoningEffort:''});
          }});
        };
        const settingsLink = (id,title,providerId) => {
          const control = button(title,'login-btn',() => settings(providerId ?? (draft.providerId || null),control));
          control.id=id;links.append(control);
        };
        if (apiProtocols(draft.harness).length) settingsLink('setupAddProvider',t('添加 API 供应商','Add API provider'),'');
        if (draft.harness==='codex') settingsLink('setupChatGPT',t('ChatGPT 登录','ChatGPT sign-in'),'chatgpt:signin');
        if (draft.harness==='qwen' && !temporary && api?.qwenSubscription && !CognixModelCapabilities.cliCapabilities('qwen',availability.get('qwen')?.version).qwenV1)
          settingsLink('setupQwenSubscription',t('Qwen Plus / Pro 登录','Qwen Plus / Pro sign-in'),'qwen:subscription');
        if (apiProtocols(draft.harness).length) settingsLink('setupModelSettings',t('模型设置','Model settings'));
        if (previousFocus) ($(previousFocus) || harness).focus({preventScroll:true});
        nativeModel.value = draft.providerId ? '' : rawModel;
        modelText=undefined;
        const field = providerField(t('CLI 模型 ID','CLI model ID'),nativeModel);
        const initial={...draft};
        let opening=true;
        const picker = connectionPicker(draft.harness,draft.providerId,draft.model,selection => {
          Object.assign(draft,selection);
          field.hidden = Boolean(selection.providerId) || draft.harness==='deepseek';
          if (!selection.providerId) draft.model=nativeModel.value.trim();
          const same=opening && ['model','providerId','providerRevision'].every(key => (draft[key] || '')===(initial[key] || ''));
          controls.update(draft.harness,draft.providerId,draft.model,same ? initial.reasoningEffort : '');
          draft.reasoningEffort=controls.selection().reasoningEffort;
          const issue=selection.providerId || draft.harness==='deepseek' ? chatRouteIssue(draft) : null;
          valid = selection.providerId || draft.harness==='deepseek' ? !issue :
            !draft.model || new RegExp('^'+CognixModelCapabilities.modelIdPattern(draft.harness)+'$').test(draft.model);
          report(temporary && !selection.providerId
            ? t('临时聊天需要选择已配置的模型供应商。','Select a configured model provider for Temporary Chat.')
            : issue?.text || '');buttons();
        },draft.providerRevision,{temporary});
        picker.container.addEventListener('cognix-providers-changed',currentRoute);
        opening=false;
        nativeModel.oninput = () => {
          draft.model=nativeModel.value.trim();
          controls.update(draft.harness,'',draft.model);
          draft.reasoningEffort=controls.selection().reasoningEffort;
          if (draft.harness==='deepseek') return;
          valid = !draft.model || new RegExp('^'+CognixModelCapabilities.modelIdPattern(draft.harness)+'$').test(draft.model);
          report(valid ? '' : t('请输入有效的 CLI 模型 ID。','Enter a valid CLI model ID.'));buttons();
        };
        choose.append(picker.container,field,controls.container);buttons();
      }
      async function load() {
        await Promise.all([detect(),refreshProviderConnections()]);
        if (panel.isConnected) currentRoute();
      }
      harness.onchange = () => {
        const route=modelRouteForHarness(draft,harness.value);
        const compatible=route.providerId && compatibleConnections(harness.value).some(row => row.id === route.providerId);
        const {model='',providerId='',providerRevision='',reasoningEffort=''} =
          (compatible ? route : state.modelDefaults[harness.value]) || {};
        Object.assign(draft,{harness:harness.value,model,providerId,providerRevision,reasoningEffort});
        modelText=draft.model;
        currentRoute();
      };
      currentRoute();
      void perform(load).then(() => {
        if (panel.isConnected && [$('closeModal'),$('modal'),document.body].includes(document.activeElement))
          ($(focus) || harness).focus({preventScroll:true});
      });
    },{surface:'settings',dismiss:back});
  }
  document.addEventListener('cognix:preferences',() => {if (typeof ready !== 'undefined' && ready) sync();});
  return {open,sync};
})();

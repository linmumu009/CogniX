'use strict';

function pickerEffortLabel(value) {
  const captions = {
    none:['关闭','Off'], off:['关闭','Off'], minimal:['最低','Minimal'], low:['低','Low'],
    medium:['中','Medium'], high:['高','High'], xhigh:['极高','Extra high'], max:['最高','Maximum'],
  };
  return captions[value] ? uiText(...captions[value]) : uiText('默认','Default');
}

function quickEffortLabel(value) {
  if (value==='minimal') return uiText('低','Low');
  if (value==='max') return uiText('极高','Extra high');
  return pickerEffortLabel(value);
}

let composerNativeCatalog;
function nativeCatalogKey(chat) {return JSON.stringify([chat.id,chat.cwd,chat.projectId,availability.get('codex')?.version]);}

function renderRouteIssue(chat, issue = chatRouteIssue(chat)) {
  const area=$('composerRouteNotice'), text=$('composerRouteText'), action=$('composerRouteAction');
  area.hidden=!issue;
  if (!issue) {if (text.textContent) text.textContent='';return;}
  const names={harness:['选择智能体','Choose harness'],model:['选择模型','Choose model'],settings:['模型设置','Model settings'],
    install:['下载并安装','Download and install']};
  if (text.textContent!==issue.text) text.textContent=issue.text;
  action.textContent=uiText(...names[issue.action]);
  action.onclick=() => {
    if (selected()?.id!==chat.id || activeIn(chat.id)) return;
    if (issue.action==='install') {
      action.disabled=true;
      action.textContent=uiText('正在安装…','Installing…');
      api.installHarness(chat.harness,'install').catch(error=>notice(providerError(error))).finally(async ()=>{
        action.disabled=false;
        await detect();
      });
    } else if (issue.action==='harness') chooseHarness();
    else if (issue.action==='settings') manageChatModels(chat);
    else editModel('models');
  };
}

// Keep the saved provider catalog visible independently of which routes
// the current CLI can use. Account sessions still belong to their own CLI.
function pickerProviders(harness) {
  return connectionCatalog.providers.filter(row => !row.ownerId &&
    (!row.kind || row.kind==='api' || canUseConnection(harness,row)));
}

function renderModelButton(chat) {
  const connection = chatConnection(chat.providerId);
  const incompatible = connection && (!canUseConnection(chat.harness,connection) ||
    !CognixModelCapabilities.modelAllowsProtocol(connection,chat.model));
  const providerName = incompatible ? '' : connectionLabel(connection) || chat.providerId;
  const issue = chatRouteIssue(chat,connection);
  const modelName = !incompatible && connectionModelLabel(connection,chat.model) || (chat.providerId || chat.harness==='deepseek'
    ? uiText('选择模型','Choose model') : uiText('默认模型','Default model'));
  const connections = providerName && chat.model ? pickerProviders(chat.harness) : [];
  const modelLabel = modelName.trim().toLocaleLowerCase();
  const duplicateModel = connections.some(row => row.id !== (connection?.ownerId || chat.providerId) && row.models?.some(model =>
    model.enabled!==false && (model.name || model.id).trim().toLocaleLowerCase() === modelLabel));
  const providerLabel = connection?.name && connections.some(row => row.id !== chat.providerId && row.name === connection.name)
    ? chat.providerId : providerName;
  let effort='';
  if (!issue) {
    const native=!chat.providerId && supportsNativeModelCatalog(chat.harness);
    if (native && api?.codexModelSettings && composerNativeCatalog?.key!==nativeCatalogKey(chat)) {
      const entry={key:nativeCatalogKey(chat)};
      composerNativeCatalog=entry;
      api.codexModelSettings({chatId:chat.id,cwd:chat.cwd,projectId:chat.projectId}).catch(()=>undefined).then(value=>{
        if (composerNativeCatalog!==entry) return;
        entry.value=value;
        if (selected()?.id===chat.id) renderModelButton(selected());
      });
    }
    const catalog=native && composerNativeCatalog?.key===nativeCatalogKey(chat) ? composerNativeCatalog.value : undefined;
    effort=chatModelDetails(chat,catalog).effort;
  }
  $('currentProvider').hidden = !duplicateModel;
  $('currentProvider').textContent = providerLabel ? providerLabel + ' / ' : '';
  $('currentModelName').textContent = modelName;
  $('currentEffort').textContent = effort ? quickEffortLabel(effort) : '';
  const trigger = $('pickModel');
  trigger.dataset.missing = String(Boolean(issue && issue.action!=='harness'));
  const routeLabel = providerLabel === providerName ? providerName : providerName + ' (' + providerLabel + ')';
  trigger.title = [routeLabel,modelName,$('currentEffort').textContent].filter(Boolean).join(' · ');
  trigger.setAttribute('aria-label',uiText('模型','Model')+' · '+trigger.title);
  renderRouteIssue(chat,issue);
  if ($('modal').open) $('modal').querySelector('.chat-model-picker')?.dispatchEvent(new Event('cognix:picker-sync'));
}

function manageChatModels(chat,listState) {
  const back = () => {
    if (listState && selected()?.id===chat.id && selected().harness===chat.harness)
      editModel('models',{...listState,focus:'manage'});
    else closeModal();
  };
  openProviderSettings({back,harness:chat.harness,selectedId:chat.providerId || ''});
}

function editModel(startPage = 'overview',initialListState = {},agentSwitch) {
  const initial = selected();
  if (!initial) return;
  const {id:chatId,harness:sourceHarness} = initial, harness = agentSwitch?.harness || sourceHarness;
  let activate;
  openModal(uiText('选择模型','Choose model'),body => {
    const panel = element('div','chat-model-picker');
    body.append(panel);
    let page = 'overview', native, readKey, reading;
    let listState=initialListState;
    let refreshPage, captureList;
    const notice=element('p','picker-route-issue');
    notice.id='pickerRouteIssue';
    const current = () => {
      const chat = selected();
      if (chat?.id !== chatId || chat.harness !== sourceHarness) return null;
      return agentSwitch ? {...chat,...routeSettings({harness})} : chat;
    };
    function sessionOpen() {return panel.isConnected && $('modal').open && current();}
    function readNative(chat) {
      const installed = availability.get(chat.harness);
      if (!api?.codexModelSettings || !supportsNativeModelCatalog(chat.harness)) {
        readKey = reading = native = undefined;
        return;
      }
      const key = JSON.stringify([installed.version,chat.cwd,chat.projectId]);
      if (readKey === key) return;
      readKey = key;
      native = undefined;
      const request = api.codexModelSettings({chatId:chat.id,cwd:chat.cwd,projectId:chat.projectId});
      reading = request;
      request.catch(() => ({status:'unavailable'})).then(result => {
        if (reading !== request || !sessionOpen()) return;
        reading = undefined;
        native = result;
        if (!agentSwitch && !current().providerId) {
          composerNativeCatalog={key:nativeCatalogKey(current()),value:result};
          renderModelButton(current());
        }
        sync();
      });
    }
    function capability(chat) {
      if (chatRouteIssue(chat)) return {levels:[]};
      return chatModelDetails(chat,native);
    }
    function apply(chat,changes,sameModel = false) {
      if (!sessionOpen() || activeIn(chat.id)) return;
      if (agentSwitch) {agentSwitch.use(changes);return;}
      const routeChanged = ['model','providerId','providerRevision'].some(key =>
        Object.hasOwn(changes,key) && (changes[key] || '') !== (chat[key] || ''));
      if (!chat.messages.length || sameModel || !routeChanged) closeModal();
      updateSettings(changes,{sameModel});
    }
    async function chooseChatRoute(owner,model) {
      if (panel.inert || !sessionOpen()) return;
      panel.inert=true;
      try {
        const route=await ensureAgentConnection(owner,model,harness);
        if (!sessionOpen() || page!=='models') return;
        if (route) await chooseModel(route.id,route.revision,model);
        else {
          sync();
          notice.textContent=uiText('该连接或模型已不可用，请重新选择。','This connection or model is no longer available. Choose another one.');
          notice.hidden=false;
        }
      } catch (error) {
        if (sessionOpen()) {notice.textContent=error.message;notice.hidden=false;}
      } finally {panel.inert=false;}
    }
    async function chooseModel(providerId,revision,model,manualEffort) {
      let chat = current();
      if (!chat) return;
      if (!providerId && !chat.providerId && chat.messages.length && reading) {
        const key = readKey, openedPage=page;
        await reading.catch(() => {});
        if (!sessionOpen() || page !== openedPage || key !== readKey) return;
        chat = current();
      }
      if (providerId) {
        const connection = compatibleConnections(chat.harness).find(row => row.id === providerId && row.revision === revision);
        if (!enabledModels(connection,harness).some(item => item.id === model)) {sync();return;}
      }
      const sameSelection=providerId === (chat.providerId || '') && model === chat.model;
      const sameRoute = sameSelection && (!chat.providerRevision || revision === chat.providerRevision);
      if (!agentSwitch && sameRoute && manualEffort===undefined) {closeModal();return;}
      const resolve = value => modelDetails(chat.harness,'',value,native).resolved;
      const sameModel = !providerId && !chat.providerId && Boolean(native && resolve(model) && resolve(model) === resolve(chat.model));
      const levels=providerId && sameSelection ? modelDetails(harness,providerId,model).levels : [];
      const preserve=sameModel || levels.includes(chat.reasoningEffort);
      apply(chat,{providerId,providerRevision:revision,model,reasoningEffort:manualEffort ?? (preserve ? chat.reasoningEffort : '')},sameModel);
    }
    function iconSpan(name,className) {
      const span = element('span',className);
      span.append(CognixIcon(name));
      return span;
    }
    function menuRow(label,value,target) {
      const row = button('','picker-row',() => show(target));
      row.dataset.open = target;
      row.append(element('span','picker-row-label',label),element('span','picker-row-value',value),iconSpan('chevron-right','picker-chevron'));
      row.title = value;
      return row;
    }
    function choice(label,active,action) {
      const row = button('','picker-option',action);
      row.setAttribute('aria-pressed',String(active));
      row.append(element('span','picker-option-label',label));
      if (active) row.append(iconSpan('check','picker-check'));
      return row;
    }
    function modelTitle(chat) {
      return connectionModelLabel(chatConnection(chat.providerId),chat.model) || (!chat.providerId && native?.model) ||
        (chat.providerId ? uiText('选择模型','Choose model') : uiText('默认模型','Default model'));
    }
    function renderOverview() {
      const modelRow = menuRow(uiText('模型','Model'),'','models');
      const effortRow = menuRow(uiText('推理等级','Reasoning level'),'','effort');
      const remember=button(uiText('设为新对话默认','Set as default for new chats'),'picker-option picker-remember',() => {
        const chat=current();
        if (!chat || remember.getAttribute('aria-disabled')==='true' || chatRouteIssue(chat) || activeIn(chat.id)) return;
        updateSettings({},{remember:true});
      });
      panel.append(modelRow,effortRow,remember);
      return chat => {
        const issue=chatRouteIssue(chat);
        const title=[modelTitle(chat),chatConnection(chat.providerId)?.name].filter(Boolean).join(' · ');
        modelRow.querySelector('.picker-row-value').textContent = modelRow.title = title;
        const details=capability(chat), {levels,info}=details;
        const pending = !chat.providerId && !levels.length && Boolean(reading);
        effortRow.disabled = !levels.length;
        const value = levels.length ? quickEffortLabel(details.effort) :
          issue?.text || reasoningUnavailable(chat.harness,chat.providerId,chat.model,details.row,info,
            availability.get(chat.harness),native,pending);
        effortRow.classList.toggle('picker-readonly-row',effortRow.disabled);
        effortRow.querySelector('.picker-row-value').textContent = effortRow.title = value;
        const saved=state.modelDefaults[chat.harness];
        const remembered=Boolean(saved && ['providerId','providerRevision','model','reasoningEffort'].every(key =>
          (saved[key] || '') === (chat[key] || '')));
        remember.disabled=Boolean(issue || activeIn(chat.id));
        remember.setAttribute('aria-disabled',String(remembered));
        remember.textContent=remembered ? uiText('已设为新对话默认','Default for new chats') :
          uiText('设为新对话默认','Set as default for new chats');
      };
    }
    function renderModels() {
      const search = element('input','picker-search');
      search.type = 'search';
      search.value=listState.query || '';
      search.placeholder = uiText('搜索模型…','Search models…');
      search.setAttribute('aria-label',uiText('搜索模型','Search models'));
      const list = element('div','picker-options');
      const setup = button(uiText('管理模型','Manage models'),'picker-provider-settings',() => {
        const chat=current();
        if (chat && sessionOpen()) agentSwitch ? agentSwitch.manage() : manageChatModels(chat,captureList());
      });
      setup.prepend(CognixIcon('settings'));
      if (!api?.providers || !apiProtocols(current().harness).length) setup.hidden=true;
      panel.append(search,list,setup);
      const initialScroll=listState.scroll;
      let initialized=false;
      captureList=() => ({query:search.value,scroll:list.scrollTop});
      search.oninput = () => {list.scrollTop=0;sync();};
      return chat => {
        const focused = list.contains(document.activeElement) ? document.activeElement.dataset : null;
        const scroll = initialized ? list.scrollTop : initialScroll;
        const matching = search.value.trim().toLocaleLowerCase();
        const fragment = document.createDocumentFragment();
        const protocols=apiProtocols(chat.harness);
        const required=protocols.length===1 && shortProtocolNames[protocols[0]];
        const reason=!protocols.length ? uiText('仅支持 CLI 模型','CLI models only') :
          required ? uiText('需要 ','Requires ')+required : uiText('协议不兼容','Incompatible protocol');
        function group(owner,routes,manual) {
          const duplicateName=owner.id && owner.name && owners.some(other => other.id!==owner.id && other.name===owner.name);
          const name=duplicateName ? owner.name+' · '+owner.id : owner.name || owner.id;
          const rows = (owner.models || []).filter(model => model.enabled!==false && [name,owner.id,model.id,model.name].some(
            value => value?.toLocaleLowerCase().includes(matching)));
          const showManual = manual && [name,manual,'cli'].some(value => value.toLocaleLowerCase().includes(matching));
          if (!rows.length && !showManual && (manual || matching)) return;
          // A chat already using Antigravity (including native sign-in) may
          // have no Chat route yet. Preview it without writing on menu open.
          const caps=CognixModelCapabilities;
          const chatUrl=harness==='antigravity' && !manual && (!owner.kind || owner.kind==='api') &&
            ['openai-responses','anthropic-messages'].includes(owner.protocol) &&
            !routes.some(r=>r.protocol==='openai-chat') &&
            caps.siblingEndpoint(owner.baseUrl,owner.protocol,'openai-chat');
          const candidate=chatUrl && {...owner,protocol:'openai-chat',baseUrl:chatUrl};
          const canAdd=model=>candidate && !caps.antigravityApiModel(model.id) &&
            caps.modelAllowsProtocol(owner,model) && modelAvailableFor(harness,candidate,model);
          const section = element('section','picker-group');
          const heading=element('h3','picker-group-label',name);
          section.append(heading);
          if (!rows.length && !showManual) heading.append(element('span','picker-unavailable',uiText('暂无启用的模型','No enabled models')));
          else if (!routes.length && !rows.some(canAdd)) heading.append(element('span','picker-unavailable',reason));
          function available(model,route) {
            const {id,revision=''}=route;
            const active = !agentSwitch && (chat.providerId || '') === id && (!chat.providerRevision || chat.providerRevision === revision) && chat.model === model.id;
            const row = choice(model.name || model.id,active,() => route===candidate ?
              chooseChatRoute(owner,model.id) : chooseModel(id,revision,model.id));
            Object.assign(row.dataset,{provider:id,revision,model:model.id});
            const labels=[model.name || model.id,name];
            row.title = [connectionLabel(route) || name,model.id].filter(Boolean).join(' · ');
            if (owner.routes?.length || route===candidate) {
              labels.push(shortProtocolNames[route.protocol]);
              row.insertBefore(element('span','picker-protocol',labels.at(-1)),row.querySelector('.picker-check'));
            }
            if (!active && id && chat.providerId===id && chat.model===model.id) {
              row.dataset.reconfirm='';
              labels.push(uiText('重新确认','Confirm again'));
              row.append(element('span','picker-option-hint',labels.at(-1)));
            }
            row.setAttribute('aria-label',labels.join(' · '));
            section.append(row);
          }
          for (const model of rows) {
            const usable=routes.filter(route => manual || modelAvailableFor(chat.harness,route,model));
            if (usable.length) {
              for (const route of usable) available(model,route);
              continue;
            }
            if (canAdd(model)) {available(model,candidate);continue;}
            const why=routes.length ? uiText('模型协议不兼容','Model protocol mismatch') : reason;
            const row=element('button','picker-option');
            row.disabled=true;
            Object.assign(row.dataset,{provider:owner.id,model:model.id});
            row.title=[name,model.id,why].join(' · ');
            row.setAttribute('aria-label',[model.name || model.id,name,why].join(' · '));
            row.append(element('span','picker-option-label',model.name || model.id));
            if (routes.length) row.append(element('span','picker-unavailable',why));
            section.append(row);
          }
          if (showManual) {
            const edit=button(manual,'picker-option picker-manual-model',() => show('manual'));
            section.append(edit);
          }
          fragment.append(section);
        }
        const connections = compatibleConnections(chat.harness);
        const owners=pickerProviders(chat.harness);
        if (protocols.length && !matching && !chatRouteIssue(chat) && !owners.length) fragment.append(element('p','picker-empty',uiText(
          '当前智能体没有已配置的供应商模型。可在模型设置中添加。','No provider models are configured for this harness. Add one in Model settings.')));
        for (const owner of owners) {
          const routes=connections.filter(row => (row.ownerId || row.id)===owner.id);
          group(owner,routes);
        }
        const cliModels = new Set(native?.visibleModels || []);
        if (!chat.providerId && chat.model && !Object.hasOwn(native?.models || {},chat.model)) cliModels.add(chat.model);
        const defaultLabel = uiText('沿用 CLI 默认模型','Use CLI default model');
        if (chat.harness!=='deepseek') {
          const cli={id:'',name:provider(chat.harness).name+' · CLI',models:[
            {id:'',name:native?.model ? defaultLabel+' · '+native.model : defaultLabel},
            ...Array.from(cliModels,id => ({id})),
          ]};
          group(cli,[cli],uiText('手动输入 CLI 模型 ID…','Enter CLI model ID…'));
        }
        if (!fragment.childElementCount) fragment.append(element('p','picker-empty',uiText('没有匹配的模型','No matching models')));
        list.replaceChildren(fragment);
        if ($('modal').open) {
          list.scrollTop=scroll || 0;
          initialized=true;
        }
        if (focused) {
          const same = focused.model===undefined ? list.querySelector('.picker-manual-model') :
            Array.from(list.querySelectorAll('.picker-option')).find(row => ['provider','revision','model'].every(key => row.dataset[key] === focused[key]));
          (same && !same.disabled ? same : search).focus({preventScroll:true});
        }
      };
    }
    function renderManual() {
      const chat=current();
      const form=element('form','picker-manual-form');
      const input=element('input','modal-input');
      input.id='modelInput';input.pattern=CognixModelCapabilities.modelIdPattern(chat.harness);input.maxLength=256;input.autocomplete='off';
      const label=element('label','model-heading',uiText('CLI 模型 ID','CLI model ID'));
      label.htmlFor=input.id;
      input.value=chat.providerId ? '' : chat.model || '';
      const controls=modelControls({context:{chatId,cwd:chat.cwd,projectId:chat.projectId},nativeInput:input});
      const help=element('p','modal-note',chat.harness === 'zcode' ?
        uiText('输入供应商 ID/模型 ID。需要指定思考等级时，在末尾加 $等级，例如 $medium。留空使用 CLI 默认模型。',
          'Enter provider ID/model ID. Append a reasoning level such as $medium if required. Leave it empty to use the CLI default.') :
        uiText('输入 CLI 中已配置的模型 ID。留空使用 CLI 默认模型。',
          'Enter a configured CLI model ID. Leave it empty to use the CLI default.'));
      const actions=element('div','dialog-actions');
      const submit=element('button','dialog-btn primary',uiText('应用'));submit.type='submit';
      actions.append(submit);
      form.append(label,input,controls.container,help,actions);panel.append(form);
      input.addEventListener('input',() => refresh(current()));
      form.addEventListener('submit',async event => {
        event.preventDefault();
        const value=input.value;
        await controls.settled();
        if (!sessionOpen() || !form.isConnected || input.value!==value) return;
        const {model,reasoningEffort}=controls.selection();
        await chooseModel('','',model,reasoningEffort);
      });
      function refresh(target) {
        if (!target) return;
        const model=input.value.trim();
        const preferred=!target.providerId && model===(target.model || '') ? target.reasoningEffort : '';
        controls.update(harness,'',model,preferred);
      }
      return refresh;
    }
    function renderEfforts(raw = false) {
      const route=element('p','picker-effort-context');
      const list = element('div','picker-options');
      panel.append(route,list);
      const detail=button(uiText('原始档位','Original levels'),'picker-option picker-original-efforts',() => show('raw-effort'));
      if (!raw) panel.append(detail);
      return chat => {
        const {levels,activeQuick,quick}=capability(chat);
        if (!levels.length) {show(chatRouteIssue(chat) ? 'models' : 'overview','models');return;}
        route.textContent=[modelTitle(chat),chatConnection(chat.providerId)?.name || provider(chat.harness).name].filter(Boolean).join(' · ');
        const focus = list.contains(document.activeElement) ? document.activeElement.dataset.effort : undefined;
        detail.hidden=quick.length===levels.length;
        const active=raw ? levels.includes(chat.reasoningEffort) ? chat.reasoningEffort : '' : activeQuick;
        list.replaceChildren(...['',...(raw ? levels : quick)].map(effort => {
          const levelLabel=raw ? pickerEffortLabel : quickEffortLabel;
          const label=effort ? levelLabel(effort)+(raw ? ' · '+effort : '') :
            chat.providerId ? uiText('沿用模型默认值','Model default') : uiText('沿用智能体默认值','Harness default');
          const row = choice(label,effort === active,() => {
            const target = current();
            if (!target) return;
            const details = capability(target);
            if (!details.levels.length || (effort && !details.levels.includes(effort))) {sync();return;}
            const changes = {reasoningEffort:effort};
            if (!target.providerId && effort && details.resolved) changes.model = details.resolved;
            apply(target,changes,true);
          });
          row.dataset.effort = effort;
          return row;
        }));
        if (focus !== undefined) (Array.from(list.children).find(row => row.dataset.effort === focus) ||
          list.querySelector('[aria-pressed=true]'))?.focus({preventScroll:true});
      };
    }
    function sync() {
      const chat = current();
      if (!chat) {if (panel.isConnected && $('modal').open) closeModal();return;}
      const issue=chatRouteIssue(chat);
      const message=agentSwitch ? uiText('请为 {agent} 选择可用模型。','Choose a compatible model for {agent}.',{agent:provider(harness).name}) : issue?.text || '';
      if (notice.textContent!==message) notice.textContent=message;
      notice.hidden=!message;
      const repairControl=panel.querySelector(page==='models' ? '.picker-search' : '[data-open=models]');
      if (message) repairControl?.setAttribute('aria-describedby',notice.id);
      else repairControl?.removeAttribute('aria-describedby');
      if (!chat.providerId || ['models','manual'].includes(page)) readNative(chat);
      refreshPage?.(chat);
    }
    function show(target,returnTo) {
      if (page==='models' && captureList) listState=captureList();
      captureList=undefined;
      page = panel.dataset.page = target;
      panel.replaceChildren();
      if (page !== 'overview') {
        const header = element('div','picker-page-header');
        const parent={manual:'models','raw-effort':'effort'}[page] || 'overview';
        const heading={models:['模型','Model'],manual:['手动输入模型','Enter model manually'],'raw-effort':['原始档位','Original levels'],effort:['推理等级','Reasoning level']};
        const backText={models:['返回模型选择','Back to model selection'],effort:['返回推理等级','Back to reasoning levels'],overview:['返回模型与推理','Back to model and reasoning']};
        const back = agentSwitch && page==='models' ?
          iconButton('chevron-left',uiText('返回智能体选择','Back to agent selection'),'picker-back',chooseHarness) :
          iconButton('chevron-left',uiText(...backText[parent]),'picker-back',() => show(parent,target));
        header.append(back,element('span','',uiText(...heading[page])));
        panel.append(header);
      }
      panel.append(notice);
      refreshPage = page === 'models' ? renderModels() : page === 'manual' ? renderManual() :
        page === 'overview' ? renderOverview() : renderEfforts(page==='raw-effort');
      sync();
      if (target!==page) return;
      activate=() => {
        const restored=returnTo && panel.querySelector({manual:'.picker-manual-model','raw-effort':'.picker-original-efforts:not([hidden])'}[returnTo] ||
          '[data-open="'+returnTo+'"]:not([hidden]):enabled');
        const first={models:listState.focus==='manage' ? '.picker-provider-settings' : '.picker-search',manual:'#modelInput'}[page] ||
          '[aria-pressed=true],.picker-row:enabled';
        const control=restored || panel.querySelector(first) || panel.querySelector('.picker-back');
        if (!control) return;
        control.dataset.modalFocus='';
        if ($('modal').open) control.focus({preventScroll:true});
      };
      activate();
      positionComposerDialog();
    }
    panel.addEventListener('cognix:picker-sync',sync);
    panel.addEventListener('keydown',event => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const key = event.key, search = event.target.matches('.picker-search'), editing=event.target.matches('input,select');
      if ((key === 'Escape' || (key === 'ArrowLeft' && !editing)) && page !== 'overview') {
        event.preventDefault();panel.querySelector('.picker-back').click();return;
      }
      if (editing && !search) return;
      if (key === 'ArrowRight' && event.target.matches('.picker-row:enabled')) {
        event.preventDefault();event.target.click();return;
      }
      const rows = Array.from(panel.querySelectorAll('.picker-row:not([hidden]):enabled,.picker-option:not([hidden]):enabled,.picker-provider-settings:not([hidden]):enabled'));
      if (key === 'Enter' && search) {event.preventDefault();panel.querySelector('.picker-options .picker-option:enabled')?.click();return;}
      if (!['ArrowDown','ArrowUp','Home','End'].includes(key) || (search && ['Home','End'].includes(key)) || !rows.length) return;
      event.preventDefault();
      const index = rows.indexOf(event.target);
      const next = key === 'Home' ? 0 : key === 'End' ? rows.length-1 : key === 'ArrowDown' ?
        (index+1)%rows.length : index <= 0 ? rows.length-1 : index-1;
      rows[next].focus();
    });
    show(startPage);
  },{anchor:$('pickModel'),surface:'chat-model-picker'});
  // The first list was built before showModal(), when it had no layout.
  $('modal').querySelector('.chat-model-picker')?.dispatchEvent(new Event('cognix:picker-sync'));
  activate?.();
}

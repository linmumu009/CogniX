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
  const names={harness:['选择智能体','Choose harness'],model:['选择模型','Choose model'],settings:['模型设置','Model settings']};
  if (text.textContent!==issue.text) text.textContent=issue.text;
  action.textContent=uiText(...names[issue.action]);
  action.onclick=() => {
    if (selected()?.id!==chat.id || activeIn(chat.id)) return;
    if (issue.action==='harness') chooseHarness();
    else if (issue.action==='settings') manageChatModels(chat);
    else editModel('models');
  };
}

function renderModelButton(chat) {
  const connection = chatConnection(chat.providerId);
  const providerName = connection?.name || chat.providerId;
  const issue = chatRouteIssue(chat,connection);
  const modelName = connectionModelLabel(connection,chat.model) || (chat.providerId
    ? uiText('选择模型','Choose model') : uiText('默认模型','Default model'));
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
  $('currentProvider').hidden=!providerName;
  $('currentProvider').textContent = providerName ? providerName + ' / ' : '';
  $('currentModelName').textContent = modelName;
  $('currentEffort').textContent = effort ? quickEffortLabel(effort) : '';
  const trigger = $('pickModel');
  trigger.dataset.missing = String(Boolean(issue && issue.action!=='harness'));
  trigger.title = [providerName,modelName,$('currentEffort').textContent,issue?.text].filter(Boolean).join(' · ');
  trigger.setAttribute('aria-label',uiText('模型','Model')+' · '+trigger.title);
  renderRouteIssue(chat,issue);
  if ($('modal').open) $('modal').querySelector('.chat-model-picker')?.dispatchEvent(new Event('cognix:picker-sync'));
}

function manageChatModels(chat,listState) {
  openProviderSettings(() => {
    if (selected()?.id===chat.id && selected().harness===chat.harness) editModel('models',{...listState,focus:'manage'});
    else closeModal();
  },chat.providerId || null);
}

function editModel(startPage = 'overview',initialListState = {}) {
  const initial = selected();
  if (!initial) return;
  const {id:chatId,harness} = initial;
  openModal(uiText('选择模型','Choose model'),body => {
    const panel = element('div','chat-model-picker');
    body.append(panel);
    let page = 'overview', native, readKey, reading;
    let listState=initialListState;
    let refreshPage;
    const current = () => {
      const chat = selected();
      return chat?.id === chatId && chat.harness === harness ? chat : null;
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
        if (!current().providerId) {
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
      const routeChanged = ['model','providerId','providerRevision'].some(key =>
        Object.hasOwn(changes,key) && (changes[key] || '') !== (chat[key] || ''));
      if (!chat.messages.length || sameModel || !routeChanged) closeModal();
      updateSettings(changes,{sameModel});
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
        if (!enabledModels(connection).some(item => item.id === model)) {sync();return;}
      }
      const sameRoute = providerId === (chat.providerId || '') && (!chat.providerRevision || revision === chat.providerRevision) && model === chat.model;
      if (sameRoute && manualEffort===undefined) {closeModal();return;}
      const resolve = value => modelDetails(chat.harness,'',value,native).resolved;
      const sameModel = !providerId && !chat.providerId && Boolean(native && resolve(model) && resolve(model) === resolve(chat.model));
      apply(chat,{providerId,providerRevision:revision,model,reasoningEffort:manualEffort ?? (sameModel ? chat.reasoningEffort : '')},sameModel);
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
    function renderOverview() {
      const notice = element('p','picker-empty picker-route-issue');
      notice.hidden = true;
      const modelRow = menuRow(uiText('模型','Model'),'','models');
      const effortRow = menuRow(uiText('推理等级','Reasoning level'),'','effort');
      const remember=button(uiText('设为新对话默认','Set as default for new chats'),'picker-option picker-remember',() => {
        const chat=current();
        if (!chat || remember.getAttribute('aria-disabled')==='true' || chatRouteIssue(chat) || activeIn(chat.id)) return;
        updateSettings({},{remember:true});
      });
      panel.append(notice,modelRow,remember);
      return chat => {
        const issue=chatRouteIssue(chat);
        notice.hidden=!issue;
        notice.textContent=issue?.text || '';
        const title = connectionModelLabel(chatConnection(chat.providerId),chat.model) ||
          (!chat.providerId && native?.model) || (chat.providerId ? uiText('选择模型','Choose model') : uiText('默认模型','Default model'));
        modelRow.querySelector('.picker-row-value').textContent = modelRow.title = title;
        const details=capability(chat), {levels,info}=details;
        const chatProtocol = info?.reasoningAlternativeProtocol === 'openai-chat';
        const pending = !chat.providerId && !levels.length && Boolean(reading);
        if (levels.length || pending || chatProtocol) {
          if (!effortRow.isConnected) remember.before(effortRow);
        } else {
          if (document.activeElement === effortRow) modelRow.focus();
          effortRow.remove();
        }
        effortRow.disabled = levels.length < 2;
        const {effort}=details;
        const value = chatProtocol ? uiText('档位见 Chat Completions','See Chat Completions') :
          pending ? uiText('正在读取…','Loading…') : (levels.length===1 ? uiText('固定 · ','Fixed · ') : '')+quickEffortLabel(effort);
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
      search.dataset.modalFocus = '';
      search.value=listState.query || '';
      search.placeholder = uiText('搜索模型…','Search models…');
      search.setAttribute('aria-label',uiText('搜索模型','Search models'));
      const list = element('div','picker-options');
      const setup = button(uiText('管理模型','Manage models'),'picker-provider-settings',() => {
        const chat=current();
        if (chat && sessionOpen()) manageChatModels(chat,{query:search.value,scroll:list.scrollTop});
      });
      if (listState.focus==='manage') {
        delete search.dataset.modalFocus;
        setup.dataset.modalFocus='';
      }
      setup.prepend(CognixIcon('settings'));
      if (!api?.providers) setup.hidden=true;
      panel.append(search,list,setup);
      const initialScroll=listState.scroll || 0;
      let initialized=false;
      search.oninput = sync;
      return chat => {
        const focused = list.contains(document.activeElement) ? document.activeElement.dataset : null;
        const scroll = initialized ? list.scrollTop : initialScroll;
        const matching = search.value.trim().toLocaleLowerCase();
        const fragment = document.createDocumentFragment();
        function group(name,id,revision,models,manual) {
          const rows = models.filter(model => [name,id,model.id,model.name].some(
            value => value?.toLocaleLowerCase().includes(matching)));
          const showManual = manual && [name,manual,'cli'].some(value => value.toLocaleLowerCase().includes(matching));
          if (!rows.length && !showManual) return;
          const section = element('section','picker-group');
          section.append(element('h3','picker-group-label',name));
          for (const model of rows) {
            const active = (chat.providerId || '') === id && (!chat.providerRevision || chat.providerRevision === revision) && chat.model === model.id;
            const row = choice(model.name || model.id,active,() => chooseModel(id,revision,model.id));
            Object.assign(row.dataset,{provider:id,revision,model:model.id});
            row.title = [name,model.id].filter(Boolean).join(' · ');
            row.setAttribute('aria-label',[model.name || model.id,name].join(' · '));
            section.append(row);
          }
          if (showManual) {
            const edit=button(manual,'picker-option picker-manual-model',() => {
              listState={query:search.value,scroll:list.scrollTop,focus:'manual'};
              show('manual');
            });
            section.append(edit);
          }
          fragment.append(section);
        }
        const connections = compatibleConnections(chat.harness);
        if (!matching && !connections.some(row => enabledModels(row).length)) fragment.append(element('p','picker-empty',uiText(
          '当前智能体没有已配置的供应商模型。可在模型设置中添加。','No provider models are configured for this harness. Add one in Model settings.')));
        for (const row of connections) {
          const duplicateName = row.name && connections.some(other => other.id !== row.id && other.name === row.name);
          group(duplicateName ? row.name+' · '+row.id : row.name || row.id,row.id,row.revision || '',enabledModels(row));
        }
        const cliModels = new Set(native?.visibleModels || []);
        if (!chat.providerId && chat.model && !Object.hasOwn(native?.models || {},chat.model)) cliModels.add(chat.model);
        const defaultLabel = uiText('沿用 CLI 默认模型','Use CLI default model');
        group(provider(chat.harness).name+' · CLI','','',[
          {id:'',name:native?.model ? defaultLabel+' · '+native.model : defaultLabel},
          ...Array.from(cliModels,id => ({id})),
        ],uiText('手动输入 CLI 模型 ID…','Enter CLI model ID…'));
        if (!fragment.childElementCount) fragment.append(element('p','picker-empty',uiText('没有匹配的模型','No matching models')));
        list.replaceChildren(fragment);
        if ($('modal').open) {list.scrollTop = scroll;initialized=true;}
        if (focused) {
          const same = focused.model===undefined ? list.querySelector('.picker-manual-model') :
            Array.from(list.querySelectorAll('.picker-option')).find(row => ['provider','revision','model'].every(key => row.dataset[key] === focused[key]));
          (same || search).focus({preventScroll:true});
        }
      };
    }
    function renderManual() {
      const chat=current();
      const form=element('form','picker-manual-form');
      const input=element('input','modal-input');
      input.id='modelInput';input.pattern=modelPattern;input.maxLength=256;input.autocomplete='off';
      const label=element('label','model-heading',uiText('CLI 模型 ID','CLI model ID'));
      label.htmlFor=input.id;
      input.value=chat.providerId ? '' : chat.model || '';
      const controls=modelControls({context:{chatId,cwd:chat.cwd,projectId:chat.projectId},nativeInput:input});
      const help=element('p','modal-note',uiText('输入 CLI 中已配置的模型 ID。留空使用 CLI 默认模型。',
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
      const list = element('div','picker-options');
      panel.append(list);
      const detail=button(uiText('原始档位','Original levels'),'picker-option picker-original-efforts',() => show('raw-effort'));
      if (!raw) panel.append(detail);
      return chat => {
        const {levels,automatic,activeQuick,quick}=capability(chat);
        if (levels.length < 2) {show('overview','models');return;}
        const focus = list.contains(document.activeElement) ? document.activeElement.dataset.effort : undefined;
        detail.hidden=quick.length===levels.length;
        const active=raw ? levels.includes(chat.reasoningEffort) ? chat.reasoningEffort : automatic || '' : activeQuick;
        list.replaceChildren(...['',...(raw ? levels : quick)].map(effort => {
          const levelLabel=raw ? pickerEffortLabel : quickEffortLabel;
          const label=effort ? levelLabel(effort)+(raw ? ' · '+effort : '') :
            automatic ? uiText('恢复自动','Reset to auto')+' · '+levelLabel(automatic) : pickerEffortLabel('');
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
          list.querySelector('[aria-pressed=true]')).focus({preventScroll:true});
      };
    }
    function sync() {
      const chat = current();
      if (!chat) {if (panel.isConnected && $('modal').open) closeModal();return;}
      if (!chat.providerId || ['models','manual'].includes(page)) readNative(chat);
      refreshPage?.(chat);
    }
    function show(target,returnTo) {
      page = panel.dataset.page = target;
      panel.replaceChildren();
      if (page !== 'overview') {
        const header = element('div','picker-page-header');
        const parent={manual:'models','raw-effort':'effort'}[page] || 'overview';
        const heading={models:['模型','Model'],manual:['手动输入模型','Enter model manually'],'raw-effort':['原始档位','Original levels'],effort:['推理等级','Reasoning level']};
        const back = iconButton('chevron-left',uiText('返回','Back'),'picker-back',() => show(parent,target));
        header.append(back,element('span','',uiText(...heading[page])));
        panel.append(header);
      }
      refreshPage = page === 'models' ? renderModels() : page === 'manual' ? renderManual() :
        page === 'overview' ? renderOverview() : renderEfforts(page==='raw-effort');
      sync();
      const focus = returnTo && panel.querySelector({manual:'.picker-manual-model','raw-effort':'.picker-original-efforts:not([hidden])'}[returnTo] ||
        '[data-open="'+returnTo+'"]:not([hidden]):enabled');
      const first={models:'.picker-search',manual:'#modelInput'}[page] || '[aria-pressed=true],.picker-row:enabled';
      (focus || panel.querySelector('[data-modal-focus]') || panel.querySelector(first))?.focus({preventScroll:true});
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
      if (key === 'Enter' && search) {event.preventDefault();panel.querySelector('.picker-options .picker-option')?.click();return;}
      if (!['ArrowDown','ArrowUp','Home','End'].includes(key) || (search && ['Home','End'].includes(key)) || !rows.length) return;
      event.preventDefault();
      const index = rows.indexOf(event.target);
      const next = key === 'Home' ? 0 : key === 'End' ? rows.length-1 : key === 'ArrowDown' ?
        (index+1)%rows.length : index <= 0 ? rows.length-1 : index-1;
      rows[next].focus();
    });
    show(startPage);
  },{anchor:$('pickModel'),surface:'chat-model-picker'});
}

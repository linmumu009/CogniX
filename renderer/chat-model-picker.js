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

function renderModelButton(chat) {
  const connection = chatConnection(chat.providerId);
  const modelName = connectionModelLabel(connection,chat.model) || uiText('默认模型','Default model');
  const providerName = connection?.name || chat.providerId;
  const installed = availability.get(chat.harness);
  const missing = Boolean(chat.providerId && !connection);
  const stale = connection && chat.providerRevision && connection.revision !== chat.providerRevision;
  const disabled = connection?.models.some(model => model.id === chat.model && model.enabled === false);
  let effort='';
  if (installed?.available && !missing && !stale && !disabled) {
    const native=!chat.providerId && chat.harness==='codex' && CognixModelCapabilities.verifiedVersions.codex.includes(installed.version);
    if (native && !chat.reasoningEffort && api?.codexModelSettings && composerNativeCatalog?.key!==nativeCatalogKey(chat)) {
      const entry={key:nativeCatalogKey(chat)};
      composerNativeCatalog=entry;
      api.codexModelSettings({chatId:chat.id,cwd:chat.cwd,projectId:chat.projectId}).catch(()=>undefined).then(value=>{
        if (composerNativeCatalog!==entry) return;
        entry.value=value;
        if (selected()?.id===chat.id) renderModelButton(selected());
      });
    }
    const catalog=native && composerNativeCatalog?.key===nativeCatalogKey(chat) ? composerNativeCatalog.value : undefined;
    const details=modelDetails(chat.harness,chat.providerId,chat.model,catalog);
    effort=(native && chat.model && chat.reasoningEffort) || selectedEffort(chat.reasoningEffort,details);
  }
  $('currentProvider').textContent = providerName ? providerName + ' / ' : '';
  $('currentModelName').textContent = modelName;
  $('currentEffort').textContent = effort ? quickEffortLabel(effort) : '';
  let hint = '';
  if (missing) hint = uiText('供应商连接不可用','Provider connection unavailable');
  else if (disabled) hint = uiText('已停用，请重新选择模型','Disabled. Select a model again.');
  else if (stale) hint = uiText('连接或模型已更改，请重新选择模型','Connection or model changed. Select a model again.');
  const trigger = $('pickModel');
  trigger.dataset.missing = String(missing);
  trigger.title = [providerName,modelName,$('currentEffort').textContent,hint].filter(Boolean).join(' · ');
  trigger.setAttribute('aria-label',uiText('模型','Model')+' · '+trigger.title);
  if ($('modal').open) $('modal').querySelector('.chat-model-picker')?.dispatchEvent(new Event('cognix:picker-sync'));
}

function editModel() {
  const initial = selected();
  if (!initial) return;
  const {id:chatId,harness} = initial;
  openModal(uiText('选择模型','Choose model'),body => {
    const panel = element('div','chat-model-picker');
    body.append(panel);
    let page = 'overview', native, readKey, reading;
    let refreshPage;
    const current = () => {
      const chat = selected();
      return chat?.id === chatId && chat.harness === harness ? chat : null;
    };
    function sessionOpen() {return panel.isConnected && $('modal').open && current();}
    function readNative(chat) {
      const installed = availability.get(chat.harness);
      if (chat.harness !== 'codex' || !installed?.available || !api?.codexModelSettings ||
          !CognixModelCapabilities.verifiedVersions.codex.includes(installed.version)) {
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
      const row = chatConnection(chat.providerId);
      if (!availability.get(chat.harness)?.available || (chat.providerId &&
          (!compatibleConnections(chat.harness).includes(row) || (chat.providerRevision && row.revision !== chat.providerRevision))))
        return {levels:[]};
      return modelDetails(chat.harness,chat.providerId,chat.model,chat.providerId ? undefined : native);
    }
    function apply(chat,changes,sameModel = false) {
      if (!sessionOpen() || activeIn(chat.id)) return;
      const routeChanged = ['model','providerId','providerRevision'].some(key =>
        Object.hasOwn(changes,key) && (changes[key] || '') !== (chat[key] || ''));
      if (!chat.messages.length || sameModel || !routeChanged) closeModal();
      updateSettings(changes,{sameModel});
    }
    async function chooseModel(providerId,revision,model) {
      let chat = current();
      if (!chat) return;
      if (!providerId && !chat.providerId && chat.messages.length && reading) {
        const key = readKey;
        await reading.catch(() => {});
        if (!sessionOpen() || page !== 'models' || key !== readKey) return;
        chat = current();
      }
      if (providerId) {
        const connection = compatibleConnections(chat.harness).find(row => row.id === providerId && row.revision === revision);
        if (!enabledModels(connection).some(item => item.id === model)) {sync();return;}
      }
      const sameRoute = providerId === (chat.providerId || '') && (!chat.providerRevision || revision === chat.providerRevision) && model === chat.model;
      if (sameRoute) {closeModal();return;}
      const resolve = value => modelDetails(chat.harness,'',value,native).resolved;
      const sameModel = !providerId && !chat.providerId && Boolean(native && resolve(model) && resolve(model) === resolve(chat.model));
      apply(chat,{providerId,providerRevision:revision,model,reasoningEffort:sameModel ? chat.reasoningEffort : ''},sameModel);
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
      const modelRow = menuRow(uiText('模型','Model'),'','models');
      const effortRow = menuRow(uiText('推理等级','Reasoning level'),'','effort');
      panel.append(modelRow);
      return chat => {
        const title = connectionModelLabel(chatConnection(chat.providerId),chat.model) ||
          (!chat.providerId && native?.model) || uiText('默认模型','Default model');
        modelRow.querySelector('.picker-row-value').textContent = modelRow.title = title;
        const details=capability(chat), {levels,info}=details;
        const chatProtocol = info?.reasoningAlternativeProtocol === 'openai-chat';
        const pending = !chat.providerId && !levels.length && Boolean(reading);
        if (levels.length || pending || chatProtocol) {
          if (!effortRow.isConnected) panel.append(effortRow);
        } else {
          if (document.activeElement === effortRow) modelRow.focus();
          effortRow.remove();
        }
        effortRow.disabled = levels.length < 2;
        const effort = selectedEffort(chat.reasoningEffort,details);
        const value = chatProtocol ? uiText('档位见 Chat Completions','See Chat Completions') :
          pending ? uiText('正在读取…','Loading…') : (levels.length===1 ? uiText('固定 · ','Fixed · ') : '')+quickEffortLabel(effort);
        effortRow.querySelector('.picker-row-value').textContent = effortRow.title = value;
      };
    }
    function renderModels() {
      const search = element('input','picker-search');
      search.type = 'search';
      search.placeholder = uiText('搜索模型…','Search models…');
      search.setAttribute('aria-label',uiText('搜索模型','Search models'));
      const list = element('div','picker-options');
      const advanced = button(uiText('更多模型设置','More model settings'),'picker-advanced',() => editModelSettings());
      panel.append(search,list,advanced);
      search.oninput = sync;
      return chat => {
        const focused = list.contains(document.activeElement) ? document.activeElement.dataset : null;
        const scroll = list.scrollTop;
        const matching = search.value.trim().toLocaleLowerCase();
        const fragment = document.createDocumentFragment();
        function group(name,id,revision,models) {
          const rows = models.filter(model => [name,id,model.id,model.name].some(
            value => value?.toLocaleLowerCase().includes(matching)));
          if (!rows.length) return;
          const section = element('section','picker-group');
          section.append(element('h3','picker-group-label',name));
          for (const model of rows) {
            const active = (chat.providerId || '') === id && (!chat.providerRevision || chat.providerRevision === revision) && chat.model === model.id;
            const row = choice(model.name || model.id,active,() => chooseModel(id,revision,model.id));
            Object.assign(row.dataset,{provider:id,revision,model:model.id});
            row.title = [name,model.id].filter(Boolean).join(' · ');
            section.append(row);
          }
          fragment.append(section);
        }
        const connections = compatibleConnections(chat.harness);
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
        ]);
        if (!fragment.childElementCount) fragment.append(element('p','picker-empty',uiText('没有匹配的模型','No matching models')));
        list.replaceChildren(fragment);
        list.scrollTop = scroll;
        if (focused) {
          const same = Array.from(list.querySelectorAll('.picker-option')).find(row =>
            ['provider','revision','model'].every(key => row.dataset[key] === focused[key]));
          (same || search).focus({preventScroll:true});
        }
      };
    }
    function renderEfforts() {
      const list = element('div','picker-options');
      panel.append(list);
      return chat => {
        const details=capability(chat), {levels,automatic}=details;
        if (levels.length < 2) {show('overview','models');return;}
        const active=CognixModelCapabilities.quickEffortFor(selectedEffort(chat.reasoningEffort,details),levels);
        const focus = list.contains(document.activeElement) ? document.activeElement.dataset.effort : undefined;
        list.replaceChildren(...['',...CognixModelCapabilities.quickEfforts(levels)].map(effort => {
          const label=effort ? quickEffortLabel(effort) : automatic ? uiText('恢复自动','Reset to auto')+' · '+quickEffortLabel(automatic) : pickerEffortLabel('');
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
      if (!chat.providerId || page === 'models') readNative(chat);
      refreshPage?.(chat);
    }
    function show(target,returnTo) {
      page = panel.dataset.page = target;
      panel.replaceChildren();
      if (page !== 'overview') {
        const header = element('div','picker-page-header');
        const back = iconButton('chevron-left',uiText('返回','Back'),'picker-back',() => show('overview',target));
        header.append(back,element('span','',page === 'models' ? uiText('模型','Model') : uiText('推理等级','Reasoning level')));
        panel.append(header);
      }
      refreshPage = page === 'models' ? renderModels() : page === 'effort' ? renderEfforts() : renderOverview();
      sync();
      const focus = returnTo && panel.querySelector('[data-open="'+returnTo+'"]:not([hidden]):enabled');
      (focus || panel.querySelector('.picker-search,[aria-pressed=true],.picker-row:enabled'))?.focus({preventScroll:true});
      positionComposerDialog();
    }
    panel.addEventListener('cognix:picker-sync',sync);
    panel.addEventListener('keydown',event => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const key = event.key, search = event.target.matches('.picker-search');
      if ((key === 'Escape' || (key === 'ArrowLeft' && !search)) && page !== 'overview') {
        event.preventDefault();show('overview',page);return;
      }
      if (key === 'ArrowRight' && event.target.matches('.picker-row:enabled')) {
        event.preventDefault();event.target.click();return;
      }
      const rows = Array.from(panel.querySelectorAll('.picker-row:not([hidden]):enabled,.picker-option'));
      if (key === 'Enter' && search && rows.length) {event.preventDefault();rows[0].click();return;}
      if (!['ArrowDown','ArrowUp','Home','End'].includes(key) || (search && ['Home','End'].includes(key)) || !rows.length) return;
      event.preventDefault();
      const index = rows.indexOf(event.target);
      const next = key === 'Home' ? 0 : key === 'End' ? rows.length-1 : key === 'ArrowDown' ?
        (index+1)%rows.length : index <= 0 ? rows.length-1 : index-1;
      rows[next].focus();
    });
    show('overview');
  },{anchor:$('pickModel'),surface:'chat-model-picker'});
}

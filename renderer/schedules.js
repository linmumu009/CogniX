'use strict';

window.CognixSchedules = (() => {
  const t = (zh,en,values) => uiText(zh,en,values);
  const host = () => window.cognix.schedules;
  const dialog = () => $('scheduleDialog');
  const status = message => {$('scheduleStatus').textContent = message;};
  const taskStates = {active:['已启用','Enabled'],paused:['已暂停','Paused'],archived:['已归档','Archived']};
  const runStates = {claimed:['等待运行','Queued'],running:['运行中','Running'],done:['已完成','Completed'],
    failed:['失败','Failed'],cancelled:['已停止','Stopped'],interrupted:['已中断','Interrupted'],skipped:['已跳过','Skipped']};
  let catalog = {tasks:[],runs:[]}, currentId = '', archived = false, editing = false, busy = false, loadId = 0;
  let issuedKey = null;
  const isEvent = type => type === 'unlock' || type === 'webhook';
  const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const clock = (ms,zone) => new Intl.DateTimeFormat(CognixI18n.language,{
    timeZone:zone,dateStyle:'medium',timeStyle:'short',
  }).format(ms);
  const dayName = day => new Intl.DateTimeFormat(CognixI18n.language,{weekday:'long',timeZone:'UTC'})
    .format(Date.UTC(2023,0,1 + day));
  function cadence(trigger) {
    if (trigger.type === 'webhook') return t('签名 Webhook','Signed webhook');
    if (trigger.type === 'unlock') return t('Windows 解锁时','When Windows unlocks');
    if (trigger.type === 'once') return trigger.date+' '+trigger.time;
    return (trigger.type === 'weekly' ? dayName(trigger.weekday) : t('每天','Daily'))+' '+trigger.time;
  }
  function workspaceLabel(route) {
    const project = state.projectCatalog.projects.find(item => item.id === route.projectId);
    return [project?.name || route.projectId,route.cwd || project?.directory].filter(Boolean).join(' · ') ||
      t('本机默认工作目录','Default local workspace');
  }
  function connectionLabel(task) {
    if (task.needsBinding) return t('待绑定本机执行目标','Local execution target required');
    return [provider(task.harness).name,task.providerId ? chatConnection(task.providerId)?.name || task.providerId :
      t('CLI 默认配置','Default CLI configuration'),task.model || t('默认模型','Default model')].join(' · ');
  }
  const busyRun = run => run.status === 'claimed' || run.status === 'running';
  async function refresh() {
    const id = ++loadId;
    const next = await host().list();
    if (id !== loadId || !dialog().open) return;
    catalog = next;
    if (!editing) draw();
  }
  async function perform(action) {
    if (busy) return;
    busy = true;
    const body = $('scheduleBody');
    body.inert = true;status('');
    try {await action();}
    catch (error) {status(providerError(error));}
    finally {
      busy = false;body.inert = false;
      if (dialog().open) {
        try {await refresh();} catch (error) {status(providerError(error));}
      }
    }
  }
  function control(label,onClick,primary=false) {
    return button(label,'dialog-btn'+(primary ? ' primary' : ''),onClick);
  }
  function field(label,control) {
    const holder = element('label','schedule-field');
    const caption = element('span','',label);
    caption.id = 'schedule-caption-'+uid();control.setAttribute('aria-labelledby',caption.id);
    holder.append(caption,control);return holder;
  }
  function select(entries,value) {
    const input=element('select','modal-input');
    for (const [key,label] of entries) input.append(optionFor(String(key),label));
    input.value=String(value);return input;
  }
  function input(type,value) {
    const node=element('input','modal-input');node.type=type;node.value=value;return node;
  }
  function fact(list,label,value) {
    list.append(element('dt','',label),element('dd','',value));
  }
  async function copyValue(value,field) {
    try {await navigator.clipboard.writeText(value);status(t('已复制。','Copied.'));}
    catch {field.focus();field.select();status(t('请按 Ctrl+C 复制。','Press Ctrl+C to copy.'));}
  }
  async function showWebhook(section,task) {
    const info = await host().webhookInfo(task.id);
    if (!section.isConnected || !dialog().open) return;
    section.replaceChildren(element('h4','',t('Webhook 接收','Webhook receiver')));
    const actions=element('div','schedule-actions');
    const change=action => perform(async () => {
      const revision=task.revision;
      const result=await host().changeWebhook({id:task.id,revision,action});
      issuedKey=result.secret && dialog().open && currentId===task.id && !editing ?
        {id:task.id,revision:result.revision,secret:result.secret} : null;
      if (action==='unbind') status(t('已解绑，旧地址和密钥已失效。','Disconnected. The previous endpoint and key have been revoked.'));
    });
    if (info.bound && info.endpoint) {
      const endpoint=input('text',info.endpoint);endpoint.readOnly=true;
      section.append(field(t('本机接收地址','Local endpoint'),endpoint));
      actions.append(control(t('复制地址','Copy endpoint'),() => copyValue(endpoint.value,endpoint)));
    }
    if (info.bound) {
      const note=info.error || (!info.enabled ?
        t('聊天历史已关闭，Webhook 接收已暂停。','Chat history is off. The webhook receiver is paused.') : task.state==='active' ?
        t('正在等待本机发送方投递。','Listening for a local sender.') :
        t('已绑定。启用任务后开始接收事件。','Bound. Enable this task to accept events.'));
      section.append(element('p','modal-note',note));
      if (info.enabled && !info.available) actions.append(control(t('重试监听','Retry listener'),()=>change('retry')));
      const rotate=control(t('更换签名密钥','Rotate signing key'),()=>change('rotate'));
      rotate.disabled=!info.enabled;
      actions.append(rotate,control(t('解绑 Webhook','Disconnect webhook'),()=>change('unbind')));
    } else {
      section.append(element('p','modal-note',info.error || (task.needsBinding ?
        t('请先绑定本机执行目标。','Bind a local execution target first.') :
        t('绑定后可将地址和签名密钥交给本机发送方。','Bind the task to obtain the local endpoint and sender key.'))));
      const bind=control(t('绑定 Webhook','Bind webhook'),()=>change('bind'));
      bind.disabled=!info.enabled || task.needsBinding || task.state==='archived';
      actions.append(bind);
    }
    section.append(actions);
    if (info.bound && issuedKey?.id===task.id && issuedKey.revision===task.revision) {
      const secret=input('password',issuedKey.secret);secret.readOnly=true;secret.autocomplete='off';secret.spellcheck=false;
      const secretActions=element('div','schedule-actions');
      const reveal=control(t('显示密钥','Show key'),()=>{
        const hidden=secret.type==='password';secret.type=hidden ? 'text' : 'password';
        reveal.textContent=hidden ? t('隐藏密钥','Hide key') : t('显示密钥','Show key');
      });
      secretActions.append(reveal,control(t('复制密钥','Copy key'),()=>copyValue(secret.value,secret)),
        control(t('已保存密钥','Key saved'),()=>{issuedKey=null;draw();}));
      section.append(element('p','modal-note',t('请现在保存签名密钥。关闭后需换钥才能取得新密钥。',
        'Save the signing key now. Once dismissed, rotate the key to obtain a new one.')),
        field(t('本次签名密钥','New signing key'),secret),secretActions);
    }
    const protocol=element('details','schedule-hook-protocol');
    protocol.append(element('summary','',t('发送方协议','Sender protocol')),
      element('p','',t('向本机地址 POST 空 JSON 对象 {}。使用 UTC 秒时间戳和每个事件唯一的 ID。签名有效期为五分钟，重试时沿用原事件 ID。',
        'POST an empty JSON object {} to the local endpoint. Use Unix seconds and a unique ID per event. Signatures are valid for five minutes. Reuse the event ID when retrying.')),
      element('pre','','Content-Type: application/json\nX-CogniX-Timestamp: <timestamp>\nX-CogniX-Event-Id: <eventId>\nX-CogniX-Signature: v1=<hex>'),
      element('p','',t('取接收地址最后一段作为 bindingId。用签名密钥的 UTF-8 文本计算 HMAC-SHA256，下列各行用 LF 分隔，最后一行是实际发送的请求体字节。结果使用小写十六进制。',
        'Use the last endpoint path segment as bindingId. Compute HMAC-SHA256 with the UTF-8 key and the following lines joined by LF. Append the exact body bytes on the final line. Encode the result as lowercase hex.')),
      element('pre','','cognix-schedule-webhook-v1\n<bindingId>\n<timestamp>\n<eventId>\n{}'));
    section.append(protocol);
  }
  function draw() {
    const body = $('scheduleBody'), focused = document.activeElement?.dataset.scheduleKey;
    const records = catalog.tasks.filter(task => (task.state === 'archived') === archived);
    const task = records.find(task => task.id === currentId) || records[0];
    currentId = task?.id || '';
    if (issuedKey?.id !== currentId || issuedKey?.revision !== task?.revision) issuedKey=null;
    const tools = element('div','schedule-toolbar');
    const show = select([['live',t('当前任务','Current tasks')],['archived',t('已归档','Archived')]],archived ? 'archived' : 'live');
    show.setAttribute('aria-label',t('筛选计划任务','Filter scheduled tasks'));
    show.onchange=() => {archived=show.value==='archived';status('');draw();};
    const create = control(t('新建计划任务','New scheduled task'),() => editor(null),true);
    create.dataset.scheduleKey='create';show.dataset.scheduleKey='filter';tools.append(show,create);
    body.replaceChildren(tools);
    if (!task) {
      body.append(element('p','schedule-empty',archived ? t('没有已归档的计划任务。','No archived tasks.') :
        t('还没有计划任务。','No scheduled tasks yet.')));return;
    }
    const layout=element('div','schedule-layout'), list=element('nav','schedule-list');
    list.setAttribute('aria-label',t('任务列表','Scheduled task list'));
    for (const item of records) {
      const entry=button('','schedule-item',() => {currentId=item.id;status('');draw();});
      entry.dataset.scheduleKey='task-'+item.id;
      entry.setAttribute('aria-current',String(item.id===task.id));
      entry.append(element('strong','',item.name),element('small','',t(...taskStates[item.state])+' · '+cadence(item.trigger)));
      list.append(entry);
    }
    const detail=element('section','schedule-detail'), actions=element('div','schedule-actions');
    detail.append(element('h3','',task.name),element('p','schedule-instruction',task.prompt));
    const facts=element('dl','schedule-facts');
    fact(facts,t('执行目标','Execution target'),connectionLabel(task));
    if (!task.needsBinding) fact(facts,t('工作区','Workspace'),workspaceLabel(task));
    fact(facts,t('触发条件','Trigger'),cadence(task.trigger)+' · '+task.trigger.timezone);
    if (Number.isFinite(task.nextAt)) fact(facts,t('下次执行','Next run'),clock(task.nextAt,task.trigger.timezone));
    if (!isEvent(task.trigger.type)) fact(facts,t('错过执行时','Missed runs'),task.missed === 'latest' ?
      t('只补最近一次','Run the latest occurrence') : t('跳过','Skip'));
    if (task.needsBinding) detail.append(element('p','modal-note',
      t('从备份导入的任务需要绑定本机执行目标，保存后可手动启用。','Bind a local execution target for this imported task, then enable it.')));
    detail.append(facts);
    const runs=catalog.runs.filter(run=>run.taskId===task.id).sort((a,b)=>b.createdAt-a.createdAt);
    const set = next => perform(async () => {
      await host().updateState({id:task.id,revision:task.revision,state:next});archived=next==='archived';
    });
    if (task.state === 'archived') actions.append(control(t('移回已暂停','Restore as paused'),() => set('paused')));
    else {
      const manual=control(t('立即运行','Run now'),() => perform(async () => {
        await host().manual(task.id,task.manualKey);status(t('已提交手动运行。','Manual run submitted.'));
      }),true);
      manual.disabled=task.state !== 'active' || task.needsBinding || runs.some(busyRun);
      const enable=control(task.state === 'active' ? t('暂停','Pause') : t('启用任务','Enable task'),
        () => set(task.state === 'active' ? 'paused' : 'active'));
      enable.disabled=task.state !== 'active' && (task.needsBinding || (task.trigger.type==='webhook' && !task.webhookBindingId));
      actions.append(manual,enable,control(task.needsBinding ? t('绑定执行目标','Bind execution target') : t('编辑','Edit'),
        () => editor(task)),control(t('归档','Archive'),() => set('archived')));
    }
    actions.append(control(t('分享任务说明','Share task description'),()=>window.CognixCollaboration.share({kind:'task',id:task.id})));
    detail.append(actions);
    if (task.trigger.type==='webhook' && task.state!=='archived') {
      const hook=element('section','schedule-hook');detail.append(hook);
      void showWebhook(hook,task).catch(error => {if (hook.isConnected) hook.textContent=providerError(error);});
    }
    detail.append(element('h4','',t('运行记录','Run history')));
    if (!runs.length) detail.append(element('p','modal-note',t('尚无运行记录。','No runs yet.')));
    const history=element('ol','schedule-runs');
    for (const run of runs) {
      const row=element('li','schedule-run'), summary=element('div','schedule-run-info');
      const source=run.source==='manual' ? t('手动','Manual') : run.source==='webhook' ? 'Webhook' : run.source==='event' ?
        t('Windows 解锁','Windows unlock') : t('定时','Scheduled');
      summary.append(element('strong','',t(...(runStates[run.status] || [run.status,run.status]))+' · '+source),
        element('small','',clock(run.dueAt ?? run.createdAt,task.trigger.timezone)+' · '+task.trigger.timezone));
      if (run.detail) summary.append(element('p','schedule-run-note',run.detail));
      row.append(summary);
      if (run.chatId) {
        const jump=control(busyRun(run) ? t('查看进度','View progress') : t('打开结果','Open result'),
          () => perform(async () => {await host().openResult(run.id);dialog().close();}));
        jump.dataset.scheduleKey='run-'+run.id;row.append(jump);
      }
      history.append(row);
    }
    detail.append(history);layout.append(list,detail);body.append(layout);
    if (focused) Array.from(body.querySelectorAll('[data-schedule-key]')).find(el => el.dataset.scheduleKey===focused)?.focus({preventScroll:true});
  }
  function editor(task) {
    issuedKey=null;editing=true;status('');
    const chat = selected() || {}, origin = task && !task.needsBinding ? task : chat;
    const form=element('form','schedule-form'), name=input('text',task?.name || '');
    name.required=true;name.maxLength=120;
    const prompt=element('textarea','modal-input');prompt.value=task?.prompt || '';prompt.required=true;prompt.rows=3;
    form.append(element('h3','',task ? t('编辑计划任务','Edit scheduled task') : t('新建计划任务','New scheduled task')),
      field(t('任务名称','Task name'),name),field(t('任务指令','Task instructions'),prompt));
    const grid=element('div','schedule-grid'), previous=task?.trigger || {};
    const type=select([['daily',t('每天','Daily')],['weekly',t('每周','Weekly')],['once',t('仅一次','Once')],
      ['unlock',t('Windows 解锁时','When Windows unlocks')],['webhook',t('签名 Webhook','Signed webhook')]],previous.type || 'daily');
    const zone=input('text',previous.timezone || localZone());zone.required=true;zone.setAttribute('list','schedule-zones');
    const zones=element('datalist');zones.id='schedule-zones';
    for (const name of new Set([localZone(),'UTC',...(Intl.supportedValuesOf?.('timeZone') || [])])) zones.append(optionFor(name,name));
    const time=input('time',previous.time || '09:00'), date=input('date',previous.date || '');
    const weekday=select(Array.from({length:7},(_,i)=>[i,dayName(i)]),previous.weekday ?? 1);
    const missed=select([['skip',t('跳过','Skip')],['latest',t('只补最近一次','Run the latest occurrence')]],task?.missed || 'skip');
    const at=field(t('当地时间','Local time'),time), day=field(t('日期','Date'),date), week=field(t('星期','Weekday'),weekday);
    const catchup=field(t('错过执行时','Missed runs'),missed);
    const behavior=element('p','modal-note');
    const updateTrigger=() => {
      at.hidden=catchup.hidden=isEvent(type.value);time.required=!at.hidden;
      day.hidden=type.value!=='once';date.required=!day.hidden;week.hidden=type.value!=='weekly';
      if (!task) submit.textContent=type.value==='webhook' ? t('创建计划','Create task') : t('创建并启用','Create and enable');
      behavior.textContent=type.value==='webhook' ?
        t('保存后绑定本机 Webhook 并启用任务。事件只触发在这里填写的指令、智能体和工作区。修改这些执行设置需要重新绑定。',
          'After saving, bind a local webhook and enable the task. Events trigger the instructions, agent and workspace configured here. Changing execution settings requires a new binding.') :
        type.value==='unlock' ?
        t('CogniX 运行期间，Windows 锁屏后解锁会触发一次。退出期间的解锁会跳过。','Each Windows lock followed by an unlock triggers one run while CogniX is open. Unlocks during shutdown are skipped.') :
        t('CogniX 在本机运行时按时触发。关闭或休眠期间错过的执行，在下次启动或唤醒时按所选规则处理。','Schedules run locally while CogniX is open. On startup or wake, the missed-run setting applies.');
    };
    type.onchange=updateTrigger;
    grid.append(field(t('频率','Frequency'),type),field(t('时区','Time zone'),zone),day,week,at,catchup);
    form.append(grid,zones,behavior);
    const target=element('fieldset','schedule-target');
    target.append(element('legend','',t('执行目标','Execution target')));
    const harness=select(providers.map(p=>[p.id,p.name]),origin.harness || 'codex');
    const route=element('div','schedule-route');
    const model=input('text','');model.maxLength=256;model.pattern=modelPattern;
    const nativeModel=field(t('CLI 模型 ID（可留空）','CLI model ID (optional)'),model);
    let picker;
    function updateConnection() {
      const initial=harness.value===origin.harness ? origin : {};
      model.value=initial.providerId ? '' : initial.model || '';
      picker=connectionPicker(harness.value,initial.providerId,initial.model,choice => {
        nativeModel.hidden=Boolean(choice.providerId);
      },task && !task.needsBinding ? initial.providerRevision : undefined);
      route.replaceChildren(picker.container,nativeModel);
    }
    harness.onchange=updateConnection;updateConnection();
    const choices=new Map();
    if (task && !task.needsBinding) choices.set('saved',task);
    choices.set('chat',chat);choices.set('default',{});
    const destinations=select([...choices].map(([key,value])=>[key,(key==='saved' ? t('任务原工作区','Saved workspace') :
      key==='chat' ? t('当前聊天','Current chat') : t('本机','Local'))+' · '+workspaceLabel(value)]),choices.keys().next().value);
    target.append(field(t('执行智能体','Agent'),harness),route,field(t('工作区','Workspace'),destinations));
    const actions=element('div','dialog-actions');
    const cancel=control(t('取消','Cancel'),() => {editing=false;status('');draw();});
    const submit=element('button','dialog-btn primary',task?.needsBinding ? t('绑定并保存','Bind and save') :
      task ? t('保存更改','Save changes') : t('创建并启用','Create and enable'));
    submit.type='submit';actions.append(cancel,submit);form.append(target,actions);updateTrigger();
    form.onsubmit=event => {
      event.preventDefault();
      const trigger={type:type.value,timezone:zone.value.trim()};
      if (!isEvent(type.value)) trigger.time=time.value;
      if (type.value === 'once') trigger.date=date.value;
      if (type.value === 'weekly') trigger.weekday=Number(weekday.value);
      const dest=choices.get(destinations.value), choice=picker.selection();
      if (choice.providerId && (!choice.model || !choice.providerRevision)) {
        status(t('请为此智能体选择可用的连接和模型。','Choose an available connection and model for this agent.'));return;
      }
      const data={name:name.value.trim(),prompt:prompt.value.trim(),trigger,missed:isEvent(type.value) ? 'skip' : missed.value,
        harness:harness.value,providerId:choice.providerId,providerRevision:choice.providerRevision,
        model:choice.providerId ? choice.model : model.value.trim(),projectId:dest.projectId || null,cwd:dest.cwd || ''};
      if (task) Object.assign(data,{id:task.id,revision:task.revision,bind:task.needsBinding===true});
      void perform(async () => {
        const saved=await host().save(data);
        currentId=saved.id || task?.id || '';archived=false;editing=false;
        status(task?.needsBinding ? t('已绑定，可启用此任务。','Bound. You can now enable this task.') : t('计划任务已保存。','Scheduled task saved.'));
      });
    };
    $('scheduleBody').replaceChildren(form);name.focus();
  }
  async function open() {
    issuedKey=null;editing=false;status('');$('scheduleBody').replaceChildren();
    if (!dialog().open) dialog().showModal();
    try {await refreshProviderConnections();await refresh();}
    catch (error) {status(providerError(error));}
  }
  document.getElementById('openSchedules').onclick=open;
  document.getElementById('closeSchedules').onclick=() => dialog().close();
  document.getElementById('scheduleDialog').addEventListener('close',()=>{
    if (!dialog().open) {issuedKey=null;$('scheduleBody').replaceChildren();}
  });
  function refreshIfOpen() {
    if (dialog().open) void refresh().catch(error=>status(providerError(error)));
  }
  window.cognix?.schedules?.onChanged(refreshIfOpen);
  window.cognix?.privacy?.onChanged(refreshIfOpen);
  return {open};
})();

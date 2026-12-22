'use strict';

window.CognixSchedules = (() => {
  const t = (zh,en,values) => uiText(zh,en,values);
  const host = () => window.cognix.schedules;
  const dialog = () => $('scheduleDialog');
  function status(message,error = false) {
    const node = $('scheduleStatus');
    node.dataset.error=String(error);
    node.textContent=message;
  }
  const taskStates = {active:['已启用','Enabled'],paused:['已暂停','Paused'],archived:['已归档','Archived']};
  const runStates = {claimed:['等待运行','Queued'],running:['运行中','Running'],done:['已完成','Completed'],
    failed:['失败','Failed'],cancelled:['已停止','Stopped'],interrupted:['已中断','Interrupted'],skipped:['已跳过','Skipped']};
  const filters = [
    ['live','当前任务','Current tasks'],['active','已启用','Enabled'],
    ['paused','已暂停','Paused'],['archived','已归档','Archived'],
  ];
  let catalog = {tasks:[],runs:[]}, currentId = '', filter = 'live', query = '', editing = false, busy = false, loadId = 0;
  let listView, returnFocus;
  let issuedKey = null;
  let targetCheck = 0, checkingConnections = false, connectionReadError = false;
  let runLimit = 20;
  const expandedRuns = new Set();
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
    const directory=route.cwd || (route.projectId && t('项目托管工作目录','Managed project workspace'));
    return [project?.name || route.projectId,directory].filter(Boolean).join(' · ') ||
      t('本机默认工作目录','Default local workspace');
  }
  function connectionLabel(task) {
    if (task.needsBinding) return t('待绑定本机执行目标','Local execution target required');
    return [provider(task.harness).name,task.providerId ? chatConnection(task.providerId)?.name || task.providerId :
      t('CLI 默认配置','Default CLI configuration'),task.model || t('默认模型','Default model')].join(' · ');
  }
  const busyRun = run => run.status === 'claimed' || run.status === 'running';
  const canRetry = run => run.status === 'failed' || run.status === 'interrupted';
  const runStateLabel = run => t(...(runStates[run.status] || [run.status,run.status]));
  const matchesFilter = task => filter === 'live' ? task.state !== 'archived' : filter === task.state;
  function targetIssue(task) {
    if (window.CognixPrivacy?.settings.historyEnabled === false)
      return t('聊天历史已关闭，计划任务无法启动。','Chat history is off. Scheduled tasks cannot start.');
    if (task.needsBinding) return '';
    if (task.projectId && !state.projectCatalog.projects.some(project=>project.id===task.projectId))
      return t('原项目已不可用。请在编辑计划时重选工作区。','The original project is unavailable. Edit the task to choose another workspace.');
    if (!availability.has(task.harness) && detectionError)
      return t('未能检测所选智能体。','Could not detect the selected agent.');
    if (task.providerId && checkingConnections) return t('正在检查模型连接…','Checking the model connection…');
    if (task.providerId && connectionReadError)
      return t('无法读取模型连接，请重新打开计划任务检查。','Could not read model connections. Reopen Scheduled tasks to check again.');
    return chatRouteIssue(task)?.text || '';
  }
  function runTime(ms,zone) {
    if (!Number.isFinite(ms) || !Number.isFinite(new Date(ms).getTime())) return t('未知时间','Unknown time');
    const time=element('time','',clock(ms,zone)+' · '+zone);
    time.dateTime=new Date(ms).toISOString();
    return time;
  }
  function nextRun(task) {
    if (task.state === 'archived') return t('计划已归档','Task is archived');
    if (task.needsBinding) return t('等待绑定本机执行目标','Waiting for a local execution target');
    if (task.state === 'paused') return t('暂停期间不执行','Paused');
    if (Number.isFinite(task.nextAt)) return runTime(task.nextAt,task.trigger.timezone);
    if (task.trigger.type === 'webhook') return t('等待签名 Webhook','Waiting for a signed webhook');
    if (task.trigger.type === 'unlock') return t('等待 Windows 解锁','Waiting for Windows to unlock');
    return t('没有下一次执行','No upcoming run');
  }
  async function refresh(focusKey) {
    const id = ++loadId;
    const next = await host().list();
    if (id !== loadId || !dialog().open) return;
    catalog = next;
    if (!editing && !busy) draw(focusKey);
  }
  async function perform(action,onError) {
    if (busy) return;
    busy = true;
    const body = $('scheduleBody');
    const control = body.contains(document.activeElement) ? document.activeElement : null;
    const key = control?.dataset.scheduleKey;
    body.inert = true;body.setAttribute('aria-busy','true');status('');
    let failure;
    try {await action();}
    catch (error) {failure=providerError(error);}
    finally {
      busy = false;body.inert = false;body.removeAttribute('aria-busy');
      if (dialog().open) {
        try {await refresh(key || (!editing && onError ? 'edit' : null));}
        catch (error) {status(providerError(error),true);}
        if (failure) {
          if (onError && editing) onError(failure);
          else status(failure,true);
        }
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
    const detail=element('dd');detail.append(value);
    list.append(element('dt','',label),detail);
  }
  function runTile(icon,label,value,sub) {
    const tile=element('div','schedule-next');
    const content=element('strong','');content.append(value);
    tile.append(CognixIcon(icon),element('span','',label),content);
    if (sub) tile.append(element('small','',sub));
    return tile;
  }
  function submitRun(task,run) {
    return perform(async () => {
      await host().manual(task.id,run ? {key:task.manualKey,retryOf:run.id} : task.manualKey);
      status(run ? t('已提交重试，将使用计划的当前设置。','Retry submitted with the current task settings.') :
        t('已提交手动运行。','Manual run submitted.'));
    });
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
      const endpoint=input('text',info.endpoint);endpoint.dataset.private='';endpoint.readOnly=true;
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
      const secret=input('password',issuedKey.secret);secret.dataset.private='';secret.readOnly=true;secret.autocomplete='off';secret.spellcheck=false;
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
  function scheduleList() {
    const body = $('scheduleBody');
    if (listView?.panel.isConnected) return listView;
    const tools = element('div','schedule-toolbar');
    const find = input('search',query);
    find.placeholder=t('搜索计划任务','Search scheduled tasks');
    find.setAttribute('aria-label',find.placeholder);
    find.dataset.scheduleKey='search';
    const search = element('div','schedule-search');
    search.append(CognixIcon('search'),find);
    const show = select(filters.map(([id,zh,en]) => [id,t(zh,en)]),filter);
    show.setAttribute('aria-label',t('筛选计划任务','Filter scheduled tasks'));
    show.dataset.scheduleKey='filter';
    show.onchange=() => {filter=show.value;status('');draw();};
    find.oninput=event => {
      if (event.isComposing) return;
      query=find.value;status('');draw();
    };
    find.oncompositionend=() => {query=find.value;status('');draw();};
    const create = control(t('新建计划任务','New scheduled task'),() => editor(null),true);
    create.dataset.scheduleKey='create';
    tools.append(search,show,create);
    const panel=element('div');
    body.replaceChildren(tools,panel);
    listView={find,show,panel,create};
    return listView;
  }
  function draw(focusKey) {
    const body = $('scheduleBody'), focused = focusKey || document.activeElement?.dataset.scheduleKey;
    const {find,show,panel,create} = scheduleList();
    create.disabled=checkingConnections;
    const listOffset = panel.querySelector('.schedule-list')?.scrollTop || 0;
    if (find.value !== query && find !== document.activeElement) find.value=query;
    if (show.value !== filter) show.value=filter;
    const needle=query.trim().toLocaleLowerCase();
    const records = catalog.tasks.filter(task => matchesFilter(task) &&
      (!needle || task.name.toLocaleLowerCase().includes(needle)));
    const task = records.find(task => task.id === currentId) || records[0];
    if (task && task.id!==currentId) {currentId=task.id;runLimit=20;}
    if (!task || issuedKey?.id !== currentId || issuedKey?.revision !== task.revision) issuedKey=null;
    function restoreFocus() {
      if (!focused || [find,show].includes(document.activeElement)) return;
      const next = [...body.querySelectorAll('[data-schedule-key]')].find(el =>
        el.dataset.scheduleKey === focused && !el.disabled);
      (next || panel.querySelector('[aria-current=true]') || find).focus({preventScroll:true});
    }
    if (!task) {
      const empty = element('div','schedule-empty');
      const title = needle ? t('没有符合条件的计划','No matching tasks') : ({
        archived:t('没有已归档的计划任务。','No archived tasks.'),
        active:t('没有已启用的计划任务。','No enabled tasks.'),
        paused:t('没有已暂停的计划任务。','No paused tasks.'),
      })[filter] || t('还没有计划任务。','No scheduled tasks yet.');
      empty.append(CognixIcon('calendar'),element('strong','',title));
      panel.replaceChildren(empty);restoreFocus();return;
    }
    const layout=element('div','schedule-layout'), list=element('nav','schedule-list');
    list.setAttribute('aria-label',t('任务列表','Scheduled task list'));
    for (const item of records) {
      const entry=button('','schedule-item',() => {if (currentId!==item.id) runLimit=20;currentId=item.id;status('');draw();});
      entry.dataset.scheduleKey='task-'+item.id;
      entry.setAttribute('aria-current',String(item.id===task.id));
      const label=element('span','schedule-item-copy');
      label.append(element('strong','',item.name),element('small','',cadence(item.trigger)));
      entry.append(label,stateTag(item.state));
      list.append(entry);
    }
    const detail=element('section','schedule-detail'), actions=element('div','schedule-actions');
    const heading = element('div','schedule-detail-title');
    heading.append(element('h3','',task.name),stateTag(task.state));
    const runs=catalog.runs.filter(run=>run.taskId===task.id).sort((a,b)=>b.createdAt-a.createdAt);
    const recent=runs[0];
    const issue=targetIssue(task), runDisabled=task.state!=='active' || task.needsBinding || Boolean(issue) || runs.some(busyRun);
    const timing=element('div','schedule-run-overview');
    timing.append(runTile('calendar',t('下次执行','Next run'),nextRun(task)),
      runTile('history',t('最近一轮','Latest run'),recent ? runTime(recent.dueAt ?? recent.createdAt,recent.timezone || task.trigger.timezone) :
        t('尚无运行记录','No runs yet'),recent && runStateLabel(recent)));
    detail.append(heading,timing);
    if (issue) detail.append(element('p','schedule-route-issue',issue));
    const facts=element('dl','schedule-facts');
    fact(facts,t('执行目标','Execution target'),connectionLabel(task));
    if (!task.needsBinding) fact(facts,t('工作区','Workspace'),workspaceLabel(task));
    fact(facts,t('触发条件','Trigger'),cadence(task.trigger));
    fact(facts,t('计划时区','Schedule time zone'),task.trigger.timezone);
    if (!isEvent(task.trigger.type)) fact(facts,t('错过执行时','Missed runs'),task.missed === 'latest' ?
      t('只补最近一次','Run the latest occurrence') : t('跳过','Skip'));
    if (task.needsBinding) detail.append(element('p','modal-note',
      t('从备份导入的任务需要绑定本机执行目标，保存后可手动启用。','Bind a local execution target for this imported task, then enable it.')));
    const instructions=element('details','schedule-instructions');
    instructions.append(element('summary','',t('任务指令','Task instructions')),element('p','schedule-instruction',task.prompt));
    instructions.open=expandedRuns.has('task-'+task.id);
    instructions.firstElementChild.dataset.scheduleKey='instructions';
    instructions.addEventListener('toggle',()=>rememberDisclosure(instructions,'task-'+task.id));
    detail.append(facts,instructions);
    const set = next => perform(async () => {
      await host().updateState({id:task.id,revision:task.revision,state:next});
      if (next==='archived' || filter==='archived') filter=next==='archived' ? 'archived' : 'live';
      else if (filter !== 'live') filter=next;
    });
    if (task.state === 'archived') {
      const restore = control(t('移回已暂停','Restore as paused'),() => set('paused'));
      restore.dataset.scheduleKey='toggle';actions.append(restore);
    }
    else {
      const manual=control(t('立即运行','Run now'),() => submitRun(task),true);
      manual.disabled=runDisabled;
      const enable=control(task.state === 'active' ? t('暂停','Pause') : t('启用任务','Enable task'),
        () => set(task.state === 'active' ? 'paused' : 'active'),task.state==='paused');
      manual.dataset.scheduleKey='manual';enable.dataset.scheduleKey='toggle';
      enable.disabled=task.state !== 'active' && (task.needsBinding || (task.trigger.type==='webhook' && !task.webhookBindingId));
      const edit=control(task.needsBinding ? t('绑定执行目标','Bind execution target') : t('编辑','Edit'),() => editor(task));
      edit.dataset.scheduleKey='edit';
      edit.disabled=checkingConnections;
      const archive=control(t('归档','Archive'),() => set('archived'));archive.dataset.scheduleKey='archive';
      actions.append(manual,enable,edit,archive);
    }
    actions.append(control(t('分享任务说明','Share task description'),()=>window.CognixCollaboration.share({kind:'task',id:task.id})));
    detail.append(actions);
    if (task.trigger.type==='webhook' && task.state!=='archived') {
      const hook=element('section','schedule-hook');detail.append(hook);
      void showWebhook(hook,task).catch(error => {if (hook.isConnected) hook.textContent=providerError(error);});
    }
    const activity=element('section','schedule-history'), historyTitle=element('h4','',t('运行记录','Run history'));
    historyTitle.id='scheduleRunHeading';activity.setAttribute('aria-labelledby',historyTitle.id);
    activity.append(historyTitle);
    if (!runs.length) activity.append(element('p','modal-note',t('尚无运行记录。','No runs yet.')));
    const history=element('ol','schedule-runs');
    for (const run of runs.slice(0,runLimit)) {
      const row=element('li','schedule-run'), summary=element('div','schedule-run-info');
      const zone=run.timezone || task.trigger.timezone;
      const source=run.retryOf ? t('重试','Retry') : run.source==='manual' ? t('手动','Manual') : run.source==='webhook' ? 'Webhook' : run.source==='event' ?
        t('Windows 解锁','Windows unlock') : t('定时','Scheduled');
      const badge = element('span','schedule-tag',runStateLabel(run));
      badge.dataset.state = run.status;
      const summaryTitle=element('div','schedule-run-title');
      summaryTitle.append(badge,element('strong','',source));
      const due=element('small');due.append(runTime(run.dueAt ?? run.createdAt,zone));
      summary.append(summaryTitle,due);
      if (run.detail) summary.append(element('p','schedule-run-note',run.detail));
      const more=element('details','schedule-run-details');
      const expand=element('summary','',t('执行详情','Execution details'));
      expand.dataset.scheduleKey='details-'+run.id;
      more.open=expandedRuns.has(run.id);
      more.addEventListener('toggle',()=>rememberDisclosure(more,run.id));
      const actual=element('dl','schedule-facts');
      if (run.startedAt != null) fact(actual,t('开始','Started'),runTime(run.startedAt,zone));
      if (run.finishedAt != null) fact(actual,t('结束','Finished'),runTime(run.finishedAt,zone));
      if (run.target) {
        fact(actual,t('执行目标','Execution target'),connectionLabel(run.target));
        fact(actual,t('工作区','Workspace'),workspaceLabel(run.target));
      } else fact(actual,t('执行目标','Execution target'),t('此记录未保存执行目标','No execution target saved for this run'));
      const origin=run.retryOf && runs.find(item=>item.id===run.retryOf);
      if (origin) fact(actual,t('重试来源','Retried run'),runTime(origin.dueAt ?? origin.createdAt,origin.timezone || task.trigger.timezone));
      if (!run.timezone) fact(actual,t('显示时区','Display time zone'),t('按计划当前时区显示旧记录','Older record shown in the current schedule time zone'));
      more.append(expand,actual);summary.append(more);
      row.append(summary);
      const runActions=element('div','schedule-actions schedule-run-actions');
      if (run.chatId) {
        const jump=control(busyRun(run) ? t('查看进度','View progress') : t('打开结果','Open result'),
          () => perform(async () => {await host().openResult(run.id);dialog().close();}));
        jump.dataset.scheduleKey='run-'+run.id;runActions.append(jump);
      }
      if (canRetry(run) && task.state!=='archived') {
        const retry=control(t('重试','Retry'),()=>submitRun(task,run));
        retry.dataset.scheduleKey='retry-'+run.id;
        retry.disabled=runDisabled;
        retry.title=issue || (task.state==='paused' ? t('启用计划后可重试。','Enable the task to retry.') :
          runs.some(busyRun) ? t('请等待当前运行结束。','Wait for the current run to finish.') :
          t('保留旧记录，并按当前计划设置另开一轮。','Keep the original record and start a new run using the current task settings.'));
        runActions.append(retry);
      }
      if (runActions.childElementCount) row.append(runActions);
      history.append(row);
    }
    if (runs.length) activity.append(history);
    if (runs.length>runLimit) {
      const nextPage=control(t('显示更多运行记录','Show more runs'),()=>{
        const first=runs[runLimit];runLimit+=20;draw('details-'+first.id);
        body.querySelector('[data-schedule-key="details-'+first.id+'"]')?.scrollIntoView({block:'nearest'});
      });
      activity.append(nextPage);
    }
    detail.append(activity);
    layout.append(list,detail);panel.replaceChildren(layout);list.scrollTop=listOffset;
    restoreFocus();
  }
  function rememberDisclosure(node,key) {
    if (!node.isConnected) return;
    if (node.open) expandedRuns.add(key);else expandedRuns.delete(key);
  }
  function stateTag(state) {
    const badge = element('span','schedule-tag',t(...taskStates[state]));
    badge.dataset.state=state;
    return badge;
  }
  function editor(task) {
    issuedKey=null;editing=true;status('');
    const chat = selected() || {}, origin = task && !task.needsBinding ? task : chat;
    const form=element('form','schedule-form'), name=input('text',task?.name || '');
    name.required=true;name.maxLength=120;
    const prompt=element('textarea','modal-input');prompt.value=task?.prompt || '';prompt.required=true;prompt.rows=3;
    form.append(element('h3','',task ? t('编辑计划任务','Edit scheduled task') : t('新建计划任务','New scheduled task')));
    if (task && !task.needsBinding) {
      const effects=element('p','schedule-edit-effects',t(
        '保存后，下次触发使用新设置，尚未开始的派发会取消。正在运行的一轮会继续使用原设置，已有记录保留。',
        'After saving, future runs use the new settings and queued runs are cancelled. Any run already in progress keeps its original settings. Run history is retained.'));
      effects.id='scheduleEditEffects';form.append(effects);
    }
    form.append(field(t('任务名称','Task name'),name),field(t('任务指令','Task instructions'),prompt));
    const timing=element('fieldset','schedule-target schedule-timing');
    timing.append(element('legend','',t('时间与频率','Time and frequency')));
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
    timing.append(grid,zones,behavior);form.append(timing);
    const target=element('fieldset','schedule-target');
    target.append(element('legend','',t('执行目标','Execution target')));
    const harness=select(providers.map(p=>[p.id,p.name]),origin.harness || 'codex');
    const route=element('div','schedule-route');
    const model=input('text','');model.maxLength=256;model.pattern=modelPattern;
    const nativeModel=field(t('CLI 模型 ID（可留空）','CLI model ID (optional)'),model);
    const effort=element('div','model-effort-field');
    effort.append(element('span','model-effort-caption',t('思考强度','Reasoning effort')),
      element('span','model-effort-status',t('计划任务沿用执行连接的默认值','Scheduled tasks use the execution connection’s default')));
    let picker;
    function updateConnection() {
      const initial=harness.value===origin.harness ? origin : {};
      model.value=initial.providerId ? '' : initial.model || '';
      model.pattern=CognixModelCapabilities.modelIdPattern(harness.value);
      picker=connectionPicker(harness.value,initial.providerId,initial.model,choice => {
        nativeModel.hidden=Boolean(choice.providerId);
      },task && !task.needsBinding ? initial.providerRevision : undefined);
      route.replaceChildren(picker.container,nativeModel,effort);
    }
    harness.onchange=updateConnection;updateConnection();
    const choices=new Map();
    if (task && !task.needsBinding) choices.set('saved',task);
    choices.set('chat',chat);choices.set('default',{});
    const destinations=select([...choices].map(([key,value])=>[key,(key==='saved' ? t('任务原工作区','Saved workspace') :
      key==='chat' ? t('当前聊天','Current chat') : t('本机','Local'))+' · '+workspaceLabel(value)]),choices.keys().next().value);
    target.append(field(t('执行智能体','Agent'),harness),route,field(t('工作区','Workspace'),destinations));
    const feedback=element('p','schedule-form-error');
    feedback.tabIndex=-1;feedback.id='scheduleFormError';
    feedback.setAttribute('role','alert');
    feedback.hidden=true;
    function showError(message) {
      feedback.hidden=false;
      feedback.textContent=message;
      feedback.focus();
    }
    const actions=element('div','dialog-actions schedule-editor-actions');
    const cancel=control(t('取消','Cancel'),() => {
      editing=false;status('');dialog().scrollTop=0;draw(task ? 'edit' : 'create');
    });
    const submit=element('button','dialog-btn primary',task?.needsBinding ? t('绑定并保存','Bind and save') :
      task ? t('保存更改','Save changes') : t('创建并启用','Create and enable'));
    submit.type='submit';submit.setAttribute('aria-describedby',task && !task.needsBinding ? 'scheduleEditEffects '+feedback.id : feedback.id);
    actions.append(cancel,submit);
    const footer=element('div','schedule-editor-footer');footer.append(feedback,actions);
    form.append(target,footer);updateTrigger();
    form.onsubmit=event => {
      event.preventDefault();
      feedback.hidden=true;feedback.textContent='';
      const trigger={type:type.value,timezone:zone.value.trim()};
      if (!isEvent(type.value)) trigger.time=time.value;
      if (type.value === 'once') trigger.date=date.value;
      if (type.value === 'weekly') trigger.weekday=Number(weekday.value);
      const dest=choices.get(destinations.value), choice=picker.selection();
      if (choice.providerId && (!choice.model || !choice.providerRevision)) {
        showError(t('请为此智能体选择可用的连接和模型。','Choose an available connection and model for this agent.'));return;
      }
      const data={name:name.value.trim(),prompt:prompt.value.trim(),trigger,missed:isEvent(type.value) ? 'skip' : missed.value,
        harness:harness.value,providerId:choice.providerId,providerRevision:choice.providerRevision,
        model:choice.providerId ? choice.model : model.value.trim(),projectId:dest.projectId || null,cwd:dest.cwd || ''};
      if (task) Object.assign(data,{id:task.id,revision:task.revision,bind:task.needsBinding===true});
      void perform(async () => {
        const saved=await host().save(data);
        currentId=saved.id || task?.id || '';
        if (!task || filter==='archived') filter='live';
        if (!data.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) query='';
        editing=false;dialog().scrollTop=0;
        status(task?.needsBinding ? t('已绑定，可启用此任务。','Bound. You can now enable this task.') : t('计划任务已保存。','Scheduled task saved.'));
      },showError);
    };
    $('scheduleBody').replaceChildren(form);dialog().scrollTop=0;name.focus({preventScroll:true});
  }
  async function open() {
    issuedKey=null;editing=false;status('');
    const pending=element('p','schedule-empty',t('正在读取计划任务…','Loading scheduled tasks…'));
    pending.setAttribute('role','status');$('scheduleBody').replaceChildren(pending);
    if (!dialog().open) {
      returnFocus=document.activeElement;dialog().showModal();
    }
    const check=++targetCheck;
    checkingConnections=true;connectionReadError=false;
    void Promise.allSettled([refreshProviderConnections(),!availability.size && detect()]).then(([connections])=>{
      if (check!==targetCheck || !dialog().open) return;
      checkingConnections=false;connectionReadError=connections.status==='rejected';
      if (!editing && !busy && listView?.panel.isConnected) draw();
    });
    try {await refresh();}
    catch (error) {
      if (!dialog().open) return;
      const retry=control(t('重新加载','Reload'),open);
      const empty=element('div','schedule-empty');
      empty.append(element('strong','',t('无法读取计划任务','Could not load scheduled tasks')),retry);
      $('scheduleBody').replaceChildren(empty);status(providerError(error),true);
    }
  }
  document.getElementById('openSchedules').onclick=open;
  document.getElementById('closeSchedules').onclick=() => dialog().close();
  document.getElementById('scheduleDialog').addEventListener('close',()=>{
    if (dialog().open) return;
    const source=returnFocus;
    loadId++;targetCheck++;returnFocus=null;issuedKey=null;listView=null;expandedRuns.clear();$('scheduleBody').replaceChildren();
    if (!document.querySelector('dialog[open]') && (document.activeElement===document.body || dialog().contains(document.activeElement)))
      source?.focus({preventScroll:true});
  });
  function refreshIfOpen() {
    if (dialog().open) void refresh().catch(error=>status(providerError(error),true));
  }
  window.cognix?.schedules?.onChanged(refreshIfOpen);
  window.cognix?.privacy?.onChanged(refreshIfOpen);
  document.addEventListener('cognix-providers-changed',()=>{connectionReadError=false;refreshIfOpen();});
  document.addEventListener('cognix-projects-changed',refreshIfOpen);
  return {open};
})();

'use strict';

window.CognixRemote = (() => {
  const t=(zh,en)=>uiText(zh,en);
  const api=()=>window.cognix.remote;
  const dialog=()=>$('remoteDialog');
  const body=()=>$('remoteBody');
  const status=value=>{$('remoteStatus').textContent=value;};
  const control=(label,act,primary=false)=>button(label,'dialog-btn'+(primary?' primary':''),act);
  const running=job=>['starting','running'].includes(job.status);
  const states={starting:['正在启动','Starting'],running:['运行中','Running'],done:['已完成','Completed'],failed:['失败','Failed'],
    cancelled:['已停止','Stopped'],interrupted:['已中断','Interrupted']};
  let pane='target',catalog,peerId='',sourceId='',invite,attempt,job,jobPeer,history,route,conflict,busy=false,timer,epoch=0;
  let prompt='',jobRows=[];

  function field(parent,label,id,type='text',value='') {
    const holder=element('label','remote-field');
    holder.append(element('span','',label));
    const node=element(type==='select' || type==='textarea' ? type : 'input','modal-input');
    if (node.tagName==='INPUT') node.type=type;
    node.id=id;if (type!=='select') node.value=value;
    holder.append(node);parent.append(holder);return node;
  }
  function options(node,rows,value) {
    node.replaceChildren(...rows.map(([id,label])=>optionFor(id,label)));
    if (rows.some(row=>row[0]===value)) node.value=value;
  }
  function accessFields(parent,prefix,access={run:true,history:true},limited=false) {
    const controls=element('div','remote-actions');parent.append(controls);
    const add=(name,label)=>{
      const wrap=element('label');const box=element('input');box.type='checkbox';box.id=prefix+name;
      box.checked=access[name];box.disabled=limited && !access[name];
      wrap.append(box,document.createTextNode(' '+label));controls.append(wrap);return box;
    };
    const run=add('run',t('运行远程任务','Run remote jobs'));
    const history=add('history',t('读写已同步历史','Read and write synced history'));
    return ()=>({run:run.checked,history:history.checked});
  }
  function section(panel,title) {
    const area=element('section');area.append(element('h3','',title));panel.append(area);return area;
  }
  function row(label,action) {
    const line=element('div','remote-row');line.append(element('span','',label),action);return line;
  }
  function form(section,fields,submit) {
    const box=element('form','remote-form');section.append(box);fields(box);
    box.addEventListener('submit',event=>{event.preventDefault();void run(()=>submit(box));});
    return box;
  }
  function submit(parent,label) {
    const actions=element('div','remote-actions');const send=element('button','dialog-btn primary',label);
    send.type='submit';actions.append(send);parent.append(actions);return actions;
  }
  const peer=()=>catalog?.peers.find(row=>row.id===peerId);
  const source=()=>state.chats.find(row=>row.id===sourceId);

  async function run(operation) {
    if (busy) return;
    const previous=epoch;
    busy=true;body().inert=true;status('');clearTimeout(timer);
    try {await operation();}
    catch(error) {if (previous===epoch) status(providerError(error));}
    finally {busy=false;body().inert=false;if (previous===epoch) watch();}
  }

  async function readCatalog() {
    catalog=await api().info();
    if (!peer()) peerId=catalog.peers[0]?.id || '';
  }

  async function refreshPeer() {
    route=null;jobRows=[];history=null;
    const target=peer();
    if (!target?.connected || !catalog.allowed) {draw();return;}
    draw();
    const next=await api().status(target.id);
    [jobRows,history]=await Promise.all([next.access.run ? api().jobs(target.id) : [],
      next.access.history ? api().history(target.id) : null]);
    route=next;
    draw();
  }

  function watch() {
    clearTimeout(timer);
    if (!dialog().open || pane!=='target' || !job || !running(job) || !route || !peer()?.connected || jobPeer!==peerId) return;
    const view=epoch, id=job.id, target=peerId;
    timer=setTimeout(async () => {
      if (view!==epoch || busy || !dialog().open) return;
      try {
        const updated=await api().job(target,id,'get');
        if (view!==epoch || job?.id!==id || peerId!==target || !dialog().open || busy) return;
        job=updated;
        const detail=$('remoteJobDetail');
        if (detail) drawJob(detail);
        if (!running(job)) {
          const rows=await api().jobs(target);
          if (view!==epoch || peerId!==target || !dialog().open || busy) return;
          jobRows=rows;drawJobList($('remoteJobList'));
        }
        watch();
      } catch(error) {if (view===epoch && dialog().open && !busy) status(providerError(error));}
    },1800);
  }

  async function openLocal(id) {
    await window.CognixShared.refresh();
    if (!state.chats.some(chat=>chat.id===id)) throw new Error(t('找不到本机对话。','The local chat could not be found.'));
    dialog().close();openChat(id);
  }

  function confirm(area,message,label,action) {
    const ask=element('div','remote-confirm');
    ask.append(element('p','modal-note',message));
    const controls=element('div','remote-actions');
    controls.append(control(t('取消','Cancel'),()=>ask.remove()),control(label,()=>run(action),true));
    ask.append(controls);area.querySelector('.remote-confirm')?.remove();area.append(ask);
  }

  function drawHost(panel) {
    const host=catalog.host;
    const config=section(panel,t('在此设备开放主机','Run a host on this device'));
    config.append(element('p','modal-note',t('主机用此设备的智能体和模型连接运行任务。请只配对自己的可信设备。','Runs use this device’s agent and model connection. Only pair devices you trust.')));
    if (host.error) config.append(element('p','modal-note',host.error));
    const address='http://127.0.0.1:'+host.port;
    config.append(element('p','remote-address',host.online ? t('监听中','Listening')+' · '+address : t('主机已停止','Host is stopped')));
    let port,harness,connection,model;
    form(config,box=>{
      port=field(box,t('本机端口','Local port'),'remoteHostPort','number',String(host.port));port.min=1024;port.max=65535;port.required=true;
      harness=field(box,t('主机智能体','Host agent'),'remoteHostHarness','select');
      options(harness,providers.map(p=>[p.id,p.name]),host.harness);
      connection=field(box,t('主机模型连接','Host model connection'),'remoteHostConnection','select');
      model=field(box,t('主机模型 ID','Host model ID'),'remoteHostModel','text',host.model);
      const fill=preferred=>options(connection,[['',t('CLI 默认配置','Default CLI configuration')],
        ...compatibleConnections(harness.value).map(p=>[p.id,p.name])],preferred);
      fill(host.providerId);
      harness.onchange=()=>{fill('');model.value='';};
      connection.onchange=()=>{model.value=chatConnection(connection.value)?.models?.[0]?.id || '';};
      const tools=submit(box,host.online ? t('保存主机设置','Save host settings') : t('启用此主机','Enable this host'));
      if (host.enabled || host.online) tools.append(control(t('停用主机','Disable host'),()=>run(async()=>{
        await api().host('configure',{enabled:false});invite=null;await readCatalog();draw();
      })));
    },async()=>{
      await api().host('configure',{enabled:true,port:Number(port.value),harness:harness.value,model:model.value,
        providerId:connection.value,providerRevision:chatConnection(connection.value)?.revision});
      invite=null;await readCatalog();draw();
    });
    const pairing=section(panel,t('配对访问','Paired access'));
    if (host.online) {
      const access=accessFields(pairing,'remoteInviteAccess',invite?.access);
      pairing.append(control(t('生成一次性配对码','Generate one-time code'),()=>run(async()=>{
        invite={...await api().host('invite',access()),access:access()};draw();
      })));
    }
    if (invite && Date.now()<invite.expires) {
      const code=field(pairing,t('一次性配对码','One-time code'),'remoteInvite','text',invite.token);code.readOnly=true;
      pairing.append(element('p','modal-note',t('配对码 5 分钟内有效，只能使用一次。','The code expires in five minutes and can be used once.')));
    }
    const devices=element('div','remote-list');
    for (const device of host.devices) devices.append(row([device.label,device.run && t('执行','Run'),device.history && t('读写历史','Read/write history')].filter(Boolean).join(' · '),control(t('撤销','Revoke'),()=>
      confirm(pairing,t('此设备将立即失去访问权限，在此主机运行的任务也会停止。','This device loses access immediately and its active jobs stop.'),
        t('确认撤销','Revoke device'),async()=>{await api().host('revoke',device.id);await readCatalog();draw();}))));
    if (!host.devices.length) devices.append(element('p','modal-note',t('没有已配对的设备。','No paired devices.')));
    pairing.append(devices);
    const records=section(panel,t('此主机存储','Stored on this host'));
    const list=element('div','remote-list');
    for (const entry of host.history) list.append(row(entry.title,control(t('从主机移除','Remove from host'),()=>
      confirm(records,t('此操作将移除主机上的同步副本。各设备已保存的聊天仍会保留。','This removes the host’s sync copy. Copies saved on devices remain.'),
        t('确认移除','Remove history'),async()=>{await api().host('removeHistory',entry.id);await readCatalog();draw();}))));
    for (const entry of host.jobs) {
      const action=control(t('清除任务记录','Remove job'),()=>confirm(records,t('此任务将无法从主机重新打开。','This job will no longer be available on the host.'),
        t('确认清除','Remove record'),async()=>{await api().host('removeJob',entry.id);await readCatalog();draw();}));
      action.disabled=running(entry);
      list.append(row(t(...states[entry.status])+' · '+new Date(entry.created).toLocaleString(),action));
    }
    if (!list.childElementCount) list.append(element('p','modal-note',t('还没有远程任务或同步历史。','No remote jobs or synced history yet.')));
    records.append(list);
  }

  function drawPair(panel) {
    const pairing=section(panel,t('添加配对主机','Pair a host'));
    let preview,scope,action;
    form(pairing,box=>{
      const required=(label,id,value='')=>{const node=field(box,label,id,'text',value);node.required=true;return node;};
      required(t('主机名称','Host name'),'remotePairLabel');
      const address=required(t('主机地址','Host address'),'remoteAddress');address.placeholder='http://127.0.0.1:48627';
      required(t('此设备名称','This device name'),'remoteDeviceLabel');
      const code=field(box,t('主机的一次性配对码','One-time code from host'),'remotePairCode','password');
      code.required=true;code.autocomplete='off';
      const kind=field(box,t('主机类型','Host type'),'remoteKind','select');
      options(kind,[['device',t('已配对设备','Paired device')],['cloud',t('自托管云主机','Self-hosted cloud VM')]],'device');
      scope=element('div','remote-pair-scope');box.append(scope);
      action=submit(box,t('预览配对权限','Preview pairing access')).firstElementChild;
      const reset=()=>{preview=null;scope.replaceChildren();action.textContent=t('预览配对权限','Preview pairing access');};
      address.oninput=code.oninput=reset;
    },async box=>{
      const address=$('remoteAddress').value.trim();
      const code=$('remotePairCode').value.trim();
      if (!preview) {
        const result=await api().preview({address,code});
        if (!box.isConnected) return;
        scope.append(element('p','modal-note',t('选择允许此设备使用的权限。历史权限可读取和更新此前已上传的对话。',
          'Choose this device’s access. History access can read and update chats previously uploaded to the host.')));
        preview={hostId:result.hostId,access:accessFields(scope,'remotePairAccess',result.access,true)};
        action.textContent=t('确认配对','Confirm pairing');return;
      }
      await api().pair({address,label:$('remotePairLabel').value,device:$('remoteDeviceLabel').value,
        code,hostId:preview.hostId,access:preview.access(),type:$('remoteKind').value});
      await readCatalog();peerId=catalog.peers.at(-1).id;pane='target';await refreshPeer();
      if (box.isConnected) $('remotePairCode').value='';
    });
    pairing.append(element('p','modal-note',t('在主机端生成一次性配对码。跨设备时使用本机隧道地址或 HTTPS 地址。',
      'Generate a one-time code on the host. Connect across devices using a local tunnel or an HTTPS address.')));
  }

  function drawJobList(list) {
    list.replaceChildren();
    for (const entry of jobRows) list.append(row(t(...states[entry.status])+' · '+provider(entry.harness).name+' · '+new Date(entry.created).toLocaleString(),
      control(t('查看任务','View job'),()=>run(async()=>{job=await api().job(peerId,entry.id,'get');jobPeer=peerId;drawJob($('remoteJobDetail'));}))));
  }

  function drawJob(area) {
    area.replaceChildren();if (!job || jobPeer!==peerId) return;
    area.append(element('p','',t(...states[job.status])+' · '+provider(job.harness).name+(job.model ? ' · '+job.model : '')));
    if (job.error) area.append(element('p','modal-note',job.error));
    if (job.answer) area.append(element('pre','remote-result',job.answer));
    const tools=element('div','remote-actions');
    if (running(job)) tools.append(control(t('停止主机任务','Stop host job'),()=>run(async()=>{
      job=await api().job(peerId,job.id,'cancel');jobRows=await api().jobs(peerId);draw();
    })));
    else tools.append(control(t('保存并打开本机对话','Save and open local chat'),()=>run(async()=>{
      const id=await api().job(peerId,job.id,'import');await openLocal(id);
    })));
    area.append(tools);
  }

  function drawExecution(panel) {
    const tasks=section(panel,t('在所选主机运行','Run on selected host'));
    if (!route) return;
    const target=peer();
    const hostKind=target.type==='cloud' ? t('自托管云主机','Self-hosted cloud VM') : t('已配对设备','Paired device');
    tasks.append(element('p','modal-note',[hostKind,target.label,provider(route.harness).name,route.model].filter(Boolean).join(' · ')));
    if (source()?.messages.some(m=>m.status==='done')) tasks.append(control(t('准备交接当前对话','Prepare current chat for handoff'),()=>{
      const turns=recentExchanges(conversationPath(source()));
      const excerpt=turns.map(turn=>t('用户','User')+'\n'+turn.user+'\n\n'+t('回答','Answer')+'\n'+turn.assistant).join('\n\n');
      if (!excerpt) {status(t('当前版本没有完成的文字回复。','This version has no completed text reply.'));return;}
      prompt=t('在新会话继续以下工作。请使用下面的问答节选作为背景。','Continue in a new session using these excerpts as context.')+'\n\n'+excerpt+'\n\n'+t('下一步任务','Next task')+'\n';
      $('remotePrompt').value=prompt;$('remotePrompt').focus();
    }));
    form(tasks,box=>{
      const input=field(box,t('发送给主机的文字','Text to send to host'),'remotePrompt','textarea',prompt);
      input.required=true;input.maxLength=64000;input.parentNode.style.gridColumn='1 / -1';
      input.oninput=()=>{prompt=input.value;};
      submit(box,t('提交远程任务','Submit remote job'));
    },async()=>{
      const value=$('remotePrompt').value.trim();
      if (!attempt || attempt.peer!==peerId || attempt.prompt!==value) attempt={id:uid(),peer:peerId,prompt:value};
      job=await api().job(peerId,attempt.id,'send',value);jobPeer=peerId;
      attempt=null;prompt='';jobRows=await api().jobs(peerId);draw();
    });
    const detail=element('div','remote-panel');detail.id='remoteJobDetail';drawJob(detail);
    const list=element('div','remote-list');list.id='remoteJobList';drawJobList(list);tasks.append(detail,list);
  }

  function drawHistory(panel) {
    const area=section(panel,t('个人聊天同步','Personal chat sync'));
    area.append(element('p','modal-note',t('同步会将选中对话的文字、版本、草稿及附件原件（图片和 PDF）存到这台主机，获历史权限的配对设备可取回。',
      'Sync stores this chat’s text, versions, drafts, and original images and PDFs on the host. Paired devices with history access can retrieve them.')));
    if (!route || !history) return;
    const doSync=async (action,input)=>{
      if (!await save(true)) throw new Error(t('无法保存本机对话。','Could not save the local chat.'));
      const result=await api().sync(peerId,action,input);
      await window.CognixShared.refresh();
      conflict=result.kind==='conflict' ? {...result,target:peerId} : null;
      history=await api().history(peerId);draw();
      status(result.kind==='conflict' ? t('两边都有修改，主机版已保存为本机副本。','Both sides changed. The host version was saved as a separate local chat.') :
        t('聊天同步完成。','Chat sync completed.'));
      if (action==='import' && !conflict) await openLocal(result.chatId);
    };
    if (source()) {
      area.append(row(source().title,control(t('同步当前对话','Sync current chat'),()=>run(()=>doSync('sync',{chatId:sourceId})),true)));
    }
    if (conflict?.target===peerId) {
      const resolve={localRevision:conflict.localRevision,remoteRevision:conflict.remoteRevision};
      const actions=element('div','remote-actions');
      actions.append(control(t('查看冲突副本','Open conflict copy'),()=>run(()=>openLocal(conflict.chatId))),
        control(t('以本机版作为同步版本','Use local version for sync'),()=>confirm(area,
          t('主机的当前版本已保存为本机副本。是否把此设备的版本发布到主机？',
            'The current host version has a local copy. Publish this device’s version to the host?'),
          t('确认发布本机版','Publish local version'),()=>doSync('sync',{chatId:conflict.originalId,resolve}))));
      area.append(actions);
    }
    const rows=element('div','remote-list');
    for (const entry of history) rows.append(row(entry.title,control(t('取回此对话','Retrieve chat'),()=>run(()=>doSync('import',{id:entry.id})))));
    area.append(rows);
  }

  function drawTarget(panel) {
    const targets=section(panel,t('执行目标','Execution target'));
    if (!catalog.peers.length) {targets.append(element('p','modal-note',t('请先添加配对主机。','Pair a host to get started.')));drawPair(panel);return;}
    const selection=field(targets,t('选择主机','Choose host'),'remotePeer','select');
    options(selection,catalog.peers.map(row=>[row.id,row.label]),peerId);
    selection.onchange=()=>run(async()=>{peerId=selection.value;await refreshPeer();});
    const selected=peer();
    targets.append(element('p','remote-address',selected.address));
    const tools=element('div','remote-actions');
    if (selected.connected) tools.append(control(t('刷新主机状态','Refresh host'),()=>run(refreshPeer)),
      control(t('断开连接','Disconnect'),()=>run(async()=>{await api().peer(peerId,'disconnect');await readCatalog();await refreshPeer();})));
    else tools.append(control(t('重新连接','Reconnect'),()=>run(async()=>{await api().peer(peerId,'reconnect');await readCatalog();await refreshPeer();})));
    tools.append(control(t('移除此主机','Forget host'),()=>confirm(targets,
      t('将删除这台设备保存的配对。要吊销旧凭据，请在主机端撤销它。','This removes the saved pairing here. Revoke the old credential on the host if needed.'),
      t('确认移除主机','Forget this host'),async()=>{await api().peer(peerId,'remove');await readCatalog();await refreshPeer();})));
    targets.append(tools);
    if (!selected.connected) targets.append(element('p','modal-note',t('已断开。主机已接受的任务会继续。','Disconnected. The host continues jobs it has accepted.')));
    if (route?.access.run) drawExecution(panel);
    if (route?.access.history) drawHistory(panel);
    const more=element('details');more.append(element('summary','',t('添加另一主机','Pair another host')));drawPair(more);panel.append(more);
  }

  function draw() {
    if (!dialog().open) return;
    const toolbar=element('div','remote-tabs');
    for (const [key,label] of [['target',t('连接到主机','Connect to a host')],['host',t('本机作为主机','Host on this device')]]) {
      const toggle=control(label,()=>run(async()=>{pane=key;await readCatalog();if (key==='target') await refreshPeer();else draw();}));
      toggle.setAttribute('aria-pressed',String(pane===key));toolbar.append(toggle);
    }
    const panel=element('div','remote-panel');body().replaceChildren(toolbar,panel);
    if (!catalog.allowed) panel.append(element('p','modal-note',t('远程任务与同步需要启用聊天历史。','Remote runs and sync require chat history.')));
    if (pane==='host') drawHost(panel);else if (catalog.allowed) drawTarget(panel);
  }

  function open() {
    sourceId=selected()?.id || '';epoch++;conflict=null;invite=null;
    $('remoteTitle').textContent=t('远程设备','Remote devices');
    $('closeRemote').onclick=()=>dialog().close();
    dialog().onclose=()=>{clearTimeout(timer);epoch++;invite=null;body().replaceChildren();};
    if (!dialog().open) dialog().showModal();
    void run(async()=>{await refreshProviderConnections();await readCatalog();if (pane==='target') await refreshPeer();else draw();});
  }
  return {open};
})();

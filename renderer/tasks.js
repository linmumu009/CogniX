'use strict';

const CognixTasks = (() => {
  const labels = {tool:'工具',plan:'计划',subtask:'子任务',goal:'持续目标',status:'进度',steer:'中途引导',approval:'审批',question:'追问'};
  const states = {pending:'运行中',waiting:'待处理',running:'进行中',reported:'原生状态',done:'已完成',error:'失败',closed:'已结束',cancelled:'已停止'};
  const outcomes = {allow:'已允许本次',deny:'已拒绝本次',answer:'已答复',expired:'已失效'};
  const pendingActions = new Set();
  const limit = 140;
  const entries = reply => Array.isArray(reply.timeline) ? reply.timeline : [];
  const waiting = reply => reply.status === 'pending' ? entries(reply).filter(item => item.status === 'waiting') : [];
  let detail, lastList, layout, goalFor;
  const supportsGoals = chat => chat?.harness === 'qwen' && availability.get('qwen')?.available &&
    availability.get('qwen').version === '0.28.6';
  function goalOperation(text) {
    if (!/^\/goal(?:\s|$)/.test(text)) return null;
    const word = text.slice(5).trim().split(/\s+/,1)[0];
    return !word ? 'status' : ['set','edit','pause','resume','clear'].includes(word) ? word : 'set';
  }

  function record(reply,event) {
    if (!Array.isArray(reply.timeline)) reply.timeline = [];
    if (event.type === 'capabilities') {reply.canSteer = event.steer === true;return true;}
    const list = reply.timeline;
    if (['done','error','cancelled'].includes(event.type)) {
      delete reply.canSteer;reply.finishedAt = Date.now();
      for (const item of list) {
        if (item.status === 'waiting') {item.outcome = 'expired';item.status = 'closed';}
        if (item.status === 'running') item.status = 'closed';
      }
      return true;
    }
    if (event.type === 'requestResolved') {
      const item = list.find(item => item.requestId === event.requestId);
      if (item) {item.outcome = event.outcome;item.status = event.outcome === 'expired' ? 'closed' : 'done';}
      return Boolean(item);
    }
    let update;
    if (event.type === 'request') {
      update = {id:'request:'+event.requestId,requestId:event.requestId,kind:event.kind,title:event.title,
        detail:event.detail || '',questions:event.questions,status:'waiting'};
    } else if (event.type === 'step') {
      // A persisted Qwen goal can remain active after its CLI process stops.
      const persistentGoal=event.id === 'qwen-goal' && typeof event.goalRecorded === 'boolean';
      update = {id:'step:'+event.id,kind:event.kind,title:event.title,detail:event.detail || '',
        status:persistentGoal ? 'reported' : event.status};
    } else if (event.type === 'status' || event.type === 'steered') {
      const text = String(event.text || '').trim();
      if (!text || (event.type === 'status' && list.at(-1)?.title === text)) return false;
      update = {id:uid(),kind:event.type === 'steered' ? 'steer' : 'status',title:text.slice(0,32000),detail:'',status:'done'};
    } else return false;
    const existing = list.find(item => item.id === update.id);
    if (existing) Object.assign(existing,update);
    else {
      if (list.length >= limit) {
        const ended = item => item.status !== 'waiting' && item.status !== 'running';
        let i = list.findIndex(item => ended(item) && !item.requestId);
        if (i < 0) i = list.findIndex(ended);
        if (i >= 0) {list.splice(i,1);reply.omittedSteps = (reply.omittedSteps || 0)+1;}
        else if (update.kind !== 'approval' && update.kind !== 'question') {
          reply.omittedSteps = (reply.omittedSteps || 0)+1;return true;
        }
      }
      list.push({...update,at:Date.now()});
    }
    return true;
  }

  function composer(chat,current) {
    const reply = current?.reply || chat.messages.find(m => m.id === chat.headId && m.queuedFollowup);
    $('turnControls').hidden = !reply;
    if (!reply) return;
    const blocked = !chat.draft.trim() || Boolean(files(chat).length || jobsFor(chat).length) || !current;
    const count = waiting(reply).length;
    $('turnProgress').textContent = count ? uiText('待处理')+' · '+count : reply.queuedFollowup ? uiText('查看已排队的追问') : uiText('查看运行进度');
    $('turnProgress').onclick = () => open(chat.id,reply.id);
    $('queueFollowup').hidden = !current || Boolean(reply.queuedFollowup);
    $('queueFollowup').disabled = blocked || pendingActions.has('compose:'+reply.id);
    $('queueFollowup').title = uiText('将输入框中的文字排在本轮回复之后');
    $('steerTurn').hidden = !current || !reply.canSteer;
    $('steerTurn').disabled = blocked || pendingActions.has('compose:'+reply.id);
    $('steerTurn').title = uiText('将输入框中的文字发送给正在运行的智能体');
  }

  async function submitText(steer) {
    const chat = selected(),current = activeIn(chat.id);
    const reply = current?.reply, raw = chat.draft, text = raw.trim();
    if (!reply || !text || files(chat).length || jobsFor(chat).length) return;
    const key = 'compose:'+reply.id;
    if (pendingActions.has(key)) return;
    pendingActions.add(key);syncSend();
    try {
      if (steer) await api.controlRun(current.id,{type:'steer',text});
      else await api.queueRun({chatId:chat.id,replyId:reply.id,action:'add',text});
      if (chat.draft === raw) {
        chat.draft = '';
        if (selected() === chat) {$('prompt').value='';sizePrompt();}
      }
      await queueSync(true);
      if (selected() === chat) notice(steer ? uiText('智能体已接收本轮引导。') : uiText('追问已排队。'));
    } catch (error) {notice(error.message || '操作未完成，请重试。');}
    finally {pendingActions.delete(key);syncSend();sync();}
  }

  const findChat = id => state.chats.find(chat => chat.id === id);
  const status = reply => waiting(reply).length ? uiText('待处理') : uiText(states[reply.status] || reply.status);
  const clock = time => Number.isFinite(time) ? new Date(time).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}) : '';
  const questionFor = (chat,reply) => chat.messages.find(m => m.id === reply.parentId)?.text || chat.title;
  function collect() {
    const found = [];
    for (const chat of state.chats) for (const reply of chat.messages) {
      if (!reply.inherited && Array.isArray(reply.timeline)) found.push({chat,reply});
    }
    const priority = m => waiting(m).length ? 3 : m.status === 'pending' ? 2 : m.queuedFollowup ? 1 : 0;
    return found.sort((a,b) => priority(b.reply)-priority(a.reply) || b.reply.startedAt-a.reply.startedAt);
  }

  function open(chatId,replyId) {
    goalFor=null;
    detail = chatId && replyId ? {chatId,replyId} : null;
    lastList = null;layout = null;
    const dialog = $('taskDialog');
    if (!dialog.open) dialog.showModal();
    draw();$('closeTasks').focus();
  }
  function sync() {
    let total = 0,needs = 0;
    for (const chat of state.chats) for (const m of chat.messages) if (m.status === 'pending') {
      total++;needs += waiting(m).length;
    }
    const count = $('taskCount');
    count.hidden = !total;count.textContent = needs ? uiText('{n} 待处理','{n} pending').replace('{n}',needs) : String(total);
    count.classList.toggle('needs-response',Boolean(needs));
    if ($('taskDialog').open) draw();
  }

  function draw() {
    const body = $('taskBody');
    if (goalFor) return;
    const chat = detail && findChat(detail.chatId), reply = chat?.messages.find(m => m.id === detail.replyId);
    if (reply) {drawDetail(body,chat,reply);return;}
    detail=null;layout=null;$('taskTitle').textContent=uiText('任务运行');
    const rows = collect();
    const signature = JSON.stringify([selected()?.id,supportsGoals(selected()),rows.map(({chat,reply}) =>
      [reply.id,chat.title,status(reply),reply.queuedFollowup?.id])]);
    if (signature === lastList) return;
    lastList=signature;body.replaceChildren();
    if (supportsGoals(selected())) body.append(button(uiText('管理 Qwen 持续目标'),'dialog-btn',() => openGoal(selected())));
    if (!rows.length) {body.append(element('p','modal-note',uiText('开始一段对话后，可以在这里查看本机运行记录。')));return;}
    for (const {chat,reply} of rows) {
      const row = button('','task-list-row',() => open(chat.id,reply.id));
      row.dataset.replyId = reply.id;
      const text = element('span','task-summary');
      text.append(element('strong','',chat.title),element('small','',questionFor(chat,reply).slice(0,120)));
      row.append(text,element('span',waiting(reply).length ? 'task-status needs-response' : 'task-status',
        status(reply)+(reply.queuedFollowup ? uiText(' · 已排队',' · queued') : '')));
      body.append(row);
    }
  }

  function openGoal(chat) {
    goalFor=chat.id;
    const body=$('taskBody');body.replaceChildren();$('taskTitle').textContent=uiText('Qwen 持续目标');
    body.append(button(uiText('全部任务'),'library-link',() => open()),element('h3','task-question',chat.title));
    const form=element('form','task-goal');
    const action=element('select','modal-input'), objective=element('textarea','modal-input');
    const actionLabel=element('label','task-input',uiText('操作')), goalLabel=element('label','task-input',uiText('目标内容'));
    for (const [id,title] of [['set',uiText('设置或替换目标')],['',uiText('查看目标状态')],['edit',uiText('修改目标')],['pause',uiText('暂停目标')],['resume',uiText('继续目标')],['clear',uiText('清除目标')]]) {
      const option=new Option(title,id);option.disabled=!chat.messages.length && id !== 'set';action.append(option);
    }
    action.id='goalOperation';objective.id='goalObjective';objective.maxLength=8000;objective.rows=3;
    actionLabel.append(action);goalLabel.append(objective);
    const preview=element('pre','task-detail'),feedback=element('p','task-feedback');feedback.setAttribute('role','status');
    const saveCommand=element('button','dialog-btn primary',uiText('放入对话草稿'));saveCommand.type='submit';
    const command=() => ['/goal',action.value,...(goalLabel.hidden ? [] : [objective.value.trim()])].filter(Boolean).join(' ');
    const update=() => {
      goalLabel.hidden=!['set','edit'].includes(action.value);objective.required=!goalLabel.hidden;
      preview.textContent=command();feedback.textContent='';
    };
    action.onchange=objective.oninput=update;update();
    const help=uiText('目标由 Qwen Code 保存在原生会话中。先将命令放入草稿，在对话中确认并发送。');
    form.append(element('p','modal-note',help),actionLabel,goalLabel,preview,saveCommand,feedback);body.append(form);
    form.onsubmit=async event => {
      event.preventDefault();
      const c=findChat(goalFor);
      if (!c || !supportsGoals(c)) {feedback.textContent=uiText('此对话的 Qwen 连接已更改。');return;}
      if (activeIn(c.id) || reservations.has(c.id)) {feedback.textContent=uiText('请在当前轮结束后发送目标命令。');return;}
      if (c.draft || files(c).length || jobsFor(c).length) {feedback.textContent=uiText('当前对话已有草稿或附件，请先在对话中处理。');return;}
      if (/\r|\n/.test(command())) {feedback.textContent=uiText('请把目标写成一行。');return;}
      const previous=currentWorkspacePath(c).at(-1);
      if (!previous?.sessionId && !previous?.goalSessionId && (c.messages.length || action.value !== 'set')) {
        feedback.textContent=uiText('此版本没有可续接的原生会话。请回到可续接版本，或在新对话设置目标。');return;
      }
      c.draft=command();
      $('taskDialog').close();openChat(c.id);await save(true);
    };
  }

  function drawDetail(body,chat,reply) {
    if (!layout) {
      body.replaceChildren();$('taskTitle').textContent=uiText('运行记录');
      const bar = element('div','task-bar');
      const go = button(uiText('打开对话'),'library-link',() => {
        $('taskDialog').close();
        try {openProjectSource(chat.id,reply.id);} catch(error) {notice(error.message);}
      });
      bar.append(button(uiText('全部任务'),'library-link',() => open()),go);
      if (supportsGoals(chat)) bar.append(button(uiText('管理 Qwen 持续目标'),'library-link',() => openGoal(chat)));
      const title = element('h3','task-question',questionFor(chat,reply).slice(0,500));
      const scope = element('p','modal-note task-scope',[provider(reply.harness || chat.harness).name,
        reply.providerName || reply.providerId,reply.model,reply.taskWorkspace,clock(reply.startedAt)].filter(Boolean).join(' · '));
      const stateText = element('p','task-state');
      const steps = element('ol','task-steps');steps.setAttribute('aria-label',uiText('运行步骤'));
      const queueBox = element('section','task-queue');
      const feedback = element('p','task-feedback');feedback.setAttribute('role','status');
      body.append(bar,title,scope,stateText,steps,queueBox,feedback);
      layout={steps,queueBox,stateText,feedback,records:new Map()};
    }
    const {records,steps,stateText,queueBox}=layout;
    const omitted = reply.omittedSteps ? ' · 另有 '+reply.omittedSteps+' 条较早记录已省略' : '';
    stateText.textContent = status(reply)+' · '+entries(reply).length+uiText(' 条记录',' records')+omitted;
    const retained = new Set();
    for (const item of entries(reply)) {
      retained.add(item.id);
      const previous = records.get(item.id);
      const signature = JSON.stringify([item.status,item.outcome,item.title,item.detail,reply.status]);
      if (previous?.signature === signature) continue;
      const row = drawStep(chat,reply,item);
      if (previous) previous.row.replaceWith(row); else steps.append(row);
      records.set(item.id,{row,signature});
    }
    for (const [id,old] of records) if (!retained.has(id)) {old.row.remove();records.delete(id);}
    const queueSignature = JSON.stringify([reply.status,reply.queuedFollowup,chat.headId === reply.id,Boolean(activeIn(chat.id))]);
    if (queueSignature !== layout.queueSignature) {
      queueBox.replaceChildren();layout.queueSignature=queueSignature;
      drawQueue(queueBox,chat,reply);
    }
  }

  function drawStep(chat,reply,item) {
    const row = element('li','task-step');
    row.dataset.kind=item.kind;row.dataset.state=item.status;
    const line = element('div','task-step-head');
    line.append(element('strong','',item.title || uiText(labels[item.kind])),element('small','',uiText(outcomes[item.outcome] || states[item.status] || '')));
    row.append(line);
    if (item.detail) row.append(element('pre','task-detail',item.detail));
    if (item.status !== 'waiting' || reply.status !== 'pending' || !item.requestId) return row;
    const controls=element('div','task-response'), inputs=new Map();
    const submit = async decision => {
      const key='request:'+reply.id+':'+item.requestId;
      if (pendingActions.has(key)) return;
      const answers=Object.create(null);
      for (const [id,field] of inputs) {
        if (!field.reportValidity()) return;
        answers[id]=field.value;
      }
      pendingActions.add(key);controls.inert=true;
      try {
        await api.controlRun(reply.pendingRunId,{type:'respond',requestId:item.requestId,decision,
          ...(decision === 'answer' ? {answers} : {})});
        inputs.forEach(field => {field.value='';});
        if (controls.isConnected) controls.replaceChildren(element('span','modal-note',uiText('已提交，等待智能体确认。')));
      } catch (error) {
        if (controls.isConnected && layout) layout.feedback.textContent = error.message || '答复未提交。';
      } finally {controls.inert=false;pendingActions.delete(key);}
    };
    if (item.kind === 'approval') {
      controls.append(button(uiText('允许本次'),'dialog-btn',() => submit('allow')),button(uiText('拒绝本次'),'dialog-btn',() => submit('deny')));
    } else if (item.kind === 'question') {
      for (const q of item.questions || []) {
        const label = element('label','task-input',q.question || q.header);
        const options = Array.isArray(q.options) ? q.options : [];
        let field;
        if (options.length && !q.isOther && !q.isSecret) {
          field=element('select','modal-input');field.append(new Option(uiText('请选择'),''));
          for (const option of options) field.append(new Option(option.label+(option.description ? ' · '+option.description : ''),option.label));
        } else {
          field=element('input','modal-input');field.type=q.isSecret ? 'password' : 'text';field.maxLength=8000;
          field.autocomplete='off';
          if (options.length) {
            const choices=element('datalist');choices.id='choices-'+uid();field.setAttribute('list',choices.id);
            for (const option of options) choices.append(new Option(option.description || option.label,option.label));
            controls.append(choices);
          }
        }
        field.setAttribute('aria-label',q.question || q.header);field.required=true;
        inputs.set(q.id,field);label.append(field);controls.append(label);
      }
      controls.append(button(uiText('提交答复'),'dialog-btn primary',() => submit('answer')));
    }
    row.append(controls);return row;
  }

  function drawQueue(box,chat,reply) {
    const queued=reply.queuedFollowup;
    if (reply.status === 'pending') box.append(button(uiText('停止生成'),'dialog-btn',() => stopTurn(reply.pendingRunId)));
    if (!queued) return;
    box.append(element('h3','model-heading',uiText('已排队的追问')),element('p','task-queued-text',queued.text));
    const remove = () => api.queueRun({action:'remove',chatId:chat.id,replyId:reply.id,queueId:queued.id});
    const action = fn => async () => {
      box.inert=true;
      try {await fn();await queueSync(true);}
      catch (error) {if (layout) layout.feedback.textContent=error.message || '无法更新队列。';}
      finally {box.inert=false;sync();}
    };
    if (reply.status !== 'pending' && chat.headId === reply.id && !activeIn(chat.id))
      box.append(button(uiText('发送排队追问'),'dialog-btn',action(() => startQueuedTurn(chat,reply,message => {
        if (layout) layout.feedback.textContent=message;
      }))));
    if (reply.status !== 'pending') box.append(button(uiText('复制到草稿'),'dialog-btn',action(async () => {
      chat.draft = [chat.draft,queued.text].filter(Boolean).join('\n');
      if (!await save(true)) throw new Error('草稿保存失败。');
      await remove();$('taskDialog').close();openChat(chat.id);
    })));
    box.append(button(uiText('移出队列'),'dialog-btn',action(remove)));
  }

  function wire() {
    $('openTasks').onclick=() => open();
    $('closeTasks').onclick=() => $('taskDialog').close();
    $('taskDialog').addEventListener('close',() => {detail=null;layout=null;lastList=null;goalFor=null;$('taskBody').replaceChildren();});
    $('queueFollowup').onclick=() => submitText(false);
    $('steerTurn').onclick=() => submitText(true);
  }
  return {wire,composer,open,openGoal,sync,record,waiting,supportsGoals,goalOperation};
})();
window.CognixTasks = CognixTasks;

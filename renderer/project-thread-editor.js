'use strict';

// Keep editable task cards in the dialog, never in a user's stored chat.
// Reordering the roster cannot silently reassign an already written brief.
window.CognixThreadEditor = (() => {
  const t=(zh,en,values)=>uiText(zh,en,values);
  const note=text=>element('p','modal-note',text);

  function field(box,caption,id,tag='select') {
    const group=element('div','thread-field');
    const label=element('label','model-heading',caption);
    const input=element(tag,'modal-input');
    label.htmlFor=input.id=id;
    group.append(label,input);
    box.append(group);
    return input;
  }

  function create({chat,choices,intent,fields,refresh}) {
    const retry=intent.operation==='retry', merge=intent.merge;
    const locked=retry || Boolean(merge);
    const core=window.CognixProjectThreads;
    const routing=CognixThreadRouting;
    const suggested=routing.suggest(choices,intent,chat.harness);
    if (suggested) intent={...intent,...suggested};
    const plan=CognixProjectThreadIntent.plan(intent,choices);
    const graph=CognixProjectThreadState;
    const selectAgent=id=>choices.find(c=>c.id===id);
    const heading=element('div','thread-layout');
    const count=field(heading,t('线程数','Threads'),'threadCount');
    if (!Number.isInteger(intent.count ?? 1) || (intent.count ?? 1)<1 || intent.count>4)
      count.add(new Option(t('选择数量','Choose count'),''));
    for (let n=1;n<=4;n++) count.add(new Option(String(n),String(n)));
    count.value=String(intent.count ?? 1);
    count.disabled=locked || Boolean(intent.firstOnly);
    const n=()=>Number(count.value);
    const distinct=element('input','settings-switch');
    distinct.type='checkbox';
    distinct.id='threadDistinct';
    distinct.checked=Boolean(intent.distinct);
    distinct.disabled=Boolean(intent.sameAgent);
    const layout=element('label','thread-assignment');
    layout.append(distinct,element('span','',t('每个线程使用不同智能体','Different agents')));
    const mode=element('div','thread-mode');
    mode.id='threadMode';
    mode.setAttribute('role','group');
    mode.setAttribute('aria-label',t('分配方式','Assignment'));
    const same=button(t('问同一个问题','Same question'),'dialog-btn',()=>setMode(false));
    same.disabled=Boolean(intent.firstOnly);
    const divide=button(t('分别分工','Separate tasks'),'dialog-btn',()=>setMode(true));
    mode.append(same,divide);
    heading.append(mode,layout);
    const warning=note(retry ?
      t('只在新线程重试失败的任务。之前的操作可能已改动文件，请核对模型、材料和目录。原成功回答会保留。上次对话和附件不会自动带入。',
        'Failed tasks run in fresh threads. Earlier attempts may have modified files. Check each model, input and folder. Successful replies stay intact. History and attachments are not copied.') :
      t('未能匹配全部分工。请逐条填写并核对，或切换为同问。','Some assignments are unclear. Complete each task or switch to one shared question.'));
    warning.hidden=!retry && !intent.unresolvedTasks;
    if (intent.firstOnly) {
      warning.hidden=false;
      warning.textContent=t('只执行第 1 项。完成后在本窗口点「审阅下一步」接着做。下步草稿不保存到磁盘，文件和参考文字需重新选择。',
        'Only task 1 runs now. Use Review next step in this window after it finishes. The draft stays in memory. Select files and reference text again.');
    }
    if (intent.resumeStep) {
      warning.hidden=false;
      warning.textContent=t('这是上一步留下的草稿。请核对任务、模型、参考文字和文件，再批准执行。',
        'Review the draft, model, reference text and files before approving this next step.');
    }
    if (intent.needsFiles?.some(Boolean)) warning.append(' '+t(
      '请为原先使用了文件的任务重新选择材料，或返回原来的交付清单重新合稿。',
      'Reselect the inputs for tasks that used files, or reopen the original delivery list to merge again.'));
    warning.classList.add('thread-warning');
    const hint=element('div','thread-batch-info');
    hint.append(heading,warning);
    if ((intent.unresolvedTasks || intent.unresolved) && intent.originalText) {
      const original=element('details','thread-source-text');
      original.append(element('summary','',t('查看原始要求','Show original request')),element('p','',intent.originalText));
      hint.append(original);
    }
    const board=element('div','thread-board');
    const rules=element('details','thread-options thread-rules');
    const title=element('summary','');
    const selectors=element('div','thread-selectors');
    function rule(label,id,initial) {
      const select=field(selectors,label,id);
      for (const [value,caption] of [['',t('不限','Any')],['same',t('相同','Same')],['different',t('不同','Different')]])
        select.add(new Option(caption,value));
      select.value=initial || '';
      return select;
    }
    const modelRule=rule(t('模型 ID','Model ID'),'threadModelRule',intent.modelRule);
    const providerRule=rule(t('供应商','Provider'),'threadProviderRule',intent.providerRule);
    rules.append(title,selectors,note(t('按模型 ID 和供应商配置判断。同一供应商的不同协议只算一家，CLI 默认模型无法参与指定比较。',
      'Compares configured model IDs and providers. Protocols under one provider count once. CLI defaults cannot establish identity.')));
    rules.open=Boolean(modelRule.value || providerRule.value);
    const scope=element('div','thread-scope');
    const place=field(scope,t('工作目录','Working directory'),'threadPlacement');
    const base=field(scope,t('基线','Baseline'),'threadBase');
    const details=note();
    scope.append(details);
    const caution=element('label','thread-confirm');
    const check=element('input');
    check.type='checkbox';
    caution.append(check,element('span','',t('我已核对每个线程的任务、模型和工作目录','I have checked the tasks, models and folders')));
    const enable=element('input'),planToggle=element('label','thread-plan-toggle');
    enable.type='checkbox';enable.id='threadPlanEnabled';
    enable.checked=Boolean(intent.planReview);
    planToggle.append(enable,element('span','',t('发送前审阅计划','Review plan before sending')));
    const limit=field(scope,t('计划时限','Plan time limit'),'threadMinutes');
    for (const value of [0,5,15,30,60,120])
      limit.add(new Option(value ? t('{n} 分钟','{n} minutes',{n:value}) : t('不限时','No time limit'),String(value)));
    limit.value=String(intent.minutes || 0);
    const summary=field(fields,t('原对话的汇总要求','Instructions for the original chat'),'threadSummary','textarea');
    summary.maxLength=2000;
    summary.rows=2;
    summary.placeholder=t('可选，例如对照数据来源，列出差异并统稿。仅发给汇总方。','Optional. For example, compare sources and write a final report. Only the original chat receives this.');
    summary.value=intent.summary || '';
    const advice=element('input','settings-switch');
    advice.type='checkbox';
    advice.id='threadAdvice';
    advice.checked=intent.advice===true;
    const ask=element('label','thread-assignment');
    ask.append(advice,element('span','',t('请汇总方按需拟一条追问，由我审阅后发送','Let the summary suggest one follow-up for me to review and send')));
    fields.append(hint,rules,board,summary.parentElement,ask,scope,planToggle,caution);

    let split=Boolean(intent.split || retry && n()>1);
    let review=Boolean(retry || intent.unresolvedTasks || chat.threadWorkspace);
    let manualPlace=intent.placement, reading=false, git, waiting=false;
    const rows=[];
    const countVisible=()=>Math.max(n(),1);
    const separate=()=>split && n()>1;
    const comparing=()=>n()>1 && Boolean(modelRule.value || providerRule.value);
    const planning=()=>!merge && (separate() || comparing() || enable.checked || intent.requirePlan);
    const different=()=>n()>1 && (distinct.checked || retry);
    const perAgent=()=>different() || n()>1 && intent.independent && !intent.sameAgent;
    const perModel=()=>separate() || perAgent() || comparing() || n()>1 && intent.independent;
    const visible=()=>rows.slice(0,countVisible());
    const selectRows=()=>perAgent() ? visible() : [rows[0]];
    const taskRows=()=>separate() ? visible() : [rows[0]];
    const routeOf=r=>perAgent() ? r.route.value : rows[0].route.value;
    const target=r=>selectAgent(routeOf(r));
    const modelOf=r=>target(r)?.variants?.find(v=>v.key===r.model.value);
    const modelFor=r=>modelOf(perModel() ? r : rows[0]);
    function reconfirm() {
      review=true;
      check.checked=false;
      caution.hidden=false;
    }
    fields.addEventListener('input',event=>{
      if (!caution.hidden && event.target!==check) check.checked=false;
    });
    function setMode(value) {
      if (split===value) return;
      if (rows.slice(1).some(r=>r.prompt.value || r.files.length)) reconfirm();
      split=value;
      render();
      refresh();
    }
    function models(row,wanted) {
      const {model,mark}=row;
      const agent=target(row);
      const current=wanted ?? model.value;
      const keep=agent?.variants?.find(v=>!v.disabled && v.key===current);
      // A lost selection must stay empty across layout and count changes.
      // Only a user selection can clear it, even if the old model ID exists
      // under a new connection revision or another provider.
      if (wanted!==undefined && !keep && (agent?.variants || wanted)) {
        row.needsModel=true;
        reconfirm();
      }
      model.replaceChildren();
      mark.replaceChildren();
      if (agent) {
        mark.append(providerMark(provider(agent.id)));
        if (row.index && !different()) mark.append(element('span','',agent.name));
      }
      if (agent?.variants) {
        if (row.needsModel) {
          const choose=new Option(t('请重新选择模型','Choose a model again'),'');
          choose.disabled=true;
          model.add(choose);
        }
        for (const v of agent.variants) {
          const option=new Option(v.model,v.key);
          option.disabled=Boolean(v.disabled);
          model.add(option);
        }
        model.value=row.needsModel ? '' : keep?.key || agent.key;
      }
      model.parentElement.hidden=!agent?.variants;
    }
    function card(index) {
      const key=index || '';
      const task=intent.tasks?.[index] || {};
      const container=element('section','thread-card');
      const header=element('div','thread-row-heading');
      const mark=element('span','thread-agent-mark');
      const title=element('strong','',t('线程 {n}','Thread {n}',{n:index+1}));
      const run=element('input'),pick=element('label','thread-plan-toggle');
      run.type='checkbox';run.id='threadRun'+key;
      run.checked=intent.firstOnly ? index===0 : intent.selectedSlots?.includes(index+1) ?? true;
      run.disabled=Boolean(intent.firstOnly);
      pick.append(run,element('span','',t('本次执行','Include now')));
      header.append(title,mark,pick);
      const selectors=element('div','thread-selectors');
      const route=field(selectors,t('智能体','Agent'),'threadRoute'+key);
      const model=field(selectors,t('模型','Model'),'threadModel'+key);
      const ids=rows.map(r=>r.route.value);
      const preferred=index ? intent.include?.[index] ||
        choices.find(c=>!c.disabled && !ids.includes(c.id))?.id :
        intent.include?.[0] || intent.harness || (intent.distinct || intent.exclude?.length ? plan.ids[0] : chat.harness);
      route.add(new Option(t('请选择','Choose…'),''));
      for (const choice of choices) {
        const name=[choice.name,!choice.variants && choice.model,choice.disabled && t('不可用','Unavailable')].filter(Boolean).join(' · ');
        const option=new Option(name,choice.id);
        option.disabled=Boolean(choice.disabled);
        route.add(option);
      }
      route.value=(!intent.unresolved || intent.reviewed) && selectAgent(preferred) ? preferred : '';
      route.disabled=retry;
      const taskBox=element('div','thread-task-fields');
      const inputs=element('fieldset','thread-inputs');
      inputs.append(element('legend','',t('等待并引用以下线程的答复','Wait for and include replies from')));
      const checks=[];
      for (let slot=1;slot<=index;slot++) {
        const label=element('label','thread-plan-toggle');
        const box=element('input');
        box.type='checkbox';
        box.checked=Boolean(task.after?.includes(slot));
        box.id='threadFrom'+index+'-'+slot;
        checks.push(box);
        label.append(box,element('span','',t('线程 {n}','Thread {n}',{n:slot})));
        inputs.append(label);
      }
      const prompt=field(taskBox,t('任务','Task'),'threadPrompt'+key,'textarea');
      prompt.value=task.prompt ?? (index ? '' : intent.prompt || '');
      prompt.setAttribute('aria-describedby','threadSendHelp');
      if (!index) prompt.dataset.modalFocus='';
      const extra=element('details','thread-options');
      const toggle=element('summary','',t('角色、交付要求和参考文字','Role, deliverable and reference text'));
      const optional=element('div','thread-brief');
      const stage=field(optional,t('阶段','Stage'),'threadStage'+key);
      for (const [value,labels] of Object.entries(graph.stages)) stage.add(new Option(t(...labels),value));
      stage.value=task.stage || 'task';
      const plannedFiles=field(optional,t('拟改文件','Proposed edits'),'threadPlannedFiles'+key,'input');
      plannedFiles.value=task.plannedFiles || '';
      plannedFiles.maxLength=4096;
      plannedFiles.placeholder=t('可选，按项目相对路径填写','Optional project paths');
      const role=field(optional,t('角色','Role'),'threadRole'+key,'input');
      role.value=task.role || '';
      role.maxLength=100;
      const deliverable=field(optional,t('交付与验收要求','Deliverable and acceptance criteria'),'threadDeliverable'+key,'input');
      deliverable.value=task.deliverable || '';
      const material=field(optional,t('参考文字','Reference text'),'threadMaterial'+key,'textarea');
      material.rows=2;
      material.value=task.material || '';
      extra.append(toggle,optional);
      extra.open=Boolean(role.value || deliverable.value || material.value || plannedFiles.value || task.stage);
      const prior=intent.previousInputs?.[index] || [];
      if (prior.length) {
        extra.open=true;
        const warn=note(t('这项任务需要之前的答复。请选取节选或补充参考文字。','This task needs an earlier reply. Choose an excerpt or add reference text.'));
        warn.classList.add('thread-warning');
        optional.insertBefore(warn,material.parentElement);
        for (const input of prior) {
          const use=button(t('引用上次 #{n} 的答复','Include earlier reply #{n}',{n:input.slot}),'thread-new',()=>{
            const current=selected();
            const plan=current?.id===chat.id && graph.recovery(state.chats,current,intent.previous,intent.resumeStep?'summary':'retry');
            const previous=plan && plan.rows.find(r=>r.chatId===input.chatId && r.replyId===input.replyId);
            if (!previous || previous.status!=='done' || previous.chat.archived || !previous.reply.text?.trim())
              return notice(t('原答复不可用，请补充参考文字。','The reply is unavailable. Add the reference text manually.'));
            const text=CognixHandoff.redact(previous.reply.text.trim());
            const excerpt=text.slice(0,8000).replace(/[\uD800-\uDBFF]$/,'');
            material.value=[material.value.trim(),'#'+input.slot+' · '+excerpt+(text.length>excerpt.length?' […]':'')].filter(Boolean).join('\n\n');
            material.dispatchEvent(new Event('input',{bubbles:true}));
            material.focus();
          });
          use.disabled=!input.chatId;
          optional.insertBefore(use,material.parentElement);
        }
      }
      const filesBox=element('div','thread-file-list');
      const add=button(t('选择项目材料','Select project files'),'thread-new',async()=>{
        if (waiting) return;
        try {
          waiting=true;
          refresh();
          const next=await core.workspace(chat,'choose');
          if (!container.isConnected || !next.length) return;
          check.checked=false;
          row.files=[...new Set([...row.files,...next])];
          showFiles(row);
        } catch(error) {notice(error.message,{tone:'error'});}
        finally {waiting=false;refresh();}
      });
      add.prepend(CognixIcon('plus'));
      taskBox.append(inputs,extra,filesBox,add);
      container.append(header,selectors,taskBox);
      const row={index,container,header,mark,selectors,route,model,taskBox,prompt,role,material,deliverable,add,filesBox,
        run,pick,stage,plannedFiles,toggle,inputs,checks,
        files:[...(task.files || [])]};
      route.onchange=()=>{
        if (separate()) reconfirm();
        render();
      };
      model.onchange=()=>{
        const selected=modelOf(row);
        if (selected && !selected.disabled) row.needsModel=false;
        if (!caution.hidden) check.checked=false;
      };
      return row;
    }
    function showFiles(row) {
      const links=row.files.map((name,index)=>{
        const item=element('span','thread-input-chip',name);
        if (!merge) item.append(iconButton('x',t('移除','Remove')+' '+name,'icon-btn',()=>{
          check.checked=false;
          row.files.splice(index,1);
          showFiles(row);
          refresh();
        }));
        return item;
      });
      row.filesBox.replaceChildren(...links);
      row.filesBox.hidden=links.length===0;
    }
    async function inspect() {
      if (reading || git) return;
      reading=true;
      try {
        git=await core.workspace(chat,'inspect');
        if (git.git) {
          base.add(new Option('HEAD · '+git.head.slice(0,10),git.head));
          for (const ref of git.branches)
            base.add(new Option(ref.name+' · '+ref.base.slice(0,10),ref.base));
          if (intent.base && [...base.options].some(o=>o.value===intent.base)) base.value=intent.base;
          else if (intent.base) reconfirm();
        }
      } catch(error) {git={note:error.message};}
      finally {reading=false;if (fields.isConnected) {placement();refresh();}}
    }
    function placement() {
      const safe=visible().every(row=>target(row)?.readOnly);
      const isolated=Boolean(chat.threadWorkspace || merge);
      const choices=[];
      if (!isolated && n()<2) choices.push(['',t('当前项目','Current project')]);
      if (!isolated && safe) choices.push(['read-only',t('原项目 · 只读','Project · read only')]);
      choices.push(['copy',t('独立副本 · 只复制所选材料','Separate folders · selected files only')]);
      if (!merge) choices.push(['git',t('Git 独立工作树','Separate Git worktrees')]);
      if (!isolated && !intent.isolated && n()>1) choices.push(['serial',t('原项目 · 逐个执行','Project · one at a time')]);
      place.replaceChildren(...choices.map(([v,name])=>new Option(name,v)));
      const hasFiles=taskRows().some(row=>row.files.length);
      const preferred=hasFiles || isolated || retry ? 'copy' : n()>1 && !separate() && safe ? 'read-only' : n()>1 ? 'copy' : '';
      place.value=choices.some(([v])=>v===manualPlace) ? manualPlace : preferred;
      place.disabled=Boolean(merge);
      const selected=place.value;
      if (selected==='git') void inspect();
      base.parentElement.hidden=selected!=='git' || !git?.git;
      for (const row of rows) row.add.hidden=selected!=='copy' || Boolean(merge);
      const prefix=chat.threadWorkspace && !merge ?
        t('新目录将以原项目为来源，不会继承当前副本。','The new folders use the original project, without edits in this copy. ') : '';
      const copy=merge ?
        t('合稿只读取下列交付版本的副本。请把成稿写在新目录中。','Use copies of the selected deliveries. Save the combined draft in its new folder.') :
        t('每个线程在自己的文件夹中工作。没有选择材料时从空目录开始。目录分开不能限制访问其他路径。','Each thread gets its own folder, empty unless you select inputs. Separate folders do not block access to other paths.');
      const tree=reading ? t('正在核对 Git 基线…','Checking the Git baseline…') :
        !git?.git ? git?.note || t('没有可用的 Git 基线。请选择其他目录方式。','No Git baseline is available. Choose a different option.') :
        (git.dirty ? t('检测到未提交改动。','Uncommitted changes detected. ') : '')+
        t('只带入所选提交，不含未提交改动和未跟踪文件。各工作树共享 Git 仓库。','Only the selected commit is included. Uncommitted and untracked files stay here. Worktrees share a Git repository.');
      const readOnly=t('目标线程及关联追问使用 CLI 原生只读模式。','Targets and linked follow-ups use the CLI’s native read-only mode. ')+
        (chat.harness==='deepseek' ? '' : t('汇总仍按原对话的权限限制执行。','The summary follows the original chat’s permission limits.'));
      details.textContent=prefix+({'copy':copy,git:tree,'read-only':readOnly,
        serial:t('将在原项目中依次执行，后一个任务能看到之前的修改。','Tasks run in order in the project and can see prior edits.')}[selected] || '');
      details.hidden=!details.textContent;
      details.classList.toggle('thread-warning',selected==='serial' || selected==='git' && !reading && (!git?.git || git.dirty));
      caution.hidden=!review && selected!=='serial';
    }
    place.onchange=()=>{manualPlace=place.value;check.checked=false;placement();};
    base.onchange=()=>{check.checked=false;};
    function render() {
      const multi=n()>1;
      layout.hidden=!multi || locked;
      mode.hidden=!multi || locked;
      planToggle.hidden=Boolean(merge || separate() || comparing() || intent.requirePlan);
      rules.hidden=locked || !multi;
      title.textContent=t('模型与供应商要求','Model and provider requirements')+
        (comparing() ? ' · '+[modelRule,providerRule].filter(s=>s.value).map(s=>
          s.previousElementSibling.textContent+' '+s.selectedOptions[0].textContent).join(' / ') : '');
      limit.parentElement.hidden=!planning();
      summary.parentElement.hidden=ask.hidden=!planning();
      heading.hidden=locked;
      same.setAttribute('aria-pressed',String(!separate()));
      divide.setAttribute('aria-pressed',String(separate()));
      while (rows.length<countVisible()) {
        const row=card(rows.length);
        rows.push(row);
        const restoring=retry || intent.reviewed && row.index<intent.count;
        models(row,intent.modelKeys?.[row.index] ?? (restoring ? '' : undefined));
        showFiles(row);
      }
      for (const row of visible()) {
        const second=row.index>0;
        row.inputs.hidden=!second || !separate() || Boolean(intent.isolated);
        row.pick.hidden=!separate() || locked;
        row.stage.parentElement.hidden=row.plannedFiles.parentElement.hidden=!planning();
        row.toggle.textContent=planning() ? t('阶段、拟改文件、验收与材料','Stage, edits, acceptance and inputs') :
          t('角色、交付要求和参考文字','Role, deliverable and reference text');
        row.header.hidden=!multi || !perModel();
        row.selectors.hidden=second && !perModel();
        row.route.parentElement.hidden=second && !perAgent();
        row.taskBox.hidden=second && !separate();
        row.prompt.rows=separate() ? 2 : 4;
        row.prompt.previousElementSibling.textContent=separate() ? t('任务','Task') : t('首条消息','First message');
        row.container.hidden=row.selectors.hidden && row.taskBox.hidden;
        models(row);
      }
      board.classList.toggle('thread-per-task',separate());
      board.replaceChildren(...visible().map(r=>r.container));
      if (multi && !separate() && perModel()) board.append(rows[0].taskBox);
      else rows[0].container.append(rows[0].taskBox);
      placement();
    }
    count.onchange=distinct.onchange=modelRule.onchange=providerRule.onchange=()=>{if (split) reconfirm();render();};
    enable.onchange=()=>{check.checked=false;render();};
    render();

    function task(row) {
      const value={prompt:row.prompt.value};
      const after=row.checks.flatMap((box,i)=>box.checked?[i+1]:[]);
      if (separate() && after.length && !intent.isolated) value.after=after;
      for (const key of ['role','material','deliverable']) if (row[key].value.trim()) value[key]=row[key].value.trim();
      if (planning() && row.stage.value!=='task') value.stage=row.stage.value;
      if (planning() && row.plannedFiles.value.trim()) value.plannedFiles=row.plannedFiles.value.trim();
      if (row.files.length) value.files=row.files.slice();
      return value;
    }
    function read() {
      const selectedRows=visible().filter(r=>!separate() || locked || r.run.checked);
      const ids=(perAgent() ? selectedRows : [rows[0]]).map(r=>r.route.value);
      const tasks=selectedRows.map(r=>task(separate() ? r : rows[0]));
      const models=selectedRows.map(modelFor);
      const reselect=selectedRows.find(r=>r.needsModel && (!r.index || perModel()));
      const missing=selectedRows.some((row,i)=>!target(row) || target(row).disabled ||
        target(row).variants && (!models[i] || models[i].disabled));
      const shortage=different() && !retry && plan.available<selectedRows.length;
      const repeated=different() && !retry && new Set(ids).size!==ids.length;
      const invalid=tasks.some(a=>!a.prompt.trim());
      const mode=place.value;
      const slots=selectedRows.map(r=>r.index+1);
      const policy=routing.policy({modelRule:comparing() && modelRule.value,providerRule:comparing() && providerRule.value,
        distinct:different() && !retry,sameAgent:intent.sameAgent,firstOnly:intent.firstOnly,isolated:intent.isolated});
      const conflict=!missing && routing.issue(models.map((v,i)=>v?.r || {harness:routeOf(selectedRows[i])}),policy);
      let issue;
      if (!n()) issue=t('每次可新建 1 至 4 个线程，请选择数量。','Choose between one and four new threads.');
      else if (planning() && (summary.value.trimStart().startsWith('/') || summary.value.length>2000))
        issue=t('请用 2,000 字以内的普通文字说明汇总要求。','Use plain text up to 2,000 characters for the summary instructions.');
      else if (!selectedRows.length) issue=t('请至少选择一个本次执行的阶段。','Select at least one stage to run.');
      else if (tasks.some((a,i)=>!routing.validInputs(a.after,slots.slice(0,i))))
        issue=t('被引用的线程没有勾选。请勾选该线程或取消引用。','Select the prerequisite task or remove its reply from the inputs.');
      else if (tasks.some(a=>a.stage==='research' && a.plannedFiles))
        issue=t('调研阶段不能安排文件写入。请清空拟改文件或更换阶段。','Remove proposed edits from research or choose another stage.');
      else if (shortage) issue=t('当前仅有 {n} 个符合条件的智能体。请减少线程数或检查安装和模型配置。','Only {n} eligible agents. Reduce the count or check installations and models.',{n:plan.available});
      else if (repeated) issue=t('请为每个线程选择不同的智能体。','Choose a different agent for each thread.');
      else if (intent.unresolved && !ids[0]) issue=t('无法确定智能体名称或数量，请核对每个目标和首条消息。','Check the agent names, count and first message.');
      else if (reselect) issue=t('线程 {n} 的原连接或模型已变更或不可用，请重新选择模型。',
        'The original connection or model for thread {n} changed or is unavailable. Choose a model again.',{n:reselect.index+1});
      else if (missing) issue=t('请选择可用的智能体和模型。','Choose an available agent and model.');
      else if (conflict) issue=({
        'model-same':t('请为每条任务选用相同的模型 ID。','Choose the same explicit model ID for all tasks.'),
        'model-different':t('请为每条任务选用不同的模型 ID。','Choose a different explicit model ID for each task.'),
        'provider-same':t('请选择同一供应商的连接。','Choose connections from one provider.'),
        'provider-different':t('请选择不同供应商的连接。','Choose connections from different providers.'),
      })[conflict] || t('请核对智能体选择。','Check the selected agents.');
      else if (tasks.some(a=>a.prompt.trimStart().startsWith('/'))) issue=t('请发送普通文字，暂不转发斜杠命令。','Send plain text. Slash commands cannot be forwarded.');
      else if (tasks.some(a=>graph.taskText(a,document.documentElement.lang.startsWith('en')).length>32000))
        issue=t('每条任务含材料和要求最多 32,000 个字符。','Each task including materials must fit in 32,000 characters.');
      else if (mode!=='copy' && tasks.some(a=>a.files?.length)) issue=t('所选材料需要独立副本。请移除材料或切回独立副本。','Remove selected files or use separate folders.');
      else if (tasks.some((a,i)=>intent.needsFiles?.[i] && !a.files?.length))
        issue=t('重试前请重新选择项目材料。','Select the required project files again before retrying.');
      else if (tasks.some((a,i)=>intent.previousInputs?.[i]?.length && (!a.material?.trim() ||
          a.material.trim()===intent.tasks[i].material?.trim() && !intent.reviewed)))
        issue=t('请先补充之前依赖的答复或新的参考文字。','Add the previous reply or replacement reference text.');
      else if (tasks.some(a=>a.files?.length>64)) issue=t('每个线程最多选择 64 个文件。','Choose at most 64 files per thread.');
      else if (mode==='git' && (reading || !base.value)) issue=details.textContent;
      else if (selectedRows.length>1 && mode!=='serial' && models.some(v=>v && !v.mode))
        issue=t('当前版本无法核验权限模式，请选择逐个执行或取消。','The permission mode cannot be verified. Choose sequential execution or cancel.');
      else if (separate() && invalid) issue=t('请逐条填写要分配的任务。','Enter a task for each thread.');
      const message=(n()>1 ? (separate() ? t('只发送各自的任务与勾选的答复。','Threads get their own tasks and selected replies only. ') :
        t('向 {n} 个独立线程发送同一条消息。','Send the same message to {n} threads. ',{n:n()})) :
        t('只发送上面的消息和所选材料，不附带原对话。','Only the message and selected materials will be sent. '))+
        t('各线程分别消耗模型额度，原对话的智能体会汇总本次问答。','Each thread uses model quota. The original agent will summarize these exchanges.');
      const settings={harness:ids[0],count:selectedRows.length,prompt:tasks[0]?.prompt,
        ...(planning() && {policy,...(summary.value.trim() && {summary:summary.value.trim()}),...(advice.checked && {advice:true})}),
        ...(perAgent() && !different() && {independent:true}),
        ...(ids.length>1 && {harnesses:ids}),...(intent.exclude?.length && {exclude:intent.exclude}),
        ...(separate() && {split:true}),...(planning() || separate() || Object.keys(tasks[0]).length>1 ? {tasks} : {}),
        ...(models.every(Boolean) && {modelKeys:models.map(v=>v.key)}),
        ...(mode && {placement:mode}),...(mode==='git' && {base:base.value}),...(merge && {merge}),
        ...(retry && {operation:'retry',previous:intent.previous})};
      const planner=planning() ? {slots,total:n(),minutes:Number(limit.value)} : null;
      // Unapproved task text stays only in this window. Do not pass saved
      // paths, reference text, permissions or the first approval to a new turn.
      let next;
      if (intent.firstOnly && n()===2 && separate()) {
        const {prompt,role,deliverable,stage,after}=task(rows[1]);
        if (prompt.trim() && prompt.length<=32000) next={task:{prompt,role,deliverable,stage},
          input:Boolean(after?.length),harness:routeOf(rows[1]),modelKey:modelFor(rows[1])?.key || ''};
      }
      return {settings,ids,models,planner,next,manage:missing || shortage,issue,message,
        disabled:Boolean(issue || invalid || waiting || !caution.hidden && !check.checked)};
    }
    function reviewOptions() {
      const {settings,planner}=read();
      return {...intent,...settings,count:n(),include:selectRows().map(r=>r.route.value),distinct:distinct.checked,split:separate(),unresolved:false,
        modelRule:modelRule.value,providerRule:providerRule.value,summary:summary.value.trim(),advice:advice.checked,
        selectedSlots:planner?.slots,planReview:enable.checked,minutes:Number(limit.value),
        modelKeys:visible().map(r=>modelFor(r)?.key ?? ''),tasks:taskRows().map(task),reviewed:true,placement:place.value};
    }
    return {read,reviewOptions};
  }
  return {create,field};
})();

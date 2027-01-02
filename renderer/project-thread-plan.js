'use strict';

// This module owns only the review page. Workspaces and CLI processes are
// created by the existing reservation path after an explicit second action.
window.CognixThreadPlan=(()=>{
  const t=(zh,en,values)=>uiText(zh,en,values);
  const graph=CognixProjectThreadState;
  const stageName=s=>t(...(Object.hasOwn(graph.stages,s) ? graph.stages[s] : graph.stages.task));
  const policy=route=>route.mode==='channel' ? t('CLI 默认权限','CLI permissions') :
    CognixApproval.modeLabel(route.mode,route.harness);
  const caption=route=>[provider(route.harness)?.name,route.version,
    route.channel==='preview' && t('预览','Preview'),CognixProjectThreads.providerLabel(route.providerId,
      chatConnection(route.providerId)?.name),route.model || t('CLI 默认','CLI default'),
    route.reasoningEffort && pickerEffortLabel(route.reasoningEffort),policy(route)].filter(Boolean).join(' · ');
  const settingsOf=(chat,policy)=>({...routeSettings(chat),mode:policy.mode || 'channel',
    version:policy.version || '',channel:availability.get(chat.harness)?.update?.channel || ''});
  const name=k=>({
    route:t('负责人或模型','Owner or model'),mode:t('权限','Permissions'),stage:t('阶段','Stage'),
    role:t('角色','Role'),prompt:t('任务','Task'),deliverable:t('验收','Acceptance'),plannedFiles:t('拟改文件','Proposed edits'),
    files:t('材料文件','Files'),material:t('参考文字','Reference text'),placement:t('工作目录','Folder'),
    minutes:t('时限','Time limit'),recipients:t('执行范围','Selected stages'),summary:t('汇总方','Summary'),
    after:t('引用答复','Reply inputs'),policy:t('分工要求','Constraints'),goal:t('汇总要求','Synthesis'),advice:t('追问建议','Follow-up suggestion'),
  })[k];
  const limit=minutes=>minutes ? t('{n} 分钟','{n} minutes',{n:minutes}) : t('不限时','No time limit');
  function row(label,value) {
    const line=element('div','thread-plan-line');
    line.append(element('span','',label),element('span','',value));
    return line;
  }
  function describe(chat,{settings,models,planner},revision) {
    const core=CognixProjectThreads,readOnly=settings.placement==='read-only';
    const parent=core.approval(chat,readOnly && chat.harness==='deepseek' ? {mode:'deepseek-read-only'} : undefined);
    const english=document.documentElement.lang.startsWith('en');
    const items=settings.tasks.map((task,i)=>{
      const route=models[i]?.r;
      if (!route) throw Error(t('模型已变化，请重新选择。','The model changed. Select it again.'));
      const mode=core.approval(route,readOnly ? {mode:'deepseek-read-only'} : parent);
      if (parent.invalid || mode.invalid) throw Error(t('无法保留当前权限，请重新核对。','Cannot preserve permissions. Review the plan again.'));
      return {...settingsOf(route,mode),text:graph.taskText(task,english),
        slot:planner.slots[i],files:task.files || [],stage:task.stage || 'task',after:task.after};
    });
    return {revision,headId:chat.headId,total:planner.total,minutes:planner.minutes,
      placement:settings.placement || '',base:settings.base,source:settingsOf(chat,parent),items,
      policy:settings.policy,goal:settings.summary,advice:settings.advice,operation:settings.operation,previous:settings.previous};
  }

  function changes(before,after) {
    if (!before) return [];
    const list=[];
    for (const k of ['placement','minutes','recipients','summary','policy','goal','advice'])
      if (before[k]!==after[k]) list.push(name(k));
    for (const step of after.rows) {
      const old=before.rows.find(r=>r.slot===step.slot);
      if (!old) continue;
      const keys=Object.keys(step).filter(key=>key!=='slot' && step[key]!==old[key]);
      if (keys.length) list.push('#'+step.slot+' '+keys.map(name).join(' / '));
    }
    return list;
  }
  function snapshot(spec,tasks,versions) {
    return {placement:JSON.stringify([spec.placement,spec.base]),minutes:spec.minutes,
      recipients:JSON.stringify([spec.total,spec.items.map(item=>item.slot)]),summary:JSON.stringify(spec.source),policy:JSON.stringify(spec.policy),goal:spec.goal,advice:spec.advice,
      rows:spec.items.map((item,i)=>({
        slot:item.slot,route:JSON.stringify([routeSettings(item),item.version,item.channel]),mode:item.mode,stage:item.stage,
        role:tasks[i].role,prompt:tasks[i].prompt,deliverable:tasks[i].deliverable,plannedFiles:tasks[i].plannedFiles,
        files:JSON.stringify([item.files,versions[i]]),material:tasks[i].material,after:JSON.stringify(item.after),
      }))};
  }
  function create({fields,submit,actions,refresh,previous}) {
    const original=submit.textContent;
    const view=element('section','thread-fields thread-plan-review');
    view.hidden=true;
    fields.after(view);
    let active,prior=previous;
    const back=button(t('返回修改','Edit plan'),'dialog-btn',()=>{
      edit();
      refresh();
      fields.querySelector('textarea')?.focus();
    });
    back.id='threadPlanEdit';
    back.hidden=true;
    actions.insertBefore(back,submit);
    function edit() {
      view.replaceChildren();
      back.hidden=view.hidden=true;
      fields.hidden=false;
      active=undefined;
      submit.textContent=original;
    }
    function sync(data) {
      if (!active) submit.textContent=data.planner ? t('审阅计划','Review plan') : original;
      if (data.planner && !data.issue && !active)
        data.message=t('先审阅负责人、发送材料和验收条件。此步不会启动线程。','Review owners, inputs and acceptance criteria. No threads will start yet.');
      if (active) data.message=t('仅执行勾选的任务和一次汇总。工具、写入和对外发送仍按原权限处理。计划本身不强制只读。',
        'Only selected tasks and one summary will run. Existing tool, write and sharing permissions still apply. The plan cannot enforce read-only access.');
    }
    async function preview(chat,data,valid) {
      const {settings}=data;
      const revision=(prior?.revision || 0)+1;
      const spec=describe(chat,data,revision);
      if (!await queueSync(true) || !valid()) throw Error(t('对话已变化，请重新审阅。','The chat changed. Review again.'));
      const ticket=await CognixProjectThreads.workspace(chat,'plan',{plan:spec});
      if (!valid()) return;
      const reviewed=snapshot(spec,settings.tasks,ticket.fingerprints);
      const diff=changes(prior?.snapshot,reviewed);
      prior={snapshot:reviewed,revision};
      active={ticket,signature:JSON.stringify(spec)};
      fields.hidden=true;
      back.hidden=view.hidden=false;
      const heading=element('h3','',t('计划 v{v} · 执行 {n}/{total} 项','Plan v{v} · Run {n} of {total}',
        {v:revision,n:spec.items.length,total:spec.total}));
      heading.tabIndex=-1;
      view.append(heading);
      if (diff.length) view.append(element('p','modal-note thread-warning',
        t('相较上一版有变化 · ','Changed since the last review · ')+diff.join(' · ')));
      const placement=fields.querySelector('#threadPlacement').selectedOptions[0].textContent;
      view.append(row(name('placement'),[placement,spec.base].filter(Boolean).join(' · ')),
        row(name('minutes'),limit(spec.minutes)),row(name('summary'),caption(spec.source)));
      if (spec.goal) view.append(row(name('goal'),spec.goal));
      if (spec.advice) view.append(row(name('advice'),t('汇总方可拟一条草稿，不会自动发送','The summary may draft one question. You decide whether to send it.')));
      const policy=spec.policy || {};
      const requirements=[policy.distinct && t('不同智能体','Different agents'),policy.sameAgent && t('相同智能体','Same agent'),
        policy.isolated && t('独立作答，不共享答复','Independent tasks without reply sharing'),
        policy.firstOnly && t('只执行第一步','First step only'),
        policy.modelRule && (policy.modelRule==='same' ? t('相同模型 ID','Same model ID') : t('不同模型 ID','Different model IDs')),
        policy.providerRule && (policy.providerRule==='same' ? t('相同供应商','Same provider') : t('不同供应商','Different providers'))].filter(Boolean);
      if (requirements.length) view.append(row(name('policy'),requirements.join(' · ')));
      if (spec.items.some(item=>item.after?.length))
        view.append(element('p','modal-note thread-warning',t(
          '引用会把指定线程的答复文字发送给接收方，可能包含材料摘录。每条最多 8,000 个字符。上游失败或无文字时不会启动接收方。',
          'Linked reply text, including possible input excerpts, goes to the indicated recipients (up to 8,000 characters each). A failed or textless prerequisite blocks its recipient.')));
      if (spec.items.length!==spec.total) {
        const omitted=Array.from({length:spec.total},(_,i)=>i+1).filter(i=>!data.planner.slots.includes(i));
        view.append(element('p','modal-note thread-warning',
          t('本次跳过 {ids}。这些任务和材料不会发送，也不会稍后自动启动。','Skipping {ids}. These tasks and inputs will not be sent or started later.',{ids:omitted.map(i=>'#'+i).join('、')})));
      }
      for (const [i,item] of spec.items.entries()) {
        const task=settings.tasks[i],card=element('section','thread-plan-card');
        const top=element('div','thread-plan-owner');
        top.append(providerMark(provider(item.harness)),element('strong','','#'+item.slot+' · '+stageName(item.stage)),
          element('span','',caption(item)));
        const text=element('div','thread-plan-text',task.prompt);
        card.append(top,text);
        if (item.after?.length) card.append(row(name('after'),item.after.map(s=>'#'+s).join(' · ')));
        if (task.role) card.append(row(name('role'),task.role));
        card.append(row(name('plannedFiles'),task.plannedFiles || (item.stage==='research' ?
          t('要求不写入','No writes requested') : t('未指定','Unspecified'))));
        card.append(row(name('deliverable'),task.deliverable || t('按任务要求核对','Review against the brief')));
        const files=item.files.map((file,k)=>file+' · '+ticket.fingerprints[i][k].slice(0,10));
        card.append(row(name('files'),files.join('\n') || t('无附加文件','No extra files')));
        const exact=element('details','thread-plan-exact');
        exact.append(element('summary','',task.material ? t('查看首条消息和参考文字','View message and reference text') :
          t('查看完整首条消息','View full first message')),element('div','thread-plan-text',item.text));
        card.append(exact);
        view.append(card);
      }
      view.append(element('p','modal-note',t(
        '汇总方会看到已选任务和返回结果，结果可能引用材料。原项目或 Git 工作树中的可读内容取决于目录和工具权限。到时会请求停止仍在执行的任务。',
        'The summary receives selected briefs and results, which can quote inputs. Folder and tool permissions determine access to other files. A time limit requests a stop for unfinished work.')));
      submit.textContent=t('批准并执行 {n} 项','Approve and run {n}',{n:spec.items.length});
      heading.focus();
      view.scrollTop=0;
    }
    function grant(chat,data) {
      if (!active || !data.planner || active.signature!==JSON.stringify(describe(chat,data,prior.revision)))
        throw Error(t('计划内容已变化，请再次审阅。','The plan changed. Please review it again.'));
      return active.ticket;
    }
    return {sync,preview,grant,edit,get active(){return Boolean(active);},get previous(){return prior;}};
  }
  function receipt(meta) {
    if (!meta?.slots?.length || !Array.isArray(meta.slots) || !Array.isArray(meta.stages)) return [];
    const text=t('已批准 v{v} · {n}/{total} 项','Approved v{v} · {n} of {total}',
      {v:meta.revision,n:meta.slots.length,total:meta.total});
    return [element('div','thread-approved',[text,...meta.slots.map((slot,i)=>'#'+slot+' '+stageName(meta.stages[i])),
      meta.minutes && limit(meta.minutes)].filter(Boolean).join(' · '))];
  }
  return {create,receipt};
})();

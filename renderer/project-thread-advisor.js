'use strict';

// Explicit, one-shot planning. Opening this dialog, including from natural
// language, never sends a request or starts a harness.
window.CognixThreadAdvisor=(()=>{
  const t=(zh,en,values)=>uiText(zh,en,values);
  const core=()=>window.CognixProjectThreads;
  const ref=row=>({harness:row.harness,providerId:row.providerId || '',
    providerRevision:row.providerRevision || '',model:row.model || ''});
  // A CLI may remember a local model without a managed catalog entry. Keep
  // that preference in the editable route, never advertise it as verified.
  const publicRef=row=>row.providerId ? ref(row) : ref({harness:row.harness});
  const routeKey=r=>JSON.stringify(ref(r));
  const note=value=>element('p','modal-note',value);

  function planners() {
    return connectionCatalog.providers.filter(p=>p.kind==='api').flatMap(p=>
      enabledModels(p).map(model=>({value:{providerId:p.id,providerRevision:p.revision,model:model.id},
        label:core().providerLabel(p.id,connectionLabel(p))+' / '+model.id})));
  }
  function candidates(choices,rules) {
    const seen=new Set();
    return choices.filter(c=>!c.disabled && !rules.exclude?.includes(c.id)).flatMap(c=>
      c.variants.filter(v=>{
        if (v.disabled || CognixThreadRouting.issue([publicRef(v.r)],rules)) return false;
        const key=routeKey(v.r);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }));
  }
  function previous(draft,options) {
    if (!draft?.tasks?.length || draft.tasks.length!==draft.count) return;
    const tasks=[];
    for (const [i,task] of draft.tasks.entries()) {
      const n=options.findIndex(v=>v.key===draft.modelKeys?.[i]);
      if (n<0 || !task.prompt?.trim() || task.prompt.length>8000 || task.deliverable?.length>2000 ||
          !CognixThreadRouting.validInputs(task.after,tasks.map((_,k)=>k+1))) return;
      const {prompt,role,stage,deliverable,after}=task;
      tasks.push({route:'R'+(n+1),prompt,role,stage,deliverable,after});
    }
    return {tasks,...(draft.summary && {summary:draft.summary})};
  }

  function reviewFields(fields,chat,replyId) {
    const graph=CognixProjectThreadState;
    const items=graph.excerpts(state.chats,chat,replyId);
    const box=element('section','thread-review-inputs');
    box.append(note(t('仅向规划模型提供你勾选的答复，每份最多 4,000 个字符，可能包含材料摘录。','Only checked replies are shared with the planner. Each may include excerpts from inputs, up to 4,000 characters.')));
    const controls=items.map(item=>{
      const mark=element('input');
      mark.type='checkbox';
      mark.id='threadUseAnswer'+item.slot;
      const title='#'+item.slot+' · '+provider(item.agent).name;
      const label=element('label','thread-plan-toggle');
      label.append(mark,element('span','',title));
      const preview=element('details','thread-brief-review');
      preview.append(element('summary','',item.truncated?t('查看节选','View excerpt'):t('查看内容','Preview')),
        element('p','modal-note',item.text));
      const line=element('div','thread-review-line');
      line.append(label,preview);
      box.append(line);
      return {item,mark,title};
    });
    fields.append(box);
    const follow=CognixThreadEditor.field(fields,t('下一步','Next step'),'threadNextAction');
    follow.add(new Option(t('安排新线程','Plan new threads'),''));
    const targets=core().targets(chat);
    for (const {title,item} of controls) {
      const target=targets.find(c=>c.id===item.chatId && c.headId===item.replyId);
      if (target) follow.add(new Option(t('追问','Follow up')+' '+title,item.chatId));
    }
    return {
      controls:[follow,...controls.map(c=>c.mark)],
      options(choices,rules) {
        if (!follow.value) return candidates(choices,rules);
        const target=targets.find(c=>c.id===follow.value);
        const row=target && core().choices(target).find(c=>c.id===target.harness);
        return row?.variants.filter(v=>!v.disabled && !rules.exclude?.includes(target.harness) &&
          routeKey(v.r)===routeKey(target)).slice(0,1) || [];
      },
      read() {
        const selected=controls.filter(c=>c.mark.checked).map(c=>c.item);
        const dest=items.find(item=>item.chatId===follow.value);
        return {replyId,selected,...(dest && {follow:{chatId:dest.chatId,headId:dest.replyId}})};
      },
    };
  }

  function open(chat,intent={},draft) {
    const valid=current=>current?.id===chat.id && core().available(current) && !activeIn(current.id) &&
      !reservations.has(current.id) && window.CognixPrivacy?.settings.internalThreads;
    const changed=()=>t('项目、模型或草稿已变化，请重新打开分工。','The project, model or draft changed. Reopen the planner.');
    if (!chat || !valid(selected())) return notice(changed());
    const location=c=>JSON.stringify([core().snapshot(c),c.projectId,c.cwd,projectFor(c)?.directory,c.draft]);
    const before=location(chat);
    const plans=planners();
    const choices=core().choices(chat);
    const advisor=intent.advisor || {};
    const initial=intent.brief ?? advisor.brief ?? intent.originalText ?? '';
    openModal(intent.results ? t('根据答复再分工','Plan next steps') : t('智能分工','Plan a team'),body=>{
      const form=element('div','thread-form thread-advisor');
      const project=element('div','thread-project');
      project.append(CognixIcon('folder'),element('span','',projectFor(chat)?.name));
      const fields=element('div','thread-fields');
      const review=intent.results && reviewFields(fields,chat,intent.results);
      const field=CognixThreadEditor.field;
      const brief=field(fields,t('任务和分工要求','Task and constraints'),'threadBrief','textarea');
      brief.rows=4;
      brief.value=initial;
      brief.placeholder=t('例如，开三个线程。两人分别调研，第三人看完两份答复再核对。','For example, open three threads. Two research independently, then the third checks both answers.');
      if (review) brief.placeholder=t('例如，检查两份答复的统计口径，提出需要补查的问题。','For example, check both answers for mismatched data and propose what to verify.');
      brief.dataset.modalFocus='';
      const model=field(fields,t('规划模型','Planning model'),'threadAdvisorModel');
      model.add(new Option(t('选择已配置的 API 模型','Choose a configured API model'),''));
      for (const [i,p] of plans.entries()) model.add(new Option(p.label,String(i)));
      const preferred=advisor.planner || chat;
      const index=plans.findIndex(({value:r})=>r.providerId===preferred.providerId &&
        r.providerRevision===preferred.providerRevision && r.model===preferred.model);
      if (index>=0) model.value=String(index);
      const fallback=note(plans.length ?
        t('当前对话没有可直接调用的 API。可另选规划模型，或手动分工。','This chat has no direct API route. Choose a planner or assign manually.') :
        t('还没有可用的 API 模型。可以手动分工，或在模型设置里添加连接。','No usable API models. Assign manually or add a connection in Model settings.'));
      fallback.hidden=index>=0;
      const roster=element('details','thread-options');
      roster.id='threadRoster';
      const heading=element('summary','');
      const list=element('div','thread-roster');
      const explanation=note(t('仅把勾选的组合交给规划模型，最多 96 个。CLI 自选模型不参与模型或供应商对比。',
        'Only selected routes are shared with the planner, up to 96. CLI defaults cannot be used to compare models or providers.'));
      roster.append(heading,explanation,list);
      const toggle=label=>{
        const box=element('input');
        box.type='checkbox';
        const wrap=element('label','thread-plan-toggle');
        wrap.append(box,element('span','',label));
        return {box,wrap};
      };
      const include=toggle(t('同时发送上次任务和汇总要求，供模型修订','Include previous tasks and synthesis instructions for revision'));
      const context=toggle(t('附上最近一轮问答的文字','Include the last question and answer'));
      context.box.id='threadUseContext';
      const exchange=!review && CognixProjectThreadState.recentExchange(chat);
      if (exchange) {
        const line=element('div','thread-review-line');
        const preview=element('details','thread-brief-review');
        preview.append(element('summary','',t('预览节选','Preview excerpts')),
          note(t('你','You')+'\n'+exchange.question+'\n\n'+t('回复','Answer')+'\n'+exchange.answer));
        line.append(context.wrap,preview);
        fields.append(line);
      }
      const chosen=new Set(advisor.pool || choices.flatMap(c=>candidates([c],{}).slice(0,12).map(v=>v.key)));
      const marks=new Map();
      function selection(available,fixed) {
        return fixed ? available : available.filter(v=>chosen.has(v.key));
      }
      function show(available,fixed) {
        if (!roster.open) return;
        const rows=available.map(v=>{
          const title=provider(v.r.harness).name+' · '+v.model;
          if (fixed) return note(title);
          if (!marks.has(v.key)) {
            const {wrap,box}=toggle(title);
            box.dataset.agent=v.r.harness;
            box.checked=chosen.has(v.key);
            box.addEventListener('input',()=>{if (box.checked) chosen.add(v.key); else chosen.delete(v.key);});
            marks.set(v.key,wrap);
          }
          return marks.get(v.key);
        });
        if (rows.length!==list.childElementCount || rows.some((row,i)=>row!==list.children[i])) list.replaceChildren(...rows);
        explanation.hidden=fixed;
      }
      include.box.id='threadIncludePlan';
      include.box.checked=Boolean(advisor.planner);
      const json=toggle(t('纯 JSON 模式，适用于不支持工具调用的模型','JSON mode for models without tool calling'));
      json.box.id='threadAdvisorJson';
      json.box.checked=Boolean(advisor.textOnly);
      const disclosure=note(t('生成时会向所选模型发送分工要求、候选名单、模型 ID 和供应商代号，消耗模型额度。勾选的节选可能被写入任务。不会另附文件或聊天记录。执行前需要你确认。',
        'Planning uses quota and sends the brief, selected agents, model IDs and provider aliases. Checked excerpts may appear in proposed tasks. No other history or files are attached. You confirm before execution.'));
      fields.append(fallback,roster,include.wrap,json.wrap,disclosure);
      if (draft?.tasks?.some(task=>task.material || task.files?.length || task.plannedFiles))
        fields.append(note(t('新方案不会发送或保留上次选的材料和拟改文件。请在审阅时重新选择。','New proposals exclude previous inputs and proposed files. Select them again during review.')));
      const help=note('');
      help.id='threadSendHelp';
      help.setAttribute('role','status');
      const actions=element('div','dialog-actions');
      const cancel=button(t('取消','Cancel'),'dialog-btn',closeModal);
      const back=button(draft?t('返回编辑','Back to tasks'):t('手动分工','Assign manually'),'dialog-btn',()=>{
        const current=selected();
        if (!valid(current) || before!==location(current)) return notice(changed());
        if (review?.read().follow) return window.CognixProjectThreadUI.compose(current,review.read().follow.chatId);
        const rules=CognixProjectThreadIntent.limits(brief.value);
        window.CognixProjectThreadUI.compose(current,undefined,draft || {...intent,...rules,suggest:false,
          include:rules.order || rules.required,independent:true,
          brief:brief.value,count:rules.count || 1,split:rules.count>1,requirePlan:true,
          unresolvedTasks:true,originalText:intent.originalText});
      });
      const generate=button('','dialog-btn primary',run);
      generate.id='threadGenerate';
      actions.append(cancel,back,generate);
      form.append(project,fields,help,actions);
      body.append(form);
      let requestId;
      const alive=()=>form.isConnected && $('modal').open;
      const observer=new MutationObserver(()=>{if (!alive()) cleanup();});
      observer.observe(body,{childList:true});
      $('modal').addEventListener('close',cleanup);
      function cleanup() {
        observer.disconnect();
        $('modal').removeEventListener('close',cleanup);
        if (requestId) void core().workspace(chat,'stop-planning',{requestId}).catch(()=>{});
        requestId=null;
      }
      function refresh() {
        if (requestId) return;
        const rules=CognixProjectThreadIntent.limits(brief.value);
        const evidence=review?.read();
        const available=review?review.options(choices,rules):candidates(choices,rules);
        const options=selection(available,evidence?.follow);
        const agents=new Set(options.map(v=>v.r.harness));
        heading.textContent=t('候选范围 · {a} 个智能体，{m} 个组合','Candidates · {a} agents, {m} routes',{a:agents.size,m:options.length});
        fallback.hidden=Boolean(model.value) || index>=0;
        show(available,Boolean(evidence?.follow));
        const prior=previous(draft,options);
        include.wrap.hidden=!prior;
        const revise=prior && include.box.checked;
        generate.textContent=evidence?.follow?t('拟定追问','Draft follow-up'):revise?t('修订分工','Revise plan'):t('生成分工','Generate plan');
        if (review) back.textContent=evidence.follow?t('手动追问','Ask manually'):t('手动分工','Assign manually');
        help.textContent=rules.count>4 ? t('每次最多安排四个线程。','Plan up to four threads at a time.') :
          brief.value.length>12000 ? t('要求最多 12,000 个字符。','The brief can contain at most 12,000 characters.') :
          options.length>96 ? t('请在候选范围中保留最多 96 个组合。','Keep up to 96 candidate routes.') :
          !CognixThreadRouting.feasible(options.map(v=>publicRef(v.r)),rules) ?
          t('符合条件的已安装智能体或模型不足。请调整要求或手动分工。','Not enough eligible installed agents or models. Adjust the brief or assign manually.') : '';
        if (evidence && !evidence.selected.length) help.textContent=t('请勾选要复核的答复。','Select the replies to review.');
        generate.disabled=!!requestId || !!help.textContent || !brief.value.trim() || !model.value;
        return {options,prior:revise ? prior : undefined,evidence};
      }
      fields.addEventListener('input',refresh);
      fields.addEventListener('change',refresh);
      roster.addEventListener('toggle',refresh);
      refresh();

      async function run() {
        if (requestId || !alive()) return;
        const {options,prior,evidence}=refresh();
        if (generate.disabled) return;
        const planner=plans[Number(model.value)].value;
        const id=requestId=uid();
        const controls=[model,brief,json.box,include.box,context.box,back,...list.querySelectorAll('input'),...(review?.controls || [])];
        for (const item of [generate,...controls]) item.disabled=true;
        form.setAttribute('aria-busy','true');
        help.textContent=t('正在准备分工，尚未派发任务…','Preparing a proposal. No tasks have started…');
        const matches=()=>{
          const current=selected();
          if (!alive() || requestId!==id || !valid(current) || location(current)!==before) return false;
          const rules=CognixProjectThreadIntent.limits(brief.value);
          const live=selection(review ? review.options(core().choices(current),rules) : candidates(core().choices(current),rules),evidence?.follow);
          return options.every((v,i)=>v.key===live[i]?.key && v.snapshot===live[i].snapshot) && live.length===options.length;
        };
        try {
          if (!await queueSync(true) || !matches()) throw Error(changed());
          const {tasks,indices,summary,tokens,rules}=await core().workspace(chat,'suggest',{planner,prior,review:evidence,
            brief:brief.value,requestId:id,headId:chat.headId,source:ref(chat),textOnly:json.box.checked,
            ...(exchange && context.box.checked && {context:exchange}),options:options.map(v=>publicRef(v.r))});
          if (!matches()) throw Error(changed());
          const variants=indices.map(i=>options[i]);
          requestId=null;
          cleanup();
          if (evidence?.follow) {
            const target=core().targets(selected()).find(c=>c.id===evidence.follow.chatId && c.headId===evidence.follow.headId);
            if (!target) return notice(changed());
            return window.CognixProjectThreadUI.compose(selected(),target.id,{prompt:tasks[0].prompt,proposalTokens:tokens,draftedFor:target.id});
          }
          window.CognixProjectThreadUI.compose(selected(),undefined,{...rules,
            originalText:intent.originalText,include:variants.map(v=>v.r.harness),modelKeys:variants.map(v=>v.key),
            count:tasks.length,tasks,summary,advice:draft?.advice,split:tasks.length>1,requirePlan:true,independent:true,priorPlan:draft?.priorPlan,
            advisor:{brief:brief.value,planner,textOnly:json.box.checked,tokens,pool:[...chosen]}});
        } catch(error) {
          if (requestId!==id || !alive()) return;
          requestId=null;
          form.removeAttribute('aria-busy');
          for (const item of controls) item.disabled=false;
          refresh();
          help.textContent=error.message;
        }
      }
    },{surface:'project-thread'});
  }
  return {open};
})();

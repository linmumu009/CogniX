'use strict';

window.CognixThreadActions = (() => {
  const t=(zh,en,values)=>uiText(zh,en,values);
  const graph=CognixProjectThreadState;
  const ui=()=>CognixProjectThreadUI;
  const core=()=>CognixProjectThreads;
  const stops=new Map();
  const keyOf=(chat,reply)=>JSON.stringify([chat.id,reply.id]);
  const changed=()=>notice(t('线程或项目已变化，请重新查看。','The project or threads changed. Please review again.'));
  const problem=error=>notice(error.message || String(error),{tone:'error'});
  const available=(chat,reply)=>core().available(chat) && selected()===chat &&
    currentWorkspacePath(chat).some(m=>m===reply && !m.inherited);
  const enabled=()=>window.CognixPrivacy?.settings.internalThreads!==false;
  const labels=()=>({
    done:t('成功','Succeeded'),failed:t('失败','Failed'),attention:t('待批准或补充','Needs input'),
    running:t('运行中','Running'),cancelled:t('已停止','Stopped'),missing:t('不可用','Unavailable'),
  });

  function confirm(title,text,caption,run,danger=false) {
    openModal(title,body=>{
      const commands=element('div','dialog-actions');
      const accept=button(caption,'dialog-btn '+(danger ? 'danger' : 'primary'),()=>{
        accept.disabled=true;
        closeModal();
        Promise.resolve().then(run).catch(problem);
      });
      commands.append(button(t('取消','Cancel'),'dialog-btn',closeModal),accept);
      body.append(element('p','modal-note',text),commands);
    },{surface:'project-thread'});
  }

  function stopWaiting(chat,reply) {
    const source=activeIn(chat?.id);
    if (!source || source.reply.id!==reply.id || !available(chat,reply)) return changed();
    const running=core().describe(chat,reply).filter(graph.active);
    if (running.length) notice(t('只停止当前对话的等待。另有 {n} 个线程仍在运行或等待处理。',
      'Stopping this wait only. {n} threads are still active.',{n:running.length}));
    return stopTurn(source.id,reply.id);
  }

  function stopAll(chat,reply) {
    const key=keyOf(chat,reply);
    const active=core().describe(chat,reply).filter(graph.active).length;
    if (!active || !available(chat,reply)) return changed();
    confirm(t('停止本次全部？','Stop this batch?'),
      t('停止本次仍在进行的 {n} 个线程和原对话的等待或汇总。其他批次和后续追问不受影响。已经写入的文件会保留。',
        'Stop the {n} active threads and this wait or summary. Other batches and later follow-ups are unaffected. Files already written will be kept.',{n:active}),
      t('停止本次全部','Stop entire batch'),async()=>{
        if (!available(chat,reply) || stops.get(key)?.busy) return changed();
        const info={busy:true};
        stops.set(key,info);
        ui().sync();
        // The host can be waiting for an unresponsive process. Make the
        // operation available again without declaring any turn terminal.
        const timer=setTimeout(()=>{
          if (stops.get(key)!==info) return;
          info.busy=false;
          info.failed=true;
          ui().sync();
        },8000);
        try {
          const result=await api.cancelThreadBatch({chatId:chat.id,replyId:reply.id});
          info.failed ||= Boolean(result.failed || !result.requested);
        } catch(error) {info.failed=true;if (stops.get(key)===info) problem(error);}
        finally {
          info.busy=false;
          ui().sync();
          if (stops.get(key)!==info || info.failed) clearTimeout(timer);
        }
      },true);
  }

  function retry(chat,reply) {
    const plan=graph.recovery(state.chats,chat,reply.id,'retry');
    if (!plan || !available(chat,reply)) return changed();
    const choices=core().choices(chat);
    const include=plan.replace.map(row=>row.reply.harness);
    const modelKeys=plan.replace.map(({reply})=>choices.find(c=>c.id===reply.harness)?.variants?.find(v=>
      !v.disabled && (v.r.providerId || '')===(reply.providerId || '') && (v.r.providerRevision || '')===(reply.providerRevision || '') &&
      (v.r.model || '')===(reply.model || ''))?.key ?? '');
    const inputs=plan.replace.map(row=>graph.retryInputs(plan,row));
    const tasks=plan.replace.map((row,i)=>{
      const task=row.question.threadTask;
      // Relative file names are scoped to the original run. In particular a
      // merge's inputs/1/name can refer to a different file in the project.
      // Ask for new files rather than following an old path in a new folder.
      if (!task) return {prompt:row.question.text};
      const {prompt,role,deliverable,material,stage,plannedFiles}=task;
      return {prompt,role,deliverable,material,stage,plannedFiles,...(inputs[i].after.length && {after:inputs[i].after})};
    });
    const placement=reply.threadBatch?.placement;
    // A failed follow-up is never resent to the existing session. On a
    // retry the user explicitly reviews context and grants fresh inputs.
    ui().compose(chat,undefined,{operation:'retry',previous:reply.id,include,count:tasks.length,tasks,modelKeys,
      requirePlan:Boolean(reply.threadBatch?.approved),minutes:reply.threadBatch?.approved?.minutes,
      split:tasks.length>1,placement:placement==='git' || placement==='read-only' ? placement : 'copy',
      needsFiles:plan.replace.map(graph.needsFiles),
      previousInputs:inputs.map(item=>item.previous),
      base:plan.replace[0].chat.threadWorkspace?.base});
  }
  function summarize(chat,reply) {
    if (!available(chat,reply)) return changed();
    confirm(t('只重做汇总？','Redo the summary?'),
      t('将本次已完成的原答交给当前智能体重新汇总，消耗一次汇总的模型额度。不会重新运行关联线程。',
        'Summarize the recorded answers with the current agent. This uses model quota for the summary. Linked threads will not run again.'),
      t('只重做汇总','Redo summary only'),()=>{
        if (!available(chat,reply)) return changed();
        return core().submit(chat,{operation:'summary',previous:reply.id,count:0});
      });
  }

  async function merge(chat,reply) {
    const items=await core().workspace(chat,'deliveries',{replyId:reply.id});
    if (!available(chat,reply) || activeIn(chat.id)) return changed();
    if (!items.length) return notice(t('请先在关联回答的成果卡中确认交付文件。','Mark a file as delivered in a linked reply first.'));
    openModal(t('选择合稿材料','Choose files to combine'),body=>{
      const chosen=new Map();
      const actions=element('div','dialog-actions');
      const next=button(t('下一步','Continue'),'dialog-btn primary',()=>{
        if (!available(chat,reply) || activeIn(chat.id)) return changed();
        const picked=[...chosen.values()];
        if (!picked.length || picked.length>8) return;
        const files=picked.map(({name},i)=>'inputs/'+(i+1)+'/'+name);
        ui().compose(chat,undefined,{count:1,placement:'copy',merge:{replyId:reply.id,items:picked},
          tasks:[{files,prompt:t('请核对所选材料，合并成一份新文稿。列出内容冲突和待确认项，保留原件。','Review the selected files and combine them into a new document. Flag conflicting details and open questions. Keep the originals.')} ]});
      });
      next.disabled=true;
      actions.append(button(t('取消','Cancel'),'dialog-btn',closeModal),next);
      body.append(element('p','modal-note',t('选择最多 8 份已核验的交付版本。同名文件会分别保存。','Choose up to 8 verified deliveries. Identical names will be kept in separate folders.')));
      const links=core().describe(chat,reply);
      for (const item of items) {
        const {chatId,replyId,name,digest,harness,current,retained,artifactId}=item;
        const index=links.findIndex(row=>row.chatId===chatId && row.replyId===replyId);
        const row=element('label','thread-delivery');
        const input=element('input');
        input.type='checkbox';
        input.disabled=!(current || retained);
        const version=retained ? 'snapshot' : 'current';
        const summary=retained ? t('保留副本','Retained copy') : current ?
          t('当前文件与交付时一致','Current file matches the delivery') : t('交付版本已不可用','Delivered version unavailable');
        const title=element('span','',name);
        const origin=[t('线程 {n}','Thread {n}',{n:index+1}),harness && provider(harness)?.name,summary,digest.slice(0,10)].filter(Boolean).join(' · ');
        title.append(element('small','',origin));
        input.onchange=()=>{
          if (input.checked) chosen.set(artifactId,{chatId,replyId,artifactId,digest,name,version});
          else chosen.delete(artifactId);
          next.disabled=!chosen.size || chosen.size>8;
        };
        row.append(input,title);
        body.append(row);
      }
      body.append(actions);
    },{surface:'project-thread'});
  }

  function controls(chat,reply,links,busy) {
    const totals=graph.counts(links);
    const pending=totals.running+totals.attention;
    const key=keyOf(chat,reply);
    if (!pending && reply.status!=='pending') stops.delete(key);
    const stop=stops.get(key);
    const valid=available(chat,reply);
    const ready=valid && !busy && !pending && enabled();
    return {totals,pending,valid,waiting:valid && pending>0 && activeIn(chat.id)?.reply.id===reply.id,
      stopping:stop && (stop.failed ? 'failed' : stop.busy ? 'busy' : 'waiting'),
      retry:ready && totals.failed>0 && Boolean(graph.recovery(state.chats,chat,reply.id,'retry')),
      summary:ready && totals.done>0 && Boolean(graph.recovery(state.chats,chat,reply.id,'summary')),
      draft:ready && reply.threadBatch?.approved?.advice && graph.suggestion(state.chats,chat,reply.id),
      resume:ready && Boolean(core().nextStep?.(chat,reply)),
      merge:ready && links.some(l=>l.deliverable)};
  }
  function bar(chat,reply,model,action) {
    const {totals,pending,waiting,stopping}=model;
    const counter=element('div','thread-totals');
    for (const [name,label] of Object.entries(labels())) {
      const n=totals[name];
      if (!n && ['missing','cancelled'].includes(name)) continue;
      const value=element('span','',label+' '+n);
      if (n) value.dataset.count=name;
      counter.append(value);
    }
    const commands=element('div','thread-commands');
    const add=(id,title,run)=>{
      const trigger=button(title,'thread-new',()=>{
        const current=selected();
        const row=current?.messages.find(m=>m.id===reply.id);
        if (current?.id!==chat.id || !row || !available(current,row)) return changed();
        Promise.resolve(run(current,row)).catch(problem);
      });
      commands.append(action(trigger,id+'-'+reply.id));
      return trigger;
    };
    if (waiting) add('wait',t('停止等待','Stop waiting'),stopWaiting);
    if (pending && model.valid) {
      const requested=stopping && stopping!=='failed';
      const btn=add('all',requested ? t('正在等待停止回执…','Waiting for stop receipts…') :
        stopping ? t('仍未停止，重试全部停止','Retry stopping remaining tasks') : t('停止本次全部','Stop entire batch'),stopAll);
      btn.disabled=Boolean(requested);
      btn.classList.add('thread-stop-all');
    } else if (stopping && reply.status==='pending')
      commands.append(element('span','thread-timeout',t('等待主对话停止回执…','Waiting for the original chat to stop…')));
    if (model.retry) add('retry',t('仅重试失败项','Retry failed tasks only'),retry);
    if (model.resume) add('resume',t('审阅下一步','Review next step'),(current,row)=>{
      const next=core().nextStep(current,row);
      if (!next) return changed();
      ui().compose(current,undefined,next);
    });
    if (model.summary) add('summary',t('只重做汇总','Redo summary only'),summarize);
    if (model.draft) add('draft',t('审阅建议追问','Review follow-up'),(current,row)=>{
      const draft=graph.suggestion(state.chats,current,row.id);
      if (!draft || draft.chatId!==model.draft.chatId || draft.replyId!==model.draft.replyId ||
          draft.prompt!==model.draft.prompt || activeIn(draft.chatId)) return changed();
      ui().compose(current,draft.chatId,{draftedFor:draft.chatId,prompt:draft.prompt});
    });
    if (model.summary && reply.threadBatch?.approved && core().describe(chat,reply).some(row=>row.status==='done' && row.reply?.text?.trim() && !row.chat.archived))
      add('next',t('根据答复再分工','Plan next steps'),(current,row)=>
        window.CognixThreadAdvisor.open(current,{results:row.id}));
    if (model.merge) add('merge',t('合并交付物','Combine deliveries'),merge);
    return [counter,commands];
  }

  function directory(chat) {
    const marker=chat.threadWorkspace;
    let trigger=$('threadWorkspaceShortcut');
    if (!marker) {if (trigger) trigger.hidden=true;return;}
    if (!trigger) {
      trigger=button('','compose-context-action',()=>{
        const current=selected();
        const {mode,id,base,unavailable}=current?.threadWorkspace || {};
        if (unavailable || !id)
          return notice(t('工作副本不可用，已保留历史。请从原项目新开对话。','This folder is unavailable. History is preserved. Start a new chat in the project.'));
        openModal(mode==='git' ? t('Git 工作树','Git worktree') : t('独立副本','Separate folder'),body=>{
          const commands=element('div','dialog-actions');
          for (const [name,caption] of [['remove',t('移除副本','Remove copy')],['show',t('打开目录','Open folder')]]) {
            const control=button(caption,'dialog-btn '+(name==='remove' ? 'danger' : 'primary'),async()=>{
              if (selected()!==current || current.threadWorkspace?.id!==id) return changed();
              control.disabled=true;
              try {
                if (await core().workspace(current,name,{id})) {
                  closeModal();
                  if (name==='remove') notice(t('已移除工作副本。对话仍可查看。','Workspace removed. The chat remains readable.'));
                }
              } catch(error) {problem(error);}
              finally {control.disabled=false;}
            });
            control.disabled=name==='remove' && Boolean(activeIn(current.id));
            commands.append(control);
          }
          body.append(element('p','modal-note',t('本线程和后续追问在独立目录运行。请在删除对话或移除副本之前另存需要的文件。',
            'Follow-ups run in this separate folder. Save any files you need before deleting the chat or removing its folder.')));
          if (base) body.append(element('p','modal-note','Git · '+base));
          body.append(commands);
        },{surface:'project-thread'});
      });
      trigger.id='threadWorkspaceShortcut';
      $('previewHandoff').before(trigger);
    }
    trigger.hidden=false;
    trigger.textContent=marker.unavailable ? t('仅保留历史','History only') : marker.mode==='git' ? t('独立工作树','Git worktree') : t('独立副本','Separate folder');
    trigger.setAttribute('aria-haspopup','dialog');
  }
  return {directory,stopWaiting,controls,bar};
})();

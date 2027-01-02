'use strict';

(() => {
  const outcomes = {done:'已完成',error:'失败',cancelled:'已停止',running:'运行中',interrupted:'上次中断'};
  const reasons={
    missing:['没有完整的本机副本，或副本已过期','Local copy missing or expired'],
    scope:['对话版本、模型或工作目录已变化','Chat version, model or folder changed'],
    busy:['仍有运行中的任务，或已关闭文件撤销','Work is still running or undo is off'],
    shell:['本轮包含终端命令，无法核实所有写入','This turn ran commands with unverified writes'],
    overlap:['有其他任务同时使用了这个目录','Another task used the same folder'],
    index:['Git 分支、提交或暂存内容发生变化','Git branch, commit or index changed'],
    incomplete:['运行未正常完成或记录不完整','Incomplete run or partial records'],
    unverified:['无法核实本轮工具写入','Tool write not verified'],
    unchanged:['没有可恢复的差异','No changes to restore'],
    changed:['文件已更改、被替换或移走','File edited, replaced or moved'],
    restore:['恢复原文件','Restore original'],remove:['移除本轮新增文件','Remove new file'],recreate:['恢复被删除的文件','Restore deleted file'],
    cancelled:['已取消，未更改文件。','Cancelled. No files changed.'],
    applied:['已撤销文件改动，对话未变。','File changes undone. The conversation is unchanged.'],
    rolledBack:['写入未完成，已回退本次操作。请重新核对文件。','The undo could not finish and was rolled back. Check your files.'],
    recovery:['文件发生冲突，未能完全回退。请检查下方恢复目录。','A conflict prevented a full rollback. Check the recovery folders below.'],
    applying:['上次撤销中断。请核对文件和下方恢复目录，避免重复操作。','Undo was interrupted. Check files and recovery folders before acting.'],
  };
  const label=key=>uiText(...(reasons[key] || reasons.unverified));
  function undo(api,id,signal) {
    const box=element('section','wr-undo');
    const result=element('div','wr-undo-result');
    result.setAttribute('role','status');
    const preview=button(uiText('检查能否撤销','Check undo'),'dialog-btn',()=>check());
    const apply=button(uiText('撤销本轮文件改动…','Undo file changes…'),'dialog-btn',()=>check(token));
    let token;
    apply.hidden=true;
    box.append(result,preview,apply);
    async function check(ticket) {
      token=undefined;
      preview.disabled=apply.disabled=true;
      result.replaceChildren(element('p','wb-muted',uiText('正在核对文件…','Checking files…')));
      try {
        const data=await api({type:ticket ? 'rewind-apply' : 'rewind-preview',runId:id,...(ticket && {token:ticket})});
        if (signal.aborted || !box.isConnected) return;
        result.replaceChildren();
        if (data.reason && reasons[data.reason]) result.append(element('strong','',label(data.reason)));
        if (!data.reason) {
          result.append(element('strong','',data.canApply ?
            uiText('可整批撤销，仅影响文件','All files can be undone. Chat stays unchanged.') :
            uiText('有文件不能恢复，本轮不会写入任何文件。','Some files cannot be restored. Nothing will be written.')));
          if (data.native) result.append(element('p','wb-muted',uiText('已核对 ZCode 原生检查点。','Verified ZCode checkpoints.')));
          for (const row of data.rows) {
            const line=element('div','wr-undo-row');
            line.append(element('span','',row.path),element('span',row.reason ? 'wr-denied' : '',label(row.reason || row.action)));
            result.append(line);
          }
        }
        if (data.folders?.length) result.append(element('p','wr-denied',
          uiText('请保留项目中的恢复目录，after 为撤销前的文件，before 为原始副本。','Keep recovery folders. “after” is the file before undo and “before” the original backup.')+'\n'+data.folders.join('\n')));
        if (data.uncertain) result.append(element('p','wr-denied',uiText('未能保存最终记录，请先核对文件。','Final status could not be saved. Verify the files.')));
        if (data.canApply) token=data.token;
        preview.hidden=['applied','recovery','applying'].includes(data.reason);
      } catch (error) {result.textContent=error.message;}
      finally {
        preview.disabled=apply.disabled=false;
        apply.hidden=!token;
        preview.textContent=uiText('重新检查','Check again');
      }
    }
    return box;
  }
  async function open(container,{context,openFile,runId,signal,diffSections,history=new Map()}) {
    const api = op => {
      const row = history.get(op.runId);
      if (!row) return window.cognix.workbench.review(context,op);
      const source = CognixAnswerResults.currentOrigin(context.chatId,row);
      if (op.type !== 'get' || source?.message.reviewId !== op.runId)
        throw new Error(uiText('无法核验原对话中的改动。','Could not verify the original turn.'));
      return window.cognix.workbench.review({...context,chatId:source.chat.id},op);
    };
    const runs = await api({type:'list'});
    for (const [id,reply] of history) runs.push({id,started:reply.startedAt,harness:reply.harness || displayOrigin(reply).chat.harness,
      outcome:reply.status});
    if (history.size) runs.sort((a,b) => (b.started || 0)-(a.started || 0));
    if (signal.aborted) return;
    if (!runs.length) {
      container.append(element('p','wb-muted',uiText('此对话尚无轮次审阅记录。运行任务后可在此查看。')));return;
    }
    const select = element('select');select.setAttribute('aria-label',uiText('选择审阅轮次'));
    for (const [i,run] of runs.entries()) select.add(new Option('第 '+(runs.length-i)+' 轮 · '+run.harness+' · '+
      (Number.isFinite(run.started) ? new Date(run.started).toLocaleString(CognixI18n.language)+' · ' : '')+
      uiText(outcomes[run.outcome] || run.outcome)+(history.has(run.id) ? ' · '+uiText('继承','Inherited') : ''),run.id));
    if (runId) select.value = runId;
    const content = element('div','wr-content'), status = element('p','wb-muted');
    status.setAttribute('role','status');
    const toolbar=element('label','wr-toolbar');
    toolbar.append(element('span','',uiText('审阅轮次','Review turn')),select);
    container.append(toolbar,status,content);
    let ticket = 0, detail, selectedFile;
    const foldState = new Map();
    async function read() {
      const sequence = ++ticket;
      try {
        const data = await api({type:'get',runId:select.value});
        if (signal.aborted || sequence !== ticket) return;
        if (detail?.id !== data.id) selectedFile = null;
        // Side chats without an explicit directory each own a private folder.
        // A source diff must not open a same-named file in the branch's folder.
        const source = displayOrigin(history.get(data.id));
        if (source && !context.cwd && !context.projectId && (source.chat.sideChat || selected().sideChat)) data.sameDirectory = false;
        detail = data;status.textContent='';render();
      } catch (error) {
        if (!signal.aborted && sequence === ticket) {content.replaceChildren();status.textContent=error.message;}
      }
    }
    function render() {
      content.replaceChildren();
      if (history.has(detail.id)) content.append(element('p','wb-muted',
        uiText('来自原对话，批注只读。','From the original chat. Annotations are read-only.')));
      if (!detail.sameDirectory) content.append(element('p','wb-muted','本轮记录来自 '+detail.cwd));
      if (detail.overlap) content.append(element('p','wr-warning',uiText('本轮与其他任务在同一工作目录或其子目录同时运行。')));
      if (detail.note || detail.limited) content.append(element('p','wb-muted',
        [detail.note,detail.limited && uiText('记录已达采集上限，部分文件或差异未收录。')].filter(Boolean).join(' ')));
      const baseline = element('details','wr-baseline');
      baseline.append(element('summary','',detail.repository ? '运行前的 Git 改动 · '+detail.prior.length+' 个文件' : uiText('运行前的 Git 状态')));
      if (!detail.prior.length) baseline.append(element('p','wb-muted',detail.repository ? uiText('开始时未记录已有改动。') : uiText('此目录没有可用的 Git 基线。')));
      for (const file of detail.prior) {
        const flags=file.xy==='??' ? uiText('未跟踪') : [file.xy[0]!=='.' && '已暂存 '+file.xy[0],file.xy[1]!=='.' && '未暂存 '+file.xy[1]].filter(Boolean).join(' · ');
        baseline.append(element('div','wr-prior',file.path+'  ·  '+flags));
      }
      content.append(baseline);
      if (!detail.files.length) {
        const running = runs.find(run=>run.id===detail.id)?.outcome;
        content.append(element('p','wb-muted',running === 'running' ? uiText('本轮仍在运行，结束后刷新可查看差异。') :
          running === 'interrupted' ? uiText('上次退出时本轮尚未结束，仅保留了启动时的基线。') : uiText('本轮未记录到文件改动。')));return;
      }
      if (!history.has(detail.id) && detail.sameDirectory) content.append(undo(api,detail.id,signal));
      const files = element('select');files.setAttribute('aria-label',uiText('选择审阅文件'));
      for (const f of detail.files) files.add(new Option(f.path+' · '+(f.reported ? uiText('工具报告写入') : uiText('来源未确认')),f.path));
      if (detail.files.some(f=>f.path===selectedFile)) files.value=selectedFile;
      files.onchange=() => {selectedFile=files.value;render();}; content.append(files);
      const file=detail.files.find(f=>f.path===files.value);
      if (file.indexChanged) content.append(element('p','wb-muted',uiText('运行期间 Git 暂存状态或暂存内容发生了变化。')));
      for (const [index,section] of file.sections.entries()) {
        const group=element('section','wr-section');
        group.append(element('h3','',section.kind==='observed' ?
          (section.baseline === 'commit' ? uiText('起始提交与结束时文件的差异 · 来源未确认') : uiText('运行前后差异 · 来源未确认')) :
          section.patch ? uiText('本轮工具报告的补丁') : uiText('本轮工具报告写入了此文件')));
        if (section.patch) drawPatch(group,file,index,section.patch);
        else group.append(element('p','wb-muted',uiText('没有可显示的逐行补丁。')));
        content.append(group);
      }
      if (file.unavailable) content.append(element('p','wb-muted',uiText('审阅记录中没有可供对比的文本。','No text comparison is available in this review.')));
      if (detail.sameDirectory) content.append(button(uiText('打开当前文件'),'dialog-btn',() => openFile(file.path,1)));
    }
    function drawPatch(group,file,section,patch) {
      const sections=diffSections(patch), list=element('div','wr-diff');
      list.tabIndex=0;
      list.setAttribute('aria-label',uiText('轮次差异内容','Turn diff content'));
      const labels=element('div','wr-row wb-diff-labels');
      labels.append(element('span','wr-location',uiText('旧','Old')),element('span','wr-location',uiText('新','New')),
        element('span','',uiText('差异','Changes')),element('span','',uiText('行内批注','Inline comments')));
      list.append(labels);
      const notes = new Map(detail.notes.filter(item=>item.path===file.path && item.section===section)
        .map(item=>[item.position,item]));
      for (const [index,block] of sections.entries()) {
        const key = JSON.stringify([detail.id,file.path,section,index]);
        const fold=element('details','wb-diff-hunk');
        fold.open=foldState.get(key) ?? Boolean(block.heading || sections.length === 1);
        fold.ontoggle=() => {if (fold.isConnected) foldState.set(key,fold.open);};
        fold.append(element('summary','wb-hunk-title',block.heading || uiText('补丁元数据','Patch metadata')));
        const rows=element('div','wb-hunk-rows');
        const lines = notes.has(block.position)
          ? [{position:block.position,text:block.heading,kind:'header'},...block.rows] : block.rows;
        let shown=0;
        const next=button(uiText('显示更多差异行'),'wb-link',()=>more(shown+120));
        function more(limit) {
          for (;shown<Math.min(lines.length,limit);shown++) drawLine(lines[shown],rows);
          next.hidden=shown>=lines.length;
        }
        fold.append(rows,next);list.append(fold);
        let lastNote=-1;
        for (const [index,line] of lines.entries()) if (notes.has(line.position)) lastNote=index;
        more(Math.max(120,lastNote+1));
      }
      group.append(list);

      function drawLine(line,rows) {
          const {position} = line;
          const row=element('div','wr-row wr-'+({added:'add',removed:'remove'}[line.kind] || line.kind));
          const old=element('span','wr-location',line.oldLine ?? '');
          const location=line.newLine && detail.sameDirectory ?
            button(String(line.newLine),'wr-location',() => openFile(file.path,line.newLine)) :
            element('span','wr-location',line.newLine ?? '');
          if (location.tagName==='BUTTON') location.title='定位当前文件第 '+line.newLine+' 行';
          const code=element('code','',line.text);
          const note=notes.get(position);
          if (history.has(detail.id)) {
            row.append(old,location,code);rows.append(row);
            if (note) rows.append(element('p','wr-note',note.text));
            return;
          }
          const editor=element('div','wr-editor');editor.hidden=true;
          const editId='wr-note-'+section+'-'+position;
          editor.id=editId+'-editor';
          function cancel() {editor.hidden=true;editor.replaceChildren();edit.setAttribute('aria-expanded','false');edit.focus();}
          const edit=button(note ? uiText('编辑批注') : uiText('批注'),'wr-note-button',() => {
            if (!editor.hidden) {cancel();return;}
            const input=element('textarea','modal-input');input.maxLength=2400;input.value=note?.text || '';
            input.setAttribute('aria-label',uiText('行内批注'));input.placeholder=uiText('添加行内批注');
            const saveNote=button(uiText('保存批注'),'dialog-btn',async () => {
              saveNote.disabled=true;
              try {
                await api({type:'note',runId:detail.id,path:file.path,section,position,text:input.value,previous:note?.text || ''});
                await read();
                if (!signal.aborted) container.querySelector('#'+editId)?.focus({preventScroll:true});
              } catch(error) {status.textContent=error.message;saveNote.disabled=false;}
            });
            const actions=element('div','wr-editor-actions');
            actions.append(button(uiText('取消'),'dialog-btn',cancel),saveNote);
            editor.append(input,actions);editor.hidden=false;edit.setAttribute('aria-expanded','true');input.focus();
          });
          edit.id=editId;
          edit.setAttribute('aria-expanded','false');edit.setAttribute('aria-controls',editor.id);
          editor.onkeydown=event=>{if (event.key==='Escape') {event.preventDefault();event.stopPropagation();cancel();}};
          row.append(old,location,code,edit);rows.append(row);
          if (note) rows.append(element('p','wr-note',note.text));
          rows.append(editor);
      }
    }
    select.onchange=read;
    if (select.value) await read();
    else status.textContent=uiText('找不到本轮工作区记录。','This turn’s review is unavailable.');
  }
  window.CognixWorkspaceReview={open};
})();

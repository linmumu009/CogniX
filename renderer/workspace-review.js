'use strict';

(() => {
  const outcomes = {done:'已完成',error:'失败',cancelled:'已停止',running:'运行中',interrupted:'上次中断'};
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
      if (file.unavailable) content.append(element('p','wb-muted',uiText('未取得可比较的两份文本。')));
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

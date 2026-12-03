'use strict';

(() => {
  const outcomes = {done:'已完成',error:'失败',cancelled:'已停止',running:'运行中',interrupted:'上次中断'};
  function linesOf(patch) {
    let before = null, after = null;
    return patch.split('\n').map(text => {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
      if (hunk) {before=Number(hunk[1]);after=Number(hunk[2]);}
      else if (before !== null) {
        if (text.startsWith('+')) return {text,line:after++,kind:'add'};
        if (text.startsWith('-')) return {text,oldLine:before++,kind:'remove'};
        if (text.startsWith(' ')) {before++;return {text,line:after++,kind:'context'};}
      }
      return {text,kind:'header'};
    });
  }
  async function open(container,{context,openFile,runId,signal}) {
    const api = op => window.cognix.workbench.review(context,op);
    const runs = await api({type:'list'});
    if (signal.aborted) return;
    if (!runs.length) {
      container.append(element('p','wb-muted','此对话尚无轮次审阅记录。运行任务后可在此查看。'));return;
    }
    const select = element('select');select.setAttribute('aria-label','选择审阅轮次');
    for (const [i,run] of runs.entries()) select.add(new Option('第 '+(runs.length-i)+' 轮 · '+run.harness+' · '+
      new Date(run.started).toLocaleString()+' · '+(outcomes[run.outcome] || run.outcome),run.id));
    if (runId && runs.some(run => run.id === runId)) select.value = runId;
    const content = element('div','wr-content'), status = element('p','wb-muted');
    status.setAttribute('role','status');
    container.append(select,status,content);
    let ticket = 0, detail, selectedFile;
    async function read() {
      const sequence = ++ticket;
      try {
        const data = await api({type:'get',runId:select.value});
        if (signal.aborted || sequence !== ticket) return;
        if (detail?.id !== data.id) selectedFile = null;
        detail = data;status.textContent='';render();
      } catch (error) {if (!signal.aborted && sequence === ticket) status.textContent=error.message;}
    }
    function render() {
      content.replaceChildren();
      if (!detail.sameDirectory) content.append(element('p','wb-muted','本轮记录来自 '+detail.cwd));
      if (detail.overlap) content.append(element('p','wr-warning','本轮与其他任务在同一工作目录或其子目录同时运行。'));
      if (detail.note || detail.limited) content.append(element('p','wb-muted',
        [detail.note,detail.limited && '记录已达采集上限，部分文件或差异未收录。'].filter(Boolean).join(' ')));
      const baseline = element('details','wr-baseline');
      baseline.append(element('summary','',detail.repository ? '运行前的 Git 改动 · '+detail.prior.length+' 个文件' : '运行前的 Git 状态'));
      if (!detail.prior.length) baseline.append(element('p','wb-muted',detail.repository ? '开始时未记录已有改动。' : '此目录没有可用的 Git 基线。'));
      for (const file of detail.prior) {
        const flags=file.xy==='??' ? '未跟踪' : [file.xy[0]!=='.' && '已暂存 '+file.xy[0],file.xy[1]!=='.' && '未暂存 '+file.xy[1]].filter(Boolean).join(' · ');
        baseline.append(element('div','wr-prior',file.path+'  ·  '+flags));
      }
      content.append(baseline);
      if (!detail.files.length) {
        const running = runs.find(run=>run.id===detail.id)?.outcome;
        content.append(element('p','wb-muted',running === 'running' ? '本轮仍在运行，结束后刷新可查看差异。' :
          running === 'interrupted' ? '上次退出时本轮尚未结束，仅保留了启动时的基线。' : '本轮未记录到文件改动。'));return;
      }
      const files = element('select');files.setAttribute('aria-label','选择审阅文件');
      for (const f of detail.files) files.add(new Option(f.path+' · '+(f.reported ? '工具报告写入' : '来源未确认'),f.path));
      if (detail.files.some(f=>f.path===selectedFile)) files.value=selectedFile;
      files.onchange=() => {selectedFile=files.value;render();}; content.append(files);
      const file=detail.files.find(f=>f.path===files.value);
      if (file.indexChanged) content.append(element('p','wb-muted','运行期间 Git 暂存状态或暂存内容发生了变化。'));
      for (const [index,section] of file.sections.entries()) {
        const group=element('section','wr-section');
        group.append(element('h3','',section.kind==='observed' ?
          (section.baseline === 'commit' ? '起始提交与结束时文件的差异 · 来源未确认' : '运行前后差异 · 来源未确认') :
          section.patch ? '本轮工具报告的补丁' : '本轮工具报告写入了此文件'));
        if (section.patch) drawPatch(group,file,index,section.patch);
        else group.append(element('p','wb-muted','没有可显示的逐行补丁。'));
        content.append(group);
      }
      if (file.unavailable) content.append(element('p','wb-muted','未取得可比较的两份文本。'));
      if (detail.sameDirectory) content.append(button('打开当前文件','dialog-btn',() => openFile(file.path,1)));
    }
    function drawPatch(group,file,section,patch) {
      const lines=linesOf(patch), list=element('div','wr-diff');
      let shown=0;
      function more() {
        const end=Math.min(lines.length,shown+120);
        for (;shown<end;shown++) {
          const position=shown,line=lines[position];
          const row=element('div','wr-row wr-'+line.kind);
          const location=line.line && detail.sameDirectory ?
            button(String(line.line),'wr-location',() => openFile(file.path,line.line)) :
            element('span','wr-location',line.oldLine || '');
          if (location.tagName==='BUTTON') location.title='定位当前文件第 '+line.line+' 行';
          const code=element('code','',line.text);
          const note=detail.notes.find(item=>item.path===file.path && item.section===section && item.position===position);
          const edit=button(note ? '编辑批注' : '批注','wr-note-button',() => {
            if (editor.childElementCount) {editor.replaceChildren();return;}
            const input=element('textarea','modal-input');input.maxLength=2400;input.value=note?.text || '';
            input.setAttribute('aria-label','行内批注');input.placeholder='添加行内批注';
            const saveNote=button('保存批注','dialog-btn',async () => {
              saveNote.disabled=true;
              try {
                await api({type:'note',runId:detail.id,path:file.path,section,position,text:input.value,previous:note?.text || ''});
                await read();
              } catch(error) {status.textContent=error.message;saveNote.disabled=false;}
            });
            editor.append(input,saveNote);input.focus();
          });
          row.append(location,code,edit);list.append(row);
          if (note) list.append(element('p','wr-note',note.text));
          const editor=element('div','wr-editor');list.append(editor);
        }
        next.hidden=shown>=lines.length;
      }
      const next=button('显示更多差异行','wb-link',more);
      group.append(list,next);more();
    }
    select.onchange=read;await read();
  }
  window.CognixWorkspaceReview={open};
})();

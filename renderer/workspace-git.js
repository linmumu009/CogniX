'use strict';

(() => {
  const flags = {M:'修改',A:'新增',D:'删除',T:'类型变动',U:'冲突','?':'新文件'};

  function toWorkingLine(line,hunks) {
    let offset = 0;
    for (const h of hunks) {
      if (h.oldCount === 0) {
        if (line <= h.oldStart) break;
      } else {
        if (line < h.oldStart) break;
        if (line < h.oldStart+h.oldCount) return null;
      }
      offset += h.newCount-h.oldCount;
    }
    return line+offset;
  }

  function diffLines(preview) {
    const out = [];
    let current = null,old = null;
    for (const text of preview.patch.split('\n')) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
      if (hunk) {old=Number(hunk[1]);current=Number(hunk[2]);}
      let newLine,oldLine,kind;
      if (!hunk && current != null) {
        if (text[0] === '+') {newLine=current++;kind='added';}
        else if (text[0] === '-') {oldLine=old++;kind='removed';}
        else if (text[0] === ' ') {oldLine=old++;newLine=current++;}
      }
      out.push({text,newLine,oldLine,kind,
        target:preview.fileExists && newLine != null ? toWorkingLine(newLine,preview.workHunks) : null});
    }
    return out;
  }

  async function open(container,{context,openFile,signal}) {
    const ask = op => window.cognix.workbench.git(context,op);
    const panel = element('section','git-panel');
    const status = element('p','git-status');
    status.setAttribute('role','status');
    const content = element('div','git-content');
    const detail = element('section','git-detail');
    const confirmation = element('section','git-confirm');
    panel.append(status,confirmation,content,detail);
    container.replaceChildren(panel);
    const active = () => !signal?.aborted && panel.isConnected;
    const selected = new Map();
    let state,sequence = 0,busy = false,message = '';
    const textError = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');

    async function handle(action) {
      if (busy || !active()) return;
      busy = true;
      content.inert = detail.inert = confirmation.inert = true;
      try {await action();}
      catch (error) {if (active()) status.textContent=textError(error);}
      finally {busy=false;content.inert=detail.inert=confirmation.inert=false;}
    }
    const command = (label,action) => button(label,'git-button',()=>void handle(action));
    function confirm(summary,label,action) {
      confirmation.replaceChildren(element('p','',summary));
      confirmation.append(button('取消','git-button',()=>confirmation.replaceChildren()),command(label,async()=>{
        confirmation.replaceChildren();await action();
      }));
      confirmation.querySelector('button')?.focus();
    }
    async function refresh(note = '') {
      const result = await ask({type:'status'});
      if (!active()) return;
      state = result;sequence++;
      detail.replaceChildren();confirmation.replaceChildren();
      if (!state.repository) {
        content.replaceChildren();status.textContent=state.note || '此目录没有 Git 工作树。';return;
      }
      for (const [name,token] of selected) {
        if (!state.files.some(f=>f.path===name && f.staged && f.stageToken===token)) selected.delete(name);
      }
      render();status.textContent=note;
    }
    async function mutate(op,note) {
      const result = await ask({...op,ref:state.reference});
      await refresh(result.commit ? '已提交 '+result.commit.slice(0,10) : note);
    }

    function showLines(file,side,view,box) {
      const lines = diffLines(view), limit = 240;
      const list = element('div','git-lines');
      let count=0;
      const more = button('显示更多行','git-button',()=>append());
      function append() {
        const end = Math.min(lines.length,count+limit), fragment = document.createDocumentFragment();
        for (;count<end;count++) {
          const line = lines[count],row = element('div','git-line '+(line.kind || ''));
          const number = line.target ? button(String(line.newLine),'git-line-link',()=>void handle(async()=>{
            const latest=await ask({type:'diff',path:file.path,side});
            const target=latest.fileExists && toWorkingLine(line.newLine,latest.workHunks);
            if (!target || latest.token!==view.token) throw new Error('文件或差异已变化，请重新打开差异。');
            if (active()) await openFile(file.path,target);
          })) :
            element('span','git-line-number',String(line.newLine ?? line.oldLine ?? ''));
          if (line.target) number.title='在工作文件中打开第 '+line.target+' 行';
          row.append(number,element('code','',line.text));fragment.append(row);
        }
        list.append(fragment);more.hidden=count>=lines.length;
      }
      box.append(list,more);append();
      if (view.truncated) box.append(element('p','git-status','已显示部分差异，可在项目终端查看完整内容。'));
    }
    async function inspect(file,side) {
      const order=++sequence;
      const view=await ask({type:'diff',path:file.path,side});
      if (sequence!==order || !active()) return;
      detail.replaceChildren();
      const toolbar = element('div','git-toolbar');
      toolbar.append(element('strong','',file.path),element('small','',side === 'staged' ? '已暂存差异' : '工作区差异'));
      const op = {path:file.path,token:view.token};
      if (side === 'staged') toolbar.append(command('取消暂存',()=>mutate({...op,type:'unstage'},'所选文件已取消暂存。')));
      else {
        toolbar.append(command('暂存此文件',()=>mutate({...op,type:'stage'},'所选文件已暂存。')));
        if (!file.untracked && file.index !== 'D') toolbar.append(button('还原未暂存修改','git-button git-danger',()=>{
          confirm('将 '+file.path+' 的工作文件恢复到当前暂存版本。该文件的全部未暂存修改将被丢弃。','确认还原',
            ()=>mutate({...op,type:'restore',confirm:true},'工作文件已恢复到暂存版本。'));
        }));
      }
      detail.append(toolbar);showLines(file,side,view,detail);
      detail.scrollIntoView({block:'nearest'});status.textContent='';
    }

    function section(title,files,side) {
      if (!files.length) return;
      const group = element('section','git-group');
      group.append(element('h4','',title+' · '+files.length));
      for (const f of files) {
        const row = element('div','git-row');
        if (side === 'staged' && !f.conflict && !f.special) {
          const check = element('input');check.type='checkbox';check.checked=selected.has(f.path);
          check.setAttribute('aria-label','提交 '+f.path);
          check.onchange=()=>{
            if (check.checked) selected.set(f.path,f.stageToken);else selected.delete(f.path);
            updateCommit();
          };
          row.append(check);
        }
        const kind = f.conflict ? '冲突' : flags[side==='staged' ? f.index : f.work] || '变动';
        row.append(element('small','git-flag',kind),command(f.path,()=>inspect(f,side)));
        group.append(row);
      }
      content.append(group);
    }
    let commitButton;
    function updateCommit() {
      if (commitButton) {
        commitButton.textContent='提交所选暂存文件'+(selected.size ? '（'+selected.size+'）' : '');
        commitButton.disabled=!selected.size || !message.trim();
      }
    }
    async function branches() {
      const info=await ask({type:'refs'});if (!active()) return;
      detail.replaceChildren(element('h4','','分支与工作树'));
      const group=element('div','git-toolbar'), picker=element('select','git-input');
      picker.setAttribute('aria-label','本地分支');
      for (const name of info.branches) picker.append(new Option(name,name,false,name===state.branch));
      const switcher=command('切换分支',()=>mutate({type:'switch',branch:picker.value},'已切换分支。'));
      switcher.disabled=!info.branches.length;
      group.append(picker,switcher);
      const fresh=element('input','git-input');fresh.placeholder='新分支名';fresh.setAttribute('aria-label','新分支名');
      group.append(fresh,command('创建并切换',()=>mutate({type:'branch',branch:fresh.value.trim()},'已创建并切换分支。')),
        command('选择空目录并新建工作树',async()=>{
          const branch=fresh.value.trim();
          if (!branch) throw new Error('请填写新工作树使用的分支名。');
          const target=await window.cognix.chooseDirectory();
          if (target && active()) await mutate({type:'worktreeAdd',target,branch},'已创建工作树 '+target);
        }));
      detail.append(group);
      for (const tree of info.worktrees) {
        const row=element('div','git-tree');
        row.append(element('strong','',tree.branch || tree.head?.slice(0,10)),element('code','',tree.path));
        detail.append(row);
      }
    }
    async function pr() {
      const data=await ask({type:'pr'});if (!active()) return;
      detail.replaceChildren(element('strong','','#'+data.number+' '+data.title),element('p','',data.state+' '+(data.review || '')));
      if (typeof data.url === 'string' && data.url.startsWith('https://')) {
        detail.append(command('在浏览器打开 PR',()=>window.cognix.openSource(data.url)));
      }
      detail.append(element('h4','','检查'));
      if (!data.checks.length) detail.append(element('p','git-status','当前 PR 尚未报告检查。'));
      for (const check of data.checks) {
        const row=element('div','git-tree');row.append(element('span','',check.name),element('strong','',check.status));detail.append(row);
      }
    }

    function render() {
      content.replaceChildren();
      const bar = element('div','git-toolbar');
      bar.append(element('strong','',state.branch === '(detached)' ? '分离的 HEAD' : state.branch),
        element('code','',state.head.slice(0,9) || '尚无提交'),command('刷新 Git',()=>refresh()),
        command('分支与工作树',branches),command('查看 PR 检查',pr));
      content.append(bar);
      section('已暂存',state.files.filter(f=>f.staged),'staged');
      section('未暂存',state.files.filter(f=>!f.untracked && f.work!=='.'),'work');
      section('未跟踪',state.files.filter(f=>f.untracked),'work');
      if (!state.files.length) content.append(element('p','git-status','工作树干净。'));
      if (state.files.some(f=>f.staged)) {
        const form=element('div','git-toolbar'),input=element('input','git-input');
        input.setAttribute('aria-label','提交说明');input.placeholder='提交说明';input.value=message;
        input.oninput=()=>{message=input.value;updateCommit();};
        commitButton=command('提交所选暂存文件',async()=>{
          await mutate({type:'commit',message,files:[...selected].map(([path,token])=>({path,token}))});
          message='';render();
        });
        form.append(input,commitButton);content.append(form);updateCommit();
      }
      if (state.remotes.length && state.head && state.branch !== '(detached)') {
        const push=element('div','git-toolbar'),remote=element('select','git-input');
        remote.setAttribute('aria-label','推送远程');for(const name of state.remotes) remote.append(new Option(name,name));
        remote.value=state.remotes.find(name=>state.upstream.startsWith(name+'/')) || state.remotes[0];
        push.append(remote,button('推送当前分支','git-button',()=>{
          const target=remote.value;
          confirm('将 '+state.branch+' 推送到 '+target+' 的同名分支。','确认推送',
            ()=>mutate({type:'push',remote:target,confirm:true},'已推送到 '+target+'/'+state.branch));
        }));
        content.append(push);
      }
    }
    status.textContent='正在读取 Git 工作树…';
    await handle(()=>refresh());
  }
  window.CognixWorkspaceGit={open};
})();

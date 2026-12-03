'use strict';

(() => {
  const dialog = document.getElementById('workspaceDialog');
  const tabs = [...dialog.querySelectorAll('[data-workspace-tab]')];
  let context, info, runId, tab, display, explorer, opening = 0;

  function report(message = '') {
    const status = $('workbenchStatus');
    status.textContent = String(message).replace(/^Error invoking remote method '[^']+': (Error: )?/,'');
    status.hidden = !message;
  }

  async function open(initialTab = 'files',selectedRun) {
    const chat = selected();
    if (!chat || !window.cognix?.workbench) return;
    if (!(await save(true)) || selected() !== chat) return;
    const ticket = ++opening;
    display?.abort();
    context = {chatId:chat.id,cwd:chat.cwd || '',projectId:chat.projectId || null};
    runId = selectedRun;
    explorer = {expanded:new Set(['']),query:'',mode:'name',file:null,line:1,results:null};
    $('workbenchPath').textContent = uiText('正在读取工作目录…');
    $('workbenchBody').replaceChildren();
    info = null; tab = initialTab;
    report();
    if (!dialog.open) dialog.showModal();
    try {
      const details = await window.cognix.workbench.files(context,{type:'info'});
      if (opening !== ticket || !dialog.open) return;
      info = details;
      $('workbenchPath').textContent = details.cwd;
      $('workbenchPath').title = details.cwd;
      await show(tab);
    } catch (error) {
      if (opening === ticket && dialog.open) {
        // A stored review still belongs to its chat when the original
        // directory has been moved, renamed, or removed.
        info = {cwd:chat.cwd || '',editors:[],directoryError:error.message};
        $('workbenchPath').textContent = info.cwd || uiText('当前对话');
        $('workbenchPath').title = info.cwd;
        await show(tab);
      }
    }
  }

  async function openFile(relative,line = 1) {
    explorer.file = relative; explorer.line = line;
    await show('files');
  }

  async function show(next) {
    if (!info) return;
    display?.abort();
    display = new AbortController();
    const {signal} = display;
    tab = next;
    report();
    for (const control of tabs) {
      const active = control.dataset.workspaceTab === tab;
      control.setAttribute('aria-selected',String(active)); control.tabIndex = active ? 0 : -1;
      if (active) $('workbenchBody').setAttribute('aria-labelledby',control.id);
    }
    const pane = element('section','wb-pane wb-'+tab);
    $('workbenchBody').replaceChildren(pane);
    if (info.directoryError && tab !== 'review') {
      pane.append(element('p','wb-muted',uiText('工作目录不可读取。恢复目录后可刷新此视图。')));
      report(info.directoryError);
      return;
    }
    const modules = {git:window.CognixWorkspaceGit,terminal:window.CognixWorkspaceTerminal,review:window.CognixWorkspaceReview};
    try {
      if (tab === 'files') await filesView(pane,signal);
      else await modules[tab].open(pane,{context,openFile,refresh:() => show(tab),runId,signal});
    } catch (error) { if (!signal.aborted) report(error.message); }
  }

  async function filesView(pane,signal) {
    const state = explorer;
    const files = op => window.cognix.workbench.files(context,op);
    const side = element('section','wb-files-side');
    side.setAttribute('aria-label',uiText('工作区文件'));
    const controls = element('form','wb-search');
    const field = element('input','modal-input');field.type='search';field.value=state.query;
    field.placeholder=uiText('搜索工作区');field.setAttribute('aria-label',uiText('搜索工作区'));
    const mode = element('select');mode.setAttribute('aria-label',uiText('搜索范围'));
    for (const [id,name] of [['name',uiText('文件路径')],['content',uiText('文件内容')]]) mode.add(new Option(name,id));
    mode.value=state.mode;
    const submit = element('button','dialog-btn',uiText('搜索'));submit.type='submit';
    controls.append(field,mode,submit);
    const tree = element('div','wb-file-list');tree.setAttribute('aria-label',uiText('文件树与搜索结果'));
    const preview = element('section','wb-file-preview');preview.setAttribute('aria-label',uiText('文件预览'));
    side.append(controls,tree);pane.append(side,preview);
    let searchTicket = 0, previewTicket = 0;

    async function listFolder(parent,relative,depth,offset = 0) {
      try {
        const {entries,total} = await files({type:'list',path:relative,offset});
        if (signal.aborted || !parent.isConnected) return;
        for (const item of entries) {
          const directory = item.kind === 'directory';
          const row = element('div','wb-tree-row');
          row.style.setProperty('--depth',Math.min(depth,16));
          const trigger = button('','wb-tree-button',async () => {
            if (!directory) { await read(item.path,1); return; }
            const expanded = state.expanded.has(item.path);
            if (expanded) state.expanded.delete(item.path); else state.expanded.add(item.path);
            trigger.setAttribute('aria-expanded',String(!expanded));
            marker.textContent = expanded ? '▸' : '▾';
            children?.remove();
            children = element('div','wb-tree-children');
            row.after(children);
            if (!expanded) await listFolder(children,item.path,depth+1);
          });
          trigger.dataset.filePath=item.path;trigger.title=item.path;
          const marker = element('span','wb-tree-marker',directory ? '▸' : '');marker.setAttribute('aria-hidden','true');
          trigger.append(marker,CognixIcon(directory ? 'folder' : 'code'),element('span','wb-tree-name',item.name));
          row.append(trigger); parent.append(row);
          let children;
          if (directory) {
            children = element('div','wb-tree-children');
            parent.append(children);
            const expanded = state.expanded.has(item.path);
            trigger.setAttribute('aria-expanded',String(expanded));
            if (expanded) {marker.textContent='▾';await listFolder(children,item.path,depth+1);}
          } else if (item.path === state.file) trigger.setAttribute('aria-current','true');
        }
        const next = offset+entries.length;
        if (next < total) {
          const more = button('显示更多（'+next+' / '+total+'）','wb-link',() => {
            more.remove();void listFolder(parent,relative,depth,next);
          });
          parent.append(more);
        } else if (!total) parent.append(element('p','wb-muted',uiText('此目录为空。')));
      } catch (error) {
        if (!signal.aborted && parent.isConnected) parent.append(element('p','wb-muted',error.message));
      }
    }

    function renderResults() {
      tree.replaceChildren();
      if (!state.results) {
        const rootList=element('div','wb-tree-root');
        tree.append(rootList);
        void listFolder(rootList,'',0);return;
      }
      const {results,skipped,limited} = state.results;
      const reset = button(uiText('返回文件树'),'wb-link',() => {
        searchTicket++;state.results=null;state.query='';field.value='';submit.disabled=false;renderResults();field.focus();
      });
      tree.append(reset,element('p','wb-muted',results.length+' 处结果'+(limited ? ' · 已到扫描上限，请缩小搜索词' : '')+
        (skipped ? ' · '+skipped+' 个条目无法读取或预览' : '')+'。'));
      for (const hit of results) {
        const row = button('','wb-hit',() => read(hit.path,hit.line));
        row.append(element('strong','',hit.path+(hit.text != null ? ' · '+hit.line : '')));
        if (hit.text != null) row.append(element('span','',hit.text));
        tree.append(row);
      }
      tree.append(element('p','wb-muted',uiText('搜索跳过 Git 元数据，以及 node_modules、.venv、__pycache__、target、dist 和 build 目录。')));
    }

    async function performSearch(event) {
      event.preventDefault();
      const ticket = ++searchTicket;
      state.query=field.value.trim();state.mode=mode.value;
      if (!state.query) {state.results=null;renderResults();return;}
      submit.disabled=true;report();
      tree.replaceChildren(element('p','wb-muted',uiText('正在搜索…')));
      try {
        const found = await files({type:'search',mode:state.mode,query:state.query});
        if (signal.aborted || searchTicket !== ticket) return;
        state.results = found;renderResults();
      } catch (error) {
        if (!signal.aborted && searchTicket === ticket) {
          state.results=null;renderResults();report(error.message);
        }
      } finally {if (!signal.aborted && searchTicket === ticket) submit.disabled=false;}
    }
    controls.onsubmit=performSearch;
    field.oninput=() => {
      if (field.value || !state.query) return;
      searchTicket++;state.query='';state.results=null;submit.disabled=false;renderResults();
    };

    function external(relative,line) {
      const editors = element('div','wb-editor');
      if (!info.editors?.length) {editors.append(element('span','wb-muted',uiText('未检测到外部编辑器。')));return editors;}
      const pick = element('select');pick.setAttribute('aria-label',uiText('外部编辑器'));
      for (const option of info.editors) pick.add(new Option(option.name,option.id));
      if (info.editors.some(item => item.id === state.editor)) pick.value=state.editor;
      pick.onchange=() => {state.editor=pick.value;};
      const launch = button(uiText('在编辑器打开'),'dialog-btn',async () => {
        launch.disabled=true;
        try {
          await files({type:'editor',path:relative,line,editor:pick.value});
          if (!signal.aborted) report('已交给'+pick.selectedOptions[0].text+'。');
        } catch (error) {if (!signal.aborted) report(error.message);}
        finally {launch.disabled=false;}
      });
      editors.append(pick,launch);return editors;
    }

    async function read(relative,requestedLine) {
      const ticket = ++previewTicket;
      state.file=relative;state.line=requestedLine;report();
      for (const trigger of tree.querySelectorAll('[data-file-path]')) {
        if (trigger.dataset.filePath === relative) trigger.setAttribute('aria-current','true');
        else trigger.removeAttribute('aria-current');
      }
      preview.replaceChildren(element('p','wb-muted',uiText('正在读取文件…')));
      const heading=element('h3','wb-file-path',relative);
      try {
        const file = await files({type:'read',path:relative,line:requestedLine});
        if (signal.aborted || ticket !== previewTicket) return;
        state.line = file.line;
        const bar=element('div','wb-preview-actions'),jump=element('form','wb-line-form');
        const input=element('input');input.type='number';input.value=String(file.line);input.min='1';input.max=String(file.total);
        input.setAttribute('aria-label',uiText('行号'));
        const go=element('button','dialog-btn',uiText('跳到行'));go.type='submit';
        jump.onsubmit=event=>{event.preventDefault();if(jump.reportValidity()) void read(relative,Number(input.value));};
        jump.append(input,element('span','wb-muted','/ '+file.total+' 行'),go);
        bar.append(jump,external(relative,file.line));
        const code=element('div','wb-code');code.tabIndex=0;code.setAttribute('aria-label',relative+' 文件内容');
        let active;
        file.lines.forEach((text,index) => {
          const n=file.first+index;
          const row=element('div','wb-code-line');row.dataset.line=n;
          row.append(element('span','wb-line-num',String(n)),element('code','',text));
          if (n === file.line) {row.setAttribute('aria-current','location');active=row;}
          code.append(row);
        });
        const paging=element('div','wb-paging');
        const end=file.first+file.lines.length-1;
        if (file.first>1) paging.append(button(uiText('上一页'),'wb-link',()=>read(relative,file.first-1)));
        paging.append(element('span','wb-muted','第 '+file.first+'–'+end+' 行'));
        if (end<file.total) paging.append(button(uiText('下一页'),'wb-link',()=>read(relative,end+1)));
        preview.replaceChildren(heading,bar,code,paging);
        if (active) code.scrollTop=Math.max(0,active.offsetTop-code.clientHeight/2);
      } catch (error) {
        if (!signal.aborted && ticket === previewTicket) preview.replaceChildren(heading,external(relative,requestedLine),element('p','wb-muted',error.message));
      }
    }
    renderResults();
    if (state.file) await read(state.file,state.line);
    else preview.append(element('p','wb-file-empty',uiText('选择文件即可查看内容和行号。')));
  }

  dialog.querySelector('#closeWorkbench').onclick=() => dialog.close();
  dialog.querySelector('#workbenchRefresh').onclick=() => info && !info.directoryError ? show(tab) : open(tab,runId);
  document.getElementById('openWorkbench').onclick=() => open();
  dialog.addEventListener('close',() => {opening++;display?.abort();$('workbenchBody').replaceChildren();});
  for (const [i,control] of tabs.entries()) {
    control.onclick=() => show(control.dataset.workspaceTab);
    control.onkeydown=event => {
      const keys={ArrowLeft:(i+tabs.length-1)%tabs.length,ArrowRight:(i+1)%tabs.length,Home:0,End:tabs.length-1};
      if (!Object.hasOwn(keys,event.key)) return;
      event.preventDefault();tabs[keys[event.key]].focus();tabs[keys[event.key]].click();
    };
  }
  window.CognixWorkspace={open};
})();

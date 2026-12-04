'use strict';

(() => {
  const dialog = document.getElementById('workspaceDialog');
  const tabs = [...dialog.querySelectorAll('[data-workspace-tab]')];
  let context, info, runId, tab, display, explorer, opening = 0;
  let widths, gitLocation;

  function splitView(host, first, second, label, signal) {
    const separator = element('div','wb-splitter');
    separator.tabIndex = 0;
    separator.setAttribute('role','separator');
    separator.setAttribute('aria-label',label);
    host.classList.add('wb-split');
    host.append(first,separator,second);
    const sizes = widths[tab] ||= {};
    let drag;
    function range() {
      const vertical = getComputedStyle(host).getPropertyValue('--wb-split-axis').trim() === 'vertical';
      const extent = vertical ? host.clientHeight : host.clientWidth;
      return {vertical, min:Math.min(vertical ? 105 : 142, Math.round(extent*.34)),
        max:Math.min(vertical ? 245 : 400, Math.round(extent*(vertical ? .54 : .56)))};
    }
    function size(value) {
      const {vertical,min,max} = range();
      const axis = vertical ? 'height' : 'width';
      const next = Math.max(min,Math.min(max,Math.round(value ?? sizes[axis] ?? (vertical ? 152 : 232))));
      if (value != null) sizes[axis] = next;
      host.style.setProperty('--wb-split-size',next+'px');
      separator.setAttribute('aria-orientation',vertical ? 'horizontal' : 'vertical');
      separator.setAttribute('aria-valuemin',String(min));
      separator.setAttribute('aria-valuemax',String(max));
      separator.setAttribute('aria-valuenow',String(next));
      separator.setAttribute('aria-valuetext',next+' px');
    }
    separator.onkeydown=event => {
      const {vertical,min,max} = range();
      const arrows = vertical ? ['ArrowUp','ArrowDown'] : ['ArrowLeft','ArrowRight'];
      const current = Number(separator.getAttribute('aria-valuenow'));
      const step = event.shiftKey ? 44 : 16;
      const next = {[arrows[0]]:current-step,[arrows[1]]:current+step,Home:min,End:max};
      if (!Object.hasOwn(next,event.key)) return;
      event.preventDefault();size(next[event.key]);
    };
    separator.onpointerdown=event => {
      if (event.button !== 0 || drag) return;
      const coord = range().vertical ? 'clientY' : 'clientX';
      drag = {id:event.pointerId,coord,start:event[coord],size:Number(separator.getAttribute('aria-valuenow'))};
      separator.setPointerCapture(event.pointerId);
      separator.dataset.resizing = 'true';
      separator.focus({preventScroll:true});
    };
    separator.onpointermove=event => {
      if (drag?.id === event.pointerId) size(drag.size+event[drag.coord]-drag.start);
    };
    separator.onlostpointercapture=() => {drag=null;delete separator.dataset.resizing;};
    const observer = new ResizeObserver(() => size());
    observer.observe(host);size();
    signal.addEventListener('abort',() => observer.disconnect(),{once:true});
  }

  function diffSections(patch) {
    let section = {heading:'',rows:[]}, old = 0, current = 0;
    const sections = [section];
    const lines = patch.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    for (const [position,text] of lines.entries()) {
      const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
      if (header) {
        old=Number(header[1]);current=Number(header[2]);
        section={heading:text,position,rows:[]};sections.push(section);
        continue;
      }
      const row = {position,text,kind:'header'};
      if (section.heading) {
        if (text.startsWith('+')) Object.assign(row,{newLine:current++,kind:'added'});
        else if (text.startsWith('-')) Object.assign(row,{oldLine:old++,kind:'removed'});
        else if (text.startsWith(' ')) Object.assign(row,{oldLine:old++,newLine:current++,kind:'context'});
      }
      section.rows.push(row);
    }
    return sections.filter(part => part.rows.length || part.heading);
  }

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
    widths = {};gitLocation = null;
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
    explorer.file = relative; explorer.line = line;explorer.focusLine = true;
    const parts = relative.split('/');
    for (let i=1;i<parts.length;i++) explorer.expanded.add(parts.slice(0,i).join('/'));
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
      else await modules[tab].open(pane,{context,openFile,runId,signal,diffSections,
        location:gitLocation,onLocation:value => {gitLocation=value;},
        split:(host,first,second,label) => splitView(host,first,second,label,signal),openTerminal:() => {
          $('wbTabTerminal').focus();return show('terminal');
        }});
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
    side.append(element('h3','wb-rail-heading',uiText('文件树','File tree')),controls,tree);
    splitView(pane,side,preview,uiText('调整文件树面板','Resize file tree'),signal);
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
          trigger.append(marker,CognixIcon(directory ? 'folder' : 'file'),element('span','wb-tree-name',item.name));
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
          await files({type:'editor',path:relative,line:state.file === relative ? state.line : line,editor:pick.value});
          if (!signal.aborted) report('已交给'+pick.selectedOptions[0].text+'。');
        } catch (error) {if (!signal.aborted) report(error.message);}
        finally {launch.disabled=false;}
      });
      editors.append(pick,launch);return editors;
    }

    async function read(relative,requestedLine) {
      const ticket = ++previewTicket, focusLine = state.focusLine;
      state.focusLine=false;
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
        const difference = button(uiText('在 Git 查看差异','Show Git diff'),'dialog-btn',() => {
          const side=gitLocation?.path===relative ? gitLocation.side : undefined;
          gitLocation={path:relative,line:state.line,side,focus:true};
          void show('git');
        });
        const actions=element('div','wb-editor');actions.append(difference,external(relative,file.line));
        bar.append(jump,actions);
        const code=element('div','wb-code');code.tabIndex=0;code.setAttribute('aria-label',relative+' 文件内容');
        let active;
        file.lines.forEach((text,index) => {
          const n=file.first+index;
          const row=element('div','wb-code-line');row.dataset.line=n;
          const number=button(String(n),'wb-line-num',() => {
            code.querySelector('[aria-current=location]')?.removeAttribute('aria-current');
            row.setAttribute('aria-current','location');state.line=n;input.value=String(n);
          });
          number.tabIndex=-1;
          number.title=uiText('选中第 {line} 行','Select line {line}',{line:n});
          row.append(number,element('code','',text));
          if (n === file.line) {row.setAttribute('aria-current','location');active=row;}
          code.append(row);
        });
        const paging=element('div','wb-paging');
        const end=file.first+file.lines.length-1;
        if (file.first>1) paging.append(button(uiText('上一页'),'wb-link',()=>read(relative,file.first-1)));
        paging.append(element('span','wb-muted','第 '+file.first+'–'+end+' 行'));
        if (end<file.total) paging.append(button(uiText('下一页'),'wb-link',()=>read(relative,end+1)));
        const disk=element('p','wb-disk-note',uiText('磁盘快照 · 编辑器中未保存的内容会在保存并刷新后显示。',
          'Disk snapshot · Save in your editor, then refresh to see changes.'));
        preview.replaceChildren(heading,bar,code,paging,disk);
        if (active) code.scrollTop=Math.max(0,active.offsetTop-code.clientHeight/2);
        if (focusLine) code.focus({preventScroll:true});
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

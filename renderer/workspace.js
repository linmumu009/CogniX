'use strict';

(() => {
  const dock = document.getElementById('workspaceDialog');
  const tabs = [...dock.querySelectorAll('[data-workspace-tab]')];
  const panes = new Map();
  let context, loading, directory, runId, tab, explorer, widths, gitLocation, opener, hiddenPosition, linkOrigin;
  let full = false, fraction = .43, threadsWidth = 332;

  function limits() {
    const width = $('canvas').clientWidth;
    return {width,min:300,max:Math.max(300,width-354)};
  }

  function setWidth(value, remember = false) {
    const {width,min,max} = limits();
    const pixels = Math.round(Math.min(max,Math.max(min,value)));
    if (remember) {
      if (tab==='threads') threadsWidth=pixels;
      else fraction = pixels / width;
    }
    $('main').style.setProperty('--preview-width',pixels+'px');
    const divider = $('previewDivider');
    for (const [key,val] of [['min',min],['max',max],['now',pixels]]) divider.setAttribute('aria-value'+key,String(val));
    divider.setAttribute('aria-valuetext',Math.round(pixels/width*100)+'%');
  }

  function layout(restore = true) {
    const canvas = $('canvas'), expand = $('expandAnswerPreview'), divider = $('previewDivider');
    const before = canvas.dataset.previewMode;
    const narrow = limits().width < 690;
    const mode = dock.hidden ? undefined : narrow ? 'compact' : full ? 'full' : 'split';
    const hidesChat = value => value === 'compact' || value === 'full';
    const position = hidesChat(before) ? hiddenPosition : CognixThreadView.capture();
    canvas.classList.toggle('answer-preview-open',Boolean(mode));
    if (mode) canvas.dataset.previewMode = mode;
    else {delete canvas.dataset.previewMode;$('main').style.removeProperty('--preview-width');}
    const covered = hidesChat(mode);
    for (const node of [$('threadPane'),canvas.querySelector('.compose-area'),canvas.querySelector('.home-intro')]) node.inert = covered;
    $('openWorkbench').setAttribute('aria-expanded',String(!dock.hidden));
    divider.hidden = mode !== 'split';
    expand.hidden = narrow;
    expand.setAttribute('aria-pressed',String(full));
    const label = full ? uiText('还原分屏','Restore split view') : uiText('展开为全宽','Expand to full width');
    expand.setAttribute('aria-label',label);expand.title=label;
    expand.replaceChildren(CognixIcon(full ? 'collapse' : 'expand'));
    if (mode === 'split') setWidth(tab==='threads' ? threadsWidth : limits().width*fraction);
    if (covered) {
      hiddenPosition = position;
      if (document.activeElement === divider || (narrow && document.activeElement === expand) ||
          document.activeElement?.closest('#threadPane,.compose-area,.home-intro')) activeControl()?.focus({preventScroll:true});
    } else {
      hiddenPosition = undefined;
      if (restore && context) CognixThreadView.restore(context.chatId,position);
    }
  }

  function activeControl() { return tabs.find(control => control.dataset.workspaceTab === tab); }

  function discard(key) {
    const entry = panes.get(key);
    if (!entry) return;
    if (key==='files') {
      explorer.remember?.();
      explorer.read=explorer.remember=explorer.renderTree=null;
    }
    entry.controller.abort();entry.node.remove();panes.delete(key);
  }

  function close({restore = true,focus = true} = {}) {
    if (dock.hidden) return;
    if (focus && CognixAnswerResults.closePreview(true,{returnToMessage:true})) return;
    const origin = linkOrigin;
    linkOrigin = undefined;
    const fileReturn = panes.get('files')?.node.querySelector('.answer-preview-return');
    if (fileReturn) fileReturn.hidden = true;
    dock.hidden=true;
    layout(restore);
    discard('terminal');discard('git');discard('review');
    if (focus && origin) {CognixAnswerResults.returnToOrigin(origin);return;}
    if (focus) {
      const anchor=opener?.dataset.answerAnchor;
      const row=document.getElementById(opener?.closest('article')?.id || '');
      const replacement=anchor && [...(row?.querySelectorAll('[data-answer-anchor]') || [])].find(node=>node.dataset.answerAnchor===anchor);
      const target=opener?.isConnected ? opener : replacement;
      (target?.getClientRects().length ? target : $('openWorkbench')).focus({preventScroll:true});
    }
  }

  function sameContext(chat) {
    return chat && context?.chatId===chat.id && context.cwd===(chat.cwd || '') && context.projectId===(chat.projectId || null);
  }

  function prepare(chat) {
    if (sameContext(chat)) return;
    for (const key of panes.keys()) discard(key);
    context = {chatId:chat.id,cwd:chat.cwd || '',projectId:chat.projectId || null};
    loading=null;runId=null;widths={};gitLocation=null;
    explorer = {expanded:new Set(['']),query:'',mode:'name',file:null,line:1,results:null,openFiles:new Map()};
    directory=chat.cwd;
    updatePath();
  }

  function updatePath() {
    const title = $('workbenchTitle');
    const label = tab==='threads' ? uiText('项目线程','Project threads') : uiText('代码工作区','Code workspace');
    if (title.textContent !== label) title.textContent = label;
    const path = $('workbenchPath');
    const name = tab==='threads' ? projectFor(selected())?.name : directory;
    const value = name || uiText('当前对话','Current chat');
    if (path.textContent !== value) path.textContent = path.title = value;
  }

  function readDirectory() {
    if (loading) return loading;
    const owner=context;
    const pending=api.workbench.files(owner,{type:'info'}).catch(error => ({cwd:owner.cwd,editors:[],directoryError:error.message})).then(details => {
      if (context===owner && loading===pending) {
        directory=details.cwd;
        updatePath();
      }
      return details;
    });
    return loading=pending;
  }

  function splitView(host, first, second, label, signal, key) {
    const separator = element('div','wb-splitter');
    separator.tabIndex = 0;
    separator.setAttribute('role','separator');
    separator.setAttribute('aria-label',label);
    host.classList.add('wb-split');
    host.append(first,separator,second);
    const sizes = widths[key] ||= {};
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

  async function open(initialTab = 'files',selectedRun,{focus = true} = {}) {
    const chat = selected();
    if (!chat || !window.cognix?.workbench) return;
    // Threads reflect the live chat state, even if the project folder is offline.
    if (initialTab!=='threads' && (!(await save(true)) || selected() !== chat)) return;
    prepare(chat);
    if (dock.hidden && loading) {loading=null;discard('files');}
    if (selectedRun !== undefined) {runId=selectedRun;discard('review');}
    reveal();
    return show(initialTab,focus);
  }

  function reveal() {
    if (!dock.hidden) return;
    opener=document.activeElement;
    full=false;
    dock.hidden=false;
    layout();
  }

  async function openFile(relative,line = 1) {
    const owner=explorer;
    const parts = relative.split('/');
    const oldSize=owner.expanded.size;
    for (let i=1;i<parts.length;i++) owner.expanded.add(parts.slice(0,i).join('/'));
    const updateTree=owner.read && oldSize!==owner.expanded.size && !owner.results;
    await show('files',true);
    if (explorer!==owner || tab!=='files' || dock.hidden) return;
    const pending=owner.read?.(relative,line,true);
    if (updateTree) owner.renderTree?.();
    await pending;
  }

  function show(next,focus = false) {
    const changed=tab!==next;
    const resizeDock=changed && (tab==='threads' || next==='threads');
    tab=next;
    updatePath();
    if (resizeDock && !dock.hidden) layout();
    report();
    for (const control of tabs) {
      const active = control.dataset.workspaceTab === tab;
      control.setAttribute('aria-selected',String(active)); control.tabIndex = active ? 0 : -1;
    }
    for (const [key,{node}] of panes) node.hidden=key!==next;
    if (focus) activeControl()?.focus({preventScroll:true});
    if (panes.has(next)) {
      const entry=panes.get(next);
      if (next==='outputs') CognixAnswerResults.renderOutputs(entry.node,selected());
      if (next==='threads') CognixProjectThreadUI.renderPanel(entry.node,selected());
      if (next==='git' && changed) void entry.refresh?.();
      return entry.ready;
    }
    const node=element('section','wb-pane wb-'+next);
    node.id='wbPanel-'+next;
    node.setAttribute('role','tabpanel');node.setAttribute('aria-labelledby',activeControl().id);
    $('workbenchBody').append(node);
    const controller=new AbortController(), {signal}=controller;
    const entry={node,controller};panes.set(next,entry);
    if (next==='threads') {
      CognixProjectThreadUI.renderPanel(node,selected());
      return;
    }
    if (next==='outputs') {
      CognixAnswerResults.renderOutputs(node,selected());
      void readDirectory();
      return;
    }
    const owner=context;
    const history = next==='review' ? reviewHistory(selected()) : undefined;
    if (history) entry.historyKey = reviewKey(history);
    const modules = {git:window.CognixWorkspaceGit,terminal:window.CognixWorkspaceTerminal,review:window.CognixWorkspaceReview};
    entry.ready=readDirectory().then(async details => {
      if (signal.aborted) return;
      if (details.directoryError && next!=='review') {
        node.append(element('p','wb-muted',uiText('工作目录不可读取。恢复目录后可刷新此视图。')),
          element('p','wb-muted',details.directoryError));
        return;
      }
      if (next==='files') await filesView(node,signal,details,owner);
      else entry.refresh=await modules[next].open(node,{context:owner,openFile,runId,signal,diffSections,history,
        location:gitLocation,onLocation:value => {if (!signal.aborted) gitLocation=value;},
        split:(host,first,second,label) => splitView(host,first,second,label,signal,next),openTerminal:() => show('terminal',true)});
    }).catch(error=>{if (!signal.aborted && tab===next) report(error.message);});
    return entry.ready;
  }

  async function filesView(pane,signal,directory,owner) {
    const state=explorer;
    const files = op => window.cognix.workbench.files(owner,op);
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
    splitView(pane,side,preview,uiText('调整文件树面板','Resize file tree'),signal,'files');
    const openFiles=element('div','wb-open-files');
    openFiles.setAttribute('role','group');
    openFiles.setAttribute('aria-label',uiText('已打开的文件','Open files'));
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
            if (!directory) { await read(item.path); return; }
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
      if (!directory.editors?.length) {editors.append(element('span','wb-muted',uiText('未检测到外部编辑器。')));return editors;}
      const pick = element('select');pick.setAttribute('aria-label',uiText('外部编辑器'));
      for (const option of directory.editors) pick.add(new Option(option.name,option.id));
      if (directory.editors.some(item => item.id === state.editor)) pick.value=state.editor;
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

    function remember() {
      const oldCode=preview.querySelector('.wb-code');
      const old=state.openFiles.get(state.file);
      if (oldCode?.getClientRects().length && old) Object.assign(old,{top:oldCode.scrollTop,left:oldCode.scrollLeft,line:state.line});
    }

    async function read(relative,line,focusLine = false) {
      remember();
      const saved=state.openFiles.get(relative);
      const requestedLine=line ?? saved?.line ?? 1;
      const ticket = ++previewTicket;
      state.file=relative;state.line=requestedLine;report();
      if (!saved) state.openFiles.set(relative,{line:requestedLine});
      openFiles.replaceChildren(...[...state.openFiles.keys()].map(path => {
        const control=button(path,'wb-file-tab',() => read(path,undefined,true));
        control.title=path;control.setAttribute('aria-pressed',String(path===relative));
        return control;
      }));
      for (const trigger of tree.querySelectorAll('[data-file-path]')) {
        if (trigger.dataset.filePath === relative) trigger.setAttribute('aria-current','true');
        else trigger.removeAttribute('aria-current');
      }
      preview.replaceChildren(openFiles,element('p','wb-muted',uiText('正在读取文件…')));
      const heading=element('h3','wb-file-path',relative);
      const absolute=directory.cwd.replaceAll('\\','/').replace(/\/$/,'')+'/'+relative;
      const fullPath=element('p','wb-full-path',absolute);fullPath.title=absolute;
      const back=button(uiText('返回原消息','Return to message'),'answer-preview-return',()=>close());
      back.prepend(CognixIcon('arrow-up'));
      back.hidden = !linkOrigin;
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
          discard('git');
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
        preview.replaceChildren(openFiles,heading,fullPath,back,bar,code,paging,disk);
        if (saved && line === undefined && saved.top !== undefined) {code.scrollTop=saved.top;code.scrollLeft=saved.left;}
        else if (active) code.scrollTop=Math.max(0,active.offsetTop-code.clientHeight/2);
        if (focusLine) code.focus({preventScroll:true});
      } catch (error) {
        if (!signal.aborted && ticket === previewTicket) {
          const detail=fileError(error);
          const feedback=element('p','wb-muted',detail);
          feedback.setAttribute('role','status');
          preview.replaceChildren(openFiles,heading,fullPath,back,feedback);
          if (/^(?:文件超过文本预览上限|文件编码无法预览|二进制文件没有文本预览)/.test(detail))
            preview.append(external(relative,requestedLine));
          if (focusLine && !back.hidden) back.focus({preventScroll:true});
        }
      }
    }
    state.read=read;state.remember=remember;state.renderTree=renderResults;
    renderResults();
    if (state.file) await read(state.file);
    else preview.append(element('p','wb-file-empty',uiText('选择文件即可查看内容和行号。')));
  }

  function mountPreview(chat,node) {
    prepare(chat);reveal();show('outputs');
    const panel=panes.get('outputs').node;
    panel.querySelector('.wb-output-list').hidden=true;
    panel.append(node);
  }

  function showOutputs() {
    const panel=panes.get('outputs')?.node;
    if (panel) {CognixAnswerResults.renderOutputs(panel,selected());panel.querySelector('.wb-output-list').hidden=false;}
  }

  function fileError(error) {
    const message=String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    if (/\b(?:ENOENT|ENOTDIR)\b/.test(message)) return uiText('原位置找不到该文件，可能已移动或删除。','The file is missing from its original location. It may have been moved or deleted.');
    if (/\b(?:EACCES|EPERM)\b/.test(message)) return uiText('无法访问该文件，请检查读取权限。','The file is inaccessible. Check its read permissions.');
    return message;
  }

  async function openLink(chat,path,line,source,message) {
    const origin = CognixAnswerResults.captureOrigin(chat,message,source);
    if (selected()!==chat || !await save(true) || selected()!==chat) return;
    CognixAnswerResults.closePreview(false);
    prepare(chat);reveal();opener=source;linkOrigin=origin;
    const details=await readDirectory();
    if (!sameContext(chat) || dock.hidden || linkOrigin!==origin) return;
    if (details.directoryError) {
      CognixAnswerResults.showLinkFailure(chat,message,path,fileError(details.directoryError),source,origin);
      return;
    }
    const root=details.cwd.replace(/\\/g,'/').replace(/\/$/,'');
    const recorded=message.taskWorkspace?.replaceAll('\\','/').replace(/\/$/,'');
    const compare=value => root[1]===':' ? value.toLowerCase() : value;
    if (recorded && /^(?:[a-z]:\/|\/)/i.test(recorded) && compare(recorded)!==compare(root)) {
      CognixAnswerResults.showLinkFailure(chat,message,path,
        uiText('这条链接属于此前的工作目录。','This link belongs to the previous working folder.'),source,origin);
      return;
    }
    const absolute=/^(?:[a-z]:\/|\/)/i.test(path);
    if (absolute && !compare(path).startsWith(compare(root)+'/')) {
      CognixAnswerResults.showLinkFailure(chat,message,path,
        uiText('此文件不在当前工作目录内。','This file is outside the current working folder.'),source,origin);
      return;
    }
    return openFile(absolute ? path.slice(root.length+1) : path,line);
  }

  // Only include runs from the path that was actually carried over. Listing
  // an entire source chat would expose later turns and unrelated versions.
  function reviewHistory(chat) {
    const runs = new Map();
    if (chat?.displaySource) for (const reply of displayConversationPath(chat)) {
      if (reply.reviewId && displayOrigin(reply)) runs.set(reply.reviewId,reply);
    }
    return runs;
  }

  const reviewKey = runs => JSON.stringify([...runs.keys()]);

  function sync(chat) {
    if (!context) return;
    if (sameContext(chat)) {
      if (!dock.hidden) updatePath();
      if (tab==='threads' && !dock.hidden) window.CognixProjectThreadUI?.sync();
      const outputs = panes.get('outputs');
      if (outputs && !dock.hidden && tab==='outputs') CognixAnswerResults.renderOutputs(outputs.node,chat);
      const entry = panes.get('review');
      if (entry && entry.historyKey !== reviewKey(reviewHistory(chat))) {
        discard('review');
        runId = null;
        if (!dock.hidden && tab==='review') void show('review');
      }
      return;
    }
    close({restore:false,focus:false});
    prepare(chat);
  }

  const byId=id=>document.getElementById(id);
  const divider=byId('previewDivider'), canvas=byId('canvas');
  byId('closeWorkbench').onclick=() => close();
  byId('expandAnswerPreview').onclick=() => {full=!full;layout();};
  byId('workbenchRefresh').onclick=() => {
    if (tab==='outputs') {if (!CognixAnswerResults.refreshPreview()) showOutputs();return;}
    loading=null;discard(tab);void show(tab);
  };
  byId('openWorkbench').onclick=() => dock.hidden ? open() : close();
  dock.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !event.defaultPrevented) {
      event.preventDefault();
      if (tab!=='outputs' || !CognixAnswerResults.closePreview()) close();
    }
  });
  const onSize=new ResizeObserver(() => {if (!dock.hidden) layout();});
  onSize.observe(canvas);
  divider.onpointerdown=event=>{
    if (event.button !== 0) return;
    divider.setPointerCapture(event.pointerId);divider.focus({preventScroll:true});divider.dataset.resizing='true';
  };
  function resize(width) {
    const position=CognixThreadView.capture();
    setWidth(width,true);
    CognixThreadView.restore(context.chatId,position);
  }
  divider.onpointermove=event=>{
    if (divider.hasPointerCapture(event.pointerId)) resize(canvas.getBoundingClientRect().right-event.clientX);
  };
  divider.onlostpointercapture=()=>{delete divider.dataset.resizing;};
  divider.onkeydown=event=>{
    if (event.key==='Escape') {event.preventDefault();close();return;}
    const {min,max}=limits(), now=Number(divider.getAttribute('aria-valuenow'));
    const width={ArrowLeft:now+16,ArrowRight:now-16,Home:min,End:max}[event.key];
    if (width===undefined) return;
    event.preventDefault();resize(width);
  };
  for (const [i,control] of tabs.entries()) {
    control.onclick=() => {
      const next=control.dataset.workspaceTab;
      // A threads-only view has not persisted an unsaved conversation yet.
      if (tab==='threads' && next!=='threads') void open(next);
      else show(next);
    };
    control.onkeydown=event => {
      const keys={ArrowLeft:(i+tabs.length-1)%tabs.length,ArrowRight:(i+1)%tabs.length,Home:0,End:tabs.length-1};
      if (!Object.hasOwn(keys,event.key)) return;
      event.preventDefault();tabs[keys[event.key]].focus();tabs[keys[event.key]].click();
    };
  }
  window.CognixWorkspace={open,openLink,mountPreview,showOutputs,close,sync};
})();

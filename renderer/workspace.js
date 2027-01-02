'use strict';

(() => {
  const dock = document.getElementById('workspaceDialog');
  let context, loading, directory, runId, tab, explorer, widths, gitLocation, opener, hiddenPosition, pendingLink;
  let strip, panes=new Map();
  const compact=key=>key==='threads' || key==='summary';
  let full = false, fraction = .43, threadsWidth = 332;

  function limits() {
    const width = $('canvas').clientWidth;
    return {width,min:300,max:Math.max(300,width-354)};
  }

  function setWidth(value, remember = false) {
    const {width,min,max} = limits();
    const pixels = Math.round(Math.min(max,Math.max(min,value)));
    if (remember) {
      if (compact(tab)) threadsWidth=pixels;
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
    if (mode === 'split') setWidth(compact(tab) ? threadsWidth : limits().width*fraction);
    if (covered) {
      hiddenPosition = position;
      if (document.activeElement === divider || (narrow && document.activeElement === expand) ||
          document.activeElement?.closest('#threadPane,.compose-area,.home-intro')) activeControl()?.focus({preventScroll:true});
    } else {
      hiddenPosition = undefined;
      if (restore && context) CognixThreadView.restore(context.chatId,position);
    }
  }

  function activeControl() { return strip?.control(tab); }

  function dispose(entry) {
    entry.controller.abort();
    entry.onClose?.();
    entry.node.remove();
  }

  function discard(key) {
    const entry = panes.get(key);
    if (!entry) return;
    if (key==='files') explorer.renderTree=null;
    dispose(entry);panes.delete(key);
  }

  function closeTab(key) {
    if (key==='summary') return;
    const next=strip.drop(key);
    discard(key);
    if (key==='review') runId=null;
    if (key==='git') gitLocation=null;
    if (next!==tab) show(next,true);
    else activeControl()?.focus({preventScroll:true});
  }

  function hidePanel(entry) {
    if (!entry) return;
    entry.onVisibilityChange?.(false);
    // Blink drops scroll offsets when a chat's DOM is detached. Snapshot
    // just the scroll hosts, before hiding them (including inactive tabs).
    const hosts=entry.node.querySelectorAll('.wb-reading,.wb-code,.wb-image-view,.office-body,.answer-preview-body,.cx-md-table-scroll');
    entry.positions=[entry.node,...hosts].filter(n=>n.scrollTop || n.scrollLeft).map(n=>[n,n.scrollTop,n.scrollLeft]);
  }

  function close({restore = true,focus = true} = {}) {
    if (dock.hidden) return;
    hidePanel(panes.get(tab));
    dock.hidden=true;
    layout(restore);
    if (focus) {
      const origin=panes.get(tab)?.getOrigin?.();
      if (origin?.inThread) {CognixAnswerResults.returnToOrigin(origin);return;}
      const target=opener?.isConnected && !dock.contains(opener) && opener.getClientRects().length ? opener : $('openWorkbench');
      target.focus({preventScroll:true});
    }
  }

  function matches(owner,chat) {
    return chat && owner?.chatId===chat.id && owner.cwd===(chat.cwd || '') && owner.projectId===(chat.projectId || null);
  }

  function sameContext(chat) {return matches(context,chat);}

  // Only keep the last few ordinary chats in this window. Never write file
  // contents, paths or preview permissions to the conversation or settings.
  const recent = new Map();
  function canKeep(owner) {
    const chat=state.chats.find(c=>c.id===owner.chatId);
    return matches(owner,chat) && !chat.sealed && !chat.archived && !chat.historyOnly && !chat.temporary &&
      !window.CognixVault?.has(chat.id) && window.CognixPrivacy?.settings.historyEnabled!==false;
  }
  function forget(id) {
    for (const entry of recent.get(id).panes.values()) dispose(entry);
    recent.delete(id);
  }
  function prepare(chat) {
    if (sameContext(chat)) return;
    if (context) {
      const visible=!dock.hidden;
      close({restore:false,focus:false});
      strip.detach();
      // Live tools subscribe to the current directory and terminal output.
      // Reconnect lazily, without replaying commands or starting a process.
      for (const key of ['git','terminal','review','files','summary','threads','outputs']) discard(key);
      for (const {node} of panes.values()) node.remove();
      if (canKeep(context)) {
        recent.set(context.chatId,{context,panes,strip,tab,visible,explorer,widths,gitLocation,runId,directory});
        if (recent.size>6) forget(recent.keys().next().value);
      } else for (const item of panes.values()) dispose(item);
    }
    loading=null;opener=null;pendingLink=null;full=false;
    const saved=recent.get(chat.id);
    if (saved && canKeep(saved.context)) {
      recent.delete(chat.id);
      ({context,panes,strip,tab,explorer,widths,gitLocation,runId,directory}=saved);
      strip.attach();strip.translate();
      for (const {node} of panes.values()) $('workbenchBody').append(node);
      if (saved.visible) {reveal();show(tab);}
    } else {
      if (saved) forget(chat.id);
      context={chatId:chat.id,cwd:chat.cwd || '',projectId:chat.projectId || null};
      runId=null;widths={};gitLocation=null;panes=new Map();tab='summary';
      explorer={expanded:new Set(['']),query:'',mode:'name',file:null,results:null};
      directory=chat.cwd;
      strip=CognixWorkspaceTabs.create({select:key=>show(key,true),close:closeTab});
      strip.activate(tab);
    }
    updatePath();
  }

  function updatePath() {
    const title = $('workbenchTitle');
    const label = tab==='threads' ? uiText('项目线程','Project threads') : strip.control(tab)?.textContent || uiText('右侧栏','Right sidebar');
    if (title.textContent !== label) title.textContent = label;
    const path=$('workbenchPath');
    const value=(compact(tab) ? projectFor(selected())?.name : directory) || uiText('当前对话','Current chat');
    if (path.textContent!==value) path.textContent=path.title=value;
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

  async function open(initialTab,selectedRun,{focus = true} = {}) {
    const chat=selected();
    if (!chat || !window.cognix?.workbench) return;
    if (initialTab && !compact(initialTab) && (!(await save(true)) || selected()!==chat)) return;
    prepare(chat);
    if (selectedRun!==undefined && runId!==selectedRun) {runId=selectedRun;discard('review');}
    reveal();
    return show(initialTab || tab,focus);
  }

  function reveal() {
    if (!dock.hidden) return;
    opener=document.activeElement;
    full=false;
    dock.hidden=false;
    layout();
  }

  function attach(key,kind,options) {
    const {control}=strip.add(key,options);
    const node=element('section','wb-pane wb-'+kind);
    node.id=control.getAttribute('aria-controls');
    node.setAttribute('role','tabpanel');node.setAttribute('aria-labelledby',control.id);
    $('workbenchBody').append(node);
    const entry={node,controller:new AbortController()};
    panes.set(key,entry);
    return entry;
  }

  function show(next,focus=false) {
    pendingLink=null;
    const changed=tab!==next,resizeDock=compact(tab)!==compact(next);
    if (changed && !dock.hidden) hidePanel(panes.get(tab));
    tab=next;
    const existing=panes.has(next);
    const entry=panes.get(next) || attach(next,next);
    const {node,controller:{signal}}=entry;
    if (entry.folder) {strip.drop(next);discard(next);return openFolder(entry.folder);}
    strip.activate(next);
    for (const [key,item] of panes) item.node.hidden=key!==next;
    updatePath();report();
    if (resizeDock && !dock.hidden) layout();
    if (!dock.hidden) {
      for (const [host,top,left] of entry.positions || []) {
        if (node.contains(host)) {host.scrollTop=top;host.scrollLeft=left;}
      }
      entry.positions=null;
      entry.onVisibilityChange?.(true);
    }
    if (focus) activeControl()?.focus({preventScroll:true});
    if (entry.related) return CognixProjectThreadUI.renderRelated(node,selected(),entry.related);
    if (next==='summary') return renderSummary(node,selected());
    if (next==='threads') return CognixProjectThreadUI.renderPanel(node,selected());
    if (next==='outputs') return CognixAnswerResults.renderOutputs(node,selected());
    if (existing) {
      if (next==='git' && changed) void entry.refresh?.();
      return entry.ready;
    }
    const owner=context;
    const history=next==='review' ? reviewHistory(selected()) : undefined;
    if (history) entry.historyKey=reviewKey(history);
    const modules={git:window.CognixWorkspaceGit,terminal:window.CognixWorkspaceTerminal,review:window.CognixWorkspaceReview};
    entry.ready=readDirectory().then(async details => {
      if (signal.aborted) return;
      if (details.directoryError && next!=='review') {
        node.append(element('p','wb-muted',uiText('工作目录不可读取。恢复目录后可刷新此视图。')),
          element('p','wb-muted',details.directoryError));
        return;
      }
      if (next==='files') await filesView(node,signal,owner);
      else entry.refresh=await modules[next].open(node,{context:owner,openFile,runId,signal,diffSections,history,
        location:gitLocation,onLocation:value => {if (!signal.aborted) gitLocation=value;},
        split:(host,first,second,label) => splitView(host,first,second,label,signal,next),openTerminal:() => show('terminal',true)});
    }).catch(error=>{if (!signal.aborted) node.append(element('p','wb-muted',fileError(error)));});
    return entry.ready;
  }

  function inspectRelated(kind,id,title) {
    const key=kind+':'+id;
    if (!panes.has(key)) {
      const entry=attach(key,'related',{title,icon:kind==='side' ? 'chat' : 'layers'});
      entry.related={kind,id};
    }
    show(key,true);
  }

  function renderSummary(node,chat) {
    if (!node.firstChild) {
      const changes=element('section','wb-summary-changes');
      const git=button('Git','wb-link',()=>open('git'));
      git.prepend(CognixIcon('branch'));
      changes.append(git,element('div','wb-summary-review'));
      const outputs=element('section','wb-summary-outputs');
      const link=button(uiText('成果','Outputs'),'wb-summary-link',()=>open('outputs'));
      link.append(CognixIcon('chevron-right'));
      outputs.append(link,element('div','wb-summary-files'));
      node.append(changes,outputs,element('div','wb-threads'),element('section','wb-summary-sources'));
    }
    const replies=displayConversationPath(chat).filter(reply=>reply.role==='assistant').reverse();
    const run=replies.find(reply=>reply.reviewId);
    const review=node.querySelector('.wb-summary-review');
    if (run) CognixTasks.renderChanges(review,chat,run);
    else if (!review.querySelector('.thread-empty')) {
      delete review.dataset.review;
      review.replaceChildren(element('h3','',uiText('更改','Changes')),element('p','thread-empty',uiText('暂无改动记录','No changes recorded')));
    }
    const files=node.querySelector('.wb-summary-files');
    const outputs=new Map();
    for (const reply of replies) {
      for (const file of reply.artifacts || []) {
        if (file?.id && file.name && file.path && !outputs.has(file.id) && !CognixTurnFileEvidence.related(file))
          outputs.set(file.id,{file,reply});
        if (outputs.size===4) break;
      }
      if (outputs.size===4) break;
    }
    const key=JSON.stringify([document.documentElement.lang,...[...outputs.values()].map(({file,reply})=>[file.id,reply.id,file.name,file.path,file.evidence])]);
    if (files.dataset.items!==key) {
      files.dataset.items=key;
      const rows=[...outputs.values()].map(({file,reply})=>{
        const row=button('','thread-visit',()=>CognixAnswerResults.openArtifact(chat,reply,file,row));
        row.append(CognixIcon('file'),element('span','thread-title',file.name));
        if (window.CognixArtifactDelivery) row.append(CognixArtifactDelivery.badge(chat,reply,file,true));
        row.title=file.path;return row;
      });
      files.replaceChildren(...(rows.length ? rows : [element('p','thread-empty',uiText('暂无成果文件','No outputs yet'))]));
    }
    CognixProjectThreadUI.renderPanel(node.querySelector('.wb-threads'),chat,undefined,inspectRelated);
    const sources=node.querySelector('.wb-summary-sources');
    CognixAnswerResults.renderSummarySources(sources,replies,chat);
  }

  async function filesView(pane,signal,owner) {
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
    side.append(controls,tree);
    pane.append(side);
    let searchTicket = 0;
    const read=(path,line)=>openFile(path,line);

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
            if (expanded) {
              marker.textContent='▾';
              if (state.folder===item.path && !pane.hidden) {
                trigger.focus({preventScroll:true});
                trigger.scrollIntoView({block:'nearest'});state.folder=null;
              }
              await listFolder(children,item.path,depth+1);
            }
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
        const row = button('','wb-hit',() => read(hit.path,hit.text==null ? undefined : hit.line));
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

    state.renderTree=()=>{searchTicket++;submit.disabled=false;field.value=state.query;renderResults();};
    renderResults();
  }

  function openFolder(relative) {
    const state=explorer;
    state.results=null;state.query='';state.folder=relative;
    state.expanded.add(relative);
    const existing=panes.has('files');
    void show('files',true);
    if (existing) state.renderTree?.();
  }

  function openFile(relative,line,origin) {
    const path=relative.replaceAll('\\','/').replace(/\/$/,'');
    const components=path.split('/');
    for (let i=1;i<components.length;i++) explorer.expanded.add(components.slice(0,i).join('/'));
    if (!relative) return openFolder('');
    explorer.file=path;
    for (const row of panes.get('files')?.node.querySelectorAll('[data-file-path]') || []) {
      if (row.dataset.filePath===path) row.setAttribute('aria-current','true');
      else row.removeAttribute('aria-current');
    }
    // Validate folders through the same scoped IPC as files. Folder
    // names alone must not expand an inaccessible or redirected path.
    const key='file:'+(directory?.[1]===':' ? path.toLowerCase() : path);
    let entry=panes.get(key);
    if (entry) {
      show(key,true);
      if (origin) entry.setOrigin(origin);
      if (line!==undefined) return entry.read(line);
      return entry.ready;
    }
    const absolute=directory.replaceAll('\\','/').replace(/\/$/,'')+'/'+path;
    entry=attach(key,'file-preview',{title:components.at(-1),description:absolute});
    const owner=context;
    const active=()=>context===owner && tab===key && !dock.hidden;
    Object.assign(entry,CognixWorkspacePreview.create(entry.node,{
      path,origin,context:owner,state:explorer,active,signal:entry.controller.signal,fileError,
      directory:readDirectory,back:from=>{close({focus:false});CognixAnswerResults.returnToOrigin(from);},
      openDirectory:()=>{
        if (!active()) {entry.folder=path;return;}
        strip.drop(key);discard(key);openFolder(path);
      },
      diff:line=>{
        const side=gitLocation?.path===path ? gitLocation.side : undefined;
        gitLocation={path,line,side,focus:true};discard('git');void show('git',true);
      }
    }));
    show(key,true);
    entry.ready=entry.read(line);
    return entry.ready;
  }

  function mountPreview(chat,node,{key,title,onClose,onVisibilityChange}) {
    if (chat!==selected()) {onClose();return;}
    prepare(chat);reveal();
    const entry=attach(key,'resource',{title});
    Object.assign(entry,{preview:node,onClose,onVisibilityChange});
    entry.node.append(node);show(key);
  }

  function activatePreview(chat,key) {
    if (selected()!==chat || !sameContext(chat) || !panes.has(key)) return false;
    reveal();show(key,true);return true;
  }

  function closePreview(node) {
    for (const [key,entry] of panes) if (entry.preview===node) {closeTab(key);return;}
    for (const saved of recent.values()) {
      for (const [key,entry] of saved.panes) if (entry.preview===node) {
        saved.tab=saved.strip.drop(key);dispose(entry);saved.panes.delete(key);return;
      }
    }
  }

  function isActivePreview(node) {return !dock.hidden && panes.get(tab)?.preview===node;}

  function fileError(error) {
    const message=String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    if (/\b(?:ENOENT|ENOTDIR)\b/.test(message)) return uiText('原位置找不到该文件，可能已移动或删除。','The file is missing from its original location. It may have been moved or deleted.');
    if (/\b(?:EACCES|EPERM)\b/.test(message)) return uiText('无法访问该文件，请检查读取权限。','The file is inaccessible. Check its read permissions.');
    return message;
  }

  async function openLink(chat,path,line,source,message) {
    const origin = CognixAnswerResults.captureOrigin(chat,message,source);
    if (selected()!==chat || !await save(true) || selected()!==chat) return;
    prepare(chat);pendingLink=origin;
    const details=await readDirectory();
    if (!sameContext(chat) || pendingLink!==origin) return;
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
    reveal();opener=source;
    return openFile(absolute ? path.slice(root.length+1) : path,line,origin);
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
    for (const [id,saved] of recent) if (!canKeep(saved.context)) forget(id);
    if (!chat || chat.sealed) {
      close({restore:false,focus:false});
      for (const key of panes.keys()) discard(key);
      strip.detach();context=null;return;
    }
    if (!sameContext(chat)) {prepare(chat);return;}
    if (!dock.hidden) {
      strip.translate();updatePath();
      const current=panes.get(tab);
      if (current?.related) CognixProjectThreadUI.renderRelated(current.node,chat,current.related);
      if (tab==='threads') window.CognixProjectThreadUI?.sync();
      if (tab==='summary') renderSummary(panes.get(tab).node,chat);
      if (tab==='outputs') CognixAnswerResults.renderOutputs(panes.get(tab).node,chat);
    }
    const entry=panes.get('review');
    if (entry && entry.historyKey!==reviewKey(reviewHistory(chat))) {
      discard('review');runId=null;
      if (!dock.hidden && tab==='review') void show('review');
    }
  }

  function refresh() {
    if (panes.get(tab)?.related) return show(tab,true);
    if (panes.get(tab)?.preview) return CognixAnswerResults.refreshPreview();
    loading=null;
    if (panes.get(tab)?.read) return panes.get(tab).read();
    discard(tab);void show(tab,true);
  }

  const byId=id=>document.getElementById(id);
  const divider=byId('previewDivider'), canvas=byId('canvas');
  byId('closeWorkbench').onclick=() => close();
  byId('expandAnswerPreview').onclick=() => {full=!full;layout();};
  byId('workbenchAdd').onclick=event=>strip.menu(event.currentTarget,open,refresh);
  byId('openWorkbench').onclick=() => dock.hidden ? open() : close();
  dock.addEventListener('keydown',event=>{
    if (event.key==='Escape' && !event.defaultPrevented) {
      event.preventDefault();
      if (!CognixAnswerResults.closePreview()) close();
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
  window.CognixWorkspace={open,openLink,mountPreview,activatePreview,closePreview,isActivePreview,close,sync};
})();

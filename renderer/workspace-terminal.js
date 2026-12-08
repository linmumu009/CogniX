'use strict';

window.CognixWorkspaceTerminal = (() => {
  const last = new Map();
  const statuses = {running:'运行中',done:'已完成',failed:'运行失败',interrupted:'上次运行中断',stopped:'已停止'};
  const theme = () => {
    const {colorTheme,highContrast} = document.documentElement.dataset;
    if (colorTheme === 'dark') return {background:highContrast==='true'?'#101612':'#1a2021',foreground:'#edf2eb',cursor:'#a4dbc8'};
    return {background:highContrast==='true'?'#fff':'#f5f7f6',foreground:'#263b34',cursor:'#216951',selectionBackground:'#ccded6',
      black:'#222',red:'#9a3727',green:'#236446',yellow:'#76561b',blue:'#315b9d',magenta:'#853c8b',cyan:'#236b72',white:'#555',
      brightBlack:'#565f5b',brightRed:'#a31d19',brightGreen:'#1b6649',brightYellow:'#70530b',brightBlue:'#3155a6',
      brightMagenta:'#863893',brightCyan:'#19616e',brightWhite:'#323b39'};
  };

  async function open(container,{context,signal}) {
    const call = op => window.cognix.workbench.terminal(context,op);
    const key = context.cwd || context.projectId || context.chatId;
    const body = document.createElement('section');
    body.className='wb-terminal';
    // Only the fixed panel structure is HTML. Shell output goes to xterm.
    body.innerHTML = '<div class="wt-toolbar wt-launch"><label>Shell <select data-wt="shell"></select></label>'+
      '<button type="button" data-wt="start" disabled>新建终端</button>'+
      '<button type="button" data-wt="toggle" aria-expanded="false">项目命令</button></div>'+
      '<section class="wt-commands" hidden><label>已保存和项目脚本<select data-wt="preset"></select></label>'+
      '<label>名称<input data-wt="title" maxlength="100" placeholder="例如：构建项目"></label>'+
      '<label>命令<input data-wt="command" maxlength="8192" placeholder="npm run build"></label>'+
      '<label>环境脚本（可选）<input data-wt="setup" placeholder="工作区内相对路径" maxlength="1024"></label>'+
      '<div class="wt-toolbar"><button type="button" data-wt="execute" disabled>运行命令</button>'+
      '<button type="button" data-wt="save">保存常用命令</button>'+
      '<button type="button" data-wt="delete">删除常用命令</button></div></section>'+
      '<div class="wt-toolbar wt-session"><label>终端列表 <select data-wt="session"></select></label>'+
      '<span data-wt="state"></span><button type="button" data-wt="stop">停止终端</button>'+
      '<button type="button" data-wt="remove">移除记录</button></div>'+
      '<p class="wt-feedback" role="status"></p><div class="wt-screen" hidden></div>';
    CognixI18n.bindTemplate(body,signal);
    container.replaceChildren(body);
    const get = name => body.querySelector('[data-wt="'+name+'"]');
    const screen=body.querySelector('.wt-screen'), feedback=body.querySelector('.wt-feedback');
    const empty=element('p','wt-empty',uiText('新建终端后可在当前工作目录输入命令。','Open a terminal to enter commands in this workspace.'));
    empty.prepend(CognixIcon('terminal'));body.append(empty);
    const keyHint = document.createElement('span');
    keyHint.id='terminal-key-hint';keyHint.className='sr-only';
    body.append(keyHint);
    const presets=get('preset'), sessions=get('session'), panel=body.querySelector('.wt-commands');
    const pending = new Set();
    let catalogue, rows=[], selected='', version=0, term, observer, timer, offset=0, historyNote=false, reader=0;
    function updateHint() {
      keyHint.textContent = uiText('Ctrl+Shift+F6 返回终端列表。','Ctrl+Shift+F6 returns to the terminal list.');
      const strings = window.Terminal.strings;
      strings.promptLabel = uiText('终端输入','Terminal input');
      strings.tooMuchOutput = uiText('输出较多，请移动到终端行阅读。','More output is available. Navigate to the terminal rows to read it.');
      term?.textarea?.setAttribute('aria-label',strings.promptLabel);
    }
    updateHint();document.addEventListener('cognix:language',updateHint,{signal});
    const live = () => !signal?.aborted && body.isConnected;
    const report = err => {if (live()) feedback.textContent=String(err?.message || err).replace(/^Error invoking remote method '[^']+': Error: /,'');};
    function click(name,fn) {
      get(name).onclick=async () => {
        pending.add(name);
        get(name).disabled=true;
        feedback.textContent='';
        try {await fn();} catch(error) {report(error);}
        finally {pending.delete(name);if (live()) {get(name).disabled=false;controls();}}
      };
    }
    const option=(id,label) => new Option(label,id);
    function controls() {
      const record = rows.find(row=>row.id===selected);
      for (const name of ['start','execute']) get(name).disabled=!get('shell').value || pending.has(name);
      get('stop').disabled=record?.status!=='running';
      get('remove').disabled=!record || record.status==='running';
      get('state').textContent=record ? uiText(statuses[record.status])+(record.exitCode!=null ?
        uiText(' · 退出码 {code}',' · exit code {code}',{code:record.exitCode}) : '') : '';
      get('state').dataset.status=record?.status || '';
      get('delete').disabled=!catalogue?.saved.some(cmd=>cmd.id===presets.value);
    }
    function form() {
      return {shell:get('shell').value,title:get('title').value.trim(),command:get('command').value.trim(),setup:get('setup').value.trim()};
    }
    async function loadCommands(choose='') {
      catalogue=await call({type:'commands'});
      if (!live()) return;
      const prev=get('shell').value;
      get('shell').replaceChildren(...catalogue.shells.map(s=>{
        const el=option(s.id,s.name+(s.available ? '' : '（未检测到发行版）'));el.disabled=!s.available;return el;
      }));
      if (prev) get('shell').value=prev;
      presets.replaceChildren(option('',uiText('自定义命令')),...[...catalogue.saved,...catalogue.scripts].map(c=>option(c.id,c.title)));
      presets.value=choose;controls();
    }
    function listView() {
      const before=[...sessions.options].map(o=>o.value+'\n'+o.text);
      const options=rows.map(r=>[r.id,r.title+' · '+uiText(statuses[r.status])]);
      if (!options.length) options.push(['',uiText('暂无终端')]);
      if (before.length!==options.length || options.some(([id,text],i)=>before[i]!==id+'\n'+text))
        sessions.replaceChildren(...options.map(([id,text])=>option(id,text)));
      sessions.value=selected;controls();
    }
    function clearView() {
      version++;reader++;
      observer?.disconnect();term?.dispose();term=null;screen.replaceChildren();
    }
    function display(id) {
      clearView();selected=id;last.set(key,id);offset=0;historyNote=false;
      listView();
      empty.hidden=Boolean(id);
      if (!id) {screen.hidden=true;return;}
      screen.hidden=false;
      term = new window.Terminal({cols:90,rows:22,fontFamily:'Consolas, monospace',fontSize:13,scrollback:1800,
        screenReaderMode:Boolean(window.CognixPreferences.current.screenReaderActive),
        minimumContrastRatio:document.documentElement.dataset.highContrast==='true'?7:4.5,
        allowProposedApi:false,allowTransparency:false,linkHandler:{activate() {}},
        theme:theme()});
      term.open(screen);
      term.textarea?.setAttribute('aria-describedby',keyHint.id);
      term.attachCustomKeyEventHandler(event => {
        if (!(event.key==='F6' && event.ctrlKey && event.shiftKey && !event.altKey)) return true;
        if (event.type==='keydown') {event.preventDefault();sessions.focus();}
        return false;
      });
      term.parser.registerOscHandler(52,()=>true);
      const mine=version;
      let input=Promise.resolve();
      term.onData(data=>{
        if (rows.find(r=>r.id===id)?.status!=='running') return;
        input=input.then(()=>call({type:'input',id,data})).catch(report);
      });
      const fit = () => {
        if (mine!==version || !live()) return;
        const grid=screen.querySelector('.xterm-screen');
        if (!grid?.offsetWidth || !grid.offsetHeight) return;
        const cols=Math.max(20,Math.min(400,Math.floor((screen.clientWidth-22)/(grid.offsetWidth/term.cols))));
        const lineCount=Math.max(5,Math.min(150,Math.floor((screen.clientHeight-12)/(grid.offsetHeight/term.rows))));
        if (cols===term.cols && lineCount===term.rows) return;
        term.resize(cols,lineCount);
        if (rows.find(r=>r.id===id)?.status==='running')
          call({type:'resize',id,cols,rows:lineCount}).catch(()=>{});
      };
      observer=new ResizeObserver(fit);observer.observe(screen);
      if (!container.hidden && container.getClientRects().length) term.focus();
    }
    async function pollOutput() {
      if (!selected || !live()) return;
      const current=++reader, id=selected;
      const data=await call({type:'read',id,offset});
      if (!live() || current!==reader || id!==selected || !term) return;
      if (data.lost) term.writeln('\r\n[仅保留最近的终端输出]\r');
      if (data.restored && !historyNote) {term.writeln('[已恢复运行记录，终端输出仅在本次应用运行期间保留。]');historyNote=true;}
      if (data.text) term.write(data.text);
      offset=data.offset;
      if (data.info.error && !historyNote) {feedback.textContent=data.info.error;historyNote=true;}
      const row=rows.find(r=>r.id===id);
      if (row?.status!==data.info.status || row?.exitCode!==data.info.exitCode) {
        Object.assign(row || {},data.info);listView();
      }
    }
    async function reload(preferred) {
      rows=await call({type:'list'});
      if (!live()) return;
      const id=[preferred,selected,last.get(key),rows[0]?.id].find(v=>v && rows.some(r=>r.id===v)) || '';
      if (id!==selected || !term) display(id); else listView();
    }
    async function launch(command) {
      const values=form();
      if (command && !values.command) throw new Error('请输入要运行的命令。');
      if (!command) {values.title='';values.command='';if (panel.hidden) values.setup='';}
      const record=await call({type:'start',...values});
      await reload(record.id);await pollOutput();
    }
    click('start',()=>launch(false));click('execute',()=>launch(true));
    click('stop',async()=>{await call({type:'stop',id:selected});await reload();});
    click('remove',async()=>{await call({type:'remove',id:selected});await reload();});
    click('toggle',()=>{panel.hidden=!panel.hidden;get('toggle').setAttribute('aria-expanded',String(!panel.hidden));});
    click('save',async()=>{const def=await call({type:'saveCommand',...form()});await loadCommands(def.id);});
    click('delete',async()=>{await call({type:'deleteCommand',id:presets.value});await loadCommands();});
    presets.onchange=()=>{
      const cmd=[...catalogue.saved,...catalogue.scripts].find(item=>item.id===presets.value);
      if (cmd) for (const k of ['shell','title','command','setup']) get(k).value=cmd[k];
      else for (const k of ['title','command','setup']) get(k).value='';
      controls();
    };
    sessions.onchange=()=>{display(sessions.value);pollOutput().catch(report);};
    body.addEventListener('keydown',e=>{
      // Terminal keys belong to the shell even when a desktop accelerator exists.
      if (screen.contains(e.target)) e.stopPropagation();
    });
    const refreshTheme=() => {if (term) term.options.theme=theme();};
    for (const query of ['(prefers-color-scheme: dark)','(prefers-contrast: more)','(forced-colors: active)'])
      matchMedia(query).addEventListener('change',refreshTheme,{signal});
    document.addEventListener('cognix:preferences',() => {
      if (term) {
        refreshTheme();
        term.options.screenReaderMode = Boolean(window.CognixPreferences.current.screenReaderActive);
        term.options.minimumContrastRatio = document.documentElement.dataset.highContrast==='true'?7:4.5;
      }
    },{signal});
    const closed=()=>{clearTimeout(timer);clearView();};
    signal?.addEventListener('abort',closed,{once:true});
    let ticks=0;
    async function poll() {
      if (!live()) {closed();return;}
      try {if (++ticks%8===0) await reload();await pollOutput();}
      catch (e) {report(e);}
      if (live()) timer=setTimeout(poll,160);
    }
    try {await loadCommands();await reload();if (live()) await poll();} catch (error) {report(error);}
  }
  return {open};
})();

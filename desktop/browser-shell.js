'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const api = window.browserControls;
  let state, panel='', panelOpener, tabKey='', panelKey='', statusTimer, lastLayout='', lastURL='', lastTab='', lastPageState='';
  const drafts=new Map();
  const locale=(zh,en)=>state?.english ? en : zh;
  const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;return el;};
  const translations = [...document.querySelectorAll('[data-en],[data-title],[data-label]')].map(el => ({
    el, text:el.textContent, title:el.title, label:el.getAttribute('aria-label'),
  }));
  const theme=matchMedia('(prefers-color-scheme: dark)');
  const contrast=matchMedia('(prefers-contrast: more)');
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  function appearance() {
    const {theme:mode='system',contrast:contrastMode='system',motion:motionMode='system',fontPreset='modern',fontFamily,brandPreset='01'}=state?.appearance || {};
    const {dataset:root,style}=document.documentElement;
    root.colorTheme=mode==='system' ? (theme.matches?'dark':'light') : mode;
    root.highContrast=String(contrastMode==='high' || (contrastMode==='system' && contrast.matches));
    root.reducedMotion=String(motionMode==='reduced' || (motionMode==='system' && motion.matches));
    root.fontPreset=fontPreset;
    root.brandPreset=brandPreset;
    if (fontFamily) style.setProperty('--installed-font',JSON.stringify(fontFamily));
    else style.removeProperty('--installed-font');
  }
  for (const media of [theme,contrast,motion]) media.addEventListener('change',appearance);
  function button(text,action) {
    const b=node('button',text);b.type='button';b.onclick=action;return b;
  }
  function status(message,error = false) {
    clearTimeout(statusTimer);
    $('status').dataset.kind=error ? 'error' : 'success';
    $('status').textContent=message||'';$('status').hidden=!message;
    if (message) statusTimer=setTimeout(()=>status(''),error ? 8000 : 3500);
  }
  async function act(type,props={},message) {
    try {
      const result=await api.act({type,...props});
      if(message)status(message);
      return result;
    } catch(e) {status((e.message||String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/,''),true);}
  }
  function layout() {
    const top=$('chrome').getBoundingClientRect().height;
    const side=panel ? $('panel').getBoundingClientRect().width : 0,key=top+','+side+','+innerWidth;
    if(key!==lastLayout){lastLayout=key;void act('layout',{top,side});}
  }
  function showPanel(name,opener) {
    panel=panel===name ? '' : name;
    $('panel').hidden=!panel;panelKey='';
    for(const b of document.querySelectorAll('[data-panel]')) {
      const active=String(b.dataset.panel===panel);
      b.setAttribute('aria-pressed',active);b.setAttribute('aria-expanded',active);
    }
    if (panel) {
      panelOpener=opener;
      $('panel').scrollTop=0;
      if(state)drawPanel();
      $('closePanel').focus({preventScroll:true});
    } else {
      panelOpener?.focus({preventScroll:true});
      panelOpener=null;
    }
    layout();
  }
  function drawPanel() {
    if(!panel)return;
    const values={permissions:[state.origin,state.active,state.permissions,state.grant,state.live],bookmarks:state.bookmarks,
      history:state.history,downloads:state.downloads,notes:[state.url,state.live,state.notes]};
    const signature=JSON.stringify([panel,values[panel],state.english]);if(signature===panelKey)return;
    panelKey=signature;
    $('panelTitle').textContent=document.querySelector('[data-panel="'+panel+'"] span').textContent;
    const container=$('panelBody'), focused=container.contains(document.activeElement) && document.activeElement.id;
    container.replaceChildren();
    const empty=()=>container.append(node('p',locale('暂无记录。','No entries yet.')));
    function option(section,id,text,checked,enabled,change) {
      const label=node('label',null,'option'),box=node('input');box.type='checkbox';box.id=id;box.checked=checked;box.disabled=!enabled;
      box.onchange=async()=>{box.disabled=true;await change(box.checked);panelKey='';drawPanel();};
      label.append(box,node('span',text));section.append(label);
    }
    if(panel==='permissions') {
      const {origin,active,grant,live,temporary}=state;
      const site=node('section',null,'permission-block');
      site.append(node('h3',locale('站点权限','Site permissions')),node('small',origin||locale('请先打开网页。','Open a web page first.'),'permission-origin'));
      for(const [key,zh,en] of [['clipboard-sanitized-write','写入剪贴板','Write to clipboard'],['geolocation','地理位置','Location'],['notifications','站点通知','Site notifications']]) {
        option(site,'site-'+key,locale(zh,en),state.permissions.includes(key),live,
          allow=>act('permission',{permission:key,allow,origin}));
      }
      const tools=node('section',null,'permission-block');
      const stateLabel=node('div',grant ? locale('本标签已授权','This tab has access') : locale('本标签未授权','This tab has no access'),'permission-state');
      stateLabel.dataset.granted=String(grant);
      tools.append(node('h3',locale('此对话的网页工具','Web tool for this chat')),stateLabel);
      option(tools,'toolGrant',locale('允许智能体读取和定位本页文字','Allow agent to read and find text on this tab'),grant,live && !temporary,
        allow=>act('grant',{allow,tabId:active,origin}));
      tools.append(node('p',temporary ? locale('临时浏览无法授权标签工具。','Tab tools are unavailable in temporary browsing.') :
        locale('只对当前对话和标签有效。切换标签、离开页面或撤销开关即结束授权。','Access applies to this conversation and tab. It ends when you switch tabs, leave the page or revoke it.')));
      container.append(site,tools);
    } else if(panel==='notes') {
      const note=node('textarea');note.id='noteText';note.maxLength=2000;note.placeholder=locale('写一条批注，可先在网页内选择文字','Write a note, optionally selecting some text on the page');
      note.setAttribute('aria-label',locale('网页批注','Page note'));note.value=drafts.get(state.url)||'';
      note.oninput=()=>drafts.set(state.url,note.value);
      const save=button(locale('保存批注','Save note'),async()=>{
        const url=state.url;
        try {await api.act({type:'note',body:note.value});drafts.delete(url);note.value='';panelKey='';drawPanel();}
        catch(e){status(e.message);}
      });
      save.id='saveNote';save.className='add';save.disabled=!state.live;container.append(note,save);
      for(const n of state.notes) {
        const row=node('div',null,'row'),article=node('article');
        const link=button(n.title||n.url,()=>act('navigate',{url:n.url}));link.title=n.url;
        article.append(link);if(n.excerpt)article.append(node('blockquote',n.excerpt));article.append(node('p',n.body));
        if(!state.temporary)article.append(button(locale('引用这条批注','Cite this note'),
          ()=>act('referenceNote',{id:n.id},locale('已加入对话草稿。','Added to the conversation draft.'))));
        row.append(article,button(locale('删除','Delete'),()=>act('removeNote',{id:n.id})));container.append(row);
      }
    } else if(panel==='downloads') {
      if(!state.downloads.length)empty();
      for(const d of state.downloads) {
        const row=node('div',null,'row'),desc=node('article');desc.append(node('strong',d.name));
        const flags={completed:locale('已完成','Completed'),progressing:locale('下载中','Downloading'),cancelled:locale('已取消','Cancelled'),interrupted:locale('已中断','Interrupted')};
        desc.append(node('p',flags[d.state]||d.state));row.append(desc);
        if(d.state==='completed')row.append(button(locale('定位','Show in folder'),()=>act('reveal',{id:d.id})));
        if(d.state==='progressing')row.append(button(locale('取消','Cancel'),()=>act('cancelDownload',{id:d.id})));
        if(['cancelled','interrupted'].includes(d.state))row.append(button(locale('重新下载','Retry download'),()=>act('retryDownload',{id:d.id})));
        container.append(row);
      }
    } else {
      const items=state[panel];
      if(!items.length)empty();
      if(panel==='history' && items.length)container.append(button(locale('清空历史','Clear history'),()=>act('clearHistory')));
      for(const item of items) {
        const row=node('div',null,'row'),open=button(item.title||item.url,()=>act('navigate',{url:item.url}));
        open.append(node('small',item.url));row.append(open);
        if(panel==='bookmarks')row.append(button(locale('移除','Remove'),()=>act('removeBookmark',{url:item.url})));
        container.append(row);
      }
    }
    if(focused)$(focused)?.focus({preventScroll:true});
  }
  function render(next,error) {
    const languageChanged=state?.english!==next.english;
    state=next;
    appearance();
    if (languageChanged) {
      document.documentElement.lang=locale('zh-CN','en');
      for(const {el,text,title,label} of translations) {
        if(el.dataset.en)el.textContent=locale(text,el.dataset.en);
        if(el.dataset.title)el.title=locale(title,el.dataset.title);
        if(el.dataset.label)el.setAttribute('aria-label',locale(label,el.dataset.label));
      }
      $('address').placeholder=locale('输入网页地址','Enter a web address');
      document.title=locale('CogniX · 网页浏览器','CogniX · Browser');
    }
    const key=JSON.stringify([state.tabs,state.active,state.english]);
    if(key!==tabKey){
      const tabs=$('tabs'), focus=tabs.contains(document.activeElement) ? document.activeElement.dataset : null;
      const scroll=tabs.scrollLeft;
      tabKey=key;tabs.replaceChildren();
      for(const t of state.tabs){
        const holder=node('div',null,'tab'+(t.id===state.active?' current':''));
        const title=((t.failed || t.loading) && t.url ? new URL(t.url).host : t.title) || t.url || locale('新标签','New tab');
        const b=button('',()=>act('select',{id:t.id}));
        const icon=node('i');icon.append(CognixIcon(t.failed ? 'alert' : t.loading ? 'refresh' : 'globe'));
        b.append(icon,node('span',title));b.dataset.tabRole='select';b.dataset.tabId=t.id;
        b.setAttribute('aria-current',t.id===state.active?'page':'false');b.title=t.url||title;
        const close=button('',()=>act('close',{id:t.id}));close.className='icon-control';
        close.append(CognixIcon('x'));close.dataset.tabRole='close';close.dataset.tabId=t.id;
        close.setAttribute('aria-label',locale('关闭标签 ','Close tab ')+title);
        holder.append(b,close);tabs.append(holder);
      }
      tabs.scrollLeft=scroll;
      const current=tabs.querySelector('[aria-current=page]');
      if(lastTab!==state.active)current?.scrollIntoView({block:'nearest',inline:'nearest'});
      if(focus) ([...tabs.querySelectorAll('button')].find(el=>el.dataset.tabId===focus.tabId && el.dataset.tabRole===focus.tabRole)||current)?.focus({preventScroll:true});
    }
    if(lastTab!==state.active || lastURL!==state.url){
      $('address').value=state.url;lastTab=state.active;lastURL=state.url;
    }
    $('private').hidden=!state.temporary;$('back').disabled=!state.back;$('forward').disabled=!state.forward;
    $('reload').disabled=!state.url || state.loading;$('bookmark').disabled=!state.live;
    $('bookmark').setAttribute('aria-pressed',String(state.bookmarked));
    document.querySelector('[data-panel=permissions]').dataset.granted=String(state.grant);
    $('copy').disabled=!state.live;
    for(const id of ['referencePage','referenceSelection']) {
      $(id).disabled=!state.live || state.temporary;
      $(id).title=state.temporary?locale('临时浏览中可复制选文','Selection can be copied while browsing temporarily'):'';
    }
    $('newPage').hidden=!!state.url;
    $('loadingPage').hidden=!state.loading || !state.url;
    $('progressLine').hidden=$('loadingPage').hidden;
    $('pageSurface').setAttribute('aria-busy',String(state.loading));
    $('loadingAddress').textContent=state.origin;
    $('errorPage').hidden=!state.failed;
    $('errorAddress').textContent=state.url;
    $('errorDetail').textContent=state.failed;
    const pageState=state.failed ? 'error' : state.loading ? 'loading' : state.live ? 'loaded' : '';
    if (pageState!==lastPageState) {
      lastPageState=pageState;
      const announcements={error:locale('网页加载失败','Could not load page'),loading:locale('正在加载网页','Loading page'),loaded:locale('网页已加载','Page loaded')};
      $('pageAnnouncement').textContent=announcements[pageState] || '';
    }
    if(error)status(error,true);
    drawPanel();layout();
  }
  $('addressForm').onsubmit=e=>{
    e.preventDefault();let url=$('address').value.trim();
    status('');
    if(url && !/^[a-z][a-z\d+.-]*:/i.test(url))url='https://'+url;
    void act('navigate',{url});
  };
  for(const id of ['back','forward','reload','bookmark'])$(id).onclick=()=>act(id);
  $('copy').onclick=()=>act('copy',{},locale('已复制。','Copied.'));
  $('newTab').onclick=async()=>{await act('new');$('address').focus();};
  for(const [id,kind] of [['referencePage','page'],['referenceSelection','selection']])
    $(id).onclick=()=>act('reference',{kind},locale('已加入对话草稿。','Added to the conversation draft.'));
  const focusAddress=()=>$('address').select();
  $('focusAddress').onclick=focusAddress;
  $('retryPage').onclick=async()=>{await act('reload');$('address').focus({preventScroll:true});};
  for(const b of document.querySelectorAll('[data-panel]')) {
    b.setAttribute('aria-expanded','false');b.setAttribute('aria-pressed','false');
    b.onclick=()=>showPanel(b.dataset.panel,b);
  }
  $('closePanel').onclick=()=>showPanel('');
  $('tabs').addEventListener('keydown',e=>{
    const item=e.target.closest('[data-tab-id]');
    if(!item || !['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    const tabs=[...$('tabs').querySelectorAll('[data-tab-role=select]')];
    const index=tabs.findIndex(tab=>tab.dataset.tabId===item.dataset.tabId);
    const next=e.key==='Home' ? 0 : e.key==='End' ? tabs.length-1 :
      (index+(e.key==='ArrowRight' ? 1 : -1)+tabs.length)%tabs.length;
    e.preventDefault();tabs[next]?.focus();
  });
  window.addEventListener('resize',layout);
  new ResizeObserver(layout).observe($('chrome'));
  document.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='l'){e.preventDefault();focusAddress();}
    if(e.key==='Escape' && panel){e.preventDefault();showPanel('');}
  });
  api.onAddressFocus(focusAddress);
  api.onState(render);api.act({type:'info'}).then(render).catch(e=>status(e.message,true));
})();

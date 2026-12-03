'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const api = window.browserControls;
  let state, panel='', tabKey='', panelKey='', statusTimer, lastLayout='', lastURL='', lastTab='';
  const drafts=new Map();
  const locale=(zh,en)=>state?.english ? en : zh;
  const node=(tag,text,cls)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;return el;};
  function button(text,action) {
    const b=node('button',text);b.type='button';b.onclick=action;return b;
  }
  function status(message) {
    clearTimeout(statusTimer);$('status').textContent=message||'';$('status').hidden=!message;
    if (message) statusTimer=setTimeout(()=>status(''),5000);
  }
  async function act(type,props={},message) {
    try {
      const result=await api.act({type,...props});
      if(message)status(message);
      return result;
    } catch(e) {status((e.message||String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/,''));}
  }
  function layout() {
    const top=$('chrome').offsetHeight,side=panel ? $('panel').offsetWidth : 0,key=top+','+side;
    $('panel').style.top=top+'px';
    if(key!==lastLayout){lastLayout=key;void act('layout',{top,side});}
  }
  function showPanel(name) {
    panel=panel===name ? '' : name;
    $('panel').hidden=!panel;panelKey='';
    for(const b of document.querySelectorAll('[data-panel]'))b.setAttribute('aria-pressed',String(b.dataset.panel===panel));
    if(state)drawPanel();layout();
  }
  function drawPanel() {
    if(!panel)return;
    const values={permissions:[state.origin,state.active,state.permissions,state.grant,state.live],bookmarks:state.bookmarks,
      history:state.history,downloads:state.downloads,notes:[state.url,state.live,state.notes]};
    const signature=JSON.stringify([panel,values[panel],state.english]);if(signature===panelKey)return;
    panelKey=signature;
    $('panelTitle').textContent=document.querySelector('[data-panel="'+panel+'"]').textContent;
    const container=$('panelBody');container.replaceChildren();
    const empty=()=>container.append(node('p',locale('暂无记录。','No entries yet.')));
    function option(id,text,checked,enabled,change) {
      const label=node('label',null,'option'),box=node('input');box.type='checkbox';box.id=id;box.checked=checked;box.disabled=!enabled;
      box.onchange=async()=>{box.disabled=true;await change(box.checked);panelKey='';drawPanel();};
      label.append(box,node('span',text));container.append(label);
    }
    if(panel==='permissions') {
      container.append(node('h3',locale('站点权限','Site permissions')),node('small',state.origin||locale('请先打开网页。','Open a web page first.')));
      for(const [key,zh,en] of [['clipboard-sanitized-write','写入剪贴板','Write to clipboard'],['geolocation','地理位置','Location'],['notifications','站点通知','Site notifications']]) {
        option('site-'+key,locale(zh,en),state.permissions.includes(key),state.live,
          allow=>act('permission',{permission:key,allow,origin:state.origin}));
      }
      container.append(node('h3',locale('此对话的网页工具','Web tool for this chat')));
      option('toolGrant',locale('允许智能体读取和定位本页文字','Allow agent to read and find text on this tab'),state.grant,state.live && !state.temporary,
        allow=>act('grant',{allow,tabId:state.active,origin:state.origin}));
      container.append(node('p',locale('工具可读取选文或可见正文，也可在本页定位文字。切换标签、离开此页或关闭授权后立即失效。','Tools can read the selection or visible page and highlight matching text. Switching tabs, leaving the page or revoking access ends the grant.')));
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
  }
  function render(next,error) {
    state=next;
    document.documentElement.lang=state.english?'en':'zh-CN';
    if(state.english) {
      for(const el of document.querySelectorAll('[data-en]'))el.textContent=el.dataset.en;
      for(const el of document.querySelectorAll('[data-title]'))el.title=el.dataset.title;
      $('address').placeholder='Enter a web address';$('address').setAttribute('aria-label','Web address');
      $('tabs').setAttribute('aria-label','Tabs');document.title='CogniX · Browser';
    }
    const key=JSON.stringify([state.tabs,state.active,state.english]);
    if(key!==tabKey){
      tabKey=key;$('tabs').replaceChildren();
      for(const t of state.tabs){
        const holder=node('div',null,'tab'+(t.id===state.active?' current':''));
        const title=t.title||t.url||locale('新标签','New tab');
        const b=button(title,()=>act('select',{id:t.id}));
        b.setAttribute('aria-current',t.id===state.active?'page':'false');b.title=t.url||title;
        const close=button('×',()=>act('close',{id:t.id}));close.setAttribute('aria-label',locale('关闭标签 ','Close tab ')+title);
        holder.append(b,close);$('tabs').append(holder);
      }
    }
    if(lastTab!==state.active || lastURL!==state.url){
      $('address').value=state.url;lastTab=state.active;lastURL=state.url;
    }
    $('private').hidden=!state.temporary;$('back').disabled=!state.back;$('forward').disabled=!state.forward;
    $('reload').disabled=!state.url;$('bookmark').disabled=!state.live;$('bookmark').textContent=state.bookmarked?'★':'☆';
    $('copy').disabled=!state.live;
    for(const id of ['referencePage','referenceSelection']) {
      $(id).disabled=!state.live || state.temporary;
      $(id).title=state.temporary?locale('临时浏览中可复制选文','Selection can be copied while browsing temporarily'):'';
    }
    $('newPage').hidden=!!state.url;
    if(error)status(error);
    else if(state.failed)status(locale('加载失败，可重新加载。 ','Page failed to load. Try reloading. ')+state.failed);
    drawPanel();layout();
  }
  $('addressForm').onsubmit=e=>{
    e.preventDefault();let url=$('address').value.trim();
    if(url && !/^[a-z][a-z\d+.-]*:/i.test(url))url='https://'+url;
    void act('navigate',{url});
  };
  for(const id of ['back','forward','reload','bookmark'])$(id).onclick=()=>act(id);
  $('copy').onclick=()=>act('copy',{},locale('已复制。','Copied.'));
  $('newTab').onclick=async()=>{await act('new');$('address').focus();};
  for(const [id,kind] of [['referencePage','page'],['referenceSelection','selection']])
    $(id).onclick=()=>act('reference',{kind},locale('已加入对话草稿。','Added to the conversation draft.'));
  for(const b of document.querySelectorAll('[data-panel]'))b.onclick=()=>showPanel(b.dataset.panel);
  $('closePanel').onclick=()=>showPanel('');
  window.addEventListener('resize',layout);
  new ResizeObserver(layout).observe($('chrome'));
  document.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='l'){e.preventDefault();$('address').select();}
    if(e.key==='Escape' && panel)showPanel('');
  });
  api.onState(render);api.act({type:'info'}).then(render).catch(e=>status(e.message));
})();

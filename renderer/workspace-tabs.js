'use strict';

// One strip per conversation. Moving a tab never moves its panel, which
// would reset embedded viewers, scroll offsets and text selection.
window.CognixWorkspaceTabs = (() => {
  const definitions = {
    summary:['list','摘要','Summary'],files:['folder','文件','Files'],git:['branch','Git','Git'],
    review:['list','轮次审阅','Run review'],terminal:['terminal','终端','Terminal'],
    outputs:['file','成果','Outputs'],threads:['layers','线程','Threads']
  };
  let serial = 0;
  function create({select,close}) {
    const items = new Map();
    let current,dragging;
    const host = document.querySelector('#workspaceDialog .workbench-tabs');
    const order = () => [...items.keys()];
    function move(from,to) {
      const keys=order(), i=keys.indexOf(from), j=keys.indexOf(to);
      if (i<1 || j<1 || i===j) return;
      const {row,control}=items.get(from);
      const target=items.get(to).row;
      if (i<j) target.after(row); else target.before(row);
      keys.splice(i,1);keys.splice(j,0,from);
      for (const key of keys) {
        const entry=items.get(key);items.delete(key);items.set(key,entry);
      }
      control.focus({preventScroll:true});
      control.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    function label(key,item) {
      const spec=definitions[key];
      const name=spec ? uiText(spec[1],spec[2]) : item.title;
      item.caption.textContent=name;
      item.control.title=item.description || name;
      if (item.remove) {
        item.remove.title=uiText('关闭标签 {name}','Close tab {name}',{name});
        item.remove.setAttribute('aria-label',item.remove.title);
      }
    }
    function add(key,{title,description,icon='file'}={}) {
      if (items.has(key)) return items.get(key);
      const spec=definitions[key];
      const id=spec ? key : 'resource'+(++serial);
      const row=element('div','wb-tab');
      row.setAttribute('role','presentation');
      const control=button('',key.startsWith('file:') ? 'wb-file-tab' : '',()=>select(key));
      control.dataset.workspaceTab=key;
      control.id='wbTab'+id[0].toUpperCase()+id.slice(1);
      control.setAttribute('role','tab');
      control.setAttribute('aria-controls','wbPanel-'+id);
      const caption=element('span');
      control.append(CognixIcon(spec?.[0] || icon),caption);
      row.append(control);
      const item={row,control,caption,title,description};
      if (key!=='summary') {
        const remove=iconButton('x','','wb-tab-close',()=>close(key));
        remove.tabIndex=-1;item.remove=remove;row.append(remove);
        row.draggable=true;
        row.ondragstart=e=>{
          dragging=key;e.dataTransfer.effectAllowed='move';
          e.dataTransfer.setData('application/x-cognix-pane',id);
        };
        row.ondragover=e=>{
          if (!dragging) return;
          e.preventDefault();e.dataTransfer.dropEffect='move';
        };
        row.ondrop=e=>{
          if (!dragging) return;
          e.stopPropagation();e.preventDefault();move(dragging,key);dragging=null;
        };
        row.ondragend=()=>{dragging=null;};
        row.onauxclick=e=>{if (e.button===1) {e.preventDefault();close(key);}};
      }
      control.onkeydown=e=>{
        if (e.key==='Delete' && key!=='summary') {e.preventDefault();close(key);return;}
        const keys=order(),i=keys.indexOf(key),n=keys.length;
        const offsets={ArrowLeft:-1,ArrowRight:1};
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && Object.hasOwn(offsets,e.key)) {
          e.preventDefault();move(key,keys[i+offsets[e.key]]);return;
        }
        const destination={Home:0,End:n-1,ArrowLeft:(i+n-1)%n,ArrowRight:(i+1)%n};
        if (!Object.hasOwn(destination,e.key)) return;
        e.preventDefault();select(keys[destination[e.key]]);
      };
      label(key,item);items.set(key,item);host.append(row);
      return item;
    }
    function activate(key) {
      current=key;
      for (const [id,{control,row}] of items) {
        control.setAttribute('aria-selected',String(id===key));
        control.tabIndex=id===key ? 0 : -1;
        row.classList.toggle('chosen',id===key);
      }
      items.get(key)?.row.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    function drop(key) {
      if (key==='summary' || !items.has(key)) return current;
      const index=order().indexOf(key);
      items.get(key).row.remove();items.delete(key);
      return current===key ? order()[index] || order()[index-1] : current;
    }
    function menu(anchor,open,refresh) {
      const entries=Object.entries(definitions).slice(1).map(([id,[icon,zh,en]])=>({
        id:'wbTool-'+id,icon,label:uiText(zh,en),action:()=>open(id)
      }));
      if (window.cognix?.browser)
        entries.push({id:'openBrowser',icon:'globe',label:uiText('网页浏览器','Web browser'),
          action:()=>CognixResearch.openBrowser(selected()).catch(error=>notice(error.message))});
      entries.push({separator:true},{id:'workbenchRefresh',icon:'refresh',label:uiText('刷新当前视图','Refresh view'),action:refresh});
      if (host.scrollWidth>host.clientWidth) entries.push({
        label:uiText('已打开的标签','Open tabs'),icon:'layers',
        children:[...items].map(([key,item])=>({label:item.description || item.caption.textContent,checked:key===current,action:()=>select(key)}))
      });
      CognixSurfaces.open(anchor,anchor.title,entries);
    }
    add('summary');
    return {add,activate,drop,menu,control:key=>items.get(key)?.control,
      detach:()=>host.replaceChildren(),attach:()=>host.replaceChildren(...[...items.values()].map(item=>item.row)),
      translate:()=>{for (const [key,item] of items) label(key,item);}};
  }
  return {create};
})();

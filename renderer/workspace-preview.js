'use strict';

window.CognixWorkspacePreview = (() => {
  // Bounded lightweight token colouring. Never insert source as HTML.
  function highlight(text,format) {
    const node=element('code');
    if (!/^(js|[cm]js|jsx|ts|tsx|json|py|rs|go|java|c|cpp|css|sh|ps1)$/.test(format) || text.length>1200) {
      node.textContent=text;return node;
    }
    const pattern=/(\/\/.*|#.*)|("[^"\n]*"|'[^'\n]*')|\b(?:import|from|export|function|def|fn|const|let|var|return|await|async|if|else|in|for|true|false|null|class|new|try|catch|throw|pub|use|match|struct)\b/g;
    let offset=0;
    for (const m of text.matchAll(pattern)) {
      node.append(text.slice(offset,m.index),element('span',m[1] ? 'wb-comment' : m[2] ? 'wb-string' : 'wb-keyword',m[0]));
      offset=m.index+m[0].length;
    }
    node.append(text.slice(offset));return node;
  }

  function imageView(file,tools) {
    const sheet=element('div','wb-image-view');
    const image=element('img');
    image.alt=file.name;image.src=file.dataUrl;
    let scale=100;
    function zoom(delta) {
      scale=delta ? Math.max(25,Math.min(400,scale+delta)) : 100;
      image.style.width=scale+'%';
      reset.textContent=scale+'%';
    }
    const reset=button('100%','dialog-btn',()=>zoom(0));
    reset.title=uiText('适应宽度','Fit width');
    const minus=button('−','dialog-btn',()=>zoom(-25)),plus=button('+','dialog-btn',()=>zoom(25));
    minus.setAttribute('aria-label',uiText('缩小','Zoom out'));plus.setAttribute('aria-label',uiText('放大','Zoom in'));
    tools.append(minus,reset,plus);sheet.append(image);return sheet;
  }

  function create(preview,{path,origin,context,state,active,signal,fileError,directory,back,openDirectory,diff}) {
    const files=op=>window.cognix.workbench.files(context,op);
    const feedback=element('span','wb-muted');
    feedback.setAttribute('role','status');
    let current=1,revision=0,source=false,locate;
    const returnButton=iconButton('arrow-up',uiText('返回原消息','Return to message'),'icon-btn answer-preview-return',()=>back(origin));
    function setOrigin(value) {origin=value;returnButton.hidden=!origin;}
    setOrigin(origin);

    function external(directory) {
      const editors = element('div','wb-editor');
      if (!directory.editors?.length) {editors.append(element('span','wb-muted',uiText('未检测到外部编辑器。')));return editors;}
      const pick = element('select');pick.setAttribute('aria-label',uiText('外部编辑器'));
      for (const option of directory.editors) pick.add(new Option(option.name,option.id));
      if (directory.editors.some(item => item.id === state.editor)) pick.value=state.editor;
      pick.onchange=() => {state.editor=pick.value;};
      const launch = button(uiText('在编辑器打开'),'dialog-btn',async () => {
        launch.disabled=true;
        try {
          await files({type:'editor',path,line:current,editor:pick.value});
          if (!signal.aborted) feedback.textContent=uiText('已交给编辑器。','Opened in editor.');
        } catch (error) {if (!signal.aborted) feedback.textContent=fileError(error);}
        finally {launch.disabled=false;}
      });
      editors.append(pick,launch);return editors;
    }

    function codeView(file) {
      const jump=element('form','wb-line-form');
      const input=element('input');input.type='number';input.value=String(current);input.min='1';input.max=String(file.total);
      input.setAttribute('aria-label',uiText('行号'));
      const go=element('button','dialog-btn',uiText('跳到行'));go.type='submit';
      jump.onsubmit=event=>{event.preventDefault();if(jump.reportValidity()) void read(Number(input.value));};
      jump.append(input,element('span','wb-muted',uiText('/ {n} 行','/ {n} lines',{n:file.total})),go);
      preview.querySelector('.wb-editor').prepend(jump);
      const code=element('div','wb-code');code.tabIndex=0;code.setAttribute('aria-label',path);
      let activeRow;
      file.lines.forEach((text,index) => {
        const n=file.first+index;
        const row=element('div','wb-code-line');row.dataset.line=n;
        const number=button(String(n),'wb-line-num',() => {
          code.querySelector('[aria-current=location]')?.removeAttribute('aria-current');
          row.setAttribute('aria-current','location');current=n;input.value=String(n);
        });
        number.tabIndex=-1;
        number.title=uiText('选中第 {line} 行','Select line {line}',{line:n});
        row.append(number,highlight(text,file.format));
        if (n === current) {row.setAttribute('aria-current','location');activeRow=row;}
        code.append(row);
      });
      const paging=element('div','wb-paging');
      const end=file.first+file.lines.length-1;
      if (file.first>1) paging.append(button(uiText('上一页'),'wb-link',()=>read(file.first-1)));
      paging.append(element('span','wb-muted',uiText('第 {from}–{to} 行','Lines {from}–{to}',{from:file.first,to:end})));
      if (end<file.total) paging.append(button(uiText('下一页'),'wb-link',()=>read(end+1)));
      locate=()=>{
        if (!active()) return;
        if (activeRow) code.scrollTop=Math.max(0,activeRow.offsetTop-code.clientHeight/2);
        code.focus({preventScroll:true});locate=null;
      };
      preview.append(code,paging);
      locate();
    }

    function render(file,info) {
      const controls=element('div','wb-preview-actions');
      const tools=element('div','wb-editor');
      const more=element('details','wb-file-more');
      const toggle=element('summary','icon-btn');
      toggle.title=uiText('文件操作','File actions');toggle.setAttribute('aria-label',toggle.title);toggle.append(CognixIcon('more'));
      const panel=element('div','wb-file-options');
      const diffButton=button(uiText('在 Git 查看差异','Show Git diff'),'dialog-btn',()=>diff(current));
      panel.append(element('span','wb-muted',path),diffButton,external(info),feedback,
        element('p','wb-disk-note',uiText('磁盘快照 · 编辑器中未保存的内容会在保存并刷新后显示。',
          'Disk snapshot · Save in your editor, then refresh to see changes.')));
      more.append(toggle,panel);
      more.addEventListener('keydown',event=>{
        if (event.key==='Escape' && more.open) {
          event.preventDefault();more.open=false;toggle.focus();
        }
      });
      more.onfocusout=event=>{if (event.relatedTarget && !more.contains(event.relatedTarget)) more.open=false;};
      controls.append(returnButton,tools,more);
      const rich=file.kind==='text' && file.text!==undefined && file.lines;
      if (rich) {
        const swap=button(source ? uiText('预览','Preview') : uiText('源码','Source'),'dialog-btn',()=>{
          source=!source;render(file,info);
        });
        tools.append(swap);
      }
      preview.replaceChildren(controls);
      if (file.kind==='image') preview.append(imageView(file,tools));
      else if (file.kind==='office') preview.append(CognixOfficePreview.render(file.office));
      else if (rich && !source) {
        const sheet=element('div','wb-reading');
        sheet.tabIndex=0;
        sheet.append(['html','htm'].includes(file.format) ? CognixSitePreview.render(file.text) : CognixMarkdown.render(file.text));
        preview.append(sheet);
      } else if (file.lines) codeView(file);
      else preview.append(element('pre','wb-reading',file.text || ''));
    }

    async function read(line) {
      const ticket=++revision;
      if (line!==undefined) source=true;
      const top=preview.querySelector('.wb-reading,.wb-code')?.scrollTop;
      locate=null;
      preview.replaceChildren(returnButton,element('p','wb-muted',uiText('正在读取文件…')));
      try {
        const [file,info]=await Promise.all([files({type:'preview',path,line:line ?? current}),directory()]);
        if (ticket!==revision || signal.aborted) return;
        if (file.kind==='directory') return openDirectory();
        current=file.line || 1;
        render(file,info);
        const sheet=preview.querySelector('.wb-reading,.wb-code');
        if (line===undefined && sheet && top!=null) sheet.scrollTop=top;
      } catch (error) {
        if (ticket!==revision || signal.aborted) return;
        const message=element('p','wb-muted',fileError(error));message.setAttribute('role','status');
        preview.replaceChildren(returnButton,message);
        if (/文件超过文本预览上限|文件编码无法预览|二进制文件没有文本预览/.test(message.textContent)) {
          const info=await directory();
          if (ticket===revision && !signal.aborted) preview.append(external(info),feedback);
        }
      }
    }
    return {read,setOrigin,getOrigin:()=>origin,onVisibilityChange:visible=>{if (visible) locate?.();}};
  }

  return {create};
})();

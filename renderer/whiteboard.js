'use strict';

window.CognixWhiteboard = Object.freeze({open(projectId) {
  if (document.querySelector('#whiteboardDialog')) return;
  const opener = document.activeElement;
  const dialog = element('dialog','project-editor board-dialog');
  dialog.id = 'whiteboardDialog';
  dialog.setAttribute('aria-labelledby','boardTitle');
  const header = element('div','modal-head');
  const title = element('h2','',uiText('项目白板','Project whiteboard'));
  title.id = 'boardTitle';
  const body = element('div','project-body'), tools = element('div','board-tools');
  const status = element('p','project-feedback',uiText('正在读取白板…','Loading whiteboard…'));
  status.setAttribute('role','status');
  const close = button(uiText('关闭','Close'),'dialog-btn',dismiss);
  header.append(title, close);
  const palette = element('select','project-select');
  palette.setAttribute('aria-label',uiText('画笔颜色','Pen color'));
  for (const [value,label] of [['ink',uiText('墨色','Ink')],['teal',uiText('青绿','Teal')],['coral',uiText('朱红','Coral')]]) palette.append(new Option(label,value));
  const undo = button(uiText('撤销','Undo'),'dialog-btn',() => {const mark=marks.pop(); if (mark) redoStack.push(mark); redraw();});
  const redo = button(uiText('重做','Redo'),'dialog-btn',() => {const mark=redoStack.pop(); if (mark) marks.push(mark); redraw();});
  tools.append(palette,undo,redo);
  const input = element('input','modal-input');
  input.maxLength=120; input.placeholder=uiText('输入便笺，点击画布选择位置','Write a note and click the canvas to place it'); input.setAttribute('aria-label',uiText('便笺文字','Note text'));
  const notes = element('form','board-notes');
  const add = element('button','dialog-btn',uiText('添加便笺','Add note')); add.type='submit';
  notes.append(input, add);
  const svgNS = 'http://www.w3.org/2000/svg';
  function shape(tag, attrs) {
    const el = document.createElementNS(svgNS,tag);
    for (const [key,value] of Object.entries(attrs)) el.setAttribute(key,value);
    return el;
  }
  const board = shape('svg',{viewBox:'0 0 1000 650',role:'img','aria-label':uiText('项目白板画布','Whiteboard canvas')});
  board.classList.add('board-canvas');
  const viewport = element('div','board-viewport');
  viewport.tabIndex = 0;
  viewport.setAttribute('role','region');
  viewport.setAttribute('aria-label',uiText('画布视图','Canvas view'));
  viewport.append(board);
  tools.append(CognixDocumentView.zoom(viewport,uiText('白板缩放','Whiteboard zoom')));
  const state = element('span','board-state');
  state.setAttribute('aria-live','polite');
  tools.append(state);
  const save = button(uiText('保存白板','Save whiteboard'),'dialog-btn primary',async () => {
    if (!ready || !dirty() || saving || stroke) return;
    saving=true; refresh();
    try {
      const result=await api.saveWhiteboard(projectId,{revision,marks});
      revision=result.revision; savedMarks=marks.slice(); status.textContent=uiText('白板已保存。','Whiteboard saved.');
    } catch (error) {status.textContent=error.message;}
    finally {saving=false; refresh();}
  });
  const actions = element('div','dialog-actions');
  const unsaved = element('div','document-discard');
  unsaved.hidden = true;
  const stay = button(uiText('继续编辑','Continue editing'),'dialog-btn',() => {
    unsaved.hidden = true;
    (priorFocus?.isConnected ? priorFocus : viewport).focus({preventScroll:true});
  });
  unsaved.append(element('span','',uiText('白板有未保存的内容。','The whiteboard has unsaved changes.')),stay,
    button(uiText('放弃修改并关闭','Discard changes and close'),'dialog-btn danger',() => dialog.close()));
  actions.append(save);
  body.append(tools,viewport,notes,status,unsaved,actions); dialog.append(header,body); document.body.append(dialog);
  let marks=[], savedMarks=[], redoStack=[], revision=0, ready=false, saving=false, stroke=null;
  let priorFocus;
  const dirty = () => marks.length !== savedMarks.length || marks.some((mark,i) => mark !== savedMarks[i]);
  function dismiss() {
    if (saving) return;
    if (!dirty() && !input.value.trim()) {dialog.close(); return;}
    priorFocus = document.activeElement;
    unsaved.hidden = false;
    stay.focus();
  }
  function refresh() {
    undo.disabled=!ready || saving || !!stroke || !marks.length;
    redo.disabled=!ready || saving || !!stroke || !redoStack.length;
    palette.disabled=input.disabled=add.disabled=!ready || saving;
    save.disabled=!ready || saving || !!stroke || !dirty();
    close.disabled=saving;
    const pending = Boolean(dirty() || input.value.trim());
    if (!pending) unsaved.hidden = true;
    state.dataset.dirty = String(pending);
    state.textContent = pending ? uiText('有未保存的修改','Unsaved changes') : '';
    board.setAttribute('aria-label',uiText('项目白板画布，共 '+marks.length+' 项','Whiteboard canvas, '+marks.length+' items'));
  }
  function draw(mark) {
    if (mark.type === 'note') {
      const note=shape('text',{x:mark.x,y:mark.y,class:'board-color-'+mark.color});
      const letters=Array.from(mark.text);
      for (let i=0;i<letters.length;i+=32) {
        const line=shape('tspan',{x:mark.x,dy:i ? 25 : 0});
        line.textContent=letters.slice(i,i+32).join(''); note.append(line);
      }
      board.append(note); return note;
    }
    const path=shape('path',{class:'board-pen board-color-'+mark.color,d:pathData(mark.points)});
    board.append(path); return path;
  }
  function pathData(points) {
    const first=points[0];
    return 'M'+first.join(' ')+'l0.01 0 '+points.slice(1).map(point=>'L'+point.join(' ')).join(' ');
  }
  function redraw() {board.replaceChildren(); marks.forEach(draw); refresh();}
  function changed() {redoStack=[]; unsaved.hidden=true; status.textContent=''; refresh();}
  function placeNote(x,y) {
    const text=input.value.trim();
    if (!ready || saving || !text) return;
    if (marks.length>=400) {status.textContent=uiText('白板已达到 400 项。','The whiteboard has reached its 400-item limit.'); return;}
    const n=marks.filter(mark=>mark.type==='note').length;
    const mark={type:'note',text,color:palette.value,x:x ?? 36,y:y ?? 45+(n%5)*124};
    marks.push(mark); draw(mark); input.value=''; changed(); input.focus();
  }
  notes.onsubmit=event => {event.preventDefault(); placeNote();};
  input.oninput = refresh;
  viewport.onkeydown = event => {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    const action = key === 'z' ? (event.shiftKey ? redo : undo) : key === 'y' ? redo : null;
    if (action && !action.disabled) {event.preventDefault();action.click();}
  };
  function point(event) {
    const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(board.getScreenCTM().inverse());
    return [Math.round(Math.max(0,Math.min(1000,p.x))), Math.round(Math.max(0,Math.min(650,p.y)))];
  }
  board.onpointerdown=event => {
    if (!ready || saving || stroke || event.button!==0) return;
    if (input.value.trim()) {placeNote(...point(event)); return;}
    const pointLimit=40000-marks.reduce((n,mark)=>n+(mark.points?.length || 0),0);
    if (marks.length>=400 || pointLimit<1) {status.textContent=uiText('白板已满。','The whiteboard is full.'); return;}
    const mark={type:'stroke',color:palette.value,points:[point(event)]};
    stroke={id:event.pointerId,mark,element:draw(mark),pointLimit};
    board.setPointerCapture(event.pointerId); refresh();
  };
  board.onpointermove=event => {
    if (stroke?.id!==event.pointerId || stroke.mark.points.length>=stroke.pointLimit) return;
    const p=point(event), points=stroke.mark.points, previous=points.at(-1);
    if (Math.abs(previous[0]-p[0])+Math.abs(previous[1]-p[1])<3) return;
    points.push(p); stroke.element.setAttribute('d',pathData(points));
  };
  board.onpointerup=event => {
    if (stroke?.id!==event.pointerId) return;
    marks.push(stroke.mark); stroke=null; changed();
  };
  board.onlostpointercapture=() => {if (stroke) {stroke=null; redraw();}};
  dialog.addEventListener('cancel',event => {event.preventDefault(); dismiss();});
  dialog.addEventListener('close',() => {dialog.remove(); if (opener?.isConnected) opener.focus({preventScroll:true});},{once:true});
  dialog.showModal(); refresh();
  api.readWhiteboard(projectId).then(snapshot => {
    if (!dialog.open) return;
    marks=snapshot.marks; savedMarks=marks.slice(); revision=snapshot.revision; ready=true;
    redraw(); status.textContent=marks.length ? '' : uiText('在画布上拖动画笔，或添加文字便笺。','Drag on the canvas to draw or add a text note.');
  }).catch(error=>{status.textContent=error.message;});
}});

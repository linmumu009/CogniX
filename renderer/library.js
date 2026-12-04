'use strict';

(() => {
  const node = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  function button(label, className, click) {
    const el = node('button', className, label);
    el.type = 'button';
    el.addEventListener('click', click);
    return el;
  }
  const message = error => String(error?.message || error).replace(/^Error invoking remote method .*?: Error: /, '');

  function open({onUse, query = ''} = {}) {
    if (document.getElementById('libraryDialog')) return;
    const api = window.cognix;
    const dialog = node('dialog', 'library-dialog');
    dialog.id = 'libraryDialog';
    dialog.setAttribute('aria-labelledby', 'libraryHeading');
    const header = node('div', 'modal-head');
    const heading = node('h2', '', uiText('资料库'));
    heading.id = 'libraryHeading';
    const close = button('', 'icon-btn', () => dialog.close());
    close.setAttribute('aria-label', uiText('关闭资料库'));
    close.append(window.CognixIcon('x'));
    header.append(heading, close);

    const body = node('div', 'library-body');
    const search = node('input', 'modal-input');
    search.type = 'search';
    search.placeholder = uiText('搜索资料名称或文件夹');
    search.setAttribute('aria-label', search.placeholder);
    search.value = query;
    const field = node('div','collection-search'); field.append(window.CognixIcon('search'),search);
    const order = node('select','library-select');
    order.setAttribute('aria-label',uiText('排序资料','Sort library items'));
    order.append(new Option(uiText('最近添加','Recently added'),'recent'),new Option(uiText('名称 A–Z','Name A–Z'),'name'));
    const tools = node('div','collection-tools'); tools.append(field,order);
    const filters = node('div', 'library-filters');
    const scopeButtons = new Map();
    const scopes = node('div', 'library-scopes');
    scopes.setAttribute('role', 'group');
    scopes.setAttribute('aria-label', uiText('资料范围'));
    const folders = node('select', 'library-select');
    folders.setAttribute('aria-label', uiText('按文件夹筛选'));
    const newFolder = button(uiText('新建文件夹'), 'library-link', () => {
      createForm.hidden = !createForm.hidden;
      if (!createForm.hidden) folderName.focus();
    });
    const createForm = node('form', 'library-create');
    createForm.hidden = true;
    const folderName = node('input', 'modal-input');
    folderName.placeholder = uiText('文件夹名称');
    folderName.setAttribute('aria-label', uiText('新文件夹名称'));
    folderName.required = true;
    folderName.maxLength = 80;
    const create = node('button', 'dialog-btn primary', uiText('创建'));
    create.type = 'submit';
    createForm.append(folderName, create);
    const status = node('div', 'library-status');
    status.setAttribute('role', 'status');
    const path = node('nav','collection-path'); path.setAttribute('aria-label',uiText('当前位置','Current location'));
    const summary = node('p','collection-summary'); summary.setAttribute('role','status');
    const selection = node('div','library-selection'); selection.hidden = true;
    const selectedCount = node('span'); selectedCount.setAttribute('role','status');
    const selectAll = button(uiText('选择当前结果','Select visible'),'library-link',() => {
      for (const id of visibleIds) checked.add(id);
      render();
    });
    const clearSelection = button(uiText('取消选择','Clear selection'),'library-link',() => {checked.clear(); render();});
    const bulk = button('','dialog-btn',() => act(async () => {
      const operationScope = scope;
      const type = operationScope === 'trash' ? 'restore' : 'trash';
      const ids = [...checked];
      let completed = 0;
      try {
        for (const id of ids) {
          data = await api.libraryChange({type,id}); checked.delete(id); completed++;
        }
        status.textContent = uiText('已处理 '+completed+' 项资料。','Updated '+completed+' library items.');
      } finally {
        if (dialog.open) {
          const restoreFocus = scope === operationScope && selecting && document.activeElement === bulk;
          render();
          if (restoreFocus && bulk.disabled) selectMode.focus();
        }
      }
    }));
    selection.append(selectedCount,selectAll,clearSelection,bulk);
    const selectMode = button(uiText('多选','Select items'),'library-link',() => {
      selecting = !selecting; checked.clear(); render();
    });
    const list = node('div', 'library-list');
    list.setAttribute('role', 'list');
    list.setAttribute('aria-label', uiText('资料列表'));
    filters.append(scopes, folders, newFolder, selectMode);
    body.append(tools, filters, createForm, path, summary, selection, status, list);
    dialog.append(header, body);
    document.body.append(dialog);

    const studyTypes = new Map([
      [CognixFlashcardsModel.format,{kind:'flashcards',type:uiText('闪卡','Flashcards'),
        label:uiText('练习闪卡','Practice flashcards'),model:CognixFlashcardsModel,open:window.CognixFlashcards.fromLibrary}],
      [CognixQuizModel.format,{kind:'quiz',type:uiText('测验','Quiz'),
        label:uiText('继续测验','Continue quiz'),model:CognixQuizModel,open:window.CognixQuiz.fromLibrary}],
    ]);
    let data = {folders:[], items:[]}, scope = 'all', expanded = null, busy = false, selecting = false;
    let visibleIds = [];
    const checked = new Set();
    for (const [key, label] of [['all',uiText('全部')], ['favorites',uiText('收藏')], ['trash',uiText('回收站')]]) {
      const control = button(label, 'library-scope', () => { scope = key; expanded = null; checked.clear(); render(); });
      scopes.append(control);
      scopeButtons.set(key, control);
    }

    function fillFolders(select, current, filtering) {
      select.replaceChildren(new Option(filtering ? uiText('所有文件夹') : uiText('未归类'), ''));
      if (filtering) select.append(new Option(uiText('未归类'), 'unfiled'));
      for (const folder of data.folders) select.append(new Option(folder.name, folder.id));
      select.value = current || '';
    }

    function render() {
      const focusKey = document.activeElement?.dataset.libraryKey;
      for (const [key, control] of scopeButtons) control.setAttribute('aria-pressed', String(key === scope));
      fillFolders(folders, folders.value, true);
      list.replaceChildren();
      const names = new Map(data.folders.map(folder => [folder.id, folder.name]));
      const term = search.value.trim().toLocaleLowerCase();
      const items = data.items.filter(item => {
        const place = names.get(item.folderId) || uiText('未归类');
        return (scope === 'trash') === item.trashed && (scope !== 'favorites' || item.favorite)
          && (!folders.value || folders.value === (item.folderId || 'unfiled'))
          && (!term || item.name.toLocaleLowerCase().includes(term) || place.toLocaleLowerCase().includes(term));
      });
      if (order.value === 'name') items.sort((a,b) => a.name.localeCompare(b.name));
      visibleIds = items.map(item => item.id);
      const visible = new Set(visibleIds);
      for (const id of checked) if (!visible.has(id)) checked.delete(id);
      path.replaceChildren(window.CognixIcon(scope === 'trash' ? 'trash' : 'library'));
      const scopeName = scopeButtons.get(scope).textContent;
      if (folders.value) {
        path.append(button(scopeName,'library-link',() => {folders.value = ''; render(); folders.focus();}),window.CognixIcon('chevron-right'));
      }
      const location = node('span','',folders.value ? folders.selectedOptions[0].textContent : scopeName);
      location.setAttribute('aria-current','page'); path.append(location);
      summary.textContent = uiText(items.length+' 项资料',items.length+' library items');
      selectMode.setAttribute('aria-pressed',String(selecting));
      selection.hidden = !selecting;
      selectedCount.textContent = uiText('已选 '+checked.size+' 项',checked.size+' selected');
      selectAll.disabled = checked.size === items.length;
      clearSelection.disabled = bulk.disabled = !checked.size;
      bulk.textContent = scope === 'trash' ? uiText('恢复所选','Restore selected') : uiText('移入回收站（所选）','Move selected to trash');
      if (!items.length) {
        const empty = term || folders.value ? uiText('没有匹配的资料。') : scope === 'trash' ? uiText('回收站是空的。') :
          scope === 'favorites' ? uiText('还没有收藏的资料。') : uiText('可以保存附件、闪卡和测验。',
            'Save attachments, flashcards, and quizzes here.');
        const panel = node('div','collection-empty'); panel.append(node('p','',empty));
        if (term || folders.value) panel.append(button(uiText('清除筛选','Clear filters'),'dialog-btn',() => {
          search.value = ''; folders.value = ''; render(); search.focus();
        }));
        list.append(panel);
      }
      for (const item of items) list.append(rowFor(item, names.get(item.folderId) || uiText('未归类')));
      if (focusKey) {
        const next = Array.from(list.querySelectorAll('[data-library-key]')).find(el => el.dataset.libraryKey === focusKey);
        (next || search).focus({preventScroll:true});
      }
    }

    // A single pending action prevents duplicate submissions. The main process
    // returns the committed metadata after each mutation.
    async function act(work) {
      if (busy) return;
      busy = true;
      status.textContent = '';
      try { await work(); }
      catch (error) { status.textContent = message(error); }
      finally { busy = false; }
    }
    async function change(op) {
      data = await api.libraryChange(op);
      if (dialog.open) render();
    }
    function rowFor(item, place) {
      const row = node('div', 'library-item');
      row.setAttribute('role', 'listitem');
      row.dataset.itemId = item.id;
      row.dataset.selected = String(checked.has(item.id));
      const top = node('div', 'library-item-top');
      const action = (label, style, key, fn) => {
        const b = button(label, style, fn);
        b.dataset.libraryKey = item.id + '/' + key;
        return b;
      };
      const info = node('div', 'library-info');
      const study = item.kind === 'text' && studyTypes.get(item.format);
      const name = node('strong', '', study ? item.name.slice(0,-(item.format.length+1)) : item.name);
      info.append(name, node('small', '', [study?.type || item.format?.toUpperCase(), place].filter(Boolean).join(' · ')));
      if (selecting) {
        const check = node('input','library-check'); check.type = 'checkbox';
        check.checked = checked.has(item.id);
        check.setAttribute('aria-label',uiText('选择 '+item.name,'Select '+item.name));
        check.dataset.libraryKey = item.id+'/select';
        check.onchange = () => {if (check.checked) checked.add(item.id); else checked.delete(item.id); render();};
        top.append(check);
      }
      const icon = node('span','collection-item-icon'); icon.append(window.CognixIcon(item.trashed ? 'trash' : item.kind === 'image' ? 'image' : 'file'));
      top.append(icon,info);
      row.append(top);
      if (item.trashed) {
        top.append(action(uiText('恢复'), 'library-use', 'restore', () => act(() => change({type:'restore', id:item.id}))));
        const remove = action(uiText('彻底删除'), 'library-danger', 'purge', () => {
          remove.hidden = true;
          const confirmation = node('div', 'library-operations');
          const cancel = button(uiText('取消'), 'dialog-btn', () => { confirmation.remove(); remove.hidden = false; remove.focus(); });
          confirmation.append(node('span', '', uiText('彻底删除这份资料？')), cancel,
            button(uiText('确认删除'), 'dialog-btn danger', () => act(() => change({type:'purge', id:item.id}))));
          row.append(confirmation);
          cancel.focus();
        });
        top.append(remove);
        return row;
      }
      const star = action(item.favorite ? '★' : '☆', 'library-star', 'star',
        () => act(() => change({type:'favorite', id:item.id, value:!item.favorite})));
      star.title = item.favorite ? uiText('取消收藏') : uiText('收藏');
      star.setAttribute('aria-label', '收藏 ' + item.name);
      star.setAttribute('aria-pressed', String(item.favorite));
      top.append(star);
      if (study) top.append(action(study.label, 'library-use', 'practice', () => act(async () => {
        const data = await api.study.open(study.kind,item.id);
        if (dialog.open) study.open(data);
      })));
      if (onUse) top.append(action(uiText('引用'), 'library-use', 'use', () => act(async () => {
        const attachment = await api.libraryGet(item.id);
        if (!dialog.open) return;
        if (await onUse(attachment) === false) throw new Error(uiText('未能加入草稿，请检查附件限制。'));
        if (dialog.open) dialog.close();
      })));
      const more = action('', 'icon-btn', 'details', () => {
        expanded = expanded === item.id ? null : item.id;
        render();
      });
      more.title = '预览与整理 ' + item.name;
      more.setAttribute('aria-label', more.title);
      more.setAttribute('aria-expanded', String(expanded === item.id));
      more.append(window.CognixIcon('more'));
      top.append(more);
      if (expanded === item.id) {
        const preview = node('div', 'library-preview', uiText('正在读取预览…'));
        const operations = node('div', 'library-operations');
        const folder = node('select', 'library-select');
        folder.dataset.libraryKey = item.id + '/folder';
        folder.setAttribute('aria-label', '移动 ' + item.name + ' 到文件夹');
        fillFolders(folder, item.folderId, false);
        folder.onchange = () => act(async () => {
          try { await change({type:'move', id:item.id, folderId:folder.value || null}); }
          finally { if (folder.isConnected) folder.value = item.folderId || ''; }
        });
        const label = node('label', 'library-move', uiText('所属文件夹'));
        label.append(folder);
        operations.append(label, action(uiText('分享资料','Share library item'),'library-link','share',
          ()=>window.CognixCollaboration.share({kind:'material',id:item.id})), action(uiText('移入回收站'), 'library-danger', 'trash',
          () => act(() => change({type:'trash', id:item.id}))));
        row.append(preview, operations);
        api.libraryGet(item.id).then(attachment => {
          if (!preview.isConnected) return;
          if (attachment.kind === 'image') {
            const img = node('img'); img.src = attachment.dataUrl; img.alt = attachment.name;
            preview.replaceChildren(img);
          } else if (attachment.kind === 'document') {
            preview.replaceChildren(); previewOriginalPdf(attachment,preview);
          } else if (study) {
            const count = study.model.decode(attachment.text).length;
            preview.textContent = study.kind === 'quiz' ? uiText(count+' 道题',count+' questions') :
              uiText(count+' 张闪卡',count+' flashcards');
          } else {
            preview.replaceChildren(node('pre', '', attachment.text || uiText('（空文件）')));
          }
        }).catch(error => { preview.textContent = message(error); });
      }
      return row;
    }
    createForm.onsubmit = event => {
      event.preventDefault();
      act(async () => {
        await change({type:'createFolder', name:folderName.value});
        folderName.value = '';
        createForm.hidden = true;
        status.textContent = uiText('已创建文件夹。');
        newFolder.focus();
      });
    };
    search.oninput = folders.onchange = order.onchange = () => {list.scrollTop = 0; render();};
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    dialog.showModal();
    search.focus();
    act(async () => {
      status.textContent = uiText('正在读取资料库…');
      data = await api.libraryList();
      if (dialog.open) {status.textContent = ''; render();}
    });
  }
  window.CognixLibrary = {open};
})();

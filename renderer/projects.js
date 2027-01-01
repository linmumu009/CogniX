'use strict';

(() => {
  const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  function makeDialog(title, className, dismiss) {
    const dialog = element('dialog', className);
    const heading = element('h2', '', title);
    heading.id = 'project-heading-' + crypto.randomUUID();
    dialog.setAttribute('aria-labelledby', heading.id);
    const header = element('div', 'modal-head');
    header.append(heading, iconButton('x', uiText('关闭') + title, 'icon-btn', () => dismiss ? dismiss() : dialog.close()));
    const body = element('div', 'project-body');
    dialog.append(header, body);
    dialog.addEventListener('close', () => dialog.remove(), {once:true});
    document.body.append(dialog);
    return {dialog, body};
  }

  function textField(parent, label, value, maxLength, multiline = false) {
    const wrapper = element('label', 'project-field');
    const input = element(multiline ? 'textarea' : 'input', 'modal-input');
    wrapper.append(element('span', '', label), input);
    input.value = value;
    input.maxLength = maxLength;
    if (multiline) input.rows = 4;
    parent.append(wrapper);
    return input;
  }

  function editForm(title, submitLabel, build, className = 'project-editor') {
    let saving = false, guard;
    const leave = action => {
      if (saving) return;
      if (guard) guard(action);
      else action();
    };
    const dismiss = () => leave(() => dialog.close());
    const {dialog, body} = makeDialog(title, className, dismiss);
    const form = element('form', 'project-form');
    const status = element('div', 'project-feedback');
    status.setAttribute('role', 'alert');
    const footer = element('div','project-form-footer');
    const cancel = button(uiText('取消'), 'dialog-btn', dismiss);
    const submit = element('button', 'dialog-btn primary', submitLabel);
    submit.type = 'submit';
    const actions = element('div', 'dialog-actions');
    actions.append(cancel, submit);
    async function commit(work) {
      if (saving) return;
      const focused = document.activeElement;
      const wasDisabled = submit.disabled;
      saving = true;
      submit.disabled = true;
      form.setAttribute('aria-busy','true');
      dialog.inert = true;
      status.textContent = '';
      try { await work(); if (dialog.open) dialog.close(); }
      catch (error) { status.textContent = errorText(error); }
      finally {
        saving = false;
        dialog.inert = false;
        submit.disabled = wasDisabled;
        form.removeAttribute('aria-busy');
        if (dialog.open && form.contains(focused)) focused.focus({preventScroll:true});
      }
    }
    dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
    const save = build(form, dialog, status, actions, commit, {leave,footer,submit,setGuard:check => {guard = check;}});
    footer.append(status,actions);
    form.append(footer);
    form.onsubmit = event => {
      event.preventDefault();
      void commit(save);
    };
    body.append(form);
    dialog.showModal();
    form.querySelector('input,textarea,select')?.focus();
    return dialog;
  }

  function editProject(project, onSave) {
    return editForm(project ? uiText('项目设置') : uiText('新建项目'), project ? uiText('保存项目设置') : uiText('创建项目'), (form, editor, feedback, _actions, _commit, {submit}) => {
      const name = textField(form, uiText('项目名称'), project?.name || '', 80);
      name.required = true;
      let automaticName = false;
      const syncSubmit = () => {submit.disabled = !name.value.trim();};
      name.addEventListener('input',() => {
        automaticName = false;
        syncSubmit();
      });
      syncSubmit();
      let directory = project?.directory || '';
      const field = element('div', 'project-field');
      const directoryText = element('span', 'project-path', directory || uiText('尚未选择'));
      function setDirectory(next, folderName = '') {
        directory = next;
        directoryText.textContent = directory || uiText('尚未选择');
        clear.hidden = !directory;
        if (project || (!automaticName && name.value.trim())) return;
        // Keep the input's UTF-16 limit without splitting a supplementary character.
        const suggestion = folderName.trim().slice(0, name.maxLength).replace(/[\uD800-\uDBFF]$/, '').trimEnd();
        name.value = /[\x00-\x1f]/.test(suggestion) ? '' : suggestion;
        automaticName = Boolean(name.value);
        syncSubmit();
      }
      const choose = button(uiText('选择目录…'), 'dialog-btn', async () => {
        try {
          const selection = await api.chooseProjectDirectory();
          if (selection) setDirectory(selection.directory, selection.name);
        } catch (error) { feedback.textContent = errorText(error); }
      });
      const clear = button(uiText('清除目录'), 'library-link', () => {
        setDirectory(''); choose.focus();
      });
      clear.hidden = !directory;
      const directoryActions = element('div', 'project-actions');
      directoryActions.append(choose, clear);
      field.append(element('span', '', uiText('工作目录（可选）','Working directory (optional)')), directoryText, directoryActions);
      form.append(field);
      const notes = project ? form : element('details','project-field');
      if (!project) {
        notes.append(element('summary','',uiText('项目说明与记忆（可选）','Instructions and memory (optional)')));
        form.append(notes);
      }
      const instructions = textField(notes, uiText('项目说明与指令'), project?.instructions || '', 16000, true);
      instructions.placeholder = uiText('例如，审阅文稿时请保留原有章节标题。');
      const memory = textField(notes, uiText('项目记忆'), project?.memory || '', 16000, true);
      memory.placeholder = uiText('记录适用于这个项目的约定或已确认的决定。');
      return async () => {
        const values = {name:name.value, directory, instructions:instructions.value, memory:memory.value};
        const previous = {};
        if (project) for (const key of Object.keys(values)) {
          if (values[key] === project[key]) delete values[key];
          else previous[key] = project[key];
        }
        const snapshot = await api.projectsChange({type:project ? 'update' : 'create', ...(project && {projectId:project.id,previous}),...values});
        onSave(snapshot,project?.id || snapshot.projects.at(-1).id,editor);
      };
    });
  }

  async function showPageHistory(projectId, page, restore) {
    const {dialog, body} = makeDialog(uiText('页面版本','Page versions'), 'project-editor page-version-dialog');
    const request = {projectId, pageId:page.id};
    const status = element('p', 'modal-note', '正在读取版本…');
    status.setAttribute('role', 'status');
    body.append(status);
    dialog.showModal();
    try {
      const versions = await api.pageHistory(request);
      if (!dialog.open) return;
      status.textContent = '当前版本 v' + page.version + '。保留最近 ' + CognixPageEdits.historyLimit + ' 个旧版本。';
      if (!versions.length) {
        body.append(element('p', 'project-empty', '首次保存修改后，原版本会出现在这里。'));
        return;
      }
      const picker = element('select', 'project-select');
      picker.setAttribute('aria-label', '查看旧版本');
      for (const item of versions) {
        picker.append(new Option('v' + item.version + ' · ' + new Date(item.updatedAt).toLocaleString() + ' · ' + item.title, item.version));
      }
      const preview = element('div', 'page-history-preview');
      const label = element('label','project-field');
      label.append(element('span','',uiText('查看旧版本','View older version')),picker);
      body.append(label, preview);
      async function select() {
        const version = Number(picker.value);
        preview.replaceChildren();
        try {
          const snapshot = await api.pageHistory({...request, version});
          if (!dialog.open || Number(picker.value) !== version) return;
          const notes = element('ul', 'page-notes');
          for (const note of snapshot.notes) {
            const row = element('li', 'page-note');
            row.append(element('q', '', note.quote), element('span', '', note.comment));
            notes.append(row);
          }
          const content = element('div', 'page-preview-content document-paper');
          content.append(element('h3', '', snapshot.title), CognixMarkdown.render(snapshot.text), notes);
          const actions = element('div','dialog-actions');
          actions.append(button('恢复到草稿', 'dialog-btn primary', () => { dialog.close(); restore(snapshot); }),
            button(uiText('分享此旧版本','Share this version'),'dialog-btn',()=>window.CognixCollaboration.share({kind:'page',id:projectId,page:page.id,version})));
          preview.append(content,actions);
        } catch (error) {
          if (Number(picker.value) === version) preview.textContent = errorText(error);
        }
      }
      picker.onchange = select;
      await select();
    } catch (error) { status.textContent = errorText(error); }
  }

  function pageTools(projectId, page, title, text, update, revealSelection) {
    const {reanchor, maxQuote, maxComment, maxNotes} = CognixPageEdits;
    let notes = page?.notes || [], oldTitle = title.value, oldText = text.value, editRange;
    const history = [];
    const tools = element('div', 'project-actions page-tools');
    const noteList = element('ul', 'page-notes');
    const info = element('p', 'project-feedback');
    info.setAttribute('role', 'status');
    const range = () => ({start:text.selectionStart, end:text.selectionEnd});

    function checkpoint(selection = range()) {
      history.push({title:oldTitle, text:oldText, notes, selection});
      if (history.length > 30) history.shift();
      undo.disabled = false;
    }
    function load(draft) {
      title.value = oldTitle = draft.title;
      text.value = draft.text;
      oldText = text.value;
      notes = draft.notes;
      revealSelection();
      text.focus();
      text.setSelectionRange(draft.selection?.start || 0, draft.selection?.end || 0);
      renderNotes();
      update();
    }
    const undo = button('撤销编辑', 'library-link', () => {
      if (history.length) load(history.pop());
      undo.disabled = !history.length;
      info.textContent = '已撤销上一次编辑。';
    });
    undo.disabled = true;

    function renderNotes() {
      noteList.replaceChildren();
      for (const [index, note] of notes.entries()) {
        const row = element('li', 'page-note');
        const quote = button(note.quote, 'page-note-quote', () => {
          revealSelection();
          text.focus();
          text.setSelectionRange(note.start, note.start + note.quote.length);
        });
        quote.disabled = note.start === null;
        quote.title = quote.disabled ? '原文已修改' : '定位正文选区';
        row.append(quote, element('span', '', note.comment));
        if (quote.disabled) row.append(element('small', '', '原文已修改'));
        row.append(button('移除批注', 'library-link', () => {
          checkpoint();
          notes = notes.filter((_, i) => i !== index);
          renderNotes();
          update();
          undo.focus(); info.textContent = '已移除批注。';
        }));
        noteList.append(row);
      }
    }

    function selectionDialog(annotate) {
      const {start, end} = range();
      if (start === end) {
        info.textContent = '请先在页面正文中选择一段文字。';
        text.focus();
        return;
      }
      if (annotate && (end - start > maxQuote || notes.length >= maxNotes)) {
        info.textContent = '每条批注可引用最多 ' + maxQuote + ' 个字符，每页最多 ' + maxNotes + ' 条批注。';
        return;
      }
      const quote = text.value.slice(start, end);
      editForm(annotate ? '批注选区' : '修改选区', annotate ? '添加批注' : '应用修改', panel => {
        panel.append(element('blockquote', 'page-quote', quote));
        const field = textField(panel, annotate ? '批注内容' : '替换为', annotate ? '' : quote,
          annotate ? maxComment : text.maxLength - text.value.length + quote.length, true);
        field.required = annotate;
        return () => {
          if (annotate && !field.value.trim()) throw new Error('请输入批注内容。');
          checkpoint({start, end});
          if (annotate) {
            notes = [...notes, {start, quote, comment:field.value.trim()}];
          } else {
            text.setRangeText(field.value, start, end, 'select');
            notes = reanchor(notes, oldText, text.value, {start, end});
            oldText = text.value;
          }
          renderNotes(); info.textContent = annotate ? '已添加批注，保存页面后生效。' : '已修改选区，保存页面后生效。';
          update();
        };
      });
    }
    text.addEventListener('beforeinput', () => { editRange = range(); });
    text.addEventListener('input', () => {
      checkpoint(editRange);
      notes = reanchor(notes, oldText, text.value, editRange);
      oldText = text.value; editRange = undefined;
      renderNotes(); info.textContent = ''; update();
    });
    title.addEventListener('input', () => { checkpoint(); oldTitle = title.value; update(); });
    tools.append(button('修改选区', 'dialog-btn', () => selectionDialog(false)),
      button('批注选区', 'dialog-btn', () => selectionDialog(true)), undo);
    const versions = page && button('页面版本', 'dialog-btn', () => showPageHistory(projectId, page, snapshot => {
      checkpoint(); load(snapshot);
      info.textContent = '已将 v' + snapshot.version + ' 恢复到草稿，保存页面后生效。';
    }));
    renderNotes();
    const annotations = element('aside','page-annotations');
    const heading = element('h3','',uiText('批注','Annotations'));
    const empty = element('p','document-empty',uiText('选取正文后可添加批注。','Select text to add an annotation.'));
    annotations.setAttribute('aria-label',heading.textContent);
    annotations.append(heading,noteList,empty);
    const footer = element('div','page-tools-status');
    footer.append(info);
    return {tools,footer,annotations,versions,getNotes:() => notes};
  }

  function open({activeId = null, settingsId, copyDraft, onSelect, onChange, onSource}) {
    if (document.getElementById('projectsDialog')) return;
    const {dialog, body} = makeDialog(settingsId ? uiText('项目设置','Project settings') : uiText('项目与 Space'), 'project-dialog');
    dialog.id = 'projectsDialog';
    const picker = element('select', 'project-select');
    picker.id = 'projectPicker';
    picker.setAttribute('aria-label', uiText('浏览项目'));
    const create = button(uiText('新建项目'), 'dialog-btn', () => settings(null));
    const toolbar = element('div', 'project-toolbar');
    toolbar.append(picker, create);
    const details = element('div', 'project-details');
    const footer = element('div', 'project-footer');
    const personal = button(uiText('个人记忆'), 'library-link', editPersonal);
    const leave = button(uiText('返回普通对话'), 'library-link', () => enter(null));
    leave.hidden = !activeId;
    footer.append(personal, leave);
    const status = element('p', 'project-feedback', uiText('正在读取项目…'));
    status.setAttribute('role', 'status');
    body.append(toolbar, details, footer, status);
    let catalog, currentId = settingsId || activeId, section = copyDraft ? 'pages' : 'materials', revision = 0;
    const views = {materials:{query:'',sort:'default'},pages:{query:'',sort:'default'}};
    const current = () => catalog?.projects.find(project => project.id === currentId);

    function accept(snapshot) {
      catalog = snapshot;
      onChange(snapshot);
    }

    async function change(op) {
      const snapshot = await api.projectsChange(op);
      accept(snapshot);
      return snapshot;
    }

    async function enter(projectId) {
      try {
        if (await onSelect(projectId) !== false && dialog.open) {
          dialog.close();
          $('prompt').focus();
        }
      } catch (error) { status.textContent = errorText(error); }
    }

    function editCopy() {
      const draft = copyDraft;
      copyDraft = null;
      editPage(current(), null, draft);
    }

    function settings(project) {
      const opener = document.activeElement;
      let saved = false;
      const editor = editProject(project,(snapshot,id) => {
        accept(snapshot);
        currentId = id;
        render();
        saved = true;
        status.textContent = project ? uiText('已保存项目设置。') : uiText('已创建项目。');
      });
      editor.addEventListener('close',() => {
        if (!dialog.open) return;
        if (saved && copyDraft) {editCopy();return;}
        const target = opener?.isConnected && dialog.contains(opener) ? opener :
          details.querySelector('[data-project-settings]') || picker;
        target.focus({preventScroll:true});
      },{once:true});
    }

    function editPersonal() {
      editForm(uiText('个人记忆'), uiText('保存个人记忆'), form => {
        form.append(element('p', 'modal-note', uiText('个人记忆可在不同项目和普通对话中按轮选用。')));
        const previous = catalog.personalMemory;
        const memory = textField(form, uiText('个人记忆内容'), previous, 16000, true);
        return async () => {
          await change({type:'personalMemory', text:memory.value, previous});
          status.textContent = uiText('已保存个人记忆。');
        };
      });
    }

    async function goToSource(source, editor, feedback) {
      try {
        const opened = await onSource(source.chatId, source.messageId);
        if (opened === false) throw new Error(uiText('当前无法打开原回答。你仍可查看保存的页面。'));
        editor?.close();
        dialog.close();
      } catch (error) { feedback.textContent = errorText(error); }
    }

    function editPage(project, page, copy) {
      editForm(copy ? uiText('在 Space 中编辑副本') : page ? uiText('编辑 Space 页面') : uiText('新建 Space 页面'), uiText('保存页面'), (form, editor, feedback, actions, commit, navigation) => {
        form.classList.add('document-editor');
        const metadata = element('div','document-metadata');
        form.append(metadata);
        let destination = project.id;
        if (copy) {
          const field = element('label', 'project-field');
          const select = element('select', 'project-select');
          select.setAttribute('aria-label', uiText('保存到项目'));
          for (const item of catalog.projects) select.append(new Option(item.name, item.id));
          select.value = destination;
          select.onchange = () => { destination = select.value; };
          field.append(element('span', '', uiText('保存到项目')), select);
          metadata.append(field);
        }
        const title = textField(metadata, uiText('页面标题'), (page?.title ?? copy?.title ?? '').slice(0, 120), 120);
        title.required = true;
        const bar = element('div','document-bar');
        const modes = element('div','document-modes');
        modes.setAttribute('role','group');
        modes.setAttribute('aria-label',uiText('文稿视图','Document view'));
        const layout = element('div','document-layout');
        const input = element('div','document-input');
        const text = textField(input, uiText('页面正文'), page?.text ?? copy?.text ?? '', 262144, true);
        text.rows = 10;
        const reading = element('section','document-reading');
        const rendered = element('div','document-paper page-preview-content');
        rendered.setAttribute('aria-label',uiText('页面预览','Page preview'));
        rendered.setAttribute('role','region');
        rendered.tabIndex = 0;
        reading.append(element('h3','',uiText('页面预览','Page preview')),rendered);
        const zoom = CognixDocumentView.zoom(rendered,uiText('页面预览缩放','Page preview zoom'));
        const saved = {title:title.value,text:text.value,notes:JSON.stringify(page?.notes || [])};
        const state = element('span','document-save-state');
        state.setAttribute('role','status');
        let selectedMode = 'split', compact = true, paint;
        const confirm = element('div','document-discard');
        confirm.hidden = true;
        const {tools,footer,annotations,versions,getNotes} = pageTools(project.id,page,title,text,update,() => {
          if (selectedMode !== 'read') return;
          selectedMode = compact ? 'edit' : 'split';
          arrange();
        });
        const dirty = () => saved.title !== title.value || saved.text !== text.value || saved.notes !== JSON.stringify(getNotes());

        function update() {
          const pending = dirty();
          state.dataset.dirty = String(pending);
          state.textContent = pending ? uiText('有未保存的修改','Unsaved changes') :
            page ? uiText('已保存 · v','Saved · v') + page.version : uiText('新页面','New page');
          if (!pending) confirm.hidden = true;
          if (reading.hidden || paint !== undefined) return;
          paint = requestAnimationFrame(() => {
            paint = undefined;
            if (!editor.open || reading.hidden) return;
            const top = rendered.scrollTop;
            rendered.replaceChildren(text.value.trim() ? CognixMarkdown.render(text.value) :
              element('p','document-empty',uiText('页面还没有正文。','The page has no content yet.')));
            rendered.scrollTop = top;
          });
        }
        const controls = [
          ['edit',uiText('编辑','Edit')],['split',uiText('并排','Side by side')],['read',uiText('预览页面','Preview page')],
        ].map(([mode,label]) => {
          const control = button(label,'dialog-btn',() => {selectedMode = mode; arrange();});
          modes.append(control);
          return [mode,control];
        });
        function arrange() {
          const mode = selectedMode === 'split' && compact ? 'edit' : selectedMode;
          for (const [id,control] of controls) {
            if (id === 'split') {
              if (compact && document.activeElement === control) controls[0][1].focus();
              control.disabled = compact;
              control.title = compact ? uiText('加宽窗口后可并排查看','Widen the window to use side-by-side view') : '';
            }
            control.setAttribute('aria-pressed',String(id === mode));
          }
          layout.dataset.mode = mode;
          input.hidden = tools.hidden = mode === 'read';
          reading.hidden = zoom.hidden = mode === 'edit';
          update();
        }
        const observer = new ResizeObserver(([entry]) => {
          const next = entry.contentRect.width < 620;
          if (next !== compact) {compact = next; arrange();}
        });
        observer.observe(layout);
        editor.addEventListener('close',() => {observer.disconnect(); if (paint !== undefined) cancelAnimationFrame(paint);},{once:true});
        bar.append(modes,zoom);
        if (versions) bar.append(versions);
        bar.append(state);
        layout.append(input,reading);
        form.append(bar,tools,layout,footer,annotations);
        arrange();
        let exit, priorFocus;
        const stay = button(uiText('继续编辑','Continue editing'),'dialog-btn',() => {
          confirm.hidden = true;
          (priorFocus?.isConnected ? priorFocus : text).focus({preventScroll:true});
        });
        confirm.append(element('span','',uiText('页面有未保存的修改。','This page has unsaved changes.')),stay,
          button(uiText('放弃修改','Discard changes'),'dialog-btn danger',() => exit?.()));
        navigation.footer.append(confirm);
        navigation.setGuard(action => {
          if (!dirty()) {action();return;}
          priorFocus = document.activeElement;
          exit = action;
          confirm.hidden = false;
          stay.focus();
        });
        if (copy?.returnToPreview) {
          actions.prepend(button(uiText('返回成果预览','Back to artifact preview'),'library-link',() => navigation.leave(() => {
            editor.close();
            dialog.close();
            copy.returnToPreview();
          })));
        }
        if (page?.source) {
          const source = element('div', 'project-origin');
          source.append(element('span', '', '来源对话 · ' + page.source.chatTitle),
            button(uiText('查看原回答'), 'library-link', () => navigation.leave(() => goToSource(page.source, editor, feedback))));
          metadata.append(source);
        }
        if (page) {
          const remove = button(uiText('删除页面'), 'library-danger', () => {
            remove.hidden = true;
            const confirmation = element('div', 'project-confirm');
            const cancel = button(uiText('保留页面'), 'dialog-btn', () => {
              confirmation.remove(); remove.hidden = false; remove.focus();
            });
            const confirm = button(uiText('确认删除'), 'dialog-btn danger', () => commit(async () => {
              await change({type:'removePage', projectId:project.id, pageId:page.id});
              render(); status.textContent = uiText('已删除页面。');
            }));
            confirmation.append(element('span', '', '删除「' + page.title + '」？'), cancel, confirm);
            feedback.before(confirmation); cancel.focus();
          });
          actions.prepend(remove);
        }
        return async () => {
          await change({type:'savePage', projectId:destination, ...(page && {pageId:page.id, baseVersion:page.version}),
            title:title.value, text:text.value, notes:getNotes()});
          currentId = destination;
          render(); status.textContent = uiText('已保存页面。');
        };
      },'project-editor document-dialog');
    }

    function previewMaterial(item) {
      const {dialog:preview, body:content} = makeDialog(item.name, 'project-editor');
      const result = element('div', 'project-preview', uiText('正在读取预览…'));
      content.append(result);
      preview.showModal();
      api.libraryGet(item.id).then(attachment => {
        if (!preview.open) return;
        if (attachment.kind === 'image') {
          const img = element('img', 'attachment-image'); img.src = attachment.dataUrl; img.alt = item.name;
          result.replaceChildren(img);
        } else if (attachment.kind === 'document') {
          result.replaceChildren(); previewOriginalPdf(attachment,result);
        } else result.replaceChildren(element('pre', 'attachment-text', attachment.text || uiText('（空文件）')));
      }).catch(error => { result.textContent = errorText(error); });
    }

    function chooseMaterial(project, candidates) {
      editForm(uiText('从资料库添加'), uiText('加入项目'), form => {
        const select = element('select', 'project-select');
        select.required = true;
        select.setAttribute('aria-label', uiText('选择资料'));
        for (const item of candidates) select.append(new Option(item.name, item.id));
        form.append(select);
        return async () => {
          await change({type:'linkMaterial', projectId:project.id, materialId:select.value});
          render(); status.textContent = uiText('已加入项目资料。');
        };
      });
    }

    function collection(pane, items, renderItem, emptyMessage) {
      const view = views[section];
      const isPages = section === 'pages';
      const tools = element('div','collection-tools');
      const field = element('div','collection-search');
      const input = element('input','modal-input'); input.type = 'search';
      input.placeholder = isPages ? uiText('筛选 Space 页面','Filter Space pages') : uiText('筛选项目资料','Filter project materials');
      input.setAttribute('aria-label',input.placeholder);
      input.value = view.query; field.append(CognixIcon('search'),input);
      const order = element('select','project-select');
      order.setAttribute('aria-label',uiText('排序项目内容','Sort project contents'));
      order.append(new Option(isPages ? uiText('最近更新','Recently updated') : uiText('项目顺序','Project order'),'default'),
        new Option(uiText('名称 A–Z','Name A–Z'),'name'));
      order.value = view.sort; tools.append(field,order);
      const summary = element('p','collection-summary'); summary.setAttribute('role','status');
      const list = element('div','collection-list');
      pane.append(tools,summary,list);
      function update() {
        const term = view.query.trim().toLocaleLowerCase();
        const visible = items.filter(item => !term || item.searchText.toLocaleLowerCase().includes(term));
        if (view.sort === 'name') visible.sort((a,b) => a.label.localeCompare(b.label));
        summary.textContent = uiText(visible.length+' 项',''+visible.length+' items');
        list.replaceChildren(); list.scrollTop = 0;
        if (visible.length) {for (const item of visible) list.append(renderItem(item)); return;}
        const empty = element('div','collection-empty');
        empty.append(element('p','',term ? uiText('没有匹配的项目内容。','No matching project items.') : emptyMessage));
        if (term) empty.append(button(uiText('清除筛选','Clear filters'),'dialog-btn',() => {
          input.value = view.query = ''; update(); input.focus();
        }));
        list.append(empty);
      }
      input.oninput = () => {view.query = input.value; update();};
      order.onchange = () => {view.sort = order.value; update();};
      update();
    }

    async function renderMaterials(project, pane, token) {
      const loading = element('p', 'modal-note', uiText('正在读取资料…'));
      pane.append(loading);
      try {
        const {items} = await api.libraryList();
        if (!dialog.open || revision !== token) return;
        pane.replaceChildren();
        const candidates = items.filter(item => !item.trashed && !project.materialIds.includes(item.id));
        const add = button(uiText('从资料库添加'), 'dialog-btn', () => chooseMaterial(project, candidates));
        add.disabled = !candidates.length;
        const file = element('input');
        file.type = 'file'; file.hidden = true;
        const upload = button(uiText('从本机导入…'), 'dialog-btn', () => file.click());
        file.onchange = async () => {
          const selectedFile = file.files[0]; file.value = '';
          if (!selectedFile) return;
          upload.disabled = true;
          try {
            if (selectedFile.size > 8 * 1024 * 1024) throw new Error(uiText('单个文件超过 8 MiB。'));
            const attachment = await api.importAttachment(selectedFile.name, new Uint8Array(await selectedFile.arrayBuffer()));
            if (attachment.kind === 'image') {
              try { (await createImageBitmap(selectedFile)).close(); }
              catch { throw new Error(uiText('图片无法解码，请重新导出后再添加。')); }
            }
            const material = await api.librarySave(attachment);
            await change({type:'linkMaterial', projectId:project.id, materialId:material.id});
            render(); status.textContent = '已将文件加入「' + project.name + '」并保存到资料库。';
          } catch (error) { status.textContent = errorText(error); }
          finally { upload.disabled = false; }
        };
        const controls = element('div', 'project-actions');
        controls.append(upload, add, file); pane.append(controls);
        const byId = new Map(items.map(item => [item.id, item]));
        const entries = project.materialIds.map(id => {
          const item = byId.get(id);
          const label = item?.name || uiText('资料已不可用');
          return {id,item,label,searchText:[label,item?.format].join(' ')};
        });
        collection(pane,entries,({id,item,label}) => {
          const row = element('div', 'project-row');
          const available = item && !item.trashed;
          const name = available ? button(label, 'project-item-title', () => previewMaterial(item))
            : element('span', 'project-item-title', label);
          const tile = element('span','collection-item-icon'); tile.append(CognixIcon('file'));
          row.append(tile,name);
          if (item?.trashed) row.append(element('span','collection-state archived',uiText('在回收站','In trash')));
          if (item?.favorite && available) row.append(element('span','collection-state',uiText('已收藏','Favorite')));
          const unlink = button(uiText('移出项目'), 'library-link', async () => {
            unlink.disabled = true;
            try { await change({type:'unlinkMaterial', projectId:project.id, materialId:id}); render(); }
            catch (error) { status.textContent = errorText(error); unlink.disabled = false; }
          });
          row.append(unlink); return row;
        },uiText('将文件加入项目后，各段项目对话都可以选用。'));
      } catch (error) {
        if (revision === token) {
          loading.textContent = errorText(error);
          pane.append(button(uiText('重新读取资料'), 'dialog-btn', render));
        }
      }
    }

    function renderPages(project, pane) {
      const tools = element('div', 'project-actions');
      tools.append(button(uiText('新建页面'), 'dialog-btn', () => editPage(project)),
        button(uiText('打开白板'), 'dialog-btn', () => window.CognixWhiteboard.open(project.id)));
      pane.append(tools);
      collection(pane,project.pages.map(page => ({page,label:page.title,searchText:[page.title,page.source?.chatTitle].join(' ')})), ({page}) => {
        const row = element('div', 'project-row');
        const tile = element('span','collection-item-icon'); tile.append(CognixIcon('file'));
        const title = button('', 'project-item-title', () => editPage(project, page));
        title.append(element('strong', '', page.title), element('small', '', page.source
          ? '来源对话 · ' + page.source.chatTitle : '更新于 ' + new Date(page.updatedAt).toLocaleDateString()));
        row.append(tile,title,button(uiText('分享页面','Share page'),'library-link',
          ()=>window.CognixCollaboration.share({kind:'page',id:project.id,page:page.id,version:page.version})));
        if (page.source) row.append(button(uiText('查看原回答'), 'library-link', () => goToSource(page.source, null, status)));
        return row;
      },uiText('新建页面，或在项目对话的一条回答下选择「保存为项目来源」。'));
    }

    function render() {
      const token = ++revision;
      if (!dialog.open) return;
      const focusedSection = document.activeElement?.dataset.projectSection;
      const project = current();
      picker.replaceChildren(...catalog.projects.map(p => new Option(p.name, p.id)));
      if (!project) picker.append(new Option(uiText('尚无项目'), ''));
      picker.value = project?.id || ''; picker.disabled = !catalog.projects.length;
      details.replaceChildren(); status.textContent = '';
      if (!project) {
        details.append(element('p', 'project-empty', uiText('创建项目，让多段对话共用资料、指令和 Space 页面。')));
        return;
      }
      const overview = element('div','project-overview');
      const tile = element('span','collection-item-icon'); tile.append(CognixIcon('folder'));
      const info = element('div','project-overview-info');
      const title = element('h3','',project.name);
      info.append(title);
      if (project.directory) {
        const directory = element('p','project-path',project.directory);
        directory.title = project.directory; info.append(directory);
      }
      overview.append(tile,info);
      const breadcrumb = element('nav','collection-path'); breadcrumb.setAttribute('aria-label',uiText('当前位置','Current location'));
      const projectName = button(project.name,'library-link',() => picker.focus());
      const currentSection = element('span','',section === 'pages' ? uiText('Space 页面') : uiText('共享资料'));
      currentSection.setAttribute('aria-current','page');
      breadcrumb.append(projectName,CognixIcon('chevron-right'),currentSection);
      const actions = element('div', 'project-actions');
      const projectSettings = button(settingsId ? uiText('编辑项目','Edit project') : uiText('项目设置'), 'dialog-btn', () => settings(project));
      projectSettings.dataset.projectSettings = '';
      actions.append(button(uiText('进入项目对话'), 'dialog-btn primary', () => enter(project.id)),
        projectSettings,
        button(uiText('分享项目','Share project'),'dialog-btn',()=>window.CognixCollaboration.share({kind:'project',id:project.id})));
      overview.append(actions);
      const sections = element('div', 'project-sections');
      sections.setAttribute('role', 'group'); sections.setAttribute('aria-label', uiText('项目内容'));
      for (const [id, label, count] of [['materials',uiText('共享资料'),project.materialIds.length], ['pages',uiText('Space 页面'),project.pages.length]]) {
        const control = button(label + ' · ' + count, 'project-section', () => { section = id; render(); });
        control.dataset.projectSection = id;
        control.setAttribute('aria-pressed', String(section === id)); sections.append(control);
      }
      const pane = element('section', 'project-pane');
      pane.setAttribute('aria-label', section === 'pages' ? uiText('Space 页面') : uiText('共享资料'));
      details.append(overview,sections,breadcrumb,pane);
      if (section === 'pages') renderPages(project, pane); else void renderMaterials(project, pane, token);
      if (focusedSection) sections.querySelector('[aria-pressed=true]').focus({preventScroll:true});
    }

    picker.onchange = () => {
      currentId = picker.value;
      for (const view of Object.values(views)) view.query = '';
      render();
    };
    async function load() {
      try {
        const snapshot = await api.projectsList();
        if (!dialog.open) return;
        accept(snapshot);
        currentId = current()?.id || catalog.projects[0]?.id || null;
        create.disabled = personal.disabled = false;
        render();
        if (copyDraft) {
          if (current()) editCopy();
          else {
            status.textContent = '创建项目后可继续编辑「' + copyDraft.title + '」的副本。';
            settings(null);
          }
        } else (catalog.projects.length ? picker : create).focus();
      } catch (error) {
        status.textContent = errorText(error);
        details.replaceChildren(button(uiText('重新读取项目'), 'dialog-btn', load));
      }
    }
    picker.disabled = create.disabled = personal.disabled = true;
    const syncCatalog = event => {
      if (!dialog.open) return;
      catalog = event.detail;
      if (!current()) currentId = catalog.projects[0]?.id || null;
      render();
    };
    document.addEventListener('cognix-projects-changed',syncCatalog);
    dialog.addEventListener('close',() => document.removeEventListener('cognix-projects-changed',syncCatalog),{once:true});
    dialog.showModal();
    void load();
    return dialog;
  }

  window.CognixProjects = {open,edit:editProject,create:onSave => editProject(null,onSave)};
})();

'use strict';

(() => {
  const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  function makeDialog(title, className) {
    const dialog = element('dialog', className);
    const heading = element('h2', '', title);
    heading.id = 'project-heading-' + crypto.randomUUID();
    dialog.setAttribute('aria-labelledby', heading.id);
    const header = element('div', 'modal-head');
    header.append(heading, iconButton('x', '关闭' + title, 'icon-btn', () => dialog.close()));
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

  function editForm(title, submitLabel, build) {
    const {dialog, body} = makeDialog(title, 'project-editor');
    const form = element('form', 'project-form');
    const status = element('div', 'project-feedback');
    status.setAttribute('role', 'alert');
    const cancel = button('取消', 'dialog-btn', () => dialog.close());
    const submit = element('button', 'dialog-btn primary', submitLabel);
    submit.type = 'submit';
    const actions = element('div', 'dialog-actions');
    actions.append(cancel, submit);
    let saving = false;
    async function commit(work) {
      if (saving) return;
      saving = true;
      dialog.inert = true;
      status.textContent = '';
      try { await work(); if (dialog.open) dialog.close(); }
      catch (error) { status.textContent = errorText(error); }
      finally { saving = false; dialog.inert = false; }
    }
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    const save = build(form, dialog, status, actions, commit);
    form.append(status, actions);
    form.onsubmit = event => {
      event.preventDefault();
      void commit(save);
    };
    body.append(form);
    dialog.showModal();
    form.querySelector('input,textarea,select')?.focus();
  }

  function open({activeId = null, onSelect, onChange, onSource}) {
    if (document.getElementById('projectsDialog')) return;
    const {dialog, body} = makeDialog('项目与 Space', 'project-dialog');
    dialog.id = 'projectsDialog';
    const picker = element('select', 'project-select');
    picker.id = 'projectPicker';
    picker.setAttribute('aria-label', '浏览项目');
    const create = button('新建项目', 'dialog-btn', () => settings(null));
    const toolbar = element('div', 'project-toolbar');
    toolbar.append(picker, create);
    const details = element('div', 'project-details');
    const footer = element('div', 'project-footer');
    const personal = button('个人记忆', 'library-link', editPersonal);
    const leave = button('返回普通对话', 'library-link', () => enter(null));
    leave.hidden = !activeId;
    footer.append(personal, leave);
    const status = element('p', 'project-feedback', '正在读取项目…');
    status.setAttribute('role', 'status');
    body.append(toolbar, details, footer, status);
    let catalog, currentId = activeId, section = 'materials', revision = 0;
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

    function settings(project) {
      editForm(project ? '项目设置' : '新建项目', project ? '保存项目设置' : '创建项目', (form, editor, feedback) => {
        const name = textField(form, '项目名称', project?.name || '', 80);
        name.required = true;
        let directory = project?.directory || '';
        const field = element('div', 'project-field');
        const directoryText = element('span', 'project-path', directory || '尚未选择');
        const choose = button('选择目录…', 'dialog-btn', async () => {
          try {
            const path = await api.chooseDirectory();
            if (path) { directory = path; directoryText.textContent = path; clear.hidden = false; }
          } catch (error) { feedback.textContent = errorText(error); }
        });
        const clear = button('清除目录', 'library-link', () => {
          directory = ''; directoryText.textContent = '尚未选择'; clear.hidden = true; choose.focus();
        });
        clear.hidden = !directory;
        const directoryActions = element('div', 'project-actions');
        directoryActions.append(choose, clear);
        field.append(element('span', '', '新对话的工作目录'), directoryText, directoryActions);
        form.append(field);
        const instructions = textField(form, '项目说明与指令', project?.instructions || '', 16000, true);
        instructions.placeholder = '例如，审阅文稿时请保留原有章节标题。';
        const memory = textField(form, '项目记忆', project?.memory || '', 16000, true);
        memory.placeholder = '记录适用于这个项目的约定或已确认的决定。';
        return async () => {
          const snapshot = await change({type:project ? 'update' : 'create', ...(project && {projectId:project.id}),
            name:name.value, directory, instructions:instructions.value, memory:memory.value});
          currentId = project?.id || snapshot.projects.at(-1).id;
          render();
          status.textContent = project ? '已保存项目设置。' : '已创建项目。';
        };
      });
    }

    function editPersonal() {
      editForm('个人记忆', '保存个人记忆', form => {
        form.append(element('p', 'modal-note', '个人记忆可在不同项目和普通对话中按轮选用。'));
        const memory = textField(form, '个人记忆内容', catalog.personalMemory, 16000, true);
        return async () => {
          await change({type:'personalMemory', text:memory.value});
          status.textContent = '已保存个人记忆。';
        };
      });
    }

    async function goToSource(source, editor, feedback) {
      try {
        const opened = await onSource(source.chatId, source.messageId);
        if (opened === false) throw new Error('当前无法打开原回答。你仍可查看保存的页面。');
        editor?.close();
        dialog.close();
      } catch (error) { feedback.textContent = errorText(error); }
    }

    function editPage(project, page) {
      editForm(page ? '编辑 Space 页面' : '新建 Space 页面', '保存页面', (form, editor, feedback, actions, commit) => {
        const title = textField(form, '页面标题', page?.title || '', 120);
        title.required = true;
        const text = textField(form, '页面正文', page?.text || '', 262144, true);
        text.rows = 10;
        if (page?.source) {
          const source = element('div', 'project-origin');
          source.append(element('span', '', '来源对话 · ' + page.source.chatTitle),
            button('查看原回答', 'library-link', () => goToSource(page.source, editor, feedback)));
          form.append(source);
        }
        if (page) {
          const remove = button('删除页面', 'library-danger', () => {
            remove.hidden = true;
            const confirmation = element('div', 'project-confirm');
            const cancel = button('保留页面', 'dialog-btn', () => {
              confirmation.remove(); remove.hidden = false; remove.focus();
            });
            const confirm = button('确认删除', 'dialog-btn danger', () => commit(async () => {
              await change({type:'removePage', projectId:project.id, pageId:page.id});
              render(); status.textContent = '已删除页面。';
            }));
            confirmation.append(element('span', '', '删除「' + page.title + '」？'), cancel, confirm);
            form.insertBefore(confirmation, feedback); cancel.focus();
          });
          actions.prepend(remove);
        }
        return async () => {
          await change({type:'savePage', projectId:project.id, ...(page && {pageId:page.id}), title:title.value, text:text.value});
          render(); status.textContent = '已保存页面。';
        };
      });
    }

    function previewMaterial(item) {
      const {dialog:preview, body:content} = makeDialog(item.name, 'project-editor');
      const result = element('div', 'project-preview', '正在读取预览…');
      content.append(result);
      preview.showModal();
      api.libraryGet(item.id).then(attachment => {
        if (!preview.open) return;
        if (attachment.kind === 'image') {
          const img = element('img', 'attachment-image'); img.src = attachment.dataUrl; img.alt = item.name;
          result.replaceChildren(img);
        } else result.replaceChildren(element('pre', 'attachment-text', attachment.text || '（空文件）'));
      }).catch(error => { result.textContent = errorText(error); });
    }

    function chooseMaterial(project, candidates) {
      editForm('从资料库添加', '加入项目', form => {
        const select = element('select', 'project-select');
        select.required = true;
        select.setAttribute('aria-label', '选择资料');
        for (const item of candidates) select.append(new Option(item.name, item.id));
        form.append(select);
        return async () => {
          await change({type:'linkMaterial', projectId:project.id, materialId:select.value});
          render(); status.textContent = '已加入项目资料。';
        };
      });
    }

    async function renderMaterials(project, pane, token) {
      const loading = element('p', 'modal-note', '正在读取资料…');
      pane.append(loading);
      try {
        const {items} = await api.libraryList();
        if (!dialog.open || revision !== token) return;
        pane.replaceChildren();
        const candidates = items.filter(item => !item.trashed && !project.materialIds.includes(item.id));
        const add = button('从资料库添加', 'dialog-btn', () => chooseMaterial(project, candidates));
        add.disabled = !candidates.length;
        const file = element('input');
        file.type = 'file'; file.hidden = true;
        const upload = button('从本机导入…', 'dialog-btn', () => file.click());
        file.onchange = async () => {
          const selectedFile = file.files[0]; file.value = '';
          if (!selectedFile) return;
          upload.disabled = true;
          try {
            if (selectedFile.size > 8 * 1024 * 1024) throw new Error('单个文件超过 8 MiB。');
            const attachment = await api.importAttachment(selectedFile.name, new Uint8Array(await selectedFile.arrayBuffer()));
            if (attachment.kind === 'image') {
              try { (await createImageBitmap(selectedFile)).close(); }
              catch { throw new Error('图片无法解码，请重新导出后再添加。'); }
            }
            const material = await api.librarySave(attachment);
            await change({type:'linkMaterial', projectId:project.id, materialId:material.id});
            render(); status.textContent = '已将文件加入「' + project.name + '」并保存到资料库。';
          } catch (error) { status.textContent = errorText(error); }
          finally { upload.disabled = false; }
        };
        const controls = element('div', 'project-actions');
        controls.append(upload, add, file); pane.append(controls);
        if (!project.materialIds.length) pane.append(element('p', 'project-empty', '将文件加入项目后，各段项目对话都可以选用。'));
        const byId = new Map(items.map(item => [item.id, item]));
        for (const id of project.materialIds) {
          const item = byId.get(id);
          const row = element('div', 'project-row');
          const available = item && !item.trashed;
          const name = available ? button(item.name, 'project-item-title', () => previewMaterial(item))
            : element('span', 'project-item-title', item ? item.name + '（在回收站）' : '资料已不可用');
          const unlink = button('移出项目', 'library-link', async () => {
            unlink.disabled = true;
            try { await change({type:'unlinkMaterial', projectId:project.id, materialId:id}); render(); }
            catch (error) { status.textContent = errorText(error); unlink.disabled = false; }
          });
          row.append(name, unlink); pane.append(row);
        }
      } catch (error) {
        if (revision === token) {
          loading.textContent = errorText(error);
          pane.append(button('重新读取资料', 'dialog-btn', render));
        }
      }
    }

    function renderPages(project, pane) {
      pane.append(button('新建页面', 'dialog-btn', () => editPage(project)));
      if (!project.pages.length) pane.append(element('p', 'project-empty', '新建页面，或在项目对话的一条回答下选择「保存为项目来源」。'));
      for (const page of project.pages) {
        const row = element('div', 'project-row');
        const title = button('', 'project-item-title', () => editPage(project, page));
        title.append(element('strong', '', page.title), element('small', '', page.source
          ? '来源对话 · ' + page.source.chatTitle : '更新于 ' + new Date(page.updatedAt).toLocaleDateString()));
        row.append(title);
        if (page.source) row.append(button('查看原回答', 'library-link', () => goToSource(page.source, null, status)));
        pane.append(row);
      }
    }

    function render() {
      const token = ++revision;
      if (!dialog.open) return;
      const focusedSection = document.activeElement?.dataset.projectSection;
      const project = current();
      picker.replaceChildren(...catalog.projects.map(p => new Option(p.name, p.id)));
      if (!project) picker.append(new Option('尚无项目', ''));
      picker.value = project?.id || ''; picker.disabled = !catalog.projects.length;
      details.replaceChildren(); status.textContent = '';
      if (!project) {
        details.append(element('p', 'project-empty', '创建项目，让多段对话共用资料、指令和 Space 页面。'));
        return;
      }
      const actions = element('div', 'project-actions');
      actions.append(button('进入项目对话', 'dialog-btn primary', () => enter(project.id)),
        button('项目设置', 'dialog-btn', () => settings(project)));
      const sections = element('div', 'project-sections');
      sections.setAttribute('role', 'group'); sections.setAttribute('aria-label', '项目内容');
      for (const [id, label, count] of [['materials','共享资料',project.materialIds.length], ['pages','Space 页面',project.pages.length]]) {
        const control = button(label + ' · ' + count, 'project-section', () => { section = id; render(); });
        control.dataset.projectSection = id;
        control.setAttribute('aria-pressed', String(section === id)); sections.append(control);
      }
      const pane = element('section', 'project-pane');
      pane.setAttribute('aria-label', section === 'pages' ? 'Space 页面' : '共享资料');
      details.append(actions, sections, pane);
      if (section === 'pages') renderPages(project, pane); else void renderMaterials(project, pane, token);
      if (focusedSection) sections.querySelector('[aria-pressed=true]').focus({preventScroll:true});
    }

    picker.onchange = () => { currentId = picker.value; render(); };
    async function load() {
      try {
        const snapshot = await api.projectsList();
        if (!dialog.open) return;
        accept(snapshot);
        currentId = current()?.id || catalog.projects[0]?.id || null;
        create.disabled = personal.disabled = false;
        render();
        (catalog.projects.length ? picker : create).focus();
      } catch (error) {
        status.textContent = errorText(error);
        details.replaceChildren(button('重新读取项目', 'dialog-btn', load));
      }
    }
    picker.disabled = create.disabled = personal.disabled = true;
    dialog.showModal();
    void load();
  }

  window.CognixProjects = {open};
})();

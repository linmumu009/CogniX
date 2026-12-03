'use strict';

function renderArtifactComments(artifactId) {
  const details = element('details', 'artifact-comments');
  const summary = element('summary', '', '本机评论');
  const list = element('ul');
  const status = element('p', 'project-feedback');
  status.setAttribute('role', 'status');
  const form = element('form');
  const input = element('textarea', 'modal-input');
  input.setAttribute('aria-label', '评论内容');
  input.placeholder = '写一条本机评论…';
  input.maxLength = 2000;
  input.rows = 2;
  input.required = true;
  const submit = element('button', 'dialog-btn', '添加评论');
  submit.type = 'submit';
  form.append(input, submit);
  details.append(summary, list, form, status);
  let loaded = false, busy = false, draftId;
  input.addEventListener('input', () => { draftId = undefined; submit.disabled = !input.value.trim(); });

  function display(rows) {
    loaded = true;
    list.replaceChildren();
    summary.textContent = '本机评论 · ' + rows.length;
    status.textContent = rows.length ? '' : '暂无评论。';
    for (const row of rows) {
      const item = element('li');
      const date = new Date(row.createdAt);
      const time = element('time', '', date.toLocaleString());
      time.dateTime = date.toISOString();
      const remove = button('删除评论', 'library-link', () => {
        if (remove.textContent !== '确认删除') { remove.textContent = '确认删除'; return; }
        void update({type:'remove', id:row.id});
      });
      remove.addEventListener('blur', () => { remove.textContent = '删除评论'; });
      item.append(element('p', '', row.text), time, remove);
      list.append(item);
    }
  }

  async function update(action) {
    if (busy) return;
    busy = true;
    form.inert = list.inert = true;
    try {
      const rows = await api.artifactComments(artifactId, action);
      if (!details.isConnected) return;
      display(rows);
      if (action?.type === 'add') { input.value = ''; draftId = undefined; }
      if (action) status.textContent = action.type === 'add' ? '已保存本机评论。' : '已删除评论。';
    } catch (error) {
      status.textContent = String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      busy = false;
      form.inert = list.inert = false;
      submit.disabled = !input.value.trim();
      if (action && details.isConnected && details.open) input.focus();
    }
  }
  details.addEventListener('toggle', () => { if (details.open && !loaded) void update(); });
  form.onsubmit = event => {
    event.preventDefault();
    if (!input.value.trim()) return;
    draftId ??= crypto.randomUUID();
    void update({type:'add', id:draftId, text:input.value});
  };
  submit.disabled = true;
  return details;
}

'use strict';

function renderArtifactComments(artifactId) {
  const details = element('details', 'artifact-comments');
  const summary = element('summary', '', uiText('本机评论','Local comments'));
  const list = element('ul');
  const status = element('p', 'project-feedback');
  status.setAttribute('role', 'status');
  const form = element('form');
  const input = element('textarea', 'modal-input');
  input.setAttribute('aria-label', uiText('评论内容','Comment'));
  input.placeholder = uiText('写一条本机评论…','Write a local comment…');
  input.maxLength = 2000;
  input.rows = 2;
  input.required = true;
  const submit = element('button', 'dialog-btn', uiText('添加评论','Add comment'));
  submit.type = 'submit';
  form.append(input, submit);
  details.append(summary, list, form, status);
  let loaded = false, busy = false, draftId;
  input.addEventListener('input', () => { draftId = undefined; submit.disabled = !input.value.trim(); });

  function display(rows) {
    loaded = true;
    list.replaceChildren();
    summary.textContent = uiText('本机评论 · ','Local comments · ') + rows.length;
    status.textContent = rows.length ? '' : uiText('暂无评论。','No comments yet.');
    for (const row of rows) {
      const item = element('li');
      const date = new Date(row.createdAt);
      const time = element('time', '', date.toLocaleString(document.documentElement.lang));
      time.dateTime = date.toISOString();
      let confirming = false;
      const remove = button(uiText('删除评论','Delete comment'), 'library-link', () => {
        if (!confirming) {confirming = true;remove.textContent = uiText('确认删除','Confirm deletion');return;}
        void update({type:'remove', id:row.id});
      });
      remove.addEventListener('blur', () => {confirming = false;remove.textContent = uiText('删除评论','Delete comment');});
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
      if (action) status.textContent = action.type === 'add' ? uiText('已保存本机评论。','Local comment saved.') : uiText('已删除评论。','Comment deleted.');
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

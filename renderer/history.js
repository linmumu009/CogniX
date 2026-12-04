'use strict';

(() => {
  const ranges = [['recent','最近对话'],['pinned','已置顶'],['unread','未读'],['archived','已归档']];
  const orders = [['recent','最近更新'],['oldest','最早更新'],['title','按标题']];
  const collator = new Intl.Collator('zh-CN', {numeric:true});
  const views = new Map();
  const initialView = () => ({range:'recent',group:null});

  function groupName(value) {
    if (typeof value !== 'string') return '';
    const name = value.trim().normalize('NFC');
    return name.length <= 48 && !/[\x00-\x1f\x7f]/.test(name) ? name : '';
  }

  function normalize(chat) {
    for (const key of ['pinned','unread','archived']) chat[key] = chat[key] === true;
    chat.group = groupName(chat.group);
  }

  function viewFor(projectId) {
    const key = projectId ?? null;
    if (!views.has(key)) views.set(key,initialView());
    return views.get(key);
  }

  function matchesRange(chat, range) {
    if (range === 'archived') return chat.archived === true;
    if (chat.archived) return false;
    return (range !== 'pinned' || chat.pinned === true) && (range !== 'unread' || chat.unread === true);
  }

  function reveal(chat) {
    const view = viewFor(chat.projectId);
    if (!matchesRange(chat,view.range)) view.range = chat.archived ? 'archived' : 'recent';
    if (view.group !== null && view.group !== (chat.group || '')) view.group = null;
  }

  function setArchived(chat, archived) {
    chat.archived = archived;
  }

  function scopedChats(chats, projectId) {
    return chats.filter(c => (c.projectId ?? null) === (projectId ?? null));
  }

  function listChats(chats, view, order) {
    const changed = chat => Number.isFinite(chat.updated) ? chat.updated : 0;
    return chats.filter(c => matchesRange(c,view.range) && (view.group === null || (c.group || '') === view.group))
      .sort((a,b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        if (order === 'title') {
          const comparison = collator.compare(a.title,b.title);
          if (comparison) return comparison;
        }
        return order === 'oldest' ? changed(a) - changed(b) : changed(b) - changed(a);
      });
  }

  function groupNames(chats) {
    return [...new Set(chats.map(c=>c.group).filter(Boolean))].sort(collator.compare);
  }

  function hasHistory(chat, hasPending = false) {
    return Boolean(chat.messages?.length || chat.draft || chat.pinned || chat.unread || chat.archived ||
      chat.group || hasPending || (chat.title && chat.title !== '新对话'));
  }

  function selectable(label, options, current) {
    const select = element('select','history-select');
    select.setAttribute('aria-label',uiText(label));
    for (const [value,name] of options) select.append(new Option(value.startsWith('group:') ? name : uiText(name),value));
    select.value = current;
    return select;
  }

  function filterDialog() {
    const chat = selected(), view = viewFor(chat.projectId);
    const groups = groupNames(scopedChats(state.chats,chat.projectId));
    openModal(uiText('筛选与排序'), body => {
      const form = element('form','history-form');
      const group = selectable(uiText('历史分组'), [
        ['all',uiText('全部分组')],['none',uiText('未分组')],...groups.map(name=>['group:'+name,name])
      ], view.group === null ? 'all' : view.group === '' ? 'none' : 'group:'+view.group);
      const sort = selectable(uiText('历史排序'),orders,state.historySort || 'recent');
      const groupLabel = element('label','history-field',uiText('分组')); groupLabel.append(group);
      const sortLabel = element('label','history-field',uiText('排序')); sortLabel.append(sort);
      const actions = element('div','dialog-actions');
      const apply = element('button','dialog-btn primary',uiText('应用')); apply.type='submit';
      actions.append(button(uiText('取消'),'dialog-btn',closeModal),apply);
      form.append(groupLabel,sortLabel,actions); body.append(form);
      form.onsubmit = event => {
        event.preventDefault();
        view.group = group.value === 'all' ? null : group.value === 'none' ? '' : group.value.slice(6);
        const changedOrder = state.historySort !== sort.value;
        state.historySort = sort.value;
        closeModal(); renderSidebar();
        if (changedOrder) save(true);
      };
    });
    $('modalBody').querySelector('select')?.focus();
  }

  function updateToolbar(view) {
    let toolbar = $('historyTools');
    if (toolbar && toolbar.lang !== CognixI18n.language) {toolbar.remove();toolbar=null;}
    if (!toolbar) {
      toolbar = element('div','history-tools'); toolbar.id='historyTools';
      toolbar.lang = CognixI18n.language;
      const filter = selectable(uiText('历史范围'),ranges,'recent'); filter.id='historyFilter';
      filter.onchange = () => {
        viewFor(selected().projectId).range = filter.value;
        renderSidebar();
      };
      const settings = iconButton('sliders',uiText('筛选与排序'),'history-settings',filterDialog);
      settings.setAttribute('aria-haspopup','dialog');
      const clear = button('','history-group-filter',() => {
        viewFor(selected().projectId).group=null; renderSidebar(); settings.focus();
      });
      clear.id='historyGroupFilter';
      toolbar.append(filter,settings,clear);
      $('historyHeading').after(toolbar);
    }
    $('historyFilter').value = view.range;
    const clear = $('historyGroupFilter');
    clear.hidden = view.group === null;
    if (!clear.hidden) {
      const name = view.group || uiText('未分组');
      clear.textContent = name + ' ×'; clear.title = '清除分组筛选：'+name;
      clear.setAttribute('aria-label',clear.title);
    }
  }

  function renderList(chat) {
    const el = $('sessions');
    const view = viewFor(chat.projectId);
    const scoped = scopedChats(state.chats,chat.projectId);
    if (view.group && !scoped.some(c=>c.group === view.group)) view.group = null;
    updateToolbar(view);
    const visible = scoped.filter(c=>hasHistory(c,files(c).length || jobsFor(c).length));
    const chats = listChats(visible,view,state.historySort);
    const list = document.createDocumentFragment();
    for (const c of chats) {
      const row = element('div','session-row' + (chat.id === c.id ? ' selected':''));
      row.dataset.chatId = c.id;
      const open = button('','session-open',() => openChat(c.id,{reveal:false}));
      const title = element('span','session-title',c.title);
      const copy = element('span','session-copy');
      copy.append(title);
      if (c.group) copy.append(element('small','session-group',c.group));
      open.append(CognixIcon('chat'),copy);
      const states = [];
      const running = c.messages.findLast(m => m.status === 'pending');
      if (running) {
        const status = window.CognixTasks?.waiting(running).length ? uiText('待处理') : uiText('运行中');
        copy.append(element('small','session-task',status));states.push(status);
      }
      if (c.pinned) {open.append(element('small','session-pin',uiText('置顶'))); states.push(uiText('已置顶'));}
      if (c.unread) {row.classList.add('unread'); open.append(element('i','session-unread')); states.push(uiText('未读'));}
      if (c.group) states.push('分组：'+c.group);
      open.title = [c.title,...states].join(' · ');
      open.setAttribute('aria-label',c.title);
      if (states.length) open.setAttribute('aria-description',states.join('，'));
      if (c.id === chat.id) open.setAttribute('aria-current','page');
      row.append(open,iconButton('more',uiText('管理「{title}」','Manage “{title}”',{title:c.title}),'session-menu',() => manageChat(c)));
      list.append(row);
    }
    if (!chats.length) {
      const empty = {recent:uiText('暂无最近对话。'),archived:uiText('暂无已归档对话。'),pinned:uiText('暂无置顶对话。'),unread:uiText('暂无未读对话。')};
      list.append(element('p','history-placeholder',view.group !== null ? uiText('这个分组中没有符合条件的对话。') : empty[view.range]));
    }
    el.replaceChildren(list);
  }

  function finishEdit(chat, message) {
    closeModal(); renderSidebar(); save(true);
    const row = [...$('sessions').children].find(node=>node.dataset.chatId === chat.id);
    (row?.querySelector('.session-menu') || $('historyFilter')).focus({preventScroll:true});
    $('announcer').textContent = message;
  }

  function chooseGroup(chat) {
    const move = name => {
      chat.group = name;
      finishEdit(chat,name ? '已移入分组「'+name+'」。' : '已移出分组。');
    };
    openModal(uiText('移动到分组'),body => {
      const groups = groupNames(scopedChats(state.chats,chat.projectId));
      for (const name of groups) {
        const choice = button(name,'dialog-option',()=>move(name));
        if (chat.group === name) {choice.disabled=true; choice.append(CognixIcon('check'));}
        body.append(choice);
      }
      if (chat.group) body.append(button(uiText('移出分组'),'dialog-option',()=>move('')));
      const form=element('form','history-form');
      const input=element('input','modal-input'); input.maxLength=48; input.required=true;
      const label=element('label','history-field',uiText('新分组名称')); label.append(input);
      const actions=element('div','dialog-actions');
      const submit=element('button','dialog-btn primary',uiText('新建并移入')); submit.type='submit';
      actions.append(button(uiText('取消'),'dialog-btn',()=>manageChat(chat)),submit);
      form.append(label,actions); body.append(form);
      form.onsubmit = event => {
        event.preventDefault();
        const name=groupName(input.value);
        if (!name) {input.setCustomValidity('请输入 1–48 个字符的分组名称。'); input.reportValidity(); return;}
        move(name);
      };
      input.oninput = () => input.setCustomValidity('');
    });
  }

  function appendActions(body,chat) {
    const options = element('div','history-actions');
    options.append(button(chat.pinned ? uiText('取消置顶') : uiText('置顶对话'),'dialog-option',() => {
      chat.pinned = !chat.pinned; finishEdit(chat,chat.pinned ? '已置顶对话。' : '已取消置顶。');
    }),button(chat.unread ? uiText('标为已读') : uiText('标为未读'),'dialog-option',() => {
      chat.unread = !chat.unread; finishEdit(chat,chat.unread ? '对话已标为未读。' : '对话已标为已读。');
    }),button(uiText('移动到分组…'),'dialog-option',()=>chooseGroup(chat)));
    const archive = button(chat.archived ? uiText('恢复对话') : uiText('归档对话'),'dialog-option',() => {
      setArchived(chat,!chat.archived); closeModal();
      if (selected()?.id === chat.id) {
        if (chat.archived) openRecentChat(chat.projectId);
        else {reveal(chat); render();}
      } else renderSidebar();
      save(true);
      notice(chat.archived ? '已归档，可在侧栏「已归档」中恢复。' : '已恢复到最近对话。');
    });
    archive.disabled = Boolean(activeIn(chat.id));
    if (archive.disabled) archive.title=uiText('请先停止生成或等待回复结束。');
    const download = button(uiText('导出这段对话…'),'dialog-option',() => window.CognixPrivacy.exportChat(chat.id));
    download.id = 'exportManagedChat';
    const lock = button(uiText('锁定这段对话…','Lock this chat…'),'dialog-option',() => window.CognixVault.lock(chat.id));
    lock.id='vaultLockChat';
    options.append(archive,download,lock,button(uiText('分享这段对话…','Share this conversation…'),'dialog-option',()=>{
      closeModal();window.CognixCollaboration.share({kind:'chat',id:chat.id});
    }));body.append(options);
  }

  const history = {normalize,reveal,setArchived,hasHistory,renderList,appendActions};
  if (typeof module !== 'undefined' && module.exports) module.exports = {...history,viewFor,listChats,scopedChats,groupNames};
  else window.CognixHistory = Object.freeze(history);
})();

'use strict';

const api = window.cognix;
const $ = id => document.getElementById(id);
const uid = () => crypto.randomUUID();
const providers = [
  // Examples are suggestions, never an assertion that the account can use a model.
  // https://developers.openai.com/api/docs/guides/model-selection
  {id:'codex', name:'Codex', icon:'codex.svg', examples:['gpt-6.2-sol','gpt-6.2-astra']},
  // https://geminicli.com/docs/cli/cli-reference/
  {id:'gemini', name:'Gemini CLI', icon:'gemini.svg', examples:['pro','flash']},
  // https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/
  {id:'qwen', name:'Qwen Code', icon:'qwen.svg', examples:['qwen3-coder-plus']},
  // https://github.com/stepfun-ai/Step-Code: /model discovers the signed-in account's models.
  {id:'stepcode', name:'Step Code', icon:'stepcode.png', examples:[]},
  {id:'antigravity', name:'Antigravity', icon:'antigravity.svg', examples:[], managedOnly:true},
  {id:'zcode', name:'ZCode', icon:'zcode.png', examples:[], managedOnly:true},
  {id:'deepseek', name:'DeepSeek Harness', icon:'deepseek.svg', examples:['deepseek-v4-pro','deepseek-v4-flash'], managedOnly:true},
  {id:'claude', name:'Claude Code', icon:'claude.svg', examples:[], managedOnly:true}
];
const provider = id => providers.find(p => p.id === id) || providers[0];
const state = { chats:[], selected:null, historySort:'recent', modelDefaults:{}, projectCatalog:{projects:[],personalMemory:''} };
const pendingFiles = new Map();
let availability = new Map(), detectionError = '';
const runningTurns = new Map();
// Explicit and local to this window. Reloading always restores text-only transfer.
const pendingForks = new Map();
const reservations = new Set();
let composerPrediction;
const promptHistory = createPromptHistory($('prompt'));
const stoppingRuns = new Set();
let saveTimer, saveChain = Promise.resolve(), noticeTimer, noticeOwner, ready = false;
let baseline = {version:2,chats:[],selected:null}, refreshQueued = false;
const completedLeases = new Map();
let modalFocus = null, modalDismiss;
let composerAnchor = null;
let composingChatId = null, compositionReset;
let committingPrompt = false;
let defaultWorkingDirectory, folderPickerOpen = false;
const isNarrow = matchMedia('(max-width:680px)');
const selected = () => state.chats.find(c => c.id === state.selected);
const hasReadingFocus = () => document.visibilityState === 'visible' && document.hasFocus();
const files = chat => pendingFiles.get(chat.id) || [];
function activeIn(chatId) {
  for (const current of runningTurns.values()) if (current.chatId === chatId) return current;
  const reply = CognixConversationTurn.activeReply(state.chats.find(c => c.id === chatId));
  return reply?.pendingRunId ? {id:reply.pendingRunId,chatId,reply} : undefined;
}
const projectFor = chat => state.projectCatalog.projects.find(p => p.id === chat?.projectId);

function element(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}
function button(label, cls, action) {
  const b = element('button', cls, label); b.type = 'button';
  b.addEventListener('click',action); return b;
}
function providerMark(p, image = element('img')) {
  const src = './agent-icons/' + p.icon;
  if (image.getAttribute('src') !== src) {
    image.className = 'provider-mark ' + p.id;
    image.alt = '';
    image.draggable = false;
    image.src = src;
  }
  return image;
}
function iconButton(name, label, cls, action) {
  const b = button('',cls,action); b.append(CognixIcon(name));
  b.title = label; b.setAttribute('aria-label',label); return b;
}
function chatContinuationLabel() {return uiText('由原对话续聊','Continued from another chat');}
function chatContinuationIcon() {
  const icon = CognixIcon('branch');
  icon.classList.add('continuation-icon');
  return icon;
}
function hideNotice(restore = false) {
  const panel = $('noticeSurface');
  clearTimeout(noticeTimer);
  if (restore && panel.contains(document.activeElement)) {
    const original = noticeOwner !== document.body && noticeOwner?.getClientRects().length && !noticeOwner.disabled;
    const fallback = $('main').inert ? $('historySettings') : $('prompt');
    (original ? noticeOwner : fallback)?.focus({preventScroll:true});
  }
  panel.hidden = true;
  $('notice').hidden = true;
}
function resumeNotice() {
  const panel = $('noticeSurface');
  clearTimeout(noticeTimer);
  if (!panel.hidden && !panel.matches(':hover,:focus-within'))
    noticeTimer = setTimeout(hideNotice,8500);
}
function notice(text,{tone = 'info',label,action} = {}) {
  const panel = $('noticeSurface'), message = $('notice'), next = $('noticeAction');
  if (!text) {message.textContent = '';hideNotice();return;}
  const parent = $('modal').open ? $('modal') : document.body;
  if (panel.parentElement !== parent) parent.append(panel);
  if (!panel.contains(document.activeElement)) noticeOwner = document.activeElement;
  panel.dataset.tone = tone;
  $('noticeIcon').replaceChildren(CognixIcon(tone === 'success' ? 'check' : 'alert'));
  $('noticeDismiss').setAttribute('aria-label',uiText('关闭提示','Dismiss notification'));
  next.hidden = !action;
  next.textContent = label || '';
  next.onclick = action ? () => {hideNotice(true);action();} : null;
  panel.hidden = false;
  message.hidden = false;
  message.textContent = text;
  resumeNotice();
}
function localSnapshot() {
  const chats = state.chats.map(chat => {
    const row = {...chat};
    if (files(chat).length) row.draftFiles = files(chat);
    else delete row.draftFiles;
    return row;
  });
  return structuredClone({version:2,chats:window.CognixVault.withPlaceholders(chats),selected:state.selected,historySort:state.historySort,modelDefaults:state.modelDefaults});
}

// Keep references held by the active CLI turn, file import or open dialog valid.
function reconcileRows(oldRows, rows, includeMessages) {
  const old = new Map(oldRows.map(row => [row.id,row]));
  return rows.map(row => {
    const target = old.get(row.id) || {};
    for (const key of Object.keys(target)) if (!Object.hasOwn(row,key)) delete target[key];
    for (const [key,value] of Object.entries(row)) {
      if (key === 'messages' && includeMessages) target.messages = reconcileRows(target.messages || [],value,false);
      else target[key] = value;
    }
    return target;
  });
}

async function synchronize(refresh,transaction) {
  const before = localSnapshot();
  // A multi-chat submission edits a private snapshot. If writing fails, the
  // visible drafts, native session references and running turns are untouched.
  const sent = transaction ? transaction.prepare(before) : before;
  const changes = CognixStateSync.diff(baseline,sent);
  if (!changes && !refresh && !completedLeases.size) return true;
  let disk;
  try {disk = changes ? await api.commitState(changes) : await api.loadState();}
  catch (error) {
    if (!transaction) throw error;
    // The host may already have committed before the acknowledgement was lost.
    disk = await api.loadState();
    if (!transaction.confirm(disk)) throw error;
  }
  if (transaction && !transaction.confirm(disk)) throw new Error(transaction.failure);
  if (!disk) return true;
  // Edits made while the IPC write was in flight belong to the next commit.
  const draftFiles = snapshot => snapshot.chats.flatMap(c => c.draftFiles || []);
  const images = await CognixStateSync.acknowledgedDraftImages(draftFiles(sent),draftFiles(disk));
  const now = localSnapshot(), later = CognixStateSync.diff(before,now);
  const merged = structuredClone(CognixStateSync.rebase(disk,later,images,{
    recoverDraft:chat => CognixStateSync.recoverDraft(chat,uid()),
  }));
  const ordinary = window.CognixVault.ordinary(merged.chats,disk.chats);
  const keep = ordinary.some(c => c.id === now.selected) ? now.selected :
    ordinary.find(c => c.id === merged.selected)?.id || ordinary[0]?.id || null;
  merged.selected = keep;
  baseline = {...disk,selected:merged.chats.some(c => c.id === sent.selected) ? sent.selected : keep};
  if (!CognixStateSync.equal(merged,now)) {
    const previouslyPending = selected()?.messages.findLast(m => m.status === 'pending')?.id;
    state.chats = reconcileRows(state.chats,ordinary,true);
    pendingFiles.clear();
    for (const chat of state.chats) if (chat.draftFiles?.length) pendingFiles.set(chat.id,chat.draftFiles);
    state.selected = keep; state.modelDefaults = merged.modelDefaults || {}; state.historySort = merged.historySort || 'recent';
    const finished = previouslyPending && selected()?.messages.find(m => m.id === previouslyPending);
    if (hasReadingFocus() && finished && finished.status !== 'pending') announceReply(finished);
    if (!selected()) {
      const chat = createChat(state.modelDefaults.codex);state.chats.unshift(chat);state.selected=chat.id;save();
    }
    render();
  }
  // A transient save failure can be retried on the next save/window flush.
  for (const [runId,finished] of completedLeases) {
    const reply = disk.chats.find(c => c.id === finished.chatId)?.messages.find(m => m.id === finished.replyId);
    if (reply && reply.status !== 'pending') {
      const followup = reply.status === 'done' && CognixConversationTurn.readyFollowup(reply);
      await api.releaseRun(runId,followup?.id);
      completedLeases.delete(runId);
      if (followup) {
        // startTurn schedules its own state commit after this one settles.
        const chat = state.chats.find(c => c.id === finished.chatId);
        const savedReply = chat?.messages.find(m => m.id === reply.id);
        Promise.resolve().then(() => {
          if (chat?.headId === reply.id && savedReply?.queuedFollowup?.id === followup.id)
            return startQueuedTurn(chat,savedReply);
        }).finally(() => api.finishQueue(followup.id)).catch(error => notice(error.message));
      }
    }
  }
  return true;
}

function queueSync(refresh = false,transaction) {
  saveChain = saveChain.then(() => synchronize(refresh,transaction)).catch(error => {
    notice(error.message || '无法保存会话记录，请检查本地磁盘空间或权限。'); return false;
  });
  return saveChain;
}
function save(immediate = false) {
  if (!ready || !api) return Promise.resolve(false);
  if (immediate) {clearTimeout(saveTimer);saveTimer=null;return queueSync();}
  if (!saveTimer) saveTimer = setTimeout(() => {saveTimer=null;queueSync();},180);
}
window.CognixShared = {refresh:() => queueSync(true)};
function createChat(options = {}) {
  return {id:uid(), title:'新对话', messages:[], draft:'', harness:options.harness || 'codex',
    model:options.model || '', providerId:options.providerId || '', providerRevision:options.providerRevision || '',
    reasoningEffort:options.reasoningEffort || '',
    cwd:options.cwd || '', projectId:options.projectId || null,
    headId:null, updated:Date.now(), pinned:false, archived:false, unread:false, group:''};
}
function openChat(id,{reveal=true,focusSidebar=false,restoring=false,threadReplyId} = {}) {
  if (window.CognixVault.has(id)) {window.CognixVault.open(id);return;}
  const chat = state.chats.find(c => c.id === id);
  if (!chat) return;
  window.CognixProjectThreads?.enter(chat,threadReplyId);
  hideMentions();
  const markRead = chat.unread && hasReadingFocus() && $('startup').hidden;
  if (markRead) chat.unread = false;
  if (reveal) window.CognixHistory.reveal(chat,{restoring});
  const keepSidebarFocus = focusSidebar && !isNarrow.matches && $('sidebar').contains(document.activeElement);
  if ($('layout').classList.contains('sidebar-mobile')) window.CognixHistory.rememberPosition();
  state.selected = id; $('layout').classList.remove('sidebar-mobile'); updateSidebarButton();
  notice(''); render(); save(markRead);
  if (!keepSidebarFocus) $('prompt').focus();
}
function newChat() {
  if (window.CognixPrivacy?.settings.historyEnabled === false) return window.CognixTemporary.open();
  const old = selected();
  const project = projectFor(old);
  const preferred = state.modelDefaults[old?.harness || 'codex'];
  if (old && !old.threadWorkspace && !old.archived && !old.group && !old.pinned && !old.unread && old.title === '新对话' &&
      !old.messages.length && !old.draft && !files(old).length && !jobsFor(old).length &&
      (!project || old.cwd === (project.directory || ''))) {
    if (preferred) Object.assign(old,preferred);
    openChat(old.id);return;
  }
  const chat = createChat({...old,...preferred,cwd:project ? project.directory : old?.cwd});
  if (old?.scene) chat.scene = old.scene;
  state.chats.unshift(chat); openChat(chat.id);
}
function enterProject(projectId) {
  const current = selected();
  if (current?.projectId === projectId && !current.archived) return;
  openRecentChat(projectId);
}
function openRecentChat(projectId) {
  const previous = state.chats.filter(c => c.projectId === projectId && !c.archived).sort((a,b) => b.updated-a.updated)[0];
  if (previous) {openChat(previous.id); return;}
  const current = selected();
  const project = state.projectCatalog.projects.find(p => p.id === projectId);
  const chat = createChat({projectId,cwd:project?.directory,harness:current?.harness,providerId:current?.providerId,
    providerRevision:current?.providerRevision,model:current?.model,reasoningEffort:current?.reasoningEffort,
    ...state.modelDefaults[current?.harness || 'codex']});
  state.chats.unshift(chat); openChat(chat.id);
}
function openProjectSource(chatId,messageId) {
  const chat = state.chats.find(c => c.id === chatId);
  if (!chat?.messages.some(m => m.id === messageId)) throw new Error('来源对话或回答已删除，仍可查看保存的文字。');
  if (!conversationPath(chat).some(m => m.id === messageId)) {
    if (activeIn(chatId)) throw new Error('请等来源对话结束生成后再切换版本。');
    selectVersion(chat,messageId);
  }
  openChat(chat.id);
  requestAnimationFrame(() => {
    if (selected()?.id === chatId) CognixThreadView.focusRow(messageId,{sourceChat:chatId,center:true});
  });
  return true;
}
function openProjects(copyDraft,settingsId) {
  return window.CognixProjects.open({activeId:selected()?.projectId || null,settingsId,copyDraft,onSelect:enterProject,
    onChange:catalog => {state.projectCatalog=catalog; render();},onSource:openProjectSource});
}
const savingProjectAnswers = new WeakSet();
async function saveProjectAnswer(chat,message) {
  if (savingProjectAnswers.has(message)) return;
  savingProjectAnswers.add(message);
  try {
    if (!await save(true)) return;
    state.projectCatalog = await api.projectsChange({type:'saveAnswer',projectId:chat.projectId,chatId:chat.id,messageId:message.id});
    notice('已将回答保存到「'+projectFor(chat).name+'」的 Space。');
  } catch (error) {notice(error.message || '无法保存回答。');}
  finally {savingProjectAnswers.delete(message);}
}
function rememberModelRoute({harness,model,providerId,providerRevision,reasoningEffort}) {
  state.modelDefaults[harness]={model,providerId,providerRevision,reasoningEffort};
}
function modelRouteForHarness(chat,harness) {
  const saved = state.modelDefaults[harness] || {};
  if (chat?.harness !== harness && !apiProtocols(harness).length) return saved.providerId ? {} : saved;
  if (!chat || (chat.harness !== harness && !chat.providerId && !chat.model)) return saved;
  if (!chat.providerId) return chat;
  const source = chatConnection(chat.providerId);
  if (!source || source.authState === 'signed-out' ||
      (chat.providerRevision && source.revision !== chat.providerRevision) ||
      !source.models?.some(item => item.id === chat.model && item.enabled !== false)) return chat;
  const owner = source.ownerId || source.id;
  const siblings = compatibleConnections(harness).filter(item => (item.ownerId || item.id) === owner);
  const candidates = siblings.filter(item => modelAvailableFor(harness,item,chat.model));
  if (chat.harness === harness && candidates.includes(source)) return chat;
  // A provider can offer different models over different protocols. Only use
  // another model when it was expressly assigned to the destination agent.
  const prior = siblings.find(item => item.id === saved.providerId && item.revision === saved.providerRevision);
  const priorModel = prior && prior.id !== source.id && enabledModels(prior).some(item => item.id === saved.model) && saved.model;
  const assigned = harness === 'claude' && siblings.find(item => item.claude?.main &&
    enabledModels(item).some(model => model.id === item.claude.main));
  // Qwen 0.x can use both protocols. Don't select Messages solely because
  // it was configured first when switching back from Claude Code.
  const responses = harness === 'qwen' && source.protocol === 'anthropic-messages' &&
    candidates.find(item => item.protocol === 'openai-responses');
  const target = assigned || (priorModel || candidates.includes(prior) ? prior : null) ||
    responses || candidates.find(item => item.id === source.id) || candidates[0];
  if (!target) return chat;
  const model = assigned ? assigned.claude.main : priorModel || chat.model;
  if (target.id === source.id && model === chat.model) return chat;
  return {providerId:target.id,providerRevision:target.revision,model,reasoningEffort:''};
}
// Keep explicit switch choices local to this window. Only “Set as default”
// persists a route for new chats. Never copy a chat, its prompt or its files.
const recentAgentRoutes = new Map();
function routeSettings({harness,providerId='',providerRevision='',model='',reasoningEffort=''}) {
  return {harness,providerId,providerRevision,model,reasoningEffort};
}
function rememberAgentSwitch(from,to) {
  recentAgentRoutes.set(from.harness,routeSettings(from));
  recentAgentRoutes.set(to.harness,routeSettings(to));
}
function routeOwner(id) {
  return chatConnection(id)?.ownerId || id || '';
}

// Suggestions are only used for an explicit agent switch. Background refresh,
// new chats and temporary chats must not migrate to another provider.
function suggestedAgentRoute(chat,harness) {
  const rows = compatibleConnections(harness).filter(row => enabledModels(row,harness).length);
  const route = value => routeSettings({...value,harness});
  const usable = value => value && (value.providerId ? rows.some(row =>
    row.id === value.providerId && row.revision === value.providerRevision &&
    enabledModels(row,harness).some(m => m.id === value.model)) : harness !== 'deepseek');
  const recent = recentAgentRoutes.get(harness), saved = state.modelDefaults[harness];
  if (usable(recent)) return route(recent);
  if (usable(saved)) return route(saved);
  if (chat.providerId) {
    const sibling = modelRouteForHarness(chat,harness);
    if (sibling.providerId && usable(sibling)) return route(sibling);
  }
  if (!chat.providerId && harness !== 'deepseek' && !saved?.providerId && !recent?.providerId) return route({});
  const owner = routeOwner(chat.providerId);
  const row = rows.find(item => routeOwner(item.id) === owner) ||
    rows.find(item => enabledModels(item,harness).some(m => m.id === chat.model)) || rows[0];
  if (!row) return route({});
  const models = enabledModels(row,harness);
  const preferred = harness === 'claude' && models.find(m => m.id === row.claude?.main);
  const model = preferred || models.find(m => m.id === chat.model) || models[0];
  return route({providerId:row.id,providerRevision:row.revision,model:model.id});
}

function updateSettings(changes,{sameModel=false,remember=false} = {}) {
  const old = selected();
  const routeChanged = old && ['harness','model','providerId','providerRevision'].some(key =>
    Object.hasOwn(changes,key) && (changes[key] || '') !== (old[key] || ''));
  if (routeChanged && changes.reasoningEffort === undefined) changes={...changes,reasoningEffort:''};
  if (!old || activeIn(old.id) || (!remember && Object.entries(changes).every(([k,v]) => old[k] === v))) return;
  if (changes.harness && changes.harness !== old.harness && !harnessAvailable(changes.harness)) {
    notice(harnessUnavailableMessage(changes.harness));return;
  }
  if (routeChanged && old.messages.length && !sameModel) {
    chooseBranch(old, old.headId, changes,{remember});
  } else {
    if (routeChanged) rememberAgentSwitch(old,{...old,...changes});
    Object.assign(old,changes);
    if (remember) rememberModelRoute(old);
    render(); save();
  }
}
function renderSidebar() {
  const current = selected();
  $('historyHeading').textContent = uiText('对话','Conversations');
  if (current) window.CognixHistory.renderList(current);
}
// Restore the focused reply or action after a stream update or a peer save.
function rememberMessageFocus() {
  const focus = document.activeElement, row = focus?.closest('#messages .message');
  if (!row) return null;
  const action = focus.matches('button,a[href],summary') ? focus : null;
  return {id:row.id,name:action && (action.getAttribute('aria-label') || action.textContent),
    anchor:focus.dataset.answerAnchor || row.dataset.pendingAnswerAnchor, runFold:focus.matches('.run-fold-toggle'),
    runSummary:focus.matches('.run-summary-trigger')};
}
function restoreMessageFocus(saved) {
  if (!saved || document.activeElement !== document.body) return;
  const row = document.getElementById(saved.id);
  if (!row) return;
  const action = [...row.querySelectorAll('button:not(:disabled),a[href],summary')].find(el =>
    saved.anchor ? el.dataset.answerAnchor === saved.anchor :
      saved.name && (el.getAttribute('aria-label') || el.textContent) === saved.name);
  if (!action && saved.anchor) row.dataset.pendingAnswerAnchor=saved.anchor;
  (action || (saved.runFold && row.querySelector('.run-fold-toggle')) ||
    (saved.runSummary && row.querySelector('.run-summary-trigger')) || row).focus({preventScroll:true});
}
function announceReply(reply) {
  $('announcer').textContent = reply.status === 'done' ?
    uiText('回复已完成。按 F6 阅读。','Reply complete. Press F6 to read it.') : reply.note;
}
function readLatestReply() {
  const reply = displayConversationPath(selected()).findLast(m => m.role === 'assistant');
  if (!reply) {
    notice(uiText('当前对话还没有回复。','There are no replies in this conversation yet.'));
    $('prompt').focus();return;
  }
  CognixThreadView.focusRow(reply.id);
}
function renderMessages(reading,followThread) {
  const bookmark = rememberMessageFocus();
  const chat = selected();
  const path = displayConversationPath(chat);
  CognixThreadView.renderTranscript(chat.id,path,(start,end) => drawMessages(chat,path,start,end),reading,followThread);
  restoreMessageFocus(bookmark);
}
function drawMessages(chat,path,start,end) {
  const box = document.createDocumentFragment();
  window.CognixAnswerResults.sync(chat,path);
  let day;
  for (let i=start;i<end;i++) {
    const m = path[i];
    const next = path[i+1];
    const at = m.startedAt ?? (m.role === 'user' && next?.parentId === m.id ? next.startedAt : undefined);
    day = CognixThreadView.appendDate(box,at,day);
    const row = element('article','message ' + m.role);
    row.dataset.id = m.id;
    row.id = 'message-' + m.id;
    row.tabIndex = -1;
    if (m.role === 'user') {
      row.setAttribute('aria-label',uiText('你')); const body = element('div','user-body');
      const bubble = element('div','bubble');
      if (m.files?.length) bubble.append(sentMaterials(chat,m));
      if (m.text) bubble.append(element('div','user-text',m.text));
      bubble.hidden = !bubble.childElementCount;
      body.append(bubble);
      const actions = element('div','message-actions');
      actions.setAttribute('role','group');
      actions.setAttribute('aria-label',uiText('用户消息操作','User message actions'));
      if (!m.inherited) addVersionControls(actions,chat,m);
      if (m.text?.trim()) actions.append(messageIconAction('copy',uiText('复制消息','Copy message'),() =>
        copyMessageText(m.text,uiText('已复制消息。','Message copied.'))));
      if (!m.inherited && !next?.threadLinks?.length) {
        const imageReply = next?.parentId === m.id && window.CognixMediaImages?.isResult(next) ? next : null;
        const edit = messageIconAction('edit',uiText('编辑消息'),() => {
          if (window.CognixPrivacy?.settings.historyEnabled === false) return;
          if (imageReply) window.CognixMediaImages.retry(chat,imageReply);
          else reviseTurn(chat,m);
        });
        edit.classList.add('user-edit');
        actions.append(edit);
      }
      if (actions.childElementCount) body.append(actions);
      row.append(body);
    } else {
      const content = element('div','message-content'), status = element('div','message-state');
      const footer = element('div','reply-footer');
      const metadata = element('div','reply-meta');
      metadata.id = row.id+'-metadata';
      footer.append(element('div','message-actions'),metadata);
      row.setAttribute('aria-labelledby',metadata.id+'-route');
      content.id = row.id+'-reply'; status.id = row.id+'-state';
      row.setAttribute('aria-describedby',content.id+' '+status.id);
      row.append(element('div','run-activity'),content,status,element('div','message-changes'),
        element('div','message-sources'),footer);
      updateAssistant(row,chat,m);
    }
    box.append(row);
    const boundaries = displayOrigin(m)?.dividers ??
      (m.inherited && !next?.inherited ? [{title:branchSourceTitle(chat)}] : []);
    for (const {harness,title} of boundaries) {
      if (!harness && !title) continue;
      const label = (displayOrigin(m)?.chat.historyOnly ? uiText('本地文字快照 · ','Local text snapshot · ') : '') + (harness ?
        uiText('已切换至 {agent}','Switched to {agent}',{agent:provider(harness).name}) :
        uiText('继承自 · {source}','Branched from · {source}',{source:title}));
      const divider = element('div','branch-divider');
      divider.setAttribute('role','separator');
      divider.setAttribute('aria-label',label);
      divider.append(element('span','',label));
      box.append(divider);
    }
  }
  return box;
}
function messageIconAction(icon,label,action) {
  const control = iconButton(icon,label,'icon-btn message-icon-action',action);
  control.removeAttribute('title');
  control.dataset.surfaceHint = label;
  return control;
}

async function copyMessageText(text,success) {
  try {await navigator.clipboard.writeText(text);notice(success,{tone:'success'});}
  catch {notice(uiText('无法访问剪贴板，请选中文字后复制。'),{tone:'error'});}
}

function addReplyMenu(actions,chat,message) {
  if (message.status !== 'done') return;
  const origin = displayOrigin(message);
  const entries = [];
  if (message.text) {
    entries.push({label:uiText('朗读回答','Read aloud'),icon:'speaker',action:() => window.CognixSpeech.read(chat,message)});
    if (!message.inherited) entries.push({label:uiText('从此回答开旁聊','Side chat from this reply'),icon:'chat',
      action:() => window.CognixChatActions.openSideChat(chat,message.id)});
  }
  if (!origin?.chat.historyOnly && (message.text || message.artifacts?.length)) entries.push({label:uiText('分享此回答','Share this answer'),icon:'link',
    action:() => window.CognixCollaboration.share({kind:'answer',id:origin?.chat.id || chat.id,message:origin?.message.id || message.id})});
  if (message.text && projectFor(chat) && !message.inherited) entries.push({label:uiText('保存为项目来源'),icon:'bookmark',
    get disabled() {return savingProjectAnswers.has(message);},action:() => saveProjectAnswer(chat,message)});
  if (message.text?.trim() && !window.CognixMediaImages?.isResult(message)) entries.push(
    {label:uiText('制作闪卡','Make flashcards'),icon:'layers',action:() => window.CognixFlashcards.fromReply(chat,message)},
    {label:uiText('制作测验','Make a quiz'),icon:'list',action:() => window.CognixQuiz.fromReply(chat,message)});
  if (!entries.length) return;
  const label = uiText('更多回复操作','More reply actions');
  const trigger = messageIconAction('more',label,() => window.CognixSurfaces.open(trigger,label,entries,{
    returnTo:() => selected()?.id === chat.id ? document.getElementById('message-'+message.id)?.querySelector('.reply-more') : null,
  }));
  trigger.classList.add('reply-more');
  trigger.setAttribute('aria-haspopup','menu');
  trigger.setAttribute('aria-controls','workspaceMenu');
  trigger.setAttribute('aria-expanded','false');
  trigger.addEventListener('keydown',event => {
    if (event.key !== 'ArrowDown' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    trigger.click();
  });
  actions.append(trigger);
}

function addVersionControls(actions,chat,message) {
  const versions = messageVersions(chat,message);
  if (versions.length < 2) return;
  const index = versions.indexOf(message);
  const picker = element('div','version-controls');
  picker.setAttribute('role','group');
  picker.setAttribute('aria-label',message.role === 'user' ? uiText('提问版本') : uiText('回答版本'));
  const previous = iconButton('chevron-left',uiText('上一版本'),'icon-btn',() => move(-1));
  const next = iconButton('chevron-right',uiText('下一版本'),'icon-btn',() => move(1));
  previous.disabled = index === 0;
  next.disabled = index === versions.length-1;
  picker.append(previous,element('span','version-count',(index+1)+' / '+versions.length),next);
  actions.append(picker);

  function move(offset) {
    if (activeIn(chat.id)) {notice(uiText('请先停止生成或等待回复结束。'));return;}
    const id = versions[index+offset].id;
    selectVersion(chat,id);
    render();
    const row = CognixThreadView.focusRow(id);
    const buttons = row?.querySelectorAll('.version-controls button');
    const focus = buttons?.[offset > 0 ? 1 : 0];
    (focus?.disabled ? buttons[1-(offset > 0 ? 1 : 0)] : focus)?.focus({preventScroll:true});
    $('announcer').textContent = uiText('已切换到版本 {version}。','Switched to version {version}.',{version:index+offset+1});
    save(true);
  }
}

function renderReplyMetadata(box,chat,reply) {
  const source = displayOrigin(reply);
  if (source) ({chat,message:reply} = source);
  const usage = reply.status === 'done' && CognixConversationTurn.normalizeUsage(reply.usage);
  const validTime = value => Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime());
  const finished = validTime(reply.finishedAt);
  const at = finished ? reply.finishedAt : reply.startedAt;
  const date = reply.status === 'done' && validTime(at) ? new Date(at) : null;
  const harness = window.CognixMediaImages?.isResult(reply) ? uiText('图像服务','Image service') :
    provider(reply.harness || chat.harness).name;
  const connection = reply.providerId && (reply.providerName || reply.providerId);
  const route = [harness,reply.model,reply.reasoningEffort].filter(Boolean).join(' · ');
  const legacyRemote = chat.id.startsWith('remote-run-') && !reply.providerId && reply.providerName &&
    chat.messages.find(item => item.role === 'assistant') === reply;
  const remoteHost = reply.remoteHostLabel || (legacyRemote ? reply.providerName : '');
  const host = remoteHost ? uiText('执行主机 · {host}','Executed on · {host}',{host:remoteHost}) : '';
  const inherited = reply.inherited && !branchSourceTitle(chat) ? uiText('来自原对话') : '';
  const locale = document.documentElement.lang;
  const signature = JSON.stringify([locale,date?.getTime(),finished,usage,route,connection,host,inherited]);
  if (box.dataset.metadata === signature) return;
  box.dataset.metadata = signature;
  const label = element('span','reply-route',[route,connection,host,inherited].filter(Boolean).join(' · '));
  label.id = box.id+'-route';
  label.title = label.textContent;
  if (!date && !usage && !connection && !host && !inherited) {
    box.replaceChildren(label);
    return;
  }

  const details = element('details','reply-meta-details');
  details.open = Boolean(box.firstElementChild?.open);
  const summary = element('summary','reply-meta-toggle');
  const facts = element('dl','reply-meta-facts');
  const number = new Intl.NumberFormat(locale);
  const tokens = value => number.format(value)+' token';
  function fact(kind,label,value) {
    const row = element('div','reply-meta-fact'); row.dataset.kind = kind;
    row.append(element('dt','',label),element('dd','',value));
    facts.append(row);
  }
  function breakdown(kind,label,values) {
    if (!values) return;
    const parts = [
      ['total',uiText('合计','total')], ['input',uiText('输入','input')], ['output',uiText('输出','output')],
      ['cacheRead',uiText('缓存读取','cache read')], ['cacheWrite',uiText('缓存写入','cache write')],
      ['reasoning',uiText('推理','reasoning')],
    ].filter(([key]) => values[key] !== undefined).map(([key,name]) => name+' '+number.format(values[key]));
    if (parts.length) fact(kind,label,parts.join(' · ')+' token');
  }
  if (date) {
    const time = element('time','reply-meta-time',new Intl.DateTimeFormat(locale,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(date));
    time.dateTime = date.toISOString();
    const exact = new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'long'}).format(date);
    const label = finished ? uiText('完成时间','Completed at') : uiText('开始时间','Started at');
    time.title = label+' · '+exact;
    time.setAttribute('aria-label',time.title);
    summary.append(time);
    fact('time',label,exact);
  }
  summary.append(label);
  if (usage?.turn?.total > 0) summary.append(element('span','reply-turn-total',
    uiText('本轮 {tokens}','Turn · {tokens}',{tokens:tokens(usage.turn.total)})));
  fact('route',uiText('运行配置','Run configuration'),route);
  if (connection) fact('provider',uiText('供应商','Provider'),connection);
  if (host) fact('origin',uiText('来源','Origin'),host);
  if (inherited) fact('ancestry',uiText('对话上下文','Conversation context'),inherited);
  breakdown('turn',uiText('本轮用量','Turn usage'),usage?.turn);
  breakdown('session',uiText('会话累计','Session cumulative'),usage?.session);
  if (usage?.contextUsed !== undefined) fact('context',uiText('上下文占用','Context used'),tokens(usage.contextUsed));
  if (usage?.modelContextWindow) fact('limit',uiText('模型上下文上限','Model context limit'),tokens(usage.modelContextWindow));
  summary.append(CognixIcon('chevron-right'));
  details.append(summary,facts);box.replaceChildren(details);
}

function updateAssistant(row,chat,m) {
  const bookmark = row.contains(document.activeElement) ? rememberMessageFocus() : null;
  const content = row.querySelector('.message-content'), status = row.querySelector('.message-state');
  const sources = row.querySelector('.message-sources');
  const actions = row.querySelector('.message-actions');
  if (m.research) window.CognixResearch.updateReport(m);
  row.dataset.state = m.status || '';
  const text = CognixConversationTurn.displayText(m);
  if (!window.CognixMarkdown) {
    if (content.textContent !== text) content.textContent = text;
    sources.replaceChildren();
  } else if (m.status === 'pending') {
    window.CognixMarkdown.renderStream(content,text);
    sources.replaceChildren();
  } else {
    window.CognixMarkdown.endStream(content);
    window.CognixAnswerResults.render(content,chat,m,sources);
  }
  if (window.CognixMediaImages?.isResult(m)) window.CognixMediaImages.renderResult(content,chat,m);
  content.hidden = !text && !content.childElementCount;
  const runtimeNote = m.threadLinks?.length && !m.inherited && m.status==='cancelled' && m.note==='已停止生成。' ?
    uiText('原对话已停止。请查看下方各线程的状态。','The original chat stopped. Check the individual thread statuses below.') :
    m.note || (m.status === 'pending' && !text ? uiText('正在等待回复…'):'');
  status.textContent = [m.contextNote,runtimeNote,m.artifactNote].filter(Boolean).join(' · ');
  status.classList.toggle('error',m.status === 'error');
  status.hidden = !status.textContent;
  CognixHandoffUI.showReceipt(status,m.handoffReceipt);
  CognixTasks.renderActivity(row.querySelector('.run-activity'),chat,m);
  CognixTasks.renderChanges(row.querySelector('.message-changes'),chat,m);
  renderReplyMetadata(row.querySelector('.reply-meta'),chat,m);
  window.CognixProjectThreadUI?.renderReply(row,chat,m);
  if (m.status === 'pending') {
    const key = JSON.stringify([m.research?.mode,document.documentElement.lang]);
    if (actions.dataset.pendingKey === key) {restoreMessageFocus(bookmark);return;}
    actions.dataset.pendingKey = key;
  } else delete actions.dataset.pendingKey;
  actions.replaceChildren();
  if (m.research) {
    const title = m.research.mode === 'report' ? uiText('研究报告','Research report') : uiText('研究记录','Research history');
    actions.append(button(title,'message-action research-record',() => window.CognixResearch.report(chat,m)));
  }
  if (m.text && m.status !== 'pending') actions.append(messageIconAction('copy',uiText('复制回复'),() =>
    copyMessageText(m.text,uiText('已复制回复。'))));
  if (m.status === 'pending') {restoreMessageFocus(bookmark);return;}
  if (!m.inherited) {
    const question = chat.messages.find(message => message.id === m.parentId);
    if (question?.role === 'user' && !m.threadLinks?.length) actions.append(messageIconAction('refresh',uiText('重试回复'),() =>
      window.CognixMediaImages?.isResult(m) ? window.CognixMediaImages.retry(chat,m) : reviseTurn(chat,question,true)));
    addVersionControls(actions,chat,m);
  }
  if (m.status === 'done' && m.text) actions.append(messageIconAction('branch',uiText('从这里继续'),() => {
    const origin = displayOrigin(m);
    branchFromReply(origin?.chat || chat,origin?.message.id || m.id);
  }));
  if (m.status === 'done' && !m.inherited) window.CognixChatActions.addFeedback(actions,chat,m);
  addReplyMenu(actions,chat,m);
  restoreMessageFocus(bookmark);
}
function renderFiles() {
  showMaterials(selected());
  renderProjectContext(selected());
}
function folderContext(chat) {
  return {id:chat.id,projectId:chat.projectId,cwd:chat.cwd,sideChat:Boolean(chat.sideChat)};
}
function renderWorkingDirectory(chat) {
  const project = projectFor(chat);
  const key = chat.threadWorkspace ? 'thread:'+chat.id : chat.projectId ? 'project:'+chat.projectId : chat.sideChat ? 'side:'+chat.id : 'workspace';
  if ((!chat.cwd || chat.threadWorkspace) && api && defaultWorkingDirectory?.key !== key) {
    const lookup = defaultWorkingDirectory = {key};
    api.workingDirectory(folderContext(chat)).then(directory => {
      lookup.directory = directory;
      if (defaultWorkingDirectory === lookup && selected()) renderWorkingDirectory(selected());
    }).catch(() => {});
  }
  const directory = (!chat.threadWorkspace && chat.cwd) || (defaultWorkingDirectory?.key === key ? defaultWorkingDirectory.directory : '');
  const choose = uiText('选择工作目录','Choose working folder');
  const override = Boolean(!chat.threadWorkspace && chat.cwd && chat.cwd !== project?.directory);
  const label = chat.cwd ? (chat.cwd.split(/[\\/]/).filter(Boolean).pop() || chat.cwd) :
    chat.projectId ? (project?.directory ? uiText('项目本机目录','Local project folder') : uiText('项目默认目录','Project default folder')) :
    chat.sideChat ? uiText('旁聊目录','Side chat folder') : choose;
  const control = $('pickFolder');
  control.parentElement.hidden = Boolean(chat.projectId);
  $('folderName').textContent = label;
  const status = $('folderScope');
  status.textContent = chat.cwd && project ? (override ? uiText('临时目录','Temporary') : uiText('项目默认','Project default')) : '';
  status.hidden = !status.textContent;
  const location = uiText('本机工作目录','Local working folder') + (directory ? ' · ' + directory : '');
  control.title = (!chat.threadWorkspace && chat.cwd) || (directory ? location : label);
  control.setAttribute('aria-label',choose + (directory ? ' · ' + location : label === choose ? '' : ' · ' + label));
  control.setAttribute('aria-description',[
    status.textContent,
    project && uiText('可为此对话临时改目录。项目默认目录可在项目设置中更改。',
      'Use a temporary folder for this chat, or change the default in project settings.'),
  ].filter(Boolean).join(' '));
  const clear = $('clearComposerFolder');
  clear.hidden = !override;
  clear.title = chat.projectId ? uiText('恢复项目默认目录','Restore project folder') :
    uiText('取消选择工作目录','Clear selected working folder');
  clear.setAttribute('aria-label',clear.title);
}
function renderComposerProject(chat) {
  const control = $('composerProject'), project = projectFor(chat);
  control.querySelector('span').textContent = project?.name || (chat.projectId ?
    uiText('项目不可用','Project unavailable') : uiText('选择项目','Choose project'));
  const action = project ? uiText('切换项目','Switch project') : uiText('选择项目','Choose project');
  control.title = project ? action + ' · ' + project.name : action;
  control.setAttribute('aria-label',control.title);
  const detach = $('detachComposerProject');
  detach.hidden = !chat.projectId;
  detach.title = chat.messages.length ? uiText('在项目外继续草稿','Continue the draft outside the project') :
    uiText('将此对话移出项目','Remove this chat from the project');
  detach.setAttribute('aria-label',detach.title);
  control.closest('.compose-context').setAttribute('aria-label',uiText('项目与工作目录','Project and working folder'));
}
// Browsing does not change the persisted draft, its attachments or its
// assistant binding. Accept the visible text only on edit, send or queue.
function acceptPromptHistory(chat) {
  const text = promptHistory.preview(chat);
  if (text === undefined) return;
  promptHistory.reset();
  chat.draft = text;
  delete chat.draftAssistant;
}

function syncSend() {
  composerPrediction?.sync();
  const c = selected();if (!c) return;
  renderDraftRecovery(c);
  const running = activeIn(c.id);
  $('composer').dataset.running = String(Boolean(running));
  const materials = permittedContextFiles(files(c),c);
  CognixApproval.composer(c,materials,running,reservations.has(c.id));
  const blockedImage = materials.some(f => f.kind === 'image' || f.kind === 'document') && !deliveryFor(c,materials).allowed;
  const recalled = promptHistory.preview(c);
  const sendButton = $('send');
  const stopping = Boolean(running && stoppingRuns.has(running.id));
  sendButton.disabled = !ready || reservations.has(c.id) || (running ? stopping : c.threadWorkspace?.unavailable ||
    composingChatId === c.id || jobsFor(c).length > 0 || blockedImage || (!(recalled ?? c.draft).trim() && !files(c).length));
  const mode = running ? 'stop' : 'send';
  const dictationSend = $('dictationSend');
  if (dictationSend) dictationSend.disabled = Boolean(running);
  if (sendButton.dataset.mode !== mode) {
    sendButton.dataset.mode = mode;
    sendButton.replaceChildren(CognixIcon(running ? 'stop' : 'arrow-up'));
  }
  const label = stopping ? uiText('正在停止…','Stopping…') :
    running?.reply?.threadLinks && window.CognixProjectThreads?.describe(c,running.reply).some(CognixProjectThreadState.active) ?
      uiText('停止等待，独立线程继续执行','Stop waiting and leave independent threads running') :
      running ? uiText('停止生成') : uiText('发送消息');
  sendButton.setAttribute('aria-label',label);
  sendButton.title = running ? label : label + ' (' + (window.CognixPreferences.current.sendKey === 'ctrl-enter' ? 'Ctrl+Enter' : 'Enter') + ')';
  for (const id of ['pickModel','pickHarness']) {
    $(id).disabled = !ready || reservations.has(c.id) || Boolean(running) || Boolean(c.messages.length && jobsFor(c).length);
  }
  const workspaceLocked = !canChangeChatWorkspace(c,running);
  for (const id of ['pickFolder','composerProject','detachComposerProject','clearComposerFolder']) $(id).disabled = workspaceLocked;
  CognixTasks.composer(c,running,recalled);
  window.CognixResearch?.sync(c,!ready || reservations.has(c.id) || Boolean(running));
  window.CognixNavigation?.refreshTabs();
}
function render({followThread = false} = {}) {
  const c = selected(); if (!c) return;
  // A compatible sibling may have just been added, or the CLI version changed.
  // Rebind only an unsent draft on the same provider. Never migrate history.
  if (!c.messages.length && c.providerId && !activeIn(c.id)) {
    const next = modelRouteForHarness(c,c.harness);
    if (next.providerId && next.providerId !== c.providerId) {
      Object.assign(c,next);
      save();
    }
  }
  window.CognixMedia?.syncChat(c.id);
  const reading = CognixThreadView.capture();
  window.CognixWorkspace?.sync(c);
  renderSidebar();
  const displayTitle = !c.messages.length && c.title === '新对话' ? uiText('新对话') : displayChatTitle(c);
  const title = $('pageTitle'), continued = isContinuationChat(c);
  title.replaceChildren(element('span','page-title-text',displayTitle));
  if (continued) title.prepend(chatContinuationIcon());
  title.title = continued ? displayTitle+' · '+chatContinuationLabel() : displayTitle;
  if (continued) title.setAttribute('aria-description',chatContinuationLabel());
  else title.removeAttribute('aria-description');
  document.title = displayTitle + ' · CogniX';
  $('archivedChat').hidden = !c.archived;
  const empty = !c.messages.length && !displayConversationPath(c).length;
  $('findInChat').disabled = empty;
  renderWorkingDirectory(c);
  renderComposerProject(c);
  CognixHandoffUI.composer(c);
  const draftText = promptHistory.preview(c) ?? c.draft;
  if (composingChatId !== c.id && $('prompt').value !== draftText) $('prompt').value = draftText;
  const p = provider(c.harness);
  providerMark(p,$('currentMark'));
  $('currentHarness').textContent = p.name;
  $('pickHarness').title = p.name + ' · ' + statusInfo(p).text;
  $('pickHarness').setAttribute('aria-label',uiText('智能体','Harness') + ' · ' + $('pickHarness').title);
  renderModelButton(c);
  const canvas = $('canvas');
  if (!empty && canvas.classList.contains('is-empty')) canvas.scrollTop = 0;
  canvas.classList.toggle('is-empty',empty);
  $('welcome').hidden = $('homeDetails').hidden = !empty;
  $('threadPane').hidden = empty;
  window.CognixChatActions.renderSideChat(c);
  renderMessages(reading,followThread);renderFiles();syncSend();
  CognixThreadView.restore(c.id,reading,followThread);
  window.CognixChatSearch.sync();
  window.CognixFirstConnection?.sync();
  window.CognixNavigation?.sync();
  CognixTasks.sync();
}
function positionComposerDialog() {
  const modal = $('modal');
  if (!composerAnchor?.getClientRects().length || !modal.open) return;
  const gap = 8, viewport = document.documentElement;
  const buttonBox = composerAnchor.getBoundingClientRect();
  const width = modal.offsetWidth;
  const availableAbove = buttonBox.top - gap * 2;
  const availableBelow = viewport.clientHeight - buttonBox.bottom - gap * 2;
  const needed = modal.scrollHeight + modal.offsetHeight - modal.clientHeight;
  const above = availableAbove >= needed || availableAbove >= availableBelow;
  const height = Math.max(0,above ? availableAbove : availableBelow);
  const effort=modal.querySelector('.model-effort-field');
  const firstRows=effort ? effort.getBoundingClientRect().bottom-modal.getBoundingClientRect().top+modal.scrollTop+gap : 168;
  // The model list can shrink to almost nothing between its search field and footer.
  // Give the whole viewport to the list when the anchored space is too short.
  if (height < Math.min(needed,firstRows) || (height < 250 && modal.querySelector('.picker-options'))) {
    modal.dataset.side = 'sheet';
    return;
  }
  const aligned = composerAnchor.closest('.compose-actions') ? buttonBox.right - width : buttonBox.left;
  modal.style.setProperty('--picker-height',height+'px');
  modal.style.setProperty('--picker-left',Math.max(gap,Math.min(aligned,viewport.clientWidth-width-gap))+'px');
  modal.style.setProperty('--picker-edge',above ? (viewport.clientHeight-buttonBox.top+gap)+'px' : (buttonBox.bottom+gap)+'px');
  modal.dataset.side = above ? 'above' : 'below';
}
const composerDialogResize = new ResizeObserver(positionComposerDialog);
function setComposerAnchor(anchor) {
  composerDialogResize.disconnect();
  composerAnchor?.setAttribute('aria-expanded','false');
  composerAnchor = anchor?.getClientRects().length ? anchor : null;
  $('modal').toggleAttribute('data-composer-popover',Boolean(composerAnchor));
  if (composerAnchor) {
    composerAnchor.setAttribute('aria-expanded','true');
    composerDialogResize.observe($('modalBody'));
    composerDialogResize.observe($('composer'));
  }
}
function openModal(title,build,{anchor,surface,dismiss} = {}) {
  window.CognixSurfaces.dismiss();
  window.CognixSurfaces.hideTip();
  if (!$('modal').open) modalFocus = document.activeElement;
  modalDismiss = dismiss;
  setComposerAnchor(anchor);
  $('modal').dataset.surface = surface || 'dialog';
  $('modalTitle').textContent = title;$('modalBody').replaceChildren();build($('modalBody'));
  if (!$('modal').open) $('modal').showModal();
  positionComposerDialog();
  const content = $('modalBody');
  const focus = content.querySelector('[data-modal-focus]') ||
    [...content.querySelectorAll('input:enabled,select:enabled,button:enabled,textarea:enabled')]
      .find(control => control.getClientRects().length);
  (focus || $('closeModal')).focus();
}
function closeModal(){ $('modal').close(); }
function harnessAvailable(id) {
  const data = availability.get(id);
  return data?.available === true && data.update?.state !== 'missing';
}
function harnessUnavailableMessage(id) {
  return provider(id).name + uiText(' 暂不可用，请先在「智能体管理」中下载或检查 CLI。',
    ' is unavailable. Download or check the CLI in Agent management first.');
}
function statusInfo(p) {
  const data = availability.get(p.id);
  const ok = harnessAvailable(p.id), missing = data?.update?.state === 'missing';
  return {ok, text:data ? (ok ? uiText('已检测到'):missing ? uiText('未下载','Not downloaded'):uiText('不可用')) : uiText('未检测'),
    detail:[data?.detail || detectionError, data?.version].filter(Boolean).join(' · ')};
}
async function detect() {
  if (!api) {detectionError = uiText('请在 CogniX 桌面应用中检测本机 CLI。');return;}
  try {
    const rows = await api.listHarnesses(); availability = new Map(rows.map(r => [r.id,r]));detectionError = '';
    composerNativeCatalog=undefined;
  } catch(e) {availability.clear();detectionError = String(e.message || e);}
  for (const controls of document.querySelectorAll('dialog[open] :is(.model-limits,.preference-approval-defaults,.harness-options)'))
    controls.dispatchEvent(new Event('cognix:harness-catalog'));
  if (selected()) {renderModelButton(selected());renderFiles();syncSend();CognixTasks.sync();}
}
function providerRow(p,click) {
  const row = click ? button('','provider-row',click):element('div','provider-row');
  const info = element('span','provider-info');
  info.append(element('b','',p.name));row.append(providerMark(p),info,element('span','provider-status'));
  updateProviderRow(row,p);
  return row;
}
function updateProviderRow(row,p) {
  const status = row.querySelector('.provider-status'), {ok,text} = statusInfo(p);
  status.classList.toggle('ok',ok);
  status.textContent = text;
  if (row.matches('button')) row.disabled = !ok;
}
// Only explicit agent or model choices may add a route. The store rechecks
// the source revision, model restrictions and origin before writing.
async function ensureAgentConnection(row,model,harness) {
  if (!harnessAvailable(harness)) return;
  const owner = routeOwner(row.id);
  const version = availability.get(harness)?.version || '';
  const created = await api.providers.ensureProtocol(row.id,row.revision,model,harness,version);
  if (!created) return;
  await refreshProviderConnections();
  const target = chatConnection(created.id);
  if (harnessAvailable(harness) && target && target.revision === created.revision &&
      routeOwner(target.id) === owner && canUseConnection(harness,target) &&
      enabledModels(target,harness).some(entry => entry.id === model)) return target;
}

async function directAgentRoute(chat,harness) {
  if (!harnessAvailable(harness)) return;
  const recent = recentAgentRoutes.get(harness), saved = state.modelDefaults[harness];
  const source = chatConnection(chat.providerId);
  const isApi = row => !row.kind || row.kind === 'api';
  const available = (row,model) => row && canUseConnection(harness,row) &&
    enabledModels(row,harness).some(entry => entry.id === model);
  if (chat.providerId && (!source || source.revision !== chat.providerRevision ||
      !enabledModels(source).some(entry => entry.id === chat.model))) return;
  // Try the active model on Gemini or Chat first. Preparing a different model must still leave
  // the final choice to the user, even when the catalog has just one match.
  let row = source, model = chat.model, needsModelChoice = false;
  if (harness === 'antigravity' && source && isApi(source)) {
    const models = source.models.filter(item => item.enabled !== false &&
      (CognixModelCapabilities.modelAllowsProtocol({protocol:'openai-chat'},item) ||
       CognixModelCapabilities.antigravityApiModel(item.id) &&
       CognixModelCapabilities.modelAllowsProtocol({protocol:'gemini'},item)));
    if (!models.some(item => item.id === model)) {
      model = models[0]?.id;
      needsModelChoice = true;
    }
  }
  const nativeFallback = !apiProtocols(harness).length ||
    (harness === 'zcode' || harness === 'antigravity') && (!source || !isApi(source)) ||
    harness === 'antigravity' && !model;
  if (nativeFallback || !source || !isApi(source)) {
    for (const prior of [recent,saved]) {
      if (nativeFallback && prior && !prior.providerId) return routeSettings({...prior,harness});
      const previous = prior && chatConnection(prior.providerId);
      if (previous && previous.revision === prior.providerRevision && available(previous,prior.model))
        return routeSettings({...prior,harness});
    }
    if (nativeFallback) return routeSettings({harness});
    // With no current API connection, only infer an unambiguous provider.
    // Subscription tokens and CLI logins cannot be copied to another agent.
    if (source) return;
    const candidates = connectionCatalog.providers.filter(item => !item.ownerId &&
      (isApi(item) || canUseConnection(harness,item)) && enabledModels(item).length);
    if (candidates.length !== 1) return;
    row = candidates[0];
    const models = enabledModels(row);
    if (!models.some(entry => entry.id === model)) {
      needsModelChoice = models.length > 1;
      // If the only provider needs a new protocol, prepare it before
      // presenting its models. Never pick the first of several on send.
      model = models.find(entry => !entry.protocols || entry.protocols.some(type => apiProtocols(harness).includes(type)))?.id;
      if (!model) return;
    }
  }
  if (!available(row,model)) {
    const owner = routeOwner(row.id);
    const sibling = compatibleConnections(harness).find(item => routeOwner(item.id) === owner && available(item,model));
    if (sibling) row = sibling;
    else {
      if (!isApi(row)) return;
      row = await ensureAgentConnection(row,model,harness);
      if (!row) return;
    }
  }
  if (needsModelChoice) return;
  const keepEffort = model === chat.model && chat.reasoningEffort &&
    modelDetails(harness,row.id,model).levels.includes(chat.reasoningEffort);
  return routeSettings({harness,providerId:row.id,providerRevision:row.revision,model,
    reasoningEffort:keepEffort ? chat.reasoningEffort : ''});
}

async function switchAgent(harness,list) {
  const chat = selected();
  if (!chat || list.hasAttribute('aria-busy') || !harnessAvailable(harness)) return;
  if (chat.harness === harness) {closeModal();return;}
  const {id,headId,contextStart} = chat, original = turnRoute(chat);
  const unchanged = () => {
    const current = selected();
    return current?.id === id && current.headId === headId && (current.contextStart || 0) === (contextStart || 0) &&
      CognixStateSync.equal(turnRoute(current),original) && !activeIn(id) && !jobsFor(current).length;
  };
  const commit = changes => {
    if (!harnessAvailable(harness)) {
      closeModal();notice(harnessUnavailableMessage(harness));return false;
    }
    if (!unchanged()) {
      closeModal();
      notice(uiText('对话正在处理任务或已变化，请稍后重新切换。','The chat is busy or has changed. Try switching again.'));
      return false;
    }
    const current = selected(), route = routeSettings({...changes,harness});
    closeModal();
    // A continuation with no local turns is still a draft. Reuse it when
    // trying several CLIs, without retaining any pending native session fork.
    if (current.messages.every(message => message.inherited)) {
      pendingForks.delete(current.id);
      updateSettings(route,{sameModel:true});
    } else continueChat(current,headId,route,{copyDraft:true,carry:true});
    return true;
  };
  const use = route => {
    const row = chatConnection(route.providerId);
    if (route.providerId && (!row || !canUseConnection(harness,row) || row.revision !== route.providerRevision ||
        !enabledModels(row,harness).some(model => model.id === route.model))) return false;
    return commit(route);
  };
  const choose = () => editModel('models',{},{harness,use,manage});
  const manage = () => openProviderSettings({selectedId:'',harness,onUse:use,agentSwitch:{
    useNative:harness === 'deepseek' ? null : () => commit({}),
    saved:owner => {
      const rows = compatibleConnections(harness).filter(row => routeOwner(row.id) === owner && enabledModels(row,harness).length);
      const matching = rows.find(row => enabledModels(row,harness).some(m => m.id === chat.model));
      const row = matching || rows[0];
      if (!row) return false;
      const models = enabledModels(row,harness);
      if (!matching && (models.length > 1 || rows.length > 1)) {choose();return true;}
      return use({providerId:row.id,providerRevision:row.revision,model:matching ? chat.model : models[0].id});
    },
  }});
  list.setAttribute('aria-busy','true');
  const open = () => list.isConnected && $('modal').open && harnessAvailable(harness);
  try {
    await refreshProviderConnections();
    if (!open()) return;
    if (!unchanged()) {closeModal();notice(uiText('请等待当前任务完成后再切换。','Wait for the current task to finish before switching.'));return;}
    const route = await directAgentRoute(chat,harness);
    if (!open()) return;
    if (route && use(route)) return;
    if (!open()) return;
    if (compatibleConnections(harness).some(row => enabledModels(row,harness).length)) choose();
    else manage();
  } catch (error) {
    if (open()) {closeModal();notice(error.message);}
  } finally {
    list.removeAttribute('aria-busy');
  }
}
function chooseHarness() {
  openModal(uiText('选择智能体'),body => {
    const list = element('div','harness-options');
    const manage = button(uiText('智能体管理','Agent management'),'picker-advanced',showManager);
    if (selected().messages.length) body.append(element('p','modal-note',uiText('保留对话和草稿，首次发送时按「上下文与继承」设置交接。','Keeps your chat and draft. The first message uses your context and handoff settings.')));
    for (const p of providers) {
      const row = providerRow(p,() => switchAgent(p.id,list));
      const current = p.id === selected().harness;
      row.setAttribute('aria-pressed',String(current));
      if (current) {
        if (!row.disabled) row.dataset.modalFocus = '';
        row.append(CognixIcon('check'));
      }
      list.append(row);
    }
    list.addEventListener('cognix:harness-catalog',() => {
      const focused = document.activeElement;
      const wasEmpty = !list.querySelector('button:enabled');
      providers.forEach((p,index) => updateProviderRow(list.children[index],p));
      if ((list.contains(focused) && focused.disabled) || (wasEmpty && focused === manage))
        (list.querySelector('button:enabled[aria-pressed=true]') || list.querySelector('button:enabled') || manage).focus();
    });
    list.addEventListener('keydown',event => {
      const choices = [...list.querySelectorAll('button:enabled')];
      const position = choices.indexOf(event.target);
      const next = {ArrowUp:(position+choices.length-1)%choices.length,ArrowDown:(position+1)%choices.length,Home:0,End:choices.length-1}[event.key];
      if (position < 0 || next === undefined) return;
      event.preventDefault();
      choices[next].focus();
    });
    body.append(list,manage);
  },{anchor:$('pickHarness')});
}
function showManager() {
  CognixPreferences.open(null,{page:'agents'});
}
function refreshAgentSettings() {
  const slot = $('settings-section-agents')?.querySelector('.settings-page-body');
  if (!slot?.hasChildNodes()) return;
  const focused = slot.contains(document.activeElement) ? document.activeElement : null;
  slot.replaceChildren();
  renderAgentManager(slot);
  if (focused) (document.getElementById(focused.id) || $('settings-section-agents-title')).focus();
}
function renderAgentManager(body) {
  const groups = new Map();
  const accountHints = {
    gemini:['Google 账号登录适用于持有有效 Gemini Code Assist 许可的组织账号。个人免费、Pro 和 Ultra 账号请使用 Antigravity。',
      'Google sign-in is available to organization accounts with an active Gemini Code Assist license. Personal free, Pro and Ultra accounts use Antigravity.'],
    stepcode:['Step Plan 订阅可在官方 CLI 登录时选择对应的国内或海外站点。开放平台 API Key 单独计费。',
      'Sign in through the official CLI on the China or international site where you have Step Plan. Platform API keys are billed separately.'],
    antigravity:['可在官方 CLI 登录 Google，或使用 Gemini API 和 OpenAI Chat Completions。切换时可为百炼等供应商自动添加同名模型的 Chat 连接。',
      'Sign in with Google in the CLI or use Gemini API or OpenAI Chat Completions. Switching can add a Chat route for the same model on providers such as Bailian.'],
    deepseek:['官方 dsh 独立运行包目前提供预览版。请在「模型设置」中添加 API 连接并选择模型。Mac 需要 macOS 14 或更新版本。',
      'The standalone dsh runtime is in preview. Add an API connection and select a model in Model settings. Requires macOS 14 or later on Mac.'],
    claude:['可在独立的官方 CLI 中登录，或添加 Anthropic Messages 连接。最新通道比稳定版更早获得更新。',
      'Sign in through the managed CLI or add an Anthropic Messages connection. Latest receives updates ahead of Stable.'],
    zcode:['可在模型设置中添加 OpenAI Chat、Responses 或 Anthropic Messages 连接。也可在官方 CLI 登录 GLM Coding Plan。',
      'Add an OpenAI Chat, Responses or Anthropic Messages connection in Model settings, or sign in to a GLM Coding Plan in the CLI.'],
  };
  if (api?.checkHarnessUpdate) body.append(element('p','preference-scope',uiText(
    '只下载你要用的 CLI。每个 CLI 都可以单独检查更新，安装和更新只改动 CogniX 管理的副本。',
    'Download only the CLIs you need. Check each one for updates independently. Installs and updates affect only the copy managed by CogniX.')));
  for (const [openSource, key, zh, en, hint, english] of [
    [true,'open','开源智能体管理','Open-source agent management','按 CLI 运行时的源码和许可分类。模型与账号可在「模型设置」中配置。',
      'Grouped by the CLI runtime’s source and license. Configure models and accounts in Model settings.'],
    [false,'closed','闭源智能体管理','Closed-source agent management','闭源 CLI 不随应用提供。选择安装后，可在 CogniX 中使用独立账号和会话目录。',
      'Closed-source CLIs are optional downloads. Install one to use it with a separate account and session directory in CogniX.'],
  ]) {
    const section = element('section','agent-management-group');
    const title = element('h4','',uiText(zh,en));
    title.id = 'preference-'+key+'-agents-heading';title.tabIndex = -1;
    section.setAttribute('aria-labelledby',title.id);
    section.append(title,element('p','preference-scope',uiText(hint,english)));
    body.append(section);groups.set(openSource,section);
  }
  for (const p of providers) {
    const detected = availability.get(p.id);
    const section = groups.get(detected?.openSource);
    if (!section) continue;
    const r = element('div','manager-row'),row=providerRow(p);r.dataset.harness=p.id;r.append(row);
    if (!['codex','deepseek'].includes(p.id) && api?.openHarnessLogin && detected.available) {
      const launch=button(p.managedOnly ? uiText('打开独立 CLI 登录','Sign in to managed CLI') : uiText('打开官方 CLI'),'login-btn',async () => {
        launch.disabled=true;
        let message='已请求打开官方 CLI，请在新窗口中完成登录。';
        const chat = selected();
        try {await api.openHarnessLogin(p.id, p.id === 'gemini' && chat ? {chatId:chat.id,cwd:chat.cwd,projectId:chat.projectId} : undefined);}
        catch(e) {message=e.message || '无法打开官方 CLI。';}
        let feedback=r.querySelector('.login-feedback');
        if (!feedback) {feedback=element('p','provider-detail login-feedback');feedback.setAttribute('role','status');r.append(feedback);}
        feedback.textContent=message;launch.disabled=false;
      });
      row.append(launch);
    }
    if (p.managedOnly) r.append(element('p','provider-detail',
      uiText('官方 CLI 由 CogniX 独立安装，登录和会话存放在独立目录。',
        'CogniX manages its own official CLI, sign-in, and session data.')));
    if (accountHints[p.id]) r.append(element('p','provider-detail',uiText(...accountHints[p.id])));
    window.CognixHarnessUpdates?.append(r,p,detected,async () => {
      await detect(); if ($('modal').open) refreshAgentSettings();
    });
    const info = statusInfo(p).detail;if (info) r.append(element('p','provider-detail',info));section.append(r);
  }
  const setup = button(uiText('配置聊天连接','Set up a chat connection'),'dialog-btn',() => {
    CognixFirstConnection.open(undefined,{back:() => CognixPreferences.open(setup.id,{page:'agents'})});
  });
  setup.id = 'manageConnectionSetup';body.append(setup);
  if (api?.extensions) {
    const manager = button(uiText('扩展与助手'),'dialog-btn',() => window.CognixExtensions.open());
    manager.id = 'manageExtensions'; body.append(manager);
  }
  if (api?.providers) {
    const settings = button(uiText('模型设置','Model settings'),'dialog-btn');
    settings.id = 'manageProviders';settings.dataset.settingsPage = 'providers';body.append(settings);
  }
  if (api?.accountUsage && selected()) {
    body.append(button(uiText('账号、套餐与额度','Account, plan and limits'),'dialog-btn',() => {
      const {harness,providerId,id:chatId}=selected();
      CognixAccountUsage.open({harness,providerId,chatId},{back:showManager});
    }));
  }
  const actions = element('div','dialog-actions');
  const retry = button(uiText('重新检测'),'dialog-btn',async () => {
    retry.disabled = true; retry.textContent = uiText('检测中…');await detect();
    if (retry.isConnected && $('modal').open) refreshAgentSettings();
  });
  actions.append(retry);body.append(actions);
}
const modelPattern = CognixModelCapabilities.modelIdPattern();

function contextPreview(exchanges) {
  const details = element('div','context-preview');
  for (const {user,assistant} of exchanges) {
    details.append(element('strong','',uiText('你','You')),element('div','context-text',user),
      element('strong','',uiText('回复','Reply')),element('div','context-text',assistant));
  }
  details.tabIndex = 0;
  details.setAttribute('aria-label',uiText('将带入的对话文字','Conversation excerpts to include'));
  return details;
}

function branchExchanges(chat, headId) {
  return sideChatContext(chat,headId).map(pair =>
    ({...pair,harness:pair.harness || chat.harness}));
}

function supportsSessionCompact(chat) {
  const caps = CognixModelCapabilities.cliCapabilities(chat.harness,availability.get(chat.harness)?.version);
  return caps.compact && (chat.harness !== 'qwen' || (chatConnection(chat.providerId)?.kind !== 'qwen-subscription' &&
    ['ask','auto-edit','auto'].includes(CognixApproval.composerMode(chat,[],{peek:true}).mode)));
}

function nativeForkMode(source,branch,ref) {
  if (!source || activeIn(source.id) || source.threadWorkspace && source.id!==branch.id) return;
  const caps = CognixModelCapabilities.cliCapabilities(branch.harness,availability.get(branch.harness)?.version);
  const connection = chatConnection(branch.providerId);
  if (!caps.fork || connection?.kind === 'qwen-subscription') return;
  if (branch.harness === 'qwen' && caps.fork === 'turn' &&
      !['ask','auto-edit','auto'].includes(CognixApproval.composerMode(branch,[],{peek:true}).mode)) return;
  const route = {...branch,providerRevision:connection?.revision};
  const target = ref.replayQuestionId ? nativeReplaySource(source,ref,route) :
    nativeForkSource(source,branch,ref,route,undefined,caps.modelFork);
  if (!target || (caps.fork === 'turn') !== Boolean(target.lastTurnId)) return;
  const original = source.messages.find(m=>m.id===ref.replyId);
  if (target.sourceModel || original.nativeProfileModel) {
    if (!caps.modelFork || !connection || connection.kind && connection.kind !== 'api') return;
    const ids = new Set(enabledModels(connection).map(m=>m.id));
    if (![branch.model,source.model,original.nativeProfileModel].every(id=>!id || ids.has(id))) return;
  }
  return target;
}

function availableFork(chat) {
  const ref = pendingForks.get(chat.id);
  if (!ref || chat.contextStart || !chat.messages.length || !chat.messages.every(m=>m.inherited)) return;
  const source = state.chats.find(c=>c.id===ref.chatId);
  if (nativeForkMode(source,chat,ref)) return ref;
}

function renderDraftRecovery(chat) {
  let trigger=$('recoverWorkspaceDraft');
  if (!chat.threadWorkspace?.unavailable || (!chat.draft && !files(chat).length) ||
      window.CognixPrivacy?.settings.historyEnabled===false) {
    if (trigger) trigger.hidden=true;
    return;
  }
  if (!trigger) {
    trigger=button('','compose-context-action',recoverWorkspaceDraft);
    trigger.id='recoverWorkspaceDraft';
    trigger.setAttribute('aria-haspopup','dialog');
    $('previewHandoff').before(trigger);
  }
  trigger.textContent=uiText('取回草稿','Recover draft');
  trigger.hidden=false;
  trigger.disabled=!ready || jobsFor(chat).length>0 || reservations.has(chat.id);
}

function recoverWorkspaceDraft() {
  const chat=selected(), project=projectFor(chat);
  if (!chat?.threadWorkspace?.unavailable || (!chat.draft && !files(chat).length) ||
      window.CognixPrivacy?.settings.historyEnabled===false) return;
  if (!project) return notice(uiText('原项目不可用，草稿和附件仍保留在此对话。','Project unavailable. The draft and attachments remain here.'));
  const cwd=project.directory || '';
  const snapshot=()=>({draft:chat.draft,files:files(chat),assistant:chat.draftAssistant,route:routeSettings(chat)});
  const before=structuredClone(snapshot());
  confirmOriginalProject(chat,()=>{
    const target=projectFor(chat);
    if (!chat.threadWorkspace?.unavailable || !target || (target.directory || '')!==cwd ||
        window.CognixPrivacy?.settings.historyEnabled===false ||
        jobsFor(chat).length || reservations.has(chat.id) || !CognixStateSync.equal(before,snapshot()))
      return notice(uiText('草稿或项目已变化，请重试。','The draft or project changed. Please try again.'));
    const next=createChat({...before.route,projectId:chat.projectId,cwd});
    if (chat.scene) next.scene=chat.scene;
    next.draft=before.draft;
    if (before.files.length) pendingFiles.set(next.id,before.files);
    if (before.assistant) next.draftAssistant=before.assistant;
    state.chats.unshift(next);
    openChat(next.id);
    void save(true);
  },true);
}

function confirmOriginalProject(chat,proceed,copyDraft=false) {
  const {headId,projectId,cwd}=chat;
  openModal(uiText('回到原项目创建新对话？','Create a new chat in the original project?'),body=>{
    body.append(element('p','modal-note',copyDraft ? uiText(
      '将草稿和附件复制到原项目的新对话，不会自动发送。原草稿仍保留在这里。新对话不沿用工作副本或 CLI 会话，后续任务可能直接修改原项目。',
      'Copy the draft and attachments to a new chat in the original project without sending. The original draft stays here. The new chat will not reuse the workspace or CLI session. Future tasks may edit the original project.') :
      uiText('新对话将使用原项目目录，不带入工作副本中的文件或 CLI 会话。此后运行的任务可能直接修改原项目。',
      'The new chat will use the original project. Files from the separate folder and the CLI session stay here. Future tasks may edit the original project.')));
    const actions=element('div','dialog-actions');
    actions.append(button(uiText('取消','Cancel'),'dialog-btn',closeModal),
      button(uiText('在原项目继续','Continue in project'),'dialog-btn primary',()=>{
        closeModal();
        if (selected()!==chat || chat.headId!==headId || chat.projectId!==projectId || chat.cwd!==cwd || activeIn(chat.id))
          return notice(uiText('对话已变化，请重试。','The chat changed. Please try again.'));
        proceed();
      }));
    body.append(actions);
  });
}

function branchFromReply(chat, headId,confirmed = false) {
  if (chat.threadWorkspace && !confirmed) return confirmOriginalProject(chat,()=>branchFromReply(chat,headId,true));
  const next = createChat(chat);
  next.title = continuationTitle(chat,uiText('新分支 · ','New branch · '),uiText('新对话','New chat'));
  if (chat.scene) next.scene = chat.scene;
  if (chat.sideChat) next.sideChat = {...chat.sideChat};
  inheritExchanges(next,branchExchanges(chat,headId),uid,chat);
  linkDisplayHistory(next,chat,headId);
  if (!chat.threadWorkspace) pendingForks.set(next.id,{chatId:chat.id,replyId:headId});
  state.chats.unshift(next);
  window.CognixNavigation.openConversation(next.id,{newTab:true});
  void save(true);
}

function continueChat(current,headId,route,{copyDraft,carry,remember,fork,exchanges,confirmed} = {}) {
  if (current.threadWorkspace && !confirmed) return confirmOriginalProject(current,()=>
    continueChat(current,headId,route,{copyDraft,carry,remember,exchanges,confirmed:true}));
  const next = createChat({...route,cwd:current.cwd,projectId:current.projectId});
  if (current.scene) next.scene = current.scene;
  if (current.sideChat) next.sideChat = {...current.sideChat};
  if (copyDraft) {
    next.draft = current.draft;
    const directFiles = files(current).filter(f => !f.projectContext);
    if (directFiles.length) pendingFiles.set(next.id,directFiles);
  }
  if (carry && currentWorkspacePath(current,headId).length) {
    next.title = continuationTitle(current,uiText('续聊 · ','Continue · '),uiText('新对话','New chat'));
    inheritExchanges(next,exchanges || branchExchanges(current,headId),uid,current);
    linkDisplayHistory(next,current,headId);
    if (fork) pendingForks.set(next.id,fork);
  }
  rememberAgentSwitch(current,next);
  if (remember) rememberModelRoute(next);
  state.chats.unshift(next);
  openChat(next.id);
  save(true);
}

function chooseBranch(chat, headId, changes, {remember=false,asDefault=false,nativeHistory=true} = {}) {
  if (activeIn(chat.id)) {notice(uiText('请先停止生成或等待回复结束。','Stop generating or wait for the current reply to finish.'));return;}
  const inPlace = !chat.messages.length;
  if (!inPlace && changes && jobsFor(chat).length) {notice(uiText('请先完成导入或移除失败的材料。','Finish importing or remove failed attachments first.'));return;}
  const exchanges = branchExchanges(chat,headId);
  const keepDisplay = !inPlace && currentWorkspacePath(chat,headId).length > 0;
  const settings = {...chat,...changes};
  const source = routeSettings(chat);
  const originalRoute = turnRoute(chat);
  const contextStart = chat.contextStart || 0;
  const sourceChanged = () => {
    const current = selected();
    return current?.id !== chat.id || current.headId !== headId || activeIn(chat.id) ||
      (current.contextStart || 0) !== contextStart || !CognixStateSync.equal(turnRoute(current),originalRoute);
  };
  openModal(inPlace ? uiText('切换智能体','Switch agent') : uiText('从这里继续','Continue from here'),body => {
    const form = element('form','branch-form');
    const harnessLabel = element('label','model-heading',uiText('智能体','Agent'));
    const harness = element('select','modal-input');
    harness.id = 'branchHarness'; harnessLabel.htmlFor = harness.id;
    function refreshAgents(selectedId) {
      harness.replaceChildren(...providers.map(p => {
        const status = statusInfo(p);
        const option = element('option','',p.name + ' · ' + status.text);
        option.value = p.id;
        option.disabled = !status.ok;
        return option;
      }));
      harness.value = selectedId;
    }
    refreshAgents(settings.harness);
    const modelLabel = element('label','model-heading',uiText('模型 ID','Model ID'));
    const model = element('input','modal-input');
    model.id = 'branchModel'; modelLabel.htmlFor = model.id;
    model.value = settings.providerId ? '' : settings.model; model.placeholder = uiText('留空使用所选智能体的默认模型','Leave blank for the agent default');
    model.maxLength = 256; model.pattern = modelPattern;
    const connection = element('div');
    const add = button(uiText('添加 API 供应商','Add API provider'),'login-btn',addConnection);
    add.id = 'branchAddProvider';
    const tools = element('div','branch-connection-tools');
    const hint = element('p','modal-note');hint.setAttribute('role','status');
    const feedback = element('p','form-error');feedback.setAttribute('role','status');
    const controls=modelControls({context:{cwd:settings.cwd,projectId:settings.projectId},nativeInput:model});
    const choices = new Map([[source.harness,source]]);
    let chosen, previousHarness = settings.harness, refreshHistory = () => {};
    const setupPicker = () => {
      const draft = chosen ? {...chosen,...controls.selection(),harness:previousHarness} : settings;
      choices.set(draft.harness,draft);
      const start = choices.get(harness.value) || suggestedAgentRoute(draft,harness.value);
      previousHarness = harness.value;
      model.pattern = CognixModelCapabilities.modelIdPattern(harness.value);
      model.value = start.providerId ? '' : start.model || '';
      const protocols = apiProtocols(harness.value);
      add.hidden = !api?.providers || !protocols.length;
      const picker = connectionPicker(harness.value,start.providerId,start.model,selection => {
        chosen = selection;
        feedback.textContent='';
        modelLabel.hidden = model.hidden = model.disabled = Boolean(chosen.providerId) || harness.value==='deepseek';
        const target=chosen.providerId ? chosen.model : model.value.trim();
        const sameRoute=(start.providerId || '')===chosen.providerId && (start.providerRevision || '')===chosen.providerRevision && start.model===target;
        controls.update(harness.value,chosen.providerId,target,sameRoute ? start.reasoningEffort : '');
        const row = chatConnection(chosen.providerId);
        const needsConnection = !chosen.providerId && protocols.length &&
          !compatibleConnections(harness.value).some(item => enabledModels(item).length);
        const options = protocols.map(id => connectionCatalog.protocols.find(p => p.id===id)?.name || id).join(' / ');
        hint.textContent = needsConnection ? uiText('没有可用的模型连接。可添加以下协议的供应商','No compatible connection. Add a provider for')+' · '+options :
          row && routeOwner(row.id) !== routeOwner(source.providerId)
            ? uiText('切换后，下一条消息将发送至 ','After switching, your next message will go to ')+switchConnectionLabel(row) :
          !row && source.providerId && !chosen.providerId
            ? uiText('将使用目标智能体自己的 CLI 配置。','The destination agent will use its own CLI configuration.') : '';
        hint.hidden = !hint.textContent;
        tools.hidden = hint.hidden && add.hidden;
        refreshHistory();
        if (chosen.providerId && !compatibleConnections(harness.value).includes(row))
          feedback.textContent = chatRouteIssue({harness:harness.value,...chosen})?.text || '';
      },start.providerRevision,{switching:true});
      if (api?.providers) connection.replaceChildren(picker.container);
      picker.container.addEventListener('cognix-providers-changed',setupPicker);
    };
    model.oninput=() => {feedback.textContent='';controls.update(harness.value,'',model.value.trim());refreshHistory();};
    controls.container.addEventListener('cognix:harness-catalog',() => {
      refreshAgents(harness.value);
      setupPicker();
    });
    harness.onchange = setupPicker; setupPicker();
    function selectedRoute() {
      return {harness:harness.value,providerId:chosen.providerId,providerRevision:chosen.providerRevision,...controls.selection()};
    }
    function addConnection() {
      const draft = selectedRoute(), existing = new Set(connectionCatalog.providers.map(row => row.id));
      const resume = route => {
        if (sourceChanged()) {closeModal();return false;}
        chooseBranch(selected(),headId,route,{remember,asDefault:makeDefault.checked,nativeHistory:useNative.checked});
        return true;
      };
      const use = route => {
        const row = chatConnection(route.providerId);
        if (!row || !canUseConnection(draft.harness,row) || !enabledModels(row).some(m => m.id === route.model)) return false;
        return resume({...draft,...route,reasoningEffort:''});
      };
      openProviderSettings({selectedId:'',harness:draft.harness,onUse:use,back:() => {
        const added = compatibleConnections(draft.harness).filter(row => !existing.has(row.id) && enabledModels(row).length);
        if (added.length !== 1) return resume(draft);
        const row = added[0], models = enabledModels(row);
        const main = draft.harness === 'claude' && models.find(m => m.id === row.claude?.main);
        return use({providerId:row.id,providerRevision:row.revision,model:(main || models[0]).id});
      }});
    }
    const ref = {chatId:chat.id,replyId:headId};
    const useNative = element('input');
    useNative.type = 'checkbox';useNative.checked = nativeHistory;useNative.id = 'continueNativeModel';
    const nativeChoice = element('label','context-checkbox');
    nativeChoice.append(useNative,document.createTextNode(uiText('沿用原生历史（可能含工具记录）','Use native history (may include tool results)')));
    const note = element('p','modal-note');
    tools.append(hint,add);
    form.append(harnessLabel,harness,connection,modelLabel,model,controls.container,tools,nativeChoice,note);
    if (!inPlace && changes) {
      form.append(element('p','modal-note',uiText('选择继续时，可以在新分支查看原对话和文件。输入框会保留当前草稿和手动添加的附件。',
        'When you continue, earlier messages and files stay visible in the branch. The composer keeps your draft and manually added attachments.')));
      if (files(chat).some(f => f.projectContext)) form.append(element('p','modal-note',uiText('新对话中的项目上下文需要重新选择。','Select project context again in the new chat.')));
    }
    if (remember) form.append(element('p','modal-note',uiText('应用后，此连接也会用于所选智能体的新对话。',
      'After applying, this becomes the default connection for new chats with the chosen harness.')));
    const makeDefault=element('input');makeDefault.type='checkbox';makeDefault.checked=asDefault;
    if (!remember && changes && Object.hasOwn(changes,'model')) {
      const label=element('label','context-checkbox');
      label.append(makeDefault,document.createTextNode(uiText('设为新对话默认','Set as default for new chats')));
      form.append(label);
    }
    if (!inPlace && settings.cwd) form.append(element('p','modal-note',uiText('新对话的工作目录','Working directory')+' · '+settings.cwd));
    const preview = exchanges.length && element('div');
    if (preview) form.append(preview);
    const actions = element('div','dialog-actions');
    const open = element('button','dialog-btn primary');
    function canCarryNative() {
      if (!exchanges.length || !chosen || chat.sideChat || files(chat).some(f=>!f.projectContext)) return false;
      const destination = {...selectedRoute(),id:'',messages:[],cwd:settings.cwd,projectId:chat.projectId};
      return Boolean(nativeForkMode(chat,destination,ref));
    }
    refreshHistory = () => {
      nativeChoice.hidden = !canCarryNative();
      if (inPlace) {note.hidden=true;open.textContent=uiText('确认切换','Confirm switch');return;}
      const native = !nativeChoice.hidden && useNative.checked;
      let hasText=false;
      if (preview) {
        preview.hidden = native;
        if (!native) {
          const plan=CognixHandoffUI.automatic(chat,headId,
            changes ? turnPrompt(chat.draft,files(chat).filter(f=>!f.projectContext),[]) : '',selectedRoute());
          hasText=plan.exchanges.length>0;
          CognixHandoffUI.preview(preview,plan);
        }
      }
      note.textContent = native ? uiText('首次发送时，所选模型将在独立会话中接续至这条回复。原会话保留。','Your first message continues through this reply in a separate native session. The original stays available.') :
        exchanges.length ? uiText('以下按目标模型估算，首次发送时会根据草稿重新计算。历史附件和原生会话 ID 不会自动发送。',
          'Estimated for the target model and recalculated at send time. Past attachments and session IDs stay local.') :
        uiText('没有可发送的完整问答。','There are no completed exchanges to send.');
      open.textContent = native ? uiText('沿用原生历史继续','Continue with native history') :
        hasText ? uiText('带上文字继续','Continue with text') :
        keepDisplay ? uiText('仅保留历史展示','Keep history for viewing only') : uiText('打开新对话','Open new chat');
    };
    useNative.onchange = refreshHistory;
    refreshHistory();
    open.type = 'submit';
    if (inPlace) actions.append(button(uiText('取消','Cancel'),'dialog-btn',closeModal));
    if (keepDisplay) actions.append(button(uiText('打开空白对话','Open blank chat'),'dialog-btn',() => {
      if (form.reportValidity()) branch(false);
    }));
    actions.append(open);
    form.append(feedback,actions);
    form.addEventListener('submit',e => {e.preventDefault();branch(true);});
    body.append(form);

    function branch(carry) {
      const route=selectedRoute();
      if (!harnessAvailable(route.harness)) {feedback.textContent=harnessUnavailableMessage(route.harness);return;}
      const native = carry && !nativeChoice.hidden && useNative.checked;
      if (native && !canCarryNative()) {feedback.textContent=uiText('原生会话状态已变化，请重新选择。','The session changed. Review the selection.');refreshHistory();return;}
      const issue=chatRouteIssue(route);
      if (issue) {feedback.textContent=issue.text;return;}
      if (sourceChanged()) {
        feedback.textContent=uiText('原对话已变化，请关闭后重新选择。','This chat changed. Close this window and select again.');
        return;
      }
      const current=selected();
      if (inPlace) {
        closeModal();
        updateSettings(route,{remember:remember || makeDefault.checked});
        return;
      }
      closeModal();
      continueChat(current,headId,route,{copyDraft:Boolean(changes),carry,exchanges,remember:remember || makeDefault.checked,
        fork:native ? ref : null});
    }
  });
}

function reviseTurn(chat, question, retry = false) {
  if (activeIn(chat.id)) {notice('请先停止生成或等待回复结束。');return;}
  openModal(retry ? '重试这条回复' : '编辑已发消息',body => {
    const form = element('form');
    if (question.threadSource) form.append(element('p','modal-note',uiText(
      '此操作只在当前对话中创建新版本。来源对话仍会显示原来的回答。',
      'This creates a version here only. The original chat will still show the earlier reply.')));
    const input = element('textarea','modal-input edit-message');
    input.value = question.text;
    input.setAttribute('aria-label','修改消息');
    if (!retry) form.append(input);
    const original = question.attachments || [], attachments = permittedContextFiles(original,chat);
    if (attachments.length !== original.length) form.append(element('p','modal-note',
      uiText('这轮的记忆快照已停用。重试将创建单独的提问版本。','Memory snapshots are off. Retrying creates a separate question version.')));
    const earlierWorkspace = chat.messages.indexOf(question) < (chat.contextStart || 0);
    const previousFiles = attachments.filter(f => f.projectContext && (earlierWorkspace || f.projectContext.projectId !== chat.projectId));
    const regularFiles = attachments.filter(f => !previousFiles.includes(f));
    if (regularFiles.length) {
      form.append(element('p','modal-note','将重新发送这轮的附件：'+regularFiles.map(f => f.name).join('、')));
    }
    const includePrevious = element('input');
    if (previousFiles.length) {
      includePrevious.type = 'checkbox'; includePrevious.required = retry;
      const label = element('label','context-checkbox');
      const names = previousFiles.map(f => (f.projectContext.projectName || '普通对话')+' / '+f.name).join('、');
      label.append(includePrevious,document.createTextNode('在当前对话重新发送移动前选用的快照：'+names+
        (retry ? '。重试将复用这些原始材料。' : '。')));
      form.append(label);
    }
    if (earlierWorkspace && retry) form.append(element('p','modal-note','这条提问来自移动前的记录，将作为新的提问版本在当前工作目录重试。'));
    const legacyFiles = !original.length && question.files?.length;
    const missing = element('input');
    missing.type = 'checkbox';
    if (legacyFiles) {
      const label = element('label','context-checkbox');
      label.append(missing,document.createTextNode('旧记录只保存了附件文件名，本次仅发送消息文字。'));
      missing.required = true;
      form.append(label);
    }
    const researchChoice = window.CognixResearch.retryChoice(form,chat);
    const replayRef = {chatId:chat.id,replyId:question.parentId,replayQuestionId:question.id};
    const native = element('input');
    native.type = 'checkbox';native.id = 'nativeReplay';
    const detail = element('p','modal-note');
    const updateDetail = () => {
      if (!question.parentId) {
        detail.textContent = uiText('这是第一条提问，将从空历史开始。旧版本保留，文件改动不会撤销。',
          'This is the first question. Start without prior messages and keep previous versions and file changes.');
        return;
      }
      detail.textContent = native.checked ?
        uiText('从这条提问之前的原生历史生成新版本，可能包含工具记录。原版本保留，文件改动不会撤销。',
          'Start a new version from the native history before this question. This can include tool results. Existing versions and files are unchanged by the rewind.') :
        uiText('另开 CLI 会话，按上下文设置选取之前的问答。保留旧版本，不撤销文件改动。',
          'Start a new CLI session using your context settings. Keep older versions and file changes.');
    };
    if (question.parentId && nativeForkMode(chat,chat,replayRef)) {
      native.checked = true;
      const choice = element('label','context-checkbox');
      choice.append(native,document.createTextNode(uiText('从上一轮原生会话继续','Use native history through the preceding reply')));
      form.append(choice);
      native.onchange = updateDetail;
    }
    updateDetail();
    form.append(detail);
    const error = element('p','form-error');
    error.setAttribute('role','alert');
    const actions = element('div','dialog-actions');
    const submit = element('button','dialog-btn primary',retry ? '重试' : '发送修改');
    submit.type = 'submit';
    actions.append(button('取消','dialog-btn',closeModal),submit);
    form.append(error,actions);
    form.addEventListener('submit',e => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) {error.textContent = '请输入消息。';return;}
      void startTurn(chat,{
        text, attachments:includePrevious.checked ? attachments : regularFiles, previousId:question.parentId,
        retryQuestion:retry && !earlierWorkspace && attachments.length === original.length ? question : null,
        replay:true,replayRef:native.checked ? replayRef : undefined,previousAssistant:question.nativeAssistant,researchChoice:researchChoice(),
        onError:message => {error.textContent = message;},
      });
    });
    body.append(form);
    if (!legacyFiles && retry) submit.autofocus = true;
  });
}
function renameChatDialog(c) {
  openModal(uiText('重命名对话','Rename chat'),body => {
    const form = element('form','history-form');
    const field = element('label','history-field',uiText('对话标题','Chat title'));
    const input = element('input','modal-input'); input.value = displayChatTitle(c); input.maxLength = 100; input.required = true;
    field.append(input);
    const saveTitle = element('button','dialog-btn primary',uiText('保存标题')); saveTitle.type = 'submit';
    const actions = element('div','dialog-actions');
    actions.append(button(uiText('取消'),'dialog-btn',closeModal),saveTitle);
    form.append(field,actions);
    form.addEventListener('submit',event => {
      event.preventDefault();
      const title = input.value.trim();
      const chat = state.chats.find(item => item.id === c.id);
      if (!title || !chat) return;
      chat.title = title;
      chat.titleCustomized = true;
      window.CognixHistory.finishEdit(chat,uiText('已保存标题。','Chat renamed.'),true);
    });
    body.append(form);
  });
}
function deleteChatDialog(c) {
  openModal(uiText('删除这段对话？','Delete this chat?'),body => {
    body.append(element('p','modal-note',uiText('将删除「{title}」的本地聊天记录。','Local chat history for “{title}” will be deleted.',{title:c.title})));
    if (c.threadWorkspace?.id) body.append(element('p','modal-note',uiText(
      '删除对话不会删除工作副本。如要清理，请先在输入框上方打开独立副本，另存需要的文件后移除副本。',
      'The working copy will remain. To remove it, open its controls above the composer and save any files you need first.')));
    const branches=state.chats.filter(row=>row.displaySource?.chatId===c.id && row.displaySource.snapshot);
    if (branches.length) body.append(element('p','modal-note',uiText('已有分支会保留所引用版本的文字快照。删除相关分支或清空历史后，未被引用的快照会一并移除。',
      'Existing branches keep text snapshots of the referenced versions. Removing the last branch or clearing history removes the snapshots.')));
    const actions = element('div','dialog-actions');
    const cancel = button(uiText('取消'),'dialog-btn',closeModal); cancel.dataset.modalFocus = '';
    actions.append(cancel,button(uiText('删除'),'dialog-btn danger',() => {
      if (activeIn(c.id)) {closeModal();notice(uiText('请先停止生成或等待回复结束。'));return;}
      state.chats = state.chats.filter(chat => chat.id !== c.id); pendingFiles.delete(c.id); fileJobs.delete(c.id); pendingForks.delete(c.id);
      closeModal();
      if (c.id === state.selected) openRecentChat(c.projectId);
      else render();
      save(true);
    }));
    body.append(actions);
  });
}
function canChangeChatWorkspace(chat,running = chat && activeIn(chat.id)) {
  return ready && chat && !chat.threadWorkspace && !reservations.has(chat.id) && !running && !jobsFor(chat).length;
}

function changeComposerWorkspace(chat,{projectId,cwd},anchor,{outside=false}={}) {
  if (!canChangeChatWorkspace(chat) || chat !== selected() || (projectId === chat.projectId && cwd === chat.cwd)) return;
  const switchingProject = projectId !== chat.projectId;
  const targetProject = state.projectCatalog.projects.find(project => project.id === projectId);
  const usesProjectDefault = targetProject && cwd === (targetProject.directory || '');
  const source = [chat.projectId,chat.cwd,chat.headId];
  const scene = switchingProject && chat.scene !== 'codex' ? (projectId ? 'work' : 'chat') : chat.scene;
  const valid = () => chat === selected() && canChangeChatWorkspace(chat) &&
    (!projectId || state.projectCatalog.projects.some(project => project.id === projectId)) &&
    CognixStateSync.equal(source,[chat.projectId,chat.cwd,chat.headId]);

  function apply(exchanges) {
    if (!valid()) {closeModal();notice(uiText('对话或项目已变化，请重新选择。','The chat or project changed. Choose again.'));return;}
    const attachments = switchingProject ? files(chat).filter(file => !file.projectContext) : files(chat);
    let next = chat;
    if (chat.messages.length) {
      next = createChat({...chat,projectId,cwd});
      next.scene = scene;
      if (chat.sideChat) next.sideChat = {...chat.sideChat};
      next.draft = chat.draft;
      if (exchanges.length) {
        next.title = continuationTitle(chat,uiText('续聊 · ','Continue · '),uiText('新对话','New chat'));
        inheritExchanges(next,exchanges,uid,chat);
      }
      state.chats.unshift(next);
    } else {
      Object.assign(next,{projectId,cwd,scene,updated:Date.now()});
      if (switchingProject) next.group = '';
      delete next.draftAssistant;
    }
    if (attachments.length) pendingFiles.set(next.id,attachments);
    else pendingFiles.delete(next.id);
    if ($('modal').open) closeModal();
    openChat(next.id);
    void save(true);
    if (outside) $('announcer').textContent = next === chat ? uiText('已移出项目。','Chat removed from the project.') :
      uiText('已在项目外打开草稿。原对话仍在项目中。','Draft opened outside the project. The original chat is still in the project.');
  }

  if (!chat.messages.length || outside) {apply([]);return;}

  const exchanges = recentExchanges(handoffPath(chat)).map(pair => ({...pair,harness:pair.harness || chat.harness}));
  openModal(uiText('在新目录续聊','Continue in a new folder'),body => {
    const scope = usesProjectDefault ? uiText('项目默认目录','Project default folder') :
      cwd ? (targetProject ? uiText('此对话的临时工作目录','Temporary working folder for this chat') :
        uiText('新对话的工作目录','Working folder for the new chat')) :
      chat.sideChat ? uiText('旁聊默认目录','Default side chat folder') : uiText('默认工作目录','Default working folder');
    body.append(element('p','modal-note',[scope,cwd].filter(Boolean).join(' · ')),
      element('p','modal-note',uiText('将在新对话中打开当前草稿。原对话保留目录、消息和原生会话。',
        'Your draft opens in a new chat. The original chat keeps its folder, messages and native session.')));
    if (switchingProject && files(chat).some(file => file.projectContext)) {
      body.append(element('p','modal-note',uiText('旧项目的上下文快照留在原对话。','Context snapshots from the old project stay in the original chat.')));
    }
    if (exchanges.length) {
      const preview = element('details','composer-workspace-preview');
      preview.append(element('summary','',uiText('预览可带入的 {count} 轮文字','Preview {count} text exchanges',{count:exchanges.length})),
        contextPreview(exchanges));
      body.append(preview);
    }
    const actions = element('div','dialog-actions');
    const cancel = button(uiText('取消','Cancel'),'dialog-btn',closeModal);
    cancel.dataset.modalFocus = '';
    actions.append(cancel,button(exchanges.length ? uiText('只带草稿','Continue with the draft') :
      uiText('打开新对话','Open a new chat'),exchanges.length ? 'dialog-btn' : 'dialog-btn primary',() => apply([])));
    if (exchanges.length) actions.append(button(uiText('带上文字继续','Continue with text'),'dialog-btn primary',() => apply(exchanges)));
    body.append(actions);
  },{anchor,surface:'composer-workspace'});
}

function chooseComposerProject() {
  const chat = selected();
  if (!canChangeChatWorkspace(chat)) return;
  const anchor = $('composerProject');
  openModal(uiText('选择草稿的项目','Choose a project for the draft'),body => {
    const list = element('div','composer-project-options');
    if (chat.projectId) {
      const context = element('div','composer-project-actions');
      if (api) {
        const turnContext = button(uiText('选择本轮上下文','Choose context for this turn'),'dialog-option',showTurnContext);
        turnContext.title = $('pickProjectContext').title;
        context.append(turnContext);
        const folder = button(uiText('选择工作目录','Choose working folder'),'dialog-option',() => {
          closeModal();
          void chooseComposerFolder(anchor);
        });
        folder.title = $('pickFolder').title;
        const label = $('folderName').textContent;
        if (label) folder.append(element('small','',label));
        context.append(folder);
      }
      const project = projectFor(chat);
      if (chat.cwd && chat.cwd !== project?.directory) context.append(button(
        uiText('恢复项目默认目录','Restore project folder'),'dialog-option',() =>
          changeComposerWorkspace(chat,{projectId:chat.projectId,cwd:project?.directory || ''},anchor)));
      if (context.childElementCount) body.append(context);
    }
    for (const project of state.projectCatalog.projects) {
      const row = button('','dialog-option',() => {
        const target = state.projectCatalog.projects.find(item => item.id === project.id);
        if (!target || chat !== selected()) {closeModal();return;}
        if (chat.projectId === target.id) {closeModal();return;}
        changeComposerWorkspace(chat,{projectId:target.id,cwd:target.directory || ''},anchor);
      });
      row.append(CognixIcon('folder'),element('span','',project.name));
      row.setAttribute('aria-current',String(chat.projectId === project.id));
      list.append(row);
    }
    if (!list.childElementCount) list.append(element('p','modal-note',uiText('暂无项目。','No projects yet.')));
    body.append(list,button(uiText('管理项目与 Space','Manage Projects and Spaces'),'dialog-btn',() => {
      const dialog = $('modal');
      dialog.addEventListener('close',openProjectsFromComposer,{once:true});
      closeModal();
    }));
  },{anchor,surface:'composer-workspace'});
  function openProjectsFromComposer() {anchor.focus({preventScroll:true});openProjects();}
}

async function chooseComposerFolder(anchor) {
  const chat = selected();
  if (folderPickerOpen || !canChangeChatWorkspace(chat)) return;
  if (!api) {notice(uiText('请在桌面应用中选择本机目录。','Choose a local folder in the desktop app.'));return;}
  const context = folderContext(chat), headId = chat.headId;
  const stillCurrent = () => chat === selected() && headId === chat.headId && CognixStateSync.equal(context,folderContext(chat));
  folderPickerOpen = true;
  try {
    const cwd = await api.chooseDirectory(context);
    if (!cwd || !stillCurrent()) return;
    const currentFolder = !chat.threadWorkspace && chat.cwd || await api.workingDirectory(context);
    if (cwd !== currentFolder && stillCurrent()) changeComposerWorkspace(chat,{projectId:chat.projectId,cwd},anchor);
  } catch (error) {notice(error.message || uiText('无法读取工作目录。','Could not read the working folder.'));}
  finally {folderPickerOpen = false;}
}

function applyChatProject(chat, destination) {
  chat.projectId = destination.id;
  chat.cwd = destination.directory;
  chat.contextStart = chat.messages.length;
  delete chat.displaySource;
  delete chat.handoffDisabled;
  chat.group = '';
  pendingFiles.set(chat.id,files(chat).filter(f => !f.projectContext));
  chat.updated = Date.now();
  window.CognixHistory.openDestination(destination.id,selected()?.projectId);
}

function moveChatDialog(source,onlyDestination) {
  openModal('移动对话',body => {
    const project = projectFor(source);
    body.append(element('p','modal-note','当前归属：'+(project?.name || '普通对话')+'。移动后保留聊天记录和手动添加的草稿附件，切换工作目录，并清空草稿中选用的项目上下文。下一次发送将开启新的 CLI 会话，历史问答可手动引用。'));
    const destinations = [{id:null,name:'普通对话',directory:''},...state.projectCatalog.projects];
    for (const target of destinations.filter(p => p.id !== source.projectId && (onlyDestination === undefined || p.id === onlyDestination))) {
      body.append(button(target.name,'dialog-option',() => {
        const chat = state.chats.find(c => c.id === source.id);
        const destination = target.id === null ? target : state.projectCatalog.projects.find(p => p.id === target.id);
        if (!canChangeChatWorkspace(chat) || chat.projectId !== source.projectId || !destination) {
          closeModal(); notice(uiText('对话或目标项目已变化，请重新选择。','The chat or destination changed. Try again.')); return;
        }
        applyChatProject(chat,destination);
        closeModal();
        if (onlyDestination === undefined || selected()?.id === chat.id) openChat(chat.id);
        else if (selected()?.displaySource) render();
        else renderSidebar();
        save(true);
        notice('对话已移到「'+destination.name+'」。');
      }));
    }
    if (onlyDestination !== undefined) body.append(button(uiText('取消'),'dialog-btn',closeModal));
  });
}
function searchChats() {
  window.CognixChatSearch.openGlobal();
}

const pendingPaints = new WeakSet();
function onEvent(e) {
  const current = runningTurns.get(e.runId);
  if (!current) return;
  const c = state.chats.find(s => s.id === current.chatId);
  if (!c) return;
  const change = CognixConversationTurn.apply(c,current,e);
  if (!change) return;
  const {reply,terminal,activity,saveNow,session,previous} = change;
  if (previous) {
    CognixTasks.clearRequests(previous);
    if (state.selected === c.id) render();else {renderSidebar();CognixTasks.sync();}
    window.CognixProjectThreadUI?.sync();
    save(true);return;
  }
  if (session) {if (saveNow) save(true);return;}
  CognixTasks.syncRequest(reply,e);
  if (terminal) {
    CognixTasks.clearRequests(reply);
    runningTurns.delete(e.runId);stoppingRuns.delete(e.runId);
    if (state.selected === c.id && hasReadingFocus()) announceReply(reply);
  }
  const isCurrent = state.selected === c.id;
  if (change.preview && !isCurrent) return;
  if (isCurrent && (e.type === 'delta' || change.preview) && !activity && !terminal) {
    if (!pendingPaints.has(reply)) {
      pendingPaints.add(reply);
      requestAnimationFrame(() => {
        pendingPaints.delete(reply);
        if (reply.status !== 'pending' || state.selected !== c.id || runningTurns.get(e.runId) !== current) return;
        const row = document.getElementById('message-'+reply.id);
        if (!row) return;
        const reading = CognixThreadView.capture();
        updateAssistant(row,c,reply);
        CognixThreadView.restore(c.id,reading);
        window.CognixChatSearch.sync();
      });
    }
    if (!change.preview) save(saveNow);
    return;
  }
  const reading = isCurrent && CognixThreadView.capture();
  if (isCurrent) {
    const row = document.getElementById('message-'+reply.id);
    if (row) updateAssistant(row,c,reply);
  }
  if (activity) {renderSidebar();syncSend();CognixTasks.sync();}
  if (terminal || e.type === 'request' || e.type === 'requestResolved' || e.agents) window.CognixProjectThreadUI?.sync();
  if (isCurrent) {
    CognixThreadView.restore(c.id,reading);
    if (e.type === 'delta' || terminal) window.CognixChatSearch.sync();
  }
  if (terminal) {
    // The lease spans the final durable write, including attachment bookkeeping.
    completedLeases.set(current.id,{chatId:current.chatId,replyId:reply.id});
  }
  save(saveNow);
  if (terminal && e.predictionAvailable) {
    void composerPrediction.offer({runId:e.runId,replyId:reply.id,chatId:c.id,route:reply.queuedFollowup ? null : current.predictionRoute});
  }
}

function turnRoute(c) {
  return [c.harness,c.model,c.providerId,c.providerRevision,c.reasoningEffort,c.projectId,c.cwd];
}

async function send() {
  if ($('dictationBar')) return;
  const c = selected();
  if (!ready || !c) return;
  const current = activeIn(c.id);
  if (current) {
    if (current.reply.threadLinks && CognixProjectThreads.describe(c,current.reply).some(CognixProjectThreadState.active))
      return CognixProjectThreadUI.stopWaiting(c,current.reply);
    return stopTurn(current.id,current.reply.id);
  }
  if (jobsFor(c).length) {notice('请等待材料导入完成，或移除失败的项目。');return;}
  acceptPromptHistory(c);
  const attachments = files(c), text = c.draft.trim();
  if (!text && !attachments.length) return;
  if (window.CognixProjectThreads?.intercept(c,text)) return;
  return startTurn(c,{text,attachments,previousId:c.headId,directSend:true,fromComposer:$('composer').contains(document.activeElement)});
}

async function stopTurn(runId,replyId) {
  if (stoppingRuns.has(runId)) return;
  stoppingRuns.add(runId);syncSend();CognixTasks.sync();
  try {await api.cancelRun(runId,replyId);}
  catch (error) {notice(error.message || '停止失败，请重试。');}
  finally {stoppingRuns.delete(runId);syncSend();CognixTasks.sync();}
}

function startQueuedTurn(chat,reply,onError = notice) {
  if (!CognixConversationTurn.readyFollowup(reply) || chat.headId !== reply.id || activeIn(chat.id)) return;
  return startTurn(chat,{text:reply.queuedFollowup.text,attachments:reply.queuedFollowup.attachments || [],
    previousId:reply.id,queueId:reply.queuedFollowup.id,onError});
}

async function startTurn(c,{text,attachments,previousId,retryQuestion,replay = false,replayRef,previousAssistant,queueId,scheduledRunId,researchChoice,directSend,fromComposer,thread,onError = notice}) {
  if (c.threadWorkspace?.unavailable) {
    onError(uiText('工作副本不可用，已保留历史。请从原项目新开对话。','This folder is unavailable. History is preserved. Start a new chat in the original project.'));
    return;
  }
  if (activeIn(c.id) || (!thread && (reservations.has(c.id) || (!queueId && !scheduledRunId && c !== selected())))) return;
  if (window.CognixPrivacy?.settings.historyEnabled === false) {
    onError(uiText('历史记录已关闭。可在临时聊天中提问。','History is off. Use Temporary Chat to send a message.'));return;
  }
  const permitted = list => permittedContextFiles(list,c);
  const memoryEnabled = memoryPermitted(c);
  const supplied = attachments;
  attachments = permitted(supplied);
  if (queueId && attachments.length !== supplied.length) {
    onError(uiText('待发消息有附件无法使用，请取回草稿后检查。','A queued attachment is unavailable. Restore the draft to review it.'));
    return;
  }
  if (!text && !attachments.length) {onError(uiText('请先输入消息或选择允许使用的材料。','Enter a message or select an available attachment.'));return;}
  if (retryQuestion && attachments.length !== supplied.length) retryQuestion = null;
  if (!api) {onError('请在 CogniX 桌面应用中运行本机智能体。');return;}
  const connection = chatConnection(c.providerId);
  const routeProblem = chatRouteIssue(c,connection);
  if (routeProblem) {
    if (directSend && c === selected()) {
      renderRouteIssue(c,routeProblem);
      $('composerRouteAction').focus();
    } else onError(routeProblem.text);
    return;
  }
  if (!replay && attachments.some(f => f.projectContext && f.projectContext.projectId !== c.projectId)) {
    onError('部分材料来自之前的项目，请移除后在当前项目重新选用。');return;
  }
  if (attachments.some(f => f.unavailable)) {onError('本机缺少这轮附件快照，请重新添加原文件后发送。');return;}
  const images = attachments.filter(f => f.kind === 'image' || f.kind === 'document');
  // Native Qwen replay uses the composer's mode to select the fork transport.
  // Consume that same one-shot choice once the run is actually reserved.
  const usesComposerApproval = directSend || (replayRef && c.harness === 'qwen');
  const {mode:approvalMode,invalid:approvalInvalid,version:approvalVersion} = usesComposerApproval ? CognixApproval.composerMode(c,attachments) :
    thread ? CognixProjectThreads.approval(c,thread.limit) : {};
  if (approvalInvalid) {onError(CognixApproval.invalidMessage());return;}
  const delivery = images.length && deliveryFor(c,images);
  if (delivery && !delivery.allowed) {onError(delivery.note);return;}
  const userText = text || '请阅读所附文件。';
  const before = afterPrivacyReset(currentWorkspacePath(c,previousId));
  // A resumed native thread still has the memory previously sent to it.
  const startsWithoutMemory = before.some(m => m.attachments?.length && permitted(m.attachments).length !== m.attachments.length);
  const parent = before.at(-1);
  const sameConnection = (parent?.providerId || '') === c.providerId &&
    (!c.providerId || parent?.providerRevision === connection.revision && parent.model === c.model);
  const goal = c.harness === 'qwen' && CognixTasks.goalOperation(userText);
  const resumeId = () => parent?.sessionId || (goal ? parent?.goalSessionId : null);
  // Like a connection change, a dsh scope change needs a fresh native session
  // with the permitted text history below. Resuming would restore old grants.
  const sameScope = c.harness !== 'deepseek' || !resumeId() ||
    CognixModelCapabilities.canResumeDeepseek(resumeId(),approvalMode);
  const sessionId = !replay && sameConnection && sameScope && !startsWithoutMemory ? resumeId() : null;
  const installed = availability.get(c.harness);
  if (c.harness === 'qwen' && sessionId && installed?.version && !installed.previewVersion &&
      sessionId.startsWith('qwen-preview-') !== installed.version.startsWith('1.')) {
    onError(uiText('当前 Qwen 版本无法接续该对话。请在智能体管理中切回原版本，或新建对话。',
      'This Qwen version cannot resume this conversation. Restore its original version in Agent Manager or start a new chat.'));
    return;
  }
  if (c.harness === 'qwen' && installed?.previewVersion && sessionId?.startsWith('qwen-preview-') && images.length) {
    onError(uiText('此 Qwen Code 预览会话可继续发送文字。请在新对话中发送图片或原始 PDF。',
      'This Qwen Code preview session supports text. Send images or original PDFs in a new chat.'));
    return;
  }
  const research = researchChoice || (replay || queueId ? {mode:'off'} : window.CognixResearch.choice(c));
  if (research.browserTool && sessionId && !parent.browserToolRegistered) {
    onError(uiText('此原生会话尚未登记网页工具。请关闭标签读取，或在新聊天中使用该工具。','This native session predates the browser tool. Turn off tab reading or use it in a new chat.'));return;
  }
  if (goal) {
    if (!CognixTasks.supportsGoals(c)) {onError('当前 Qwen CLI 版本尚未验证持续目标命令。');return;}
    if (attachments.length || /\r|\n/.test(userText)) {
      onError('Qwen 目标命令需要独占一行，请先移除附件。');return;
    }
    if (!sessionId && (c.messages.length || goal !== 'set')) {
      onError('此版本没有可续接的原生会话。请回到可续接版本，或在新对话设置目标。');return;
    }
  }
  const compact = ['codex','claude','qwen','stepcode','zcode'].includes(c.harness) && userText === '/compact';
  if (compact && (!directSend || c.sideChat || !sessionId || attachments.length || research.browserTool ||
      !supportsSessionCompact(c))) {
    onError(c.harness === 'qwen' ? uiText('压缩需要可续聊的 Qwen Code 0.x 交互会话，请移除附件并选择请求批准、自动批准编辑或自动模式。','Use a resumable interactive Qwen Code 0.x session in ask, auto-edit or auto mode without attachments.') :
      uiText('请在支持压缩的原生对话中单独发送 /compact，保持原连接并移除附件及网页授权。',
      'Send /compact alone in a supported native session, with the original connection and no attachments or tab access.'));return;
  }
  // Resolve at send time, including when CLI detection finished after the
  // branch was created. A text-only handoff has no pending native reference.
  const plainFork = !attachments.length && !research.browserTool && !sessionId && !startsWithoutMemory &&
    !(c.harness === 'qwen' && userText.startsWith('/'));
  const forkFrom = replay ? replayRef : directSend && plainFork ? availableFork(c) : undefined;
  if (replayRef && (!plainFork || previousId !== replayRef.replyId || !nativeForkMode(c,c,replayRef))) {
    onError(uiText('无法使用上一轮原生历史，请取消勾选或移除附件、斜杠命令与网页授权。',
      'Uncheck native history or remove attachments, slash commands and tab access.'));return;
  }
  const profileSource = forkFrom ? state.chats.find(chat=>chat.id===forkFrom.chatId)?.messages.find(m=>m.id===forkFrom.replyId) :
    sessionId ? parent : undefined;
  const nativeProfileModel = nativeProfileFor(profileSource,c.model);
  const assistant = queueId || scheduledRunId || thread ? null :
    window.CognixExtensions.activeAssistant(c,text,replay ? previousAssistant || null : c.draftAssistant);
  const instruction = thread?.links ? uiText('请汇总已完成的关联对话结果。','Summarize the linked chat results.') :
    assistant ? userText.slice(assistant.text.length).trimStart() : userText;
  if (assistant && !instruction && !attachments.length) {
    onError(uiText('请在助手调用后填写任务。','Add a task after the assistant invocation.'));return;
  }
  const assembleHistory = () => CognixHandoffUI.automatic(c,previousId,turnPrompt(instruction,attachments,[]));
  const transfer = sessionId || startsWithoutMemory || forkFrom || !before.length ? null : assembleHistory();
  const history = transfer?.exchanges || [];
  // Gemini's native @assistant selector must precede history, project context
  // and any research instructions. Keep the reviewed user text in chat history.
  const body = window.CognixResearch.brief(research.mode,turnPrompt(instruction,attachments,history));
  const prompt = compact ? '/compact' : assistant ? assistant.text+' '+body : body;
  if (new TextEncoder().encode(prompt).byteLength > 4*1024*1024) {
    onError('消息和附件合计超过了 4 MB。');
    return;
  }
  const startedAt = Date.now();
  const question = retryQuestion || {
    id:uid(),parentId:previousId,role:'user',text:userText,startedAt,files:attachments.map(f=>f.name),
    ...(assistant && {nativeAssistant:assistant}),
    ...(queueId ? {queuedFrom:queueId} : {}),
    ...(attachments.length ? {attachments} : {}),
  };
  const reply = {id:thread?.replyId || (scheduledRunId ? 'result-'+scheduledRunId : uid()),parentId:question.id,role:'assistant',text:'',status:'pending',timeline:[],startedAt,citationScheme:1,harness:c.harness,
    ...(startsWithoutMemory || transfer?.displayOnly ? {privacyContextReset:true} : {}),
    ...(nativeProfileModel ? {nativeProfileModel} : {}),
    ...(['search','report'].includes(research.mode) ? {research:{mode:research.mode,actions:[]}} : {}),
    taskWorkspace:c.cwd || (c.projectId ? '本机项目工作目录' : c.sideChat ? '本机旁聊工作目录' : '本机默认工作目录'),
    ...(connection ? {providerId:connection.id,providerName:connection.name,providerRevision:connection.revision,model:c.model} : {}),
    note:attachments.length ? '正在将 '+attachments.length+' 份材料交给 '+provider(c.harness).name+'…' : '',
    ...(transfer?.total ? {handoffReceipt:CognixHandoffUI.receipt(transfer,attachments)} : {}),
    contextNote:forkFrom ? uiText('请求复制 '+provider(c.harness).name+' 原生历史','Requested native '+provider(c.harness).name+' history') : ''};
  const id=thread?.runId || scheduledRunId || uid();
  const expectedHead = c.headId;
  const expectedRoute = turnRoute(c);
  let runModel=c.model, effort='';
  if (!thread) {reservations.add(c.id);syncSend();}
  try {
    // New copy/worktree directories have not been minted yet. Never use
    // the original project's local CLI overrides to label their first turn.
    const native=!thread?.isolated && !c.providerId && api?.codexModelSettings && supportsNativeModelCatalog(c.harness) ?
      await api.codexModelSettings({chatId:c.id,cwd:c.cwd,projectId:c.projectId}).catch(()=>undefined) : undefined;
    const details=chatModelDetails(c,native);
    effort=details.effort;
    if (effort) {
      reply.reasoningEffort=effort;
      runModel=details.resolved || c.model;
    }
    if (!connection && (runModel || details.resolved)) reply.model=runModel || details.resolved;
    // A project dispatch validates every route first and reserves the entire
    // group in one host transaction. Do not mutate any chat before that point.
    if (thread) {
      // Keep the attempt identity after pendingRunId is cleared. Waiting for
      // peers (or for a serial slot) is not itself a model invocation.
      reply.threadRunId=id;
      if (thread.source) {
        question.threadSource = thread.source;
        if (approvalMode==='deepseek-read-only') question.threadReadOnly=true;
        if (thread.task && Object.keys(thread.task).some(key=>key!=='prompt'))
          question.threadTask = {...thread.task,english:thread.english};
      } else {
        reply.threadLinks = thread.links;
        if (Object.keys(thread.batch || {}).length) reply.threadBatch=thread.batch;
      }
      return {stage,valid:() => c.headId === expectedHead && !activeIn(c.id) &&
        CognixStateSync.equal(turnRoute(c),expectedRoute) && memoryPermitted(c) === memoryEnabled &&
        (!transfer || CognixStateSync.equal(transfer,assembleHistory())) && (!sessionId || resumeId() === sessionId)};
    }
    if (!await save(true) || !state.chats.includes(c)) return;
    if (assistant) await window.CognixExtensions.validateAssistant(assistant,c);
    const verified = await CognixStateSync.acknowledgedDraftImages(attachments,files(c));
    await api.reserveRun({chatId:c.id,runId:id,headId:expectedHead,...(replayRef ? {replay:true} : {}),...(queueId ? {queueId,queueText:text} : {})});
    const sameMaterials = replay || queueId || CognixStateSync.equal(
      CognixStateSync.asReferences(attachments,verified),CognixStateSync.asReferences(permitted(files(c)),verified));
    if (!state.chats.includes(c) || c.headId !== expectedHead || !CognixStateSync.equal(turnRoute(c),expectedRoute) ||
        (assistant && !replay && !CognixStateSync.equal(assistant,window.CognixExtensions.activeAssistant(c,c.draft.trim()))) ||
        !sameMaterials || window.CognixPrivacy?.settings.historyEnabled === false || memoryPermitted(c) !== memoryEnabled ||
        (transfer && !CognixStateSync.equal(transfer,assembleHistory())) ||
        (!replay && !queueId && c.draft.trim() !== text) || (sessionId && resumeId() !== sessionId)) {
      await api.releaseRun(id); onError('当前对话或草稿已变化，请重新确认发送。'); return;
    }
  } catch (error) {
    await queueSync(true); onError(error.message || '无法启动此轮对话。'); return;
  } finally {if (!thread) {reservations.delete(c.id);syncSend();}}
  const request = stage(c);
  try {
    if (!await save(true)) throw new Error('未能保存此轮消息，请重试。');
    await api.startRun(request);
    if (runningTurns.has(id) && reply.note.startsWith('正在将')) {
      onEvent({type:'status',runId:id,text:'已开始运行，正在等待智能体回复…'});
    }
  }
  catch (e) {onEvent({runId:id,type:'error',message:e.message || '无法启动智能体。'});}

  function stage(c) {
    if (c.threadWorkspace) reply.taskWorkspace=c.threadWorkspace.mode==='git' ?
      uiText('独立 Git 工作树','Independent Git worktree') : uiText('独立工作副本','Independent working copy');
    if (!c.messages.length && c.title === '新对话') c.title = (text || attachments[0].name).replace(/\s+/g,' ').slice(0,40);
    reply.pendingRunId = id;
    reply.runApprovalMode = approvalMode || 'channel';
    const wantsPrediction = directSend && !scheduledRunId && !queueId && !replay && !compact && !attachments.length &&
      c === selected() && !c.sideChat && !c.sealed && document.visibilityState === 'visible' &&
      CognixModelCapabilities.predictionEnabled(window.CognixPreferences.current,c.harness);
    if (!thread) {
      if (c === selected()) $('announcer').textContent = '';
      if (usesComposerApproval) CognixApproval.consumeComposer(c,attachments);
      pendingForks.delete(c.id);
      runningTurns.set(id,{id,chatId:c.id,reply,sessionId,compact,
        predictionRoute:wantsPrediction ? expectedRoute : null});
    }
    if (c.archived) {
      window.CognixHistory.setArchived(c,false);
      window.CognixHistory.reveal(c);
    }
    if (!thread || c.id === state.selected) c.unread = false;
    // Resuming appends to the CLI's history. The old node can no longer resume
    // that session, even if this run is interrupted after the CLI accepts it.
    if (sessionId) {
      const previous = thread ? c.messages.find(item => item.id === parent.id) : parent;
      if (previous.nativeTurnId) previous.forkSessionId = sessionId;
      delete previous.sessionId;
      delete previous.goalSessionId;
    }
    if (replay) rememberVersion(c);
    if (!retryQuestion) c.messages.push(question);
    c.messages.push(reply);
    c.headId = reply.id;
    if (!replay && !queueId && (!thread || thread.consumeDraft)) {
      if (!thread) window.CognixResearch.clear(c);
      c.draft = '';
      delete c.draftAssistant;
      if (!thread) pendingFiles.delete(c.id);
    }
    c.updated = Date.now();
    if (!thread && c === selected() && !queueId && !scheduledRunId) {
      if ($('modal').open) closeModal();
      notice('');hideMentions();
      if (replay) $('prompt').focus();
    }
    if (!thread && c === selected()) {
      const restoreInput = !previousId && fromComposer &&
        [document.body,$('prompt'),$('send')].includes(document.activeElement);
      render({followThread:fromComposer || replay});
      if (restoreInput) $('prompt').focus({preventScroll:true});
    } else if (!thread) {renderSidebar();CognixTasks.sync();}
    const request = {runId:id,chatId:c.id,harness:c.harness,prompt};
    if (wantsPrediction) request.predictionRequested = true;
    if (compact) request.compact = true;
    if (forkFrom) request.forkFrom = forkFrom;
    if (approvalMode) request.approvalMode = approvalMode;
    if (approvalMode && approvalVersion) request.approvalVersion = approvalVersion;
    if (c.harness === 'codex') {
      if (research.mode !== 'native') request.researchMode = research.mode === 'off' ? 'disabled' : 'live';
      if (research.browserTool) request.browserTool = research.browserTool;
      if (sessionId && parent.browserToolRegistered) {
        request.browserToolRegistered = true;
        reply.browserToolRegistered = true;
      }
    }
    if (c.projectId) request.projectId=c.projectId;
    if (images.length) request.images = images;
    if (c.cwd) request.cwd=c.cwd;
    if (runModel) request.model=runModel;
    if (effort) request.reasoningEffort=effort;
    if (connection) {request.providerId=connection.id;request.providerRevision=connection.revision;}
    if (sessionId) {
      request.sessionId=sessionId;
      const previousUsage = c.harness === 'codex' && parent?.status === 'done' && CognixConversationTurn.tokenCounts(parent.usage?.session);
      if (previousUsage) request.previousUsage = previousUsage;
      if (c.harness==='codex' && !connection && !effort && parent?.reasoningEffort) request.resetReasoningEffort=true;
    }
    return request;
  }
}

function updateSidebarButton() {
  const layout=$('layout').classList;
  const open = isNarrow.matches ? layout.contains('sidebar-mobile') : !layout.contains('sidebar-closed');
  $('toggleSidebar').setAttribute('aria-label',uiText(open?'收起侧栏':'展开侧栏'));
  $('toggleSidebar').setAttribute('aria-expanded',String(open));$('sidebarShade').hidden=!isNarrow.matches || !open;
  $('main').inert = isNarrow.matches && open;
}
function dismissSidebar() {
  if (!$('layout').classList.contains('sidebar-mobile')) return;
  window.CognixHistory.rememberPosition();
  $('layout').classList.remove('sidebar-mobile');
  updateSidebarButton();
  $('toggleSidebar').focus();
}
function wire() {
  window.CognixSurfaces.wire();
  const noticePanel = $('noticeSurface');
  for (const event of ['pointerenter','focusin'])
    noticePanel.addEventListener(event,() => clearTimeout(noticeTimer));
  noticePanel.addEventListener('pointerleave',resumeNotice);
  noticePanel.addEventListener('focusout',() => queueMicrotask(resumeNotice));
  $('noticeDismiss').onclick = () => hideNotice(true);
  $('openSideChat').onclick = () => window.CognixChatActions.openSideChat(selected());
  document.addEventListener('cognix:privacy',() => {
    if (selected()) window.CognixChatActions.renderSideChat(selected());
  });
  $('openRemote').onclick=()=>window.CognixRemote.open();
  $('openCollaboration').onclick=()=>window.CognixCollaboration.open();
  window.CognixScheduledTurn?.wire();
  window.CognixMedia?.wire();
  window.CognixResearch.wire();
  document.addEventListener('cognix:language',() => {
    if (!selected()) return;
    const focused = document.activeElement;
    const message = focused.closest('.message'), session = focused.closest('.session-row');
    const owner = message || session;
    const position = owner ? [...owner.querySelectorAll('button,a')].indexOf(focused) : -1;
    render();
    updateSidebarButton();
    if (!focused.isConnected) {
      const current = message ? document.getElementById(message.id) :
        session && $('sessions').querySelector('[data-chat-id="'+CSS.escape(session.dataset.chatId)+'"]');
      const target = position >= 0 ? current?.querySelectorAll('button,a')[position] : current;
      (target || (focused.id && $(focused.id)) || $('prompt')).focus({preventScroll:true});
    }
  });
  $('firstUseHelp').onclick = () => window.CognixMaintenance.welcome();
  $('firstConnection').onclick = () => CognixFirstConnection.open();
  function sendKeyHint() {
    $('sendKeyHint').textContent = window.CognixPreferences.current.sendKey === 'ctrl-enter' ?
      uiText('Ctrl+Enter 发送，Enter 换行。','Ctrl+Enter sends. Enter starts a new line.') :
      uiText('Enter 发送，Shift+Enter 换行。','Enter sends. Shift+Enter starts a new line.');
    $('sendKeyHint').textContent += uiText(' ↑ 回看已发送的消息，↓ 返回，Esc 恢复草稿。',' Up recalls sent messages, Down moves forward, Esc restores the draft.');
  }
  sendKeyHint();
  document.addEventListener('cognix:preferences',() => {sendKeyHint();syncSend();});
  CognixTasks.wire();
  $('newChat').onclick=newChat;$('searchChats').onclick=searchChats;
  $('openProjects').onclick=() => openProjects();
  $('findInChat').onclick=() => window.CognixChatSearch.openLocal();
  $('restoreChat').onclick=() => {
    const chat = selected();
    window.CognixHistory.setArchived(chat,false);
    window.CognixHistory.reveal(chat);
    render(); save(true); $('prompt').focus(); notice('已恢复到最近对话。');
  };
  $('pickHarness').onclick=chooseHarness;
  $('pickModel').onclick=() => {
    const chat=selected();
    if (!chat) return;
    const issue=chatRouteIssue(chat);
    if (issue?.action==='harness') chooseHarness();
    else editModel(issue ? 'models' : 'overview');
  };
  $('closeModal').onclick=closeModal;
  $('modal').addEventListener('keydown',event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || !modalDismiss ||
        event.target.closest('dialog[open]') !== $('modal')) return;
    event.preventDefault();
    if (!event.repeat) modalDismiss();
  });
  $('modal').addEventListener('cancel',event => {
    if (event.target !== $('modal') || !modalDismiss) return;
    event.preventDefault();modalDismiss();
  });
  $('modal').addEventListener('close',() => {
    if ($('modal').open) return;
    if (noticePanel.parentElement === $('modal')) {
      document.body.append(noticePanel);
      resumeNotice();
    }
    setComposerAnchor(null);
    const opener = modalFocus;
    if (opener?.isConnected && !document.querySelector('dialog[open]')) {
      if ($('modal').dataset.surface === 'settings' && opener.closest('#sidebar') && !opener.getClientRects().length) {
        const focused = document.activeElement;
        if (focused === document.body || focused === opener || $('modal').contains(focused))
          $('toggleSidebar').focus({preventScroll:true});
      } else if (document.activeElement === document.body) {
        if (opener === $('composerRouteAction') && !opener.getClientRects().length) $('pickModel').focus({preventScroll:true});
        else opener.focus();
      }
    }
    modalFocus=null;modalDismiss=undefined;
  });
  window.addEventListener('resize',positionComposerDialog);
  document.addEventListener('scroll',positionComposerDialog,true);
  function onBackdrop(e) {
    const r = $('modal').getBoundingClientRect();
    return e.target === $('modal') && (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom);
  }
  let backdropPress = false;
  $('modal').addEventListener('pointerdown',e => {backdropPress = onBackdrop(e);});
  $('modal').addEventListener('click',e => {
    if (backdropPress && onBackdrop(e)) closeModal();
    backdropPress = false;
  });
  $('toggleSidebar').onclick = () => {
    window.CognixHistory.rememberPosition();
    const shown = $('layout').classList.toggle(isNarrow.matches ? 'sidebar-mobile' : 'sidebar-closed');
    updateSidebarButton();
    if (shown === isNarrow.matches) window.CognixHistory.showSidebar();
    if (shown && isNarrow.matches) $('newChat').focus();
  };
  $('sidebarShade').onclick=dismissSidebar;
  window.CognixClientUpdate.start();
  const sidebarToolsToggle = $('toggleSidebarTools');
  const extraSidebarTools = $('extraSidebarTools');
  function toggleSidebarTools() {
    const expanded = extraSidebarTools.hidden;
    const restoreFocus = !expanded && extraSidebarTools.contains(document.activeElement);
    extraSidebarTools.hidden = !expanded;
    sidebarToolsToggle.setAttribute('aria-expanded',String(expanded));
    if (restoreFocus) sidebarToolsToggle.focus();
  }
  sidebarToolsToggle.onclick = toggleSidebarTools;
  sidebarToolsToggle.onkeydown = event => {
    if (event.key !== 'ArrowDown' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (extraSidebarTools.hidden) toggleSidebarTools();
    $('openTasks').focus();
  };
  $('sessions').addEventListener('keydown',window.CognixHistory.keys);
  isNarrow.addEventListener('change',updateSidebarButton);updateSidebarButton();
  $('composerProject').onclick = chooseComposerProject;
  $('detachComposerProject').onclick = () => {
    const chat = selected();
    if (chat?.projectId) changeComposerWorkspace(chat,{projectId:null,cwd:''},$('detachComposerProject'),{outside:true});
  };
  $('clearComposerFolder').onclick = () => {
    const chat = selected();
    if (chat?.cwd && !folderPickerOpen) changeComposerWorkspace(chat,
      {projectId:chat.projectId,cwd:projectFor(chat)?.directory || ''},$('clearComposerFolder'));
  };
  const folderButton = $('pickFolder');
  folderButton.onclick = () => chooseComposerFolder(folderButton);
  wireMaterials();
  wireProjectContext();
  function updateDraft() {
    promptHistory.reset();
    const c=selected();if (!c) return;
    const hadDraft=Boolean(c.draft); c.draft=$('prompt').value;
    if (c.draftAssistant && !window.CognixExtensions.activeAssistant(c,c.draft)) delete c.draftAssistant;
    if (!c.messages.length && hadDraft !== Boolean(c.draft)) renderSidebar();
    syncSend();renderMentions();save();
  }
  const prompt = $('prompt');
  const composer = $('composer');
  const modal = $('modal');
  composerPrediction = createComposerPrediction({
    prompt,accept:$('acceptPrediction'),
    predict:(...args)=>api.predictRun(...args),
    placeholder:()=>uiText('输入消息，@ 引用资料，/ 查找命令…'),
    label:()=>uiText('按 Tab 采纳建议，按 Esc 忽略','Tab to accept the suggestion, Esc to dismiss'),
    eligible:source=>{
      const c = selected();
      return ready && c && c.id === source.chatId && c.headId === source.replyId &&
        source.route && CognixStateSync.equal(source.route,turnRoute(c)) && !c.sideChat && !c.archived && !c.sealed && !c.draft &&
        !composingChatId && !activeIn(c.id) && !reservations.has(c.id) && !jobsFor(c).length && !files(c).length &&
        !modal.open && $('mentions').hidden && $('composerRouteNotice').hidden && document.visibilityState === 'visible' &&
        window.CognixPrivacy?.settings.historyEnabled !== false && CognixModelCapabilities.predictionEnabled(window.CognixPreferences.current,c.harness);
    },
  });
  document.addEventListener('visibilitychange',composerPrediction.sync);
  document.addEventListener('cognix:privacy',composerPrediction.clear);
  document.addEventListener('cognix:language',composerPrediction.clear);
  window.addEventListener('pagehide',composerPrediction.clear);
  // Chromium treats editable fields as focus-visible on startup and pointer clicks.
  document.addEventListener('pointerdown',() => {
    composer.dataset.pointerFocus = '';
    modal.dataset.pointerFocus = '';
  },{capture:true,passive:true});
  document.addEventListener('keydown',event => {
    if (event.isComposing) return;
    if (event.target !== prompt || event.key === 'Tab' || event.key === 'F6') {
      delete composer.dataset.pointerFocus;
      delete prompt.dataset.startupFocus;
    }
    const keyboardOpen = (event.ctrlKey || event.metaKey) && event.key === ',';
    const keyboardActivate = event.target instanceof HTMLButtonElement && ['Enter',' '].includes(event.key);
    const navigatePicker = modal.hasAttribute('data-composer-popover') && /^(Arrow|Home|End)/.test(event.key);
    if (event.key === 'Tab' || keyboardOpen || keyboardActivate || navigatePicker) delete modal.dataset.pointerFocus;
  },{capture:true});
  prompt.addEventListener('compositionstart',() => {
    clearTimeout(compositionReset);
    committingPrompt = false;
    composingChatId = selected()?.id || null;
    hideMentions();
    syncSend();
  });
  prompt.addEventListener('compositionend',() => {
    const owner = composingChatId;
    composingChatId = null;
    // Some IMEs report the confirming Enter just after compositionend.
    committingPrompt = true;
    compositionReset = setTimeout(() => {committingPrompt = false;});
    if (owner === selected()?.id) updateDraft();
    else if (selected()) {prompt.value = selected().draft;syncSend();}
  });
  prompt.addEventListener('input',event => {
    if (!composingChatId && !event.isComposing) updateDraft();
  });
  composer.addEventListener('submit',e=>{
    e.preventDefault();
    if ((!composingChatId && !committingPrompt) || activeIn(selected()?.id)) void send();
  });
  prompt.addEventListener('keydown',e=>{
    if (composingChatId || e.isComposing || e.keyCode===229) return;
    if (committingPrompt && e.key === 'Enter') {e.preventDefault();return;}
    if (mentionKey(e)) return;
    composerPrediction.key(e);
    if (e.defaultPrevented) return;
    const chat = selected();
    if (chat && !committingPrompt && !reservations.has(chat.id) && promptHistory.key(e,chat,()=>displayConversationPath(chat))) {
      hideMentions();
      syncSend();
      return;
    }
    const isSendKey = window.CognixPreferences.current.sendKey !== 'ctrl-enter' || e.ctrlKey || e.metaKey;
    if (isSendKey && e.key==='Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      if (activeIn(selected()?.id)) {
        const enqueue = $('queueFollowup');
        if (!e.repeat && !enqueue.hidden && !enqueue.disabled && !$('turnControls').hidden) enqueue.click();
      } else if (!$('send').disabled) void send();
    }
  });
  window.CognixHome.wire();
  document.addEventListener('keydown',e=>{
    if (!ready || e.defaultPrevented || e.isComposing || e.keyCode === 229 ||
        (composingChatId && e.target === prompt) || document.querySelector('dialog[open]')) return;
    if (e.key === 'F6' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (e.shiftKey) $('prompt').focus(); else readLatestReply();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === ',' && !e.altKey && !e.shiftKey) {
      e.preventDefault();window.CognixPreferences.open();return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase()==='k') {e.preventDefault();searchChats();}
      if (e.key.toLowerCase()==='f' && !e.shiftKey && !e.altKey) {e.preventDefault();$('findInChat').click();}
      if (e.shiftKey && e.key.toLowerCase()==='o') {e.preventDefault();newChat();}
    } else if (e.key==='Escape') {
      if (!extraSidebarTools.hidden && (e.target === sidebarToolsToggle || extraSidebarTools.contains(e.target))) {
        e.preventDefault();
        toggleSidebarTools();
      } else dismissSidebar();
    }
  });
  api?.onRunEvent(onEvent);
  api?.onFlushState?.(purpose => purpose === 'vault' && $('temporaryDialog')?.open ? false : save(true));
  const catalogRequests = new Map();
  api?.onCatalogChanged?.(async kind => {
    const generation = (catalogRequests.get(kind) || 0) + 1;
    catalogRequests.set(kind,generation);
    try {
      if (kind === 'projects') {
        const catalog = await api.projectsList();
        if (catalogRequests.get(kind) !== generation) return;
        state.projectCatalog = catalog;
        document.dispatchEvent(new CustomEvent('cognix-projects-changed',{detail:catalog}));
      } else if (kind === 'providers') {
        await refreshProviderConnections();
        if (catalogRequests.get(kind) !== generation) return;
        for (const picker of document.querySelectorAll('dialog[open] .connection-picker'))
          picker.dispatchEvent(new Event('cognix-providers-changed'));
        document.dispatchEvent(new Event('cognix-providers-changed'));
      } else if (kind === 'extensions' || kind === 'presets') {
        window.CognixExtensions.changed(kind); return;
      }
      if (selected()) render();
    } catch (error) { notice(error.message || '无法更新其他窗口的设置。'); }
  });
  api?.onStateChanged?.(() => {
    if (refreshQueued) return;
    refreshQueued = true;
    saveChain = saveChain.then(() => {
      refreshQueued = false;
      return synchronize(true);
    }).catch(error => {notice(error.message || '无法同步其他窗口的对话。');return false;});
  });
}

function restore(data) {
  if (!data || !Array.isArray(data.chats)) return;
  state.historySort = ['recent','oldest','title'].includes(data.historySort) ? data.historySort : 'recent';
  for (const {id} of providers) {
    const value = data.modelDefaults?.[id];
    if (typeof value?.model === 'string' && typeof value?.providerId === 'string') {
      state.modelDefaults[id] = {model:value.model,providerId:value.providerId,
        reasoningEffort:CognixModelCapabilities.isEffort(value.reasoningEffort) ? value.reasoningEffort : '',
        providerRevision:typeof value.providerRevision === 'string' ? value.providerRevision : ''};
    }
  }
  state.chats = window.CognixVault.ordinary(data.chats).filter(c => c && typeof c.id==='string' && typeof c.title==='string' && Array.isArray(c.messages)).map(c => {
    const chat={...createChat(),...c};chat.harness=provider(chat.harness).id;
    for (const k of ['cwd','model','draft','providerId']) if(typeof chat[k]!=='string') chat[k]='';
    if (typeof chat.projectId !== 'string') chat.projectId=null;
    if (!Number.isInteger(chat.contextStart) || chat.contextStart < 0) delete chat.contextStart;
    if (!Number.isFinite(c.updated)) chat.updated = 0;
    window.CognixHistory.normalize(chat);
    restoreConversation(chat,data.version !== 2,Boolean(api?.commitState));
    if (Array.isArray(chat.draftFiles)) pendingFiles.set(chat.id,chat.draftFiles);
    return chat;
  });
  state.selected=state.chats.find(c=>c.id===data.selected)?.id || state.chats.find(c=>!c.archived)?.id || null;
}
async function boot() {
  const view = await api?.desktop?.info();
  if (view) window.CognixPreferences.apply(view.settings);
  await window.CognixPrivacy?.ready;
  window.CognixTemporary?.applyHistory(window.CognixPrivacy?.settings.historyEnabled !== false);
  let loadError='';
  try {if(api) {
    const saved = await api.loadState();
    if (saved) baseline = structuredClone(saved);
    restore(saved);
  }} catch(e){loadError='无法读取已保存的对话。';}
  try {if(api?.projectsList) state.projectCatalog = await api.projectsList();}
  catch {loadError += '无法读取项目，请重新打开项目与 Space。';}
  try {await refreshProviderConnections();}
  catch {loadError += '无法读取模型供应商，请重新打开桌面设置中的「模型设置」。';}
  if (!selected()) {const c=createChat(state.modelDefaults.codex);state.chats.push(c);state.selected=c.id;}
  window.CognixHistory.reveal(selected(),{restoring:true});
  ready=true;wire();render();
  if (api && !loadError) await queueSync(true);
  await window.CognixNavigation?.boot(view);
  $('layout').inert = false;
  $('layout').removeAttribute('aria-busy');
  document.querySelector('.skip-link').hidden = false;
  $('startup').hidden = true;
  if (view?.kind !== 'mini' && document.activeElement === document.body && !document.querySelector('dialog[open]')) {
    const prompt = $('prompt');
    prompt.focus({preventScroll:true});
    if (document.activeElement === prompt) {
      prompt.dataset.startupFocus = '';
      prompt.addEventListener('blur',() => {delete prompt.dataset.startupFocus;},{once:true});
    }
  }
  if (loadError) notice(loadError);
  await detect();
  if ($('modal').open) refreshAgentSettings();
}
void boot().catch(error => {
  console.error(error);
  if ($('startup').hidden) return;
  const status = $('startupStatus'), retry = $('startupRetry');
  status.textContent = uiText('无法打开本地工作台。','Could not open the local workspace.');
  retry.hidden = false;
  retry.onclick = () => location.reload();
  retry.focus();
});

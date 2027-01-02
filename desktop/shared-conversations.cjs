'use strict';

const {randomUUID} = require('node:crypto');
const {apply,equal,recoverDraft} = require('../renderer/conversation-sync.js');
const {preserveHistory} = require('./history-snapshots.cjs');
const {reserveThreads,verifyThreadWrite} = require('./project-threads.cjs');
const {interrupt:interruptReply,followups,readyFollowup} = require('../renderer/conversation-turn.js');
const terminalReplies = new Set(['done','error','cancelled']);
const maxQueued = 20;

// A renderer may have recovered a concurrent edit while an IPC save was in
// flight. The placeholder grants no workspace access and cannot start a turn.
function unavailableDraft(chat) {
  const marker = chat.threadWorkspace;
  return ['copy','git'].includes(marker?.mode) && marker.unavailable === true && Object.keys(marker).length === 2 &&
    chat.cwd === '' && chat.headId === null && Array.isArray(chat.messages) && !chat.messages.length;
}

function setFollowups(reply,items) {
  if (items.length) reply.queuedFollowup = items[0];
  else delete reply.queuedFollowup;
  if (items.length > 1) reply.queuedTail = items.slice(1);
  else delete reply.queuedTail;
}

// Move pending siblings only when the next answer has a durable parent AND
// the transport is ready. Never mutate message objects owned by a prior snapshot.
function advanceQueue(chat,parent,replyId) {
  const remaining = followups(parent).slice(1);
  chat.messages = chat.messages.map(m => {
    if (m.id === parent.id) {
      const {queuedFollowup,queuedTail,...saved} = m;
      return saved;
    }
    if (m.id !== replyId || !remaining.length) return m;
    const copy = {...m};
    setFollowups(copy,[...remaining,...followups(m)]);
    return copy;
  });
}

function markInterrupted(reply) {
  let changed = false;
  for (const input of followups(reply)) {
    if (input.delivery === 'sending') {input.delivery = 'uncertain';changed = true;}
  }
  return changed;
}

function routeOf(chat) {
  return ['harness','model','providerId','providerRevision','projectId','cwd'].map(key => chat[key] || '');
}

class SharedConversations {
  constructor(file, onChanged = () => {}) {
    this.file = file;
    this.observers = new Set();
    this.onChanged = (source,snapshot) => {
      for (const observe of this.observers) observe(snapshot);
      onChanged(source,snapshot);
    };
    this.pending = Promise.resolve();
    this.current = null;
    this.deleted = new Set();
    this.leases = new Map();
    this.handoffs = new Map();
  }

  enqueue(fn) {
    const task = this.pending.then(async () => {
      // A committed group is already durable if only the index readback
      // failed. Refresh it before taking any more edits, without treating
      // other live windows as a cold restart.
      if (this.refreshIndex) {
        this.current = await this.file.read();
        this.refreshIndex = false;
      }
      if (!this.current) {
        const data = await this.file.read() || {version:2,chats:[],modelDefaults:{},selected:null};
        // Only a cold main process can safely declare every pending turn interrupted.
        let changed = false;
        for (const chat of data.chats) for (const reply of chat.messages || []) {
          if (markInterrupted(reply)) changed = true;
          if (reply.status === 'pending') {
            if (reply.threadLinks || chat.messages.some(q=>q.id === reply.parentId && q.threadSource)) reply.threadInterrupted = true;
            interruptReply(reply,'上次运行已中断。'); changed = true;
          }
        }
        if (changed) await this.file.write(data);
        this.current = data;
      }
      return fn();
    });
    this.pending = task.catch(() => {});
    return task;
  }

  read() { return this.enqueue(() => this.current); }

  observe(listener) {
    this.observers.add(listener);
    return () => this.observers.delete(listener);
  }

  markRead(chatId,isReading) {
    return this.enqueue(async () => {
      const index = this.current.chats.findIndex(c => c.id === chatId && c.unread && !c.sealed);
      if (index < 0 || !isReading(chatId)) return;
      const chats = this.current.chats.slice();
      chats[index] = {...chats[index],unread:false};
      const next = {...this.current,chats};
      await this.file.write(next);
      this.current = next;
      this.onChanged(null,next);
    });
  }

  commit(patch,{source,primary,isReading} = {}) {
    return this.enqueue(async () => {
      if (!patch) return this.current;
      const sealed = new Set(this.current.chats.filter(chat => chat.sealed).map(chat => chat.id));
      // A stale edit, including a delete, must not replace a protected row.
      patch = {...patch,edits:patch.edits.filter(edit => !sealed.has(edit.id))};
      const consumedReceipts = [];
      for (const edit of patch.edits) {
        if (edit.create?.sealed || Object.hasOwn(edit.change?.set || {},'sealed') ||
            edit.change?.unset?.includes('sealed')) throw new Error('请从隐私设置更改聊天保护。');
        const lease = this.leases.get(edit.id);
        if (lease && edit.remove) throw new Error('请等待此对话生成结束后再删除。');
        if (edit.change && this.current.chats.find(chat=>chat.id===edit.id)?.threadWorkspace &&
            ['cwd','projectId'].some(key=>Object.hasOwn(edit.change.set || {},key) || edit.change.unset?.includes(key)))
          throw new Error('独立工作目录不能移到另一个项目。');
        // The renderer can only attach a binding that the host prepared for
        // this exact new turn. Dropping it would silently expose the original.
        if (edit.create?.threadWorkspace && (lease || !unavailableDraft(edit.create)) &&
            (!lease?.threadSource || lease.owner!==source ||
            !equal(edit.create.threadWorkspace,lease.binding) ||
            !edit.create.messages?.some(m=>m.pendingRunId===lease.runId)) ||
            Object.hasOwn(edit.change?.set || {},'threadWorkspace') || edit.change?.unset?.includes('threadWorkspace'))
          throw new Error('工作副本已变化，请重新创建线程。');
        // The host owns the queue field. An older renderer snapshot must
        // never erase a peer's queued message or restore a consumed one.
        for (const item of edit.messages || []) {
          if (item.change) {
            const fields = ['queuedFollowup','queuedTail','queuedSteer'];
            for (const field of fields) delete item.change.set[field];
            item.change.unset = item.change.unset.filter(key => !fields.includes(key));
          }
        }
      }
      const next = apply(this.current,patch,{
        primary, deleted:this.deleted, protectedHead:id => {
          const lease = this.leases.get(id);
          return lease && lease.owner !== source;
        }, recoverDraft:chat => recoverDraft(chat,randomUUID(),true),
      });
      // Consume only in the same disk transaction as the new question and
      // pending reply. A crash before that write leaves a recoverable queue.
      for (const edit of patch.edits) {
        const lease = this.leases.get(edit.id);
        if (!lease || lease.owner !== source) continue;
        const chat = next.chats.find(c => c.id === edit.id);
        // The foreground window can differ from the window that owns the turn.
        if (isReading && chat && edit.messages?.some(item => terminalReplies.has(item.change?.set.status)) &&
            !chat.messages.some(m => m.pendingRunId === lease.runId && m.status === 'pending')) {
          const previous = this.current.chats.find(c => c.id === edit.id);
          const pending = previous?.messages.find(m => m.pendingRunId === lease.runId && m.status === 'pending');
          if (pending && chat.messages.some(m => m.id === pending.id && terminalReplies.has(m.status))) {
            chat.unread = !isReading(edit.id);
          }
        }
        for (const [inputId, receipt] of lease.deliveries || []) {
          const original = chat?.messages.find(m => m.id === receipt.originalReplyId);
          const consumed = receipt.mode === 'steer'
            ? chat?.messages.some(m => m.id === receipt.replyId && m.timeline?.some(step => step.id === 'native:'+inputId))
            : chat?.messages.some(m => m.id === receipt.questionId && m.role === 'user' &&
              m.queuedFrom === inputId && m.parentId === receipt.originalReplyId) &&
              chat.messages.some(m => m.id === receipt.replyId && m.parentId === receipt.questionId);
          const field = receipt.mode === 'steer' ? 'queuedSteer' : 'queuedFollowup';
          if (consumed && original?.[field]?.id === inputId) {
            if (field === 'queuedFollowup') advanceQueue(chat,original,receipt.replyId);
            else {
              const copy = {...original};
              delete copy[field];
              chat.messages = chat.messages.map(m => m === original ? copy : m);
            }
            consumedReceipts.push([lease,inputId]);
          }
        }
        if (!lease.queueId || !lease.desktopQueue) continue;
        const question = chat?.messages.findLast(m => m.queuedFrom === lease.queueId && m.role === 'user' &&
          m.parentId === lease.headId);
        const parent = chat?.messages.find(m => m.id === lease.headId);
        const nextAnswer = question && chat.messages.find(m => m.parentId === question.id && m.role === 'assistant' &&
          (m.pendingRunId === lease.runId || (m.id === chat.headId && terminalReplies.has(m.status))));
        if (nextAnswer && parent?.queuedFollowup?.id === lease.queueId) advanceQueue(chat,parent,nextAnswer.id);
      }
      const groups = new Set();
      for (const {id,messages} of patch.edits) {
        const lease = this.leases.get(id);
        if (!lease?.threadGroup && !lease?.threadSource) continue;
        const previous = this.current.chats.find(c => c.id === id);
        const chat = next.chats.find(c => c.id === id);
        // A peer may save its draft or mark the thread as read. It cannot
        // rewrite a delegated message, move it, or redirect the parent report.
        if (source !== lease.owner && (!previous || messages?.length) ||
            previous && (!chat || !equal(routeOf(previous),routeOf(chat)) ||
              ['archived','reasoningEffort','contextStart'].some(key => previous[key] !== chat[key])))
          throw new Error('关联对话正在运行，请等本轮结束后再修改。');
        if (lease.committed) continue;
        if (!chat?.messages.some(m => m.pendingRunId === lease.runId)) continue;
        const parentId = lease.threadSource?.chatId || id;
        const group = this.leases.get(parentId);
        if (lease.owner !== source || group?.owner !== source || !group.threadGroup ||
            group.threadGroup.targets.some(t => this.leases.get(t.chatId)?.runId !== t.runId))
          throw new Error('请重新确认关联对话。');
        if (!groups.has(group)) verifyThreadWrite(next.chats,next.chats.find(c => c.id === parentId),group);
        groups.add(group);
      }
      if (!next.chats.some(c => c.id === next.selected)) next.selected = next.chats[0]?.id || null;
      // Draft keystrokes and streaming deltas cannot change branch ownership.
      if (patch.edits.some(edit=>edit.remove || edit.create || ['displaySource','contextStart','projectId','cwd']
        .some(key=>Object.hasOwn(edit.change?.set || {},key) || edit.change?.unset?.includes(key))))
        preserveHistory(this.current,next);
      if (equal(this.current,next)) return this.current;
      for (const group of groups) group.verifyDeliveries?.(next);
      await this.file.write(next);
      for (const lease of groups) {
        delete lease.verifyDeliveries;
        lease.committed = true;
        if (lease.plan?.meta.minutes) lease.deadline=Date.now()+lease.plan.meta.minutes*60_000;
        lease.commitSpaces?.();
        for (const target of lease.threadGroup.targets) {
          const child = this.leases.get(target.chatId);
          if (child?.runId === target.runId) {
            child.committed = true;
            if (lease.deadline) child.deadline=lease.deadline;
          }
        }
      }
      this.refreshIndex = groups.size > 0;
      this.current = await this.file.read(); // Return the durable image references.
      this.refreshIndex = false;
      for (const [lease,inputId] of consumedReceipts) lease.deliveries.delete(inputId);
      for (const edit of patch.edits) if (edit.remove) this.deleted.add(edit.id);
      this.onChanged(source,this.current);
      return this.current;
    });
  }

  queue({chatId,replyId,action,queueId,text,mode,draft,direction,expectedText},native) {
    return this.enqueue(async () => {
      const next = structuredClone(this.current);
      const chat = next.chats.find(c => c.id === chatId);
      const reply = chat?.messages.find(m => m.id === replyId && m.role === 'assistant');
      if (!reply || chat.sealed || reply.inherited) throw new Error('找不到此轮任务。');
      const lease = this.leases.get(chatId);
      const field = mode === 'steer' ? 'queuedSteer' : 'queuedFollowup';
      const items = followups(reply);
      const index = items.findIndex(item => item.id === queueId);
      const queued = field === 'queuedSteer' ? reply.queuedSteer : items[index];
      let created;
      if (action === 'add') {
        if (reply.status !== 'pending' || !lease || lease.runId !== reply.pendingRunId || lease.cancelled)
          throw new Error('此轮已经结束，请直接发送下一条消息。');
        if (chat.harness === 'stepcode' && !Object.hasOwn(lease,'nativeQueue'))
          throw new Error('正在确认 Step Code 的运行能力，请稍候。');
        if ((native && !lease.nativeQueue) || (!native && (mode === 'steer' || (lease.nativeQueue && !items.length))))
          throw new Error('当前运行的队列已经变化，请重新打开任务。');
        if (reply[field] && (native || !draft)) throw new Error('本轮已有同类排队消息。');
        // Keep a slot for a Step conversion until the CLI accepts it or we
        // restore the original. Another window can enqueue in the meantime.
        if (field === 'queuedFollowup' && items.length + (lease.steerTransferId ? 1 : 0) >= maxQueued)
          throw new Error('最多可排队 20 条消息。');
        if (draft && (native || chat.headId !== replyId || lease.desktopQueue !== true ||
            (chat.draft || '') !== draft.text || draft.text.trim() !== text ||
            !equal(chat.draftFiles || [],draft.files)))
          throw new Error('当前轮次或草稿已更改，请检查后重试。');
        const attachments = native?.images || (draft && chat.draftFiles);
        if (typeof text !== 'string' || (!text.trim() && !attachments?.length) || text.length > 32000)
          throw new Error('请输入文字或添加图片，文字最多 32000 个字符。');
        created = {id:randomUUID(),text:text.trim(),route:routeOf(chat),
          ...(native && {mode:'native'}),...(attachments?.length && {attachments})};
        if (field === 'queuedSteer') {
          if (native.fromQueue) {
            const at = items.findIndex(item => item.id === native.fromQueue);
            const item = items[at];
            if (!item || item.mode || item.delivery || item.attachments?.length || item.text !== text ||
                !equal(item.route,routeOf(chat))) throw new Error('排队消息或连接已变化。');
            native.original = {at,item};
            items.splice(at,1);
            setFollowups(reply,items);
          }
          reply.queuedSteer = created;
        } else setFollowups(reply,[...items,created]);
        if (draft) {chat.draft = ''; delete chat.draftFiles; delete chat.draftAssistant;}
      } else if (['remove','restore','edit','move','requeue'].includes(action)) {
        const locked = id => lease?.queueId === id || this.handoffs.has(id);
        if (!queued || queued.id !== queueId ||
            locked(queueId) || queued.delivery === 'sending' ||
            (expectedText !== undefined && expectedText !== queued.text) ||
            (action === 'restore' && reply.status === 'pending' && queued.delivery !== 'notSent') ||
            (queued.mode === 'native' && lease && !native?.rollback))
          throw new Error('排队消息已变化或正在发送。');
        if (action === 'requeue') {
          if (queued.mode || queued.delivery !== 'notSent' || expectedText !== queued.text ||
              chat.headId !== reply.id || !equal(queued.route,routeOf(chat)))
            throw new Error('当前引导无法改为追问，请取回草稿后检查。');
          delete queued.delivery;
        } else if (action === 'edit' || action === 'move') {
          if (queued.mode || queued.delivery || expectedText !== queued.text)
            throw new Error('无法修改已送出的消息。');
          if (action === 'edit') {
            if (typeof text !== 'string' || (!text.trim() && !queued.attachments?.length) || text.length > 32000)
              throw new Error('请输入有效内容，文字最多 32000 个字符。');
            queued.text = text.trim();
          } else {
            const other = items[index+direction];
            if (![1,-1].includes(direction) || !other || other.mode || other.delivery || locked(other.id))
              throw new Error('无法移动到该位置。');
            [items[index],items[index+direction]] = [other,queued];
          }
        } else if (field === 'queuedSteer') {
          delete reply.queuedSteer;
          if (native?.original) items.splice(native.original.at,0,native.original.item);
        } else items.splice(index,1);
        setFollowups(reply,items);
        if (action === 'restore') {
          const sameDraft = (chat.draft || '').trim() === queued.text && equal(chat.draftFiles || [],queued.attachments || []);
          const files = sameDraft ? chat.draftFiles || [] : [...(chat.draftFiles || []),...(queued.attachments || [])];
          if (files.length > 5) throw new Error('取回后将超过五份附件，请先整理当前草稿。');
          if (!sameDraft) chat.draft = [chat.draft,queued.text].filter(Boolean).join('\n');
          if (files.length) chat.draftFiles = files;
        }
      } else throw new Error('未知的排队操作。');
      await this.file.write(next);
      this.current = native?.images?.length ? await this.file.read() : next;
      if (native?.fromQueue && created) lease.steerTransferId = created.id;
      this.onChanged(null,this.current);
      const saved = this.current.chats.find(c => c.id === chatId).messages.find(m => m.id === replyId);
      return created && field === 'queuedFollowup' ? followups(saved).find(i => i.id === created.id) : saved[field] || null;
    });
  }
  async steerQueued(request,control) {
    const {chatId,replyId}=request;
    const direct=request.action==='steerDraft';
    const queueId=direct ? randomUUID() : request.queueId;
    // Persist the handoff before dispatch. An ambiguous ACK must not turn
    // guidance into a second automatic request after a crash.
    const {action,runId} = await this.enqueue(async () => {
      const next = structuredClone(this.current);
      const chat = next.chats.find(c => c.id === chatId);
      const reply = chat?.messages.find(m => m.id === replyId);
      const items = followups(reply);
      const lease = this.leases.get(chatId);
      if (!reply || chat.sealed || reply.inherited || chat.headId !== replyId || reply.status !== 'pending' ||
          !lease?.canSteer || lease.cancelled || lease.runId !== reply.pendingRunId ||
          reply.queuedSteer || items.some(q => q.delivery === 'sending'))
        throw new Error('消息或本轮引导能力已变化。');
      let item;
      if (direct) {
        // Save a visible pending row and clear only the exact draft that
        // initiated this request. A slow tool must never lock the editor.
        if (lease.nativeQueue || request.runId !== lease.runId || typeof request.draft !== 'string' ||
            chat.draft !== request.draft || chat.draftFiles?.length || items.length >= maxQueued)
          throw new Error('草稿或队列已变化，请检查后重试。');
        item={id:queueId,text:request.draft.trim(),route:routeOf(chat)};
        setFollowups(reply,[...items,item]);
        chat.draft='';delete chat.draftFiles;delete chat.draftAssistant;
      } else {
        item=items.find(q=>q.id===queueId);
        if (!item || !equal(item.route,routeOf(chat)) || item.mode || item.delivery || item.text!==request.expectedText)
          throw new Error('消息或本轮引导能力已变化。');
      }
      if (!item.text || item.attachments?.length || item.text.length > 8000)
        throw new Error('仅可将不含附件且不超过 8,000 字符的消息转为引导。');
      const action = {type:'steer',replyId,text:item.text};
      // StepInputs atomically exchanges an item for a native receipt.
      if (lease.nativeQueue) action.fromQueue = queueId;
      else {
        item.delivery = 'sending';
        await this.file.write(next);
        this.current = next; this.onChanged(null,next);
      }
      return {action,runId:lease.runId};
    });
    if (action.fromQueue) return control(runId,action);
    let failure;
    try {await control(runId,action);}
    catch (error) {failure = error;}
    await this.enqueue(async () => {
      const next = structuredClone(this.current);
      const chat = next.chats.find(c => c.id === chatId);
      const reply = chat?.messages.find(m => m.id === replyId);
      const items = followups(reply);
      const item = items.find(q => q.id === queueId);
      if (item?.delivery !== 'sending') return;
      if (!failure) setFollowups(reply,items.filter(q => q !== item));
      else if (failure.deliveryUncertain) item.delivery = 'uncertain';
      else if (failure.deliveryNotSent) item.delivery = 'notSent';
      // Deferred adapters explicitly signal non-delivery. A generic failure
      // during shutdown must not silently turn a guide into a follow-up.
      else if (['claude','qwen','zcode','deepseek','antigravity'].includes(chat.harness)) item.delivery = 'uncertain';
      else if (direct) item.delivery = 'notSent';
      else if (reply.status !== 'pending') item.delivery = 'uncertain';
      else delete item.delivery;
      await this.file.write(next);
      this.current = next;this.onChanged(null,next);
    });
    if (failure) throw failure;
  }

  reserve({runId,chatId,headId,queueId,queueText,replay,threadGroup},owner,approved) {
    return this.enqueue(() => {
      if (![runId,chatId].every(id => typeof id === 'string' && /^[\w:-]{1,200}$/.test(id))) throw new Error('对话标识无效。');
      if (this.leases.has(chatId) || [...this.leases.values()].some(lease => lease.runId === runId || lease.forkSource === chatId))
        throw new Error('这段对话已在另一个窗口生成回复。');
      const chat = this.current.chats.find(c => c.id === chatId);
      if (chat?.sealed) throw new Error('此聊天已锁定。');
      if (chat?.threadWorkspace?.unavailable) throw new Error('工作副本不可用。请从原项目新开对话。');
      if (!chat || (chat.headId || null) !== (headId || null)) throw new Error('这段对话已有变化，请检查最新消息后再发送。');
      if (queueId != null) {
        const parent = chat.messages.find(m => m.id === headId);
        const queued = readyFollowup(parent);
        if (!queued || queued.id !== queueId ||
            (queueText !== undefined && queueText !== queued.text) || !equal(queued.route,routeOf(chat)))
          throw new Error('排队消息或连接已变化，可将文字放回草稿后重新发送。');
      }
      // The renderer transfers the session from the old head to the pending
      // turn. Retain its identity only for this lease to validate /compact.
      const parent = chat.messages.find(m=>m.id===headId);
      let batch;
      if (threadGroup) {
        if (replay || queueId) throw new Error('此轮无法同时重放或消费队列。');
        batch=reserveThreads(this,chat,runId,threadGroup,owner,approved);
      }
      // Conversation edits use copy-on-write. Retain the pre-edit path only while replaying.
      this.leases.set(chatId,{owner,runId,queueId,headId,...(threadGroup && {threadGroup,...batch,unsentDraft:chat.draft}),
        ...(parent?.sessionId && {nativeSession:parent.sessionId,nativeParent:parent}),
        ...(replay && !queueId && {replaySource:chat})});
      return true;
    });
  }
  hasOwner(owner) {
    return [...this.leases.values()].some(lease => lease.owner === owner) || [...this.handoffs.values()].includes(owner);
  }
  requestCancel(runId) {
    const lease = [...this.leases.values()].find(item => item.runId === runId);
    if (lease) lease.cancelled = true;
  }
  wasCancelled(runId) { return [...this.leases.values()].some(lease => lease.runId === runId && lease.cancelled); }
  owned(runId,owner,chatId) {
    const leases = chatId ? [this.leases.get(chatId)] : this.leases.values();
    return [...leases].some(lease => lease && lease.runId === runId && lease.owner === owner);
  }
  finishQueue(id,owner) { if (this.handoffs.get(id) === owner) this.handoffs.delete(id); }
  finishRun(runId,owner,queueId) {
    return this.enqueue(async () => {
      const entry = [...this.leases].find(([,l]) => l.runId === runId && l.owner === owner);
      if (!entry) return false;
      const [id,lease] = entry;
      // The renderer may lose both the commit acknowledgement and its retry.
      // Releasing an unstarted group must never leave orphaned pending replies.
      if (lease.committed && !lease.started && (lease.threadGroup || lease.threadSource)) {
        const parentId = lease.threadSource?.chatId || id;
        const parent = this.leases.get(parentId);
        const members = parent?.threadGroup && parent.owner === owner && !parent.started &&
          (!lease.threadSource || parent.threadGroup.replyId === lease.threadSource.replyId)
          ? [{chatId:parentId,runId:parent.runId},...parent.threadGroup.targets] : [{chatId:id,runId}];
        const next = structuredClone(this.current);
        let changed = false;
        for (const member of members) {
          const slot = this.leases.get(member.chatId);
          if (!slot?.committed || slot.owner !== owner || slot.started || slot.runId !== member.runId) continue;
          const c = next.chats.find(chat => chat.id === member.chatId);
          const reply = c?.messages.find(m => m.pendingRunId === slot.runId && m.status === 'pending');
          if (!reply) continue;
          interruptReply(reply,'未能确认保存，本轮未发送。');
          reply.threadInterrupted = true;
          if (slot.nativeSession) reply.sessionId = slot.nativeSession;
          if (slot.unsentDraft && !c.draft && !c.draftFiles?.length && !c.draftAssistant) c.draft = slot.unsentDraft;
          changed = true;
        }
        if (changed) {
          await this.file.write(next);
          this.current = next;
          this.onChanged(null,next);
        }
      }
      if (!lease.committed && lease.discardSpaces) {
        try {await lease.discardSpaces();}
        catch (error) {this.release(runId,owner,queueId);throw error;}
      }
      return this.release(runId,owner,queueId);
    });
  }
  release(runId,owner,queueId) {
    for (const [id,lease] of this.leases) {
      if (lease.runId === runId && lease.owner === owner) {
        const chat = this.current?.chats.find(c => c.id === id);
        if (queueId && chat?.messages.some(m => m.status === 'done' && readyFollowup(m)?.id === queueId)) {
          this.handoffs.set(queueId,owner);
        }
        this.leases.delete(id); return true;
      }
    }
    return false;
  }
  interrupt(owner) {
    return this.enqueue(async () => {
      for (const id of this.handoffs.keys()) this.finishQueue(id,owner);
      const next = structuredClone(this.current);
      let changed = false;
      for (const [id,lease] of this.leases) {
        if (lease.owner !== owner) continue;
        if (!lease.committed) await lease.discardSpaces?.().catch(error=>console.warn(error.message));
        this.leases.delete(id);
        const reply = next.chats.find(c => c.id === id)?.messages.find(m => m.pendingRunId === lease.runId);
        if (reply && markInterrupted(reply)) changed = true;
        if (reply?.status === 'pending') {
          if (lease.threadGroup || lease.threadSource) reply.threadInterrupted = true;
          interruptReply(reply,'生成窗口关闭，本轮已中断。'); changed = true;
        }
      }
      if (changed) {
        await this.file.write(next); this.current = next; this.onChanged(owner,next);
      }
    });
  }
}
module.exports = {SharedConversations};

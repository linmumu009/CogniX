'use strict';

const {randomUUID} = require('node:crypto');
const {apply,equal} = require('../renderer/conversation-sync.js');
const {interrupt:interruptReply} = require('../renderer/conversation-turn.js');
const terminalReplies = new Set(['done','error','cancelled']);

function routeOf(chat) {
  return ['harness','model','providerId','providerRevision','projectId','cwd'].map(key => chat[key] || '');
}

class SharedConversations {
  constructor(file, onChanged = () => {}) {
    this.file = file;
    this.onChanged = onChanged;
    this.pending = Promise.resolve();
    this.current = null;
    this.deleted = new Set();
    this.leases = new Map();
    this.handoffs = new Map();
  }

  enqueue(fn) {
    const task = this.pending.then(async () => {
      if (!this.current) {
        const data = await this.file.read() || {version:2,chats:[],modelDefaults:{},selected:null};
        // Only a cold main process can safely declare every pending turn interrupted.
        let changed = false;
        for (const chat of data.chats) for (const reply of chat.messages || []) {
          if (reply.status === 'pending') {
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
        // The host owns the queue field. An older renderer snapshot must
        // never erase a peer's queued message or restore a consumed one.
        for (const item of edit.messages || []) {
          if (item.change) {
            delete item.change.set.queuedFollowup;
            delete item.change.set.queuedSteer;
            item.change.unset = item.change.unset.filter(key => !['queuedFollowup','queuedSteer'].includes(key));
          }
        }
      }
      const next = apply(this.current,patch,{
        primary, deleted:this.deleted, protectedHead:id => {
          const lease = this.leases.get(id);
          return lease && lease.owner !== source;
        }, recoverDraft:chat => ({
          ...chat,id:randomUUID(),title:'恢复的草稿 · '+chat.title,messages:[],headId:null,
          archived:false,unread:false,pinned:false,updated:Date.now(),contextStart:0,
        }),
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
            const copy = {...original};
            delete copy[field];
            chat.messages = chat.messages.map(m => m === original ? copy : m);
            consumedReceipts.push([lease,inputId]);
          }
        }
        if (!lease.queueId || !lease.desktopQueue) continue;
        const question = chat?.messages.findLast(m => m.queuedFrom === lease.queueId && m.role === 'user' &&
          m.parentId === lease.headId);
        const parent = chat?.messages.find(m => m.id === lease.headId);
        if (question && parent?.queuedFollowup?.id === lease.queueId &&
            chat.messages.some(m => m.parentId === question.id && m.role === 'assistant' &&
              (m.pendingRunId === lease.runId || (m.id === chat.headId && terminalReplies.has(m.status))))) {
          chat.messages = chat.messages.map(m => {
            if (m !== parent) return m;
            const {queuedFollowup,...saved} = m;
            return saved;
          });
        }
      }
      if (!next.chats.some(c => c.id === next.selected)) next.selected = next.chats[0]?.id || null;
      if (equal(this.current,next)) return this.current;
      await this.file.write(next);
      this.current = await this.file.read(); // Return the durable image references.
      for (const [lease,inputId] of consumedReceipts) lease.deliveries.delete(inputId);
      for (const edit of patch.edits) if (edit.remove) this.deleted.add(edit.id);
      this.onChanged(source,this.current);
      return this.current;
    });
  }

  queue({chatId,replyId,action,queueId,text,mode,draft},native) {
    return this.enqueue(async () => {
      const next = structuredClone(this.current);
      const chat = next.chats.find(c => c.id === chatId);
      const reply = chat?.messages.find(m => m.id === replyId && m.role === 'assistant');
      if (!reply) throw new Error('找不到此轮任务。');
      const lease = this.leases.get(chatId);
      const field = mode === 'steer' ? 'queuedSteer' : 'queuedFollowup';
      const queued = reply[field];
      if (action === 'add') {
        if (reply.status !== 'pending' || !lease || lease.runId !== reply.pendingRunId || lease.cancelled)
          throw new Error('此轮已经结束，请直接发送下一条消息。');
        if (chat.harness === 'stepcode' && !Object.hasOwn(lease,'nativeQueue'))
          throw new Error('正在确认 Step Code 的运行能力，请稍候。');
        if (Boolean(lease.nativeQueue) !== Boolean(native) || (mode === 'steer' && !native))
          throw new Error('当前运行的队列已经变化，请重新打开任务。');
        if (queued) throw new Error('本轮已有同类排队消息。');
        if (draft && (native || chat.headId !== replyId || lease.desktopQueue !== true ||
            (chat.draft || '') !== draft.text || draft.text.trim() !== text ||
            !equal(chat.draftFiles || [],draft.files)))
          throw new Error('当前轮次或草稿已更改，请检查后重试。');
        const attachments = native?.images || (draft && chat.draftFiles);
        if (typeof text !== 'string' || (!text.trim() && !attachments?.length) || text.length > 32000)
          throw new Error('请输入文字或添加图片，文字最多 32000 个字符。');
        reply[field] = {id:randomUUID(),text:text.trim(),route:routeOf(chat),
          ...(native && {mode:'native'}),...(attachments?.length && {attachments})};
        if (draft) {chat.draft = ''; delete chat.draftFiles; delete chat.draftAssistant;}
      } else if (action === 'remove' || action === 'restore') {
        if (!queued || queued.id !== queueId || lease?.queueId === queueId ||
            (action === 'restore' && (reply.status === 'pending' || this.handoffs.has(queueId))) ||
            (queued.mode === 'native' && lease && !native?.rollback))
          throw new Error('排队消息已变化或正在发送。');
        if (action === 'restore') {
          const sameDraft = (chat.draft || '').trim() === queued.text && equal(chat.draftFiles || [],queued.attachments || []);
          const files = sameDraft ? chat.draftFiles || [] : [...(chat.draftFiles || []),...(queued.attachments || [])];
          if (files.length > 5) throw new Error('取回后将超过五份附件，请先整理当前草稿。');
          if (!sameDraft) chat.draft = [chat.draft,queued.text].filter(Boolean).join('\n');
          if (files.length) chat.draftFiles = files;
        }
        delete reply[field];
      } else throw new Error('未知的排队操作。');
      await this.file.write(next);
      this.current = native?.images?.length ? await this.file.read() : next;
      this.onChanged(null,this.current);
      return this.current.chats.find(c => c.id === chatId).messages.find(m => m.id === replyId)[field] || null;
    });
  }
  reserve({runId,chatId,headId,queueId,replay},owner) {
    return this.enqueue(() => {
      if (![runId,chatId].every(id => typeof id === 'string' && /^[\w:-]{1,200}$/.test(id))) throw new Error('对话标识无效。');
      if (this.leases.has(chatId) || [...this.leases.values()].some(lease => lease.runId === runId || lease.forkSource === chatId))
        throw new Error('这段对话已在另一个窗口生成回复。');
      const chat = this.current.chats.find(c => c.id === chatId);
      if (chat?.sealed) throw new Error('此聊天已锁定。');
      if (!chat || (chat.headId || null) !== (headId || null)) throw new Error('这段对话已有变化，请检查最新消息后再发送。');
      if (queueId != null) {
        const queued = chat.messages.find(m => m.id === headId)?.queuedFollowup;
        if (!queued || queued.mode === 'native' || queued.id !== queueId || !equal(queued.route,routeOf(chat)))
          throw new Error('排队消息或连接已变化，可将文字放回草稿后重新发送。');
      }
      // The renderer transfers the session from the old head to the pending
      // turn. Retain its identity only for this lease to validate /compact.
      const parent = chat.messages.find(m=>m.id===headId);
      // Conversation edits use copy-on-write. Retain the pre-edit path only while replaying.
      this.leases.set(chatId,{owner,runId,queueId,headId,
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
  release(runId,owner,queueId) {
    for (const [id,lease] of this.leases) {
      if (lease.runId === runId && lease.owner === owner) {
        const chat = this.current?.chats.find(c => c.id === id);
        if (queueId && chat?.messages.some(m => m.status === 'done' && m.queuedFollowup?.mode !== 'native' && m.queuedFollowup?.id === queueId)) {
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
        this.leases.delete(id);
        const reply = next.chats.find(c => c.id === id)?.messages.find(m => m.pendingRunId === lease.runId);
        if (reply?.status === 'pending') {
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

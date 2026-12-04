'use strict';

const {randomUUID} = require('node:crypto');
const {apply,equal} = require('../renderer/conversation-sync.js');

function routeOf(chat) {
  return ['harness','model','providerId','providerRevision','projectId','cwd'].map(key => chat[key] || '');
}

function interruptReply(reply, note) {
  reply.status = 'cancelled';
  reply.note = note;
  delete reply.pendingRunId;
  delete reply.sessionId;
  delete reply.canSteer;
  for (const step of reply.timeline || []) {
    if (step.status === 'waiting') {step.status = 'closed'; step.outcome = 'expired';}
    else if (step.status === 'running') step.status = 'closed';
  }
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

  commit(patch,{source,primary} = {}) {
    return this.enqueue(async () => {
      if (!patch) return this.current;
      const sealed = new Set(this.current.chats.filter(chat => chat.sealed).map(chat => chat.id));
      // A stale edit, including a delete, must not replace a protected row.
      patch = {...patch,edits:patch.edits.filter(edit => !sealed.has(edit.id))};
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
            item.change.unset = item.change.unset.filter(key => key !== 'queuedFollowup');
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
        if (lease?.owner !== source || !lease?.queueId) continue;
        const chat = next.chats.find(c => c.id === edit.id);
        const question = chat?.messages.find(m => m.queuedFrom === lease.queueId && m.role === 'user' &&
          m.parentId === lease.headId);
        const parent = chat?.messages.find(m => m.id === lease.headId);
        if (question && parent?.queuedFollowup?.id === lease.queueId &&
            chat.messages.some(m => m.parentId === question.id && m.pendingRunId === lease.runId)) {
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
      for (const edit of patch.edits) if (edit.remove) this.deleted.add(edit.id);
      this.onChanged(source,this.current);
      return this.current;
    });
  }

  queue({chatId,replyId,action,queueId,text}) {
    return this.enqueue(async () => {
      const next = structuredClone(this.current);
      const chat = next.chats.find(c => c.id === chatId);
      const reply = chat?.messages.find(m => m.id === replyId && m.role === 'assistant');
      if (!reply) throw new Error('找不到此轮任务。');
      const lease = this.leases.get(chatId);
      if (action === 'add') {
        if (reply.status !== 'pending' || !lease || lease.runId !== reply.pendingRunId)
          throw new Error('此轮已经结束，请直接发送下一条消息。');
        if (reply.queuedFollowup) throw new Error('本轮已有排队消息。');
        if (typeof text !== 'string' || !text.trim() || text.length > 32000)
          throw new Error('排队消息需要 1 至 32000 个字符。');
        reply.queuedFollowup = {id:randomUUID(),text:text.trim(),route:routeOf(chat)};
      } else if (action === 'remove') {
        if (!reply.queuedFollowup || reply.queuedFollowup.id !== queueId || lease?.queueId === queueId)
          throw new Error('排队消息已变化或正在发送。');
        delete reply.queuedFollowup;
      } else throw new Error('未知的排队操作。');
      await this.file.write(next);
      this.current = next; this.onChanged(null,next);
      return reply.queuedFollowup || null;
    });
  }
  reserve({runId,chatId,headId,queueId},owner) {
    return this.enqueue(() => {
      if (![runId,chatId].every(id => typeof id === 'string' && /^[\w:-]{1,200}$/.test(id))) throw new Error('对话标识无效。');
      if (this.leases.has(chatId) || [...this.leases.values()].some(lease => lease.runId === runId))
        throw new Error('这段对话已在另一个窗口生成回复。');
      const chat = this.current.chats.find(c => c.id === chatId);
      if (chat?.sealed) throw new Error('此聊天已锁定。');
      if (!chat || (chat.headId || null) !== (headId || null)) throw new Error('这段对话已有变化，请检查最新消息后再发送。');
      if (queueId != null) {
        const queued = chat.messages.find(m => m.id === headId)?.queuedFollowup;
        if (!queued || queued.id !== queueId || !equal(queued.route,routeOf(chat)))
          throw new Error('排队消息或连接已变化，可将文字放回草稿后重新发送。');
      }
      this.leases.set(chatId,{owner,runId,queueId,headId});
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
        if (queueId && chat?.messages.some(m => m.status === 'done' && m.queuedFollowup?.id === queueId)) {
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

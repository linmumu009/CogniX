'use strict';

const {randomUUID} = require('node:crypto');
const {apply,equal} = require('../renderer/conversation-sync.js');

class SharedConversations {
  constructor(file, onChanged = () => {}) {
    this.file = file;
    this.onChanged = onChanged;
    this.pending = Promise.resolve();
    this.current = null;
    this.deleted = new Set();
    this.leases = new Map();
  }

  enqueue(fn) {
    const task = this.pending.then(async () => {
      if (!this.current) {
        const data = await this.file.read() || {version:2,chats:[],modelDefaults:{},selected:null};
        // Only a cold main process can safely declare every pending turn interrupted.
        let changed = false;
        for (const chat of data.chats) for (const reply of chat.messages || []) {
          if (reply.status === 'pending') {
            reply.status = 'cancelled'; reply.note = '上次运行已中断。';
            delete reply.pendingRunId; delete reply.sessionId; changed = true;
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
      for (const edit of patch.edits) {
        const lease = this.leases.get(edit.id);
        if (lease && edit.remove) throw new Error('请等待此对话生成结束后再删除。');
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
      if (!next.chats.some(c => c.id === next.selected)) next.selected = next.chats[0]?.id || null;
      if (equal(this.current,next)) return this.current;
      await this.file.write(next);
      this.current = await this.file.read(); // Return the durable image references.
      for (const edit of patch.edits) if (edit.remove) this.deleted.add(edit.id);
      this.onChanged(source,this.current);
      return this.current;
    });
  }

  reserve({runId,chatId,headId},owner) {
    return this.enqueue(() => {
      if (![runId,chatId].every(id => typeof id === 'string' && /^[\w:-]{1,200}$/.test(id))) throw new Error('对话标识无效。');
      if (this.leases.has(chatId) || [...this.leases.values()].some(lease => lease.runId === runId))
        throw new Error('这段对话已在另一个窗口生成回复。');
      const chat = this.current.chats.find(c => c.id === chatId);
      if (!chat || (chat.headId || null) !== (headId || null)) throw new Error('这段对话已有变化，请检查最新消息后再发送。');
      this.leases.set(chatId,{owner,runId});
      return true;
    });
  }
  hasOwner(owner) { return [...this.leases.values()].some(lease => lease.owner === owner); }
  requestCancel(runId) {
    const lease = [...this.leases.values()].find(item => item.runId === runId);
    if (lease) lease.cancelled = true;
  }
  wasCancelled(runId) { return [...this.leases.values()].some(lease => lease.runId === runId && lease.cancelled); }
  owned(runId,owner,chatId) {
    const leases = chatId ? [this.leases.get(chatId)] : this.leases.values();
    return [...leases].some(lease => lease && lease.runId === runId && lease.owner === owner);
  }
  release(runId,owner) {
    for (const [id,lease] of this.leases) {
      if (lease.runId === runId && lease.owner === owner) { this.leases.delete(id); return true; }
    }
    return false;
  }
  interrupt(owner) {
    return this.enqueue(async () => {
      const next = structuredClone(this.current);
      let changed = false;
      for (const [id,lease] of this.leases) {
        if (lease.owner !== owner) continue;
        this.leases.delete(id);
        const reply = next.chats.find(c => c.id === id)?.messages.find(m => m.pendingRunId === lease.runId);
        if (reply?.status === 'pending') {
          reply.status = 'cancelled'; reply.note = '生成窗口关闭，本轮已中断。';
          delete reply.pendingRunId; delete reply.sessionId; changed = true;
        }
      }
      if (changed) {
        await this.file.write(next); this.current = next; this.onChanged(owner,next);
      }
    });
  }
}
module.exports = {SharedConversations};

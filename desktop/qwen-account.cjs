'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {JsonFile} = require('./storage.cjs');

const qwenAccountId = 'qwen:subscription';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const model = /^[A-Za-z0-9][A-Za-z0-9_.:@+/\-]{0,255}$/;

// The index contains only a local profile revision and the model activated by
// Qwen. The official runtime exclusively owns the subscription credentials.
class QwenSubscriptionAccount {
  constructor({filename,root,authorize,stopRuns,onChange}) {
    Object.assign(this,{file:new JsonFile(filename),root:path.resolve(root),authorize,stopRuns,onChange});
  }
  async profileRootExists() {
    for (const folder of [path.dirname(this.root),this.root]) {
      const stat = await fs.lstat(folder).catch(e => {if (e.code !== 'ENOENT') throw e;});
      if (!stat) return false;
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Qwen 订阅档案目录无效。');
    }
    return true;
  }
  async init() {
    const saved = await this.file.read();
    if (saved && (typeof saved.revision !== 'string' || !uuid.test(saved.revision) ||
        typeof saved.model !== 'string' || !model.test(saved.model)))
      throw new Error('Qwen 订阅连接记录无效。');
    // Recover only the application's own incomplete/replaced registrations.
    // Never traverse a linked parent or follow a link to a native CLI profile.
    if (!await this.profileRootExists()) {if (saved) await this.file.write(null);return;}
    if (saved) {
      const active = await fs.lstat(path.join(this.root,saved.revision)).catch(e => {if (e.code !== 'ENOENT') throw e;});
      if (active?.isDirectory() && !active.isSymbolicLink()) this.current = saved;
      else await this.file.write(null);
    }
    for (const entry of await fs.readdir(this.root,{withFileTypes:true})) {
      if (uuid.test(entry.name) && entry.name !== saved?.revision) await this.removeProfile(entry.name);
    }
  }
  async removeProfile(revision) {
    if (!uuid.test(revision)) throw new Error('Qwen 订阅档案标识无效。');
    if (!await this.profileRootExists()) return;
    await fs.rm(path.join(this.root,revision),{recursive:true,force:true,maxRetries:4,retryDelay:150});
  }
  list() {
    if (this.disconnecting || !this.current) return [];
    return [{id:qwenAccountId,kind:'qwen-subscription',authMethod:'qwen-subscription',authState:'connected',
      name:'Qwen Code · Plus / Pro',revision:this.current.revision,harnesses:['qwen'],
      models:[{id:this.current.model,imageInput:false,pdfInput:false,reasoningLevels:[]}]}];
  }
  resolve(request) {
    const [row] = this.list();
    if (!row || request.harness !== 'qwen' || request.providerId !== row.id || request.model !== row.models[0].id ||
        request.providerRevision !== row.revision) throw new Error('Qwen 订阅连接已变化，请重新选择账号与模型。');
    return {...row,model:request.model};
  }
  signIn(owner) {
    if (this.unavailable) throw new Error('无法安全打开本地 Qwen 订阅档案，请检查用户目录并重启 CogniX。');
    if (this.current || this.disconnecting) throw new Error('请先断开已有 Qwen 订阅连接。');
    if (this.flow) throw new Error('已有 Qwen 登录正在进行。');
    const controller = new AbortController(), revision = randomUUID();
    const flow = this.flow = {owner,controller};
    flow.done = (async () => {
      try {
        const {modelId} = await this.authorize(revision,controller.signal);
        controller.signal.throwIfAborted();
        if (typeof modelId !== 'string' || !model.test(modelId)) throw new Error('Qwen 未返回有效的订阅模型。');
        const current = {revision,model:modelId};
        await this.file.write(current);
        if (controller.signal.aborted) {
          await this.file.write(null);
          controller.signal.throwIfAborted();
        }
        this.current = current;
        this.onChange();
      } finally {
        try { if (this.current?.revision !== revision) await this.removeProfile(revision); }
        finally {this.flow = null;}
      }
    })();
    return flow.done;
  }
  async cancel(owner) {
    const flow = this.flow;
    if (flow && (owner === undefined || owner === flow.owner)) {
      flow.controller.abort(new Error('Qwen 登录已取消。'));
      await flow.done.catch(() => {});
    }
  }
  async disconnect(revision) {
    if (this.unavailable) throw new Error('无法安全打开本地 Qwen 订阅档案。');
    if (this.flow || this.disconnecting) throw new Error('Qwen 账号操作正在进行。');
    const current = this.current;
    if (!current) return;
    if (revision !== current.revision) throw new Error('Qwen 订阅连接已变化，请重新确认断开。');
    this.disconnecting = true;
    try {
      await this.stopRuns();
      await this.removeProfile(current.revision);
      this.current = null;
      await this.file.write(null);
    } finally {
      this.disconnecting = false;
      this.onChange();
    }
  }
}

module.exports = {QwenSubscriptionAccount,qwenAccountId};

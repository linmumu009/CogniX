'use strict';

const {JsonFile} = require('./storage.cjs');
const {ScheduleWebhook,webhookURL} = require('./schedule-webhook.cjs');

// Serialize configuration and listener changes. The store serializes MAC
// verification, revocation, replay receipts and the actual schedule claim.
class ScheduleWebhookHost {
  constructor({filename,store,host,enabled,accepting,mutate}) {
    Object.assign(this,{store,host,enabled,accepting,mutate});
    this.file = new JsonFile(filename);
    this.pending = Promise.resolve();
    this.port = 0;
    this.error = '';
    this.receiver = new ScheduleWebhook({accept:event => this.receive(event)});
  }
  serialize(fn) {
    const work = this.pending.then(fn);
    this.pending = work.catch(() => {});
    return work;
  }
  async listen() {
    if (this.receiver.port) return;
    try {
      const saved = await this.file.read();
      if (saved != null && (!Number.isInteger(saved.port) || saved.port < 1 || saved.port > 65535))
        throw new Error('Webhook 端口设置无效。');
      this.port = saved?.port || 0;
      const port = await this.receiver.start(this.port);
      if (!saved) await this.file.write({port});
      this.port = port;
      this.error = '';
    } catch (error) {
      await this.receiver.stop();
      this.error = error.code === 'EADDRINUSE' ? 'Webhook 端口已被占用。释放端口后可重试监听。' :
        'Webhook 监听未能启动，请检查本机端口和数据目录后重试。';
      throw new Error(this.error);
    }
  }
  async reconcile() {
    if (!this.enabled() || !await this.store.hasWebhookBindings()) {
      await this.receiver.stop();
      this.error = '';
      return;
    }
    await this.listen();
  }
  refresh() {
    // A port conflict affects this integration only. Expose the diagnostic in
    // the task editor and keep ordinary conversations and timers available.
    return this.serialize(() => this.reconcile()).catch(() => {});
  }
  infoFor(bindingId,revision) {
    const enabled = this.enabled();
    return {bound:Boolean(bindingId),revision,enabled,available:Boolean(bindingId && this.receiver.port && enabled),
      endpoint:bindingId && this.port ? webhookURL(this.port,bindingId) : '',error:this.error};
  }
  async info(id) {
    await this.pending;
    const row = (await this.store.list()).tasks.find(task => task.id === id);
    if (!row) throw new Error('找不到计划任务。');
    return this.infoFor(row.webhookBindingId,row.revision);
  }
  change(input) {
    return this.serialize(async () => {
      const {action,id,revision} = input || {};
      if (!['bind','rotate','unbind','retry'].includes(action)) throw new Error('未知的 Webhook 设置操作。');
      if (action !== 'unbind' && !this.enabled()) throw new Error('请先开启聊天历史，再启用 Webhook。');
      if (action === 'retry') {
        const task = (await this.store.list()).tasks.find(t => t.id === id);
        if (!task?.webhookBindingId || task.revision !== revision) throw new Error('绑定已变化，请重新选择计划。');
        await this.listen();
        return this.infoFor(task.webhookBindingId,task.revision);
      }
      if (action !== 'unbind') await this.listen();
      let changed;
      try {changed = await this.store.bindWebhook({action,id,revision});}
      finally {
        if (!await this.store.hasWebhookBindings()) {await this.receiver.stop();this.error = '';}
      }
      return {...this.infoFor(changed.bindingId,changed.revision),...(changed.secret ? {secret:changed.secret} : {})};
    });
  }
  async receive({bindingId,eventId,verify}) {
    if (!this.accepting() || !this.host.windowFor()) return {status:'busy'};
    return this.mutate(async () => {
      if (!this.accepting()) return {status:'busy'};
      const {status,run} = await this.store.acceptWebhook(bindingId,eventId,verify);
      if (status !== 'accepted') return {status:status === 'invalid' ? 'unauthorized' : status};
      try {await this.host.dispatch([run]);}
      catch {await this.store.finish(run.id,{status:'failed',detail:'本机未能派发该事件，请检查运行记录。'});}
      return {status:'accepted'};
    });
  }
  close() {return this.serialize(() => this.receiver.stop());}
}
module.exports = {ScheduleWebhookHost};

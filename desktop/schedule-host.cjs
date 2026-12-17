'use strict';

const routeFields = ['harness','model','providerId','providerRevision','cwd','projectId'];
const chatIdFor = runId => 'schedule-'+runId;
const replyIdFor = runId => 'result-'+runId;

function resultOf(snapshot,run,recovering = false) {
  const chat = snapshot.chats.find(row => !row.sealed && row.id === chatIdFor(run.id));
  const reply = chat?.messages.find(row => row.id === replyIdFor(run.id) && row.role === 'assistant');
  if (!reply || !['done','error','cancelled'].includes(reply.status)) return null;
  const interrupted = recovering && reply.status === 'cancelled' && !reply.finishedAt;
  const status = interrupted ? 'interrupted' : reply.status === 'error' ? 'failed' : reply.status;
  return {status,chatId:chat.id,replyId:reply.id,detail:status === 'done' ? '' : String(reply.note || reply.text || '').slice(0,500)};
}

// The main process owns the durable claim. A renderer owns a normal part-10
// turn only after the launch gate below admits its exact original request.
class ScheduleHost {
  constructor({store,windowFor,allowed,retire = () => {}}) {
    this.store = store;
    this.windowFor = windowFor;
    this.allowed = allowed;
    this.retire = retire;
    this.deliveries = new Map();
  }

  async dispatch(rows) {
    if (!rows.length) return;
    const {tasks} = await this.store.list();
    for (const run of rows) {
      if (run.status !== 'claimed' || this.deliveries.has(run.id)) continue;
      const task = tasks.find(row => row.id === run.taskId);
      const entry = this.windowFor();
      if (!this.allowed() || !entry || task?.state !== 'active' || task.needsBinding) {
        await this.store.finish(run.id,{status:'cancelled',detail:'本次未能派发到工作台。'});
        continue;
      }
      this.deliveries.set(run.id,{owner:entry.id,task,run,sentAt:Date.now(),started:false});
      try {entry.win.webContents.send('schedule:dispatch',{task,run});}
      catch {await this.fail(entry.id,run.id,'执行窗口已关闭。');}
    }
  }

  async manual(id,key) {
    if (!this.allowed() || !this.windowFor()) throw new Error('请先开启聊天历史并打开工作台。');
    const run = await this.store.manual(id,key);
    await this.dispatch([run]);
    return run;
  }

  validateRequest(owner,request) {
    const delivery = this.deliveries.get(request.runId);
    if (!delivery && request.chatId !== chatIdFor(request.runId)) return;
    if (!delivery || delivery.owner !== owner || request.chatId !== chatIdFor(request.runId) ||
        delivery.started || !this.allowed() ||
        routeFields.some(key => (request[key] || '') !== (delivery.task[key] || '')) ||
        request.prompt !== delivery.task.prompt || request.sessionId || request.compact || request.forkFrom || request.browserTool || request.images?.length ||
        request.approvalMode !== undefined ||
        (request.researchMode && request.researchMode !== 'disabled'))
      throw new Error('计划任务的派发或执行目标已失效。');
    return delivery;
  }

  async authorize(owner,request) {
    const delivery = this.validateRequest(owner,request);
    if (!delivery) return;
    const active = await this.store.begin(request.runId);
    if (!active || !this.allowed()) throw new Error('计划已暂停、更改或中断。');
    delivery.started = true;
  }

  async complete(id,outcome) {
    const owner = this.deliveries.get(id)?.owner;
    await this.store.finish(id,outcome);
    this.deliveries.delete(id);
    if (owner != null) this.retire(owner);
  }

  async fail(owner,id,detail) {
    if (this.deliveries.get(id)?.owner !== owner) return;
    await this.complete(id,{status:'failed',detail:String(detail || '无法执行计划任务。').slice(0,500)});
  }

  async observe(snapshot) {
    for (const delivery of this.deliveries.values()) {
      const {run} = delivery;
      const outcome = resultOf(snapshot,run);
      if (outcome) await this.complete(run.id,outcome);
      else if (!delivery.linked && snapshot.chats.some(c => !c.sealed && c.id === chatIdFor(run.id) &&
          c.messages.some(m => m.id === replyIdFor(run.id)))) {
        await this.store.link(run.id,{chatId:chatIdFor(run.id),replyId:replyIdFor(run.id)});
        delivery.linked = true;
      }
    }
  }

  async lost(owner,snapshot) {
    for (const delivery of this.deliveries.values()) {
      if (delivery.owner !== owner) continue;
      const outcome = resultOf(snapshot,delivery.run,true) || {status:'interrupted',detail:'执行窗口已关闭，本次运行已中断。'};
      await this.complete(delivery.run.id,outcome);
    }
  }

  async cancelPending() {
    for (const [id,item] of this.deliveries) if (!item.started)
      await this.complete(id,{status:'cancelled',detail:'已关闭聊天历史，取消尚未开始的计划运行。'});
  }

  async unlock(key) {
    if (this.allowed() && this.windowFor()) await this.dispatch(await this.store.event(key));
  }

  async poll(snapshot) {
    await this.observe(snapshot);
    for (const [id,item] of this.deliveries) {
      if (!item.started && Date.now()-item.sentAt > 90000) await this.fail(item.owner,id,'执行窗口未能开始本次任务。');
    }
    if (!this.allowed() || !this.windowFor()) return;
    await this.dispatch(await this.store.tick());
  }
}
module.exports = {ScheduleHost,resultOf};

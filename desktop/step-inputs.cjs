'use strict';

const {randomUUID} = require('node:crypto');

// Each RPC process can carry several desktop answers. Pin every command to
// the answer the user saw and use the ID from Step's delivery, never its ACK,
// to move the conversation to a new answer.
class StepInputs {
  constructor(shared,request,lease,replyId) {
    this.shared = shared;
    this.chatId = request.chatId;
    this.lease = lease;
    this.replyId = replyId;
    this.inputs = new Map();
  }

  check(replyId) {
    if (this.replyId !== replyId || this.lease.cancelled)
      throw new Error('此操作所属的回答已结束，请打开当前回答。');
  }

  async submit(action,control) {
    const {replyId,type:mode,text,images=[]} = action;
    this.check(replyId);
    if (!this.lease.nativeQueue || !Array.isArray(images) || images.length > 5 ||
        images.some(file => file?.kind !== 'image' || file.unavailable) ||
        (images.length && !this.controlImages)) throw new Error('当前 Step Code 运行不支持这份输入。');
    if (typeof text !== 'string' || text.length > (mode === 'steer' ? 8000 : 32000) ||
        (!text.trim() && !images.length)) throw new Error('请输入文字或添加可用图片。');
    const scope = {chatId:this.chatId,replyId,mode};
    const transfer = {images,fromQueue:action.fromQueue};
    const queued = await this.shared.queue({...scope,action:'add',text},transfer);
    const input = {queued,mode,originalReplyId:replyId,delivered:false};
    this.inputs.set(queued.id,input);
    try {
      this.check(replyId);
      await control({type:mode,inputId:queued.id,text:queued.text,images:queued.attachments || [],
        assertCurrentReply:() => this.check(replyId)});
    } catch (error) {
      // The composer keeps its contents on rejection. If delivery won the
      // race, the new history entry already owns the input.
      this.inputs.delete(queued.id);
      if (input.delivered) return;
      // A rejected command can return to its old position. A missing reply
      // may mean the agent already saw it, so require review before resuming.
      if (transfer.original && error.deliveryUncertain) transfer.original.item.delivery='uncertain';
      await this.shared.queue({...scope,action:'remove',queueId:queued.id},{rollback:true,original:transfer.original});
      throw error;
    } finally {
      if (this.lease.steerTransferId === queued.id) delete this.lease.steerTransferId;
    }
  }

  event(event) {
    if (event.type === 'capabilities' && typeof event.nativeQueue === 'boolean') {
      this.lease.nativeQueue = event.nativeQueue;
      this.controlImages = event.controlImages === true;
    }
    if (!['nativeQueued','nativeDropped','nativeDelivery'].includes(event.type)) return event;
    const input = this.inputs.get(event.inputId);
    if (!input || input.mode !== event.mode) return null;
    const {originalReplyId,queued} = input;
    if (event.type !== 'nativeDelivery') {
      if (event.type === 'nativeDropped') this.inputs.delete(event.inputId);
      return {...event,originalReplyId,replyId:originalReplyId};
    }
    this.inputs.delete(event.inputId);
    input.delivered = true;
    let questionId;
    if (input.mode === 'follow_up') {
      questionId = randomUUID();
      this.replyId = randomUUID();
    }
    const receipt = {originalReplyId,replyId:this.replyId,questionId,mode:input.mode};
    this.lease.deliveries ||= new Map();
    this.lease.deliveries.set(queued.id,receipt);
    return {...event,...receipt,text:queued.text,attachments:queued.attachments || []};
  }
}

module.exports = {StepInputs};

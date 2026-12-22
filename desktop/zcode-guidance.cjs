'use strict';

const {randomUUID} = require('node:crypto');

const notSent = message => Object.assign(new Error(message),{deliveryNotSent:true});

// V4 sendText has no expectedTurnId. An idle session can promote a "guide"
// into a new turn. Dispatch only while the current turn is waiting on us.
function zcodeGuidance({paths,request,emit,send,nextId,validId}) {
  const enabled = paths.harnessVersion === '0.18.0' && paths.interactiveApprovals === true &&
    !request.compact && !paths.ephemeral;
  let active, pending, closed = false;
  const clientId = 'cognix-'+randomUUID();
  const interactions = new Set();

  function start(sessionId,turnId) {
    if (!enabled || closed || active || !turnId) return;
    active = {sessionId,turnId};
    emit({type:'capabilities',steer:true});
  }
  function settle(error) {
    const entry = pending;
    if (!entry) return;
    pending = undefined;
    clearTimeout(entry.timer);
    entry.release?.();
    if (error) entry.reject(error);
    else entry.resolve();
  }
  function expire() {
    if (!pending) return;
    if (!pending.id) return settle(notSent('ZCode 本轮未等待新的输入，引导尚未发送。'));
    settle(Object.assign(new Error('ZCode 未确认本轮已接收这条引导，请先核对再发送。'),{deliveryUncertain:true}));
    if (!closed) emit({type:'capabilities',steer:false});
    closed = true;
  }
  function close() {
    closed = true;
    expire();
    interactions.clear();
  }
  function dispatch() {
    if (closed || !pending || pending.id) return;
    pending.id = nextId();
    pending.commandId = randomUUID();
    pending.barrier = new Promise(resolve => {pending.release = resolve;});
    clearTimeout(pending.timer);
    // readReplyLanguage has a short response deadline. Do not stall the
    // foreground turn if V4 fails to acknowledge admission in time.
    pending.timer = setTimeout(expire,1200);
    try {
      send({id:pending.id,method:'v4/command',params:{
        sessionId:active.sessionId,commandId:pending.commandId,clientId,type:'sendText',issuedAt:Date.now(),
        payload:{text:pending.text,requestedDelivery:'guide'},
      }});
    } catch { expire(); }
  }
  function control(action) {
    if (closed || !active || pending) throw notSent('ZCode 本轮未就绪或已有一条引导正在等待确认。');
    if (typeof action.text !== 'string' || !action.text.trim() || action.text.length > 8000 ||
        action.images?.length || action.attachments?.length || /^\s*[!/]/.test(action.text) || paths.privacy?.contains(action.text))
      throw notSent('ZCode 引导仅支持 8,000 字符以内的普通文字，不支持附件、命令或已识别的凭据。');
    return new Promise((resolve,reject) => {
      pending = {resolve,reject,text:action.text.trim(),timer:setTimeout(expire,60000)};
      if (interactions.size) dispatch();
    });
  }
  function language(message,reply) {
    if (!active || closed) return false;
    const trace = message.trace?.traceId;
    if (validId(trace) && !message.params.subagentId) {
      active.trace ??= trace;
      if (active.trace === trace) dispatch();
    }
    if (pending?.barrier) pending.barrier.then(reply);
    else reply();
    return true;
  }
  function interaction(requestId,params) {
    if (closed || !active || params.turnId !== active.turnId || params.subagentId) return;
    interactions.add(requestId);
    dispatch();
  }
  function respond(requestId) {
    interactions.delete(requestId);
    return pending?.barrier;
  }
  function check() {
    if (!pending.ack || !pending.queued) return;
    if (pending.barrier) {
      // A user response unblocks draining. Wait only for the matching
      // admission, not for consumption, before passing the response through.
      pending.release();
      pending.barrier = undefined;
      clearTimeout(pending.timer);
      pending.timer = setTimeout(expire,120000);
    }
    if (pending.drained === pending.queued) settle();
  }
  function reply(message) {
    if (!pending?.id || message?.id !== pending.id) return;
    const ack = message.result;
    if (!pending.queued && !pending.drained && (message.error?.code === -32601 ||
        ack?.commandId === pending.commandId && ack.status === 'rejected'))
      return settle(notSent('ZCode 未接受这条引导。'));
    const receipt = ack?.result;
    if (message.error || ack?.commandId !== pending.commandId || ack.status !== 'accepted' ||
        receipt?.type !== 'inputAccepted' || receipt.inputId !== pending.commandId ||
        !['queue','guide'].includes(receipt.delivery)) return expire();
    pending.ack = true;
    check();
  }
  function matches(item) {
    const intent = item?.intent;
    return item?.delivery === 'guide' && validId(item.pendingInputId) &&
      intent?.sourceCommandId === pending.commandId && intent.clientId === clientId &&
      intent.queueItemId === item.pendingInputId && intent.admittedDelivery === 'guide';
  }
  function observe(event) {
    if (!pending?.id || event.turnId !== active.turnId || event.sessionId !== active.sessionId) return;
    const data = event.payload;
    if (data?.targetTurnId !== active.turnId) return;
    if (event.type === 'turn.steerQueued' && data.inputId === pending.commandId && matches(data)) {
      pending.queued = data.pendingInputId;
    } else if (event.type === 'turn.steerDrained' && Array.isArray(data.drainedInputs)) {
      const item = data.drainedInputs.find(matches);
      if (!item || item.text !== pending.text || !validId(item.messageId) ||
          !Array.isArray(data.injectedMessageIds) || !data.injectedMessageIds.includes(item.messageId)) return;
      pending.drained = item.pendingInputId;
    } else return;
    check();
  }
  return {start,control,language,interaction,respond,reply,observe,close};
}

module.exports = {zcodeGuidance};

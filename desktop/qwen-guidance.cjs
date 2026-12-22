'use strict';

// In 0.x the agent asks for additional input at a tool boundary. An unrelated
// session/prompt can start a second answer, and midTurnSendNow can cut off
// a running tool. Neither is a substitute for replying to the agent's pull.
const versions = new Set(['0.28.6','0.30.2-preview.0','0.30.3','0.30.5','0.30.6','0.30.9']);
const drainMethod = 'craft/drainMidTurnQueue';
const notSent = reason => Object.assign(new Error(reason),{deliveryNotSent:true});

function qwenGuidance(version,agentInfo,emit,privacy) {
  if (!versions.has(version) || agentInfo?.version !== version) return;
  let active, pending, closed = false;
  const answered = new Set(), executions = new Set();

  function settle(error) {
    if (!pending) return;
    const entry = pending;
    pending = undefined;
    clearTimeout(entry.timer);
    if (error) entry.reject(error);
    else entry.resolve();
  }
  function expire() {
    if (!pending) return;
    settle(pending.pulled ?
      Object.assign(new Error('Qwen Code 已拉取引导，未确认后续请求。请核对后再发送。'),{deliveryUncertain:true}) :
      notSent('Qwen Code 未在本轮拉取引导，消息尚未发送。'));
  }
  function close() {
    closed = true;
    expire();
  }
  function observe(update,sessionId) {
    if (closed || update?.sessionUpdate !== 'agent_message_chunk') return;
    if (pending?.pulled && typeof update.content?.text === 'string' &&
        /^\s*✗ \*\*UserPromptSubmit blocked\*\*:/.test(update.content.text)) {
      // A notice is plain model-visible text, not a structured rejection.
      expire();
      return;
    }
    const life = update._meta?.executionLifecycle;
    if (life?.v !== 1 || life.kind !== 'request' || life.phase !== 'started' ||
        life.sessionId !== sessionId || life.subagentId != null ||
        typeof life.promptId !== 'string' || !life.promptId.startsWith(sessionId+'########') ||
        !/^\d{1,12}$/.test(life.promptId.slice(sessionId.length+8)) ||
        typeof life.executionId !== 'string' || !life.executionId || life.executionId.length > 200) return;
    if ((active && active.promptId !== life.promptId) || executions.size >= 4096) {
      // One worker owns one desktop answer. Never migrate a pending input.
      close();
      emit({type:'capabilities',steer:false});
      return;
    }
    if (executions.has(life.executionId)) return;
    executions.add(life.executionId);
    if (!active) {
      active = {sessionId,promptId:life.promptId};
      emit({type:'capabilities',steer:true});
    } else {
      // ACP has no per-message ACK. A pull and a subsequent request on this
      // same foreground prompt are stronger evidence than a successful write.
      if (pending?.pulled) settle();
    }
  }
  function control(action) {
    if (closed || !active || pending) throw notSent('本轮未就绪或已有一条引导等待 Qwen Code 拉取。');
    if (typeof action.text !== 'string' || !action.text.trim() || action.text.length > 8000 ||
        action.images?.length || action.attachments?.length || /^\s*[!/]/.test(action.text) ||
        /@session:/i.test(action.text) || privacy?.contains(action.text))
      throw notSent('Qwen Code 引导仅支持 8,000 字符以内的普通文字，不支持附件、命令、会话引用或已识别的凭据。');
    return new Promise((resolve,reject) => {
      pending = {resolve,reject,text:action.text,pulled:false,timer:setTimeout(expire,60000)};
    });
  }
  function request({id,method,params},send) {
    if (method !== drainMethod) return false;
    const validId = Number.isSafeInteger(id) || (typeof id === 'string' && id.length > 0 && id.length <= 200);
    const valid = validId && !closed && active && params?.sessionId === active.sessionId &&
      (!Object.hasOwn(params,'promptId') || params.promptId === active.promptId) &&
      !params.userInputOnly && !params.subagentId && !answered.has(id) && answered.size < 4096;
    if (valid) answered.add(id);
    const messages = [];
    if (valid && pending && !pending.pulled) {
      pending.pulled = true;
      messages.push(pending.text);
    }
    send({id:validId ? id : null,result:{messages}});
    return true;
  }
  return {observe,request,control,close};
}

module.exports = {qwenGuidance};

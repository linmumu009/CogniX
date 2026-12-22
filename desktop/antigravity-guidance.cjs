'use strict';

const versions = new Set(['1.5.28','1.6.1']);
const notSent = message => Object.assign(new Error(message),{deliveryNotSent:true});
const uncertain = () => Object.assign(new Error('Antigravity 未确认本轮接收了引导，请核对后再发送。'),{deliveryUncertain:true});

// agy acp steers by transferring ownership of the *same* foreground turn.
// Only these builds have demonstrated the bare end_turn / final usage pair.
function antigravityGuidance(paths,request,agentInfo,emit,send,fail) {
  if (!versions.has(paths.harnessVersion) || agentInfo?.version !== paths.harnessVersion ||
      agentInfo.name !== 'Antigravity ACP Server' || !paths.interactiveApprovals || paths.ephemeral ||
      request.compact || /^\s*[!/]/.test(request.prompt)) return;
  let session, active = 3, serial = 7, pending, next, closed = false, disabled = false;
  let available = false, initial = true, interrupted = false, idle;
  const interactions = new Set(), tools = new Set();

  function offer(ready) {
    const steer = ready && !disabled && !interactions.size && !tools.size && !next;
    if (!closed && available !== steer) {
      available = steer;
      emit({type:'capabilities',steer});
    }
  }
  function settle(error) {
    const entry = pending;
    if (!entry) return;
    pending = undefined;
    clearTimeout(entry.timer);
    if (error) entry.reject(error);
    else entry.resolve();
  }
  function close() {
    closed = true;
    clearTimeout(idle);
    if (pending) settle(uncertain());
  }
  function watchCompletion() {
    clearTimeout(idle);
    if (interactions.size || tools.size) return;
    idle = setTimeout(() => {
      close();
      fail('Antigravity 未确认引导后的任务状态，请核对后再发送。');
    },120000);
  }
  function interaction(id,sessionId) {
    if (closed || !session || session !== sessionId) return;
    interrupted = true;
    interactions.add(id);
    clearTimeout(idle);
    offer(false);
  }
  function observe(update,sessionId) {
    if (closed || !session || session !== sessionId || !update) return;
    const {sessionUpdate:kind,toolCallId,status,content} = update;
    if (kind === 'usage_update') {
      // The initial empty context precedes generation. Later usage events
      // can precede the final response; never open a new window on them.
      const starting = initial && update.used === 0 && update.size > 0;
      initial = false;
      interrupted = true;
      offer(starting);
      if (active !== 3) watchCompletion();
    } else if (kind === 'agent_thought_chunk' || kind === 'agent_message_chunk') {
      if (content?.type !== 'text' || typeof content.text !== 'string' || !content.text) return;
      initial = false;
      clearTimeout(idle);
      if (kind === 'agent_message_chunk') {
        interrupted = true;
        if (active !== 3) watchCompletion();
      }
      offer(kind === 'agent_thought_chunk');
    } else if (kind === 'tool_call' || kind === 'tool_call_update') {
      initial = false;
      interrupted = true;
      clearTimeout(idle);
      if (typeof toolCallId === 'string' && toolCallId && toolCallId.length <= 200) {
        if (status === 'completed' || status === 'failed') tools.delete(toolCallId);
        else if (tools.size < 1000) tools.add(toolCallId);
      }
      // agy rejects steering while it waits for a permission or an answer.
      // Await actual generation again, even after the user has responded.
      offer(false);
    }
  }
  function control(action) {
    if (closed || next || !available) throw notSent('Antigravity 当前未在生成，或已有一条引导等待确认。');
    const text = action.text;
    if (typeof text !== 'string' || !text.trim() || text.length > 8000 || /^\s*[!/]/.test(text) ||
        action.images?.length || action.attachments?.length || paths.privacy?.contains(text))
      throw notSent('Antigravity 引导仅支持 8,000 字符以内的普通文字，不支持附件、命令或已识别的凭据。');
    return new Promise((resolve,reject) => {
      next = ++serial;
      interrupted = false;
      pending = {resolve,reject,timer:setTimeout(() => {
        // Retain the response mapping if a late handoff still arrives.
        disabled = true;
        settle(uncertain());
      },15000)};
      offer(false);
      try {
        send({id:next,method:'session/prompt',params:{sessionId:session,prompt:[{type:'text',text}]}});
      } catch (error) {
        disabled = true;
        if (error?.deliveryNotSent) next = undefined;
        settle(error?.deliveryNotSent ? error : uncertain());
      }
    });
  }
  function reply(message) {
    if (closed) return false;
    const {id,result,error} = message;
    if (next && id === next) {
      // Rejected by the CLI, or returned out of order. Never resend.
      next = undefined;
      disabled = true;
      settle(uncertain());
      if (result?.stopReason) watchCompletion();
      return true;
    }
    if (id !== active) return id === 3 || (Number.isInteger(id) && id >= 8 && id <= serial);
    // Without model token counts an ordinary completion can also be bare.
    // It must not claim a steer after text, tool or usage updates intervened.
    if (next && !interrupted && !error && result?.stopReason === 'end_turn' && Object.keys(result).length === 1) {
      active = next;
      next = undefined;
      settle();
      watchCompletion();
      return true;
    }
    // A regular end_turn with usage is a completion, never a steer receipt.
    // Normalize only the current owner for the common ACP terminal handler.
    close();
    message.id = 3;
    if (result?.sessionId != null && result.sessionId !== session)
      message.error = {code:-32603,message:'Antigravity 返回的结果不属于当前会话。'};
    return false;
  }
  return {start:id=>{session ??= id;},observe,interaction,respond:id=>interactions.delete(id),control,reply,close};
}

module.exports = {antigravityGuidance};

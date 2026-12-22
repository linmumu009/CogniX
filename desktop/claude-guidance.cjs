'use strict';

const {randomUUID}=require('node:crypto');

// Plain stream-json user frames can start a second agent turn. Stage only
// explicit guidance, and write it at an open top-level tool boundary.
const verified=new Set(['2.1.345','2.1.348','2.1.352','2.1.354']);
const undelivered=message=>Object.assign(new Error(message),{deliveryNotSent:true});
const uncertain=()=>Object.assign(new Error('Claude Code 未确认收到引导，请核对后再处理。'),{deliveryUncertain:true});

function createClaudeGuidance(paths,request,emit) {
  // Replaying several inline images could exceed the 32 MiB protocol line limit.
  const enabled=paths.interactiveApprovals && !paths.ephemeral && !request.compact && !request.images?.length &&
    verified.has(paths.harnessVersion);
  const initialId=enabled ? randomUUID() : undefined;
  const tools=new Set();
  let session,stream,pending,bound=false;
  function settle(error) {
    if (!pending) return;
    const item=pending;
    pending=undefined;
    clearTimeout(item.timer);
    if (error) item.reject(error);
    else item.resolve();
  }
  function expire() {
    if (pending) settle(pending.sent ? uncertain() : undelivered('没有等到可用的工具调用，引导未送出。'));
  }
  function flush() {
    const item=pending;
    if (!bound || !tools.size || !item || item.sent) return;
    if (!stream.writable || stream.writableEnded || stream.destroyed)
      return settle(undelivered('Claude Code 已停止接收引导。'));
    // Never interrupt the tool or trigger a standalone model call if it
    // finishes before the CLI processes the input.
    const frame={type:'user',session_id:session,parent_tool_use_id:null,uuid:item.id,priority:'next',shouldQuery:false,
      message:{role:'user',content:[{type:'text',text:item.text}]}};
    item.sent=true;
    clearTimeout(item.timer);
    item.timer=setTimeout(expire,60000);
    try {
      stream.write(JSON.stringify(frame)+'\n',error=>{
        if (item===pending && error) settle(uncertain());
      });
    } catch { settle(uncertain()); }
  }
  function control(action) {
    if (!session || !stream.writable || pending || action.images?.length)
      throw undelivered('当前轮次无法接收这条引导。');
    const text=action.text;
    if (typeof text!=='string' || !text.trim() || text.length>8000 || /^\s*[!/]/.test(text) || paths.privacy?.contains(text))
      throw undelivered('Claude Code 引导仅支持不含凭据的普通文字，最多 8,000 个字符。');
    return new Promise((resolve,reject)=>{
      pending={id:randomUUID(),text,sent:false,resolve,reject,timer:setTimeout(expire,60000)};
      flush();
    });
  }
  function onTool(block) {
    if (block?.type==='tool_use' && typeof block.id==='string' && block.id && block.name && block.name!=='AskUserQuestion')
      tools.add(block.id);
  }
  function observe(frame) {
    if (!session || frame.session_id!==session || frame.parent_tool_use_id || frame.agent_id || frame.error) return;
    const content=frame.message?.content;
    const sameTurn=frame.user_message_uuid===initialId && Array.isArray(frame.user_message_uuids) &&
      frame.user_message_uuids[0]===initialId;
    if (sameTurn && ['stream_event','assistant'].includes(frame.type)) bound=true;
    if (frame.type==='user') {
      if (frame.isReplay===true) {
        if (frame.uuid===initialId && frame.message?.role==='user') bound=true;
        if (pending?.sent && frame.uuid===pending.id && frame.message?.role==='user' &&
            Array.isArray(content) && content.length===1 && content[0]?.type==='text' && content[0].text===pending.text)
          pending.replayed=true;
        return;
      }
      if (Array.isArray(content)) for (const block of content)
        if (block?.type==='tool_result') tools.delete(block.tool_use_id);
    } else if (frame.type==='stream_event') {
      if (frame.event?.type==='message_start') {
        tools.clear();
        // A replay alone can also acknowledge a new, empty shouldQuery:false
        // turn. Wait for this turn to resume before reporting delivery.
        if (pending?.replayed && (!frame.user_message_uuid || sameTurn)) settle();
      }
      if (frame.event?.type==='content_block_start') onTool(frame.event.content_block);
    } else if (frame.type==='assistant' && Array.isArray(content)) {
      for (const block of content) onTool(block);
    } else if (frame.type==='result') {
      // A lost replay can be recovered from the final, ordered UUID list.
      if (pending?.sent && sameTurn && !frame.is_error && frame.subtype==='success' &&
          frame.user_message_uuids.includes(pending.id))
        settle();
      return;
    }
    flush();
  }
  return {initialId,control,observe,
    init(frame,stdin) {
      if (!enabled || frame.claude_code_version!==paths.harnessVersion) return;
      session=frame.session_id;
      stream=stdin;
      emit({type:'capabilities',steer:true});
    },
    close() {session=undefined;tools.clear();expire();},
  };
}
module.exports={createClaudeGuidance};

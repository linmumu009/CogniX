'use strict';

// Per native process, after the adapter has checked phase + session. Do not
// infer writes from titles, rendered markdown, locations or permission requests.
// Hold IDs and single target names only. No raw input, file contents or output.
const path=require('node:path');
const valid=value=>typeof value==='string' && value.length>0 && value.length<=4096 && !value.includes('\0');
const edits=new Set(['Write','Edit','MultiEdit','NotebookEdit']);
function track(cwd,emit,risk=()=>{},agent,preflight) {
  const pending=new Map(),seen=new Set();
  function name(value) {
    if (!valid(value)) return;
    // Antigravity sends a URI pathname in the diff and a native Windows
    // path in rawInput.Path. Check both targets after normalizing the drive.
    if (agent==='Antigravity ACP Server' && process.platform==='win32' && /^\/[a-z]:\//i.test(value))
      value=value.slice(1);
    return path.resolve(cwd,value);
  }
  function start(id,type) {
    if (!valid(id) || id.length>256 || seen.has(id) || seen.size>=512) {
      if (pending.has(id) || type==='edit' || type==='execute') risk('unknown');
      pending.delete(id);
      return;
    }
    seen.add(id);
    if (type==='execute') risk('shell');
    const item={type};
    pending.set(id,item);
    return item;
  }
  function add(item,filename) {
    const target=name(filename);
    if (!target || item.target && item.target!==target) item.invalid=true;
    else item.target=target;
  }
  function done(id,item,ok) {
    pending.delete(id);
    if (!item || item.type!=='edit' || !ok || item.approved===false) return;
    if (item.invalid || !item.target) return risk('unknown');
    emit({type:'fileChange',path:item.target,operation:item.created ? 'add' : 'write'});
  }
  function claude(frame,session) {
    if (!session || frame.session_id!==session || frame.parent_tool_use_id || frame.isReplay ||
        frame.error || !Array.isArray(frame.message?.content)) return;
    for (const part of frame.message.content) {
      if (frame.type==='assistant' && part?.type==='tool_use') {
        const type=edits.has(part.name) ? 'edit' : /^(Bash|PowerShell|Shell)$/i.test(part.name) ? 'execute' : 'other';
        const item=start(part.id,type);
        if (item && type==='edit') add(item,part.input?.file_path ?? part.input?.notebook_path);
      } else if (frame.type==='user' && part?.type==='tool_result') {
        const item=pending.get(part.tool_use_id);
        if (!item) continue;
        const details=frame.tool_use_result;
        if (details?.filePath) {
          add(item,details.filePath);
          item.created=details.type==='create';
        }
        done(part.tool_use_id,item,(part.is_error===false || part.is_error===undefined) && !details?.error);
      }
    }
  }
  function permission(call) {
    // Qwen preview may start at request_permission and only emit the
    // terminal update afterwards. Authorization alone is never a write.
    const id=call?.toolCallId;
    if (!valid(id)) return;
    let item=pending.get(id);
    if (!item && agent==='qwen-code' && edits.has(call._meta?.qwen?.toolName) && call.rawInput?.file_path) {
      item=start(id,'edit');
    }
    if (!item || item.type!=='edit') return;
    if (call.rawInput?.file_path) add(item,call.rawInput.file_path);
    if (item.target && !item.invalid) preflight?.(item.target);
    item.approved=false;
    return decision=>{item.approved=decision==='allow';};
  }
  function acp(update) {
    const id=update.toolCallId;
    const raw=update.rawInput;
    let kind=update.kind;
    // DeepSeek Harness currently labels its built-in tools as "other".
    // Require the exact native tool name AND its structured argument shape.
    if (agent==='deepseek-harness-acp' && kind==='other' && update.sessionUpdate==='tool_call') {
      if (raw?.file_path && (update.title==='write' && typeof raw.content==='string' ||
          update.title==='edit' && typeof raw.old_string==='string' && typeof raw.new_string==='string')) kind='edit';
      else if (typeof raw?.command==='string') kind='execute';
    }
    const item=update.sessionUpdate==='tool_call' ? start(id,kind) : pending.get(id);
    if (!item) {
      if (update.kind==='execute') risk('shell');
      else if (update.kind==='edit') risk('unknown');
      return;
    }
    if (kind) {
      if (kind==='execute') risk('shell');
      if (item.type && kind!==item.type) item.invalid=true;
      item.type ??= kind;
    }
    if (item.type==='edit') {
      for (const file of [raw?.file_path,raw?.path,raw?.filePath,raw?.TargetFile,raw?.Path])
        if (file!=null) add(item,file);
      if (Array.isArray(update.content)) for (const block of update.content) {
        if (block?.type!=='diff') continue;
        add(item,block.path);
        if (block.oldText===null && typeof block.newText==='string') item.created=true;
      }
      if (update.status==='pending' && item.target && !item.invalid) preflight?.(item.target);
    }
    if (['completed','failed','cancelled'].includes(update.status))
      done(id,item,update.status==='completed' && !update.rawOutput?.isError && !update.rawOutput?.error);
  }
  return {claude,acp,permission};
}
module.exports={track};

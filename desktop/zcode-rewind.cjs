'use strict';

const {randomUUID}=require('node:crypto');
const writeTool=/^(?:Write|Edit|MultiEdit|NotebookEdit|write_file|edit_file|replace)$/i;

// ZCode has a protocol turn id, a model message id and a projection row id.
// Only a completed turnHeader with the exact submitted command id binds them.
// This adapter queries the existing host; it never asks it to apply a rewind.
function targetFor(snapshot,{sessionId,inputId,logEpoch}) {
  if (!sessionId || !logEpoch || snapshot?.logEpoch!==logEpoch || snapshot.sessionId!==sessionId ||
      !Number.isSafeInteger(snapshot.revision) || snapshot.revision<0 || !Array.isArray(snapshot.rows?.window)) return;
  const headers=snapshot.rows.window.filter(r=>r?.kind==='turnHeader');
  const matches=headers.filter(r=>r.sourceCommandId===inputId);
  const [row]=matches;
  if (!inputId || matches.length!==1 || headers.at(-1)!==row || row.state!=='completedSuccess' ||
      row.origin!=='userInput' || row.executionKind==='controlOnly' || !Number.isSafeInteger(row.rowId) || row.rowId<0 ||
      typeof row.entityId!=='string' || !row.entityId.trim() || row.fileChanges?.state!=='active' ||
      !Number.isSafeInteger(row.fileChanges.files) || row.fileChanges.files<1 || row.fileChanges.files>64) return;
  return {count:row.fileChanges.files,target:{rowId:row.rowId,entityId:row.entityId},
    baseRevision:snapshot.revision,baseLogEpoch:logEpoch};
}
function approvedFiles(preview,count) {
  if (preview?.canApply!==true || !Array.isArray(preview.ignoredFiles) || preview.ignoredFiles.length ||
      !Array.isArray(preview.unsafeFiles) || preview.unsafeFiles.length || !Array.isArray(preview.safeFiles) ||
      preview.safeFiles.length!==count || !count) return;
  const result=[],names=new Set();
  for (const item of preview.safeFiles) {
    if (typeof item?.path!=='string' || !item.path.trim() || item.path.includes('\0') || item.path.length>4096 || names.has(item.path) ||
        !['restore','delete'].includes(item.action) || !Array.isArray(item.toolNames) ||
        !item.toolNames.length || item.toolNames.some(tool=>typeof tool!=='string' || !writeTool.test(tool)) ||
        !Number.isSafeInteger(item.operationCount) || item.operationCount<1) return;
    names.add(item.path);
    result.push({type:'fileChange',path:item.path,operation:item.action==='delete' ? 'add' : 'update',
      nativeCheckpoint:true});
  }
  return result;
}

function probe({sessionId,inputId,version,cwd,call,complete}) {
  const topic='conversation/'+sessionId;
  let ack,waiting=false,settled=false;
  const timer=setTimeout(()=>finish(),2200);
  timer.unref?.();
  function dispose() {clearTimeout(timer);settled=true;}
  function finish(files) {
    if (settled) return;
    dispose();
    complete(files);
  }
  const unsupported=()=>{finish();return true;};
  if (version!=='0.18.0') queueMicrotask(unsupported);
  else call('v4/conversation/subscribe',{topic,connectionId:randomUUID(),clientMode:'desktop-continuous',
    workspace:{workspacePath:cwd,workspaceKey:cwd}},result=>{
    if (settled) return;
    ack=result?.ack;
    if (ack?.mode!=='snapshot' || !ack.subscriptionId || !ack.logEpoch) finish();
  },unsupported);
  function frame(input) {
    if (settled || !ack) return;
    const event=input?.frame || input;
    if (event?.topic!==topic || event.subscriptionId!==ack.subscriptionId) return;
    if (waiting || event.payload?.kind!=='snapshot') return finish();
    const bound=targetFor(event.payload.snapshot,{sessionId,inputId,logEpoch:ack.logEpoch});
    if (!bound) return finish();
    waiting=true;
    const {count,...params}=bound;
    call('v4/conversation/fileRewindPreview',{sessionId,...params},result=>finish(approvedFiles(result,count)),unsupported);
  }
  return {frame,dispose};
}
module.exports={probe,targetFor,approvedFiles,writeTool};

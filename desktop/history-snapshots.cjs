'use strict';

const {currentWorkspacePath,afterPrivacyReset} = require('../renderer/conversation.js');
const {evidence} = require('../renderer/context-handoff.js');

// Branches pin a version by its immutable head. While the source exists it
// already owns those rows. On removal, materialize just the reachable slices
// once in the same atomic conversation write. No new file or CLI grants.
function preserveHistory(previous,next,restored=[]) {
  const live = new Map(next.chats.map(chat=>[chat.id,chat]));
  const sources = new Map([...(previous.historySnapshots || []),...previous.chats].map(chat=>[chat.id,chat]));
  for (const row of restored) {
    const current=sources.get(row.id);
    if (!current) sources.set(row.id,row);
    else if (current.historyOnly) {
      const messages=new Map([...row.messages,...current.messages].map(m=>[m.id,m]));
      sources.set(row.id,{...current,messages:[...messages.values()]});
    }
  }
  const saved = new Map();
  const visited = new Set();
  const pending = next.chats.filter(chat=>!chat.sealed && !chat.contextStart && chat.displaySource?.snapshot);
  while (pending.length) {
    const owner = pending.pop(), ref = owner.displaySource;
    if (!ref?.snapshot || live.has(ref.chatId)) continue;
    const key = JSON.stringify([ref.chatId,ref.headId]);
    if (visited.has(key)) continue;
    visited.add(key);
    const source = sources.get(ref.chatId);
    if (!source || source.sealed || (source.cwd || '') !== (owner.cwd || '') ||
        (source.projectId || null) !== (owner.projectId || null) ||
        (source.snapshotStart ?? source.contextStart ?? 0) !== ref.contextStart) continue;
    const path = afterPrivacyReset(currentWorkspacePath(source,ref.headId));
    if (!path.length || path.at(-1).status === 'pending') continue;
    const copy = saved.get(source.id) || {
      id:source.id,harness:source.harness,projectId:source.projectId,cwd:source.cwd,
      title:'',contextStart:0,snapshotStart:ref.contextStart,historyOnly:true,
      displaySource:source.contextStart || path.some(m=>m.privacyContextReset) ? undefined : source.displaySource,
      branchSourceTitle:source.branchSourceTitle,handoffDisabled:source.handoffDisabled,messages:new Map(),
    };
    for (const m of path) {
      if (copy.messages.has(m.id)) continue;
      const row = {};
      for (const field of ['id','parentId','role','text','status','inherited','privacyContextReset',
        'harness','model','providerName','startedAt','finishedAt','usage','contextNote'])
        if (m[field] !== undefined) row[field] = m[field];
      if (m.role === 'assistant') {
        const info = evidence(m);
        if (info.files.length) row.changedPaths = info.files;
        if (info.tools) row.toolSummary = {tools:info.tools,done:info.done,failures:info.failures};
      }
      if (m.memoryBound || m.attachments?.some(f=>['memory','personal'].includes(f.projectContext?.key))) row.memoryBound=true;
      copy.messages.set(m.id,row);
    }
    saved.set(source.id,copy);
    if (copy.displaySource) pending.push(copy);
  }
  if (saved.size) next.historySnapshots = [...saved.values()].map(row=>({...row,messages:[...row.messages.values()]}));
  else delete next.historySnapshots;
}

module.exports={preserveHistory};

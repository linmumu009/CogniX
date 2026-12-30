'use strict';

const {randomUUID} = require('node:crypto');
const {cleanChat,decode,storeImage,missingChatImage} = require('./backup-format.cjs');
const {restoreConversation} = require('../renderer/conversation.js');
const {isBinaryAttachment} = require('./files.cjs');
const {digest,encode,isId,isRevision,maxBody,RemoteError} = require('./remote-wire.cjs');

const filesOf = chat => [chat.draftFiles || [],...chat.messages.map(m => m.attachments || [])].flat();

function portableAttachment(file) {
  const {projectContext,sourceChatId,...portable} = file;
  return portable;
}

function portableChat(chat, id) {
  const {title,titleCustomized,draft,harness,scene,headId,contextStart,updated} = chat;
  return {id,title,draft,harness,scene,headId,contextStart,updated,
    ...(titleCustomized === true && {titleCustomized}),
    draftFiles:(chat.draftFiles || []).map(portableAttachment),
    messages:chat.messages.map(m => {
      const {artifacts,reviewId,changedPaths,handoffReceipt,queuedFollowup,queuedTail,queuedSteer,research,feedback,...portable} = m;
      if (m.attachments) portable.attachments = m.attachments.map(portableAttachment);
      return portable;
    }),
  };
}

function snapshot(raw, id) {
  if (raw?.chat?.sealed || raw?.chat?.envelope != null) throw new RemoteError(403,'锁定聊天不能参与同步。');
  if (!isId(id) || raw?.chat?.id !== id || !Array.isArray(raw.chat.messages) ||
      raw.chat.messages.some(m => m?.status === 'pending')) {
    throw new RemoteError(400,'同步需要一个没有运行中消息的有效对话。');
  }
  let data;
  try {data = decode({format:'cognix.backup',version:1,kind:'chat',chats:[portableChat(raw.chat,id)],images:raw.images,catalog:{}});}
  catch {throw new RemoteError(400,'同步对话或附件校验失败。');}
  const chat = data.chats[0];
  const images = Object.fromEntries([...new Set(filesOf(chat).map(f => f.imageHash).filter(Boolean))].sort()
    .map(hash => [hash,data.images[hash]]));
  const value = {chat,images};
  return {value,revision:digest(encode(value))};
}

async function localSnapshot(shared, chatId, remoteId) {
  return shared.enqueue(async () => {
    const original = shared.current.chats.find(c => c.id === chatId);
    if (!original || !isId(chatId)) throw new Error('找不到已保存的对话。');
    if (original.sealed) throw new Error('锁定聊天不能参与同步。');
    if (shared.leases.has(chatId) || original.messages.some(m => m.status === 'pending'))
      throw new Error('此对话正在生成，请在本轮完成后同步。');
    const row = structuredClone(original);
    restoreConversation(row,shared.current.version !== 2,true);
    const images = Object.create(null);
    let bytes=0;
    for (const file of filesOf(row)) {
      if (!isBinaryAttachment(file) || missingChatImage(file) || file.dataUrl || Object.hasOwn(images,file.imageHash)) continue;
      const image = await shared.file.loadImage(file);
      const originalBytes=image.dataUrl.split(',')[1];
      bytes+=originalBytes.length;
      if (bytes>maxBody) throw new Error('附件原件编码后超过单段对话的 12 MiB 同步上限。');
      storeImage(images,file.imageHash,originalBytes);
    }
    const id = remoteId || row.remoteBinding?.remoteId || chatId;
    const clean = cleanChat(portableChat(row,id),images,false);
    return {...snapshot({chat:clean,images},id),raw:JSON.stringify(original),binding:row.remoteBinding,id};
  });
}

function blankLocal(chat) {
  return {...chat,cwd:'',projectId:null,model:'',providerId:'',providerRevision:''};
}

function preserveLocalMessages(incoming,local,wire) {
  const preserved=new Set([null]);
  const localRows=new Map(local.messages.map(message=>[message.id,message]));
  const withoutChoice = ({preferredChildId,...message}) => JSON.stringify(message);
  const wireRows=new Map((wire?.messages || []).map(message=>[message.id,withoutChoice(message)]));
  return incoming.map(message=>{
    if (wireRows.get(message.id)!==withoutChoice(message)) return message;
    const local = localRows.get(message.id);
    if (preserved.has(message.parentId)) {
      preserved.add(message.id);
      if (!local) return message;
      const row = {...local};
      if (message.preferredChildId) row.preferredChildId = message.preferredChildId;
      else delete row.preferredChildId;
      return row;
    }
    return local?.feedback ? {...message,feedback:local.feedback} : message;
  });
}

async function applyHistory(shared,{hostId,id,expected,remote,localId,localWire,conflict,guard}) {
  return shared.enqueue(async () => {
    guard?.();
    const current = shared.current;
    const found = current.chats.find(c => c.id === localId);
    if (found?.sealed || current.chats.some(c=>c.sealed && c.id===id)) throw new Error('锁定聊天不能参与同步。');
    if (localId && (!found || shared.leases.has(localId) || JSON.stringify(found) !== expected))
      throw new Error('此对话在同步时发生变化，请重新同步。');
    if (!remote || !isRevision(remote.revision)) throw new Error('主机未返回有效的聊天版本。');
    const binding = {hostId,remoteId:id,revision:remote.revision};
    const copyId = 'remote-copy-'+digest(hostId+':'+id+':'+remote.revision).slice(0,48);
    const existing = current.chats.find(c => (conflict && c.id === copyId) || (!found && !conflict &&
      c.remoteBinding?.hostId === hostId && c.remoteBinding?.remoteId === id));
    if (existing?.sealed) throw new Error('锁定聊天不能参与同步。');
    if (existing) return existing.id;
    let next;
    if (remote.value) {
      const {chat,images} = remote.value;
      const attachments = new Map(Object.entries(images).map(([hash,value]) => [hash,Buffer.from(value,'base64')]));
      next = blankLocal(chat);
      if (found && !conflict) Object.assign(next,{id:found.id,remoteBinding:binding,
        cwd:found.cwd,projectId:found.projectId,model:found.model,providerId:found.providerId,
        ...(found.sideChat ? {sideChat:found.sideChat} : {}),
        providerRevision:found.providerRevision,archived:found.archived,pinned:found.pinned,group:found.group,unread:found.unread,
        draftFiles:JSON.stringify(chat.draftFiles)===JSON.stringify(localWire?.draftFiles) ? found.draftFiles : chat.draftFiles,
        messages:preserveLocalMessages(chat.messages,found,localWire)});
      else Object.assign(next, conflict ? {id:copyId,title:'同步冲突 · '+chat.title} : {id:randomUUID(),remoteBinding:binding});
      await write(shared,next,attachments);
    } else {
      next = {...found,remoteBinding:binding};
      await write(shared,next);
    }
    return next.id;
  });
}

async function write(shared,chat,images) {
  const current = shared.current;
  const exists = current.chats.find(c => c.id === chat.id);
  if (exists?.sealed || chat.sealed) throw new Error('锁定聊天不能参与同步。');
  const chats = exists ? current.chats.map(c => c.id === chat.id ? chat : c) : [chat,...current.chats];
  if (current.version !== 2) for (const row of chats) {
    if (row === chat || row.sealed) continue;
    const index = chats.indexOf(row), migrated = structuredClone(row);
    restoreConversation(migrated,true,true);chats[index] = migrated;
  }
  await shared.file.write({...current,version:2,chats},images);
  shared.current = await shared.file.read();
  shared.onChanged(null,shared.current);
}

module.exports = {snapshot,localSnapshot,applyHistory,write};

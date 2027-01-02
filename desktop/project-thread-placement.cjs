'use strict';

const path = require('node:path');
const graph = require('../renderer/project-thread-state.js');
const {listDeliveries,readDelivery,verifyDelivery} = require('./artifact-delivery.cjs');
const {deliveryPath,directoryKey} = require('./project-thread-workspaces.cjs');
const plan = require('./project-thread-plan.cjs');
const advisor = require('./project-thread-advisor.cjs');
const {isDeepStrictEqual:equal} = require('node:util');

const changed = '项目、材料或任务已变化，未向智能体发送。请重新确认。';
const id = value=>typeof value==='string' && /^[\w.-][\w.:-]{0,199}$/.test(value);

function source(ctx,input,state=ctx.shared.current) {
  const chat=state?.chats.find(c=>c.id===input.chatId);
  if (!id(input.chatId) || !graph.valid(chat) || !ctx.privacy.prefs.historyEnabled || ctx.entry.win.isDestroyed() ||
      chat.projectId!==input.projectId || (chat.cwd || '')!==(input.cwd || '')) throw Error(changed);
  return chat;
}

function original(ctx,chat) {
  return ctx.projects.runDirectory({projectId:chat.projectId,cwd:chat.cwd},ctx.workspace);
}

function confirmedBatch(ctx,input,state=ctx.shared.current) {
  const chat=source(ctx,input,state);
  const message=chat.messages.find(m=>m.id===input.replyId);
  const rows=graph.describe(state.chats,chat,message);
  if (!rows.length || message.status==='pending' || rows.some(graph.active) ||
      !require('../renderer/conversation.js').currentWorkspacePath(chat).includes(message)) throw Error(changed);
  return rows.filter(row=>row.status==='done' && row.reply.artifacts?.length);
}

async function deliveries(ctx,input) {
  const rows=confirmedBatch(ctx,input);
  const items=[];
  for (const {chatId,replyId} of rows) {
    for (const record of await listDeliveries(ctx,{chatId,replyId})) {
      const {name,artifactId,digest,size,harness,retained,current}=record;
      try {deliveryPath(name,0);} catch {continue;}
      items.push({name,artifactId,digest,size,harness,retained,current,chatId,replyId});
    }
  }
  const latest=confirmedBatch(ctx,input);
  if (items.some(item=>!latest.some(row=>row.chatId===item.chatId && row.replyId===item.replyId))) throw Error(changed);
  return items;
}

// Only use the host's current grant. A dropped window, changed source,
// interrupted preparation or lost acknowledgement must not transfer a folder.
async function prepare(ctx,input) {
  const {store,shared,entry}=ctx;
  const chat=source(ctx,input);
  const lease=shared.leases.get(chat.id);
  const group=lease?.threadGroup;
  const mode=group?.placement;
  function valid() {
    const current=source(ctx,input);
    return ctx.privacy.prefs.internalThreads && !current.archived && current.headId===lease.headId &&
      shared.leases.get(chat.id)===lease && lease.owner===entry.id &&
      !lease.committed && !lease.cancelled && !lease.preparedSpaces &&
      group.targets.every(t=>t.create && shared.owned(t.runId,entry.id,t.chatId));
  }
  if (!group || !['git','copy'].includes(mode) || lease.runId!==input.runId || lease.preparing || !valid() ||
      !Array.isArray(input.files) || input.files.length!==group.targets.length ||
      input.files.some(list=>!Array.isArray(list) || list.length>64 || list.some(f=>typeof f!=='string')))
    throw Error(changed);
  const targets=group.targets.map(({chatId},i)=>({chatId,files:input.files[i]}));
  lease.preparing=true;
  let ids;
  try {
    const directory=await original(ctx,chat);
    if (lease.plan) {
      plan.verifyInput(lease.plan,directory,input,targets);
      if (lease.plan.identity!==await directoryKey(directory)) throw Error(changed);
    }
    if (input.merge) {
      const {items,replyId}=input.merge;
      if (mode!=='copy' || targets.length!==1 || targets[0].files.length || !Array.isArray(items) ||
          !items.length || items.length>8 || new Set(items.map(item=>item.artifactId)).size!==items.length) throw Error(changed);
      const refs=await deliveries(ctx,{...input,replyId});
      targets[0].deliveries=[];
      for (const item of items) {
        const ref=refs.find(r=>r.artifactId===item.artifactId && r.chatId===item.chatId && r.replyId===item.replyId &&
          r.digest===item.digest && r.name===item.name);
        if (!ref || !['snapshot','current'].includes(item.version) ||
            !(item.version==='snapshot' ? ref.retained : ref.current)) throw Error(changed);
        const data=await readDelivery(ctx,{...ref,version:item.version});
        targets[0].deliveries.push({name:ref.name,data});
      }
    }
    if (!valid()) throw Error(changed);
    const prepared=await store.prepare({directory,projectId:chat.projectId,targets,mode,base:input.base});
    ids=prepared.map(row=>row.id);
    if (!valid()) throw Error(changed);
    if (input.merge) {
      // The copy may outlive a file change, revocation or lock in another
      // window. Confirm the actual selected version, not just the chat id.
      const {items,replyId}=input.merge;
      for (const item of items) await readDelivery(ctx,item);
      if (!valid()) throw Error(changed);
      const verify=state=>{
        const current=confirmedBatch(ctx,{...input,replyId},state);
        for (const item of items) {
          if (!current.some(row=>row.chatId===item.chatId && row.replyId===item.replyId)) throw Error(changed);
          verifyDelivery(ctx,state,item);
        }
      };
      verify(shared.current);
      lease.verifyDeliveries=verify;
    }
    const markers=prepared.map(({id,base})=>({id,mode,...(base && {base})}));
    lease.preparedSpaces=new Map();
    lease.preparedFiles=new Map();
    for (const [i,{chatId}] of targets.entries()) {
      lease.preparedSpaces.set(chatId,markers[i]);
      lease.preparedFiles.set(chatId,prepared[i].files);
      shared.leases.get(chatId).binding=markers[i];
    }
    lease.commitSpaces=()=>store.commit(ids);
    lease.discardSpaces=()=>store.discard(ids);
    return markers;
  } catch (error) {
    if (ids) await store.discard(ids);
    throw error;
  } finally {delete lease.preparing;}
}

async function placement(ctx,action,input) {
  const {store,entry,projects,workspace,shared,terminals,dialog,t,shell}=ctx;
  if (!input || typeof input!=='object') throw Error(changed);
  if (action==='stop-planning') return advisor.cancel(entry,input.requestId);
  if (action==='suggest') return advisor.advise(ctx,input,()=>source(ctx,input));
  await shared.read();
  const chat=source(ctx,input);
  if (action==='show' || action==='remove') {
    if (!chat.threadWorkspace || chat.threadWorkspace.id!==input.id) throw Error(changed);
    const directory=await projects.runDirectory(chat,workspace);
    if (action==='show') {
      const error=await shell.openPath(directory);
      if (error) throw Error(error);
      return true;
    }
    const answer=await dialog.showMessageBox(entry.win,{type:'warning',defaultId:0,cancelId:0,noLink:true,
      message:t('永久移除此线程的工作目录？','Permanently remove this thread’s workspace?'),
      detail:t('将删除副本内的文件和未提交修改。请先另存需要的文件。对话保留，不能再在此目录运行。原项目不变。',
        'Files and uncommitted edits in this copy will be deleted. Save anything you need first. The chat remains readable but cannot run here. The project is unaffected.')+'\n\n'+directory,
      buttons:[t('取消','Cancel'),t('移除副本','Remove copy')]});
    if (answer.response!==1) return false;
    return shared.enqueue(async()=>{
      const current=source(ctx,input);
      if (!equal(current.threadWorkspace,chat.threadWorkspace) || shared.leases.has(chat.id) ||
          [...terminals.sessions.values()].some(s=>s.proc && s.info.cwd===directory))
        throw Error(t('请先停止此线程的任务和终端。','Stop the thread and its terminals first.'));
      await store.remove({chat:current,confirm:true});
      const chats=shared.current.chats.map(c=>c===current ?
        {...c,threadWorkspace:{mode:current.threadWorkspace.mode,unavailable:true}} : c);
      const next={...shared.current,chats};
      await shared.file.write(next);
      shared.current=next;
      shared.onChanged(null,next);
      return true;
    });
  }
  if (!ctx.privacy.prefs.internalThreads || chat.archived) throw Error(changed);
  if (action==='plan') return plan.preview(ctx,chat,input.plan);
  if (action==='prepare') return prepare(ctx,input);
  if (action==='deliveries') return deliveries(ctx,input);
  const directory=await original(ctx,chat);
  if (action==='inspect') {
    const result=await store.inspect({directory});
    source(ctx,input);
    return result;
  }
  if (action==='choose') {
    const {canceled,filePaths}=await dialog.showOpenDialog(entry.win,{
      title:t('从项目内选择要复制的材料','Select project files to copy'),defaultPath:directory,
      properties:['openFile','multiSelections','noResolveAliases'],
    });
    if (canceled) return [];
    source(ctx,input);
    const files=filePaths.map(file=>path.relative(directory,file));
    if (files.length>64 || files.some(name=>path.isAbsolute(name) || name==='..' || name.startsWith('..'+path.sep)))
      throw Error(t('请选择本项目内的文件，每次最多 64 份。','Choose up to 64 files within this project.'));
    return files.map(name=>name.split(path.sep).join('/'));
  }
  throw Error(changed);
}

module.exports={placement};

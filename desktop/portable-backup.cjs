'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {cleanChat,copyThreadLinks,decode,hash,storeImage,maxBytes,missingChatImage} = require('./backup-format.cjs');
const {catalogFor,cleanCatalog,mapProjects,insertCatalog} = require('./backup-catalog.cjs');
const {exportSettings,prepareSettings,applySettings} = require('./backup-settings.cjs');
const {readHandle,maxFileBytes} = require('./files.cjs');
const {jsonForDisk} = require('./storage.cjs');
const {ensureComments} = require('./artifact-comments.cjs');
const {restoreConversation} = require('../renderer/conversation.js');

const {chatAttachments:filesOf} = require('./chat-attachments.cjs');
const originOf = chat => chat.portableOriginId || chat.id;

function chatIndex(current) {
  const local=new Map(current.chats.map(c=>[c.id,c]));
  const origins=new Map(current.chats.map(c=>[originOf(c),c]));
  const copies=new Map();
  for (const c of current.chats) if (c.portableSourceId) {
    if (!copies.has(c.portableSourceId)) copies.set(c.portableSourceId,new Map());
    copies.get(c.portableSourceId).set(originOf(c),c);
  }
  function match(incoming) {
    const origin=originOf(incoming),exact=local.get(incoming.id);
    // A copied encrypted entry has a local alias and an authenticated origin.
    // An alias from a different lineage must never claim a local chat.
    if (exact && (incoming.id===origin || originOf(exact)===origin)) return exact;
    return copies.get(incoming.id)?.get(origin) || local.get(origin) || origins.get(origin);
  }
  function reference(id) {
    const aliases=copies.get(id);
    return local.get(id) || (aliases?.size===1 ? [...aliases.values()][0] : null) || origins.get(id);
  }
  return {match,reference};
}

function summary(b,current) {
  const existing=chatIndex(current);
  return {kind:b.kind,sourceFormat:b.sourceFormat || 'cognix',chats:b.chats.length,sealedChats:b.chats.filter(c=>c.sealed).length,images:Object.keys(b.images).length,
    schedules:b.settings?.schedules?.tasks?.length || 0,
    projects:b.catalog.projects.length,materials:b.catalog.materials.length,
    conflicts:b.chats.filter(c=>existing.match(c)).length};
}

// Old conversation indexes store image originals in a sibling content-addressed
// directory. The JSON can name only a digest, never a file or a directory.
async function legacyImages(raw,filename) {
  const missing=new Set();
  for (const c of raw.chats) for (const file of filesOf(c)) {
    if (missingChatImage(file)) continue;
    if (['image','document'].includes(file?.kind) && !file.dataUrl && !Object.hasOwn(raw.images || {},file.imageHash)) {
      if (typeof file.imageHash!=='string' || !/^[a-f0-9]{64}$/.test(file.imageHash)) throw new Error('旧档缺少有效的附件原件标识。');
      missing.add(file.imageHash);
    }
  }
  if (!missing.size) return;
  const index=path.resolve(filename), directory=index+'.images';
  if (path.basename(index).toLowerCase()!=='conversations.json') throw new Error('请同时放置旧档 conversations.json 与同级 conversations.json.images 原件目录，再选择原名的 JSON 文件。');
  const samePath=async p=>path.relative(p,await fs.realpath(p))==='';
  const unchanged=(a,b)=>a.dev===b.dev && a.ino===b.ino && a.birthtimeNs===b.birthtimeNs;
  try {
    const original=await fs.lstat(directory,{bigint:true});
    if (!original.isDirectory() || !await samePath(index) || !await samePath(directory)) throw new Error();
    const images=raw.images ||= Object.create(null);
    let total=Object.values(images).reduce((n,v)=>n+(typeof v==='string' ? v.length : maxBytes),0);
    for (const digest of missing) {
      const name=path.join(directory,digest);
      const stat=await fs.lstat(name,{bigint:true});
      if (!stat.isFile() || stat.nlink!==1n || !await samePath(name)) throw new Error();
      const handle=await fs.open(name,'r');
      try {
        const opened=await handle.stat({bigint:true});
        if (!opened.isFile() || opened.nlink!==1n || !unchanged(stat,opened) || !await samePath(name) ||
          !unchanged(original,await fs.lstat(directory,{bigint:true}))) throw new Error();
        const bytes=await readHandle(handle,maxFileBytes);
        if (hash(bytes)!==digest) throw new Error();
        const encoded=bytes.toString('base64');
        total+=encoded.length;
        if (total>maxBytes) throw new Error();
        images[digest]=encoded;
      } finally {await handle.close();}
    }
  } catch {throw new Error('无法还原旧档图片或 PDF。请检查同级 conversations.json.images 中的原件是否存在、完整，并确认目录和文件没有被重定向。');}
}

async function readBackup(filename) {
  const handle = await fs.open(filename,'r');
  let bytes;
  try {
    if ((await handle.stat()).size>maxBytes) throw new Error('一次导入最多 256 MiB。');
    bytes = await readHandle(handle,maxBytes);
  } finally {await handle.close();}
  let raw;
  try {raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch {throw new Error('备份不是有效的 UTF-8 JSON。');}
  if (raw?.format == null && [1,2].includes(raw?.version) && Array.isArray(raw.chats)) {
    if (raw.chats.some(c=>c?.sealed)) throw new Error('旧版会话索引不含锁定聊天的密文，请使用 CogniX 导出的便携备份。');
    await legacyImages(raw,filename);
  }
  const data=decode(raw);
  data.catalog=cleanCatalog(data.catalog,data.images,data.kind);
  if (data.kind === 'chat' && data.settings != null) throw new Error('单聊备份不包含供应商或终端配置。');
  if (data.kind==='chat' && data.chats[0].sealed &&
      (Object.keys(data.images).length || data.catalog.reviews.length || data.catalog.artifacts.length))
    throw new Error('锁定聊天的单聊备份须将附件原件、评审和成果登记一并加密。');
  return {data,digest:hash(bytes)};
}

function merge(current,chats) {
  const ids=new Set(current.chats.map(c=>c.id));
  const fresh=chats.filter(c=>!ids.has(c.id));
  const prior=current.version===2 ? current.chats : current.chats.map(row=>{
    const chat=structuredClone(row);restoreConversation(chat,true);return chat;
  });
  return {...current,version:2,chats:[...fresh,...prior],selected:current.selected || fresh[0]?.id || null};
}

function remapAttachments(chat,maps) {
  for (const a of filesOf(chat)) {
    if (a.sourceChatId) {
      const source=maps.chats.get(a.sourceChatId);
      if (source) a.sourceChatId=source; else delete a.sourceChatId;
    }
    const p=a.projectContext;
    if (!p) continue;
    p.projectId=maps.projectIds.get(p.projectId) || null;
    if (p.source) {
      const source=maps.chats.get(p.source.chatId);
      if (source) p.source.chatId=source; else delete p.source;
    }
    const [type,original]=p.key.split(':');
    const mapped=type==='material' ? maps.materials.get(original) : type==='page' ? maps.pages.get(original) : null;
    if (mapped) p.key=type+':'+mapped;
  }
}

class PortableBackup {
  constructor(stores) {this.stores=stores;this.shared=stores.shared;}
  db() {
    const db=this.stores.projects.database();
    if (this.database!==db) {
      db.exec(`PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS backup_project_origins(origin TEXT NOT NULL,local TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE);
        CREATE TABLE IF NOT EXISTS backup_pending_restore(id INTEGER PRIMARY KEY CHECK(id=1),plan TEXT NOT NULL);`);
      this.database=db;
    }
    return db;
  }
  hasPending() {return Boolean(this.db().prepare('SELECT 1 FROM backup_pending_restore WHERE id=1').get());}

  async exportFile(filename,{chatId}={}) {
    const parent = await fs.realpath(path.dirname(filename));
    for (const root of [this.stores.dataDirectory,...(this.stores.storageFolders?.() || [])]) {
      const relative=path.relative(await fs.realpath(root).catch(()=>root),path.join(parent,path.basename(filename)));
      if (relative==='' || (!path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep)))
        throw new Error('请选择 CogniX 用户数据目录以外的备份位置。');
    }
    const task = await this.shared.enqueue(async ()=>{
      if (this.hasPending()) throw new Error('请先完成上一次恢复。');
      const state=this.shared.current;
      const selected=chatId==null ? state.chats : state.chats.filter(c=>c.id===chatId);
      if (chatId!=null && selected.length!==1) throw new Error('找不到要导出的已保存对话。');
      const images=Object.create(null);
      for (const c of selected.filter(row=>!row.sealed)) for (const file of filesOf(c)) {
        if (!['image','document'].includes(file.kind) || missingChatImage(file) || file.dataUrl || Object.hasOwn(images,file.imageHash)) continue;
        const original=await this.shared.file.loadImage(file);
        storeImage(images,file.imageHash,original.dataUrl.slice(original.dataUrl.indexOf(',')+1));
      }
      const chats=selected.map(c=>{
        if (!c.sealed) return cleanChat(c,images,state.version!==2);
        if (!this.stores.vault) throw new Error('无法读取锁定聊天的密文。');
        const envelope=this.stores.vault.exportEnvelope(c.id);
        return {id:c.id,sealed:true,...(envelope.sourceId!==c.id ? {portableOriginId:envelope.sourceId} : {}),envelope};
      });
      const full=chatId==null,kind=full?'full':'chat';
      const openChats=chats.filter(c=>!c.sealed);
      const catalog=catalogFor(this.stores,openChats,full,images);
      if (full && state.version===2) copyThreadLinks(selected,chats,catalog.projects);
      const protectedIds=new Set(state.chats.filter(c=>c.sealed).map(c=>c.id));
      for (const c of openChats) {
        if (protectedIds.has(c.sideChat?.chatId)) delete c.sideChat;
        for (const file of filesOf(c)) {
          if (protectedIds.has(file.sourceChatId)) delete file.sourceChatId;
          if (protectedIds.has(file.projectContext?.source?.chatId)) delete file.projectContext.source;
        }
      }
      for (const project of catalog.projects) for (const page of project.pages) {
        if (protectedIds.has(page.source?.chatId)) page.source=null;
      }
      for (const material of catalog.materials) if (protectedIds.has(material.snapshot.sourceChatId)) delete material.snapshot.sourceChatId;
      const bundle={format:'cognix.backup',version:openChats.length===chats.length ? 1 : 2,kind,createdAt:new Date().toISOString(),chats,images,catalog};
      if (full) bundle.settings=await exportSettings(this.stores,protectedIds);
      const content=JSON.stringify(bundle);
      if (Buffer.byteLength(content)>maxBytes) throw new Error('备份超过 256 MiB，可按对话分别导出。');
      return {content,summary:summary(bundle,state)};
    });
    const temp=path.join(parent,'.cognix-backup-'+randomUUID()+'.tmp');
    try {
      await fs.writeFile(temp,task.content,{flag:'wx',mode:0o600});
      await fs.rename(temp,filename);
    } finally {await fs.rm(temp,{force:true});}
    return task.summary;
  }

  async inspectFile(filename) {
    const {data,digest}=await readBackup(filename);
    if (data.settings) await prepareSettings(data.settings,this.stores);
    return {...summary(data,await this.shared.read()),digest};
  }

  async restoreFile(filename,{digest,conflicts='skip'}={}) {
    if (!['skip','copy'].includes(conflicts)) throw new Error('请选择恢复冲突的处理方式。');
    const parsed=await readBackup(filename);
    if (!digest || parsed.digest!==digest) throw new Error('文件已变更，请重新预览备份。');
    const b=parsed.data;
    return this.shared.enqueue(async ()=>{
      if (this.hasPending()) {
        const completed = await this.finish();
        if (completed.digest === digest && completed.conflicts === conflicts) return completed.result;
      }
      const current=this.shared.current;
      const existingChats=chatIndex(current);
      const db=this.db();
      const maps={...mapProjects(db,b.catalog.projects,conflicts),chats:new Map(),artifacts:new Map(),reviews:new Map()};
      const fresh=[], sourceIds=new Set(), sealedImports=[];
      const protectedIds=new Set(current.chats.filter(c=>c.sealed).map(c=>c.id));
      for (const c of b.chats) {
        const origin=originOf(c);
        const existing=existingChats.match(c);
        if (existing && conflicts==='skip') {
          if (!c.sealed && !existing.sealed) maps.chats.set(c.id,existing.id);
          else protectedIds.add(c.id);
          continue;
        }
        const cid=randomUUID();
        if (c.sealed) {
          if (!this.stores.vault) throw new Error('无法恢复锁定聊天的密文。');
          fresh.push(require('./chat-vault.cjs').lockedChat(cid,origin,c.id));
          sealedImports.push({id:cid,envelope:b.sealedEnvelopes.get(c.id)});
          protectedIds.add(c.id);
          continue;
        }
        maps.chats.set(c.id,cid);sourceIds.add(c.id);
        const chat={...c,id:cid,portableOriginId:origin,...(c.id!==origin ? {portableSourceId:c.id} : {}),
          cwd:'',model:'',providerId:'',providerRevision:'',
          projectId:maps.projectIds.get(c.projectId) || null};
        fresh.push(chat);
        for (const m of chat.messages) for (const a of m.artifacts || []) {
          if (!maps.artifacts.has(a.id)) maps.artifacts.set(a.id,randomUUID());
        }
      }
      for (const r of b.catalog.reviews) if (sourceIds.has(r.chat)) maps.reviews.set(r.id,randomUUID());
      const result={...summary(b,current),imported:fresh.length,skipped:b.chats.length-fresh.length,firstChatId:fresh[0]?.id || null};
      const settings=b.settings ? await prepareSettings(b.settings,this.stores,{...maps,protectedIds}) : null;
      ensureComments(this.stores.artifacts.database());
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const {id,envelope} of sealedImports) this.stores.vault.installEnvelope(id,envelope);
        Object.assign(maps,insertCatalog(this.stores,b.catalog,b.images,maps));
        const imageData=Object.create(null);
        for (const c of fresh) {
          if (c.sealed) continue;
          if (c.sideChat) {
            const source=c.sideChat.chatId;
            const old=existingChats.reference(source);
            if (!maps.chats.has(source) && (protectedIds.has(source) || old?.sealed)) delete c.sideChat;
            else c.sideChat.chatId=maps.chats.get(source) || old?.id || source;
          }
          remapAttachments(c,maps);
          for (const imported of filesOf(c)) if (imported.imageHash) imageData[imported.imageHash]=b.images[imported.imageHash];
          const incomplete=new Set();
          for (const m of c.messages) {
            // maps.chats also contains local conflict matches. Thread links
            // must never bridge a freshly imported chat to an existing one.
            if (m.threadLinks) {
              // Message IDs stay local to the remapped owner. If the user
              // skips any member of a batch, its other direct edges survive
              // but it no longer has a complete set of results to quote.
              const previous=m.threadBatch?.retryOf || m.threadBatch?.summaryOf;
              if (incomplete.has(previous) || m.threadLinks.some(link=>!sourceIds.has(link.chatId))) {
                incomplete.add(m.id);
                m.threadLinks=m.threadLinks.filter(link=>!link.fromReplyId && sourceIds.has(link.chatId));
                delete m.threadBatch;
              }
              m.threadLinks=m.threadLinks.map(link=>({...link,chatId:maps.chats.get(link.chatId)}));
              if (!m.threadLinks.length) delete m.threadLinks;
            }
            if (m.threadSource) {
              if (sourceIds.has(m.threadSource.chatId)) m.threadSource.chatId=maps.chats.get(m.threadSource.chatId);
              else delete m.threadSource;
            }
            if (m.reviewId) {m.reviewId=maps.reviews.get(m.reviewId);if (!m.reviewId) delete m.reviewId;}
            for (const a of m.artifacts || []) a.id=maps.artifacts.get(a.id);
          }
        }
        // Refuse an over-limit merge before any catalog changes become visible.
        jsonForDisk(merge(current,fresh));
        const plan=JSON.stringify({digest,conflicts,result,chats:fresh,images:imageData,settings});
        db.prepare('INSERT INTO backup_pending_restore VALUES(1,?)').run(plan);
        db.exec('COMMIT');
      } catch(e) {db.exec('ROLLBACK');throw e;}
      await this.finish();
      return result;
    });
  }

  async finish() {
    const db=this.db(), row=db.prepare('SELECT plan FROM backup_pending_restore WHERE id=1').get();
    if (!row) return false;
    const plan=JSON.parse(row.plan);
    // Catalog and pending plan were committed together. A crash after writing
    // either of the remaining stores resumes using the same allocated IDs.
    await applySettings(plan.settings,this.stores);
    const next=merge(this.shared.current,plan.chats);
    const blobs=new Map(Object.entries(plan.images).map(([key,v])=>[key,Buffer.from(v,'base64')]));
    await this.shared.file.write(next,blobs);
    this.shared.current=await this.shared.file.read();
    db.prepare('DELETE FROM backup_pending_restore WHERE id=1').run();
    this.shared.onChanged(null,this.shared.current);
    return {digest:plan.digest,conflicts:plan.conflicts,result:plan.result};
  }
  recover() {return this.shared.enqueue(()=>this.finish());}
}
module.exports = {PortableBackup};

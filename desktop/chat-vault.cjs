'use strict';

const {randomBytes} = require('node:crypto');
const {ensureComments} = require('./artifact-comments.cjs');
const {jsonForDisk} = require('./storage.cjs');
const {restoreConversation} = require('../renderer/conversation.js');
const {isId,keyFor,seal,open,validateEnvelope} = require('./chat-vault-crypto.cjs');
const {loadImages,capture,hideRows,dropRows,restoreRows,portableContent,restorePortable,displayImages} = require('./chat-vault-data.cjs');
const {preserveHistory} = require('./history-snapshots.cjs');

function lockedChat(id,originId,sourceId) {
  if (!isId(id) || (originId && !isId(originId)) || (sourceId && !isId(sourceId))) throw new Error('加密聊天标识无效。');
  return {id,sealed:true,title:'',draft:'',headId:null,messages:[],...(originId ? {portableOriginId:originId} : {}),
    ...(sourceId && sourceId!==originId ? {portableSourceId:sourceId} : {})};
}
function transaction(db,callback) {
  db.exec('BEGIN IMMEDIATE');
  try {const result=callback();db.exec('COMMIT');return result;}
  catch(error) {db.exec('ROLLBACK');throw error;}
}

function finishSealingDatabase(db,id) {
  // Rebuild pages which could still hold free space from before secure_delete
  // was enabled. Checkpoint only after every transaction containing cleared
  // plaintext is committed. Keep the old phase on any error for startup retry.
  db.exec('VACUUM');
  if (db.prepare('PRAGMA journal_mode').get().journal_mode==='wal' &&
      db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy) throw new Error('本机数据库正被其他程序使用，请稍后重试。');
  db.prepare("UPDATE chat_vault SET phase='locked',undo=NULL WHERE chat=?").run(id);
}

class ChatVault {
  constructor(stores) {
    this.stores=stores;this.shared=stores.shared;
    this.db();
  }
  db() {
    const db=this.stores.projects.database();
    if (db!==this.database) {
      db.exec(`PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS chat_vault (
          chat TEXT PRIMARY KEY,phase TEXT NOT NULL CHECK(phase IN ('locking','locked','opening')),
          local TEXT,portable TEXT NOT NULL,undo TEXT
        )`);
      ensureComments(this.stores.artifacts.database());
      this.database=db;
    }
    return db;
  }
  hasPending() {return Boolean(this.db().prepare("SELECT 1 FROM chat_vault WHERE phase<>'locked' LIMIT 1").get());}
  exportEnvelope(id) {
    const row=this.db().prepare("SELECT portable FROM chat_vault WHERE chat=? AND phase='locked'").get(id);
    if (!row) throw new Error('找不到已锁定的聊天。');
    return validateEnvelope(JSON.parse(row.portable));
  }
  // Called in the portable backup's database transaction. An archive may
  // supply only a portable envelope, never an authenticated local restore.
  installEnvelope(id,envelope) {
    if (!isId(id)) throw new Error('聊天标识无效。');
    const portable=validateEnvelope(envelope);
    this.db().prepare("INSERT INTO chat_vault(chat,phase,portable) VALUES(?,'locked',?)").run(id,JSON.stringify(portable));
  }
  replace(chat) {
    const state=this.shared.current;
    if (!state.chats.some(c=>c.id===chat.id)) throw new Error('本机聊天记录缺失，无法更新保护状态。');
    return {...state,chats:state.chats.map(c=>c.id===chat.id ? chat : c)};
  }
  async publish(state,images={}) {
    const blobs=new Map(Object.entries(images).map(([digest,encoded])=>[digest,Buffer.from(encoded,'base64')]));
    await this.shared.file.write(state,blobs);
    this.shared.current=await this.shared.file.read();
  }
  // Both hooks operate on independently persisted host indexes. A failed
  // cleanup leaves the locking phase durable and startup completes it.
  async finishLock(id) {
    const previous=this.shared.current.chats.find(c=>c.id===id);
    // After the encrypted record has committed no ordinary read can return
    // the old title/body, even if an index cleanup or disk write must retry.
    this.shared.current=this.replace(lockedChat(id,previous?.portableOriginId,previous?.portableSourceId));
    preserveHistory(this.shared.current,this.shared.current);
    await this.stores.schedules?.forgetChat?.(id);
    await this.stores.onSeal?.(id);
    this.shared.file.savedHashes=null;
    await this.publish(this.shared.current);
    finishSealingDatabase(this.db(),id);
  }
  async lock(id,password) {
    if (!isId(id)) throw new Error('聊天标识无效。');
    return this.shared.enqueue(async()=>{
      const chat=this.shared.current.chats.find(c=>c.id===id);
      if (!chat || chat.sealed) throw new Error('请选择一个普通的已保存聊天。');
      if (this.hasPending()) throw new Error('请先完成上次聊天保护操作。');
      if (this.shared.leases.has(id) || chat.messages.some(m=>m.status==='pending')) throw new Error('请先结束本轮聊天。');
      const salt=randomBytes(16),key=await keyFor(password,salt);
      const db=this.db();
      try {
        const images=await loadImages(this.shared.file,chat);
        const {local,portable}=capture(this.stores,chat,images,this.shared.current.version);
        // Keep only this branch's already detached text in the local envelope.
        // Live source chats and the portable backup stay independent.
        const branch={chats:[chat]};
        preserveHistory({chats:[],historySnapshots:this.shared.current.historySnapshots},branch);
        if (branch.historySnapshots) local.historySnapshots=branch.historySnapshots;
        local.version=this.shared.current.version || 1;
        const localData=JSON.stringify(seal('local',id,local,salt,key));
        const movable=JSON.stringify(seal('portable',portable.chats[0].id,portable,salt,key));
        transaction(db,()=>{
          db.prepare("INSERT INTO chat_vault(chat,phase,local,portable) VALUES(?,'locking',?,?)").run(id,localData,movable);
          hideRows(db,this.shared.current,chat,local.rows);
        });
      } finally {key.fill(0);}
      await this.finishLock(id);
      this.shared.onChanged(null,this.shared.current);
      return {chatId:id,sealed:true};
    });
  }

  async content(id,password) {
    const chat=this.shared.current.chats.find(c=>c.id===id);
    if (!chat?.sealed) throw new Error('请选择已锁定的聊天。');
    const row=this.db().prepare("SELECT local IS NULL AS imported,COALESCE(local,portable) AS envelope FROM chat_vault WHERE chat=? AND phase='locked'").get(id);
    if (!row) throw new Error('无法读取加密聊天，请完成上次保护操作。');
    const envelope=JSON.parse(row.envelope);
    const value=await open(envelope,row.imported ? 'portable' : 'local',password);
    if (row.imported) {
      const content=portableContent(value,envelope.sourceId,id,chat.portableOriginId);
      if (chat.portableSourceId) content.chat.portableSourceId=chat.portableSourceId;
      return content;
    }
    if (envelope.sourceId!==id || value.chat?.id!==id || value.chat.sealed) throw new Error('加密内容与本机聊天不一致。');
    if (value.version!==2 && this.shared.current.version===2) restoreConversation(value.chat,true);
    return value;
  }
  view(id,password) {
    if (!isId(id)) throw new Error('聊天标识无效。');
    return this.shared.enqueue(async()=>{
      const body=await this.content(id,password);
      return {chat:body.chat,images:displayImages(body)};
    });
  }
  unlock(id,password) {
    if (!isId(id)) throw new Error('聊天标识无效。');
    return this.shared.enqueue(async()=>{
      const body=await this.content(id,password);
      const db=this.db();
      const next=this.replace(body.chat);
      preserveHistory(this.shared.current,next,body.historySnapshots);
      transaction(db,()=>{
        const undo=body.catalog ? restorePortable(this.stores,body) : restoreRows(db,body.rows);
        jsonForDisk(next);
        db.prepare("UPDATE chat_vault SET phase='opening',undo=? WHERE chat=?").run(JSON.stringify(undo),id);
      });
      await this.publish(next,body.images);
      db.prepare('DELETE FROM chat_vault WHERE chat=?').run(id);
      this.shared.onChanged(null,this.shared.current);
      return {chatId:id,sealed:false};
    });
  }
  recover() {
    return this.shared.enqueue(async()=>{
      const db=this.db();
      const rows=db.prepare("SELECT chat,phase,undo FROM chat_vault WHERE phase<>'locked'").all();
      if (!rows.length) return false;
      // Check the actual atomic JSON rename, including after a late I/O
      // error. Opening can roll back without retaining a key or plaintext plan.
      this.shared.current=await this.shared.file.read() || this.shared.current;
      for (const row of rows) {
        if (row.phase==='locking') {await this.finishLock(row.chat);continue;}
        const chat=this.shared.current.chats.find(c=>c.id===row.chat);
        if (!chat) throw new Error('无法判定聊天恢复状态，请检查本机档案。');
        if (chat.sealed) {
          this.shared.file.savedHashes=null;
          await this.publish(this.shared.current);
          const undo=JSON.parse(row.undo);
          transaction(db,()=>dropRows(db,undo.files,undo.reviews,undo.deliveries));
          finishSealingDatabase(db,row.chat);
        } else db.prepare('DELETE FROM chat_vault WHERE chat=?').run(row.chat);
      }
      this.shared.onChanged(null,this.shared.current);
      return true;
    });
  }
}
module.exports={ChatVault,lockedChat,validateEnvelope};

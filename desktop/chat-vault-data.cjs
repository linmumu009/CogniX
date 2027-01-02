'use strict';

const {randomUUID} = require('node:crypto');
const {validateAttachment,isBinaryAttachment} = require('./files.cjs');
const {hash,missingChatImage} = require('./backup-format.cjs');
const {catalogFor,cleanCatalog,insertCatalog} = require('./backup-catalog.cjs');
const {maxBody} = require('./chat-vault-crypto.cjs');
const {captureEvidence,restoreEvidence} = require('./artifact-delivery.cjs');

const {chatAttachments:filesOf} = require('./chat-attachments.cjs');
const artifactIds=chat=>new Set(chat.messages.flatMap(m=>(m.artifacts || []).map(a=>a.id)));
const has=(db,table)=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));

async function loadImages(file,chat) {
  const images=Object.create(null);
  let size=0;
  for (const item of filesOf(chat)) {
    if (!isBinaryAttachment(item) || missingChatImage(item)) continue;
    if (item.imageHash && Object.hasOwn(images,item.imageHash)) continue;
    const image=item.dataUrl ? validateAttachment(item) : await file.loadImage(item);
    const encoded=image.dataUrl.slice(image.dataUrl.indexOf(',')+1);
    size+=encoded.length;
    if (size>maxBody) throw new Error('单聊附件原件超过加密容量。');
    const digest=item.imageHash || hash(Buffer.from(encoded,'base64'));
    images[digest]=encoded;
  }
  return images;
}

function capture(stores,chat,images,stateVersion) {
  const db=stores.projects.database();
  const {cleanChat}=require('./backup-format.cjs');
  const portableChat=cleanChat(chat,images,stateVersion!==2);
  const catalog=catalogFor(stores,[portableChat],false,images);
  // Copies can acquire new local IDs on every restore. The encrypted entry
  // and its own references retain one portable identity when protected again.
  if (portableChat.portableOriginId && portableChat.portableOriginId!==chat.id) {
    portableChat.id=portableChat.portableOriginId;
    for (const file of filesOf(portableChat)) {
      if (file.sourceChatId===chat.id) file.sourceChatId=portableChat.id;
      if (file.projectContext?.source?.chatId===chat.id) file.projectContext.source.chatId=portableChat.id;
    }
    if (portableChat.sideChat?.chatId===chat.id) portableChat.sideChat.chatId=portableChat.id;
    for (const review of catalog.reviews) review.chat=portableChat.id;
  }
  const rows={files:[],sites:[],comments:[],reviews:[],notes:[],deliveries:[]};
  for (const id of artifactIds(chat)) {
    const file=db.prepare('SELECT * FROM turn_files WHERE id=?').get(id);
    if (!file) continue;
    rows.files.push(file);
    const delivery=captureEvidence(db,id,chat.id);
    if (delivery) rows.deliveries.push(delivery);
    const site=db.prepare('SELECT * FROM turn_file_sites WHERE artifact_id=?').get(id);
    if (site) rows.sites.push(site);
    if (has(db,'turn_file_comments')) rows.comments.push(...db.prepare('SELECT * FROM turn_file_comments WHERE artifactId=?').all(id));
  }
  if (has(db,'workspace_reviews')) {
    rows.reviews=db.prepare('SELECT * FROM workspace_reviews WHERE chat=?').all(chat.id);
    for (const row of rows.reviews) rows.notes.push(...db.prepare('SELECT * FROM workspace_review_notes WHERE run=?').all(row.id));
  }
  return {local:{chat,rows,images},portable:{format:'cognix.backup',version:1,kind:'chat',chats:[portableChat],catalog,images}};
}

function dropRows(db,files,reviews,deliveries=[]) {
  for (const id of deliveries) db.prepare('DELETE FROM turn_file_evidence WHERE artifactId=?').run(id);
  for (const id of files) {
    if (has(db,'turn_file_sites')) db.prepare('DELETE FROM turn_file_sites WHERE artifact_id=?').run(id);
    db.prepare('DELETE FROM turn_files WHERE id=?').run(id);
  }
  for (const id of reviews) db.prepare('DELETE FROM workspace_reviews WHERE id=?').run(id);
}
function hideRows(db,current,chat,rows) {
  const other=new Set();
  for (const c of current.chats) if (c.id!==chat.id) for (const id of artifactIds(c)) other.add(id);
  // Another branch can retain the ordinary file record. The private copy
  // still belongs exclusively to the source chat being locked.
  dropRows(db,rows.files.map(f=>f.id).filter(x=>!other.has(x)),rows.reviews.map(r=>r.id),
    rows.deliveries.map(d=>d.artifactId));
}

function restoreRows(db,rows) {
  const files=[],reviews=[];
  for (const f of rows.files) {
    // Other chats may already have retained this record and updated its
    // comments while the current chat was locked.
    if (!db.prepare('SELECT 1 FROM turn_files WHERE id=?').get(f.id)) {
      db.prepare('INSERT INTO turn_files (id,cwd,relative,identity,mtime) VALUES(?,?,?,?,?)').run(f.id,f.cwd,f.relative,f.identity,f.mtime);
      files.push(f.id);
    }
  }
  const added=new Set(files);
  const deliveries=[];
  for (const entry of rows.deliveries || []) {
    restoreEvidence(db,entry);
    deliveries.push(entry.artifactId);
  }
  for (const s of rows.sites) if (added.has(s.artifact_id))
    db.prepare('INSERT INTO turn_file_sites(artifact_id,url) VALUES(?,?)').run(s.artifact_id,s.url);
  for (const c of rows.comments) if (added.has(c.artifactId))
    db.prepare('INSERT INTO turn_file_comments(artifactId,id,text,createdAt) VALUES(?,?,?,?)').run(c.artifactId,c.id,c.text,c.createdAt);
  for (const r of rows.reviews) {
    db.prepare('INSERT INTO workspace_reviews(id,chat,cwd,started,harness,outcome,body) VALUES(?,?,?,?,?,?,?)')
      .run(r.id,r.chat,r.cwd,r.started,r.harness,r.outcome,r.body);
    reviews.push(r.id);
  }
  for (const n of rows.notes) db.prepare('INSERT INTO workspace_review_notes(run,path,section,position,text) VALUES(?,?,?,?,?)')
    .run(n.run,n.path,n.section,n.position,n.text);
  return {files,reviews,deliveries};
}

// Decrypted imports are untrusted input even when the user knows a password.
// Use the existing portable validators and generate fresh local permissions
// and row IDs. Local filesystem identities are available only to local mode.
function portableContent(payload,sourceId,localId,originId) {
  if (payload?.format!=='cognix.backup' || payload.kind!=='chat' || payload.chats?.length!==1 ||
      payload.chats[0]?.id!==sourceId || payload.chats[0]?.sealed || payload.settings!=null) throw new Error('加密备份的聊天内容无效。');
  const {decode}=require('./backup-format.cjs');
  const normalized=decode(payload);
  const catalog=cleanCatalog(normalized.catalog,normalized.images,'chat');
  const chat=normalized.chats[0];
  Object.assign(chat,{id:localId,portableOriginId:originId || sourceId,projectId:null,cwd:'',model:'',providerId:'',providerRevision:''});
  delete chat.sideChat;
  for (const item of filesOf(chat)) {
    if (item.sourceChatId) {
      if (item.sourceChatId===sourceId) item.sourceChatId=localId;else delete item.sourceChatId;
    }
    if (item.projectContext) {item.projectContext.projectId=null;delete item.projectContext.source;}
  }
  return {chat,images:normalized.images,catalog,sourceId};
}
function restorePortable(stores,body) {
  const {chat,images,catalog,sourceId}=body;
  const maps={chats:new Map([[sourceId,chat.id]]),artifacts:new Map(),reviews:new Map(),projectIds:new Map(),existing:new Set()};
  for (const aid of artifactIds(chat)) maps.artifacts.set(aid,randomUUID());
  for (const review of catalog.reviews) {
    if (review.chat!==sourceId) throw new Error('加密备份的评审关联无效。');
    maps.reviews.set(review.id,randomUUID());
  }
  insertCatalog(stores,catalog,images,maps);
  for (const m of chat.messages) {
    for (const a of m.artifacts || []) a.id=maps.artifacts.get(a.id);
    if (m.reviewId) {
      if (maps.reviews.has(m.reviewId)) m.reviewId=maps.reviews.get(m.reviewId);
      else delete m.reviewId;
    }
  }
  return {files:[...maps.artifacts.values()],reviews:[...maps.reviews.values()]};
}
function displayImages(body) {
  const images=Object.create(null);
  for (const item of filesOf(body.chat)) {
    if (isBinaryAttachment(item) && item.imageHash && Object.hasOwn(body.images,item.imageHash))
      images[item.imageHash]='data:'+item.mime+';base64,'+body.images[item.imageHash];
  }
  return images;
}
module.exports={loadImages,capture,hideRows,dropRows,restoreRows,portableContent,restorePortable,displayImages};

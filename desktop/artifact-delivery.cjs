'use strict';

// Files on disk are mutable. A user-confirmed delivery is an immutable digest
// tied to one originating reply, with optional local-only bytes. Never infer
// authorship from Markdown, timestamps, branch copies or a shared watcher.
const {createHash} = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const {previewBytes,readHandle,maxFileBytes} = require('./files.cjs');
const {privateFile} = require('./project-private-files.cjs');

const limits = {file:maxFileBytes,chat:24*1024*1024,total:128*1024*1024,count:512};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const identifier = v => typeof v==='string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(v);
const denied = () => new Error('无法核验交付记录与来源对话。请重新打开原回答。');
const changed = () => new Error('文件或交付版本已变化，请刷新预览后重试。');
const checkDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const columns = 'artifactId,chatId,replyId,runId,harness,kind,registeredAt,deliveredAt,digest,size,keptAt';
function ensureDeliveries(db) {
  db.exec("CREATE TABLE IF NOT EXISTS turn_file_evidence ("+
    "artifactId TEXT PRIMARY KEY REFERENCES turn_files(id) ON DELETE CASCADE,"+
    "chatId TEXT NOT NULL,replyId TEXT NOT NULL,runId TEXT NOT NULL,harness TEXT NOT NULL,"+
    "kind TEXT NOT NULL,registeredAt INTEGER NOT NULL,deliveredAt INTEGER,digest TEXT,size INTEGER,keptAt INTEGER,snapshot BLOB);"+
    "CREATE INDEX IF NOT EXISTS delivery_copies ON turn_file_evidence(chatId,keptAt) WHERE keptAt IS NOT NULL;");
}

function recordEvidence(db,id,source,{reported,output,linked}) {
  if (!source || ![source.chatId,source.replyId,source.runId,source.harness].every(identifier)) return;
  const kind = reported ? 'reported' : output ? 'output' : linked ? 'reference' : 'observed';
  db.prepare('INSERT INTO turn_file_evidence(artifactId,chatId,replyId,runId,harness,kind,registeredAt) VALUES(?,?,?,?,?,?,?)')
    .run(id,source.chatId,source.replyId,source.runId,source.harness,kind,Date.now());
  return kind;
}

// A local chat lock moves the optional copy inside the same encrypted local
// envelope as its source. Portable backups never contain these files.
function captureEvidence(db,id,chatId) {
  const row = db.prepare('SELECT * FROM turn_file_evidence WHERE artifactId=? AND chatId=?').get(id,chatId);
  if (row?.snapshot) row.snapshot = Buffer.from(row.snapshot).toString('base64');
  return row;
}
function restoreEvidence(db,row) {
  const bytes = row.snapshot === null ? null : Buffer.from(row.snapshot,'base64');
  if (bytes && (bytes.length>limits.file || row.size!==bytes.length || digest(bytes)!==row.digest)) throw changed();
  db.prepare('INSERT INTO turn_file_evidence('+columns+',snapshot) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(row.artifactId,row.chatId,row.replyId,row.runId,row.harness,row.kind,row.registeredAt,
      row.deliveredAt,row.digest,row.size,row.keptAt,bytes);
}

function requireHistory(context) {
  if (!context.privacy?.prefs?.historyEnabled) throw new Error('请先开启保存聊天历史。');
}
function sourceReply(state,input) {
  if (!identifier(input?.chatId) || !identifier(input.replyId)) throw denied();
  const chat = state?.chats.find(c=>c.id===input.chatId);
  const reply = chat?.messages.find(m=>m.id===input.replyId);
  if (!chat || chat.sealed || chat.temporary || !reply || reply.role!=='assistant' || reply.status==='pending' ||
      reply.inherited || !Array.isArray(reply.artifacts)) throw denied();
  return {chat,reply};
}
function inspect(context,state,input) {
  if (!identifier(input?.artifactId)) throw denied();
  const {chat,reply} = sourceReply(state,input);
  const file = reply.artifacts.find(f=>f?.id===input.artifactId);
  if (!file) throw denied();
  const row = context.artifacts.lookup(file.id);
  const relative = row.relative.split(path.sep).join('/');
  if (row.identity==='portable' || privateFile(relative) || file.path!==relative || file.name!==row.name) throw denied();
  const db = context.artifacts.database();
  const item = db.prepare('SELECT '+columns+' FROM turn_file_evidence WHERE artifactId=? AND chatId=? AND replyId=?')
    .get(file.id,chat.id,reply.id);
  if (!item) throw denied();
  const data = {...item,name:row.name,path:relative,retained:item.keptAt!==null};
  return {data,db,chat,row};
}
function usage(db) {
  return db.prepare('SELECT count(*) AS count,coalesce(sum(size),0) AS bytes FROM turn_file_evidence WHERE keptAt IS NOT NULL').get();
}
function assertCapacity(db,chatId,size) {
  const {bytes,count} = usage(db);
  const used = db.prepare('SELECT coalesce(sum(size),0) AS bytes FROM turn_file_evidence WHERE chatId=? AND keptAt IS NOT NULL').get(chatId);
  if (bytes+size>limits.total || count>=limits.count || used.bytes+size>limits.chat)
    throw new Error('交付副本容量不足。每段对话最多 24 MiB，本机最多 128 MiB、512 份，请先从数据控制清理副本。');
}
async function readCurrent(context,{row,chat},registeredOnly) {
  const cwd = await context.projects.runDirectory(chat,context.workspace);
  if (!cwd || path.relative(cwd,row.cwd)) throw denied();
  const status = await context.artifacts.check(row);
  if (status.status!=='available' || (registeredOnly && status.changed)) throw changed();
  if (status.size>limits.file) throw new Error('单个交付文件上限为 8 MiB。');
  const handle = await context.artifacts.openHandle(row);
  try {
    const before = await handle.stat({bigint:true});
    const bytes = await readHandle(handle,limits.file);
    const after = await handle.stat({bigint:true});
    const latest = await context.artifacts.check(row);
    if (after.mtimeNs!==before.mtimeNs || after.ctimeNs!==before.ctimeNs || after.size!==before.size ||
        after.nlink!==1n || bytes.length!==Number(after.size) ||
        latest.status!=='available' || (registeredOnly && latest.changed)) throw changed();
    // A thread's chat.cwd can point at the parent project even when a
    // selected copy was removed. Resolve the host binding after I/O too.
    if (path.relative(await context.projects.runDirectory(chat,context.workspace),row.cwd)) throw changed();
    return bytes;
  } finally {await handle.close();}
}
function savedCopy({data,db}) {
  if (!data.retained) throw changed();
  const bytes = db.prepare('SELECT snapshot FROM turn_file_evidence WHERE artifactId=? AND length(snapshot)<=?').get(data.artifactId,limits.file)?.snapshot;
  if (!bytes || bytes.length!==data.size || digest(bytes)!==data.digest) throw changed();
  return Buffer.from(bytes);
}
function fresh(context,state,input,previous) {
  const now = inspect(context,context.shared.current || state,input);
  if (now.row.identity!==previous.row.identity || now.row.cwd!==previous.row.cwd ||
      now.chat.cwd!==previous.chat.cwd || now.chat.projectId!==previous.chat.projectId ||
      now.chat.threadWorkspace?.id!==previous.chat.threadWorkspace?.id ||
      now.data.digest!==previous.data.digest || now.data.keptAt!==previous.data.keptAt) throw changed();
  return now;
}
function requireVersion({data},input) {
  if (!data.deliveredAt || !checkDigest(input.digest) || data.digest!==input.digest) throw changed();
}

// Recheck the grant synchronously when a prepared merge enters the durable
// chat transaction. No nested shared.read() while the store lock is held.
function verifyDelivery(context,state,input) {
  requireHistory(context);
  const item=inspect(context,state,input);
  requireVersion(item,input);
  if (input.name!==item.data.name || !['current','snapshot'].includes(input.version) ||
      input.version==='snapshot' && !item.data.retained) throw changed();
}

// Internal handoff. Return only currently verifiable versions. Re-read on the
// user's actual selection and never fall back to an unselected version.
async function listDeliveries(context,input) {
  requireHistory(context);
  const state = await context.shared.read();
  const {reply} = sourceReply(state,input);
  const result = [];
  for (const file of reply.artifacts.slice(0,64)) {
    const ref = {chatId:input.chatId,replyId:input.replyId,artifactId:file?.id};
    try {
      const item = inspect(context,state,ref);
      if (!item.data.deliveredAt) continue;
      let retained = false, current = false;
      if (item.data.retained) try {savedCopy(item);retained=true;} catch {}
      try {current=digest(await readCurrent(context,item,false))===item.data.digest;} catch {}
      if (retained || current) result.push({...fresh(context,state,ref,item).data,retained,current});
    } catch { /* A stale record never qualifies for handoff. */ }
  }
  requireHistory(context);
  sourceReply(context.shared.current || state,input);
  return result;
}
async function readDelivery(context,input) {
  requireHistory(context);
  const state = await context.shared.read();
  const item = inspect(context,state,input);
  requireVersion(item,input);
  if (!['snapshot','current'].includes(input.version)) throw denied();
  const bytes = input.version==='snapshot' ? savedCopy(item) : await readCurrent(context,item,false);
  requireHistory(context);
  fresh(context,state,input,item);
  if (digest(bytes)!==input.digest) throw changed();
  return bytes;
}

async function deliveryAction(context,action,input) {
  const state = await context.shared.read();
  if (action==='inspect') {
    if (!Array.isArray(input) || input.length>128) throw denied();
    return input.map(ref=>{try {return inspect(context,state,ref).data;} catch {return null;}});
  }
  if (action==='manage') {
    const db = context.artifacts.database();
    const copies = [];
    for (const ref of db.prepare('SELECT artifactId,chatId,replyId FROM turn_file_evidence WHERE keptAt IS NOT NULL ORDER BY keptAt DESC').all()) {
      try {
        const {data,chat} = inspect(context,state,ref);
        copies.push({...data,title:chat.title});
      } catch { /* No metadata from an inaccessible source. */ }
    }
    return {limits,usage:usage(db),copies};
  }
  const item = inspect(context,state,input);
  const {db,data} = item;
  if (action==='preview' || action==='save') {
    requireVersion(item,input);
    if (action==='save') {
      const destination = await context.chooseDestination(data.name);
      if (!destination) return false;
      const checked = fresh(context,state,input,item);
      if (path.relative(checked.row.filename,destination)==='') throw new Error('请选择新位置，保留当前文件。');
      const bytes = savedCopy(checked);
      // Never overwrite an existing file, including aliases of the source.
      await fs.writeFile(destination,bytes,{flag:'wx',mode:0o600}).catch(err=>{
        if (err.code==='EEXIST') throw new Error('同名文件已存在，请另选文件名。');
        throw err;
      });
      return true;
    }
    const bytes = savedCopy(item);
    let preview;
    try {preview=await previewBytes(data.name,bytes);}
    catch {preview={note:'此格式请另存副本后查看。'};}
    fresh(context,state,input,item);
    return {name:data.name,status:'available',size:data.size,...preview};
  }
  if (action==='forget') {
    requireVersion(item,input);
    if (!data.retained || input.keptAt!==data.keptAt) throw changed();
    db.prepare('UPDATE turn_file_evidence SET snapshot=NULL,keptAt=NULL WHERE artifactId=?').run(data.artifactId);
  } else if (action==='mark' || action==='keep') {
    requireHistory(context);
    if (data.retained || !checkDigest(input.digest) || data.deliveredAt && (action==='mark' || input.digest!==data.digest))
      throw changed();
    const bytes = await readCurrent(context,item,!data.deliveredAt);
    if (digest(bytes)!==input.digest) throw changed();
    requireHistory(context);
    fresh(context,state,input,item);
    const keep = action==='keep';
    if (keep) assertCapacity(db,data.chatId,bytes.length);
    const now = Date.now();
    // One synchronous statement after the final recheck. No asynchronous
    // operations between applying quotas and committing the exact bytes.
    db.prepare('UPDATE turn_file_evidence SET deliveredAt=?,digest=?,size=?,keptAt=?,snapshot=? WHERE artifactId=?')
      .run(data.deliveredAt || now,input.digest,bytes.length,keep ? now : null,keep ? bytes : null,data.artifactId);
  } else throw denied();
  const updated = inspect(context,state,input).data;
  context.notify?.(updated.artifactId);
  return updated;
}

module.exports = {ensureDeliveries,recordEvidence,captureEvidence,restoreEvidence,digest,
  listDeliveries,readDelivery,verifyDelivery,deliveryAction};

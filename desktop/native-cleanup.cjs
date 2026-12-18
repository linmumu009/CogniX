'use strict';

// A reversible operation on one verified, unreferenced transcript. Never accept
// paths from a window or touch an agent's database, credentials or profile.
const fs = require('node:fs');
const path = require('node:path');
const {createHmac,randomBytes} = require('node:crypto');
const {listNativeFiles} = require('./native-history-files.cjs');
const {titleFromHeader} = require('./native-history.cjs');

const suffix = '.cognix-trashed';
const limit = 500;
const changed = () => new Error('原生会话或目标位置已变化。请刷新后重新选择。');

function references(chats) {
  const ids = new Set();
  function remember(item) {
    for (const field of ['sessionId','forkSessionId','goalSessionId']) {
      const value = item[field];
      if (typeof value !== 'string') continue;
      // Qwen preview can prefix an ID with both a channel and a profile UUID.
      for (const id of value.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/gi) || [])
        ids.add(id.toLowerCase());
    }
  }
  for (const chat of chats) {
    if (chat.sealed || !Array.isArray(chat.messages))
      throw new Error('无法核实锁定聊天或不完整记录的引用，暂不清理原生会话。');
    remember(chat);
    for (const message of chat.messages) {
      if (message.status === 'pending') throw new Error('请等待正在运行的对话结束后重试。');
      remember(message);
    }
  }
  return ids;
}

// All managed roots come from bridgePaths(). CLI installation paths, HOME and
// externally configured agent homes never participate in cleanup.
function managedPaths(paths) {
  if (!path.isAbsolute(paths.providerDirectory)) throw changed();
  const root = path.resolve(paths.providerDirectory);
  if (path.basename(root) !== 'provider-sessions') throw changed();
  const base = path.dirname(root);
  if (base === path.dirname(base) || !fs.lstatSync(base,{throwIfNoEntry:false})?.isDirectory()) throw changed();
  const profiles = path.join(base,'harnesses','.profiles');
  const parent = fs.lstatSync(path.dirname(profiles),{throwIfNoEntry:false});
  const useProfiles = profiles === paths.env?.COGNIX_HARNESS_PROFILE_DIR && parent?.isDirectory();
  return {providerDirectory:root,env:useProfiles ? {COGNIX_HARNESS_PROFILE_DIR:profiles} : {}};
}

function matches(file,item,links) {
  const stat = fs.lstatSync(file);
  return stat.isFile() && stat.nlink === links && stat.dev === item.dev && stat.ino === item.ino &&
    stat.size === item.size && stat.mtimeMs === item.mtimeMs && (links > 1 || stat.ctimeMs === item.ctimeMs);
}

function moveTranscript(paths,item) {
  const {file,root,trashed} = item;
  if (![paths.providerDirectory,paths.env.COGNIX_HARNESS_PROFILE_DIR].includes(root) ||
      file.endsWith(suffix) !== trashed) throw changed();
  const relative = path.relative(root,file);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes('..')) throw changed();
  let dir = root;
  if (!fs.lstatSync(dir).isDirectory()) throw changed();
  for (const part of relative.split(path.sep).slice(0,-1)) {
    dir = path.join(dir,part);
    if (!fs.lstatSync(dir).isDirectory()) throw changed();
  }
  if (path.relative(fs.realpathSync.native(root),fs.realpathSync.native(file)) !== relative ||
      !matches(file,item,1)) throw changed();
  const target = trashed ? file.slice(0,-suffix.length) : file+suffix;
  // rename() can silently replace another file. A sibling hard link gives us
  // exclusive creation on NTFS and APFS. Unsupported volumes fail closed.
  fs.linkSync(file,target);
  try {
    if (!matches(file,item,2) || !matches(target,item,2)) throw changed();
    fs.unlinkSync(file);
  } catch (error) {
    // Only remove the link we just made if the original is still present.
    if (matches(file,item,2) && matches(target,item,2)) fs.unlinkSync(target);
    throw error;
  }
}

class NativeCleanup {
  constructor({paths,shared,busy}) {
    this.paths = paths;
    this.shared = shared;
    this.busy = busy;
    this.key = randomBytes(32);
  }

  checkIdle() {
    if (this.busy() || this.shared.leases.size || this.shared.handoffs.size)
      throw new Error('智能体或本地数据正在使用中，请稍后重试。');
  }

  async review(action,description) {
    this.checkIdle();
    const paths = managedPaths(this.paths());
    const current = await listNativeFiles(paths,{description});
    const trash = await listNativeFiles(paths,{description,trashed:true});
    // Serialize the final reference check and the move with conversation
    // saves and reservations. No await between validation and changing a file.
    return this.shared.enqueue(()=>{
      this.checkIdle();
      const used = references(this.shared.current.chats);
      if (current.truncated || trash.truncated)
        throw new Error('原生会话目录过大，暂时无法排除重复记录，已暂停清理。');
      const files = [...current.files,...trash.files.map(item=>({...item,trashed:true}))];
      const seen = new Set();
      for (const item of files) {
        const id = item.sessionId.toLowerCase();
        if (seen.has(id)) used.add(id);
        seen.add(id);
      }
      const rows = files.filter(item=>!used.has(item.sessionId.toLowerCase())).map(item=>{
        const {file,sessionId,harness,dev,ino,size,mtimeMs,ctimeMs} = item;
        const token = createHmac('sha256',this.key)
          .update(JSON.stringify([file,sessionId,harness,dev,ino,size,mtimeMs,ctimeMs])).digest('hex');
        return {...item,trashed:Boolean(item.trashed),token};
      });
      return action(rows,files.length-rows.length);
    });
  }

  list() {
    return this.review((rows,protectedCount)=>{
      // Keep the restore list reachable even when many transcripts qualify.
      const keep = Math.max(limit/2,limit-rows.filter(row=>row.trashed).length);
      const shown = rows.filter(row=>!row.trashed).slice(0,keep);
      shown.push(...rows.filter(row=>row.trashed).sort((a,b)=>b.ctimeMs-a.ctimeMs).slice(0,limit-shown.length));
      const files = shown.map(({token,harness,sessionId,title,updated,size,trashed})=>
        ({token,harness,sessionId,title,updated,size,trashed}));
      return {files,protectedCount,truncated:rows.length>files.length};
    },titleFromHeader);
  }

  apply({token,restore}) {
    return this.review(rows=>{
      const item = rows.find(row=>row.token===token && row.trashed===restore);
      if (!item) throw changed();
      try { moveTranscript(managedPaths(this.paths()),item); }
      catch { throw new Error('无法安全移动记录。请检查文件占用、目标位置或磁盘是否支持硬链接。'); }
      return true;
    });
  }
}

module.exports = {NativeCleanup};

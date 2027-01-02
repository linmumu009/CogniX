'use strict';

const fs = require('node:fs/promises');
const {createWriteStream, watch} = require('node:fs');
const {randomUUID} = require('node:crypto');
const path = require('node:path');
const {pipeline} = require('node:stream/promises');
const {previewBytes, readHandle, maxFileBytes} = require('./files.cjs');
const {ensureDeliveries,recordEvidence,digest} = require('./artifact-delivery.cjs');
const {privateFile} = require('./project-private-files.cjs');
const {workspacePath} = require('./workspace-files.cjs');
const {hasResult} = require('../renderer/turn-file-evidence.js');

const maxArtifacts = 64;
// Only ask the OS to open common document types. Scripts, shortcuts and
// unknown associations still have a text preview, reveal and Save As.
const openTypes = new Set('txt md csv tsv png jpg jpeg gif webp pdf docx xlsx pptx'.split(' '));
const archiveExtension = /\.(?:zip|7z|tar|tar\.gz|rar|gz|tgz)$/i;
const moved = '原位置找不到该文件，可能已移动或删除。';
const replaced = '文件或所在目录已被替换，无法确认原成果。';

function sourceURL(value) {
  if (typeof value !== 'string' || value.length > 8192 || /[\s\\\x00-\x1f]/.test(value)) throw new Error('网页链接无效。');
  let url;
  try { url = new URL(value); } catch { throw new Error('网页链接无效。'); }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password)
    throw new Error('仅支持 HTTP 和 HTTPS 网页来源。');
  return url.href;
}

function relativeFile(root, candidate) {
  if (typeof candidate !== 'string' || !candidate || candidate.length > 4096 ||
      /[\x00-\x1f]/.test(candidate) || /^[/\\]{2}/.test(candidate)) return null;
  const relative = path.relative(root, path.resolve(root, candidate));
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).some(part =>
    part === '..' || /[:?*<>|"\\]|[. ]$/.test(part) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return null;
  return relative;
}

function identity(stats) {
  return [stats.dev, stats.ino, stats.birthtimeNs].join('/');
}

const linkStamp = stats => [identity(stats),stats.size,stats.mtimeNs,stats.ctimeNs].join(':');

const pathKey = relative => process.platform === 'win32' ? relative.toLowerCase() : relative;

function turnResult(terminal, files) {
  if (terminal?.reason === 'emptyReply' && terminal.type === 'error' && hasResult(files.artifacts))
    return {type:'done', ...(terminal.usage && {usage:terminal.usage}), ...files};
  return {...terminal, ...files};
}

async function canonicalFile(filename) {
  const real = await fs.realpath(filename);
  if (path.relative(filename, real) !== '') throw new Error(replaced);
  const stats = await fs.stat(real, {bigint:true});
  if (!stats.isFile() || stats.nlink !== 1n) throw new Error(replaced);
  return stats;
}

function localLinks(cwd, answer) {
  const links = new Map();
  // As in the answer viewer, fenced examples, inline code and escaped
  // delimiters are literal. A plain mention of a filename is not a link.
  let fence = '';
  const inline = /\\.|(?<ticks>`+)|!?\[[^\[\]\n]{1,256}\]\((?:<(?<angle>[^<>\n]{1,2048})>|(?<url>(?:[^()\s]|\([^()\s]*\))+))\)/g;
  for (const line of answer.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    let codeTicks = 0;
    for (const match of line.matchAll(inline)) {
      if (match.groups.ticks) {
        if (!codeTicks) codeTicks = match.groups.ticks.length;
        else if (codeTicks === match.groups.ticks.length) codeTicks = 0;
        continue;
      }
      if (codeTicks) continue;
      const raw = match.groups.url || match.groups.angle;
      if (!raw || raw.length > 2048 || links.has(raw)) continue;
      let candidate;
      try { candidate = decodeURIComponent(raw); } catch { continue; }
      if (/^[a-z][a-z\d+.-]*:/i.test(candidate) && !/^[a-z]:[/\\]/i.test(candidate)) continue;
      const relative = relativeFile(cwd, candidate);
      if (relative && !privateFile(relative)) links.set(raw, relative);
      if (links.size >= 128) return links;
    }
  }
  return links;
}

// A harness can opt into a unique output directory when it has no structured
// file-change events. Only enumerate that directory, never the whole project.
class TurnOutputs {
  constructor(cwd,source) {
    this.cwd = cwd;
    this.source = source;
    this.outputDirectory = path.join(cwd, '.cognix-output', randomUUID());
    this.paths = new Set();
    this.reports = new Set();
    this.outputs = new Set();
    this.truncated = false;
    this.observed = new Map();
    this.linkStamps = new Map();
    this.answer = '';
    this.links = new Map();
    this.linkNote = '';
  }

  watch() {
    const now=Date.now();
    this.startedNs=BigInt(now)*1000000n;
    // macOS may coalesce changes from just before watch() with the first
    // event batch. Compare APFS times within that same millisecond, too.
    if (process.platform==='darwin') {
      const precise=performance.timeOrigin+performance.now();
      if (Math.trunc(precise)===now) this.startedNs+=BigInt(Math.trunc((precise-now)*1e6));
    }
    // Windows delivers subtree notifications from a single directory handle.
    // On other systems avoid any recursive watch implementation that walks
    // the project to install watchers on each subdirectory.
    try {
      this.watcher = watch(this.cwd, {persistent:false,recursive:process.platform === 'win32'}, (_event, name) => {
        const relative = relativeFile(this.cwd, name);
        if (relative) this.observed.set(pathKey(relative),relative);
        if (this.observed.size >= 4096) this.stopWatching();
      });
      this.watcher.on('error', () => this.stopWatching());
    } catch { this.stopWatching(); }
  }

  stopWatching() {
    this.watcher?.close();
    this.watcher = null;
  }

  append(text) {
    if (this.answer === null) return;
    this.answer = this.answer.length + text.length <= 1024 * 1024 ? this.answer + text : null;
  }

  async collectLinks() {
    try {
      if (this.answer === null) {
        this.linkNote = '回复过长，已跳过从正文识别文件链接。';
        return;
      }
      const links = localLinks(this.cwd, this.answer || '');
      // Freeze the interval before waiting for OS events. In a continued
      // process a later turn can already be writing in this directory.
      // On Windows the filesystem clock can be one system tick ahead
      // of Date.now() even after the handle closes. Only the estimated
      // end has this tolerance. An actual follow-up boundary is exclusive.
      const clockMarginMs = process.platform === 'win32' ? 17 : 2;
      const until = this.directoryUntil ?? BigInt(Date.now()+clockMarginMs)*1000000n;
      const unobserved = () => [...links.values()].some(relative => !this.observed.has(pathKey(relative)) && !this.paths.has(relative));
      // Snapshot the links before draining pending notifications for the
      // review. A file that appears while waiting must not join this turn.
      const drain = this.watcher && unobserved() && new Promise(resolve => setTimeout(resolve,80));
      for (const [raw,linked] of links) {
        let relative = linked;
        if (!this.paths.has(relative)) {
          const observed = this.observed.get(pathKey(relative));
          if (this.startedNs === undefined) continue;
          let stats;
          try {
            // macOS may deliver a batch after the watcher is closed, or
            // drop it. Inspect only the explicitly linked local files. A
            // matching timestamp is never evidence of who wrote the file.
            stats = observed ? await canonicalFile(path.join(this.cwd,relative)) :
              (await workspacePath(this.cwd,relative)).stats;
            // Windows also supports per-directory case sensitivity.
            if (observed && observed !== relative && identity(await canonicalFile(path.join(this.cwd,observed))) !== identity(stats)) continue;
          }
          catch { continue; }
          if (stats.mtimeNs >= until || stats.birthtimeNs >= until || stats.ctimeNs >= until) continue;
          if (stats.mtimeNs < this.startedNs && stats.birthtimeNs < this.startedNs) continue;
          if (!observed && stats.ctimeNs < this.startedNs) continue;
          relative = observed || relative;
          this.linkStamps.set(relative,linkStamp(stats));
          this.add(relative,'observed');
        }
        if (!this.links.has(relative)) this.links.set(relative, []);
        this.links.get(relative).push(raw);
      }
      if (drain) await drain;
      if (this.startedNs !== undefined && !this.watcher && unobserved())
        this.linkNote = '目录变更通知不可用或已达上限，部分链接文件可能未能登记。';
    } finally { this.stopWatching(); }
  }

  add(candidate,kind = 'reported') {
    const relative = relativeFile(this.cwd, candidate);
    if (!relative || privateFile(relative)) return;
    if (this.paths.size >= maxArtifacts && !this.paths.has(relative)) {this.truncated = true;return;}
    this.paths.add(relative);
    if (kind === 'reported') this.reports.add(relative);
    if (kind === 'directory') this.outputs.add(relative);
  }

  async collectDirectory() {
    const directories = [this.outputDirectory];
    let entriesRead = 0;
    while (directories.length && !this.truncated) {
      const directory = directories.shift();
      let real;
      try { real = await fs.realpath(directory); }
      catch (error) {
        if (['ENOENT','ENOTDIR'].includes(error.code)) continue;
        throw error;
      }
      if (path.relative(directory, real) !== '') continue;
      for await (const entry of await fs.opendir(real)) {
        if (++entriesRead > 256) { this.truncated = true; break; }
        const filename = path.join(real, entry.name);
        if (entry.isFile()) {
          if (this.directoryFrom || this.directoryUntil) {
            const stat = await fs.stat(filename,{bigint:true});
            if (this.directoryFrom && stat.mtimeNs < this.directoryFrom ||
                this.directoryUntil && stat.mtimeNs >= this.directoryUntil) continue;
          }
          this.add(filename,'directory');
        }
        if (entry.isDirectory()) directories.push(filename);
        if (this.truncated) break;
      }
    }
  }
}

class ArtifactStore {
  constructor(library) { this.library = library; }

  database() {
    const db = this.library.database();
    if (this.db !== db) {
      db.exec('CREATE TABLE IF NOT EXISTS turn_files (id TEXT PRIMARY KEY, cwd TEXT NOT NULL, relative TEXT NOT NULL, identity TEXT NOT NULL, mtime TEXT NOT NULL)');
      db.exec('CREATE TABLE IF NOT EXISTS turn_file_sites (artifact_id TEXT PRIMARY KEY REFERENCES turn_files(id), url TEXT NOT NULL)');
      ensureDeliveries(db);
      this.db = db;
    }
    return db;
  }

  async finish(turn) {
    await turn.collectLinks();
    let note = turn.linkNote;
    try { await turn.collectDirectory(); }
    catch { note = '无法完整读取本轮交付目录。'; }
    const records = new Map();
    for (const relative of turn.paths) {
      let stats;
      try { stats = await canonicalFile(path.join(turn.cwd, relative)); }
      catch { continue; }
      // A path may have been reused while checking the remaining links.
      if (turn.linkStamps.has(relative) && turn.linkStamps.get(relative)!==linkStamp(stats)) continue;
      const key = identity(stats);
      const record = records.get(key) || {relative,stats,links:[]};
      // Coalesce aliases by file identity, never by a path or by a watcher
      // shared with another run. Only this run's own file events are reports.
      record.reported ||= turn.reports.has(relative);
      record.output ||= turn.outputs.has(relative);
      record.links.push(...turn.links.get(relative) || []);
      records.set(key,record);
    }
    if (turn.truncated) note = '已达到本轮成果扫描上限，部分文件可在工作目录中查看。';
    const artifacts = [];
    if (records.size) {
      const db = this.database();
      const insert = db.prepare('INSERT INTO turn_files (id,cwd,relative,identity,mtime) VALUES (?, ?, ?, ?, ?)');
      db.exec('BEGIN');
      try {
        for (const {relative,stats,links,reported,output} of records.values()) {
          const id = randomUUID();
          insert.run(id, turn.cwd, relative, identity(stats), String(stats.mtimeNs));
          const evidence = recordEvidence(db,id,turn.source,{reported,output,linked:Boolean(links.length)}) ||
            (!reported && !output && links.length ? 'reference' : undefined);
          artifacts.push({id, name:path.basename(relative), path:relative.split(path.sep).join('/'),
            ...(links.length && {links}),...(evidence && {evidence})});
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    return {artifacts, artifactNote:note};
  }

  lookup(id) {
    const row = typeof id === 'string' && this.database().prepare('SELECT * FROM turn_files WHERE id = ?').get(id);
    if (!row || relativeFile(row.cwd, row.relative) !== row.relative) throw new Error('本机找不到该轮成果记录。');
    return {...row, filename:path.join(row.cwd,row.relative), name:path.basename(row.relative)};
  }

  // Remove metadata only after a conversation save commits. Files awaiting
  // their first renderer save are absent from both committed reference sets.
  retainConversationFiles(snapshot, startup = false) {
    if (startup && this.savedIds) return;
    const retained = new Set(), owners = new Set();
    const owner = (id,chatId,replyId) => JSON.stringify([id,chatId,replyId]);
    for (const chat of snapshot?.chats || []) {
      for (const message of chat?.messages || []) {
        if (!Array.isArray(message?.artifacts)) continue;
        for (const file of message.artifacts) if (typeof file?.id === 'string') {
          retained.add(file.id);
          owners.add(owner(file.id,chat.id,message.id));
        }
      }
    }
    const previous = startup ? this.database().prepare('SELECT id FROM turn_files').all().map(row=>row.id) : this.savedIds || [];
    const removed = Array.from(previous).filter(id=>!retained.has(id));
    // A legacy branch can still refer to the ordinary file after the original
    // reply disappears. Retire the private version only for that exact reply.
    // Never scan uncommitted in-flight rows outside the initial recovery pass.
    const previousOwners = startup ? this.database().prepare('SELECT artifactId,chatId,replyId FROM turn_file_evidence')
      .all().map(row=>owner(row.artifactId,row.chatId,row.replyId)) : this.savedOwners || [];
    const dropped = [];
    for (const key of previousOwners) if (!owners.has(key)) {
      const ref = JSON.parse(key);
      if (retained.has(ref[0])) dropped.push(ref);
    }
    if (removed.length || dropped.length) {
      const db = this.database();
      db.exec('BEGIN');
      try {
        const removeOwner = db.prepare('DELETE FROM turn_file_evidence WHERE artifactId=? AND chatId=? AND replyId=?');
        for (const ref of dropped) removeOwner.run(...ref);
        const removeSite = db.prepare('DELETE FROM turn_file_sites WHERE artifact_id = ?');
        const removeFile = db.prepare('DELETE FROM turn_files WHERE id = ?');
        for (const id of removed) { removeSite.run(id); removeFile.run(id); }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
    this.savedIds = retained;
    this.savedOwners = owners;
  }

  siteAddress(id, value) {
    const row = this.lookup(id);
    if (!/\.html?$/i.test(row.name)) throw new Error('只有 HTML 成果可以登记站点网址。');
    const db = this.database();
    if (value === undefined) return db.prepare('SELECT url FROM turn_file_sites WHERE artifact_id = ?').get(id)?.url || '';
    if (value === '') {
      db.prepare('DELETE FROM turn_file_sites WHERE artifact_id = ?').run(id);
      return '';
    }
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) throw new Error('请输入完整的 HTTP 或 HTTPS 网站地址。');
    const url = sourceURL(value);
    db.prepare('INSERT INTO turn_file_sites VALUES (?, ?) ON CONFLICT(artifact_id) DO UPDATE SET url = excluded.url').run(id,url);
    return url;
  }

  async check(row) {
    if (row.identity === 'portable') return {status:'missing',note:'备份保留了成果记录和评论。原工作目录中的文件需单独迁移。'};
    let stats;
    try { stats = await canonicalFile(row.filename); }
    catch (error) {
      if (['ENOENT','ENOTDIR'].includes(error.code)) return {status:'missing',note:moved};
      return {status:'unavailable',note:error.code ? '无法访问该文件，请检查读取权限。' : replaced};
    }
    if (identity(stats) !== row.identity) return {status:'unavailable',note:replaced};
    const changed = String(stats.mtimeNs) !== row.mtime;
    return {status:'available', size:Number(stats.size), canOpen:openTypes.has(path.extname(row.name).slice(1).toLowerCase()),
      changed, note:changed ? '文件已有修改，显示当前磁盘内容。' : ''};
  }

  async openHandle(row) {
    const handle = await fs.open(row.filename, 'r');
    try {
      const stats = await handle.stat({bigint:true});
      if (stats.nlink !== 1n || identity(stats) !== row.identity) throw new Error(replaced);
      return handle;
    } catch (error) { await handle.close(); throw error; }
  }

  async preview(id,options) { return this.previewFile(this.lookup(id),options); }

  async previewFile(row,options) {
    const result = {name:row.name, path:row.filename, ...await this.check(row)};
    if (result.status !== 'available') return result;
    if (result.size > maxFileBytes) return {...result,note:result.note + '文件超过 8 MiB，无法在应用内预览。'};
    let handle;
    try {
      handle = await this.openHandle(row);
      const bytes = await readHandle(handle,maxFileBytes);
      // Pin the exact bytes that were previewed. A later confirmation must
      // read and compare them again, even if the filesystem timestamp matches.
      if (row.id && options?.rich !== false) result.digest = digest(bytes);
      if (!archiveExtension.test(row.name)) Object.assign(result,await previewBytes(row.name,bytes,options));
    } catch (error) {
      Object.assign(result, await this.check(row));
      if (result.status === 'available') result.note += '无法预览：' + error.message;
    } finally { await handle?.close(); }
    return result;
  }

  // Copy original UTF-8 bytes, never the extracted text of a binary document.
  async text(row,status) {
    if (status.status !== 'available' || status.size > maxFileBytes ||
        /\.(?:pdf|docx|pptx|xlsx|png|jpe?g|gif|webp)$/i.test(row.name) || archiveExtension.test(row.name))
      throw new Error('仅可复制不超过 8 MiB 的 UTF-8 文本。');
    const handle = await this.openHandle(row);
    try {
      const bytes = await readHandle(handle,maxFileBytes);
      if (bytes.includes(0)) throw new Error('无法复制二进制文件内容。');
      return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    } finally { await handle.close(); }
  }

  async act(id, action, host) {
    const resolve = () => host.resolve ? host.resolve(id) : this.lookup(id);
    const row = await resolve();
    const status = await this.check(row);
    if (status.status !== 'available') throw new Error(status.note);
    if (action === 'reveal') host.reveal(row.filename);
    else if (action === 'copyPath') host.copy(row.filename);
    else if (action === 'copyText') host.copy(await this.text(row,status));
    else if (action === 'editor') await host.editor(row.filename);
    else if (action === 'open') {
      if (!status.canOpen) throw new Error('此格式请在资源管理器中选择打开方式。');
      const error = await host.open(row.filename);
      if (error) throw new Error(error);
    } else if (action === 'saveAs') {
      const destination = await host.chooseDestination(row.name);
      if (!destination) return false;
      const commit = host.commit || (operation=>operation());
      return commit(async () => {
        const current = await resolve(), latest = await this.check(current);
        if (latest.status !== 'available') throw new Error(latest.note);
        if (path.relative(current.filename,destination) === '') return true;
        const handle = await this.openHandle(current);
        const temporary = path.join(path.dirname(destination), '.cognix-' + randomUUID() + '.tmp');
        try {
          await pipeline(handle.createReadStream(),createWriteStream(temporary,{flags:'wx',mode:0o600}));
          await fs.rename(temporary,destination);
          return true;
        } finally {
          await handle.close();
          await fs.rm(temporary,{force:true});
        }
      });
    } else throw new Error('未知的成果操作。');
    return true;
  }
}

module.exports = {ArtifactStore, TurnOutputs, sourceURL, turnResult, relativeFile, identity};

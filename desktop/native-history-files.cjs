'use strict';

// Read only CogniX-managed transcript locations. Do not walk CLI home directories,
// arbitrary JSONL files, tool payloads, subagents or the user's system installs.
const fs = require('node:fs/promises');
const {constants} = require('node:fs');
const path = require('node:path');

const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const isUuid = new RegExp('^'+uuid+'$','i');
const transcript = new RegExp('^('+uuid+')\\.jsonl$','i');
const rollout = new RegExp('^rollout-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d-('+uuid+')\\.jsonl$','i');
const step = new RegExp('^\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d-\\d{3}Z_('+uuid+')\\.jsonl$','i');
const gemini = /^session-\d{4}-\d\d-\d\dT\d\d-\d\d-([a-f0-9]{8})\.jsonl$/i;
const previewBytes = 64 * 1024;
const maxReadBytes = 32 * 1024 * 1024;
const changed = () => new Error('原生会话已变化或不可用，请刷新列表。');

function matchesHeader(format,id,first) {
  switch (format) {
    case 'codex':
      return first?.type === 'session_meta' && first.payload?.id === id &&
        !first.payload.source?.subagent && !first.payload.agent_role;
    case 'stepcode':
      return first?.type === 'session' && first.id === id && first.version === 3;
    case 'gemini':
      return first?.sessionId === id && first.kind === 'main';
    case 'qwen':
      return first?.sessionId === id && !first.isSidechain && (first.type === 'system' ||
        first.type === 'user' && first.message?.role === 'user' && Array.isArray(first.message.parts));
    case 'qwen-preview':
    case 'claude':
      if (first?.sessionId !== id || first.isSidechain) return false;
      if (['user','assistant'].includes(first.type)) return first.message?.role === first.type;
      return format === 'qwen-preview' ? first.type === 'active-leaf' :
        ['mode','atis-latch','api-request-route','queue-operation'].includes(first.type);
    default: return false;
  }
}

function sameFile(a,b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs &&
    b.isFile() && b.nlink === 1;
}

async function managedRoot(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.resolve(root) !== root) return false;
  if (!['provider-sessions','.profiles'].includes(path.basename(root))) return false;
  let current = root;
  const levels = path.basename(root) === '.profiles' ? 3 : 2;
  for (let i=0;i<levels;i++) {
    if (!await fs.lstat(current).then(s=>s.isDirectory(),()=>false)) return false;
    current = path.dirname(current);
  }
  return true;
}

async function openTranscript(root,file,previous) {
  const relative = path.relative(root,file);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes('..') || !await managedRoot(root)) throw changed();
  const real = await fs.realpath(root);
  // Check every directory again after listing, including any junction replaced
  // while the preview was open. On macOS a system ancestor of root can be /var.
  for (let folder=path.dirname(file);;folder=path.dirname(folder)) {
    if (!(await fs.lstat(folder)).isDirectory()) throw changed();
    if (folder === root) break;
  }
  const before = await fs.lstat(file);
  if (!before.isFile() || before.nlink !== 1 || !before.size || previous && !sameFile(previous,before)) throw changed();
  const handle = await fs.open(file,constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    if (!sameFile(before,stat) || path.relative(real,await fs.realpath(file)) !== relative) throw changed();
    const buffer = Buffer.alloc(Math.min(stat.size,previous ? maxReadBytes : previewBytes));
    const {bytesRead} = await handle.read(buffer,0,buffer.length,0);
    if (bytesRead !== buffer.length || !sameFile(stat,await handle.stat())) throw changed();
    return {stat,buffer};
  } finally { await handle.close(); }
}

async function listNativeFiles(paths,{description,trashed=false}={}) {
  const files = [];
  let truncated = false, entries = 0, candidates = 0;
  const full = () => entries >= 50000 || candidates >= 4096;
  async function children(folder,visit) {
    let dir;
    try {
      if (!(await fs.lstat(folder)).isDirectory()) return;
      dir = await fs.opendir(folder);
    } catch { return; }
    try {
      for await (const entry of dir) {
        if (full()) { truncated = true; break; }
        ++entries;
        if (!entry.isDirectory() && !entry.isFile()) continue;
        await visit(path.join(folder,entry.name),entry);
      }
    } catch { truncated = true; }
  }
  async function inspect(root,file,format,pattern) {
    const basename = path.basename(file), suffix = '.cognix-trashed';
    if (trashed !== basename.endsWith(suffix)) return;
    const match = pattern.exec(trashed ? basename.slice(0,-suffix.length) : basename);
    if (!match) return;
    ++candidates;
    try {
      const {stat,buffer} = await openTranscript(root,file);
      const header = buffer.toString('utf8').replace(/^\uFEFF/,'');
      const first = JSON.parse(header.split('\n',1)[0]);
      const sessionId = format === 'gemini' ? first?.sessionId : match[1];
      if (typeof sessionId !== 'string' || !isUuid.test(sessionId) || !sessionId.startsWith(match[1]) ||
          !matchesHeader(format,sessionId,first)) return;
      const harness = format === 'qwen-preview' ? 'qwen' : format;
      const {dev,ino,size,mtimeMs,ctimeMs} = stat;
      const item = {root,file,harness,format,sessionId,dev,ino,size,mtimeMs,ctimeMs,updated:Math.trunc(mtimeMs)};
      if (description) item.title = description(item,header);
      files.push(item);
    } catch {
      // Unknown or changing files are never targets for either import or cleanup.
    }
  }
  async function projects(root,profile,format) {
    await children(path.join(profile,'projects'),async (folder,entry)=>{
      if (!entry.isDirectory()) return;
      await children(folder,async (file,item)=>{
        if (item.isFile()) await inspect(root,file,format,transcript);
        if (item.isDirectory() && item.name === 'chats' && format === 'claude')
          await children(file,(chat,e)=>e.isFile() && inspect(root,chat,'qwen',transcript));
      });
    });
  }
  async function sessions(root,folder,depth=0) {
    await children(folder,async (file,item)=>{
      if (item.isFile()) {
        if (!depth || depth === 3) await inspect(root,file,depth ? 'codex' : 'stepcode',depth ? rollout : step);
      } else if (depth < 3 && (depth ? /^\d\d$/ : /^\d{4}$/).test(item.name)) {
        await sessions(root,file,depth+1);
      }
    });
  }
  const root = paths.providerDirectory;
  if (typeof root !== 'string' || !path.isAbsolute(root) || path.basename(root) !== 'provider-sessions')
    return {files,truncated};
  if (await managedRoot(root)) await children(root,async (profile,e)=>{
    if (!e.isDirectory() || !/^[a-f0-9]{64}$/.test(e.name)) return;
    await sessions(root,path.join(profile,'sessions'));
    await projects(root,profile,'claude');
    await children(path.join(profile,'preview'),(folder,item)=>
      item.isDirectory() && isUuid.test(item.name) && projects(root,folder,'qwen-preview'));
    const home = path.join(profile,'.gemini');
    if (await fs.lstat(home).then(s=>s.isDirectory(),()=>false))
      await children(path.join(home,'tmp'),(folder,item)=>item.isDirectory() &&
        children(path.join(folder,'chats'),(file,child)=>child.isFile() && inspect(root,file,'gemini',gemini)));
  });
  const profiles = paths.env?.COGNIX_HARNESS_PROFILE_DIR;
  if (profiles === path.join(path.dirname(root),'harnesses','.profiles') && await managedRoot(profiles)) {
    await children(profiles,(profile,item)=>{
      if (item.isDirectory() && ['claude','qwen-native'].includes(item.name))
        return projects(profiles,profile,item.name === 'claude' ? 'claude' : 'qwen-preview');
    });
  }
  files.sort((a,b)=>b.updated-a.updated);
  return {files,truncated};
}

async function readNativeFile(item) {
  if (item.size > maxReadBytes) throw new Error('此原生记录超过 32 MiB，请在原 CLI 中查看。');
  try {
    const {buffer} = await openTranscript(item.root,item.file,item);
    const text = new TextDecoder('utf-8',{fatal:true}).decode(buffer);
    if (!matchesHeader(item.format,item.sessionId,JSON.parse(text.split('\n',1)[0]))) throw changed();
    return text;
  } catch { throw changed(); }
}

module.exports = {listNativeFiles,readNativeFile};

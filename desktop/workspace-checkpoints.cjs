'use strict';

// A review patch is display text (it can be truncated, normalized or masked).
// Only byte snapshots made before the CLI starts can be used as a preimage.
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const {createHash}=require('node:crypto');
const os=require('node:os');
const path=require('node:path');
const {privateFile}=require('./project-private-files.cjs');
const {identity,relativeFile}=require('./artifacts.cjs');
const {readHandle}=require('./files.cjs');
const {workspacePath}=require('./workspace-files.cjs');
const {directoryKey}=require('./project-thread-workspaces.cjs');

const MAX_FILE=2*1024**2, MAX_TOTAL=8*1024**2;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const key=name=>name.normalize('NFC').toLowerCase();
const parent=name=>path.posix.dirname(name)==='.' ? '' : path.posix.dirname(name);
const canonical=(cwd,name)=>relativeFile(cwd,name)?.split(path.sep).join('/');
const skip=/^(?:\.|node_modules$|__pycache__$|venv$|target$|dist$|out$|build$|vendor$|coverage$)/i;
const eligible=name=>!privateFile(name) && name.split('/').every(part=>!skip.test(part)) &&
  !/\.(?:exe|dll|dylib|so|bin|asar|msi|dmg|pkg|bat|cmd|ps1|com|sh|scr|jar|sys|reg|zip|tar|gz|7z|db|sqlite3?|log|bak)$/i.test(name);
const fingerprint=s=>[identity(s),s.size,s.mtimeNs,s.ctimeNs,s.mode,s.uid,s.gid].join(':');
const missing=error=>error.code==='ENOENT';
async function location(cwd,name) {
  if (!name || !eligible(name) || canonical(cwd,name)!==name || name.includes('\\')) throw Error('scope');
  const dir=await workspacePath(cwd,parent(name),'directory');
  return identity(dir.stats);
}
async function capture(cwd,name) {
  const folder=await location(cwd,name);
  let entry;
  try {entry=await workspacePath(cwd,name);}
  catch(error) {
    if (missing(error) && folder===await location(cwd,name)) return {folder,absent:true};
    throw error;
  }
  const {filename,stats}=entry;
  if (stats.size>MAX_FILE || (stats.mode & 0o7000n)!==0n || !(stats.mode & 0o200n) || !stats.ino) throw Error('size');
  const handle=await fs.open(filename,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stamp=fingerprint(stats);
    if (fingerprint(await handle.stat({bigint:true}))!==stamp || path.relative(filename,await fs.realpath(filename))) throw Error('changed');
    const bytes=await readHandle(handle,MAX_FILE);
    if (bytes.length!==Number(stats.size) || stamp!==fingerprint(await handle.stat({bigint:true})) ||
        stamp!==fingerprint((await workspacePath(cwd,name)).stats) || folder!==await location(cwd,name)) throw Error('changed');
    return {folder,stamp,id:identity(stats),digest:hash(bytes),mode:Number(stats.mode & 0o777n),bytes};
  } finally {await handle.close();}
}
const same=(a,b)=>Boolean(a && b && a.folder===b.folder && (a.absent ? b.absent : a.stamp===b.stamp && a.digest===b.digest));
function index(state,name) {
  const row=state.rows.get(name);
  return row && !['.','?'].includes(row.xy?.[0]) ? [row.xy[0],row.index].join(':') : '';
}
const repository=state=>JSON.stringify([state.root,state.prefix,state.head,state.branch]);
function allowed(bytes,name) {
  if (/\.(?:docx|xlsx|pptx|pdf|png|jpeg|jpg|webp|gif)$/i.test(name)) return true;
  if (bytes.includes(0)) return false;
  try {
    const text=new TextDecoder('utf8',{fatal:true}).decode(bytes);
    return !/-----BEGIN [\w ]*PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|password|client[_-]?secret)["']?\s*[:=]\s*["']?\S{8}/i.test(text);
  } catch {return false;}
}

// Scan only the explicitly selected project, not an unscoped chat's default
// cwd. Oversized, hidden, ignored, unknown and unvisited entries never count
// as absent. The inventory is ephemeral; keep bytes only for proven writes.
async function baseline(cwd,before,git) {
  if (!path.relative(cwd,path.parse(cwd).root) || !path.relative(cwd,os.homedir()) ||
      before.limited || before.note) throw Error('scope');
  const root=await directoryKey(cwd);
  let listed;
  if (before.root) {
    const output=await git(cwd,['ls-files','--cached','--others','--exclude-standard','-z','--','.'],4*1024**2);
    listed=new Set(output.toString().split('\0'));
  }
  const files=new Map(),entries=new Set(),folders=new Map(),queue=[''];
  let bytes=0,count=0,scanned=0;
  const end=Date.now()+650;
  while (queue.length && folders.size<64 && scanned<1024 && count<256 && Date.now()<end) {
    const folder=queue.shift();
    const dir=await workspacePath(cwd,folder,'directory').catch(()=>null);
    if (!dir || !dir.stats.ino) continue;
    const batch=[];
    let complete=true;
    try {
      const handle=await fs.opendir(dir.filename);
      for await (const item of handle) {
        if (++scanned>1024 || Date.now()>=end) {complete=false;break;}
        const name=folder ? folder+'/'+item.name : item.name;
        entries.add(key(name));
        if (!eligible(name) || name.includes('\\') || canonical(cwd,name)!==name) continue;
        if (item.isDirectory()) {
          if (name.split('/').length<=6) queue.push(name);
        } else if (item.isFile() && (!listed || listed.has(name))) batch.push(name);
      }
      if (complete && identity((await workspacePath(cwd,folder,'directory')).stats)===identity(dir.stats))
        folders.set(folder,identity(dir.stats));
    } catch {continue;}
    for (let i=0;i<batch.length && count<256 && bytes<MAX_TOTAL && Date.now()<end;i+=6) {
      const names=batch.slice(i,i+Math.min(6,256-count));
      count+=names.length;
      const results=await Promise.all(names.map(name=>capture(cwd,name).catch(()=>null)));
      for (const [n,file] of results.entries()) {
        const name=names[n];
        if (!file?.bytes || bytes+file.bytes.length>MAX_TOTAL || !allowed(file.bytes,name)) continue;
        bytes+=file.bytes.length;
        files.set(name,file);
      }
    }
  }
  if (root!==await directoryKey(cwd)) throw Error('scope');
  return {root,entries,folders,files,pending:new Map(),post:new Map()};
}
// Checkpoint bytes are required only for the preimage. Never retain a second
// copy of every result while waiting for a long-running agent to finish.
async function stamp(cwd,name) {
  try {
    const {bytes,...result}=await capture(cwd,name);
    return result;
  } catch {return null;}
}
function beforeWrite(turn,name) {
  const cache=turn?.checkpoints;
  if (!cache || !name || !eligible(name) || cache.pending.size>=64 ||
      cache.pending.has(name) || cache.post.has(name)) return;
  cache.pending.set(name,stamp(turn.cwd,name));
}
function report(turn,event,name) {
  const cache=turn.checkpoints;
  if (!cache) return;
  if (!name || !eligible(name) || event.moveTo || cache.post.size>=64 ||
      ![undefined,'write','add','update','delete'].includes(event.operation)) {
    cache.uncertain=true;
    return;
  }
  // Freeze evidence as soon as the tool reports completion. A later user save
  // before the assistant finishes must not become the expected postimage.
  const previous=cache.post.get(name);
  cache.post.set(name,{first:previous?.first || event.operation,last:event.operation,
    native:event.nativeCheckpoint===true,after:stamp(turn.cwd,name)});
}
const shellName=/^(?:bash|powershell|pwsh|shell|terminal|command|execute|run_shell_command|shell_command|execute_command|run_command|exec_command|command_?execution|执行命令|终端命令)$/i;
function shellStep(event) {
  return event.type==='step' && (event.runsCommand===true || shellName.test(event.kind) || shellName.test(event.title));
}
async function record(turn,after,outcome) {
  const {before,cwd,body,checkpoints:cache}=turn;
  if (!body.files.length) return;
  if (!cache || body.limited || turn.overlap || cache.uncertain || after.limited || after.note ||
      outcome!=='done' || repository(before)!==repository(after) || cache.root!==await directoryKey(cwd))
    return;
  const ready=[],blocked=[];
  const names=new Set();
  for (const row of body.files) {
    const name=row.path,write=cache.post.get(name);
    const deny=reason=>blocked.push({path:name,reason});
    if (!row.reported || !write || (turn.route.harness==='zcode' && (!write.native || !turn.session))) {deny('unverified');continue;}
    if (names.has(key(name)) || row.indexChanged || index(before,name)!==index(after,name) ||
        [before,after].some(state=>state.rows.get(name)?.xy?.includes('U'))) {deny('index');continue;}
    names.add(key(name));
    const current=await write.after;
    if (!current || !same(current,await capture(cwd,name).catch(()=>null))) {deny('changed');continue;}
    const original=cache.files.get(name);
    const pending=await cache.pending.get(name);
    if (cache.pending.has(name) && (!pending || (original ? !same(original,pending) : !pending.absent))) {
      deny('changed');continue;
    }
    const created=write.first==='add' || pending?.absent && pending.folder===current.folder && write.first==='write';
    if (!original && ((after.root && !after.rows.has(name)) || cache.entries.has(key(name)) || !cache.folders.has(parent(name)) ||
        cache.folders.get(parent(name))!==current.folder || !created)) {deny('missing');continue;}
    if (original && (original.folder!==current.folder || write.first==='add') ||
        Boolean(current.absent)!==(write.last==='delete') || !original && current.absent ||
        original && !current.absent && original.mode!==current.mode) {deny('unverified');continue;}
    if (original && original.digest===current.digest) {deny('unchanged');continue;}
    ready.push({path:name,post:current,action:!original ? 'remove' : current.absent ? 'recreate' : 'restore',
      index:index(after,name),...(original && {data:original.bytes.toString('base64'),digest:original.digest,mode:original.mode})});
  }
  if (turn.overlap || cache.post.size>body.files.length) return;
  return {root:cache.root,repository:repository(after),route:turn.route,replyId:turn.replyId,
    shell:Boolean(turn.shell),ready,blocked};
}
module.exports={baseline,beforeWrite,report,record,capture,location,same,index,repository,hash,canonical,eligible,shellStep,MAX_FILE,MAX_TOTAL};

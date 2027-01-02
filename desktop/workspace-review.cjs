'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {structuredPatch} = require('diff');
const {relativeFile,identity} = require('./artifacts.cjs');
const {installedProgram} = require('./workspace-git.cjs');
const {workspacePath} = require('./workspace-files.cjs');
const checkpoints = require('./workspace-checkpoints.cjs');
const {WorkspaceRewind,route} = require('./workspace-rewind.cjs');

const exec = promisify(execFile);
const maxFiles = 64, maxFileBytes = 128 * 1024, maxPatch = 64000;
const privatePath = /(?:^|\/)(?:\.env(?:\..*)?|id_(?:rsa|ed25519)|[^/]*\.(?:pem|pfx|key))$/i;
const excluded = /(?:^|\/)(?:\.git|node_modules|\.venv|\.cognix-output)(?:\/|$)/i;
function relative(cwd,value) {
  if (typeof value !== 'string' || !value) return;
  const name = path.relative(cwd,path.resolve(cwd,value));
  return relativeFile(cwd,name)?.split(path.sep).join('/');
}
function inside(parent,child) {
  const part = path.relative(parent,child);
  return !path.isAbsolute(part) && part !== '..' && !part.startsWith('..'+path.sep);
}
async function git(cwd,args,limit = 1024*1024) {
  const env = {...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'};
  for (const key of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_OBJECT_DIRECTORY','GIT_NAMESPACE','GIT_PREFIX']) delete env[key];
  const {stdout} = await exec(await installedProgram('git'),['--literal-pathspecs','-c','core.fsmonitor=false','-C',cwd,...args],
    {cwd:__dirname,env,windowsHide:true,timeout:4000,maxBuffer:limit,encoding:'buffer'});
  return stdout;
}
function decode(bytes) {
  if (bytes.length > maxFileBytes || bytes.includes(0)) return undefined;
  try {return new TextDecoder('utf-8',{fatal:true}).decode(bytes).replaceAll('\r\n','\n');}
  catch {return undefined;}
}
// null means absent, undefined means present but unavailable for a text diff.
async function workingText(cwd,name) {
  if (privatePath.test(name)) return undefined;
  let file;
  try {
    const {filename,stats:initial} = await workspacePath(cwd,name);
    if (initial.size > maxFileBytes) return undefined;
    file = await fs.open(filename,'r');
    const stat = await file.stat({bigint:true});
    if (!stat.isFile() || stat.nlink !== 1n || stat.ino !== initial.ino || stat.dev !== initial.dev ||
        stat.birthtimeNs !== initial.birthtimeNs || path.relative(filename,await fs.realpath(filename))) return undefined;
    const bytes = Buffer.alloc(maxFileBytes+1);
    const {bytesRead} = await file.read(bytes);
    return decode(bytes.subarray(0,bytesRead));
  } catch (err) {return err.code === 'ENOENT' ? null : undefined;}
  finally {if (file) await file.close();}
}
async function gitState(cwd) {
  let root;
  try {root = (await git(cwd,['rev-parse','--show-toplevel'])).toString().trimEnd();}
  catch (error) {
    const unavailable=error.code === 'ENOENT' || error.message.includes('找不到程序');
    // An ordinary documents folder does not require Git. Without Git never
    // assume a repo, worktree, or folder under an unreadable ancestor is safe.
    if (unavailable) {
      for (let dir=cwd; ;dir=path.dirname(dir)) {
        try {await fs.lstat(path.join(dir,'.git'));break;}
        catch (e) {if (e.code!=='ENOENT') break;}
        if (dir===path.dirname(dir)) return {rows:new Map(),note:''};
      }
    }
    return {rows:new Map(),note:unavailable ? '本机未找到 Git。' :
      String(error.stderr).includes('not a git repository') ? '' : 'Git 状态不可读。'};
  }
  const prefix = path.relative(root,cwd).split(path.sep).join('/');
  const state = {root,prefix,rows:new Map()};
  try {
    state.head = (await git(cwd,['rev-parse','--verify','HEAD'])).toString().trim();
  } catch {state.head = null;}
  try {
    const raw = await git(root,['status','--porcelain=v2','--branch','-z','--no-renames','--ignore-submodules=all','--untracked-files=all','--',prefix || '.']);
    for (const record of raw.toString('utf8').split('\0')) {
      if (!record) continue;
      if (record.startsWith('# branch.head ')) {state.branch=record.slice(14);continue;}
      // With rename detection off there is exactly one NUL-terminated path.
      const fields = record.split(' '), type = fields[0];
      const at = type === '?' ? 1 : type === '1' ? 8 : type === 'u' ? 10 : -1;
      if (at < 0) continue;
      const name = relative(cwd,path.join(root,fields.slice(at).join(' ')));
      if (!name || excluded.test(name)) continue;
      if (state.rows.size >= 256) {state.limited = true;break;}
      state.rows.set(name,{path:name,xy:type === '?' ? '??' : fields[1],index:type === '1' ? fields[7] : ''});
    }
  } catch {state.limited = true;state.note = '无法完整读取 Git 状态。';}
  return state;
}
async function atHead(state,name) {
  if (!state.root || state.limited || privatePath.test(name)) return undefined;
  if (!state.head) return undefined;
  const key = [state.prefix,name].filter(Boolean).join('/');
  try {
    const entry = (await git(state.root,['ls-tree','-z',state.head,'--',key])).toString('utf8');
    // A path missing from HEAD might already have existed as an ignored
    // file. A watcher alone cannot reconstruct its original contents.
    if (!entry) return undefined;
    const oid = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(entry)?.[1];
    return oid ? decode(await git(state.root,['cat-file','blob',oid],maxFileBytes+1)) : undefined;
  } catch {return undefined;}
}
function makeDiff(oldText,newText) {
  if (oldText === undefined || newText === undefined) return null;
  const patch = structuredPatch('before','after',oldText ?? '',newText ?? '','','',{context:2,timeout:100});
  if (!patch) return null;
  const body = patch.hunks.map(hunk => ['@@ -'+hunk.oldStart+','+hunk.oldLines+' +'+hunk.newStart+','+hunk.newLines+' @@',...hunk.lines].join('\n')).join('\n');
  return body.length <= maxPatch ? body : null;
}

class WorkspaceReviews {
  constructor(library) {
    this.db = library.database();
    this.active = new Map();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workspace_reviews (
        id TEXT PRIMARY KEY,chat TEXT NOT NULL,cwd TEXT NOT NULL,started INTEGER NOT NULL,
        harness TEXT NOT NULL,outcome TEXT NOT NULL,body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS workspace_review_chat ON workspace_reviews(chat,started);
      CREATE TABLE IF NOT EXISTS workspace_review_notes (
        run TEXT NOT NULL REFERENCES workspace_reviews(id) ON DELETE CASCADE,
        path TEXT NOT NULL,section INTEGER NOT NULL,position INTEGER NOT NULL,text TEXT NOT NULL,
        PRIMARY KEY(run,path,section,position)
      );
      UPDATE workspace_reviews SET outcome='interrupted' WHERE outcome='running';`);
    this.rewind=new WorkspaceRewind(this.db,gitState);
  }
  async begin(cwd,{runId,chatId,harness},context) {
    const turn = {id:runId,cwd,reports:new Map(),patchBytes:0,overlap:false};
    for (const peer of this.active.values()) if (inside(peer.cwd,cwd) || inside(cwd,peer.cwd)) {
      turn.overlap = peer.overlap = true;
    }
    this.active.set(runId,turn);
    try {
      const before = turn.before = await gitState(cwd);
      if (context?.enabled && context.replyId && context.chat?.projectId && context.chat.id===chatId &&
          context.chat.harness===harness && !context.chat.sealed && !context.chat.historyOnly && !turn.overlap) {
        turn.route=route(context.chat);
        turn.replyId=context.replyId;
        turn.generation=this.rewind.generation;
        turn.checkpoints=await checkpoints.baseline(cwd,before,git).catch(()=>null);
      }
      const prior = [...before.rows.values()];
      turn.texts = new Map();
      // Read dirty worktree contents before the harness starts. Clean tracked
      // files can be reconstructed later from the original commit's blobs.
      for (const {path:name} of prior.slice(0,maxFiles)) turn.texts.set(name,await workingText(cwd,name));
      turn.body = {prior:prior.map(({path,xy}) => ({path,xy})),files:[],repository:Boolean(before.root),
        limited:Boolean(before.limited || prior.length>maxFiles),note:before.note || ''};
      this.db.prepare('INSERT INTO workspace_reviews VALUES (?,?,?,?,?,?,?)')
        .run(runId,chatId,cwd,Date.now(),harness,'running',JSON.stringify(turn.body));
      return turn;
    } catch (error) {this.active.delete(runId);throw error;}
  }
  beforeWrite(turn,filename) {
    if (turn?.checkpoints) checkpoints.beforeWrite(turn,relative(turn.cwd,filename));
  }
  report(turn,event) {
    const name = relative(turn.cwd,event.path);
    checkpoints.report(turn,event,name);
    if (!name || excluded.test(name)) return;
    if (turn.reports.size >= maxFiles && !turn.reports.has(name)) {turn.body.limited=true;return;}
    const patches = turn.reports.get(name) || [];
    let patch = !privatePath.test(name) && typeof event.patch === 'string' && event.patch.length <= maxPatch ? event.patch : '';
    if (turn.patchBytes + patch.length > 512*1024) {patch='';turn.body.limited=true;}
    if (patches.length < 12) {
      patches.push({kind:event.operation || 'write',patch});turn.patchBytes += patch.length;
    }
    else turn.body.limited = true;
    turn.reports.set(name,patches);
  }
  observe(turn,event) {
    if (!turn?.checkpoints) return;
    if (checkpoints.shellStep(event)) turn.shell=true;
    if (event.type==='session' && turn.route.harness==='zcode' && event.sessionId) {
      const id=checkpoints.hash(event.sessionId);
      if (turn.session && turn.session!==id) turn.checkpoints.uncertain=true;
      turn.session=id;
    }
  }
  running(cwd) {
    return [...this.active.values()].some(turn=>inside(turn.cwd,cwd) || inside(cwd,turn.cwd));
  }
  overlaps(cwd,other) {
    return Boolean(other && (inside(other,cwd) || inside(cwd,other)));
  }
  async finish(turn,observed,outcome) {
    if (!turn) return;
    const {before,body,cwd} = turn;
    try {
      const after = await gitState(cwd);
      body.limited ||= Boolean(after.limited);
      const watched = new Set([...observed].map(name=>relative(cwd,name)).filter(name=>name && !excluded.test(name)));
      const candidates = [...new Set([...turn.reports.keys(),...after.rows.keys(),...before.rows.keys(),...watched])];
      body.limited ||= candidates.length > maxFiles;
      let budget = 512*1024;
      for (const name of candidates.slice(0,maxFiles)) {
        const reported = turn.reports.get(name) || [];
        const prior = before.rows.get(name), current = after.rows.get(name);
        const old = prior ? turn.texts.get(name) : await atHead(before,name);
        const next = old !== undefined ? await workingText(cwd,name) : undefined;
        const sameIndex = prior && current ? prior.index === current.index && prior.xy[0] === current.xy[0] :
          !(prior || current) || ['.','?'].includes((prior || current).xy[0]);
        if (!reported.length && sameIndex && prior?.xy === current?.xy && old === next &&
            (old !== undefined || !watched.has(name))) continue;
        if (!before.root && !reported.length && !watched.has(name)) continue;
        if (next === undefined && !reported.length && !prior && !current) {
          const stat = await fs.lstat(path.join(cwd,name)).catch(()=>null);
          if (stat?.isDirectory()) continue;
        }
        const snapshot = makeDiff(old,next);
        const sections = reported.map(item => ({...item}));
        // A completed native tool patch is its own evidence. The independent
        // before/after diff also includes other writers, even for this path.
        const row = {path:name,reported:Boolean(reported.length),sections,indexChanged:!sameIndex};
        if (snapshot) sections.push({kind:'observed',baseline:prior ? 'worktree' : 'commit',patch:snapshot});
        else if (snapshot === null) row.unavailable = true;
        for (const section of sections) {
          if (section.patch.length > budget) {section.patch='';body.limited=true;}
          budget -= section.patch.length;
        }
        // A watcher is evidence of a changed path, not authorship. Bind it
        // to this exact file without promoting it to an agent deliverable.
        if (!privatePath.test(name)) {
          const target = await workspacePath(cwd,name).catch(()=>null);
          if (target) row.file = {identity:identity(target.stats),mtime:String(target.stats.mtimeNs)};
        }
        body.files.push(row);
      }
      if (after.note) body.note = [body.note,after.note].filter(Boolean).join(' ');
      try {await this.rewind.save(turn,after,outcome);} catch { /* A missing checkpoint never enables undo. */ }
    } catch {body.note = '结束时未能完整读取工作目录，已保留采集到的记录。';}
    finally {
      body.overlap = turn.overlap;
      delete turn.checkpoints;
      this.active.delete(turn.id);
      this.db.prepare('UPDATE workspace_reviews SET outcome=?,body=? WHERE id=?').run(outcome,JSON.stringify(body),turn.id);
    }
  }
  dropChat(id) {this.db.prepare('DELETE FROM workspace_reviews WHERE chat=?').run(id);}
  async resolveFile(cwd,chatId,runId,index) {
    const run = this.action(cwd,chatId,{type:'get',runId});
    const row = Number.isSafeInteger(index) && run.files[index];
    if (!run.sameDirectory || !row?.file || privatePath.test(row.path) || excluded.test(row.path))
      throw new Error('无法核验此轮文件或工作目录。');
    const {filename,stats} = await workspacePath(cwd,row.path);
    if (identity(stats) !== row.file.identity) throw new Error('文件或所在目录已被替换，无法确认原成果。');
    return {cwd,filename,name:path.basename(filename),identity:row.file.identity,mtime:row.file.mtime};
  }
  action(cwd,chatId,op) {
    if (op?.type === 'list') return this.db.prepare(
      'SELECT id,started,harness,outcome FROM workspace_reviews WHERE chat=? ORDER BY started DESC,rowid DESC').all(chatId);
    const run = this.db.prepare('SELECT * FROM workspace_reviews WHERE id=? AND chat=?').get(op?.runId || '',chatId);
    if (!run) throw new Error('找不到本轮工作区记录。');
    const body = JSON.parse(run.body);
    if (op.type === 'summary') return {
      files:body.files.map(({path:name,reported,file}) => ({path:name,reported,
        ...(file && cwd && run.cwd && !path.relative(cwd,run.cwd) && {linked:true})})),
      limited:body.limited
    };
    if (op.type === 'note') {
      const file = body.files.find(file=>file.path === op.path);
      const patch = file?.sections[op.section]?.patch;
      if (!patch || !Number.isInteger(op.section) || !Number.isInteger(op.position) ||
        op.position < 0 || op.position >= patch.split('\n').length || typeof op.text !== 'string' ||
        op.text.length > 2400) throw new Error('请选择有效的差异行，批注最多 2400 字。');
      const key = [run.id,op.path,op.section,op.position];
      const old = this.db.prepare('SELECT text FROM workspace_review_notes WHERE run=? AND path=? AND section=? AND position=?').get(...key);
      if ((old?.text || '') !== op.previous) throw new Error('此批注已在另一窗口更新，请刷新后重试。');
      if (op.text.trim()) this.db.prepare('INSERT OR REPLACE INTO workspace_review_notes VALUES(?,?,?,?,?)').run(...key,op.text.trim());
      else this.db.prepare('DELETE FROM workspace_review_notes WHERE run=? AND path=? AND section=? AND position=?').run(...key);
    } else if (op.type !== 'get') throw new Error('未知的审阅操作。');
    return {...body,id:run.id,cwd:run.cwd,sameDirectory:Boolean(cwd && run.cwd) && path.relative(cwd,run.cwd)==='',
      notes:this.db.prepare('SELECT path,section,position,text FROM workspace_review_notes WHERE run=?').all(run.id)};
  }
}
module.exports = {WorkspaceReviews};

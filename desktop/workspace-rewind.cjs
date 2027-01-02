'use strict';

const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const {currentWorkspacePath}=require('../renderer/conversation.js');
const {directoryKey}=require('./project-thread-workspaces.cjs');
const {capture,same,record,hash,index,repository,MAX_TOTAL}=require('./workspace-checkpoints.cjs');
const {writeAll}=require('./workspace-rewind-write.cjs');

const expiry=7*24*60*60*1000;
const route=chat=>({project:chat.projectId || '',cwd:chat.cwd || '',harness:chat.harness,
  provider:chat.providerId || '',revision:chat.providerRevision || '',model:chat.model || '',
  effort:chat.reasoningEffort || '',workspace:chat.threadWorkspace?.id || ''});
const stale='本轮记录或文件已变化，请重新检查。';
const unavailable=(files,reason)=>({rows:files.map(f=>({path:f.path,reason})),reason,canApply:false});

function binding(chat,run,data) {
  if (!chat || chat.archived || chat.historyOnly || chat.sealed || chat.id!==run.chat || !equal(data.route,route(chat))) return false;
  const result=currentWorkspacePath(chat).find(m=>m.id===data.replyId);
  return result?.role==='assistant' && !result.inherited && result.reviewId===run.id && result.status==='done' &&
    result.harness===run.harness && (run.harness!=='zcode' || Boolean(data.session && result.sessionId && hash(result.sessionId)===data.session));
}
function validItem(item) {
  if (!item.post || !['restore','remove','recreate'].includes(item.action) ||
      Boolean(item.post.absent)!==(item.action==='recreate')) return false;
  if (item.action==='remove') return !item.data;
  if (!Number.isInteger(item.mode) || item.mode<0 || item.mode>0o777 || typeof item.data!=='string') return false;
  const bytes=Buffer.from(item.data,'base64');
  return bytes.length<=MAX_TOTAL && hash(bytes)===item.digest;
}

// This private table is never part of a portable export or a renderer
// response. Discard checkpoints on chat deletion, sealing or a privacy reset.
class WorkspaceRewind {
  constructor(db,gitState) {
    this.db=db;
    this.gitState=gitState;
    this.pending=new WeakMap();
    this.writing=false;
    this.generation=0;
    db.exec("CREATE TABLE IF NOT EXISTS workspace_rewinds (run TEXT PRIMARY KEY REFERENCES workspace_reviews(id) ON DELETE CASCADE, created INTEGER NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, journal TEXT NOT NULL)");
    // An interrupted attempt is never replayed. Its on-disk recovery
    // folders are authoritative, including any concurrent edits.
    db.exec("UPDATE workspace_rewinds SET data='' WHERE state='applying' AND data<>''");
    this.prune();
  }
  prune() {
    this.db.prepare("DELETE FROM workspace_rewinds WHERE state='ready' AND created<=?").run(Date.now()-expiry);
    // Bound retained preimages, even in large projects. Journal entries that
    // may be needed to find interrupted operations are deliberately separate.
    this.db.exec("DELETE FROM workspace_rewinds WHERE run IN (SELECT run FROM (SELECT run,sum(length(CAST(data AS BLOB))) OVER (ORDER BY created DESC,rowid DESC) AS bytes FROM workspace_rewinds WHERE state='ready') WHERE bytes>33554432)");
  }
  clear() {
    this.pending=new WeakMap();
    this.generation++;
    this.db.exec("DELETE FROM workspace_rewinds WHERE state='ready'");
  }
  async save(turn,after,outcome) {
    if (!turn.checkpoints || !turn.replyId || !turn.route) return;
    const data=await record(turn,after,outcome);
    if (!data || this.generation!==turn.generation || turn.overlap) return;
    if (turn.session) data.session=turn.session;
    if (data.blocked.length || data.shell) {
      for (const item of data.ready) delete item.data;
    }
    this.db.prepare("INSERT INTO workspace_rewinds VALUES(?,?,'ready',?,'[]')").run(turn.id,Date.now(),JSON.stringify(data));
    this.prune();
  }
  load(chatId,id) {
    const run=this.db.prepare('SELECT id,chat,cwd,body,outcome,harness FROM workspace_reviews WHERE chat=? AND id=?').get(chatId,id);
    if (!run) throw Error(stale);
    const saved=this.db.prepare('SELECT * FROM workspace_rewinds WHERE run=?').get(id);
    return {run,body:JSON.parse(run.body),saved};
  }
  // No writes, including to the user's worktree, on a preview. Missing or
  // unverified records remain inspectable without granting a partial undo.
  async inspect(ctx,id) {
    const {chatId,cwd}=ctx;
    const {run,body,saved}=this.load(chatId,id);
    const deny=reason=>unavailable(body.files,reason);
    if (saved && saved.state!=='ready')
      return {...deny(saved.state),folders:JSON.parse(saved.journal)};
    if (!cwd || cwd!==run.cwd) return deny('scope');
    if (body.overlap) return deny('overlap');
    if (body.limited || run.outcome!=='done') return deny('incomplete');
    if (!saved || saved.created<=Date.now()-expiry) return deny('missing');
    const data=JSON.parse(saved.data);
    if (!binding(ctx.current(),run,data)) return deny('scope');
    if (ctx.busy()) return deny('busy');
    if (data.shell) return deny('shell');
    if (data.root!==await directoryKey(cwd).catch(()=>null)) return deny('scope');
    const state=await this.gitState(cwd);
    if (state.limited || state.note || data.repository!==repository(state)) return deny('index');
    const rows=[];
    const blocked=data.blocked.length>0;
    if (!body.files.length || data.ready.length+data.blocked.length!==body.files.length) return deny('missing');
    for (const file of body.files) {
      const name=file.path;
      const item=data.ready.find(r=>r.path===name);
      let reason=data.blocked.find(r=>r.path===name)?.reason;
      if (!reason) {
        if (!item || !file.reported || !blocked && !validItem(item)) reason='missing';
        else if (item.index!==index(state,name)) reason='index';
        else if (!same(item.post,await capture(cwd,name).catch(()=>null))) reason='changed';
      }
      rows.push({path:name,...(reason ? {reason} : {action:item.action})});
    }
    if (!binding(ctx.current(),run,data) || ctx.busy()) return deny('busy');
    return {rows,canApply:!blocked && rows.every(r=>r.action),native:run.harness==='zcode' && !blocked};
  }
  async action(ctx,op) {
    const {entry,chatId,cwd}=ctx;
    const id=op.runId;
    if (!id || typeof id!=='string' || typeof chatId!=='string' || !entry) throw Error(stale);
    const previous=this.pending.get(entry);
    this.pending.delete(entry);
    if (op.type==='rewind-preview') {
      const info=await this.inspect(ctx,id);
      if (info.canApply && !this.writing) {
        info.token=randomUUID();
        this.pending.set(entry,{id,chatId,cwd,token:info.token,expires:Date.now()+120000});
      } else info.canApply=false;
      return info;
    }
    if (op.type!=='rewind-apply' || !previous || previous.id!==id || previous.token!==op.token ||
        previous.chatId!==chatId || previous.cwd!==cwd || previous.expires<=Date.now() || this.writing) throw Error(stale);
    const check=await this.inspect(ctx,id);
    if (!check.canApply) return check;
    if (!await ctx.confirm(check.rows)) return {...check,canApply:false,reason:'cancelled'};
    if (this.writing || previous.expires<=Date.now() || ctx.busy()) throw Error(stale);
    this.writing=true;
    try {
      const {run,saved}=this.load(chatId,id);
      if (saved?.state!=='ready') throw Error(stale);
      const data=JSON.parse(saved.data);
      const guard=()=>{
        if (ctx.busy() || !binding(ctx.current(),run,data)) throw Error(stale);
      };
      const recheck=async()=>{
        guard();
        const state=await this.gitState(cwd);
        if (state.limited || state.note || repository(state)!==data.repository || data.root!==await directoryKey(cwd))
          throw Error(stale);
        for (const item of data.ready) {
          if (index(state,item.path)!==item.index || !same(item.post,await capture(cwd,item.path))) throw Error(stale);
        }
        guard();
      };
      const checked=await this.inspect(ctx,id);
      if (!checked.canApply) return checked;
      const persist=(state,folders)=>{
        const keep=state==='applying' || state==='ready';
        const changed=this.db.prepare('UPDATE workspace_rewinds SET state=?,journal=?,data=? WHERE run=? AND created=?')
          .run(state,JSON.stringify(folders),keep ? saved.data : '',id,saved.created);
        if (changed.changes!==1) throw Error(stale);
      };
      const result=await writeAll(cwd,data.ready,{guard,recheck,persist});
      return {...checked,...result,reason:result.state,canApply:false};
    } finally {this.writing=false;}
  }
}
module.exports={WorkspaceRewind,route};

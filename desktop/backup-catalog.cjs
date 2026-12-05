'use strict';

const {randomUUID} = require('node:crypto');
const path = require('node:path');
const {id,str,num,unique,array,attachment,hash,fail} = require('./backup-format.cjs');
const {validateAttachment} = require('./files.cjs');
const {restoreReview} = require('./study.cjs');
const {pageNotes} = require('./projects.cjs');
const {whiteboard,validateMarks} = require('./whiteboard.cjs');
const {artifactComments} = require('./artifact-comments.cjs');
const {sourceURL} = require('./artifacts.cjs');

function catalogFor(stores,chats,all,images) {
  const db = stores.projects.database();
  const items = all ? stores.library.list() : {items:[],folders:[]};
  const projects = all ? stores.projects.list() : {projects:[],personalMemory:''};
  const readMaterial = db.prepare('SELECT snapshot FROM materials WHERE id=?');
  const readReview = db.prepare('SELECT progress FROM study_progress WHERE materialId=?');
  const catalog = {folders:items.folders,personalMemory:projects.personalMemory,
    materials:items.items.map(item => {
      const review = readReview.get(item.id);
      return {...item,snapshot:attachment(JSON.parse(readMaterial.get(item.id).snapshot),images),
        ...(review ? {review:JSON.parse(review.progress)} : {})};
    }),
    projects:projects.projects.map(p => ({id:p.id,name:p.name,instructions:p.instructions,memory:p.memory,pinned:p.pinned,materialIds:p.materialIds,
      pages:p.pages.map(page => ({...page,history:db.prepare('SELECT version,title,text,updatedAt,notes FROM project_page_history WHERE pageId=? ORDER BY version')
        .all(page.id).map(r=>({...r,notes:JSON.parse(r.notes)}))})),whiteboard:whiteboard(stores.projects,p.id)})),
    artifacts:[],reviews:[]};
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r=>r.name));
  const artIds = new Set(chats.flatMap(c=>c.messages.flatMap(m=>(m.artifacts || []).map(a=>a.id))));
  if (artIds.size) {
    stores.artifacts.database();
    const site = db.prepare('SELECT url FROM turn_file_sites WHERE artifact_id=?');
    const file = db.prepare('SELECT relative FROM turn_files WHERE id=?');
    for (const aid of artIds) {
      const row = file.get(aid);
      if (row) catalog.artifacts.push({id:aid,name:path.basename(row.relative),url:site.get(aid)?.url || '',
        comments:artifactComments(stores.artifacts,aid)});
    }
  }
  if (tables.has('workspace_reviews')) {
    const runs = db.prepare('SELECT id,chat,started,harness,outcome,body FROM workspace_reviews WHERE chat=?');
    const notes = db.prepare('SELECT path,section,position,text FROM workspace_review_notes WHERE run=?');
    for (const c of chats) for (const row of runs.iterate(c.id)) {
      catalog.reviews.push({...row,body:JSON.parse(row.body),notes:notes.all(row.id)});
    }
  }
  return catalog;
}

function cleanPage(p) {
  const text = str(p.text,262144,'页面正文');
  return {version:num(p.version,'页面版本'),title:str(p.title,120,'页面标题'),text,updatedAt:num(p.updatedAt,'页面时间'),
    notes:pageNotes(p.notes || [],text)};
}

function cleanCatalog(c,images,kind) {
  const list = k => array(c[k] ?? [],k);
  const folders=unique(list('folders').map(f=>({id:id(f.id),name:str(f.name,80,'资料夹')})),'id');
  const folderIds=new Set(folders.map(f=>f.id));
  const materials=unique(list('materials').map(m=>{
    if (m.folderId && !folderIds.has(m.folderId)) fail('资料夹关联');
    const snapshot = attachment(m.snapshot,images);
    const review = m.review !== undefined ? restoreReview(snapshot,m.review) : null;
    return {id:id(m.id),folderId:m.folderId || null,favorite:m.favorite === true,trashed:m.trashed === true,
      createdAt:num(m.createdAt,'资料时间'),snapshot,...(review ? {review} : {})};
  }),'id');
  const matIds = new Set(materials.map(m=>m.id));
  const projects=unique(list('projects').map(p=>({
    id:id(p.id),name:str(p.name,80,'项目名'),memory:str(p.memory,16000,'项目记忆'),instructions:str(p.instructions,16000,'项目指令'),
    pinned:p.pinned === true,
    materialIds:array(p.materialIds,'共享资料').map(i=>matIds.has(i) ? i : fail('项目资料关联')),
    whiteboard:{revision:num(p.whiteboard.revision,'白板版本'),marks:validateMarks(p.whiteboard.marks)},
    pages:unique(array(p.pages,'Space 页面').map(page=>({...cleanPage(page),id:id(page.id),
      history:array(page.history,'页面版本记录').map(cleanPage),source:page.source ? {
        chatId:id(page.source.chatId),messageId:id(page.source.messageId),chatTitle:str(page.source.chatTitle || '',65536,'来源标题')} : null})),'id')
  })),'id');
  const artifacts=unique(list('artifacts').map(a=>({id:id(a.id),name:str(a.name,255,'成果名称'),
    url:a.url ? sourceURL(a.url) : '',comments:unique(array(a.comments,'成果评论').map(co=>({id:id(co.id),
      text:str(co.text,2000,'评论'),createdAt:num(co.createdAt,'评论时间')})),'id')})),'id');
  const reviews=unique(list('reviews').map(r=>{
    const b = r.body;
    const body = {prior:array(b.prior,'差异基线').map(p=>({path:str(p.path,4096,'差异位置'),xy:str(p.xy,2,'Git 状态')})),
      repository:b.repository === true,limited:b.limited === true,overlap:b.overlap === true,note:str(b.note || '',65536,'审阅说明'),
      files:array(b.files,'差异文件').map(f=>({path:str(f.path,4096,'差异位置'),reported:f.reported === true,
        unavailable:f.unavailable === true,indexChanged:f.indexChanged === true,sections:array(f.sections,'差异块').map(s=>({
          kind:str(s.kind,100,'差异类型'),baseline:s.baseline === 'commit' ? 'commit':'worktree',patch:str(s.patch || '',65536,'补丁')}))}))};
    return {id:id(r.id),chat:id(r.chat),started:num(r.started,'评审时间'),harness:str(r.harness,32,'评审执行器'),
      outcome:['done','cancelled','error'].includes(r.outcome) ? r.outcome : 'interrupted',body,
      notes:array(r.notes,'行内批注').map(n=>({path:str(n.path,4096,'差异位置'),section:num(n.section,'区块'),
        position:num(n.position,'行号'),text:str(n.text,2400,'批注')}))};
  }),'id');
  const personalMemory=str(c.personalMemory || '',16000,'个人记忆');
  if (kind==='chat' && (projects.length || materials.length || folders.length || personalMemory)) fail('单聊备份混入资料库');
  return {folders,materials,projects,artifacts,reviews,personalMemory};
}

function mapProjects(db,projects,policy) {
  const result = new Map(), existing = new Set();
  for (const p of projects) {
    const match = db.prepare('SELECT p.id FROM projects p LEFT JOIN backup_project_origins o ON o.local=p.id WHERE p.id=? OR o.origin=? ORDER BY p.rowid LIMIT 1').get(p.id,p.id);
    if (match && policy==='skip') {result.set(p.id,match.id);existing.add(p.id);}
    else result.set(p.id,randomUUID());
  }
  return {projectIds:result,existing};
}

// All SQL here uses fixed statements and the caller's single synchronous
// transaction; the archive never supplies SQL, filenames or executable paths.
function insertCatalog(stores,c,images,maps) {
  const db = stores.projects.database();
  const folders = new Map(), materials = new Map(), pages = new Map();
  for (const f of c.folders) {
    const key=f.name.toLowerCase(), existing=db.prepare('SELECT id FROM folders WHERE nameKey=?').get(key);
    const fid=existing?.id || randomUUID(); folders.set(f.id,fid);
    if (!existing) db.prepare('INSERT INTO folders VALUES(?,?,?)').run(fid,f.name,key);
  }
  for (const item of c.materials) {
    const snap=item.snapshot;
    const complete = snap.imageHash ? {...snap,dataUrl:'data:'+snap.mime+';base64,'+images[snap.imageHash]} : {...snap};
    if (complete.sourceChatId) {
      const source = maps.chats.get(complete.sourceChatId);
      if (source) complete.sourceChatId=source; else delete complete.sourceChatId;
    }
    const normalized=validateAttachment(complete);
    const snapshot=JSON.stringify(normalized,Object.keys(normalized).sort()), digest=hash(snapshot);
    const existing=db.prepare('SELECT id FROM materials WHERE digest=?').get(digest);
    const mid=existing?.id || randomUUID();materials.set(item.id,mid);
    if (!existing) db.prepare('INSERT INTO materials(id,digest,name,kind,format,folderId,favorite,trashed,createdAt,snapshot) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(mid,digest,normalized.name,normalized.kind,normalized.format || '',folders.get(item.folderId) || null,+item.favorite,+item.trashed,item.createdAt,snapshot);
    if (item.review) db.prepare('INSERT OR IGNORE INTO study_progress VALUES (?,1,?)').run(mid,JSON.stringify(item.review));
  }
  function addProject(pid,name,instructions,memory,origin,pinned = false) {
    db.prepare('INSERT INTO projects(id,name,directory,instructions,memory,pinned) VALUES(?,?,?,?,?,?)')
      .run(pid,name,'',instructions,memory,Number(pinned));
    db.prepare('INSERT INTO backup_project_origins VALUES(?,?)').run(origin,pid);
  }
  for (const p of c.projects) {
    const pid=maps.projectIds.get(p.id);
    if (maps.existing.has(p.id)) continue;
    addProject(pid,p.name,p.instructions,p.memory,p.id,p.pinned);
    for (const mid of p.materialIds) db.prepare('INSERT OR IGNORE INTO project_materials VALUES(?,?)').run(pid,materials.get(mid));
    for (const page of p.pages) {
      const pageId=randomUUID();pages.set(page.id,pageId);
      const chatId=maps.chats.get(page.source?.chatId);
      const messageId=chatId ? page.source.messageId : null;
      db.prepare('INSERT INTO project_pages(id,projectId,title,text,updatedAt,version,notes,chatId,messageId,chatTitle) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(pageId,pid,page.title,page.text,page.updatedAt,page.version,JSON.stringify(page.notes),chatId || null,messageId,chatId ? page.source.chatTitle : null);
      for (const h of page.history) db.prepare('INSERT INTO project_page_history(pageId,version,title,text,notes,updatedAt) VALUES(?,?,?,?,?,?)')
        .run(pageId,h.version,h.title,h.text,JSON.stringify(h.notes),h.updatedAt);
    }
    if (p.whiteboard.revision) {
      whiteboard(stores.projects,pid);
      db.prepare('INSERT INTO whiteboards VALUES(?,?,?)').run(pid,p.whiteboard.revision,JSON.stringify(p.whiteboard.marks));
    }
  }
  if (c.personalMemory) {
    const current=db.prepare('SELECT text FROM personal_memory WHERE id=1').get()?.text;
    if (!current) db.prepare('INSERT OR REPLACE INTO personal_memory VALUES(1,?)').run(c.personalMemory);
    else if (current!==c.personalMemory) {
      const origin='memory:'+hash(c.personalMemory);
      if (!db.prepare('SELECT 1 FROM backup_project_origins WHERE origin=?').get(origin))
        addProject(randomUUID(),'从备份恢复的个人记忆','',c.personalMemory,origin);
    }
  }
  const artIds=maps.artifacts, revIds=maps.reviews;
  for (const a of c.artifacts) {
    if (!artIds.has(a.id)) continue;
    const aid=artIds.get(a.id),name=path.win32.basename(a.name);
    if (!name || name!==a.name || /[<>:"/\\|?*\x00-\x1f]/.test(name)) fail('成果名');
    db.prepare('INSERT INTO turn_files VALUES(?,?,?,?,?)').run(aid,'',name,'portable','0');
    if (a.url) db.prepare('INSERT INTO turn_file_sites VALUES(?,?)').run(aid,a.url);
    if (a.comments.length) {
      artifactComments(stores.artifacts,aid);
      for (const co of a.comments) db.prepare('INSERT INTO turn_file_comments VALUES(?,?,?,?)').run(aid,randomUUID(),co.text,co.createdAt);
    }
  }
  for (const r of c.reviews) {
    if (!revIds.has(r.id)) continue;
    const rid=revIds.get(r.id);
    db.prepare('INSERT INTO workspace_reviews VALUES(?,?,?,?,?,?,?)').run(rid,maps.chats.get(r.chat),'',r.started,r.harness,r.outcome,JSON.stringify(r.body));
    for (const n of r.notes) db.prepare('INSERT INTO workspace_review_notes VALUES(?,?,?,?,?)').run(rid,n.path,n.section,n.position,n.text);
  }
  return {materials,pages};
}
module.exports = {catalogFor,cleanCatalog,mapProjects,insertCatalog};

'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID} = require('node:crypto');
const {PortableBackup}=require('../desktop/portable-backup.cjs');
const {ConversationFile}=require('../desktop/storage.cjs');
const {SharedConversations}=require('../desktop/shared-conversations.cjs');
const {LibraryStore}=require('../desktop/library.cjs');
const {ProjectStore}=require('../desktop/projects.cjs');
const {ArtifactStore}=require('../desktop/artifacts.cjs');
const {WorkspaceReviews}=require('../desktop/workspace-review.cjs');
const {WorkspaceTerminals}=require('../desktop/workspace-terminal.cjs');
const {ProviderStore}=require('../desktop/providers.cjs');
const {TaskPresets}=require('../desktop/task-presets.cjs');
const {Schedules}=require('../desktop/schedules.cjs');
const {artifactComments}=require('../desktop/artifact-comments.cjs');
const {whiteboard}=require('../desktop/whiteboard.cjs');

const png={kind:'image',name:'图.png',mime:'image/png',dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAYAAAAGCAIAAABvrngfAAAAFElEQVR4nGNkaGhgQAVMaHwqCwEAcp4BDHQCol8AAAAASUVORK5CYII='};
async function profile(directory) {
  await fs.mkdir(directory,{recursive:true});
  const file=new ConversationFile(path.join(directory,'conversations.json'));
  const shared=new SharedConversations(file);
  const library=new LibraryStore(path.join(directory,'library'));
  const projects=new ProjectStore(library,{approvedDirectories:new Set(),readState:()=>shared.read()});
  const artifacts=new ArtifactStore(library),reviews=new WorkspaceReviews(library);
  const providers=new ProviderStore(path.join(directory,'providers.json'));
  const terminals=new WorkspaceTerminals(directory);
  const presets=new TaskPresets(path.join(directory,'task-presets.json'));
  const schedules=new Schedules(path.join(directory,'schedules.json'));
  const stores={dataDirectory:directory,shared,library,projects,artifacts,reviews,providers,terminals,presets,schedules};
  return {...stores,backup:new PortableBackup(stores)};
}
async function seed(s) {
  const pid=(await s.projects.change({type:'create',name:'工程',instructions:'项目规则',memory:'项目记忆'})).projects[0].id;
  const mat=s.library.save(png);
  await s.projects.change({type:'linkMaterial',projectId:pid,materialId:mat.id});
  await s.projects.change({type:'personalMemory',text:'个人记忆'});
  whiteboard(s.projects,pid,{revision:0,marks:[{type:'note',x:1,y:2,text:'便笺',color:'teal'}]});
  const artifact=randomUUID();
  s.artifacts.database().prepare('INSERT INTO turn_files VALUES(?,?,?,?,?)').run(artifact,s.dataDirectory,'报告.html','fixture-identity','0');
  artifactComments(s.artifacts,artifact,{type:'add',id:randomUUID(),text:'原成果旁的评论'});
  s.artifacts.siteAddress(artifact,'https://example.org/report');
  const review=s.projects.database();
  review.prepare('INSERT INTO workspace_reviews VALUES(?,?,?,?,?,?,?)').run('review-1','chat-a',s.dataDirectory,800,'codex','done',
    JSON.stringify({prior:[],files:[{path:'f.txt',sections:[{kind:'observed',patch:'-a\n+b'}]}]}));
  review.prepare('INSERT INTO workspace_review_notes VALUES(?,?,?,?,?)').run('review-1','f.txt',0,1,'行内批注');
  const chat={id:'chat-a',projectId:pid,title:'含分支和附件',cwd:'C:\\original-directory',harness:'codex',model:'custom',
    providerId:'private-provider',sessionId:'native-secret-session',headId:'a2',draft:'草稿',draftFiles:[png],messages:[
      {id:'q1',parentId:null,role:'user',text:'提问',attachments:[png,{kind:'text',name:'笔记.md',text:'资料'}]},
      {id:'a1',parentId:'q1',role:'assistant',status:'done',text:'旧版回答',sessionId:'native-old'},
      {id:'a2',parentId:'q1',role:'assistant',status:'done',text:'新版回答',sessionId:'native-new',goalSessionId:'native-goal',
        reviewId:'review-1',artifacts:[{id:artifact,name:'报告.html',path:'报告.html'}],timeline:[{id:'request:private',
          kind:'approval',title:'历史审批',status:'waiting',requestId:'old-control-token'}],
        queuedFollowup:{id:'queued',text:'等候的追问',route:['private-provider']}}]};
  await s.shared.file.write({version:2,chats:[chat],selected:chat.id});
  const p=(await s.projects.change({type:'saveAnswer',projectId:pid,chatId:chat.id,messageId:'a1'})).projects[0];
  await s.projects.change({type:'savePage',projectId:pid,pageId:p.pages[0].id,title:'编辑版',text:'修订',baseVersion:1});
  await s.providers.file.write([{id:'private-provider',name:'已配置',protocol:'openai-responses',baseUrl:'https://example.org/v1',
    models:[{id:'demo',name:'Demo'}],encryptedKey:'LOCAL-ENCRYPTED-KEY',revision:'local-only'}]);
  return {pid,chat};
}

module.exports={profile,seed,png};

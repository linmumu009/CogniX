'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {ConversationFile} = require('./storage.cjs');

const scripts = ['turn-file-evidence.js','conversation-turn.js','conversation.js','attachments.js','project-context.js'].map(
  name => readFileSync(path.join(__dirname,'../renderer',name),'utf8')).join('\n');
const makeRenderer = vm.compileFunction(scripts + `
  const pendingFiles = new Map(), files = chat => pendingFiles.get(chat.id) || [];
  const selected = () => null, renderSidebar = () => {};
  const savedDrafts = [], save = () => savedDrafts.push(Array.from(pendingFiles.entries()));
  return {projectContextChoices,permittedContextFiles,projectSnapshot,turnPrompt,replaceDraftFiles,attachToDraft,files,fileJobs,savedDrafts};
`, ['state']);

const project = {id:'project-A',name:'翻译手册',directory:'private-working-directory',
  instructions:'采用简体中文。',memory:'项目代号是松树。',materialIds:['shared','trashed'],
  pages:[{id:'page',title:'步骤',text:'检查标点。'},
    {id:'answer',title:'术语',text:'使用「目录」。',source:{chatId:'source-chat',messageId:'second-version',chatTitle:'术语讨论'}}]};
const materials = [{id:'shared',name:'术语.csv'}, {id:'trashed',name:'旧稿',trashed:true}, {id:'unlinked',name:'另一项目资料'}];

test('memory-off excludes saved memories from fresh choices and previously selected snapshots', () => {
  const {projectContextChoices,permittedContextFiles} = makeRenderer({});
  const choices = projectContextChoices(project,'个人记忆',materials,false);
  assert.deepEqual(choices.map(c => c.key),['instructions','material:shared','page:page','page:answer']);
  const files = [{text:'ordinary'},{projectContext:{key:'personal'}},{projectContext:{key:'memory'}},{projectContext:{key:'instructions'}}];
  assert.deepEqual(permittedContextFiles(files,{},false),[files[0],files[3]]);
  assert.deepEqual(permittedContextFiles(files,{temporary:true}),[files[0],files[3]]);
});

test('the current project, personal memory and explicit selection bound the CLI prompt', async () => {
  const {projectContextChoices,projectSnapshot,turnPrompt} = makeRenderer({});
  const personal = '我喜欢短列表。';
  const choices = projectContextChoices(project,personal,materials);
  assert.deepEqual(choices.map(c => c.key),['instructions','memory','material:shared','page:page','page:answer','personal']);
  assert.deepEqual(projectContextChoices(null,personal,materials).map(c => c.key),['personal']);
  const file = {name:'术语.csv',text:'path,路径',kind:'text',format:'csv'};
  const snapshots = await Promise.all(choices.filter(c => ['instructions','material:shared'].includes(c.key))
    .map(c => projectSnapshot(c,project,id => {assert.equal(id,'shared'); return file;})));
  assert.equal(turnPrompt('检查译文',[],[]),'检查译文');
  const prompt = turnPrompt('检查译文',snapshots,[]);
  for (const included of [project.instructions,file.name,file.text]) assert.ok(prompt.includes(included));
  for (const omitted of [project.memory,personal,project.directory,'source-chat','旧稿','另一项目资料','检查标点']) {
    assert.ok(!prompt.includes(omitted));
  }
  assert.deepEqual(snapshots[1],{...file,projectContext:{projectId:project.id,projectName:project.name,key:'material:shared'}});
});

test('attachment and project selections share a chat-specific limit and never partially replace a draft', () => {
  const a = {id:'A'}, b = {id:'B'};
  const {replaceDraftFiles,attachToDraft,files,fileJobs,savedDrafts} = makeRenderer({chats:[a,b]});
  const ordinary = {kind:'text',name:'本轮附件',text:'甲'};
  const shared = {kind:'text',name:'项目记忆',text:'乙',projectContext:{key:'memory',projectId:'project-A'}};
  attachToDraft(a,ordinary);
  replaceDraftFiles(a,[ordinary,shared]);
  assert.equal(files(b).length,0);
  fileJobs.set(a.id,[{name:'正在导入的本地文件'}]);
  assert.throws(() => replaceDraftFiles(a,Array(5).fill(shared)),/最多添加 5/);
  assert.throws(() => replaceDraftFiles(a,[ordinary,{...shared,text:'甲'.repeat(90000)}]),/256 KiB/);
  assert.deepEqual(files(a),[ordinary,shared]);
  replaceDraftFiles(a,[ordinary]);
  assert.deepEqual(files(a),[ordinary]);
  assert.deepEqual(savedDrafts,[[[a.id,[ordinary]]],[[a.id,[ordinary,shared]]],[[a.id,[ordinary]]]]);
});

test('replaying a saved answer uses the selected snapshot and keeps its original branch address', async t => {
  const {projectContextChoices,projectSnapshot,turnPrompt} = makeRenderer({});
  const editedProject = structuredClone(project);
  const choice = projectContextChoices(editedProject,'',[]).find(c => c.key === 'page:answer');
  const snapshot = await projectSnapshot(choice,editedProject);
  editedProject.pages[1].text = '后来修订';
  editedProject.pages[1].source.messageId = 'another-reply';
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-project-turn-'));
  t.after(() => fs.rm(directory,{recursive:true,force:true}));
  const filename = path.join(directory,'sessions.json');
  await new ConversationFile(filename).write({chats:[{projectId:project.id,messages:[{attachments:[snapshot]}]}]});
  const [reopened] = (await new ConversationFile(filename).read()).chats[0].messages[0].attachments;
  assert.deepEqual(reopened.projectContext.source,project.pages[1].source);
  const prompt = turnPrompt('比较术语',[reopened],[]);
  assert.ok(prompt.includes('使用「目录」。'));
  for (const omitted of ['后来修订','second-version','another-reply','source-chat']) assert.ok(!prompt.includes(omitted));
});

test('shared image provenance survives restart while the original image bytes remain usable for retry', async t => {
  const {projectSnapshot} = makeRenderer({});
  const file = {kind:'image',name:'计划.png',format:'png',mime:'image/png',
    dataUrl:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO0B1K8AAAAASUVORK5CYII='};
  const snapshot = await projectSnapshot({key:'material:shared',materialId:'shared'},project,() => file);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-project-image-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true}));
  const filename = path.join(dir,'sessions.json');
  await new ConversationFile(filename).write({chats:[{projectId:project.id,messages:[{attachments:[snapshot]}]}]});
  const store = new ConversationFile(filename);
  const [reference] = (await store.read()).chats[0].messages[0].attachments;
  assert.deepEqual(reference.projectContext,snapshot.projectContext);
  assert.equal(reference.dataUrl,undefined);
  assert.equal((await store.loadImage(reference)).dataUrl,file.dataUrl);
});

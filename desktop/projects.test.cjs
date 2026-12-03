'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {LibraryStore} = require('./library.cjs');
const {ProjectStore} = require('./projects.cjs');
const {ConversationFile} = require('./storage.cjs');

async function workspace(t) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cognix-projects-')));
  const library = new LibraryStore(directory);
  const conversations = new ConversationFile(path.join(directory, 'conversations.json'));
  const openProjects = () => new ProjectStore(library, {
    approvedDirectories:new Set([directory]), readState:() => conversations.read(),
  });
  t.after(async () => { library.close(); await fs.rm(directory, {recursive:true, force:true}); });
  return {directory, library, conversations, openProjects, store:openProjects()};
}

test('opening projects preserves legacy conversations and links existing library materials across restarts', async t => {
  const {directory, library, conversations, openProjects, store} = await workspace(t);
  const legacy = {version:2, selected:'old', chats:[{id:'old', messages:[]}]};
  await conversations.write(legacy);
  const material = library.save({name:'需求.txt', text:'用于两个项目'});
  assert.deepEqual(store.list(), {projects:[], personalMemory:''});
  const first = (await store.change({type:'create', name:' 开发 ', instructions:'说明', memory:'长期约定', directory})).projects[0];
  const second = (await store.change({type:'create', name:'评审'})).projects[1];
  assert.equal(first.name, '开发');
  assert.equal(second.directory, '');
  for (const projectId of [first.id, second.id, first.id]) {
    await store.change({type:'linkMaterial', projectId, materialId:material.id});
  }
  await store.change({type:'personalMemory', text:'使用中文'});
  await store.change({type:'update', projectId:first.id, name:'迭代', instructions:'第二版'});
  library.close();
  const reopened = openProjects();
  const state = reopened.list();
  assert.deepEqual(state.projects, [
    {...first, name:'迭代', instructions:'第二版', materialIds:[material.id]}, {...second, materialIds:[material.id]},
  ]);
  assert.equal(state.personalMemory, '使用中文');
  assert.deepEqual(await conversations.read(), legacy);
  await reopened.change({type:'unlinkMaterial', projectId:first.id, materialId:material.id});
  assert.deepEqual(reopened.list().projects.map(p => p.materialIds), [[], [material.id]]);
  assert.equal(library.get(material.id).text, '用于两个项目');

  library.change({type:'trash', id:material.id});
  await assert.rejects(reopened.change({type:'linkMaterial', projectId:first.id, materialId:material.id}), /回收站/);
  library.change({type:'restore', id:material.id});
  assert.deepEqual(reopened.list().projects[1].materialIds, [material.id]);
  library.change({type:'trash', id:material.id});
  library.change({type:'purge', id:material.id});
  assert.deepEqual(reopened.list().projects[1].materialIds, []);
});

test('saving a completed reply retains its exact version and local editable page when the chat goes away', async t => {
  const {library, conversations, openProjects, store} = await workspace(t);
  const projectId = (await store.change({type:'create', name:'P'})).projects[0].id;
  const otherId = (await store.change({type:'create', name:'Q'})).projects[1].id;
  const chat = {id:'chat', projectId, title:'评审', headId:'reply-2', messages:[
    {id:'q', role:'user', text:'旧版本的提问'},
    {id:'reply-1', parentId:'q', role:'assistant', status:'done', text:'旧版结论'},
    {id:'reply-2', parentId:'q', role:'assistant', status:'done', text:'新版结论'},
    {id:'pending', parentId:'q', role:'assistant', status:'pending', text:'未完成'},
  ]};
  await conversations.write({version:2, chats:[chat]});
  const operation = {type:'saveAnswer', projectId, chatId:chat.id, messageId:'reply-1'};
  await assert.rejects(store.change({...operation, projectId:otherId}), /该项目/);
  await assert.rejects(store.change({...operation, messageId:'pending'}), /已完成/);
  await assert.rejects(store.change({...operation, messageId:'q'}), /已完成/);
  // The renderer cannot supply a fabricated source body.
  const page = (await store.change({...operation, text:'伪造的正文'})).projects[0].pages[0];
  const source = {chatId:'chat', messageId:'reply-1', chatTitle:'评审'};
  assert.deepEqual(page.source, source);
  assert.equal(page.title, '旧版本的提问');
  assert.equal(page.text, '旧版结论');
  const update = {type:'savePage', projectId, pageId:page.id, title:'复核记录', text:'已补充'};
  await assert.rejects(store.change({...update, projectId:otherId}), /该项目/);
  await assert.rejects(store.change({type:'removePage', projectId:otherId, pageId:page.id}), /该项目/);
  await store.change(update);
  const savedAgain = (await store.change(operation)).projects[0].pages;
  assert.equal(savedAgain.length, 1);
  assert.equal(savedAgain[0].text, '已补充');
  await store.change({type:'savePage', projectId, title:'空白页', text:''});
  await conversations.write({version:2, chats:[]});
  library.close();
  const reopened = openProjects();
  const pages = reopened.list().projects[0].pages;
  assert.equal(pages.length, 2);
  assert.equal(pages.find(p => p.id !== page.id).source, null);
  assert.deepEqual(pages.find(p => p.id === page.id).source, source);
  const remaining = (await reopened.change({type:'removePage', projectId, pageId:page.id})).projects[0].pages;
  assert.deepEqual(remaining.map(p => p.title), ['空白页']);
});

test('invalid project requests preserve the complete previous state', async t => {
  const {store} = await workspace(t);
  const original = await store.change({type:'create', name:'项目', memory:'记录'});
  const projectId = original.projects[0].id;
  for (const op of [
    {type:'create', name:' ', instructions:'x'},
    {type:'update', projectId, name:'不得写入', directory:'unapproved'},
    {type:'update', projectId, name:'N', instructions:'x'.repeat(16001)},
    {type:'linkMaterial', projectId, materialId:'missing'},
    {type:'savePage', projectId, title:'页', text:'bad\0text'},
    {type:'savePage', projectId, pageId:'deleted', title:'页', text:''},
    {type:'personalMemory', text:null},
  ]) {
    await assert.rejects(store.change(op));
  }
  assert.deepEqual(store.list(), original);
});

test('ordinary and project runs get stable separate working directories or a user-approved override', async t => {
  const {directory, library, openProjects, store} = await workspace(t);
  const data = await fs.realpath(directory);
  const ordinary = path.join(data, 'workspace');
  await fs.mkdir(ordinary);
  const a = (await store.change({type:'create', name:'A'})).projects[0].id;
  const b = (await store.change({type:'create', name:'B'})).projects[1].id;
  assert.equal(await store.runDirectory({}, ordinary), ordinary);
  const [first, second] = await Promise.all([a,b].map(projectId => store.runDirectory({projectId}, ordinary)));
  assert.equal(first, path.join(data, 'project-workspaces', a));
  assert.equal(second, path.join(data, 'project-workspaces', b));
  await fs.writeFile(path.join(first, 'notes.txt'), 'A');
  assert.deepEqual(await fs.readdir(second), []);
  assert.deepEqual(await fs.readdir(ordinary), []);
  library.close();
  assert.equal(await openProjects().runDirectory({projectId:a}, ordinary), first);
  assert.equal(await store.runDirectory({projectId:b, cwd:directory}, ordinary), directory);
  await assert.rejects(store.runDirectory({projectId:b, cwd:first}, ordinary), /文件夹选择器/);
  await assert.rejects(store.runDirectory({projectId:b, cwd:ordinary}, ordinary), /文件夹选择器/);
  for (const projectId of ['../other', '10000000-0000-4000-b000-000000000000', '', false]) {
    await assert.rejects(store.runDirectory({projectId}, ordinary), /项目不存在/);
  }
});

test('project working directory creation rejects a redirected parent or project folder', async t => {
  const {directory, store} = await workspace(t);
  const data = await fs.realpath(directory);
  const ordinary = path.join(data, 'workspace');
  await fs.mkdir(ordinary);
  const projectId = (await store.change({type:'create', name:'A'})).projects[0].id;
  const root = path.join(data, 'project-workspaces');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(ordinary, root, linkType);
  await assert.rejects(store.runDirectory({projectId}, ordinary), /工作目录已更改/);
  assert.deepEqual(await fs.readdir(ordinary), []);
  await fs.unlink(root);
  await fs.mkdir(root);
  await fs.symlink(ordinary, path.join(root, projectId), linkType);
  await assert.rejects(store.runDirectory({projectId}, ordinary), /工作目录已更改/);
});

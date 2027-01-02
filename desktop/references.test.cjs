'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {readFileSync} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {folderSnapshot} = require('./references.cjs');

const renderer = name => readFileSync(path.join(__dirname,'../renderer',name),'utf8');
const refs = vm.compileFunction(['turn-file-evidence.js','conversation-turn.js','conversation.js','attachments.js'].map(renderer).join('\n') +
  '\nreturn {chatReference, pageReference, turnPrompt};')();

test('a chat mention snapshots completed turns from the selected branch and stays local to the receiving turn', () => {
  const source = {id:'B',title:'设计评审',headId:'chosen',messages:[
    {id:'question',parentId:null,role:'user',text:'预算',attachments:[{name:'secret.txt',text:'附件原文'}]},
    {id:'other',parentId:'question',role:'assistant',text:'未选中的回答',status:'done'},
    {id:'chosen',parentId:'question',role:'assistant',text:'采用方案乙',status:'done',sessionId:'B-session'},
  ]};
  const snapshot = refs.chatReference(source);
  source.title = '已改名';
  source.messages[2].text = '已修改';
  assert.equal(snapshot.sourceChatId,'B');
  assert.equal(snapshot.name,'聊天 · 设计评审');
  const prompt = refs.turnPrompt('请复核',[snapshot],[]);
  for (const text of ['设计评审','预算','采用方案乙']) assert.ok(prompt.includes(text));
  for (const text of ['未选中的回答','已修改','附件原文','B-session']) assert.ok(!prompt.includes(text));
  assert.equal(refs.turnPrompt('请复核',[],[]),'请复核');
});

test('a mention after moving or resetting never reuses old text or an automatic title',()=>{
  const chat={id:'source',title:'private-title',headId:'r2',messages:[
    {id:'q',parentId:null,role:'user',text:'private question'},
    {id:'r',parentId:'q',role:'assistant',status:'done',text:'private reply'},
    {id:'q2',parentId:'r',role:'user',text:'allowed'},
    {id:'r2',parentId:'q2',role:'assistant',status:'done',text:'ok',privacyContextReset:true},
  ]};
  for (const contextStart of [0,2]) {
    const quote=refs.chatReference({...chat,contextStart});
    assert.doesNotMatch(JSON.stringify(quote),/private/);
    assert.match(quote.text,/allowed/);
  }
  assert.throws(()=>refs.chatReference({...chat,sealed:true}));
});

test('browser mentions carry exactly the URL and optional selected text', () => {
  const url = 'https://example.org/read?q=1';
  assert.equal(refs.pageReference(url,'  第一段\n第二段 ').text,url + '\n\n第一段\n第二段');
  assert.equal(refs.pageReference(url,'').text,url);
  assert.throws(() => refs.pageReference('file:///private.txt',''));
  assert.throws(() => refs.pageReference('https://a:b@example.org',''));
});

test('a folder reference snapshots immediate entry names without reading their contents', async t => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-folder-'));
  t.after(() => fs.rm(folder,{recursive:true,force:true}));
  await fs.mkdir(path.join(folder,'sub'));
  await fs.writeFile(path.join(folder,'sub','nested.txt'),'nested');
  await fs.writeFile(path.join(folder,'readme.md'),'private file contents');
  const snapshot = await folderSnapshot(folder);
  assert.equal(snapshot.format,'folder');
  assert.ok(snapshot.text.includes('sub/'));
  assert.ok(snapshot.text.includes('readme.md'));
  for (const hidden of ['nested','private file contents',folder]) assert.ok(!snapshot.text.includes(hidden));
});

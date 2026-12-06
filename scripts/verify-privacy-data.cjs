'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {randomUUID} = require('node:crypto');
const {profile,seed,png} = require('./backup-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temp,'cognix-privacy-e2e-'));
  const source = path.join(directory,'原始档案'), destination = path.join(directory,'迁移后的档案');
  const one = path.join(directory,'单聊.cognix.json'), all = path.join(directory,'全量.cognix.json');
  const sentinel = path.join(directory,'must-not-run.txt');
  let app,win;
  const errors = [];
  async function launch(data) {
    await fs.mkdir(data,{recursive:true});
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+data],timeout:30000});
    win = await app.firstWindow();
    win.on('pageerror',error => errors.push(error.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main');
    // Automate only OS file/confirmation choices. Product IPC, database,
    // image storage, native window coordination and disk writes stay real.
    await app.evaluate(({dialog}) => {
      dialog.showSaveDialog = async () => ({filePath:globalThis.backupFile,canceled:false});
      dialog.showOpenDialog = async () => ({filePaths:[globalThis.backupFile],canceled:false});
      const original = dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox = async (win,options) => options?.title === '清理本机数据' ?
        {response:globalThis.confirmClear ? 1 : 0} : original(win,options);
    });
  }
  async function settings() {
    if (await win.locator('#modal[open]').count()) await win.locator('#closeModal').click();
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-data').click();
    await expect(win.locator('#privacyStoragePath')).not.toBeEmpty();
  }
  const fileChoice = filename => app.evaluate((_,v) => {globalThis.backupFile=v;},filename);
  const snapshot = () => win.evaluate(() => window.cognix.loadState());
  const clicks = async (...ids) => { for (const id of ids) await win.locator('#'+id).click(); };
  async function restore(filename,policy,expected) {
    await settings();await fileChoice(filename);await clicks('privacyImport');
    await win.locator('#privacyConflict').selectOption(policy);
    await clicks('privacyRestore');
    await expect(win.locator('#modalTitle')).toHaveText('备份已还原');
    await expect(win.locator('#modalBody')).toContainText(expected);
  }
  async function clear(scope,yes) {
    await settings();
    await app.evaluate((_,v) => {globalThis.confirmClear=v;},yes);
    await clicks(scope,'privacyConfirmClear');
    await expect(win.locator('#modalBody')).toContainText(yes ? '所选范围已清除' : '已取消。');
  }
  try {
    const stores = await profile(source);
    try {
      const {pid} = await seed(stores);
      const cwd = path.join(source,'project-workspaces',pid);
      await stores.terminals.commandFile.write([{id:randomUUID(),cwd,shell:'cmd',title:'手动运行样例',setup:'',
        command:'echo SHOULD_NOT_RUN > "'+sentinel+'"'}]);
      await stores.terminals.file.write({sessions:[{id:randomUUID(),cwd,shell:'cmd',title:'旧终端',started:100,status:'running'}]});
      await fs.writeFile(path.join(source,'approved-folders.json'),JSON.stringify([source]));
    } finally {stores.library.close();}
    await launch(source);await settings();await fileChoice(one);
    await clicks('privacyExportChat');
    await win.getByRole('button',{name:'取消',exact:true}).click();
    await expect(win.locator('#privacyExportChat')).toBeFocused();
    await clicks('privacyExportChat','privacyExportOne');
    await expect(win.locator('#modalBody')).toContainText(path.basename(one));
    await settings();await fileChoice(all);await clicks('privacyBackup');
    await expect(win.locator('#modalBody')).toContainText(path.basename(all));
    const contents = await fs.readFile(all,'utf8');
    assert.ok(!contents.includes('native-new') && !contents.includes('old-control-token') && !contents.includes('encryptedKey'));
    assert.equal(JSON.parse(contents).settings.commands.length,1);
    await app.close();app=null;

    await launch(destination);
    await settings();await fileChoice(one);await clicks('privacyImport');
    await win.getByRole('button',{name:'返回',exact:true}).click();
    await expect(win.locator('#privacyImport')).toBeFocused();
    await restore(one,'skip','已导入 1 段对话');
    await win.getByRole('button',{name:'返回隐私与数据',exact:true}).click();
    await expect(win.locator('#privacyImport')).toBeFocused();
    await restore(one,'skip','跳过 1 段');
    await restore(all,'copy','已导入 1 段对话');
    const imported=(await snapshot()).chats.find(c => c.projectId && c.portableOriginId==='chat-a');
    assert.ok(imported);
    const data=await win.evaluate(async chat => {
      const api=window.cognix;
      const project=(await api.projectsList()).projects.find(p => p.id===chat.projectId);
      const reply=chat.messages.find(m => m.id===chat.headId);
      const context={chatId:chat.id,cwd:'',projectId:project.id};
      return {image:(await api.loadImage(chat.draftFiles[0])).dataUrl,
        page:(await api.pageHistory({projectId:project.id,pageId:project.pages[0].id,version:1})).text,
        note:(await api.workbench.review(context,{type:'get',runId:reply.reviewId})).notes[0].text,
        comment:(await api.artifactComments(reply.artifacts[0].id))[0].text,board:(await api.readWhiteboard(project.id)).marks[0].text,
        terminal:(await api.workbench.terminal(context,{type:'list'}))[0].status,
        commands:(await api.workbench.terminal(context,{type:'commands'})).saved,
        keyed:(await api.providers.list())[0].hasKey};
    },imported);
    assert.equal(data.image,png.dataUrl);assert.equal(data.page,'旧版回答');assert.equal(data.note,'行内批注');
    assert.equal(data.comment,'原成果旁的评论');assert.equal(data.board,'便笺');assert.equal(data.keyed,false);
    assert.equal(data.terminal,'interrupted');assert.equal(data.commands.length,1);assert.equal(imported.cwd,'');
    const reply=imported.messages.find(m=>m.id==='a2');
    assert.equal(reply.queuedFollowup.text,'等候的追问');assert.equal(reply.timeline[0].outcome,'expired');
    assert.equal(reply.sessionId,undefined);assert.equal(imported.messages[1].parentId,reply.parentId);
    await assert.rejects(fs.access(sentinel));await assert.rejects(fs.access(path.join(destination,'approved-folders.json')));
    await app.close();app=null;await launch(destination);
    assert.equal((await snapshot()).chats.filter(c=>c.portableOriginId==='chat-a').length,2);
    const opened=app.waitForEvent('window');
    await win.evaluate(id=>window.cognix.desktop.action({type:'window',chatId:id}),imported.id);
    const peer=await opened;await expect(peer.locator('#pageTitle')).toHaveText(imported.title);
    await settings();await clicks('privacyClearHistory');
    await win.getByRole('button',{name:'取消',exact:true}).click();
    await expect(win.locator('#privacyClearHistory')).toBeFocused();
    await clear('privacyClearHistory',false);
    assert.ok((await snapshot()).chats.some(c=>c.id===imported.id));
    await clear('privacyClearHistory',true);
    await expect(peer.locator('#pageTitle')).not.toHaveText(imported.title);
    assert.equal((await snapshot()).chats.some(c=>c.portableOriginId),false);
    assert.equal((await win.evaluate(()=>window.cognix.projectsList())).projects.length,1);
    assert.deepEqual(await fs.readdir(path.join(destination,'conversations.json.images')),[]);
    await clear('privacyClearAll',true);
    await app.close();app=null;await launch(destination);
    const after = await win.evaluate(async () => ({projects:await window.cognix.projectsList(),
      library:await window.cognix.libraryList(),providers:await window.cognix.providers.list()}));
    assert.equal(after.projects.personalMemory,'');assert.equal(after.projects.projects.length,0);
    assert.equal(after.library.items.length,0);assert.equal(after.providers.length,1);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(destination,'workspace-commands.json'),'utf8')),[]);
    const foreign = path.join(directory,'外部对话.json');
    await fs.writeFile(foreign,JSON.stringify([{role:'user',content:'外部问题'},{role:'assistant',content:'外部回答'}]));
    await restore(foreign,'skip','已导入 1 段对话');
    await clicks('privacyOpenRestored');
    await expect(win.locator('#messages')).toContainText('外部回答');
    await fs.access(one);await fs.access(all);await assert.rejects(fs.access(sentinel));assert.deepEqual(errors,[]);
    console.log('PASS: two isolated Windows profiles, UI single/full export and restore, skip/copy, branches, image bytes, page versions, board, comments, review notes, expired approval, unsent follow-up, inert terminal, credential isolation, cross-window clear, cancellation and restart.');
  } finally {
    if (app) await app.close().catch(()=>{});
    if (path.dirname(directory)===temp && path.basename(directory).startsWith('cognix-privacy-e2e-'))
      await fs.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

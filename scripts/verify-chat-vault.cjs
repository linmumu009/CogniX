'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {createRequire} = require('node:module');
const {profile,png} = require('./backup-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve,reject) => server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temp,'cognix-vault-e2e-'));
  const source = path.join(directory,'原档'), destination = path.join(directory,'迁移档');
  const secret = '这段私密回答只有解密窗口能读', title = '受保护样本H06', old = '独立的早期回答M04';
  const password = '测试口令☕Case-17', id = 'vault-e2e', archive = path.join(directory,'锁定的单聊.json');
  const errors = [], instances = new Set();
  async function launch(data) {
    const exe = process.env.COGNIX_REVIEW_EXE;
    const app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+data],timeout:40000});
    instances.add(app);
    const win = await app.firstWindow();
    win.on('pageerror',e => errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main');
    return {app,win};
  }
  async function shut({app}) {await app.close();instances.delete(app);}
  async function closeDialogs(win) {
    if (await win.locator('#vaultDialog[open]').count()) await win.locator('#vaultClose').click();
    if (await win.locator('#modal[open]').count()) await win.locator('#closeModal').click();
  }
  async function vaultList(win) {
    await closeDialogs(win);
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-data').click();
    await win.locator('#preferencesPrivacy').click();
    await win.locator('#privacyVault').click();
    return win.locator('#vaultList .vault-entry').first();
  }
  async function authenticate(win,action,phrase) {
    const row = await vaultList(win);
    await row.locator('[data-action="'+action+'"]').click();
    await win.locator('#vaultPassword').fill(phrase);
    await win.locator('#vaultSubmit').click();
  }
  async function exported(owner,filename,chatId) {
    await owner.app.evaluate(({dialog},target) => {dialog.showSaveDialog=async()=>({filePath:target,canceled:false});},filename);
    await owner.win.evaluate(chatId=>window.cognix.privacy.export({chatId}),chatId);
    const raw = await fs.readFile(filename,'utf8');
    for (const text of [secret,old,title,password,png.dataUrl.split(',')[1],'native-test-session'])
      assert.ok(!raw.includes(text),'plaintext in backup');
    return JSON.parse(raw);
  }
  try {
    const store = await profile(source);
    try {
      await store.shared.file.write({version:2,selected:id,chats:[
        {id,title,harness:'codex',draft:'图片草稿',draftFiles:[png],messages:[
          {id:'q',role:'user',text:'图片问题',parentId:null,attachments:[png]},
          {id:'v1',role:'assistant',text:old,parentId:'q',status:'done'},
          {id:'v2',role:'assistant',text:secret,parentId:'q',status:'done',sessionId:'native-test-session'}],headId:'v2'},
        {id:'control',title:'其他聊天',harness:'codex',draft:'需要保留的普通草稿',messages:[],headId:null}]});
    } finally {store.library.close();}
    let a = await launch(source);
    const b = await launch(destination);
    const remotePort=await freePort();
    await b.win.evaluate(port=>window.cognix.remote.host('configure',{enabled:true,port,harness:'codex'}),remotePort);
    const invite=await b.win.evaluate(()=>window.cognix.remote.host('invite',{run:false,history:true}));
    const peerId=await a.win.evaluate(async invite=>{
      const api=window.cognix.remote;
      const preview=await api.preview({address:invite.address,code:invite.token});
      await api.pair({...preview,code:invite.token,label:'测试主机',device:'测试桌面'});
      return (await api.info()).peers[0].id;
    },invite);
    await a.win.evaluate(port=>window.cognix.collaboration.host('configure',{enabled:true,port,name:'隔离验收'}),await freePort());
    const preview=await a.win.evaluate(id=>window.cognix.collaboration.preview({kind:'chat',id}),id);
    assert.ok(JSON.stringify(preview).includes(secret));
    const opened=a.app.waitForEvent('window');
    await a.win.evaluate(id=>window.cognix.desktop.action({type:'window',chatId:id}),id);
    const peer=await opened;
    peer.on('pageerror',e=>errors.push(e.message));
    await expect(peer.locator('#messages')).toContainText(secret);
    await peer.locator('#attachments .attachment-name').click();
    await expect(peer.locator('img.attachment-image')).toHaveAttribute('src',png.dataUrl);
    const originalImage=await a.win.evaluate(async id=>(await window.cognix.loadState()).chats.find(c=>c.id===id).draftFiles[0],id);
    const staleImagePath=path.join(directory,'旧另存为.png');
    await a.app.evaluate(({dialog})=>{
      dialog.showSaveDialog=()=>new Promise(resolve=>{globalThis.finishVaultImagePicker=resolve;});
    });
    await peer.evaluate(file=>{void window.cognix.media.saveImage(file).catch(()=>{});},originalImage);
    await expect.poll(()=>a.app.evaluate(()=>typeof globalThis.finishVaultImagePicker)).toBe('function');
    await a.win.locator('.session-row').filter({hasText:title}).locator('.session-menu').click();
    await a.win.locator('#vaultLockChat').click();
    await a.win.locator('#vaultPassword').fill(password);
    await a.win.locator('#vaultConfirmPassword').fill(password);
    const reloads=Promise.all([a.win.waitForEvent('domcontentloaded'),peer.waitForEvent('domcontentloaded')]);
    await a.win.locator('#vaultSubmit').click();
    await reloads;
    await a.app.evaluate((_,file)=>globalThis.finishVaultImagePicker({canceled:false,filePath:file}),staleImagePath);
    for (const page of [a.win,peer]) {
      await expect(page.locator('html')).toHaveAttribute('data-window-kind',page===peer ? 'window' : 'main');
      assert.ok(!(await page.content()).includes(secret));
      assert.ok(!(await page.content()).includes(png.dataUrl));
      await closeDialogs(page);
    }
    const state=await a.win.evaluate(()=>window.cognix.loadState());
    assert.equal(state.chats.find(c=>c.id===id).sealed,true);
    assert.equal(state.chats.find(c=>c.id==='control').draft,'需要保留的普通草稿');
    const persisted=await fs.readFile(path.join(source,'conversations.json'),'utf8');
    for (const s of [title,old,secret,password,png.dataUrl]) assert.ok(!persisted.includes(s));
    await assert.rejects(fs.access(path.join(source,'conversations.json.images',originalImage.imageHash)),{code:'ENOENT'});
    await assert.rejects(a.win.evaluate(f=>window.cognix.loadImage(f),originalImage),/找不到这份附件/);
    await assert.rejects(peer.evaluate(id=>window.cognix.reserveRun({runId:'stale',chatId:id,headId:null}),id),/锁定/);
    await peer.evaluate(id=>window.cognix.commitState({edits:[{id,change:{set:{draft:'过时写入'},unset:[]},messages:[]}]}),id);
    await assert.rejects(a.win.evaluate(token=>window.cognix.collaboration.publish({token,include:[0]}),preview.token),/预览/);
    await assert.rejects(a.win.evaluate(id=>window.cognix.collaboration.preview({kind:'chat',id}),id),/锁定|解锁|保护/);
    await assert.rejects(a.win.evaluate(([peerId,chatId])=>window.cognix.remote.sync(peerId,'sync',{chatId}),[peerId,id]),/锁定|解锁|保护/);
    assert.equal((await a.win.evaluate(peerId=>window.cognix.remote.history(peerId),peerId)).length,0);
    await a.win.locator('#searchChats').click();
    await a.win.locator('#globalSearchInput').fill(secret);
    await expect(a.win.locator('.session-search-result')).toHaveCount(0);
    await closeDialogs(a.win);
    await a.win.locator('#prompt').fill('@');
    await expect(a.win.locator('#mentions')).toBeVisible();
    await expect(a.win.locator('#mentions')).not.toContainText(title);
    await a.win.locator('#prompt').fill('需要保留的普通草稿');
    await exported(a,archive,id);
    await exported(a,path.join(directory,'全量.json'),null);
    await shut(a);
    a=await launch(source);
    await authenticate(a.win,'view','Wrong-phrase');
    await expect(a.win.locator('#vaultBody [role=alert]')).toContainText(/密码|口令/);
    await a.win.locator('#vaultPassword').fill(password);
    await a.win.locator('#vaultSubmit').click();
    await expect(a.win.locator('#vaultReadOnly')).toContainText(secret);
    await a.win.locator('.vault-versions [data-direction="-1"]').click();
    await expect(a.win.locator('#vaultReadOnly')).toContainText(old);
    await expect(a.win.locator('#vaultReadOnly img').first()).toHaveAttribute('src',png.dataUrl);
    await a.win.locator('#vaultClose').click();
    assert.ok(!(await a.win.content()).includes(old));
    assert.equal((await a.win.evaluate(()=>window.cognix.loadState())).chats.find(c=>c.id===id).sealed,true);
    await assert.rejects(fs.access(staleImagePath),{code:'ENOENT'});
    await b.app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({filePaths:[file],canceled:false});},archive);
    const restored=await b.win.evaluate(async()=>{
      const api=window.cognix.privacy,{token}=await api.previewImport();
      return api.restore({token,conflicts:'skip'});
    });
    const imported=restored.firstChatId;
    assert.ok(imported);
    const nav=b.win.waitForEvent('domcontentloaded');
    await authenticate(b.win,'unprotect',password);
    await nav;
    await expect(b.win.locator('#pageTitle')).toHaveText(title);
    await expect(b.win.locator('#messages')).toContainText(secret);
    const recovered=await b.win.evaluate(async id=>(await window.cognix.loadState()).chats.find(c=>c.id===id),imported);
    assert.ok(!recovered.sealed);
    assert.deepEqual(recovered.messages.map(m=>m.text),['图片问题',old,secret]);
    assert.equal(recovered.messages[2].sessionId,undefined);
    assert.equal((await b.win.evaluate(f=>window.cognix.loadImage(f),recovered.draftFiles[0])).dataUrl,png.dataUrl);
    assert.equal((await a.win.evaluate(()=>window.cognix.loadState())).chats.find(c=>c.id===id).sealed,true);
    assert.deepEqual(errors,[]);
    console.log('PASS: separate Windows profiles, two visible workspaces, stale edits and share token, paired sync, search/@, images, portable single/full export, restart, wrong password, private branch viewer and explicit portable unlock.');
  } finally {
    await Promise.allSettled([...instances].map(app=>app.close()));
    if (path.dirname(directory)===temp && path.basename(directory).startsWith('cognix-vault-e2e-'))
      await fs.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

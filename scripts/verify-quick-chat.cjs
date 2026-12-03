'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const png = [
  'iVBORw0KGgoAAAANSUhEUgAAAAYAAAAGCAIAAABvrngfAAAAFElEQVR4nGNkaGhgQAVMaHwqCwEAcp4BDHQCol8AAAAASUVORK5CYII=',
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAE0lEQVR4nGNsaGDACpiwCw9WCQDNiAEQka+66wAAAABJRU5ErkJggg==',
];

async function openFromExternalHotkey(app) {
  // Windows lets a foreground process start another foreground process.
  // Keep the app visible until the external form confirms it owns focus,
  // then close the main window and authorize the single test keystroke.
  const [proof,opened] = await Promise.all([
    app.evaluate(async ({BrowserWindow},script) => {
      const main = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === 'app://cognix/index.html');
      if (!main || !main.isVisible()) throw new Error('The test main window must be visible before launching the external form.');
      main.focus();
      const hwnd = main.getNativeWindowHandle().readBigUInt64LE().toString();
      const {spawn} = process.getBuiltinModule('node:child_process');
      const child = spawn('powershell.exe',['-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',script,'-MainHandle',hwnd],
        {windowsHide:true,stdio:['pipe','pipe','pipe']});
      const lines = process.getBuiltinModule('node:readline').createInterface({input:child.stdout});
      let hidden = false, proof = '', errors = '';
      child.stderr.setEncoding('utf8').on('data',chunk => {errors += chunk;});
      child.stdin.on('error',error => {errors += error.message;});
      lines.on('line',line => {
        if (line === 'External form owns foreground.') {
          main.close();
          hidden = !main.isVisible();
          child.stdin.end(hidden ? 'send\n' : 'abort\n');
        } else proof += line;
      });
      const timer = setTimeout(() => child.kill(),18000);
      try {
        const [code] = await process.getBuiltinModule('node:events').once(child,'close');
        if (code !== 0 || !hidden || !proof.includes('Ctrl+Alt+F8 sent.'))
          throw new Error(errors.trim() || 'External foreground/hide validation failed.');
        return proof;
      } finally {clearTimeout(timer);}
    },path.join(__dirname,'verify-global-hotkey.ps1')),
    app.waitForEvent('window',{timeout:25000}),
  ]);
  console.log(proof);
  return opened;
}

async function verify() {
  const desktopEntry = process.argv.includes('--desktop-entry');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-quick-e2e-'));
  let release, app, main;
  const gate = new Promise(resolve => {release = resolve;});
  const a = await startProviderFixture();
  const b = await startProviderFixture('openai-responses','v1',gate);
  const exe = process.env.COGNIX_REVIEW_EXE;
  const launch = async () => {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    main = await app.firstWindow();
    await expect(main.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:15000});
  };
  const saved = () => main.evaluate(() => window.cognix.loadState());
  async function showQuick() {
    const page = app.waitForEvent('window',{timeout:16000});
    await main.evaluate(() => window.cognix.desktop.action({type:'quick'}));
    const quick = await page;
    await expect(quick.locator('html')).toHaveAttribute('data-window-kind','quick');
    return quick;
  }
  async function choose(win,id) {
    await win.locator('#pickModel').click();
    await win.getByLabel('模型连接',{exact:true}).selectOption(id);
    await win.getByRole('button',{name:'应用',exact:true}).click();
    await expect(win.locator('#currentModel')).toContainText(id);
  }
  const closeNative = async page => {
    const handle = await app.browserWindow(page);
    await handle.evaluate(win => win.close()); await handle.dispose();
  };
  const act = (page,type,chatId) => page.evaluate(a => window.cognix.desktop.action(a),{type,chatId});
  async function image(page,index) {
    await page.locator('#fileInput').setInputFiles({
      name:'draft-'+index+'.png',mimeType:'image/png',buffer:Buffer.from(png[index],'base64'),
    });
    await expect(page.locator('#attachments')).toContainText('draft-'+index);
  }
  try {
    await launch();
    for (const [id,gw] of [['desk-A',a],['quick-B',b]]) {
      await main.evaluate(d => window.cognix.providers.save(d),{
        id:id.toLowerCase(),name:id.toLowerCase(),baseUrl:gw.baseUrl,protocol:'openai-responses',
        apiKey:gw.apiKey,models:[{id:gw.model,name:gw.model}],
      });
    }
    await app.close(); await launch();
    await choose(main,'desk-a');
    await main.evaluate(key => window.cognix.desktop.update({hotkey:key,tray:true,notifications:false}),desktopEntry ? '' : 'Ctrl+Alt+F8');
    await main.locator('#prompt').fill('主窗口未发送的草稿');
    await image(main,0);
    let quick;
    if (desktopEntry) {
      await closeNative(main);
      const hidden = await app.browserWindow(main);
      try {assert.equal(await hidden.evaluate(win => win.isVisible()),false);}
      finally {await hidden.dispose();}
      quick = await showQuick();
    } else {
      quick = await openFromExternalHotkey(app);
    }
    await expect(quick.locator('html')).toHaveAttribute('data-window-kind','quick');
    await choose(quick,'quick-b');
    await quick.locator('#prompt').fill('小窗内独立的图片草稿');
    await image(quick,1);
    // Both editors are alive with different image owners. Interleave their
    // pending text changes before either window's debounced save has settled.
    await act(main,'main');
    const finalDrafts = ['主窗口未发送的草稿 · 第二版','小窗内独立的图片草稿 · 第二版'];
    await Promise.all([main.locator('#prompt').fill(finalDrafts[0]),quick.locator('#prompt').fill(finalDrafts[1])]);
    await expect.poll(async () => (await saved()).chats.filter(c => finalDrafts.includes(c.draft)).length).toBe(2);
    await expect.poll(async () => (await saved()).chats.filter(c => c.draftFiles?.[0]?.imageHash).length).toBe(2);
    const snapshot = await saved();
    const drafts = finalDrafts.map(s => snapshot.chats.find(c => c.draft === s));
    assert.notEqual(drafts[0].id,drafts[1].id);
    assert.deepEqual(drafts.map(c => c.providerId),['desk-a','quick-b']);
    await closeNative(quick); await app.close(); await launch();
    await expect(main.locator('#prompt')).toHaveValue(drafts[0].draft);
    quick = await showQuick();
    await expect(quick.locator('#prompt')).toHaveValue(drafts[1].draft);
    await expect(quick.locator('#currentModel')).toContainText('quick-b');
    for (const [i,draft] of drafts.entries()) {
      const loaded = await main.evaluate(att => window.cognix.loadImage(att),draft.draftFiles[0]);
      assert.equal(loaded.dataUrl.split(',')[1],png[i]);
    }
    await quick.locator('#companionMode').click();
    await expect(quick.locator('html')).toHaveAttribute('data-window-kind','mini');
    // Opening the same chat in main must preserve both original drafts.
    await quick.locator('#openInMain').click();
    await expect(main.locator('#prompt')).toHaveValue(drafts[1].draft);
    await act(main,'quick',drafts[1].id);
    await quick.locator('#send').click();
    await expect(quick.locator('#messages')).toContainText('正在生成测试回复。',{timeout:20000});
    await closeNative(quick);
    release();
    await expect(main.locator('#messages')).toContainText('COGNIX-OK-1',{timeout:20000});
    const current = async () => (await saved()).chats.find(c => c.id === drafts[1].id);
    await expect.poll(async () => (await current()).messages.at(-1)?.status).toBe('done');
    const first = (await current()).messages.filter(m => m.role === 'assistant');
    assert.equal(first.length,1); assert.ok(first[0].sessionId);
    assert.equal(first[0].text.split('COGNIX-OK-1').length - 1,1);
    await main.locator('#prompt').fill('继续这段对话 VERIFY_WINDOW_RESUME');
    await main.locator('#send').click();
    await expect(main.locator('#messages')).toContainText('COGNIX-OK-2',{timeout:20000});
    await expect.poll(async () => (await current()).messages.at(-1)?.status).toBe('done');
    const chat = await current();
    assert.equal(chat.messages.at(-1).sessionId,first[0].sessionId);
    assert.equal(chat.messages.at(-1).providerId,'quick-b');
    assert.equal(a.requests.length,0); assert.equal(b.requests.length,2);
    const entry = desktopEntry ? 'desktop IPC from hidden main window' : 'foreign foreground hotkey';
    console.log('PASS: '+entry+', native close, two independent image drafts/providers after restart, Mini/main handoff, complete unique background reply and native Codex resume.');
  } catch (error) {
    if (main && !main.isClosed()) {
      const snapshot = await saved().catch(() => null);
      console.error('Isolated draft summaries:',snapshot?.chats.map(chat => ({
        id:chat.id,title:chat.title,draft:chat.draft,connection:chat.providerId,
        imageNames:chat.draftFiles?.map(file=>file.name),
      })));
    }
    throw error;
  } finally {
    release();
    if (app) await app.close().catch(() => {});
    await Promise.all([a.close(),b.close()]);
    if (path.basename(profile).startsWith('cognix-quick-e2e-') && path.dirname(profile) === os.tmpdir())
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

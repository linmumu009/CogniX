'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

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

async function openFromExternalHotkey(app, defaultKey = false) {
  const proof = await app.evaluate(async ({BrowserWindow,globalShortcut},{script,defaultKey}) => {
    const [main] = BrowserWindow.getAllWindows();
    if (BrowserWindow.getAllWindows().length !== 1 || !main.isVisible())
      throw new Error('The isolated profile must start with one visible main window.');
    const hwnd = win => {
      const handle = win.getNativeWindowHandle();
      return (handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE()).toString();
    };
    const configure = key => main.webContents.executeJavaScript('window.cognix.desktop.update({hotkey:'+JSON.stringify(key)+'})');
    const settings = () => main.webContents.executeJavaScript('window.cognix.desktop.info().then(info => info.settings)');
    const initial = await settings();
    if (!initial.hotkeyActive || !globalShortcut.isRegistered(initial.hotkey)) throw new Error('Initial test shortcut is not registered.');
    const pause = ms => new Promise(resolve => setTimeout(resolve,ms));
    const waitFor = async (get,ms,message) => {
      const until = Date.now()+ms;
      do {
        const value = get();
        if (value) return value;
        await pause(40);
      } while (Date.now() < until);
      throw new Error(message);
    };
    // The visible app launches the external Windows process. IPC configures
    // the key, but only the external process can trigger this test's opening.
    main.focus();
    const child = process.getBuiltinModule('node:child_process').spawn('powershell.exe',
      ['-NoLogo','-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',script,'-MainHandle',hwnd(main)],
      {windowsHide:true,stdio:['pipe','pipe','pipe']});
    let errors = '', stage = 'RESERVED', key, quick, expired = false;
    const closed = new Promise(resolve => {
      child.once('error',error => {errors += error.message;});
      child.once('close',resolve);
    });
    child.stderr.setEncoding('utf8').on('data',chunk => {errors += chunk;});
    child.stdin.on('error',error => {errors += error.message;});
    const lines = process.getBuiltinModule('node:readline').createInterface({input:child.stdout});
    const command = value => child.stdin.write(value+'\n');
    const timer = setTimeout(() => {expired = true; child.kill();},45000);
    try {
      for await (const line of lines) {
        const reserved = /^RESERVED (2[1-4])$/.exec(line);
        if (stage === 'RESERVED' && reserved) {
          key = 'Ctrl+Alt+Shift+F'+reserved[1];
          const conflict = await configure(key).then(() => '',error => String(error.message));
          const current = await settings();
          if (!/占用|注册/.test(conflict) || current.hotkey !== initial.hotkey || !current.hotkeyActive ||
              !globalShortcut.isRegistered(initial.hotkey)) throw new Error('A real cross-process conflict did not retain the previous shortcut.');
          stage = 'RELEASED'; command('release');
        } else if (stage === 'RELEASED' && line === stage) {
          const result = await configure(key);
          if (result.hotkey !== key || !result.hotkeyActive || !globalShortcut.isRegistered(key) ||
              globalShortcut.isRegistered(initial.hotkey)) throw new Error('CogniX did not take over the released shortcut.');
          if (defaultKey) {
            const disabled = await configure('');
            if (disabled.hotkeyActive || globalShortcut.isRegistered(key))
              throw new Error('Disabling the shortcut left a live registration.');
            key = initial.hotkey;
            const restored = await configure(key);
            if (key !== 'Ctrl+Alt+Space' || restored.hotkey !== key || !restored.hotkeyActive || !globalShortcut.isRegistered(key))
              throw new Error('CogniX could not restore the default shortcut.');
          }
          stage = 'FOREGROUND'; command(defaultKey ? 'focus-default' : 'focus');
        } else if (stage === 'FOREGROUND' && line === stage) {
          main.close();
          await waitFor(() => !main.isDestroyed() && !main.isVisible(),3000,'Main HWND did not hide.');
          if (BrowserWindow.getAllWindows().length !== 1 || !globalShortcut.isRegistered(key))
            throw new Error('Unexpected window or missing registration before key injection.');
          stage = 'SENT'; command('send');
        } else if (stage === 'SENT' && line === stage) {
          quick = await waitFor(() => BrowserWindow.getAllWindows().find(win => win !== main && win.isVisible()),
            10000,'Windows accepted the keystrokes but CogniX did not show a second window.');
          stage = 'CONFIRMED'; command('check '+hwnd(quick));
        } else if (stage === 'CONFIRMED' && line === stage) {
          stage = 'done'; child.stdin.end();
        } else throw new Error('Unexpected hotkey helper response at '+stage+': '+line);
      }
      const code = await closed;
      if (code !== 0 || stage !== 'done') {
        const registration = stage === 'FOREGROUND' ? 'Cross-process conflict and rebind verified. '+
          (defaultKey ? 'Default disable and restore verified. ' : '') : '';
        throw new Error(registration+'Hotkey verification stopped at '+stage+' ('+(key || initial.hotkey)+'). '+
          (errors.trim() || (expired?'Hotkey helper timed out.':'Hotkey helper exited.')));
      }
      return {key,mainHwnd:hwnd(main),quickHwnd:hwnd(quick),contentsId:quick.webContents.id};
    } finally {
      clearTimeout(timer);
      if (stage !== 'done') child.kill();
      await closed;
    }
  },{script:path.join(__dirname,'verify-global-hotkey.ps1'),defaultKey});
  for (const page of app.windows()) {
    const handle = await app.browserWindow(page);
    let match;
    try {match = await handle.evaluate((win,id) => win.webContents.id === id,proof.contentsId);}
    finally {await handle.dispose();}
    if (!match) continue;
    await expect(page.locator('html')).toHaveAttribute('data-window-kind','quick');
    console.log('PASS: Windows rejected the externally occupied shortcut and CogniX registered it after release. '+
      (defaultKey ? 'The default key was disabled and restored. ' : '')+
      proof.key+' from the external foreground form raised Quick Chat HWND '+proof.quickHwnd+' above hidden main HWND '+proof.mainHwnd+'.');
    return page;
  }
  throw new Error('No Quick Chat renderer matches the native HWND accepted by Windows.');
}

async function verify() {
  const desktopEntry = process.argv.includes('--desktop-entry');
  const hotkeyOnly = process.argv.includes('--hotkey-only');
  const defaultKey = process.argv.includes('--default-hotkey');
  if (defaultKey && !hotkeyOnly) throw new Error('--default-hotkey requires --hotkey-only.');
  if (hotkeyOnly && desktopEntry) throw new Error('--hotkey-only requires the real Windows keyboard path.');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-quick-e2e-'));
  let release, app, main, a, b;
  const gate = new Promise(resolve => {release = resolve;});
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
    await openAdvancedModelPicker(win);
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
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:true,pet:false,notifications:false}));
    await launch();
    if (!hotkeyOnly) {
      a = await startProviderFixture();
      b = await startProviderFixture('openai-responses','v1',gate);
      for (const [id,gw] of [['desk-A',a],['quick-B',b]]) {
        await main.evaluate(d => window.cognix.providers.save(d),{
          id:id.toLowerCase(),name:id.toLowerCase(),baseUrl:gw.baseUrl,protocol:'openai-responses',
          apiKey:gw.apiKey,models:[{id:gw.model,name:gw.model}],
        });
      }
      await app.close(); await launch();
      await choose(main,'desk-a');
    }
    if (!desktopEntry) {
      const key = await main.evaluate(async useDefault => {
        const candidates = useDefault ? ['Ctrl+Alt+Space'] : [17,18,19,20].map(n => 'Ctrl+Alt+Shift+F'+n);
        for (const candidate of candidates) {
          try {if ((await window.cognix.desktop.update({hotkey:candidate})).hotkeyActive) return candidate;}
          catch (error) {if (!/占用|注册/.test(error.message)) throw error;}
        }
        return null;
      },defaultKey);
      assert.ok(key,'HOTKEY_ENVIRONMENT_UNAVAILABLE: '+(defaultKey ? 'Ctrl+Alt+Space is already occupied or refused by Windows. No keys sent.' :
        'Windows did not grant an initial test shortcut. No keys sent.'));
      if (hotkeyOnly) {await openFromExternalHotkey(app,defaultKey); return;}
    }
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
    if (!hotkeyOnly && main && !main.isClosed()) {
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
    await Promise.all([a?.close(),b?.close()]);
    if (path.basename(profile).startsWith('cognix-quick-e2e-') && path.dirname(profile) === os.tmpdir())
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}

verify().catch(error => {
  if (error.message.includes('HOTKEY_ENVIRONMENT_UNAVAILABLE:')) {
    console.error(error.message.split('\n')[0]);
    process.exitCode = 2;
  } else {
    console.error(error);
    process.exitCode = 1;
  }
});

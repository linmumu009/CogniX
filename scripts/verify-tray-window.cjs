'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const baseline = process.argv.includes('--baseline');
const withHotkey = process.argv.includes('--with-hotkey');
const output = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build/desktop-fixes-0.29/03'));
const exe = process.env.COGNIX_REVIEW_EXE || (baseline ? path.join(root,'dist/CogniX-0.28.0-win-x64/CogniX.exe') : null);
const mainTitle = '主窗验收对话';
const quickTitle = '小窗验收对话';
const mainDraft = '托盘验收：主窗的未发送草稿';
const quickDraft = '托盘验收：小窗的独立草稿';

async function verify() {
  assert.equal(process.platform,'win32');
  assert.ok(!baseline || !withHotkey,'Run the interactive hotkey check with the fixed build.');
  await fs.mkdir(output,{recursive:true});
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-tray-e2e-'));
  let app;
  const preferences = {hotkey:'',tray:true,pet:false,notifications:false,windowsIntegration:false,language:'zh-CN'};
  const launch = (...flags) => _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
    args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile,...flags],timeout:30000});
  try {
    const chat = (id,title) => ({id,title,harness:'qwen',model:'fixture-model',updated:12,messages:[]});
    await Promise.all([
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify(preferences)),
      fs.writeFile(path.join(profile,'desktop-views.json'),JSON.stringify({main:'main-chat',quick:'quick-chat'})),
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'main-chat',
        chats:[chat('main-chat',mainTitle),chat('quick-chat',quickTitle)]})),
    ]);
    app = await launch();
    const main = await app.firstWindow();
    await expect(main.locator('html')).toHaveAttribute('data-window-kind','main');
    await expect(main.locator('#startup')).toBeHidden();
    await expect(main.locator('#pageTitle')).toHaveText(mainTitle);
    assert.equal(await app.evaluate(({app}) => app.getPath('userData')),profile);
    const mainWindow = await app.browserWindow(main);
    const state = window => window.evaluate(win => ({hwnd:win.getNativeWindowHandle().toString('hex'),
      visible:win.isVisible(),minimized:win.isMinimized(),focused:win.isFocused()}));
    const hwnd = (await state(mainWindow)).hwnd;
    const count = () => app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().length);
    const shot = (name,page) => page.screenshot({path:path.join(output,name+'.png')});

    if (!baseline) {
      const actions = main.locator('#toggleSidebarTools');
      await expect(actions).toHaveAttribute('aria-expanded','false');
      for (const id of ['newChat','searchChats','newTemporaryChat']) await expect(main.locator('#'+id)).toBeVisible();
      await expect(main.locator('#openRemote')).toBeHidden();
      await shot('sidebar-collapsed',main);
      await actions.press('ArrowDown');
      await expect(main.locator('#openTasks')).toBeFocused();
      await expect(main.locator('#extraSidebarTools > button')).toHaveCount(5);
      await shot('sidebar-keyboard-expanded',main);
      await main.keyboard.press('Escape');
      await expect(actions).toHaveAttribute('aria-expanded','false');
      await expect(actions).toBeFocused();
      await main.keyboard.press('Control+Shift+P');
      await main.locator('#commandQuery').fill('资料库');
      await expect(main.locator('#commandOptions')).toContainText('资料库');
      await main.locator('#commandQuery').press('Enter');
      await expect(main.locator('#libraryDialog')).toBeVisible();
      await main.keyboard.press('Escape');
      await expect(main.locator('#libraryDialog')).toBeHidden();
      await expect(main.locator('#modal')).toBeHidden();
    }

    // Capture the application's real Tray and Menu during a settings toggle.
    // The hook is removed before testing; the installed click listener is production code.
    assert.equal(await main.evaluate(async () => (await window.cognix.desktop.info()).settings.tray),true);
    await main.evaluate(() => window.cognix.desktop.update({tray:false}));
    await app.evaluate(({Tray}) => {
      const setContextMenu = Tray.prototype.setContextMenu;
      Tray.prototype.setContextMenu = function(menu) {
        globalThis.trayAcceptance = {tray:this,menu};
        Tray.prototype.setContextMenu = setContextMenu;
        return setContextMenu.call(this,menu);
      };
    });
    assert.equal((await main.evaluate(() => window.cognix.desktop.update({tray:true}))).tray,true);
    if (!baseline) assert.equal(await app.evaluate(() => globalThis.trayAcceptance.menu.items[0].label),'打开主窗口');
    const clickTray = () => app.evaluate(() => globalThis.trayAcceptance.tray.emit('click'));
    const menuQuick = () => app.evaluate(() => {
      const item = globalThis.trayAcceptance.menu.items.find(entry => entry.label === '快速聊天');
      if (!item) throw new Error('Missing the Quick Chat item from the native tray menu.');
      item.click();
    });
    const minimize = async () => {
      await mainWindow.evaluate(win => win.minimize());
      await expect.poll(async () => (await state(mainWindow)).minimized).toBe(true);
    };
    const hide = async () => {
      await mainWindow.evaluate(win => win.close());
      await expect.poll(async () => (await state(mainWindow)).visible).toBe(false);
    };
    const checkMain = async (stage,windows) => {
      await expect.poll(() => state(mainWindow)).toEqual({hwnd,visible:true,minimized:false,focused:true});
      assert.equal(await count(),windows);
      await expect(main.locator('#pageTitle')).toHaveText(mainTitle);
      await expect(main.locator('#prompt')).toHaveValue(mainDraft);
      console.log('PASS: '+stage+' '+JSON.stringify(await state(mainWindow))+' windowCount='+windows);
    };

    await main.locator('#prompt').fill(mainDraft);
    await expect.poll(() => count()).toBe(1);
    await shot(baseline ? 'before-main' : 'after-main',main);
    await minimize();
    if (baseline) {
      const next = app.waitForEvent('window');
      await clickTray();
      const quick = await next;
      await expect(quick.locator('html')).toHaveAttribute('data-window-kind','quick');
      await expect(quick.locator('#startup')).toBeHidden();
      await expect(quick.locator('#prompt')).toBeVisible();
      const compact = await app.browserWindow(quick);
      await expect.poll(async () => (await state(compact)).visible).toBe(true);
      const result = {main:await state(mainWindow),quick:await state(compact),windowCount:await count()};
      assert.equal(result.main.minimized,true);
      assert.equal(result.windowCount,2);
      await shot('before-tray-click-quick',quick);
      console.log('REPRODUCED: Tray click event opens Quick Chat and leaves the original main HWND minimized. '+JSON.stringify(result));
      return;
    }

    await clickTray();
    await checkMain('Tray click restores minimized main.',1);
    await shot('after-tray-click-main',main);
    await clickTray();
    await checkMain('Repeated tray click reuses main.',1);

    await minimize();
    await mainWindow.evaluate(win => win.restore());
    await checkMain('Native restore of minimized main (BrowserWindow.restore; no taskbar click).',1);

    await hide();
    await clickTray();
    await checkMain('Tray click shows the main window hidden by native close.',1);

    await hide();
    const next = app.waitForEvent('window');
    await menuQuick();
    const quick = await next;
    const compact = await app.browserWindow(quick);
    const compactHwnd = (await state(compact)).hwnd;
    const checkCompact = async (kind,focused) => {
      await expect(quick.locator('html')).toHaveAttribute('data-window-kind',kind);
      await expect.poll(() => state(compact)).toEqual({hwnd:compactHwnd,visible:true,minimized:false,focused});
      await expect(quick.locator('#pageTitle')).toHaveText(quickTitle);
      await expect(quick.locator('#prompt')).toHaveValue(quickDraft);
    };
    await expect(quick.locator('html')).toHaveAttribute('data-window-kind','quick');
    await expect(quick.locator('#startup')).toBeHidden();
    await quick.locator('#prompt').fill(quickDraft);
    await checkCompact('quick',true);
    assert.equal((await state(mainWindow)).visible,false);
    console.log('PASS: Explicit item from the native tray menu opens Quick Chat and leaves main hidden (MenuItem callback).');

    await clickTray();
    await checkMain('Tray click focuses the hidden main after Quick Chat was active.',2);
    await checkCompact('quick',false);
    await quick.locator('#companionMode').click();
    await expect(quick.locator('html')).toHaveAttribute('data-window-kind','mini');
    await minimize();
    assert.equal((await state(compact)).visible,true);
    await clickTray();
    await checkMain('Tray click restores minimized main while the Mini window is visible.',2);
    await checkCompact('mini',false);
    await shot('after-main-with-mini',main);
    await shot('after-mini-retained',quick);

    if (withHotkey) {
      const shortcut = process.env.COGNIX_REVIEW_HOTKEY || 'Ctrl+Alt+Space';
      assert.equal((await main.evaluate(hotkey => window.cognix.desktop.update({hotkey}),shortcut)).hotkeyActive,true);
      await hide();
      // Send the real key chord to this isolated Mini window from the desktop.
      // A Playwright key event would bypass Windows global shortcut delivery.
      console.log('READY: press '+shortcut+' in the visible isolated Mini window.');
      await expect(quick.locator('html')).toHaveAttribute('data-window-kind','quick',{timeout:60000});
      await checkCompact('quick',true);
      assert.equal((await state(mainWindow)).visible,false);
      assert.equal(await count(),2);
      console.log('PASS: Windows delivered the explicit global shortcut to Quick Chat, reusing the Mini HWND.');
    }

    await app.close();app=null;
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({...preferences,tray:false}));
    for (const [flag,kind] of [['--quick-chat','quick'],['--mini','mini']]) {
      app = await launch(flag);
      const view = await app.firstWindow();
      await expect(view.locator('html')).toHaveAttribute('data-window-kind',kind);
      await expect(view.locator('#startup')).toBeHidden();
      await expect(view.locator('#prompt')).toHaveValue(quickDraft);
      assert.equal(await count(),1);
      await shot('cold-'+kind,view);
      try {
        if (kind==='quick') await view.locator('#prompt').press('Control+w');
        else {
          const handle=await app.browserWindow(view);
          try {await handle.evaluate(win=>win.close());} finally {await handle.dispose().catch(()=>{});}
        }
      } catch (error) {
        // A clean quit may close CDP before Playwright receives the key-up acknowledgement.
        if (!/(?:has been closed|Session closed|Target closed)/i.test(error.message)) throw error;
      }
      await expect.poll(()=>app.process().exitCode,{timeout:30000}).toBe(0);
      app=null;
    }
    app=await launch();
    const restarted=await app.firstWindow();
    await expect(restarted.locator('html')).toHaveAttribute('data-window-kind','main');
    await expect(restarted.locator('#pageTitle')).toHaveText(mainTitle);
    await expect(restarted.locator('#prompt')).toHaveValue(mainDraft);
    await shot('cold-main-restored',restarted);
    console.log('PASS: Quick Chat and Mini cold-start alone, close cleanly without a tray, restore their prior draft, and leave the main draft intact.');
  } finally {
    if (app) await app.close().catch(() => {});
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-tray-e2e-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

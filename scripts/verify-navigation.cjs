'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

// UI acceptance runs in a private profile. The floating shortcut and the two
// reserved test accelerators belong only to this Electron instance.
async function verify() {
  const base = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(base,'cognix-navigation-'));
  const errors = [];
  let app, win;
  const activeTab = () => win.getByRole('tab',{selected:true});
  const page = () => win.locator('#pageTitle');
  const button = (name, target = win) => target.getByRole('button',{name,exact:true});
  async function launch(...args) {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile,...args],cwd:base,timeout:30000});
    win = await app.firstWindow();
    win.on('pageerror',error => errors.push(error.message));
    await expect(win.locator('#windowTabs')).toBeVisible();
  }
  async function command(name, target = win) {
    await target.keyboard.press('Control+Shift+p');
    await target.locator('#commandQuery').fill(name);
    await expect(target.locator('#commandOptions [aria-selected=true]')).toContainText(name);
    await target.locator('#commandQuery').press('Enter');
  }
  async function sendLaunch(...args) {
    const exe = process.env.COGNIX_REVIEW_EXE;
    await execFile(exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      [...(exe ? [] : [root]),'--user-data-dir='+profile,...args], {cwd:base,windowsHide:true,timeout:15000});
  }
  async function whenWindow(kind) {
    let target;
    await expect.poll(async () => {
      for (const candidate of app.windows()) {
        if (await candidate.evaluate(() => document.documentElement.dataset.windowKind).catch(() => '') === kind) {
          target = candidate;return true;
        }
      }
      return false;
    }).toBe(true);
    return target;
  }
  const title = text => ({id:text,title:text,harness:'qwen',model:'test-model',messages:[{id:'q-'+text,role:'user',text:'选题'}],updated:12});
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:false,pet:false,notifications:false}));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'alpha',chats:[title('alpha'),title('beta')]}));
    await launch();
    await expect(page()).toHaveText('alpha');
    await button('beta').click();
    await expect(page()).toHaveText('beta');
    await win.keyboard.press('Alt+ArrowLeft');await expect(page()).toHaveText('alpha');
    await win.locator('#navForward').click();await expect(page()).toHaveText('beta');
    await win.keyboard.press('Control+t');await expect(win.getByRole('tab')).toHaveCount(2);
    await expect(activeTab()).toHaveText('新对话');
    await win.keyboard.press('Control+Tab');await expect(activeTab()).toHaveText('beta');
    await win.keyboard.press('Control+Shift+Tab');await expect(activeTab()).toHaveText('新对话');
    await win.keyboard.press('Control+w');await expect(win.getByRole('tab')).toHaveCount(1);
    await expect(page()).toHaveText('beta');
    await win.locator('#newTab').click();await button('alpha').click();await expect(activeTab()).toHaveText('alpha');
    await app.close();app=null;
    await launch();await expect(win.getByRole('tab')).toHaveCount(2);await expect(activeTab()).toHaveText('alpha');
    await win.getByRole('tab',{name:'beta'}).click();await expect(page()).toHaveText('beta');

    // Test the link payload without modifying the user's system clipboard.
    await win.evaluate(() => {navigator.clipboard.writeText = async text => {window.observedLink = text;};});
    await command('复制当前对话链接');
    await expect.poll(() => win.evaluate(() => window.observedLink)).toBe('cognix://chat/beta');
    await sendLaunch('cognix://chat/alpha');await expect(page()).toHaveText('alpha');
    await expect(win.getByRole('tab')).toHaveCount(2);
    await sendLaunch('cognix://chat/no-longer-here');await expect(win.locator('#notice')).toContainText('已删除');
    await expect(page()).toHaveText('alpha');
    await win.getByRole('tab',{name:'beta'}).click();
    await command('在独立窗口打开');
    const other = await whenWindow('window');
    await expect(other.locator('#pageTitle')).toHaveText('beta');
    const {chooseChatPreset} = require('./sidebar-actions-fixture.cjs');
    const matchedHarness = await other.locator('#newChatPresets').count() ? await other.locator('#currentHarness').textContent() : 'Codex';
    await chooseChatPreset(other,'codex');await expect(other.locator('#currentHarness')).toHaveText(matchedHarness);
    await expect(other.locator('#welcome h1')).toContainText('代码');await expect(page()).toHaveText('beta');
    await command('打开 Mini',other);
    const mini = await whenWindow('mini');
    await expect(mini.locator('#openInMain')).toBeVisible();await expect(mini.locator('#windowTabs')).toBeHidden();
    await mini.locator('#companionMode').click();await expect(mini.locator('html')).toHaveAttribute('data-window-kind','quick');
    await mini.locator('#openInMain').click();await expect(win.locator('#welcome h1')).toContainText('代码');
    await chooseChatPreset(win,'chat');await expect(win.locator('#welcome h1')).toContainText('今天');
    await win.evaluate(() => window.cognix.projectsChange({type:'create',name:'导航测试项目'}));
    await chooseChatPreset(win,'work');
    await expect(win.locator('#projectsDialog')).toBeVisible();
    await win.locator('#projectPicker').selectOption({label:'导航测试项目'});
    await button('进入项目对话').click();await expect(win.locator('#composerProject span')).toHaveText('导航测试项目');
    assert.equal(await win.evaluate(() => selected().scene),'work');

    await command('桌面设置');
    await win.locator('#preference-category-shell').click();
    const shortcut = win.locator('#globalShortcut'), feedback=win.locator('#modal .connection-status');
    const reserved = await app.evaluate(({globalShortcut}) => {
      for (const suffix of ['F21','F22','F23','F24']) {
        const key = 'Ctrl+Alt+Shift+'+suffix;
        if (globalShortcut.register(key,() => {})) return key;
      }
      return null;
    });
    assert.ok(reserved,'需要一个空闲的全局测试快捷键');
    await shortcut.fill(reserved);await button('保存快捷键').click();await expect(feedback).toContainText(/占用|注册/);
    await expect(shortcut).toHaveValue('');
    await app.evaluate(({globalShortcut},key) => globalShortcut.unregister(key),reserved);
    await shortcut.fill(reserved);await button('保存快捷键').click();await expect(feedback).toContainText('已保存');
    assert.equal(await win.evaluate(async () => (await window.cognix.desktop.info()).settings.hotkeyActive),true);
    await shortcut.fill('');await button('保存快捷键').click();
    await expect.poll(() => win.evaluate(async () => (await window.cognix.desktop.info()).settings.hotkey)).toBe('');
    await win.getByRole('switch',{name:'浮动伙伴'}).check();
    await expect.poll(() => app.windows().some(page => page.url().endsWith('/pet.html'))).toBe(true);
    const pet = app.windows().find(page => page.url().endsWith('/pet.html'));
    await mini.evaluate(() => window.cognix.desktop.action({type:'hide'}));
    const companion = await app.browserWindow(mini);
    const companionVisible = () => companion.evaluate(window => window.isVisible());
    await expect.poll(companionVisible).toBe(false);
    await pet.getByRole('button',{name:'打开快速聊天'}).click();
    await expect.poll(companionVisible).toBe(true);
    // A screensaver can disallow native topmost windows. Keep exact-window
    // hide/show verifiable there, while the normal desktop still checks Z-order.
    if (!process.argv.includes('--visibility-only')) {
      await expect.poll(() => companion.evaluate(window => window.isAlwaysOnTop())).toBe(true);
    } else console.log('Verified the compact window by native handle. Foreground Z-order was not tested.');
    await companion.dispose();
    await win.bringToFront();
    await win.getByRole('switch',{name:'浮动伙伴'}).uncheck();
    await expect.poll(() => app.windows().some(page => page.url().endsWith('/pet.html'))).toBe(false);
    await app.close();app=null;
    await launch('cognix://chat/alpha');
    await expect(page()).toHaveText('alpha');
    await expect(activeTab()).toHaveText('alpha');
    await expect(win.getByRole('tab',{name:'alpha'})).toHaveCount(1);

    const requested = path.join(profile,'中文 工作目录');
    await fs.mkdir(requested);
    const canonical = await fs.realpath(requested);
    const before = await win.evaluate(() => window.cognix.loadState());
    // Replace only the native user decision; the second process, IPC dispatch,
    // path validation, persistence and renderer navigation are production code.
    await app.evaluate(({dialog},requested) => {
      const original=dialog.showMessageBox.bind(dialog);
      globalThis.folderPrompts=[];
      dialog.showMessageBox = async (win,options) => {
        if (options?.title !== '使用工作目录' || options.detail !== requested) return original(win,options);
        globalThis.folderPrompts.push(options.detail);
        return {response:globalThis.folderPrompts.length===1 ? 1 : 0};
      };
    },requested);
    const approved = async () => {
      try {return JSON.parse(await fs.readFile(path.join(profile,'approved-folders.json'),'utf8'));}
      catch (e) {if (e.code === 'ENOENT') return [];throw e;}
    };
    await sendLaunch('--open-dir',requested);
    await expect.poll(() => app.evaluate(() => globalThis.folderPrompts.length)).toBe(1);
    assert.equal((await approved()).includes(canonical),false);
    assert.equal((await win.evaluate(()=>window.cognix.loadState())).chats.length,before.chats.length);
    await expect(page()).toHaveText('alpha');
    await sendLaunch('--open-dir',requested);
    await expect(win.locator('#pickFolder')).toHaveAttribute('title',canonical);
    assert.equal(await win.evaluate(() => selected().scene),'codex');
    await expect.poll(async () => {
      const {chats} = await win.evaluate(()=>window.cognix.loadState());
      return chats.filter(c => c.cwd === canonical && c.scene === 'codex').length;
    }).toBe(1);
    assert.equal((await approved()).includes(canonical),true);
    assert.equal(await app.evaluate(() => globalThis.folderPrompts.length),2);
    assert.deepEqual(errors,[]);
    console.log('PASS: tab history and restart, keyboard palette, scenarios, independent/compact window handoff, cold and second-instance deep links, --open-dir cancel/consent from another cwd, shortcut conflict/recovery, floating companion click.');
  } finally {
    if (app) await app.close().catch(() => {});
    const target=await fs.realpath(profile);
    if (path.dirname(target)===base && path.basename(target).startsWith('cognix-navigation-')) {
      await fs.rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

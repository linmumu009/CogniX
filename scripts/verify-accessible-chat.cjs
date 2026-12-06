'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const root = path.resolve(__dirname,'..');
const tests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = tests('playwright');
const {expect} = tests('playwright/test');

async function verify() {
  const base = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(base,'cognix-accessible-'));
  const fixture = await startProviderFixture();
  const exe = process.env.COGNIX_REVIEW_EXE;
  let app, main;
  async function launch() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--force-renderer-accessibility','--user-data-dir='+profile],timeout:30000});
    main = await app.firstWindow();
    await expect(main.locator('html')).toHaveAttribute('data-window-kind','main');
  }
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:false}));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,chats:[],selected:null,
      modelDefaults:{codex:{model:fixture.model,providerId:'keyboard-test',providerRevision:''}}}));
    // Only the isolated loopback provider is used by the selected Codex harness.
    await launch();
    await main.evaluate(d => window.cognix.providers.save(d),{id:'keyboard-test',name:'资料库',protocol:'openai-responses',
      baseUrl:fixture.baseUrl,apiKey:fixture.apiKey,models:[{id:fixture.model,name:fixture.model}]});
    await app.close();await launch();
    const opened = app.waitForEvent('window');
    await main.keyboard.press('Control+Shift+n');
    const peer = await opened;
    await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window');
    await peer.keyboard.press('Control+,');
    const peerSetting = name => peer.locator('#pref-'+name);
    await expect(peerSetting('theme')).toBeFocused();
    await main.bringToFront();
    await main.keyboard.press('Control+,');
    await expect(main.locator('#pref-theme')).toBeFocused();
    const mainSetting = name => main.locator('#pref-'+name);
    await mainSetting('theme').selectOption('dark');
    await mainSetting('fontSize').selectOption('large');
    await mainSetting('contrast').selectOption('high');
    await mainSetting('motion').selectOption('reduced');
    await main.locator('#preference-category-input').click();
    await mainSetting('language').selectOption('en');
    await peer.locator('#preference-category-input').click();
    await peerSetting('sendKey').selectOption('ctrl-enter');
    await expect(mainSetting('sendKey')).toHaveValue('ctrl-enter');
    await expect(peerSetting('theme')).toHaveValue('dark');
    await expect(peer.locator('html')).toHaveAttribute('lang','en');
    await expect(peer.locator('html')).toHaveAttribute('data-high-contrast','true');
    await expect(peer.locator('html')).toHaveAttribute('data-reduced-motion','true');
    await expect(peer.locator('#desktopSettings')).toHaveAccessibleName('Desktop settings');
    await expect(main.locator('#currentModel')).toContainText('资料库');
    await app.close();await launch();
    await expect(main.locator('html')).toHaveAttribute('lang','en');
    await expect(main.locator('html')).toHaveAttribute('data-font-size','large');
    await expect(main.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect(main.locator('#sendKeyHint')).toContainText('Ctrl+Enter');

    // All interactions from new-chat through reading and returning are keys.
    await main.keyboard.press('Shift+F6');
    await main.keyboard.insertText('preserve earlier draft');
    await main.keyboard.press('Control+Shift+o');
    const input = main.locator('#prompt');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('');
    await main.keyboard.insertText('资料库');
    await main.keyboard.press('Enter');
    await main.keyboard.insertText('keyboard conversation');
    await expect(input).toHaveValue('资料库\nkeyboard conversation');
    assert.equal(fixture.requests.length,0);
    await main.keyboard.press('Control+Enter');
    const reply = main.locator('#messages .assistant');
    await expect(reply).toContainText('COGNIX-OK-1',{timeout:30000});
    await expect(main.locator('#announcer')).toContainText(/F6/);
    await main.keyboard.press('F6');
    await expect(reply).toBeFocused();
    await expect(reply).toHaveAccessibleName(/Codex/);
    await expect(reply).toHaveAccessibleDescription(/COGNIX-OK-1/);
    const cdp = await main.context().newCDPSession(main);
    const {nodes} = await cdp.send('Accessibility.getFullAXTree');
    assert.ok(nodes.some(node => node.role?.value === 'article' && node.description?.value.includes('COGNIX-OK-1') &&
      node.properties?.some(p => p.name === 'focused' && p.value.value)));
    await cdp.detach();
    if (process.platform === 'win32') {
      const window = await app.browserWindow(main);
      const hwnd = await window.evaluate(win => win.getNativeWindowHandle().readBigUInt64LE().toString());
      await window.dispose();
      const {stdout} = await exec('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',
        path.join(__dirname,'verify-reply-accessibility.ps1'),'-WindowHandle',hwnd],{windowsHide:true,timeout:22000});
      console.log(stdout.trim());
    }
    await main.keyboard.press('Shift+F6');
    await expect(input).toBeFocused();
    await expect(main.locator('.user .bubble')).toHaveText('资料库\nkeyboard conversation');
    assert.equal(fixture.requests.length,1);
    console.log('PASS: preferences synchronize between two settings panels and survive restart; keyboard-only new chat, newline, send via Codex, accessible reply, return to input.');
  } finally {
    await app?.close().catch(() => {});
    await fixture.close();
    if (path.dirname(profile) === base && path.basename(profile).startsWith('cognix-accessible-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

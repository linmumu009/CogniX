'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const executable = process.env.COGNIX_REVIEW_EXE;
const development = process.env.COGNIX_TEST_ELECTRON_EXE;
const output = path.join(root,'build','qa-brand',executable ? 'portable' : 'source');

async function imageLoads(locator,pathname) {
  await expect(locator).toHaveCSS('background-image',new RegExp('/brand/'+pathname.replaceAll('.','\\.')+'"?\\)$'));
  await locator.evaluate(async node => {
    const img = new Image();
    img.src = getComputedStyle(node).backgroundImage.slice(5,-2);
    await img.decode();
    if (!img.naturalWidth) throw new Error('Brand image failed to load');
  });
}

async function capture(app,page,filename) {
  const native = await app.browserWindow(page);
  try {
    await native.evaluate(async (win,file) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty brand screenshot');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(output,filename));
  } finally {await native.dispose();}
}

async function verify() {
  await fs.mkdir(output,{recursive:true});
  const profile = await fs.mkdtemp(path.join(output,'profile-'));
  let app;
  const errors = [];
  const watch = page => page.on('pageerror',error => errors.push(error.message));
  const launch = async () => {
    app = await _electron.launch({executablePath:executable || development || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(executable ? [] : [root]),'--user-data-dir='+profile],timeout:45000});
    const page = await app.firstWindow();
    watch(page);
    await expect(page.locator('#startup')).toBeHidden({timeout:30000});
    return page;
  };
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      firstConnectionConfigured:true,theme:'light',language:'zh-CN',hotkey:'',tray:true,pet:false,notifications:false,motion:'reduced',
    }));
    const page = await launch();
    const headerMark = target => target.locator('#workspaceHeader .brand-art-mark');
    await expect(page.locator('html')).toHaveAttribute('data-brand-preset','01');
    await imageLoads(headerMark(page),'01/mark-light.svg');
    await expect(headerMark(page)).toHaveCSS('width','18px');
    await expect(page.locator('#layout .brand-art-lockup,#welcome .brand-art-mark')).toHaveCount(0);
    await capture(app,page,'quiet-home.png');
    const peerOpening = app.waitForEvent('window');
    await page.evaluate(() => window.cognix.desktop.action({type:'window'}));
    const peer = await peerOpening;
    watch(peer);
    await expect(peer.locator('#startup')).toBeHidden();
    const browserOpening = app.waitForEvent('window');
    await page.locator('#openBrowser').click();
    const browser = await browserOpening;
    watch(browser);
    await expect(browser.locator('#newPage h1')).toHaveText('新标签页');
    await app.evaluate(({BrowserWindow,Tray}) => {
      globalThis.brandChanges = [];
      for (const [prototype,method] of [[BrowserWindow.prototype,'setIcon'],[BrowserWindow.prototype,'setAppDetails'],[Tray.prototype,'setImage']]) {
        const update = prototype[method];
        prototype[method] = function (icon) {
          const result = update.call(this,icon);
          globalThis.brandChanges.push({method,icon});
          return result;
        };
      }
    });
    await page.keyboard.press('Control+,');
    const select = page.getByLabel('品牌标识',{exact:true});
    const preview = page.locator('.preference-brand-preview');
    await expect(select).toHaveValue('01');
    await expect(select.locator('option')).toHaveCount(4);
    await capture(app,page,'01-titanium-light.png');
    for (const theme of ['dark','light']) {
      await page.locator('#pref-theme').selectOption(theme);
      await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
      for (const id of ['00','01','02','03']) {
        await select.selectOption(id);
        const mark = id === '00' ? 'mark.svg' : `mark-${theme}.svg`;
        const icon = id === '00' ? 'app-icon.svg' : `app-icon-${theme}.svg`;
        await imageLoads(preview.locator('.brand-art-lockup'),`${id}/lockup-${theme}.svg`);
        await imageLoads(preview.locator('.brand-art-icon'),`${id}/${icon}`);
        await imageLoads(headerMark(peer),`${id}/${mark}`);
        await imageLoads(browser.locator('#brand .brand-art-mark'),`${id}/${mark}`);
        if (id === '02' && theme === 'dark') await capture(app,page,'02-mono-dark.png');
      }
    }
    const changes = await app.evaluate(() => globalThis.brandChanges);
    for (const method of ['setIcon','setImage']) {
      assert.ok(changes.some(item => item.method === method && /brand[\\/]03[\\/]app-icon-dark\.ico$/.test(item.icon)),method);
      assert.ok(changes.some(item => item.method === method && /brand[\\/]00[\\/]app-icon\.ico$/.test(item.icon)),method);
    }
    const details = changes.find(item => item.method === 'setAppDetails' && /brand[\\/]03[\\/]app-icon-dark\.ico$/.test(item.icon.appIconPath))?.icon;
    assert.equal(details?.appId,'CogniX.Workspace');
    assert.equal(details?.relaunchDisplayName,'CogniX');
    assert.ok(details.relaunchCommand.includes('--user-data-dir='+profile));
    await app.close();app = null;
    const restarted = await launch();
    await imageLoads(headerMark(restarted),'03/mark-light.svg');
    await restarted.keyboard.press('Control+,');
    await expect(restarted.getByLabel('品牌标识',{exact:true})).toHaveValue('03');
    assert.deepEqual(errors,[]);
    console.log('PASS: default 01, all four brands in both themes, live browser, window and tray updates, and restart persistence.');
  } finally {
    await app?.close();
    const verified = await fs.realpath(profile);
    if (path.dirname(verified) === await fs.realpath(output) && path.basename(verified).startsWith('profile-'))
      await fs.rm(verified,{force:true,recursive:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

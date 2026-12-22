'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const shots = path.join(root,'build','qa-settings-search');
const wait = {timeout:45000};

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-settings-search-'));
  const fixture = await startProviderFixture();
  let app, win;
  try {
    const preferences = {theme:'light',language:'zh-CN',tray:false,pet:false,hotkey:'',notifications:false,
      notificationLevel:'attention',motion:'reduced'};
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify(preferences));
    const codexHome = path.join(profile,'codex');
    const harnesses = path.join(profile,'harnesses');
    const previous = path.join(harnesses,'.previous-codex');
    const launchers = path.join(harnesses,'launchers');
    await Promise.all([fs.mkdir(codexHome),fs.mkdir(previous,{recursive:true}),fs.mkdir(launchers,{recursive:true}),fs.mkdir(shots,{recursive:true})]);
    const exe = process.env.COGNIX_REVIEW_EXE;
    const bundle = exe ? path.join(path.dirname(exe),'resources','harnesses') : path.join(root,'build','harnesses');
    // Install an already bundled CLI into this test profile. The prior-version
    // marker exposes the genuine rollback control without running a rollback.
    await fs.cp(path.join(bundle,'codex'),path.join(harnesses,'codex'),{recursive:true});
    await fs.copyFile(path.join(bundle,'launchers','codex.cjs'),path.join(launchers,'codex.cjs'));
    await fs.writeFile(path.join(previous,'distribution.json'),JSON.stringify({id:'codex',version:'0.116.0'}));
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile,'--force-device-scale-factor=1'],
      env:{...process.env,CODEX_HOME:codexHome},timeout:45000});
    const page = await app.firstWindow();
    win = await app.browserWindow(page);
    assert.equal(await app.evaluate(({app}) => app.getPath('userData')),profile);
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    const modal = page.locator('#modal');
    const search = modal.getByRole('searchbox');
    const content = modal.locator('.preference-content');
    const list = modal.locator('#settings-search-results');
    const scope = () => modal.locator('.preference-group:visible > .preference-scope');
    const matching = label => list.getByRole('button',{name:label});
    const resultBack = () => modal.getByRole('button',{name:/^返回搜索结果$|^Back to search results$/});

    async function resize(width,height) {
      await win.evaluate((window,size) => {window.setMinimumSize(300,300); window.setContentSize(...size);},[width,height]);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    }
    async function capture(file) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await win.evaluate(async (window,target) => {
        const frame = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (frame.isEmpty()) throw new Error('Empty settings search screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(target,frame.toPNG());
      },path.join(shots,file+'.png'));
    }
    async function lookup(term,name) {
      await page.keyboard.press('Control+f');
      await expect(search).toBeFocused();
      await search.fill(term);
      await expect(matching(name)).toBeVisible();
    }
    const assertFits = async () => assert.ok(await modal.evaluate(el => {
      const box = el.getBoundingClientRect();
      const panel = el.querySelector('.preference-content');
      return box.left >= 0 && box.right <= innerWidth+1 && box.top >= 0 && box.bottom <= innerHeight+1 &&
        el.scrollWidth <= el.clientWidth+1 && panel.scrollWidth <= panel.clientWidth+1;
    }));

    await resize(1200,800);
    await expect.poll(() => page.evaluate(async () => {
      const versions = await window.cognix.listHarnesses();
      return versions.find(row=>row.id==='codex')?.update?.previousVersion;
    }),wait).toBe('0.116.0');
    await page.locator('#desktopSettings').click();
    await expect(search).toHaveAccessibleName('搜索设置');
    const originalSize = await modal.boundingBox();
    const border = () => search.evaluate(el => {
      const css = getComputedStyle(el);
      return [css.borderColor,css.outlineStyle,css.boxShadow];
    });
    const resting = await border();
    await search.click();
    assert.deepEqual(await border(),resting,'mouse focus should keep the search field border');
    await search.fill('字体');
    assert.deepEqual(await border(),resting);
    await expect(matching(/^界面字体方案/)).toBeVisible();
    await capture('01-zh-font-results');
    await search.press('ArrowDown');
    await expect(matching(/^界面字体方案/)).toBeFocused();
    // The shared appearance page adds more font controls to this result set.
    await expect(matching(/^内容字体 /)).toBeVisible();
    await expect(matching(/^代码字体 /)).toBeVisible();
    const fontResults=await list.locator('button').allTextContents();
    const categoryIndex=fontResults.findIndex(name=>name.startsWith('字体和语言'));
    assert.ok(categoryIndex>0);
    for (let i=0;i<categoryIndex;i++) await page.keyboard.press('ArrowDown');
    await expect(matching(/^字体和语言/)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(matching(/^界面字号/)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(modal.locator('#pref-fontSize')).toBeFocused();
    await expect(modal.locator('#pref-fontSize')).toHaveValue('10.5');
    await expect(modal.locator('#preference-category-input')).toHaveAttribute('aria-current','page');
    await expect(scope()).toHaveText('本机 · 所有窗口');
    assert.deepEqual(await modal.boundingBox(),originalSize);
    await resultBack().press('Enter');
    await expect(search).toHaveValue('字体');
    await expect(matching(/^界面字号/)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).toBeFocused();
    await expect(list).toBeHidden();
    await search.press('Enter');
    await expect(list).toBeHidden();
    await expect(search).toBeFocused();

    await lookup('通知',/^任务通知 /);
    await search.press('Enter');
    const toggle = modal.locator('#pref-notifications');
    await expect(toggle).toBeFocused();
    await expect(toggle).not.toBeChecked();
    await expect(modal.locator('#pref-notificationLevel')).toHaveValue('attention');
    await expect(toggle).toHaveCSS('outline-style','solid');
    await capture('02-notification-target');

    await lookup('密钥',/^API 密钥/);
    await search.press('Enter');
    const key = modal.getByLabel('API 密钥',{exact:true});
    await expect(key).toBeFocused(wait);
    await expect(key).toHaveValue('');
    await expect(scope()).toHaveText('所选供应商 · 可跨项目使用');
    await capture('03-api-key-target');
    await modal.getByLabel('显示名称',{exact:true}).fill('未保存的连接');
    await lookup('字体',/^界面字体方案/);
    await search.press('Enter');
    await modal.locator('#preference-category-providers').click();
    await expect(modal.getByLabel('显示名称',{exact:true})).toHaveValue('未保存的连接');
    assert.deepEqual(await modal.boundingBox(),originalSize);

    await lookup('回退',/^CLI 版本回退/);
    await search.press('Enter');
    const rollback = modal.locator('[data-operation=rollback][data-harness=codex]');
    await expect(rollback).toBeFocused();
    await expect(rollback).toContainText('0.116.0');
    await expect(scope()).toHaveText('本机 · 所选智能体');
    await capture('04-rollback-target');
    const found = await page.evaluate(() => window.cognix.providers.list());
    assert.equal(found.filter(row=>row.kind!=='chatgpt').length,0,'search must not save the provider draft');

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await page.evaluate(({baseUrl,apiKey,model}) => window.cognix.providers.save({id:'settings-search-fixture',
      name:'Local gateway',baseUrl,apiKey,protocol:'openai-responses',models:[{id:model}]}),
    {baseUrl:fixture.baseUrl,apiKey:fixture.apiKey,model:fixture.model});
    await page.keyboard.press('Control+,');
    await expect(search).toBeVisible();
    await expect(search).toHaveValue('');
    await lookup('密钥',/^API 密钥/);
    await search.press('Enter');
    await expect(key).toBeFocused(wait);
    await expect(key).toHaveValue('');
    await expect(modal.getByLabel('显示名称',{exact:true})).toHaveValue('Local gateway');

    await resize(440,570);
    await page.evaluate(() => window.cognix.desktop.update({language:'en',theme:'dark'}));
    await expect(search).toHaveAccessibleName('Search settings');
    await modal.locator('#preference-category-shell').press('Enter');
    await content.evaluate(node => {node.scrollTop = node.scrollHeight;});
    const originalScroll = await content.evaluate(node=>node.scrollTop);
    assert.ok(originalScroll>0);
    await lookup('notification',/^Task notifications/);
    await capture('05-narrow-en-search');
    await assertFits();
    await search.press('ArrowDown');
    await expect(matching(/^Task notifications/)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toggle).toBeFocused();
    await resultBack().press('Enter');
    await page.keyboard.press('Escape');
    assert.equal(await content.evaluate(node=>node.scrollTop),originalScroll);
    await lookup('global shortcut',/^Global shortcut/);
    await search.press('Enter');
    await expect(modal.locator('#globalShortcut')).toBeFocused();
    await expect(modal.locator('#globalShortcut')).toHaveAccessibleDescription(/System-wide on this device/);
    await capture('06-narrow-en-shortcut');
    await assertFits();
    await search.fill('no result fixture');
    await expect(list.getByRole('status')).toHaveText('No matching settings.');
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await fs.unlink(path.join(previous,'distribution.json'));
    await page.keyboard.press('Control+,');
    await modal.locator('#preference-category-agents').click();
    await modal.getByRole('button',{name:'Check again',exact:true}).click();
    await expect(rollback).toHaveCount(0,wait);
    await lookup('rollback',/^Roll back CLI version/);
    await search.press('Enter');
    await expect(modal.locator('#settings-section-agents-title')).toBeFocused();
    await expect(modal.locator('.desktop-preferences > .settings-feedback')).toContainText('when a previous version is available');
    assert.deepEqual(errors,[]);
    const saved = JSON.parse(await fs.readFile(path.join(profile,'desktop-navigation.json'),'utf8'));
    assert.equal(saved.notificationLevel,'attention');
    assert.equal(saved.notifications,false);
    assert.equal(saved.hotkey,'');
    console.log('PASS: settings search, keyboard focus, saved/empty provider routes, real rollback entry, restored results and scroll, older preferences, narrow EN and both themes.');
  } finally {
    await win?.dispose();
    await app?.close();
    await fixture.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-settings-search-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

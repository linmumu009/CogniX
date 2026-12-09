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
const wait = {timeout:45000};
const output = path.join(root,'build','qa-model-settings-navigation');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-settings-navigation-'));
  const gateway = await startProviderFixture();
  let app, window;
  try {
    const codex = path.join(profile,'codex');
    await Promise.all([fs.mkdir(codex),fs.mkdir(output,{recursive:true}),
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({theme:'light',language:'zh-CN',
        hotkey:'',notifications:false,tray:false,pet:false,motion:'reduced'}))]);
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile,'--force-device-scale-factor=1'],
      env:{...process.env,CODEX_HOME:codex},timeout:45000});
    const page = await app.firstWindow();
    window = await app.browserWindow(page);
    assert.equal(await app.evaluate(({app}) => app.getPath('userData')),profile);
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    const modal = page.locator('#modal'), shell = modal.locator('.desktop-preferences');
    const settings = page.locator('#desktopSettings');
    const prompt = page.locator('#prompt');
    const first = page.locator('#firstConnection');
    const start = modal.locator('#setupModelSettings');
    const accountLink = modal.locator('#setupChatGPT');
    const search = modal.locator('#settingsSearch');
    const category = id => modal.locator('#preference-category-'+id);
    const providerPage = () => expect(category('providers')).toHaveAttribute('aria-current','page');
    const button = name => modal.getByRole('button',{name,exact:true});
    const escape = () => page.keyboard.press('Escape');
    const draft = '未发送草稿\n保留这一行。';

    async function resize(width,height) {
      await window.evaluate((win,size) => {win.setMinimumSize(300,300);win.setContentSize(...size);},[width,height]);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    }
    async function shot(name) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await window.evaluate(async (win,file) => {
        const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty settings navigation screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(output,name+'.png'));
    }
    async function providerIs(id) {
      await providerPage();
      await expect(modal.locator('.connection-nav-item[aria-current=true]')).toHaveAttribute('data-id',id,wait);
    }

    await resize(1240,850);
    await expect(first).toBeVisible(wait);
    for (const [id,name] of [['alpha','本地验收 Alpha'],['beta','本地验收 Beta']]) {
      await page.evaluate(row => window.cognix.providers.save(row),{id,name,baseUrl:gateway.baseUrl,
        apiKey:gateway.apiKey,protocol:'openai-responses',models:[{id:gateway.model},{id:'spare-model'}]});
    }
    await prompt.fill(draft);
    await first.press('Enter');
    await expect(modal.locator('.settings-setup')).toHaveAttribute('aria-busy','false',wait);
    const manual = modal.locator('#setupNativeModel');
    const remember = modal.locator('.context-checkbox input');
    await expect(manual).toBeEditable(wait);
    await manual.fill('local-model-id ');
    await expect(manual).toHaveValue('local-model-id ');
    await remember.uncheck();
    await accountLink.press('Enter');
    await providerIs('chatgpt:signin');
    await search.fill('主题');
    await expect(modal.locator('#settings-search-results')).toBeVisible();
    await escape();
    await expect(search).toBeFocused();
    await escape();
    await expect(accountLink).toBeFocused(wait);
    await expect(manual).toHaveValue('local-model-id ');
    await expect(remember).not.toBeChecked();
    await expect(prompt).toHaveValue(draft);
    await shot('01-setup-return-focus');
    await modal.getByLabel('模型连接',{exact:true}).selectOption('beta');
    await modal.getByLabel('连接中的模型',{exact:true}).selectOption('spare-model');
    await start.press('Enter');
    await providerIs('beta');
    await button('返回').press('Enter');
    await expect(start).toBeFocused(wait);
    await expect(modal.getByLabel('连接中的模型',{exact:true})).toHaveValue('spare-model');
    await expect(remember).not.toBeChecked();
    await modal.locator('#setupFinish').press('Enter');
    await expect(modal).toBeHidden(wait);
    await expect(prompt).toHaveValue(draft);
    await expect(prompt).toBeFocused();

    // The nested route keeps the actual settings shell and the originating search result.
    await settings.press('Enter');
    const originalBounds = await modal.boundingBox();
    await search.fill('连接修复');
    const repairResult = modal.locator('#settings-search-results').getByRole('button',{name:/^连接修复/});
    await repairResult.press('Enter');
    const repairAgents = modal.locator('#repairManageClis'), agentModels = modal.locator('#manageProviders');
    await expect(repairAgents).toBeFocused();
    await repairAgents.press('Enter');
    await agentModels.press('Enter');
    await providerIs('beta');
    assert.deepEqual(await modal.boundingBox(),originalBounds);
    await escape();
    await expect(agentModels).toBeFocused();
    await escape();
    await expect(repairAgents).toBeFocused();
    await button('返回搜索结果').press('Enter');
    await expect(repairResult).toBeFocused();
    await repairResult.press('Enter');
    await modal.locator('#repairConnection').selectOption('alpha');
    await modal.locator('#repairModel').selectOption('spare-model');
    const repair = modal.locator('#repairEdit');
    await repair.press('Enter');
    await providerIs('alpha');
    await expect(button('返回')).toBeVisible();
    await escape();
    await expect(repair).toBeFocused();
    await expect(modal.locator('#repairConnection')).toHaveValue('alpha');
    await expect(modal.locator('#repairModel')).toHaveValue('spare-model');
    await category('agents').press('Enter');
    const setup = modal.locator('#manageConnectionSetup');
    await setup.press('Enter');
    await expect(modal.locator('.settings-setup')).toHaveAttribute('aria-busy','false',wait);
    await escape();
    await expect(setup).toBeFocused();
    await escape();
    await expect(settings).toBeFocused();

    // Model list, repeated entrances, settings loader failures and API catalog retry.
    await page.evaluate(() => {
      const original = refreshProviderConnections;
      let remaining = 2;
      refreshProviderConnections = () => remaining-- > 0 ? Promise.reject(new Error('directory unavailable')) : original();
    });
    await page.locator('#pickModel').press('Enter');
    await modal.locator('[data-open=models]').press('Enter');
    const modelSearch = modal.locator('.picker-search');
    const manager = modal.locator('.picker-provider-settings');
    await modelSearch.fill('spare');
    await manager.press('Enter');
    await providerPage();
    await button('重试').press('Enter');
    await expect(button('重试')).toBeFocused();
    await shot('02-directory-retry-focused');
    await button('重试').press('Enter');
    await providerIs('beta');
    await expect(modal.locator('.connection-nav-item[aria-current=true]')).toBeFocused();
    const advanced = modal.locator('.connection-advanced');
    await advanced.locator('summary').press('Enter');
    await expect(advanced).toHaveAttribute('open','');
    gateway.failNextCatalog();
    await button('获取可用模型').press('Enter');
    await expect(button('重试获取可用模型')).toBeEnabled();
    await button('重试获取可用模型').press('Enter');
    await expect(modal.locator('.connection-catalog .settings-feedback')).toContainText('发现 1 个模型');
    await expect(advanced).toHaveAttribute('open','');
    await shot('03-model-settings-with-catalog');
    await escape();
    await expect(manager).toBeFocused();
    await expect(modelSearch).toHaveValue('spare');
    await expect(prompt).toHaveValue(draft);
    await page.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await resize(440,830);
    await manager.press('Enter');
    await providerIs('beta');
    const bounds = await modal.boundingBox();
    assert.ok(bounds.x>=0 && bounds.x+bounds.width<=441 && bounds.y>=0 && bounds.y+bounds.height<=831);
    const back = await button('返回').boundingBox();
    assert.ok(back && back.x>=bounds.x && back.x+back.width<=bounds.x+bounds.width,'Back is visible in the narrow settings toolbar');
    await shot('04-unified-settings-narrow');
    await button('返回').press('Enter');
    await expect(manager).toBeFocused();
    await expect(modelSearch).toHaveValue('spare');
    await shot('05-picker-return-focus-narrow');
    await escape();
    await escape();
    await expect(page.locator('#pickModel')).toBeFocused();
    await expect(prompt).toHaveValue(draft);
    await expect(shell).toBeHidden();
    assert.deepEqual(errors,[]);
    console.log('PASS: unified provider settings, all entry routes, nested search, keyboard return, retained drafts, retry and narrow theme.');
  } finally {
    await window?.dispose();await app?.close();await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-settings-navigation-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

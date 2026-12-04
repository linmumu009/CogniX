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
const capture = process.argv.includes('--screenshots');
const screenshotDir = path.join(root,'build','workspace-ui');

async function resize(app,page,width,height) {
  const handle = await app.browserWindow(page);
  try {
    await handle.evaluate((win,{width,height}) => win.setContentSize(width,height),{width,height});
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
  } finally {
    await handle.dispose();
  }
}

async function fits(page,selectors,container = '#layout') {
  for (const selector of selectors) {
    await expect(page.locator(selector)).toBeVisible();
    const contained = await page.locator(selector).evaluate((node,selector) => {
      const box = node.getBoundingClientRect();
      const frame = document.querySelector(selector).getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.left >= Math.max(0,frame.left)-1 &&
        box.right <= Math.min(innerWidth,frame.right)+1 && box.top >= Math.max(0,frame.top)-1 &&
        box.bottom <= Math.min(innerHeight,frame.bottom)+1;
    },container);
    assert.ok(contained, selector + ' overflows ' + container);
  }
}

async function shot(app,page,name) {
  if (!capture) return;
  await fs.mkdir(screenshotDir,{recursive:true});
  const handle = await app.browserWindow(page);
  try {
    await handle.evaluate(async (win,filename) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Electron returned an empty capture');
      await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
    },path.join(screenshotDir,name+'.png'));
  } finally {
    await handle.dispose();
  }
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-shell-'));
  let resume;
  const gate = new Promise(resolve => {resume = resolve;});
  const fixture = await startProviderFixture('openai-responses','v1',gate,
    '可以先列出今天最重要的目标，再选一个 20 分钟内就能开始的行动。\n\n1. 写下预期结果。\n2. 确认需要的资料。\n3. 约定下次检查的时间。');
  let app;
  try {
    const codexHome = path.join(profile,'codex-fixture');
    await fs.mkdir(codexHome);
    await fs.writeFile(path.join(codexHome,'config.toml'),[
      'model = "'+fixture.model+'"','model_provider = "fixture"',
      '[model_providers.fixture]','name = "UI test provider"','base_url = "'+fixture.baseUrl+'"',
      'env_key = "COGNIX_FIXTURE_TOKEN"','wire_api = "responses"','',
    ].join('\n'));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),
      JSON.stringify({theme:'light',language:'zh-CN',tray:false,pet:false,hotkey:'',notifications:false}));
    const executable = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({
      executablePath:executable || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(executable ? [] : [root]),'--user-data-dir='+profile],
      env:{...process.env,CODEX_HOME:codexHome,COGNIX_FIXTURE_TOKEN:fixture.apiKey},timeout:45000,
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    await resize(app,page,1240,820);
    await expect(page.locator('#tabList [aria-selected=true]')).toBeVisible();
    await expect(page.locator('#firstConnection')).toBeVisible();
    await expect(page.locator('#pickHarness')).toBeEnabled();
    await fits(page,['#prompt','#pickHarness','#pickModel','#openMedia','#send'],'#composer');
    await page.locator('#prompt').blur();
    await shot(app,page,'light-empty');
    await page.locator('#pickHarness').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.harness-options button')).toHaveCount(4);
    await expect(page.locator('.harness-options button').first()).toHaveAttribute('aria-pressed','true');
    await shot(app,page,'harness-picker');
    await page.keyboard.press('Escape');
    await expect(page.locator('#pickHarness')).toBeFocused();
    const outline = await page.locator('#pickHarness').evaluate(node => getComputedStyle(node).outlineWidth);
    assert.ok(parseFloat(outline) >= 2,'keyboard focus indicator is visible');
    await page.locator('#pickHarness').click();
    await page.locator('.harness-options button').filter({hasText:'Qwen Code'}).click();
    await expect(page.locator('#currentHarness')).toHaveText('Qwen Code');
    await page.locator('#pickModel').click();
    await page.locator('#modelInput').fill('company/model-with-a-long-name-for-the-workspace-layout-check');
    await page.locator('#modelInput').press('Enter');
    await expect(page.locator('#currentModel')).toContainText('layout-check');
    await resize(app,page,720,545);
    await fits(page,['#prompt','#pickHarness','#pickModel','#researchOptions','#openMedia','#send'],'#composer');
    await fits(page,['#desktopSettings']);
    assert.ok(await page.locator('#currentHarness').evaluate(el => el.scrollWidth <= el.clientWidth),
      'long model name should not displace the harness label');
    await shot(app,page,'narrow');
    await page.locator('#pickHarness').click();
    await page.locator('.harness-options button').filter({hasText:'Codex'}).click();
    await expect(page.locator('#currentHarness')).toHaveText('Codex');
    await resize(app,page,1240,820);

    await page.locator('#prompt').fill('帮我把今天的工作拆成一个简短的计划。');
    await page.locator('#send').click();
    await expect(page.locator('#send')).toHaveAttribute('data-mode','stop');
    await expect(page.locator('#pickHarness')).toBeDisabled();
    await expect(page.locator('#pickModel')).toBeDisabled();
    await expect.poll(() => fixture.requests.length,{timeout:45000}).toBe(1);
    await shot(app,page,'running');
    resume();
    await expect(page.locator('.message.assistant .message-content')).toContainText('约定下次检查的时间',{timeout:45000});
    await expect(page.locator('#pickHarness')).toBeEnabled();
    await page.locator('#desktopSettings').click();
    await page.locator('#pref-theme').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await page.locator('.preference-nav-item').filter({hasText:'语言与输入'}).click();
    await expect(page.getByRole('heading',{name:'语言与输入'})).toBeFocused();
    await shot(app,page,'dark-settings');
    await page.keyboard.press('Escape');
    await expect(page.locator('#desktopSettings')).toBeFocused();
    await shot(app,page,'dark-chat');

    const opened = app.waitForEvent('window');
    await page.evaluate(() => window.cognix.desktop.action({type:'quick'}));
    const compact = await opened;
    await expect(compact.locator('html')).toHaveAttribute('data-window-kind','quick');
    await expect(compact.locator('#pickHarness')).toBeEnabled();
    await resize(app,compact,450,420);
    await fits(compact,['#prompt','#pickHarness','#pickModel','#openCommands','#send']);
    await shot(app,compact,'quick');
    await compact.locator('#companionMode').click();
    await expect(compact.locator('html')).toHaveAttribute('data-window-kind','mini');
    await resize(app,compact,360,310);
    await fits(compact,['#prompt','#pickHarness','#pickModel','#openCommands','#send']);
    await compact.locator('#prompt').fill('一段用于检查滚动与输入换行的示例草稿。\n'.repeat(12));
    await fits(compact,['#prompt','#pickHarness','#pickModel','#send'],'#composer');
    await shot(app,compact,'mini');
    assert.deepEqual(errors,[]);
    console.log('PASS: wide and narrow workspace, keyboard focus, harness and model selection, actual Codex reply, settings, Quick Chat and Mini.');
  } finally {
    resume();
    if (app) await app.close();
    await fixture.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-shell-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode = 1;});

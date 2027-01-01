'use strict';
const {showManualModel,showChatModelList,chatModelOption} = require('./model-picker-fixture.cjs');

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
const screenshotDir = path.join(root,'build',process.argv.includes('--composer') ? 'visual-v05' : 'workspace-ui');

async function resize(app,page,width,height) {
  const handle = await app.browserWindow(page);
  try {
    await handle.evaluate((win,{width,height}) => win.setContentSize(width,height),{width,height});
    // Windows can round a frameless content size when converting monitor DPI.
    await expect.poll(async () => Math.abs((await page.evaluate(() => innerWidth)) - width)).toBeLessThanOrEqual(2);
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
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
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

async function anchored(page,trigger) {
  await expect(page.locator(trigger)).toHaveAttribute('aria-expanded','true');
  await fits(page,['#modal']);
  const panel = await page.locator('#modal').boundingBox();
  const opener = await page.locator(trigger).boundingBox();
  const gap = Math.max(opener.y-panel.y-panel.height,panel.y-opener.y-opener.height);
  assert.ok(gap >= 6 && gap <= 10,'chooser opens beside the toolbar');
}

async function composeChinese(page) {
  const prompt = page.locator('#prompt');
  const emptyHeight = (await prompt.boundingBox()).height;
  await prompt.fill('请把今天要做的工作分成三步。\n每一步写清要交付什么。\n最后补一个');
  assert.ok((await prompt.boundingBox()).height > emptyHeight,'multiline draft increases the editor height');
  await prompt.press('End');
  const session = await page.context().newCDPSession(page);
  try {
    // Chromium emits its actual composition events. The committed characters
    // are supplied explicitly because the OS candidate window isn't available.
    await session.send('Input.imeSetComposition',{text:'jihua',selectionStart:5,selectionEnd:5});
    await expect(prompt).toHaveValue(/jihua$/);
    await expect(page.locator('#send')).toBeDisabled();
    await prompt.evaluate(node => {
      node.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
      node.addEventListener('compositionend',() => {
        const confirm = new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});
        node.dispatchEvent(confirm);
        node.dataset.compositionConfirmPrevented = String(confirm.defaultPrevented);
      },{once:true});
    });
    await expect(page.locator('#messages .message.user')).toHaveCount(0);
    await session.send('Input.insertText',{text:'计划'});
    await expect(prompt).toHaveValue(/最后补一个计划$/);
    await expect(prompt).toHaveAttribute('data-composition-confirm-prevented','true');
    await page.waitForFunction(() => !committingPrompt);
    await expect(page.locator('#send')).toBeEnabled();
    await expect(page.locator('#messages .message.user')).toHaveCount(0);
  } finally {
    await session.detach();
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
      JSON.stringify({theme:'light',language:'zh-CN',motion:'reduced',tray:false,pet:false,hotkey:'',notifications:false}));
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
    await expect(page.locator('#startup')).toBeHidden();
    await expect(page.locator('#tabList [aria-selected=true]')).toBeVisible();
    await expect(page.locator('#firstConnection')).toBeVisible();
    await expect(page.locator('#pickHarness')).toBeEnabled();
    await expect(page.locator('#send')).toBeDisabled();
    await fits(page,['#prompt','#pickHarness','#pickModel','#dictate','#send'],'#composer');
    await page.locator('#prompt').blur();
    await shot(app,page,'light-empty');
    await page.locator('#pickHarness').focus();
    await page.keyboard.press('Enter');
    await anchored(page,'#pickHarness');
    await expect(page.locator('.harness-options button')).toHaveCount(8);
    await expect(page.locator('.harness-options button').first()).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('.harness-options button').filter({hasText:'Qwen Code'})).toBeEnabled({timeout:30000});
    await shot(app,page,'harness-picker');
    await page.keyboard.press('Escape');
    await expect(page.locator('#pickHarness')).toBeFocused();
    const outline = await page.locator('#pickHarness').evaluate(node => {
      const style = getComputedStyle(node);
      return {
        visible: node.matches(':focus-visible') && style.outlineStyle === 'solid',
        screenPixels: Math.round(parseFloat(style.outlineWidth) * devicePixelRatio),
      };
    });
    assert.ok(outline.visible && outline.screenPixels >= 2,'keyboard focus indicator is visible');
    await page.keyboard.press('Enter');
    const enabled = page.locator('.harness-options button:enabled');
    const qwenIndex = (await enabled.allTextContents()).findIndex(label => label.includes('Qwen Code'));
    assert.ok(qwenIndex > 0);
    for (let i=0;i<qwenIndex;i++) await page.keyboard.press('ArrowDown');
    await expect(enabled.nth(qwenIndex)).toBeFocused();
    await page.keyboard.press('Enter');
    await page.locator('#modal .switch-native').press('Enter');
    await expect(page.locator('#currentHarness')).toHaveText('Qwen Code');
    await page.locator('#pickModel').focus();
    await page.keyboard.press('Enter');
    await anchored(page,'#pickModel');
    await showManualModel(page);
    await page.locator('#modelInput').fill('company/model-with-a-long-name-for-the-workspace-layout-check');
    await page.locator('#modelInput').press('Enter');
    await expect(page.locator('#currentModel')).toContainText('layout-check');
    await resize(app,page,720,545);
    await fits(page,['#prompt','#pickHarness','#pickModel','#dictate','#send'],'#composer');
    await fits(page,['#desktopSettings']);
    assert.ok(await page.locator('#currentHarness').evaluate(el => el.scrollWidth <= el.clientWidth),
      'long model name should not displace the harness label');
    await shot(app,page,'narrow');
    await page.locator('#pickHarness').click();
    await page.locator('.harness-options button').filter({hasText:'Codex'}).click();
    await page.locator('#modal .switch-native').click();
    await expect(page.locator('#currentHarness')).toHaveText('Codex');
    await resize(app,page,1240,820);

    for (const [trigger,inside,preview] of [
      ['#pickFiles','#modalBody .dialog-option','add-menu'],
      ['#researchOptions','#researchMode','research-mode'],
      ['#openMedia','#openMediaDictation','voice-menu'],
    ]) {
      if (trigger !== '#pickFiles') await page.locator('#pickFiles').click();
      await page.locator(trigger).focus();
      await page.keyboard.press('Enter');
      await anchored(page,'#pickFiles');
      await expect(page.locator(inside).first()).toBeVisible();
      await shot(app,page,preview);
      await page.keyboard.press('Escape');
      await expect(page.locator('#pickFiles')).toBeFocused();
    }

    const connectionName = '本地测试供应商 · 团队开发环境';
    const modelName = '对话模型 · 带长名称的版本标记 2026-12';
    await page.evaluate(async record => {
      await window.cognix.providers.save(record);
      await refreshProviderConnections();
    },{id:'ui-fixture',name:connectionName,protocol:'openai-responses',baseUrl:fixture.baseUrl,
      apiKey:fixture.apiKey,models:[{id:fixture.model,name:modelName}]});
    await page.locator('#pickModel').focus();
    await page.keyboard.press('Enter');
    const models = await showChatModelList(page,{keyboard:true});
    const source = models.getByRole('searchbox');
    await expect(source).toBeFocused();
    await source.fill(fixture.model);
    const target=chatModelOption(models,'ui-fixture',fixture.model);
    await expect(target).toBeVisible();
    await shot(app,page,'provider-model');
    await target.press('Enter');
    await expect(page.locator('#currentProvider')).toContainText(connectionName);
    await expect(page.locator('#currentModelName')).toHaveText(modelName);

    await composeChinese(page);
    assert.equal(fixture.requests.length,0,'confirming text alone did not send the draft');
    await shot(app,page,'multiline');
    await page.locator('#prompt').press('Enter');
    await expect(page.locator('#send')).toHaveAttribute('data-mode','stop');
    await expect(page.locator('#pickHarness')).toBeDisabled();
    await expect(page.locator('#pickModel')).toBeDisabled();
    await expect.poll(() => fixture.requests.length,{timeout:45000}).toBe(1);
    await expect(page.locator('.message.user .bubble')).toContainText('最后补一个计划');
    assert.ok(!JSON.stringify(fixture.requests[0].input).includes('jihua'));
    await shot(app,page,'running');
    await page.locator('#prompt').fill('保留的下一轮草稿');
    await page.locator('#prompt').press('Enter');
    const queued = page.locator('#composerQueue .queue-row');
    await expect(queued.locator('.queue-summary')).toHaveText('保留的下一轮草稿');
    await expect(page.locator('#send')).toHaveAttribute('data-mode','stop');
    await page.locator('#send').press('Enter');
    await expect(page.locator('.message-state').last()).toContainText('已停止生成');
    await queued.locator('.queue-more').click();
    await page.getByRole('menuitem',{name:'取回草稿'}).click();
    await expect(queued).toHaveCount(0);
    await expect(page.locator('#prompt')).toHaveValue('保留的下一轮草稿');
    resume();
    await page.locator('#newChat').click();
    await page.locator('#prompt').fill('帮我把今天的工作拆成一个简短的计划。');
    await page.locator('#send').click();
    await expect(page.locator('.message.assistant .message-content')).toContainText('约定下次检查的时间',{timeout:45000});
    await expect(page.locator('#pickHarness')).toBeEnabled();
    await page.locator('#desktopSettings').click();
    await page.locator('#pref-theme').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await page.locator('.preference-nav-item').filter({hasText:'字体和语言'}).click();
    await expect(page.getByRole('heading',{name:'字体和语言'})).toBeFocused();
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
    await compact.evaluate(() => window.cognix.desktop.update({fontSize:'extra-large'}));
    await expect(compact.locator('html')).toHaveAttribute('data-font-size','13.5');
    const zoomedWidth = 360 * 10.5 / 13.5;
    await expect.poll(async () => Math.abs(await compact.evaluate(() => innerWidth) - zoomedWidth)).toBeLessThanOrEqual(2);
    await fits(compact,['#prompt','#pickFiles','#pickHarness','#pickModel','#dictate','#send'],'#composer');
    await shot(app,compact,'mini-130');
    await compact.locator('#pickHarness').click();
    await page.evaluate(() => window.cognix.desktop.update({menuDensity:'comfortable'}));
    await expect(compact.locator('html')).toHaveAttribute('data-menu-density','comfortable');
    await expect(compact.locator('.harness-options button[aria-pressed=true]')).toBeFocused({timeout:30000});
    await fits(compact,['#modal']);
    await compact.keyboard.press('End');
    const lastAgent = compact.locator('.harness-options button:enabled').last();
    await expect(lastAgent).toBeFocused();
    await expect(lastAgent).toBeInViewport({ratio:0.95});
    await compact.keyboard.press('Escape');
    await compact.locator('#pickModel').focus();
    await compact.keyboard.press('Enter');
    const miniModels=await showChatModelList(compact,{keyboard:true});
    await expect(compact.locator('#modal')).toHaveAttribute('data-side',/^(above|sheet)$/);
    await fits(compact,['#modal']);
    await expect(miniModels.getByRole('searchbox')).toBeFocused();
    await compact.keyboard.press('Tab');
    await expect(miniModels.locator('.picker-option').first()).toBeFocused();
    await expect(miniModels.locator('.picker-option').first()).toBeInViewport({ratio:0.95});
    await shot(app,compact,'mini-model-130');
    await compact.keyboard.press('Escape');
    await compact.keyboard.press('Escape');
    await expect(compact.locator('#pickModel')).toBeFocused();
    assert.deepEqual(errors,[]);
    console.log('PASS: anchored menus and keyboard selection, native Chromium IME events, multiline growth, real Codex cancellation and recovery, wide and narrow windows, dark theme, Quick Chat and 130% Mini.');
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

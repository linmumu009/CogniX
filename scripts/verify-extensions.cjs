'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {extensionProvider} = require('./codex-extension-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const wait = {timeout:30000};
const button = (page,name) => page.getByRole('button',{name,exact:true});

async function verify() {
  const tmp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(tmp,'cognix-extensions-ui-'));
  const marker = path.join(profile,'mcp-events.jsonl'), fixture = path.join(__dirname,'codex-extension-fixture.cjs');
  const gateway = await extensionProvider();
  const env = {...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:path.join(profile,'native-home')};
  const exe = process.env.COGNIX_REVIEW_EXE;
  const errors = [];
  let app,win,peer;
  async function launch() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env,timeout:30000});
    win = await app.firstWindow();win.setDefaultTimeout(30000);
    win.on('pageerror',error => errors.push(error.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
  }
  async function manage(page) {
    await page.locator('#desktopSettings').click();
    await page.locator('#preference-category-agents').click();await page.locator('#manageExtensions').click();
    await expect(page.locator('.extension-manager')).toBeVisible(wait);
  }
  const list = page => page.locator('.extension-list');
  const row = (page,name) => list(page).locator('button').filter({has:page.getByText(name,{exact:true})});
  const completed = async () => {
    await expect.poll(async () => win.evaluate(async () => {
      await save(true);
      const data = await window.cognix.loadState();
      return data.chats.find(c => c.id === selected().id).messages.at(-1)?.status;
    }),wait).toBe('done');
  };
  async function send(prompt,reply) {
    await win.locator('#prompt').fill(prompt);await win.locator('#send').click();
    await expect(win.locator('#messages .message-content').last()).toContainText(reply,wait);await completed();
  }
  try {
    await launch();
    await win.evaluate(data => window.cognix.providers.save(data),{id:'extensions-test',name:'extensions-test',
      protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}]});
    await app.close();app = null;await launch();
    await openAdvancedModelPicker(win);
    await win.getByLabel('模型连接',{exact:true}).selectOption('extensions-test');
    await button(win,'应用').click();
    await manage(win);await expect(win.locator('.extension-context')).toContainText('extensions-test',wait);
    await button(win,'添加扩展').click();await win.locator('#extensionName').fill('local_receipt');
    await win.locator('#extensionCommand').fill(path.join(profile,'missing.exe'));
    await win.locator('#extensionArgs').fill(fixture+'\n'+marker);
    await button(win,'添加到智能体').click();await expect(win.locator('.extension-status')).toContainText('未找到',wait);
    await win.locator('#extensionCommand').fill(process.execPath);await button(win,'添加到智能体').click();
    await row(win,'local_receipt').click();await expect(win.locator('.extension-facts')).toContainText('权限',wait);
    await button(win,'重新连接').click();await expect(row(win,'stamp')).toBeVisible(wait);
    await win.locator('#closeModal').click();
    await win.locator('#prompt').fill('/stamp');
    await expect(win.getByRole('option',{name:'工具 · stamp',exact:true})).toBeVisible(wait);
    await win.locator('#prompt').press('Enter');await expect(win.locator('#prompt')).toHaveValue('mcp__local_receipt__stamp ',wait);
    await win.locator('#prompt').press('End');await win.locator('#prompt').pressSequentially('CODEX_EXT_USE');
    await win.locator('#send').click();
    await expect(win.locator('#messages .message-content').last()).toContainText('STAMP-',wait);await completed();
    const calls = async () => (await fs.readFile(marker,'utf8')).trim().split(/\r?\n/).map(JSON.parse).filter(row => row.type === 'call');
    const first = await calls();assert.equal(first.length,1);
    await expect(win.locator('#messages .message-content').last()).toContainText(first[0].receipt);
    await manage(win);await row(win,'local_receipt').click();await button(win,'停用').click();
    await expect(button(win,'启用')).toBeVisible(wait);await expect(row(win,'stamp')).toHaveCount(0);
    await win.locator('#closeModal').click();await send('CODEX_EXT_REVOKED','EXT_REVOKED');assert.equal((await calls()).length,1);
    await manage(win);await row(win,'local_receipt').click();await button(win,'移除').click();await button(win,'移除').click();
    await expect(row(win,'local_receipt')).toHaveCount(0,wait);
    await button(win,'任务预设').click();await button(win,'新建预设').click();
    await win.locator('#presetName').fill('WindowPreset');
    await win.locator('#presetDescription').fill('隔离环境验收');
    const prompt = 'TASK_PRESET_UI_FIXTURE';
    await win.locator('#presetPrompt').fill(prompt);await button(win,'保存预设').click();
    await expect(win.locator('.extension-preview')).toHaveText(prompt,wait);
    await win.locator('#closeModal').click();
    await win.locator('#prompt').fill('保留原草稿\n/WindowPreset');
    await expect(win.getByRole('option',{name:'预设 · WindowPreset',exact:true})).toBeVisible(wait);
    await win.locator('#prompt').press('Enter');await expect(win.locator('#prompt')).toHaveValue(prompt,wait);
    await expect(win.locator('#currentModel')).toContainText('extensions-test');
    await expect(win.locator('#pageTitle')).toHaveText('WindowPreset');
    const originalDraft = await win.evaluate(async () => {
      await save(true);return (await window.cognix.loadState()).chats.find(c => c.id !== selected().id && c.draft === '保留原草稿\n')?.draft;
    });
    assert.equal(originalDraft,'保留原草稿\n');
    await win.locator('#send').click();await expect(win.locator('#messages .message-content').last()).toContainText('EXT_READY',wait);await completed();
    await app.close();app = null;await launch();
    await manage(win);await expect(row(win,'local_receipt')).toHaveCount(0,wait);
    // Observe real cross-window catalog invalidation while a peer is browsing.
    const newWindow = app.waitForEvent('window');
    await win.evaluate(() => window.cognix.desktop.action({type:'window',chatId:selected().id}));
    peer = await newWindow;await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window',wait);
    await manage(peer);await button(peer,'任务预设').click();await row(peer,'WindowPreset').click();
    await button(win,'任务预设').click();await row(win,'WindowPreset').click();await button(win,'编辑').click();
    await win.locator('#presetPrompt').fill(prompt+' EDIT');await button(win,'保存预设').click();
    await expect(peer.locator('.extension-preview')).toHaveText(prompt+' EDIT',wait);
    const count = () => win.evaluate(async () => (await window.cognix.loadState()).chats.length);
    const before = await count();
    await win.evaluate(() => window.cognix.privacy.update({historyEnabled:false}));
    await expect(win.locator('html')).toHaveAttribute('data-history-enabled','false',wait);
    await button(win,'从预设开始对话').click();await expect(win.locator('#temporaryPrompt')).toHaveValue(prompt+' EDIT',wait);
    await expect(win.locator('#temporaryProvider')).toHaveValue('extensions-test',wait);
    assert.equal(await count(),before);
    await win.locator('#endTemporary').click();
    await button(peer,'移除').click();await button(peer,'移除').click();
    await expect(peer.locator('.extension-detail')).toBeHidden(wait);
    await expect(row(peer,'WindowPreset')).toHaveCount(0,wait);
    await win.locator('#desktopSettings').click();await win.locator('#preference-category-input').click();
    await win.locator('#pref-language').selectOption('en');
    await expect(peer.locator('#modalTitle')).toHaveText('Extensions and assistants',wait);
    await expect(row(peer,'Project guide')).toBeVisible(wait);await win.locator('#closeModal').click();
    const miniOpened = app.waitForEvent('window');
    await win.evaluate(() => window.cognix.desktop.action({type:'mini',chatId:selected().id}));
    const mini = await miniOpened;
    await expect(mini.locator('html')).toHaveAttribute('data-window-kind','mini',wait);
    await mini.keyboard.press('Control+Shift+p');await mini.locator('#commandQuery').fill('extensions');
    await mini.locator('#commandQuery').press('Enter');
    await expect(mini.locator('#modalTitle')).toHaveText('Extensions and assistants',wait);
    await button(mini,'Add extension').click();await expect(mini.locator('#extensionKind')).toBeFocused();
    assert.equal(await mini.locator('#modal').evaluate(el=>el.scrollWidth <= el.clientWidth+1),true);
    await mini.getByLabel('Server name',{exact:true}).fill('not_saved');
    await mini.keyboard.press('Tab');await expect(mini.locator('#extensionTransport')).toBeFocused();
    await button(mini,'Back to catalog').click();await expect(mini.getByRole('searchbox',{name:'Search extensions'})).toBeVisible(wait);
    assert.deepEqual(errors,[]);
    console.log('PASS: real Electron MCP add/failure/retry/probe, slash insertion and real bundled Codex tool receipt, revocation on follow-up, removal, preset create/edit/restart, cross-window refresh, private preset launch, English and keyboard navigation in Mini.');
  } finally {
    if (app) await app.close().catch(() => {});
    await gateway.close();
    if (path.dirname(profile) === tmp && path.basename(profile).startsWith('cognix-extensions-ui-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:250});
  }
}
verify().catch(error => {console.error(error);process.exitCode = 1;});

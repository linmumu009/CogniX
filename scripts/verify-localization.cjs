'use strict';
const {showChatModelList,chatModelOption,manageChatModels} = require('./model-picker-fixture.cjs');
const {revealSidebarActions} = require('./sidebar-actions-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const fromTest = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTest('playwright');
const {expect} = fromTest('playwright/test');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-language-'));
  const exe = process.env.COGNIX_REVIEW_EXE;
  const errors = [];
  let app, main;
  async function capture(name) {
    if (!process.argv.includes('--visual')) return;
    const target = path.join(root,'build','qa-fonts-and-language');
    await fs.mkdir(target,{recursive:true});
    await main.evaluate(() => document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(resolve))));
    const win = await app.browserWindow(main);
    try {
      await win.evaluate(async (window,file) => {
        const frame = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (frame.isEmpty()) throw new Error('Empty preferences capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,frame.toPNG());
      },path.join(target,name+'.png'));
    } finally {await win.dispose();}
  }
  async function launch() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    main = await app.firstWindow();
    main.on('pageerror',e => errors.push(e.message));
    await expect(main.locator('html')).toHaveAttribute('data-window-kind','main');
  }
  try {
    // The names are deliberately identical to common translated labels. Only
    // the interface around them may change language.
    const chat = {id:'language-test',title:'新建对话',harness:'codex',headId:'reply',draft:'取消',messages:[
      {id:'question',role:'user',parentId:null,text:'代码工作区'},
      {id:'reply',role:'assistant',parentId:'question',status:'done',text:'发送消息',harness:'codex'},
    ]};
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:chat.id,chats:[chat]}));
    await fs.writeFile(path.join(profile,'providers.json'),JSON.stringify([{
      id:'user-label',name:'保存供应商',baseUrl:'http://127.0.0.1:1/v1',protocol:'openai-responses',
      revision:'local',encryptedKey:'',models:[{id:'test-model',name:'获取可用模型'}],
    }]));
    await launch();
    await expect(main.locator('#newChat')).toContainText('新建对话');
    const opened = app.waitForEvent('window');
    await main.evaluate(() => window.cognix.desktop.action({type:'window',chatId:'language-test'}));
    const peer = await opened;
    peer.on('pageerror',e => errors.push(e.message));
    await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window');
    await main.locator('#desktopSettings').click();
    await main.locator('#preference-category-input').click();
    const preferences = main.locator('#settings-section-input');
    const language = preferences.locator('#pref-language');
    const heading = preferences.locator('h3');
    await expect(heading).toHaveText('字体和语言');
    await expect(preferences.locator('.preference-font-preview')).toBeVisible();
    await capture('zh');
    await preferences.locator('#pref-fontPreset').selectOption('serif');
    await preferences.locator('#pref-fontSize').selectOption('12');
    await language.selectOption('system');
    await expect.poll(() => main.evaluate(async () => (await window.cognix.desktop.info()).settings.language)).toBe('system');
    await language.focus();
    await language.selectOption('en');
    await expect(heading).toHaveText('Fonts and language');
    await expect(language).toBeFocused();
    await expect(main.getByLabel('Content text size',{exact:true})).toHaveValue('16');
    await expect(main.getByLabel('Code text size',{exact:true})).toHaveValue('14');
    await capture('en-serif');
    for (const page of [main,peer]) {
      await expect(page.locator('html')).toHaveAttribute('lang','en');
      await expect(page.locator('html')).toHaveAttribute('data-font-preset','serif');
      await expect(page.locator('html')).toHaveAttribute('data-font-size','12');
      await expect(page.locator('#newChat')).toContainText('New chat');
      await expect(page.locator('#pageTitle')).toHaveText(chat.title);
      await expect(page.locator('.message.user .bubble')).toHaveText('代码工作区');
      await expect(page.locator('.message.assistant .message-content')).toHaveText('发送消息');
      await expect(page.locator('#prompt')).toHaveValue('取消');
      await expect(page.locator('#send')).toHaveAccessibleName('Send message');
      await expect(page.locator('#openWorkbench')).toHaveAccessibleName('Right sidebar');
      await expect(page.locator('#historySettings')).toHaveAccessibleName('Filter and sort');
      await expect(page.locator('#searchChats')).toHaveAccessibleName('Search chats');
    }
    await main.locator('#closeModal').click();
    const models = await showChatModelList(main);
    await expect(main.locator('#modalTitle')).toHaveText('Choose model');
    await expect(chatModelOption(models,'user-label','test-model')).toHaveAccessibleName('获取可用模型 · 保存供应商');
    await manageChatModels(main);
    // The composer opens the Add provider form. Choose the saved provider to check its untranslated name.
    await main.locator('.connection-nav-item[data-id="user-label"]').click();
    await expect(main.getByLabel('Display name',{exact:true})).toHaveValue('保存供应商');
    await expect(main.getByRole('button',{name:'Fetch available models',exact:true})).toBeVisible();
    await main.locator('#closeModal').click();
    await revealSidebarActions(main);
    await main.locator('#openTasks').click();
    await expect(main.locator('#taskTitle')).toHaveText('Task activity');
    await main.locator('#closeTasks').click();
    await main.locator('#openWorkbench').click();
    await expect(main.locator('#wbTabSummary')).toHaveText('Summary');
    await main.locator('#workbenchAdd').click();await main.locator('#wbTool-files').click();
    await expect(main.locator('#wbTabFiles')).toHaveText('Files');
    await expect(main.getByRole('searchbox',{name:'Search workspace'})).toBeVisible();
    await main.locator('#closeWorkbench').click();
    await main.locator('#openProjects').click();
    await expect(main.getByRole('button',{name:'New project',exact:true})).toBeVisible();
    await main.keyboard.press('Escape');
    await main.locator('#openLibrary').click();
    await expect(main.getByRole('searchbox',{name:'Search materials and folders'})).toBeVisible();
    await main.keyboard.press('Escape');
    await app.close(); app = null;
    await launch();
    await expect(main.locator('html')).toHaveAttribute('lang','en');
    await expect(main.locator('html')).toHaveAttribute('data-font-preset','serif');
    await expect(main.locator('html')).toHaveAttribute('data-font-size','12');
    await expect(main.locator('#pageTitle')).toHaveText('新建对话');
    await main.locator('#desktopSettings').click();
    await main.locator('#preference-category-input').click();
    await expect(main.locator('#pref-fontPreset')).toHaveValue('serif');
    await expect(main.locator('#pref-fontSize')).toHaveValue('12');
    await main.locator('#pref-language').selectOption('zh-CN');
    await expect(main.locator('#send')).toHaveAccessibleName('发送消息');
    await main.locator('#preference-category-shell').click();
    await expect(main.locator('#settings-section-shell #pref-sendKey')).toBeVisible();
    assert.deepEqual(errors,[]);
    console.log('PASS: dedicated fonts and language settings, live English/Chinese, font and size changes in both windows, persisted preferences, and preserved user content.');
  } finally {
    if (app) await app.close().catch(() => {});
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-language-')) {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

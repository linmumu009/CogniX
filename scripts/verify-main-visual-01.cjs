'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const output = path.join(root,'build','qa-main-visual-01');
const baseline = process.argv.includes('--before');
const transparent = 'rgba(0, 0, 0, 0)';
const topic = '整理湖畔交通路线';
const storedTitle = '续聊 · Continue · 续聊 · '+topic;
const title = '新分支 · '+topic;
const generatedTitle = title;
const continuationLabel = '由原对话续聊';
const customTitle = '续聊 · 续聊 · 自定义路线';
const oldReply = '先核对公交班次，再标出步行连接。';
const wait = {timeout:30000};

function chat(id,title,extra = {}) {
  const question = {id:id+'-q',parentId:null,role:'user',text:'请检查步行区域。'};
  const answer = {id:id+'-a',parentId:question.id,role:'assistant',text:oldReply,status:'done',harness:'codex'};
  if (id==='legacy') for (const message of [question,answer]) message.inherited=true;
  return {id,title,updated:Date.now(),harness:'codex',model:'',draft:'',headId:answer.id,messages:[question,answer],...extra};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-main-visual-01-'));
  let app, page, window;
  async function open() {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000});
    page = await app.firstWindow();
    window = await app.browserWindow(page);
    await window.evaluate(win => win.setContentSize(1240,860));
    await expect(page.locator('#startup')).toBeHidden(wait);
  }
  async function close() {
    await window?.dispose(); window=null;
    await app?.close(); app=null;
  }
  async function shot(name) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await window.evaluate(async (win,file) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty screenshot');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(output,(baseline ? 'before-' : 'after-')+name+'.png'));
  }
  const row = id => page.locator('#sessions .session-row[data-chat-id="'+id+'"]');
  const active = () => page.locator('#sessions .session-open[aria-current=page]');
  const modal = () => page.locator('#modal');
  const button = (area,name) => area.getByRole('button',{name,exact:true});
  const currentId = () => page.evaluate(() => selected().id);
  const commit = () => page.evaluate(() => save(true));
  async function theme(value) {
    await page.evaluate(theme => window.cognix.desktop.update({theme}),value);
    await expect(page.locator('html')).toHaveAttribute('data-color-theme',value);
  }
  async function search(value) {
    await page.locator('#searchChats').click();
    await modal().locator('#globalSearchInput').fill(value);
    return modal().locator('.session-search-result');
  }
  try {
    await fs.mkdir(output,{recursive:true});
    await Promise.all([
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
        hotkey:'',language:'zh-CN',theme:'light',motion:'reduced',tray:false,pet:false,notifications:false})),
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'legacy',chats:[
        chat('legacy',storedTitle),chat('pinned','置顶的路线材料',{pinned:true}),chat('unread','尚未阅读的补充',{unread:true}),
      ]})),
    ]);
    await open();
    const newChat = page.locator('#newChat');
    const presets = page.locator('#newChatPresets');
    const newChatGroup = page.locator('.new-chat-split');
    const hoverAway = () => page.locator('.history-header h2').hover();
    await hoverAway();
    await expect(active()).toHaveText(baseline ? storedTitle : title);
    await expect(page.locator('#pageTitle')).toHaveText(baseline ? storedTitle : title);
    await expect(page.locator('#windowTabs [role=tab][aria-selected=true]')).toHaveAccessibleName(baseline ? storedTitle : title);
    await expect(page.getByRole('article',{name:/来自原对话/})).toBeVisible();
    await shot('light');
    await theme('dark');
    await shot('dark');
    if (baseline) return;

    const frame = page.locator('#workspaceHeader');
    const activeTab = () => page.locator('#windowTabs [role=tab][aria-selected=true]');
    const historyButton = row('legacy').locator('.session-open');
    async function continuationAt(control) {
      await expect(control).toHaveAccessibleName(title);
      await expect(control).toHaveAccessibleDescription(new RegExp(continuationLabel));
      await expect(control).toHaveAttribute('title',new RegExp(continuationLabel));
      await expect(control.locator('svg.continuation-icon')).toBeVisible();
    }
    await expect(frame).toHaveAttribute('data-tabs','single');
    await expect(historyButton).toHaveAccessibleName(title);
    await expect(historyButton.locator(':scope > svg')).toHaveCount(0);
    await continuationAt(activeTab());
    await expect(row('pinned').locator('.continuation-icon')).toHaveCount(0);
    await page.locator('#newTab').click();
    await expect(frame).toHaveAttribute('data-tabs','multiple');
    const blankTab = page.getByRole('tab',{name:'新对话',exact:true});
    await expect(blankTab.locator('.continuation-icon')).toHaveCount(0);
    await page.getByRole('tab',{name:title,exact:true}).click();
    await continuationAt(activeTab());
    await expect(page.locator('#pageTitle .continuation-icon')).toBeVisible();
    await shot('dark-multiple');

    await window.evaluate(win => {win.setMinimumSize(440,500);win.setContentSize(505,700);});
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(505);
    await continuationAt(activeTab());
    await shot('dark-narrow-tabs');
    await expect(page.locator('#sidebar')).toBeHidden();
    await page.locator('#toggleSidebar').click();
    await expect(historyButton).toHaveAccessibleName(title);
    await expect(historyButton.locator('.continuation-icon')).toHaveCount(0);
    await shot('dark-narrow-sidebar');
    await page.keyboard.press('Escape');
    await expect(page.locator('#sidebar')).toBeHidden();

    await window.evaluate(win => win.setContentSize(1240,860));
    await expect(page.locator('#sidebar')).toBeVisible();
    await blankTab.click();
    await page.keyboard.press('Control+w');
    await expect(frame).toHaveAttribute('data-tabs','single');
    await continuationAt(activeTab());
    await hoverAway();

    await expect(newChat).toHaveCSS('background-color',transparent);
    await expect(newChatGroup).toHaveCSS('background-color',transparent);
    await expect(presets).toHaveCSS('background-color',transparent);
    await expect(page.locator('#sessions .session-row.selected')).toHaveCount(1);
    await expect(row('legacy')).not.toHaveCSS('background-color',transparent);
    await expect(row('unread')).toHaveCSS('background-color',transparent);
    await expect(row('unread').locator('.session-unread')).toBeVisible();
    await expect(page.locator('#sessions > .history-group > h3 .history-disclosure-label')).toHaveText(['置顶','项目','最近']);
    await expect(page.locator('#newTemporaryChat')).toBeVisible();
    await newChat.hover();
    await expect(newChat).not.toHaveCSS('background-color',transparent);
    await shot('dark-hover');
    await hoverAway();
    await expect(newChat).toHaveCSS('background-color',transparent);
    await presets.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(newChat).toBeFocused();
    await expect(newChat).not.toHaveCSS('background-color',transparent);
    await expect(newChat).not.toHaveCSS('outline-style','none');
    await shot('dark-keyboard');
    await newChat.press('Enter');
    await expect(page.locator('#pageTitle')).toHaveText('新对话');
    await expect(active()).toHaveCount(0);
    await row('legacy').locator('.session-open').click();

    const result = await search(topic);
    await expect(result).toHaveCount(1);
    await expect(result.locator('mark')).toHaveText(topic);
    await expect(result.locator('b')).toHaveText(title);
    await modal().locator('#globalSearchInput').fill('续聊');
    await expect(result).toHaveCount(1);
    await expect(result.locator('b')).toHaveText(title);
    await expect(result.locator('mark')).toHaveCount(0);
    await modal().locator('#globalSearchInput').fill('续聊 · 整理');
    await expect(result.locator('mark')).toHaveText('整理');
    await result.click();
    await expect(page.locator('#pageTitle')).toHaveText(title);
    await expect.poll(() => page.evaluate(() => availability.get('codex')?.available),wait).toBe(true);

    const ids = ['legacy'];
    for (let n=0;n<2;n++) {
      const action = button(page,'从这里继续');
      const previousTabs = await page.getByRole('tab').count();
      await action.press('Enter');
      await expect(modal()).toBeHidden();
      await expect(page.getByRole('tab')).toHaveCount(previousTabs+1);
      ids.push(await currentId());
      await expect(active()).toHaveText(title);
      await expect(active().locator('.continuation-icon')).toHaveCount(0);
      await expect(page.locator('#pageTitle')).toHaveText(title);
      await expect(page.locator('#message-'+await page.evaluate(() => selected().headId))).toContainText(oldReply);
      await expect(page.getByRole('article',{name:/来自原对话/})).toBeVisible();
    }
    if (new Set(ids).size !== ids.length) throw new Error('A continuation did not get its own chat');
    await shot('direct-branch');
    await commit();
    const saved = await page.evaluate(() => window.cognix.loadState());
    expect(saved.chats.find(c => c.id === 'legacy').title).toBe(storedTitle);
    for (const id of ids.slice(1)) expect(saved.chats.find(c => c.id === id).title).toBe(generatedTitle);

    await row(ids.at(-1)).locator('.session-menu').click();
    await page.locator('#workspaceMenu').getByRole('menuitem',{name:'重命名…',exact:true}).click();
    const titleField = modal().getByRole('textbox',{name:'对话标题'});
    await expect(titleField).toHaveValue(title);
    await titleField.fill(customTitle);
    await button(modal(),'保存标题').click();
    await expect(active()).toHaveText(customTitle);
    await commit();
    await close();
    await open();
    await expect(row(ids.at(-1)).locator('.session-title')).toHaveText(customTitle);
    await expect(row(ids.at(-1)).locator('.continuation-icon')).toHaveCount(0);
    const renamed = await search('自定义路线');
    await expect(renamed.locator('b')).toHaveText(customTitle);
    await page.keyboard.press('Escape');
    await row('legacy').locator('.session-open').click();
    await expect(page.locator('#pageTitle')).toHaveText(title);
    console.log('PASS: sidebar action and selection, dark/light, keyboard focus, history order, legacy titles, two continuations, search, and a rename after restart.');
  } finally {
    await close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-main-visual-01-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

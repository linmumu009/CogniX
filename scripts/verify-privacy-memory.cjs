'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTest = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTest('playwright');
const {expect} = fromTest('playwright/test');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-privacy-memory-'));
  const gateway = await startProviderFixture();
  const exe = process.env.COGNIX_REVIEW_EXE;
  const errors = [];
  let app,win;
  async function start() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    win = await app.firstWindow();
    win.on('pageerror',e => errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main');
  }
  const button = (page,name) => page.getByRole('button',{name,exact:true});
  async function openPrivacy(page) {
    await page.locator('#desktopSettings').click();
    await page.locator('#preference-category-data').click();
    await expect(page.locator('#privacyStoragePath')).toHaveText(profile);
  }
  async function attachMemory() {
    await win.locator('#pickProjectContext').click();
    for (const name of ['项目指令','项目记忆','个人记忆']) await win.getByRole('checkbox',{name,exact:true}).check();
    await button(win,'应用到本轮').click();
  }
  async function send(text,n) {
    await win.locator('#prompt').fill(text);await win.locator('#send').click();
    await expect(win.locator('.message.assistant .message-content').last()).toContainText('COGNIX-OK-'+n,{timeout:45000});
    await expect.poll(async () => win.evaluate(async () => {
      await save(true);
      const data=await window.cognix.loadState();
      return data.chats.find(chat => chat.id===selected().id)?.messages.at(-1)?.status;
    })).toBe('done');
  }
  try {
    await start();
    await win.evaluate(async ({baseUrl,apiKey,model}) => {
      await window.cognix.projectsChange({type:'create',name:'隐私验收',memory:'MEMORY_PROJECT_17',instructions:'KEEP_INSTRUCTIONS_17'});
      await window.cognix.projectsChange({type:'personalMemory',text:'MEMORY_PERSONAL_17'});
      await window.cognix.providers.save({id:'private-test',name:'private-test',baseUrl,protocol:'openai-responses',
        apiKey,models:[{id:model,name:model}]});
    },{apiKey:gateway.apiKey,model:gateway.model,baseUrl:gateway.baseUrl});
    await app.close();app=null;await start();
    await win.locator('#openProjects').click();
    await win.locator('#projectPicker').selectOption({label:'隐私验收'});await button(win,'进入项目对话').click();
    await openAdvancedModelPicker(win);
    await win.getByLabel('模型连接',{exact:true}).selectOption('private-test');
    await button(win,'应用').click();
    await attachMemory();await send('M17_FIRST',1);
    assert.match(JSON.stringify(gateway.requests[0].input),/MEMORY_PERSONAL_17/);
    assert.match(JSON.stringify(gateway.requests[0].input),/MEMORY_PROJECT_17/);
    await attachMemory();
    const opening=app.waitForEvent('window');
    await win.evaluate(async () => window.cognix.desktop.action({type:'window',chatId:selected().id}));
    const peer=await opening;
    peer.on('pageerror',e=>errors.push(e.message));
    await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window');
    await openPrivacy(peer);
    await peer.locator('#privacy-memoryEnabled').uncheck();
    await expect(win.locator('#attachments').getByText(/本轮停用/)).toHaveCount(2);
    await send('M17_SECOND',2);
    const sent=JSON.stringify(gateway.requests[1].input);
    assert.doesNotMatch(sent,/MEMORY_PERSONAL_17|MEMORY_PROJECT_17|M17_FIRST/);
    assert.match(sent,/M17_SECOND/);assert.match(sent,/KEEP_INSTRUCTIONS_17/);
    await win.locator('.message.assistant').first().getByRole('button',{name:'重试回复'}).click();
    await button(win,'重试').click();
    await expect(win.locator('.message.assistant .message-content').last()).toContainText('COGNIX-OK-3',{timeout:45000});
    assert.doesNotMatch(JSON.stringify(gateway.requests[2].input),/MEMORY_PERSONAL_17|MEMORY_PROJECT_17/);
    await peer.locator('#privacyMemories').click();
    await peer.getByText('个人记忆',{exact:true}).click();
    await expect(peer.getByText('MEMORY_PERSONAL_17',{exact:true})).toBeVisible();
    await peer.locator('#privacySelectMemories').click();await peer.locator('#privacyClearMemories').click();
    await peer.locator('#privacyConfirmMemories').click();
    await expect(peer.getByText('没有已保存的记忆。',{exact:true})).toBeVisible();
    const catalog=await win.evaluate(() => window.cognix.projectsList());
    assert.equal(catalog.personalMemory,'');assert.equal(catalog.projects[0].memory,'');
    assert.equal(catalog.projects[0].instructions,'KEEP_INSTRUCTIONS_17');
    await button(peer,'返回隐私与数据').click();
    await expect(peer.locator('#privacyMemories')).toBeFocused();
    await peer.locator('#closeModal').click();
    await peer.locator('#desktopSettings').click();await peer.locator('#preference-category-input').click();
    await peer.locator('#pref-language').selectOption('en');
    await peer.locator('#preference-category-data').click();
    await expect(peer.locator('#modalTitle')).toHaveText('Desktop settings');
    await expect(peer.getByRole('heading',{name:'Privacy and data',exact:true})).toBeVisible();
    await expect(peer.getByRole('switch',{name:'Use saved memories',exact:true})).not.toBeChecked();
    await app.close();app=null;await start();
    await openPrivacy(win);
    await expect(win.locator('#privacy-memoryEnabled')).not.toBeChecked();
    await win.locator('#privacyMemories').click();
    await expect(win.getByText('No memories are saved.')).toBeVisible();
    assert.deepEqual(errors,[]);
    console.log('PASS: two windows, scoped memory selection, real Codex requests exclude disabled memory on continuation and retry, selective clearing, English privacy settings and restart.');
  } finally {
    if (app) await app.close().catch(()=>{});
    await gateway.close();
    if (path.dirname(profile)===temp && path.basename(profile).startsWith('cognix-privacy-memory-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

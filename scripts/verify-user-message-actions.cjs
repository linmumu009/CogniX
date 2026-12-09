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
const before = process.argv.includes('--before');
const output = path.join(root,'build','qa-user-message-actions');
const original = '第一版：请整理文件。';
const current = '请核对本轮交付。\n保留换行、`代码` 和  两个空格。';
const changed = '这是历史消息的修订版本，请原样保留。';

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-user-message-'));
  let resume, gateway, app, win;
  try {
    if (!before) {
      const held = new Promise(resolve => {resume=resolve;});
      gateway = await startProviderFixture('openai-responses','v1',async progress => {
        progress('正在复核修订中的问题。');
        await held;
      },'已完成修订。');
    }
    const startedAt = Date.now()-16000;
    const assistant = (id,parentId,text) => ({id,parentId,role:'assistant',harness:'codex',status:'done',text,startedAt,
      finishedAt:startedAt+7200,providerId:'fixture',providerName:'本地验收连接',model:'fixture-model',
      timeline:[{at:startedAt+900,type:'status',text:'读取验收资料'}]});
    const user = (id,parentId,text,extra) => ({id,parentId,role:'user',text,...extra});
    const chat = {id:'user-actions',title:'用户消息操作验收',harness:'codex',draft:'',headId:'current-reply',updated:Date.now(),messages:[
      user('imported',null,'来自原对话的文字。',{inherited:true}),{...assistant('imported-reply','imported','继承的上下文。'),inherited:true},
      user('attachment','imported-reply','',{files:['归档的旧附件.txt']}),assistant('attachment-reply','attachment','记录了这个附件。'),
      user('original','attachment-reply',original),assistant('first-reply','original','第一版的回答。'),
      user('current','attachment-reply',current),assistant('current-reply','current','已核对本轮交付，兼容原有操作。'),
    ]};
    const codexHome = path.join(profile,'codex-home');
    await Promise.all([fs.mkdir(output,{recursive:true}),fs.mkdir(codexHome),
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:chat.id,chats:[chat]})),
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({language:'zh-CN',theme:'dark',motion:'reduced',
        firstConnectionConfigured:true,hotkey:'',notifications:false,tray:false,pet:false})),
    ]);
    if (gateway) await fs.writeFile(path.join(codexHome,'config.toml'),[
      'model = "'+gateway.model+'"','model_provider = "fixture"','[model_providers.fixture]',
      'name = "Message fixture"','base_url = "'+gateway.baseUrl+'"','env_key = "COGNIX_FIXTURE_TOKEN"','wire_api = "responses"','',
    ].join('\n'));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000,
      env:{...process.env,CODEX_HOME:codexHome,COGNIX_FIXTURE_TOKEN:gateway?.apiKey || '',
        NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}});
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    win = await app.browserWindow(page);
    const row = id => page.locator('#message-'+id);
    const action = (target,name) => target.getByRole('button',{name,exact:true});
    const copy = target => action(target,'复制消息');
    const edit = target => action(target,'编辑消息');
    const versions = target => target.getByRole('group',{name:'提问版本',exact:true});
    const tooltip = page.locator('#surfaceTooltip');
    const modal = page.locator('#modal');
    const latestUser = page.locator('#messages .message.user').last();
    const latestReply = page.locator('#messages .message.assistant').last();
    const wait = {timeout:45000};
    await expect(row('current')).toBeVisible(wait);

    async function viewport(width,height,theme) {
      await win.evaluate((window,size) => {window.setMinimumSize(300,300);window.setContentSize(...size);},[width,height]);
      await page.evaluate(theme => window.cognix.desktop.update({theme}),theme);
      await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    }

    async function shot(name) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await win.evaluate(async (window,filename) => {
        const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty renderer screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
      },path.join(output,(before ? 'before-' : 'after-')+name+'.png'));
    }

    await viewport(1260,880,'dark');
    await row('current').locator('.bubble').hover();
    await shot('dark-hover');
    if (!before) {
      await edit(row('current')).hover();
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText('编辑消息');
    }
    await viewport(425,760,'light');
    await row('current').locator('.bubble').hover();
    await shot('light-narrow');
    if (before) {await expect(copy(row('current'))).toHaveCount(0);return;}

    await page.evaluate(() => {navigator.clipboard.writeText=async value => {window.copiedUserMessage=value;};});
    const copied = expected => expect.poll(() => page.evaluate(() => window.copiedUserMessage)).toBe(expected);
    await expect(copy(row('current')).locator('svg')).toHaveCSS('width','16px');
    await expect(edit(row('current'))).toHaveText('');
    assert.ok(await row('current').evaluate(node => {
      const bubble = node.querySelector('.bubble').getBoundingClientRect();
      const buttons = [...node.querySelectorAll('.message-actions button')].map(button => button.getBoundingClientRect());
      return buttons.every(rect => rect.left >= bubble.left-1 && rect.right <= bubble.right+1) &&
        Math.abs(buttons.at(-1).right-bubble.right)<=1;
    }),'User actions are aligned to the bubble edge without overflow');
    await page.locator('#prompt').hover();
    await expect(copy(row('current'))).toHaveCSS('opacity','0');
    await expect(versions(row('current'))).toBeVisible();
    await action(versions(row('current')),'上一版本').focus();
    await page.keyboard.press('Tab');
    await expect(copy(row('current'))).toBeFocused();
    await expect(copy(row('current'))).toHaveCSS('opacity','1');
    await expect(tooltip).toHaveText('复制消息');
    await shot('light-keyboard');
    await page.keyboard.press('Enter');
    await copied(current);
    await expect(page.locator('#notice')).toContainText('已复制消息。');

    await expect(edit(row('imported'))).toHaveCount(0);
    await row('imported').locator('.bubble').hover();
    await copy(row('imported')).click();
    await copied('来自原对话的文字。');
    await expect(copy(row('attachment'))).toHaveCount(0);
    await row('attachment').locator('.bubble').hover();
    await edit(row('attachment')).click();
    await expect(modal.getByLabel('修改消息')).toHaveValue('');
    await expect(modal.getByRole('checkbox',{name:'旧记录只保存了附件文件名，本次仅发送消息文字。'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(edit(row('attachment'))).toBeFocused();

    await action(versions(row('current')),'上一版本').press('Enter');
    await expect(action(versions(row('original')),'下一版本')).toBeFocused();
    await copy(row('original')).press('Enter');
    await copied(original);
    await expect.poll(() => page.evaluate(() => availability.get('codex')?.available),wait).toBe(true);
    await edit(row('original')).press('Enter');
    await expect(modal.getByLabel('修改消息')).toHaveValue(original);
    await modal.getByLabel('修改消息').fill(changed);
    await action(modal,'发送修改').click();
    await expect(latestUser).toContainText(changed,wait);
    await expect(latestReply).toHaveAttribute('data-state','pending',wait);
    await copy(latestUser).press('Enter');
    await copied(changed);
    await edit(latestUser).press('Enter');
    await expect(modal).toBeHidden();
    await expect(page.locator('#notice')).toContainText('请先停止生成或等待回复结束');
    await action(versions(latestUser),'上一版本').press('Enter');
    await expect(latestUser).toContainText(changed);
    resume();
    await expect(latestReply).toHaveAttribute('data-state','done',wait);
    await expect(versions(latestUser)).toContainText('3 / 3');
    await action(versions(latestUser),'上一版本').press('Enter');
    await expect(latestUser).toContainText('请核对本轮交付');

    await page.evaluate(() => window.cognix.privacy.update({historyEnabled:false}));
    await expect(page.locator('html')).toHaveAttribute('data-history-enabled','false');
    await expect(edit(row('current'))).toBeHidden();
    await copy(row('current')).press('Enter');
    await copied(current);
    await action(versions(row('current')),'上一版本').press('Enter');
    await expect(copy(row('original'))).toBeVisible();
    await expect(edit(row('original'))).toBeHidden();
    assert.deepEqual(errors,[]);
    console.log('PASS: original text copy, keyboard and pointer hints, attachment-only edit, inherited and read-only copy, running guards, real CLI edit and version navigation.');
  } finally {
    resume?.();
    await win?.dispose();
    await app?.close();
    await gateway?.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-user-message-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const before = process.argv.includes('--before');
const output = path.join(root,'build','qa-reply-actions-2026-12-09');
const text = '本轮已整理三个检查项。**重点**是留住阅读位置、检查键盘路径和保存本地结果。';
const secondary = ['朗读回答','从此回答开旁聊','分享此回答','制作闪卡','制作测验'];

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-reply-actions-'));
  let app, win;
  try {
    const startedAt = Date.now()-15000;
    const question = (id,parentId,text,inherited) => ({id,parentId,role:'user',text,inherited});
    const reply = (id,parentId,extra) => ({id,parentId,role:'assistant',harness:'codex',status:'done',
      text,startedAt,finishedAt:startedAt+9600,timeline:[{at:startedAt+1200,type:'status',text:'复核工作区'}],...extra});
    const chat = {id:'actions',title:'回复操作栏实机验收',harness:'codex',draft:'',headId:'failed',updated:Date.now(),messages:[
      question('q1',null,'整理回复操作和可访问性。',true),
      reply('inherited','q1',{inherited:true,text:'这是继承的回答，保留阅读相关的操作。'}),
      question('q2','inherited','列出三个检查项。'),
      reply('older','q2',{text:'这是较早的回复版本。'}),
      reply('normal','q2',{providerId:'fixture',providerName:'本地验收连接',model:'fixture-model',reasoningEffort:'high'}),
      question('q3','normal','核对另一个未完成的项目。'),
      reply('failed','q3',{status:'error',text:'已保留失败前生成的文字。',note:'本机测试：此轮没有完成。'}),
    ]};
    await fs.mkdir(output,{recursive:true});
    await Promise.all([
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:chat.id,chats:[chat]})),
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({language:'zh-CN',theme:'dark',motion:'reduced',
        firstConnectionConfigured:true,hotkey:'',notifications:false,tray:false,pet:false})),
    ]);
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000});
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    win = await app.browserWindow(page);
    const row = id => page.locator('#message-'+id);
    const button = (name,scope=page) => scope.getByRole('button',{name,exact:true});
    const more = id => button('更多回复操作',row(id));
    const menu = page.getByRole('menu',{name:'更多回复操作',exact:true});
    const item = name => menu.getByRole('menuitem',{name,exact:true});
    const modal = page.locator('#modal');
    const inline = id => row(id).locator('.message-actions');
    await expect(row('normal')).toBeVisible({timeout:45000});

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

    await viewport(1260,930,'dark');
    await inline('inherited').evaluate(el => {document.activeElement.blur();el.scrollIntoView({block:'center'});});
    await shot('dark-normal-and-inherited');
    await viewport(425,760,'light');
    await inline('normal').evaluate(el => {document.activeElement.blur();el.scrollIntoView({block:'center'});});
    await shot('light-narrow');
    if (before) {
      await expect(button('朗读回答',inline('normal'))).toBeVisible();
      return;
    }

    await expect(row('normal').locator('.reply-route')).toContainText('Codex · fixture-model · high · 本地验收连接');
    await expect(row('normal').locator('.task-elapsed')).not.toBeEmpty();
    await row('normal').locator('.run-fold-toggle').press('Enter');
    await expect(button('运行记录',row('normal'))).toBeVisible();
    await expect(button('运行摘要',row('normal'))).toBeVisible();
    await row('normal').locator('.run-fold-toggle').press('Enter');
    for (const name of ['复制回复','重试回复','从这里继续','有帮助','无帮助','更多回复操作']) {
      const control = button(name,inline('normal'));
      await expect(control.locator('svg path')).not.toHaveCount(0);
      await expect(control).toHaveText('');
    }
    for (const name of secondary) await expect(button(name,inline('normal'))).toHaveCount(0);
    await expect(inline('normal').locator('.version-count')).toHaveText('2 / 2');
    await expect(button('重试回复',row('inherited'))).toHaveCount(0);
    await expect(button('有帮助',row('inherited'))).toHaveCount(0);
    await expect(button('从这里继续',row('inherited'))).toBeVisible();
    await expect(more('failed')).toHaveCount(0);
    await expect(button('重试回复',row('failed'))).toBeVisible();
    await expect(button('复制回复',row('failed'))).toBeVisible();
    await expect(button('从这里继续',row('failed'))).toHaveCount(0);

    await button('无帮助',row('normal')).focus();
    await page.keyboard.press('Tab');
    await expect(more('normal')).toBeFocused();
    assert.ok(await more('normal').evaluate(control => control.matches(':focus-visible')));
    await expect(page.locator('#surfaceTooltip')).toBeVisible();
    await expect(page.locator('#surfaceTooltip')).toHaveText('更多回复操作');
    await more('normal').press('Enter');
    await expect(menu.getByRole('menuitem')).toHaveText(secondary);
    await expect(item(secondary[0])).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(item(secondary.at(-1))).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(item(secondary[0])).toBeFocused();
    assert.ok(await menu.evaluate(panel => {
      const rect = panel.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
    }),'menu overflowed the narrow window');
    await shot('light-narrow-menu');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(more('normal')).toBeFocused();
    await expect(more('normal')).toHaveAttribute('aria-expanded','false');

    await more('normal').press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(item('从此回答开旁聊')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('开启旁聊');
    await page.keyboard.press('Escape');
    await expect(more('normal')).toBeFocused();
    await more('inherited').click();
    await expect(menu.getByRole('menuitem')).toHaveText(secondary.filter(name => name !== '从此回答开旁聊'));
    await page.keyboard.press('Escape');
    await expect(more('inherited')).toBeFocused();

    await button('有帮助',row('normal')).press('Space');
    await expect(button('有帮助',row('normal'))).toHaveAttribute('aria-pressed','true');
    await expect(button('有帮助',row('normal'))).toBeFocused();
    await button('有帮助',row('normal')).press('Space');
    await expect(button('有帮助',row('normal'))).toHaveAttribute('aria-pressed','false');
    assert.deepEqual(errors,[]);
    console.log('PASS: compact actions, preserved reply metadata and state, keyboard tooltip and menu, modal return, inherited and failed replies, local feedback.');
  } finally {
    await win?.dispose();
    await app?.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-reply-actions-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

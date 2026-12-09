'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const kit = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = kit('playwright');
const {expect} = kit('playwright/test');
const out = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build','qa-desktop-01-12'));
const before = process.argv.includes('--before');
const wait = {timeout:30000};

function sample(id,title,projectId,archived,detail) {
  const at = Date.now() - 20000;
  return {id,title,projectId,archived,updated:at,headId:id+'-answer',harness:'codex',draft:'',messages:[
    {id:id+'-question',parentId:null,role:'user',text:'请核对发布文件。',startedAt:at},
    {id:id+'-answer',parentId:id+'-question',role:'assistant',status:'done',startedAt:at,finishedAt:at+10000,
      text:'本轮的验收正文已保留。',harness:'codex',providerName:'验收供应商',providerId:'fixture',model:'fixture-model',timeline:[
        {id:id+'-step',kind:'tool',status:'done',at,title:'校验本地文件',detail},
      ]},
  ]};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-search-scopes-'));
  const exe = process.env.COGNIX_REVIEW_EXE;
  const errors = [];
  let app, page;
  const loc = id => page.locator('#'+id);
  async function start() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000});
    assert.equal(await app.evaluate(({app}) => app.getPath('userData')),profile);
    page = await app.firstWindow();
    page.on('pageerror',error => errors.push(error.message));
    await expect(loc('startup')).toBeHidden(wait);
    await expect(loc('prompt')).toBeVisible(wait);
  }
  async function screenshot(name,width=1240,height=860) {
    const win = await app.browserWindow(page);
    try {
      await win.evaluate((window,dimensions) => {window.setMinimumSize(360,300);window.setContentSize(...dimensions);},[width,height]);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await win.evaluate(async (window,target) => {
        const image=await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty Electron capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(target,image.toPNG());
      },path.join(out,(before ? 'before-' : '')+name+'.png'));
    } finally {await win.dispose();}
  }

  try {
    await fs.mkdir(out,{recursive:true});
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
      theme:'light',language:'zh-CN',motion:'reduced',tray:false,hotkey:'',notifications:false,pet:false}));
    await start();
    const [alpha,beta] = await page.evaluate(async () => {
      for (const name of ['桌面验收','另一项目']) await window.cognix.projectsChange({type:'create',name});
      const {projects} = await window.cognix.projectsList();
      return ['桌面验收','另一项目'].map(name => projects.find(p => p.name === name).id);
    });
    await app.close();app=null;
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'alpha',chats:[
      sample('alpha','项目甲 · 发布记录',alpha,false,'校验输出：Archive[12] · 第一次定位'),
      sample('beta','项目乙 · 归档记录',beta,true,'校验输出：Archive[12] · 另一项目'),
      sample('plain','普通对话 · 独立记录',null,false,'其他运行数据'),
    ]}));
    await start();
    await page.keyboard.press('Control+k');
    const global = loc('modal'), globalQuery = loc('globalSearchInput');
    await expect(global.getByRole('heading',{name:'搜索对话'})).toBeVisible(wait);
    await globalQuery.fill('验收正文');
    await global.getByRole('combobox',{name:'项目范围'}).selectOption('project:'+beta);
    await global.getByRole('combobox',{name:'搜索范围'}).selectOption('archived');
    await expect(global.locator('.session-search-result')).toHaveCount(1);
    await screenshot('01-cross-chat-search');
    await globalQuery.press('Enter');
    await expect(loc('chatFindInput')).toBeFocused(wait);
    await expect(loc('chatFindCount')).toHaveText('1 / 1');
    await expect(loc('message-beta-answer').locator('mark')).toHaveText('验收正文');
    await loc('chatFindInput').press('Escape');
    await page.keyboard.press('Control+f');
    await expect(loc('chatFindInput')).toBeFocused();
    await loc('chatFindInput').fill('Archive[12]');
    await expect(loc('chatFindCount')).toHaveText('0 / 0');
    await screenshot('02-current-chat-find');
    await loc('chatFindInput').press('Escape');

    await loc('toggleSidebarTools').click();
    await loc('openTasks').click();
    const tasks = loc('taskDialog'), query = loc('taskSearchInput');
    const rows = tasks.locator('.task-list-row');
    await expect(rows).toHaveCount(3);
    if (before) {await screenshot('03-run-search');return;}
    await page.keyboard.press('Control+f');
    await expect(query).toBeFocused();
    await query.fill('aRcHiVe[12]');
    await expect(rows).toHaveCount(2);
    await tasks.getByRole('combobox',{name:'项目范围'}).selectOption('project:'+alpha);
    await tasks.locator('[data-filter=running]').click();
    await expect(rows).toHaveCount(0);
    await tasks.locator('[data-filter=finished]').click();
    const result = rows.locator('mark');
    await expect(result).toHaveText('Archive[12]');
    await screenshot('03-run-search');
    await query.press('ArrowDown');
    await expect(rows.first()).toBeFocused();
    await rows.first().press('Enter');
    const step = tasks.locator('.task-step[data-search-target]');
    await expect(step.locator('summary')).toBeFocused();
    await expect(step.locator('details')).toHaveAttribute('open','');
    await expect(step.locator('pre')).toContainText('第一次定位');
    await screenshot('04-run-step');
    await page.keyboard.press('Escape');
    await expect(query).toHaveValue('aRcHiVe[12]');
    await expect(rows.first()).toBeFocused();
    await expect(tasks.locator('[data-filter=finished]')).toHaveAttribute('aria-pressed','true');
    await rows.first().press('Enter');
    await tasks.getByRole('button',{name:'打开对话',exact:true}).click();
    await expect(loc('message-alpha-answer')).toBeFocused(wait);
    await expect(loc('message-alpha-answer').locator('.message-content')).toContainText('验收正文');
    await loc('message-alpha-answer').locator('.run-fold-toggle').press('Enter');
    await expect(loc('message-alpha-answer').getByRole('button',{name:'运行记录',exact:true})).toBeVisible();

    await page.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await loc('openTasks').click();
    await expect(query).toHaveValue('aRcHiVe[12]');
    await query.focus();
    await screenshot('05-dark-narrow-run-search',490,800);
    await query.fill('验收正文');
    await expect(rows).toHaveCount(0);
    assert.deepEqual(errors,[]);
    console.log('PASS: cross-project archived search, current-chat text, run text and scope filters, exact step jump, focus and original reply.');
  } finally {
    await app?.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-search-scopes-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

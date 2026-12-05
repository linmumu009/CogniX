'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const testRequire = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = testRequire('playwright');
const {expect} = testRequire('playwright/test');
const output = path.join(root,'build','ui-refinement','01-project-tree');
const baseline = process.argv.includes('--baseline');
const names = ['桌面工作台','交付文档','界面评审'];

async function verify() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-project-tree-'));
  const exe = baseline ? path.join(root,'dist/CogniX-0.23.0-win-x64/CogniX.exe') :
    process.env.COGNIX_REVIEW_EXE || path.join(root,'build/electron-45.6.0/electron.exe');
  const packaged = baseline || process.env.COGNIX_REVIEW_EXE;
  let app, page, desktop;
  const errors = [];
  const measurements = {};

  async function launch() {
    app = await _electron.launch({executablePath:exe,args:[...(packaged ? [] : [root]),'--user-data-dir='+profile]});
    page = await app.firstWindow();
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('#layout')).not.toHaveAttribute('inert','');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    desktop = await app.browserWindow(page);
    const scale = await app.evaluate(({screen}) => screen.getPrimaryDisplay().scaleFactor);
    await desktop.evaluate((w,scale) => {w.unmaximize();w.setContentSize(Math.round(2560/scale),Math.round(1380/scale));},scale);
  }

  async function close() {
    await app.close();
    app = null;
  }

  const projects = () => page.locator('#sessions .history-project');
  const project = name => projects().filter({has:page.getByRole('button',{name,exact:true})});
  const disclosure = name => project(name).getByRole('button',{name,exact:true});
  const pinnedProjects = () => page.locator('#history-pinned .history-project .history-disclosure-label');
  const titles = name => project(name).locator('.session-title');
  const item = name => page.locator('#workspaceMenu').getByRole('menuitem',{name,exact:true});
  const manage = name => project(name).locator('.project-history-menu');
  async function pin(name, action = '置顶项目') {
    await project(name).hover();
    await manage(name).click();
    await item(action).click();
  }

  async function screenshot(name) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.screenshot({path:path.join(output,name+'.png'),scale:'device',animations:'disabled'});
    const target = disclosure(names[0]);
    measurements[name] = {dpr:await page.evaluate(() => devicePixelRatio),
      firstProject:await target.boundingBox(), sidebar:await page.locator('#sidebar').boundingBox()};
  }

  try {
    await fs.mkdir(output,{recursive:true});
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      theme:'dark',language:'zh-CN',tray:false,pet:false,hotkey:'',notifications:false,motion:'reduced',
    }));
    await launch();
    const ids = await page.evaluate(async names => {
      let snapshot;
      for (const name of names) snapshot = await window.cognix.projectsChange({type:'create',name});
      return snapshot.projects.map(project => project.id);
    },names);
    await close();
    const chats = [
      {id:'personal',title:'个人研究笔记',pinned:true},
      {id:'recent',title:'普通对话记录'},
      ...['窗口布局','键盘导航','按钮间距','深色样式','文件树','滚动检查','菜单内容'].map((title,i) => ({
        id:'work-'+i,title,updated:300-i,projectId:ids[0],unread:i===1,pinned:i===0,
      })),
      {id:'docs',title:'交付清单',projectId:ids[1]},
      {id:'review',title:'评审记录',projectId:ids[2]},
    ].map(chat => ({messages:[],draft:'验收示例',updated:100,scene:'codex',harness:'codex',...chat}));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'recent',chats}));
    await launch();
    await expect(disclosure(names[0])).toBeVisible();
    await expect(page.locator('#pickHarness')).toBeVisible();
    if (baseline) {
      await disclosure(names[0]).click();
      await page.locator('#sessions').evaluate(el => {el.scrollTop = 0;});
      await screenshot('01-before');
      return;
    }

    const first = disclosure(names[0]);
    await first.focus();
    await page.keyboard.press('Shift+F10');
    await expect(item('置顶项目')).toBeFocused();
    await screenshot('02-project-menu');
    await page.keyboard.press('Enter');
    await expect(pinnedProjects()).toHaveText([names[0]]);
    await expect(first).toHaveAttribute('aria-expanded','true');
    await expect(first).toBeFocused();
    await expect(projects()).toHaveCount(3);
    await expect(titles(names[0])).toHaveText(['窗口布局','键盘导航','按钮间距','深色样式','文件树']);
    await expect(project(names[0]).locator('.session-unread')).toHaveCount(1);
    await expect(page.locator('#history-pinned')).toContainText('个人研究笔记');
    await screenshot('03-pinned');

    const more = project(names[0]).getByRole('button',{name:'显示其余 2 条对话',exact:true});
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(titles(names[0])).toHaveCount(7);
    await expect(project(names[0]).getByRole('button',{name:'收起较早的对话',exact:true})).toBeFocused();
    await screenshot('04-expanded');
    await project(names[0]).getByRole('button',{name:'菜单内容',exact:true}).click();
    await page.getByRole('button',{name:'收起较早的对话',exact:true}).click();
    await expect(project(names[0]).getByRole('button',{name:'菜单内容',exact:true})).toHaveAttribute('aria-current','page');
    await expect(page.locator('#sessions [data-chat-id="work-0"]')).toHaveCount(1);

    await pin(names[2]);
    await expect(pinnedProjects()).toHaveText([names[0], names[2]]);
    await close();
    await launch();
    await expect(pinnedProjects()).toHaveText([names[0], names[2]]);
    await pin(names[0],'取消置顶项目');
    await expect(pinnedProjects()).toHaveText([names[2]]);
    await expect(page.locator('#sessions > .history-projects .history-disclosure-label')).toHaveText([names[0], names[1]]);
    await expect(page.locator('#sessions [data-chat-id="work-0"]')).toHaveCount(1);
    await close();
    await launch();
    await expect(pinnedProjects()).toHaveText([names[2]]);
    await desktop.evaluate(w => w.setContentSize(760,615));
    for (const id of ['openProjects','openLibrary','openBrowser','openTasks','openSchedules','openRemote','openCollaboration']) {
      const control = page.locator('#'+id);
      await expect(control).toBeInViewport();
      await control.focus();
      await expect(control).toBeFocused();
    }
    await page.getByRole('button',{name:names[2],exact:true}).focus();
    await expect(page.locator('#pickHarness')).toBeVisible();
    await screenshot('05-narrow');
    assert.deepEqual(errors,[]);
    console.log('PASS: project pin/unpin by keyboard and mouse, stable order after restart, no duplicates, unread and active rows, expandable children, narrow-window tools and harness.');
  } finally {
    if (app) await close().catch(() => {});
    await fs.writeFile(path.join(output,baseline ? 'before.json' : 'after.json'),JSON.stringify(measurements,null,2));
    const temp = await fs.realpath(os.tmpdir());
    const resolved = await fs.realpath(profile);
    if (path.dirname(resolved) === temp && path.basename(resolved).startsWith('cognix-project-tree-')) {
      await fs.rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

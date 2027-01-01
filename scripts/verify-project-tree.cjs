'use strict';
const {revealSidebarActions} = require('./sidebar-actions-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const testRequire = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = testRequire('playwright');
const {expect} = testRequire('playwright/test');
const output = process.env.COGNIX_PROJECT_TREE_OUTPUT || path.join(root,'build','ui-refinement','01-project-tree');
const baseline = process.argv.includes('--baseline');
const names = ['桌面工作台','交付文档','界面评审'];
const searchTerm = '早期布局记录';

async function verify() {
  const profile = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-project-tree-')));
  const exe = baseline ? path.join(root,'dist/CogniX-0.23.0-win-x64/CogniX.exe') :
    process.env.COGNIX_REVIEW_EXE || path.join(root,'build/electron-45.6.0/electron.exe');
  const packaged = baseline || process.env.COGNIX_REVIEW_EXE;
  let app, page, desktop;
  const errors = [];
  const measurements = {};

  async function launch(theme = 'dark') {
    app = await _electron.launch({executablePath:exe,args:[...(packaged ? [] : [root]),'--user-data-dir='+profile]});
    page = await app.firstWindow();
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('#layout')).not.toHaveAttribute('inert','');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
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
  const group = key => page.locator('#sessions .history-disclosure[data-history-key="'+key+'"]');
  const addProject = () => page.getByRole('button',{name:'添加项目',exact:true});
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
      firstProject:await target.isVisible() ? await target.boundingBox() : null, sidebar:await page.locator('#sidebar').boundingBox()};
  }

  try {
    await fs.mkdir(output,{recursive:true});
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      theme:'dark',language:'zh-CN',tray:false,pet:false,hotkey:'',notifications:false,motion:'reduced',
    }));
    await launch();
    if (!baseline) {
      const groups = page.locator('#sessions > .history-group > h3 > .history-disclosure');
      await expect(groups).toHaveText(['置顶','项目','最近']);
      await expect(page.locator('#history-projects .history-project')).toHaveCount(0);
      await screenshot('06-empty');
      for (const key of ['pinned','projects','recent']) await group(key).click();
      await expect(page.locator('#sessions > .history-group > .history-section-body:visible')).toHaveCount(0);
      await expect(groups).toHaveText(['置顶','项目','最近']);
      await group('projects').focus();
      await page.keyboard.press('Tab');
      await expect(addProject()).toBeFocused();
      await screenshot('07-folded');

      const editor = page.getByRole('dialog',{name:'新建项目',exact:true});
      await addProject().press('Enter');
      await expect(editor.getByRole('textbox',{name:'项目名称',exact:true})).toBeFocused();
      await expect(page.locator('#projectsDialog')).toHaveCount(0);
      await editor.getByRole('textbox',{name:'项目名称',exact:true}).fill('取消的项目');
      await editor.getByRole('button',{name:'取消',exact:true}).click();
      await expect(editor).toBeHidden();
      await expect(addProject()).toBeFocused();
      await expect(group('projects')).toHaveAttribute('aria-expanded','false');
      assert.equal(await page.evaluate(async () => (await window.cognix.projectsList()).projects.length),0);

      await addProject().click();
      await editor.getByRole('textbox',{name:'项目名称',exact:true}).fill(names[0]);
      await app.evaluate(({dialog},folder) => {
        dialog.showOpenDialog = async () => ({canceled:false,filePaths:[folder]});
      },profile);
      await editor.getByRole('button',{name:'选择目录…',exact:true}).click();
      await expect(editor.locator('.project-path')).toHaveText(profile);
      await screenshot('08-create');
      await editor.getByRole('button',{name:'创建项目',exact:true}).click();
      await expect(editor).toBeHidden();
      await expect(disclosure(names[0])).toBeFocused();
      await expect(group('projects')).toHaveAttribute('aria-expanded','true');
      await expect(group('pinned')).toHaveAttribute('aria-expanded','false');
      await expect(group('recent')).toHaveAttribute('aria-expanded','false');
      assert.equal(await page.evaluate(async () => (await window.cognix.projectsList()).projects[0].directory),profile);
      await screenshot('09-created');
      await addProject().click();
      await editor.getByRole('textbox',{name:'项目名称',exact:true}).fill(names[1]);
      await editor.getByRole('button',{name:'创建项目',exact:true}).click();
      await expect(disclosure(names[1])).toBeFocused();
      assert.equal(await page.evaluate(async () => (await window.cognix.projectsList()).projects[1].directory),'');
    }
    const ids = await page.evaluate(async names => {
      let snapshot;
      for (const name of names) snapshot = await window.cognix.projectsChange({type:'create',name});
      return snapshot.projects.map(project => project.id);
    },baseline ? names : names.slice(2));
    await close();
    const chats = [
      {id:'personal',title:'个人研究笔记',pinned:true},
      {id:'recent',title:'普通对话记录'},
      ...['窗口布局','键盘导航','按钮间距','深色样式','文件树','滚动检查','菜单内容'].map((title,i) => ({
        id:'work-'+i,title,updated:300-i,projectId:ids[0],unread:i===1,pinned:i===0,
      })),
      {id:'docs',title:'交付清单 · '+searchTerm,projectId:ids[1]},
      {id:'review',title:'评审记录',projectId:ids[2]},
    ].map(chat => ({messages:[],draft:'验收示例',updated:100,scene:'codex',harness:'codex',...chat}));
    const source = chats.find(chat => chat.id === 'work-1');
    source.messages = [{id:'project-search-q',role:'user',parentId:null,text:'核对来源'},
      {id:'project-search-a',role:'assistant',parentId:'project-search-q',text:'请从 **'+searchTerm+'** 读起。',status:'done'}];
    source.headId = 'project-search-a';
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
    await expect(item('项目设置')).toBeFocused();
    await screenshot('02-project-menu');
    await page.keyboard.press('End');
    await expect(item('置顶项目')).toBeFocused();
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
    await expect(page.locator('#history-projects .history-disclosure-label')).toHaveText([names[0], names[1]]);
    await expect(page.locator('#sessions [data-chat-id="work-0"]')).toHaveCount(1);
    await close();
    await launch();
    await expect(pinnedProjects()).toHaveText([names[2]]);
    await desktop.evaluate(w => w.setContentSize(760,615));
    for (const id of ['toggleSidebarTools','desktopSettings']) {
      await expect(page.locator('#'+id)).toBeInViewport();
    }
    const toggle = page.locator('#toggleSidebarTools');
    await expect(toggle).toHaveAttribute('aria-expanded','false');
    const additionalControls = ['openProjects','openTasks','openRemote','openLibrary','openCollaboration','openSchedules']
      .map(id => page.locator('#'+id));
    for (const control of additionalControls) await expect(control).toBeHidden();
    await revealSidebarActions(page);
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    for (const control of additionalControls) {
      await control.focus();
      await expect(control).toBeFocused();
      await expect(control).toBeInViewport();
    }
    await page.getByRole('button',{name:names[2],exact:true}).focus();
    await expect(page.locator('#pickHarness')).toBeVisible();
    await screenshot('05-narrow');
    await additionalControls.at(-1).focus();
    await page.keyboard.press('Escape');
    await expect(toggle).toHaveAttribute('aria-expanded','false');
    await expect(toggle).toBeFocused();
    await desktop.evaluate(w => w.setContentSize(1240,820));
    for (const key of ['pinned','projects','recent']) {
      if (await group(key).getAttribute('aria-expanded') === 'true') await group(key).click();
    }
    await expect(group('projects')).toHaveAttribute('aria-description','包含未读对话');
    await screenshot('10-folded-unread-dark');
    await page.locator('#desktopSettings').click();
    await page.locator('#pref-theme').selectOption('light');
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','light');
    await screenshot('11-folded-unread-light');

    const modal = page.locator('#modal');
    const input = modal.locator('#globalSearchInput');
    const results = modal.locator('.session-search-result');
    const scope = modal.getByRole('combobox',{name:'项目范围',exact:true});
    await page.keyboard.press('Control+k');
    await input.fill(searchTerm);
    await expect(results).toHaveCount(2);
    await expect(results.getByText('标题匹配',{exact:true})).toHaveCount(1);
    await expect(results.getByText('正文匹配',{exact:true})).toHaveCount(1);
    await scope.selectOption({label:names[0]});
    await expect(results).toHaveCount(1);
    await expect(results.first()).toContainText('正文匹配');
    await screenshot('12-scoped-search');
    await input.press('ArrowDown');
    await expect(results.first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#message-project-search-a mark.chat-find-current')).toHaveText(searchTerm);
    await expect(page.locator('#message-project-search-a mark.chat-find-current')).toBeInViewport();
    await screenshot('13-jump-to-original');
    await page.locator('#chatFindInput').press('Escape');

    await page.getByRole('button',{name:'筛选与排序',exact:true}).click();
    await scope.selectOption({label:names[1]});
    await modal.getByRole('button',{name:'应用',exact:true}).click();
    await expect(projects()).toHaveCount(1);
    await expect(disclosure(names[1])).toBeVisible();
    await page.locator('#historyProjectFilter').press('Enter');
    await expect(disclosure(names[0])).toBeVisible();

    await disclosure(names[1]).press('Shift+F10');
    await item('搜索此项目的对话').press('Enter');
    await expect(scope).toHaveValue('project:'+ids[1]);
    await input.press('Escape');
    await disclosure(names[1]).press('Shift+F10');
    await item('归档项目对话…').press('Enter');
    await modal.getByRole('button',{name:'归档对话',exact:true}).press('Enter');
    await expect.poll(() => page.evaluate(async () => (await window.cognix.loadState()).chats.find(chat => chat.id === 'docs')?.archived)).toBe(true);
    await disclosure(names[1]).press('Shift+F10');
    await item('查看项目已归档对话').press('Enter');
    await expect(scope).toHaveValue('project:'+ids[1]);
    await expect(modal.getByRole('combobox',{name:'搜索范围',exact:true})).toHaveValue('archived');
    await expect(results).toHaveCount(1);
    await input.press('Escape');

    await disclosure(names[1]).press('Shift+F10');
    await item('项目设置').press('Enter');
    await expect(page.locator('#projectPicker option:checked')).toHaveText(names[1]);
    await page.locator('[data-project-settings]').click();
    const rename = page.locator('dialog.project-editor');
    const newName = names[1]+'（已复核）';
    await rename.getByRole('textbox',{name:'项目名称',exact:true}).fill(newName);
    await rename.getByRole('button',{name:'保存项目设置',exact:true}).press('Enter');
    await expect(rename).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(disclosure(newName)).toBeVisible();

    await app.evaluate(({shell}) => {shell.openPath = async folder => {globalThis.cognixProjectFolder = folder; return '';};});
    await disclosure(names[0]).press('Shift+F10');
    await item('在资源管理器中打开目录').press('Enter');
    await expect.poll(() => app.evaluate(() => globalThis.cognixProjectFolder)).toBe(profile);

    await disclosure(names[0]).focus();
    await page.keyboard.press('Tab');
    const projectNew = project(names[0]).locator('.project-history-new');
    await expect(projectNew).toBeFocused();
    await projectNew.press('Enter');
    await expect(page.locator('#composerProject span')).toHaveText(names[0]);
    const draft = '重启后继续的项目草稿';
    await page.locator('#prompt').fill(draft);
    await expect.poll(() => page.evaluate(async () => {
      const {chats,selected} = await window.cognix.loadState();
      const {projectId,cwd,draft} = chats.find(chat => chat.id === selected);
      return {projectId,cwd,draft};
    })).toEqual({projectId:ids[0],cwd:profile,draft});
    await disclosure(names[0]).press('ArrowLeft');
    await expect(disclosure(names[0])).toHaveAttribute('aria-expanded','false');
    await group('projects').press('ArrowLeft');
    await expect(group('projects')).toHaveAttribute('aria-expanded','false');
    await close();
    await launch('light');
    for (const key of ['pinned','projects','recent']) await expect(group(key)).toHaveAttribute('aria-expanded','false');
    await expect(page.locator('#prompt')).toHaveValue(draft);
    await expect(page.locator('#composerProject span')).toHaveText(names[0]);
    await group('projects').press('ArrowRight');
    await expect(disclosure(names[0])).toHaveAttribute('aria-expanded','false');
    await screenshot('14-restored-sidebar');

    await desktop.evaluate(w => w.setContentSize(600,720));
    await page.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await page.keyboard.press('Control+k');
    const narrowSearch = page.locator('#modal');
    await narrowSearch.locator('#globalSearchInput').fill(searchTerm);
    await narrowSearch.getByRole('combobox',{name:'项目范围',exact:true}).selectOption({label:names[0]});
    assert.ok(await narrowSearch.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth), 'Project search overflows the narrow dialog');
    await expect(narrowSearch.locator('.session-search-result').first()).toContainText('正文匹配');
    await screenshot('15-narrow-dark-search');
    assert.deepEqual(errors,[]);
    console.log('PASS: three groups, project actions, scoped search and exact jump, archive, project folder and draft, fold and pin after restart, keyboard and narrow-window tools.');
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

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
const capture = process.argv.includes('--screenshots');
const toolbarBaseline = process.argv.includes('--toolbar-baseline');
const output = path.join(root,'build',toolbarBaseline || process.argv.includes('--toolbar') ? 'qa-sidebar-toolbar' : 'visual-v03');
const longProject = '区域工作区 · 查阅湖畔沿线的指南、交通信息与无障碍路线材料';

async function native(app,page,fn,arg) {
  const handle = await app.browserWindow(page);
  try {return await handle.evaluate(fn,arg);}
  finally {await handle.dispose();}
}

async function shot(app,page,name) {
  if (!capture) return;
  await fs.mkdir(output,{recursive:true});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await native(app,page,async (win,filename) => {
    const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
    if (image.isEmpty()) throw new Error('Electron returned an empty capture');
    await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
  },path.join(output,name+'.png'));
}

function chat(id,title,updated,extra = {}) {
  const message = {id:id+'-q',role:'user',parentId:null,text:'整理今天收到的资料。'};
  const reply = {id:id+'-a',role:'assistant',parentId:message.id,harness:'codex',status:'done',
    text:'建议按来源和使用场景整理，再核对关键条目。'};
  return {id,title,updated,harness:'codex',headId:reply.id,messages:[message,reply],...extra};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-visual-v03-'));
  let app, page;
  const errors = [];
  async function launch() {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    page = await app.firstWindow();
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator(toolbarBaseline ? '#historyFilter' : '#historySettings')).toBeVisible();
  }
  const row = id => page.locator('.session-row[data-chat-id="'+id+'"]');
  const opener = id => row(id).locator('.session-open');
  const menu = id => row(id).locator('.session-menu');
  const header = key => page.locator('.history-disclosure[data-history-key="'+key+'"]');
  const current = () => page.locator('#sessions .session-open[aria-current=page]');
  const modal = () => page.locator('#modal');
  const scroll = () => page.locator('#sessions').evaluate(el => el.scrollTop);
  const resize = (width,height) => native(app,page,(win,size) => win.setContentSize(...size),[width,height]);
  async function drag(source,target,verifyCue) {
    const start = await source.boundingBox(), end = await target.boundingBox();
    await page.mouse.move(start.x+start.width/2,start.y+start.height/2);
    await page.mouse.down();
    try {
      await page.mouse.move(start.x+start.width/2+10,start.y+start.height/2,{steps:4});
      await page.mouse.move(end.x+end.width/2,end.y+end.height/2,{steps:7});
      await page.mouse.move(end.x+end.width/2+1,end.y+end.height/2);
      if (verifyCue) await verifyCue();
    } finally {await page.mouse.up();}
  }

  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),
      JSON.stringify({hotkey:'',language:'zh-CN',theme:'light',motion:'reduced',tray:false,pet:false,notifications:false}));
    await launch();
    const [first,second] = await page.evaluate(async names => {
      let catalog;
      for (const name of names) catalog = await window.cognix.projectsChange({type:'create',name});
      return names.map(name => catalog.projects.find(project => project.name === name).id);
    },[longProject,'备选项目']);
    await app.close(); app=null;
    const samples = [chat('focused','日程梳理',60),chat('unread','未读的会议笔记',50,{unread:true}),
      chat('drag','待整理的资料',40,{draft:'仅保留原草稿'}),chat('pinned','置顶的旅程清单',15,{pinned:true}),
      chat('other-project','项目中的已存对话',10,{projectId:second})];
    for (let i=1;i<=24;i++) samples.push(chat('project-'+i,'湖畔材料 '+String(i).padStart(2,'0'),40-i,{projectId:first}));
    await fs.writeFile(path.join(profile,'conversations.json'),
      JSON.stringify({version:2,selected:'focused',chats:samples}));
    await launch();
    await resize(1240,880);
    await expect(current()).toHaveText('日程梳理');
    const prefix = toolbarBaseline ? 'before' : 'after';
    if (toolbarBaseline || process.argv.includes('--toolbar')) {
      await shot(app,page,prefix+'-light');
      await page.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
      await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
      await shot(app,page,prefix+'-dark');
      await native(app,page,win => win.setMinimumSize(420,500));
      await resize(490,620);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(680);
      await expect(page.locator('#sidebar')).toBeHidden();
      await page.locator('#toggleSidebar').click();
      await expect(page.locator('#sidebar')).toBeVisible();
      await shot(app,page,prefix+'-narrow');
      if (!toolbarBaseline) {
        await page.locator('#searchChats').click();
        await expect(modal().locator('#globalSearchInput')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator('#searchChats')).toBeFocused();
        await page.locator('#historySettings').click();
        await expect(modal().locator('#historyFilter')).toBeInViewport();
        await page.keyboard.press('Escape');
        await expect(page.locator('#historySettings')).toBeFocused();
      }
      await page.locator('#sidebarShade').click({position:{x:380,y:80}});
      await resize(1240,880);
      await page.evaluate(() => window.cognix.desktop.update({theme:'light'}));
      await expect(page.locator('html')).toHaveAttribute('data-color-theme','light');
      if (toolbarBaseline) return;
    }
    const history = page.locator('.history-header');
    const settings = history.locator('#historySettings');
    const search = history.locator('#searchChats');
    await expect(history.locator('h2')).toHaveText('对话');
    await expect(history.locator('button')).toHaveCount(2);
    await expect(page.locator('#historyFilters')).toBeHidden();
    await expect(page.locator('#extraSidebarTools')).toBeHidden();
    await expect(page.locator('#sessions > .history-group > h3 .history-disclosure-label')).toHaveText(['置顶','项目','最近']);
    await expect(page.locator('[data-history-key="add-project"]')).toBeVisible();
    await search.focus();
    await page.keyboard.press('Tab');
    await expect(settings).toBeFocused();
    await settings.press('Enter');
    await modal().locator('#historyFilter').selectOption('unread');
    await modal().getByRole('button',{name:'应用',exact:true}).press('Enter');
    await expect(page.locator('#historyRangeFilter')).toHaveAccessibleName(/未读/);
    await expect(settings).toHaveAttribute('data-filtered','');
    await expect(page.locator('#sessions .session-row')).toHaveCount(1);
    await shot(app,page,'after-active-filter');
    await page.locator('#historyRangeFilter').press('Enter');
    await expect(settings).toBeFocused();
    await expect(page.locator('#historyFilters')).toBeHidden();
    await search.press('Enter');
    await expect(modal().locator('#globalSearchInput')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).toBeFocused();
    const project = header('project:'+first);
    const target = header('project:'+second);
    await expect(project).toHaveAttribute('aria-expanded','false');
    assert.ok(await project.locator('span').evaluate(el => el.scrollWidth > el.clientWidth));
    await expect(project).toHaveAttribute('title',longProject);
    await expect(row('pinned')).toBeVisible();
    await expect(row('unread').locator('.session-unread')).toBeVisible();
    await expect(menu('unread')).toHaveCSS('opacity','0');
    await row('unread').hover();
    await expect(menu('unread')).toHaveCSS('opacity','1');
    const fill = id => row(id).evaluate(node => getComputedStyle(node).backgroundColor);
    assert.notEqual(await fill('focused'),await fill('unread'));
    await shot(app,page,'light-hover');
    await opener('unread').focus();
    await page.keyboard.press('Shift+F10');
    const options = page.locator('#workspaceMenu');
    await expect(options).toBeVisible();
    await expect(options.getByRole('menuitem',{name:'重命名…',exact:true})).toBeFocused();
    await shot(app,page,'keyboard-row-menu');
    await page.keyboard.press('Escape');
    await expect(opener('unread')).toBeFocused();
    await expect(current()).toHaveText('日程梳理');

    const pinTarget = header('pinned');
    await drag(opener('unread'),pinTarget);
    await expect(page.locator('.history-section').filter({has:pinTarget}).locator(row('unread'))).toBeVisible();
    await expect(current()).toHaveText('日程梳理');
    await menu('unread').click();
    await options.getByRole('menuitem',{name:'取消置顶',exact:true}).click();
    await expect(page.locator('.history-section').filter({has:header('recent')}).locator(row('unread'))).toBeVisible();

    await opener('drag').scrollIntoViewIfNeeded();
    await target.scrollIntoViewIfNeeded();
    await drag(opener('drag'),target, async () => {
      await expect(target).toHaveAttribute('data-drop-ready','');
      const {width, physicalPixel} = await target.evaluate(node => ({
        width: parseFloat(getComputedStyle(node,'::before').borderBottomWidth),
        physicalPixel: 1 / devicePixelRatio,
      }));
      assert.ok(width > 0 && Math.abs(width - 2) < physicalPixel, `Unexpected drop indicator width: ${width}px`);
      await shot(app,page,'drag-insertion');
    });
    await expect(modal().getByRole('button',{name:'备选项目',exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal()).toBeHidden();
    await expect(target).not.toHaveAttribute('data-drop-ready','');
    await expect(current()).toHaveText('日程梳理');
    await drag(opener('drag'),target);
    await modal().getByRole('button',{name:'备选项目',exact:true}).click();
    await expect(page.locator('.history-project').filter({has:target}).locator(row('drag'))).toBeVisible();
    await expect(current()).toHaveText('日程梳理');
    await expect.poll(() => page.evaluate(async () => (await window.cognix.loadState()).chats.find(c=>c.id==='drag')?.draft)).toBe('仅保留原草稿');

    await project.focus();
    await page.keyboard.press('ArrowRight');
    await expect(project).toHaveAttribute('aria-expanded','true');
    await expect(project).toBeFocused();
    await expect(row('project-1')).toBeVisible();
    assert.ok((await row('project-1').boundingBox()).x > (await project.boundingBox()).x);
    await opener('project-1').click();
    await expect(current()).toHaveText('湖畔材料 01');
    await project.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(project).toHaveAttribute('aria-expanded','false');
    await expect(project).toHaveAttribute('aria-description','当前对话位于此项目');
    await expect(page.locator('#pageTitle')).toHaveText('湖畔材料 01');
    await page.keyboard.press('ArrowRight');
    await expect(current()).toHaveText('湖畔材料 01');
    await shot(app,page,'expanded-project');

    await page.locator('#openProjects').click();
    await page.getByRole('dialog',{name:'项目与 Space'}).getByRole('button',{name:'项目设置',exact:true}).click();
    const editor = page.getByRole('dialog',{name:'项目设置',exact:true});
    await editor.getByRole('textbox',{name:'项目名称',exact:true}).fill(longProject+' · 本轮更新');
    await editor.getByRole('button',{name:'保存项目设置',exact:true}).click();
    await expect(editor).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(project).toHaveAttribute('title',longProject+' · 本轮更新');
    await expect(project).toHaveAttribute('aria-expanded','true');

    const more = page.locator('.history-more[data-history-key="project:'+first+':more"][aria-expanded=false]');
    if (await more.count()) await more.click();
    await opener('project-12').scrollIntoViewIfNeeded();
    await opener('project-12').focus();
    const beforeRename = await scroll();
    assert.ok(beforeRename>100);
    await page.keyboard.press('Shift+F10');
    await options.getByRole('menuitem',{name:'重命名…',exact:true}).click();
    await modal().getByRole('textbox',{name:'对话标题'}).fill('第十二条材料 · 已重命名');
    await modal().getByRole('button',{name:'保存标题',exact:true}).click();
    await expect(menu('project-12')).toBeFocused();
    await expect(opener('project-12')).toHaveText('第十二条材料 · 已重命名');
    assert.ok(Math.abs((await scroll())-beforeRename)<=3);
    await expect(current()).toHaveText('湖畔材料 01');
    await page.locator('#toggleSidebar').click();
    await expect(page.locator('#sidebar')).toBeHidden();
    await page.locator('#toggleSidebar').click();
    assert.ok(Math.abs((await scroll())-beforeRename)<=3);
    await expect(current()).toHaveText('湖畔材料 01');
    await page.locator('#desktopSettings').click();
    await modal().locator('#pref-theme').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await page.keyboard.press('Escape');
    await expect(modal()).toBeHidden();
    await page.locator('#sessions').evaluate(el => {el.scrollTop=0;});
    await shot(app,page,'dark-project');
    await page.locator('#desktopSettings').click();
    await modal().locator('#pref-contrast').selectOption('high');
    await modal().locator('#pref-fontSize').selectOption('extra-large');
    await expect.poll(() => native(app,page,win => win.webContents.getZoomFactor())).toBe(1.3);
    await page.keyboard.press('Escape');
    await resize(760,595);
    await expect(page.locator('#toggleSidebar')).toHaveAttribute('aria-expanded','false');
    await page.locator('#toggleSidebar').click();
    await expect(page.locator('#sidebar')).toBeVisible();
    await expect(page.locator('#newChat')).toBeFocused();
    await expect(page.locator('#main')).toHaveJSProperty('inert',true);
    await expect(page.locator('#desktopSettings')).toBeInViewport();
    await opener('project-1').scrollIntoViewIfNeeded();
    await expect(current()).toBeInViewport();
    await shot(app,page,'narrow-zoomed');
    await page.keyboard.press('Escape');
    await expect(page.locator('#sidebar')).toBeHidden();
    await expect(page.locator('#toggleSidebar')).toBeFocused();
    await expect(page.locator('#main')).toHaveJSProperty('inert',false);
    assert.deepEqual(errors,[]);
    console.log('PASS: pinned/project/recent tree, hover and unread, row menu and rename, native drag insertion and move, scroll and selection, dark theme and 130% narrow drawer.');
  } finally {
    if (app) await app.close();
    const directory = await fs.realpath(profile);
    if (path.dirname(directory) === temp && path.basename(directory).startsWith('cognix-visual-v03-')) {
      await fs.rm(directory,{recursive:true,force:true,maxRetries:5});
    }
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

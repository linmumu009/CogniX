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
const visual09 = process.argv.includes('--visual-09');
const rowActions = process.argv.includes('--row-actions');
const alignmentBefore = process.argv.includes('--alignment-before');
const alignment = alignmentBefore || process.argv.includes('--alignment');
const capture = visual09 || alignment || rowActions || process.argv.includes('--screenshots');
const toolbarBaseline = process.argv.includes('--toolbar-baseline');
const output = path.join(root,'build',rowActions ? 'qa-sidebar-row-actions' : alignment ? 'qa-sidebar-alignment' : visual09 ? 'qa-main-visual-09' :
  toolbarBaseline || process.argv.includes('--toolbar') ? 'qa-sidebar-toolbar' : 'visual-v03');
const longProject = '区域工作区 · 查阅湖畔沿线的指南、交通信息与无障碍路线材料';
const longChat = '未读的会议笔记 · 复核湖畔沿线无障碍交通指引以及第三季度发布的后续补充材料';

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
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile,...(visual09 || alignment || rowActions ? ['--force-device-scale-factor=1'] : [])],timeout:30000});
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

  async function verifyVisual09() {
    const more = page.locator('.sidebar-footer #toggleSidebarTools');
    const tools = page.locator('#extraSidebarTools');
    const tabs = page.locator('#sessions > .history-group > h3');
    const projects = tabs.filter({hasText:'项目'});
    const add = projects.getByRole('button',{name:'添加项目',exact:true});
    const arrow = projects.locator('.history-chevron');
    const title = opener('unread').locator('.session-title');
    const setting = page.locator('#desktopSettings');
    await expect(tabs.locator('.history-disclosure-label')).toHaveText(['置顶','项目','最近']);
    await expect(page.locator('.sidebar-actions #toggleSidebarTools')).toHaveCount(0);
    await expect(more).toHaveAccessibleName('更多');
    await expect(tools).toBeHidden();
    await expect(setting).toBeVisible();
    await expect(row('focused').locator('.session-open svg')).toHaveCount(0);
    await expect(row('pinned').locator('.session-open > svg')).toHaveCount(1);
    const shell = await page.locator('#sidebar').evaluate(node => ({
      marker:getComputedStyle(node.querySelector('.session-row.selected'),'::before').content,
      bottomRules:[...node.querySelectorAll('.sidebar-footer')].map(row => getComputedStyle(row).borderTopWidth),
    }));
    assert.deepEqual(shell,{marker:'none',bottomRules:['0px']});
    await expect(opener('unread')).toHaveAccessibleName(longChat);
    await expect(opener('unread')).toHaveAttribute('title',new RegExp('^'+longChat));
    await expect(title).toHaveCSS('mask-image',/linear-gradient/);
    assert.ok(await title.evaluate(node => node.scrollWidth > node.clientWidth));
    async function checkStatus(id,status) {
      await expect(row(id).locator('.session-indicator')).toHaveAttribute('data-status',status);
      const bounds = await row(id).evaluate(node => {
        const [name,menu,status] = ['.session-title','.session-menu','.session-indicator']
          .map(selector => node.querySelector(selector).getBoundingClientRect());
        return {name:name.right,menuStart:menu.left,menuEnd:menu.right,status:status.left};
      });
      assert.ok(bounds.name <= bounds.menuStart && bounds.menuEnd <= bounds.status,'title, menu and status overlap');
    }
    await checkStatus('unread','unread');
    await page.evaluate(() => {
      const reply = id => state.chats.find(chat => chat.id===id).messages.at(-1);
      Object.assign(reply('drag'),{status:'pending',timeline:[]});
      Object.assign(reply('other-project'),{status:'pending',timeline:[{id:'fixture-approval',status:'waiting'}]});
      renderSidebar();CognixTasks.sync();
    });
    await checkStatus('drag','running');
    await expect(row('drag').locator('.session-spinner')).toBeVisible();
    await expect(more).toHaveAccessibleDescription('1 待处理');

    await page.locator('.history-heading').hover();
    await page.locator('body').evaluate(() => document.activeElement?.blur());
    await expect(arrow).toHaveCSS('opacity','0');
    await expect(add).toHaveCSS('opacity','0');
    await shot(app,page,'light-sidebar');
    await projects.hover();
    await expect(arrow).toHaveCSS('opacity','1');
    await expect(add).toHaveCSS('opacity','1');
    await page.locator('.history-heading').hover();
    await projects.getByRole('button',{name:'项目',exact:true}).focus();
    await page.keyboard.press('Tab');
    await expect(add).toBeFocused();
    await expect(add).toHaveCSS('opacity','1');
    await shot(app,page,'keyboard-project');
    await add.press('Enter');
    const editor = page.getByRole('dialog',{name:'新建项目'});
    await expect(editor).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor).toBeHidden();
    await expect(add).toBeFocused();

    await more.press('ArrowDown');
    await expect(more).toHaveAttribute('aria-expanded','true');
    await expect(tools.getByRole('button')).toHaveCount(5);
    await expect(tools.locator('#openTasks')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tools).toBeHidden();
    await expect(more).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(setting).toBeFocused();
    await page.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await page.locator('.history-heading').hover();
    await page.locator('body').evaluate(() => document.activeElement?.blur());
    await shot(app,page,'dark-sidebar');
    await more.click();
    await page.locator('.history-heading').hover();
    await shot(app,page,'dark-more');
    await tools.locator('#openLibrary').click();
    await expect(page.locator('#libraryDialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tools.locator('#openLibrary')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tools).toBeHidden();

    await native(app,page,win => win.setMinimumSize(420,500));
    await resize(490,620);
    await expect(page.locator('#sidebar')).toBeHidden();
    await page.locator('#toggleSidebar').click();
    const input = await page.context().newCDPSession(page);
    await input.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    await expect.poll(() => page.evaluate(() => matchMedia('(hover:none), (any-pointer:coarse)').matches)).toBe(true);
    await expect(arrow).toHaveCSS('opacity','1');
    await expect(add).toHaveCSS('opacity','1');
    await expect(menu('unread')).toHaveCSS('opacity','1');
    await expect(page.locator('.project-history-new').first()).toHaveCSS('opacity','1');
    await expect(page.locator('.project-history-menu').first()).toHaveCSS('opacity','1');
    const box = await more.boundingBox();
    await input.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width/2,y:box.y+box.height/2}]});
    await input.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await expect(tools).toBeVisible();
    await expect(setting).toBeInViewport();
    await shot(app,page,'dark-touch-more');
    await input.detach();
    await page.evaluate(() => window.cognix.desktop.update({language:'en'}));
    await expect(more).toHaveAccessibleName('More');
    assert.deepEqual(errors,[]);
    console.log('PASS: cleaner sidebar, fading full titles, unread and running states, More, and mouse, keyboard and touch in Windows Electron.');
  }

  async function verifyAlignment(projectId) {
    const project = header('project:'+projectId);
    await project.press('ArrowRight');
    await opener('project-1').click();
    const title = id => opener(id).locator('.session-title');
    const label = disclosure => disclosure.locator('.history-disclosure-label');
    const continuation = opener('continued').locator('.continuation-icon');
    async function position(locator,edge = 'left') {
      return locator.evaluate((node,edge) => node.getBoundingClientRect()[edge],edge);
    }
    async function checkColumns() {
      if (alignmentBefore) return;
      const left = await position(label(header('recent')));
      assert.equal(await position(project.locator('svg:not(.history-chevron)').first()),left);
      for (const id of ['focused','continued','unread','drag','pinned']) {
        assert.equal(await position(title(id)),left,id+' shares the top-level text column');
      }
      const nested = await position(label(project));
      assert.ok(nested > left);
      assert.equal(await position(title('project-1')),nested);
      assert.equal(await position(title('project-2')),nested);
      const more = page.locator('.history-more[data-history-key="project:'+projectId+':more"]');
      assert.equal(await more.evaluate(node => node.getBoundingClientRect().left+parseFloat(getComputedStyle(node).paddingInlineStart)),nested);
      assert.equal(await position(row('project-1')),await position(project));
      assert.ok(await position(title('unread'),'right') <= await position(row('unread').locator('.session-indicator')));
      await expect(opener('continued')).toHaveAccessibleName('新分支 · 日程梳理');
      await expect(continuation).toHaveCount(0);
    }
    const prefix = alignmentBefore ? 'before' : 'after';
    await page.locator('.history-heading').hover();
    await checkColumns();
    await shot(app,page,prefix+'-light');
    await page.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await project.hover();
    await checkColumns();
    await shot(app,page,prefix+'-dark');
    await native(app,page,win => win.setMinimumSize(420,500));
    await resize(490,720);
    await expect(page.locator('#sidebar')).toBeHidden();
    await page.locator('#toggleSidebar').click();
    await expect(page.locator('#sidebar')).toBeVisible();
    await checkColumns();
    await shot(app,page,prefix+'-narrow');
    assert.deepEqual(errors,[]);
    console.log(alignmentBefore ? 'Captured the original sidebar in light, dark and narrow windows.' :
      'PASS: sidebar columns and trailing chat badges in light, dark and narrow windows.');
  }

  async function verifyRowActions(projectId) {
    const project = header('project:'+projectId);
    const projectRow = page.locator('.history-project > h3').filter({has:project});
    const newChat = projectRow.locator('.project-history-new');
    const projectMenu = projectRow.locator('.project-history-menu');
    const selectedMenu = menu('project-1');
    const elsewhere = page.locator('.history-heading');
    await project.press('ArrowRight');
    await opener('project-1').click();
    await elsewhere.hover();
    await expect(current()).toHaveText('湖畔材料 01');
    for (const button of [newChat,projectMenu,selectedMenu]) await expect(button).toHaveCSS('opacity','0');
    await expect(row('unread').locator('.session-indicator')).toHaveCSS('opacity','1');
    await shot(app,page,'idle-light');

    await project.hover();
    await expect(newChat).toHaveCSS('opacity','1');
    await expect(projectMenu).toHaveCSS('opacity','1');
    await expect(selectedMenu).toHaveCSS('opacity','0');
    await shot(app,page,'hover-project');
    await opener('project-1').hover();
    await expect(newChat).toHaveCSS('opacity','0');
    await expect(projectMenu).toHaveCSS('opacity','0');
    await expect(selectedMenu).toHaveCSS('opacity','1');
    await shot(app,page,'hover-chat');
    await selectedMenu.click();
    await expect(selectedMenu).toHaveAttribute('aria-expanded','true');
    await elsewhere.hover();
    await expect(selectedMenu).toHaveCSS('opacity','0');
    await page.keyboard.press('Escape');
    await opener('project-1').press('Tab');
    await expect(selectedMenu).toBeFocused();
    await expect(selectedMenu).toHaveCSS('opacity','1');
    await project.press('Tab');
    await expect(newChat).toBeFocused();
    await expect(newChat).toHaveCSS('opacity','1');
    assert.deepEqual(errors,[]);
    console.log('PASS: sidebar controls follow row hover, mouse focus and keyboard focus.');
  }

  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),
      JSON.stringify({hotkey:'',language:'zh-CN',theme:'light',motion:'reduced',tray:false,pet:false,notifications:false}));
    await launch();
    const [first,second] = await page.evaluate(async names => {
      let catalog;
      for (const name of names) catalog = await window.cognix.projectsChange({type:'create',name});
      return names.map(name => catalog.projects.find(project => project.name === name).id);
    },[alignment || rowActions ? '桌面体验' : longProject,'备选项目']);
    await app.close(); app=null;
    const samples = [chat('focused','日程梳理',60),chat('unread',visual09 ? longChat : '未读的会议笔记',50,{unread:true}),
      chat('drag','待整理的资料',40,{draft:'仅保留原草稿'}),chat('pinned','置顶的旅程清单',15,{pinned:true}),
      chat('other-project','项目中的已存对话',10,{projectId:second})];
    for (let i=1;i<=24;i++) samples.push(chat('project-'+i,'湖畔材料 '+String(i).padStart(2,'0'),40-i,{projectId:first}));
    if (alignment) {
      const continued = chat('continued','续聊 · 日程梳理',55);
      continued.messages[0].inherited = true;
      samples.push(continued);
    }
    await fs.writeFile(path.join(profile,'conversations.json'),
      JSON.stringify({version:2,selected:'focused',chats:samples}));
    await launch();
    await resize(1240,880);
    await expect(current()).toHaveText('日程梳理');
    if (rowActions) {await verifyRowActions(first);return;}
    if (alignment) {await verifyAlignment(first);return;}
    if (visual09) {await verifyVisual09();return;}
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
    assert.equal((await opener('project-1').locator('.session-title').boundingBox()).x,
      (await project.locator('.history-disclosure-label').boundingBox()).x);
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

    await require('./sidebar-actions-fixture.cjs').revealSidebarActions(page);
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
    await modal().locator('#preference-category-input').click();
    await modal().locator('#pref-fontSize').selectOption('13.5');
    await expect.poll(() => native(app,page,win => win.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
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

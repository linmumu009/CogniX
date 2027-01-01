'use strict';
const {revealSidebarActions} = require('./sidebar-actions-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

function sampleChat(id,title,projectId,tags = {}) {
  const now = Date.now();
  const question = {id:id+'-q',role:'user',parentId:null,text:'巡检时应该带什么？'};
  const answer = {id:id+'-a',role:'assistant',parentId:question.id,harness:'codex',status:'done',
    text:'先打开湖畔巡检记录。用巡检模板记录时间和水位。'};
  return {id,title,projectId,harness:'codex',headId:answer.id,messages:[question,answer],updated:now,...tags};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-visual-v10-'));
  let app, page;
  const output = path.join(root,'build','visual-v10');
  const baseline = process.argv.includes('--baseline');
  async function native(fn,arg) {
    const win = await app.browserWindow(page);
    try {return await win.evaluate(fn,arg);}
    finally {await win.dispose();}
  }
  async function shot(name) {
    if (!baseline && !process.argv.includes('--screenshots')) return;
    await fs.mkdir(output,{recursive:true});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await native(async (win,filename) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Electron returned an empty capture');
      await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
    },path.join(output,(baseline ? 'before-' : '')+name+'.png'));
  }
  const resize = (width,height) => native((win,size) => win.setContentSize(...size),[width,height]);
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'), JSON.stringify({
      hotkey:'',language:'zh-CN',theme:'light',motion:'reduced',tray:false,pet:false,notifications:false,
    }));
    const exe = process.env.COGNIX_REVIEW_EXE;
    async function open() {
      app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
        args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
      page = await app.firstWindow();
      await expect(page.locator('#toggleSidebarTools')).toBeVisible();
    }
    await open();
    const ids = await page.evaluate(async () => {
      const api = window.cognix;
      await api.projectsChange({type:'create',name:'湖畔巡检'});
      const project = (await api.projectsList()).projects[0];
      await api.libraryChange({type:'createFolder',name:'外业记录'});
      const folder = (await api.libraryList()).folders[0];
      const favored = await api.librarySave({kind:'text',format:'txt',name:'A 巡检清单.txt',text:'第一站：北岸雨量站'});
      const field = await api.librarySave({kind:'text',format:'txt',name:'B 水位观测.txt',text:'三号采样点 · 水位 1.25 m'});
      const trash = await api.librarySave({kind:'text',format:'txt',name:'C 旧版巡检表.txt',text:'旧模板'});
      await api.libraryChange({type:'move',id:favored.id,folderId:folder.id});
      await api.libraryChange({type:'favorite',id:favored.id,value:true});
      await api.libraryChange({type:'trash',id:trash.id});
      for (const file of [favored,field]) await api.projectsChange({type:'linkMaterial',projectId:project.id,materialId:file.id});
      await api.projectsChange({type:'savePage',projectId:project.id,title:'采样时间表',text:'07:30 北岸'});
      return {project:project.id,favored:favored.id,field:field.id,trash:trash.id};
    });
    await app.close(); app = null;
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({
      version:2,selected:'field',chats:[
        sampleChat('field','准备外业巡检',ids.project,{pinned:true}),
        sampleChat('old','去年巡检复盘',ids.project,{archived:true}),
        sampleChat('home','在家整理巡检资料',null),
      ],
    }));
    await open();
    await resize(1240,820);
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    const search = page.locator('#globalSearchInput');
    const projects = page.locator('#projectsDialog');
    const library = page.locator('#libraryDialog');
    await page.locator('#searchChats').click();
    await search.fill('巡检');
    await expect(page.locator('.session-search-result').first()).toBeVisible();
    await shot('search');
    if (!baseline) {
      const groups = page.locator('.global-search-group');
      await expect(groups).toHaveCount(2);
      const live = groups.filter({has:page.getByRole('heading',{name:'湖畔巡检',exact:true})});
      await expect(live.locator('[aria-current=true]')).toContainText('已置顶');
      await expect(live.locator('.collection-state.archived').first()).toHaveText('已归档');
      await search.press('ArrowDown');
      await expect(live.locator('button').first()).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(live.locator('button').nth(1)).toBeFocused();
      await page.getByRole('combobox',{name:'搜索范围'}).selectOption('archived');
      await expect(page.locator('.global-search-group')).toHaveCount(1);
      await search.fill('不存在的命中');
      await expect(page.locator('.collection-empty')).toContainText('没有匹配的结果');
      await page.getByRole('button',{name:'清除筛选',exact:true}).click();
      await expect(search).toBeFocused();
      await search.fill('巡检');
      const specific = page.locator('.session-search-result[data-message-id="old-a"]').last();
      const offset = await specific.getAttribute('data-offset');
      await specific.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('#pageTitle')).toHaveText('去年巡检复盘');
      await expect(page.locator('#message-old-a mark.chat-find-current')).toHaveAttribute('data-offset',offset);
      await expect(page.locator('#chatFindInput')).toBeFocused();
      await shot('exact-match');
      await page.keyboard.press('Escape');
    } else await search.press('Escape');
    await require('./sidebar-actions-fixture.cjs').revealSidebarActions(page);
    await page.locator('#openProjects').click();
    await expect(projects.getByText('A 巡检清单.txt',{exact:true})).toBeVisible();
    await shot('project');
    if (!baseline) {
      const projectSearch = projects.getByRole('searchbox',{name:'筛选项目资料'});
      await expect(projects.locator('.collection-path')).toContainText('湖畔巡检');
      await projects.getByRole('combobox',{name:'排序项目内容'}).selectOption('name');
      await expect(projects.locator('.project-row').first()).toContainText('A 巡检清单.txt');
      await projectSearch.fill('无结果');
      await expect(projects.locator('.project-row')).toHaveCount(0);
      await expect(projects.locator('.collection-empty')).toContainText('没有匹配的项目内容');
      await shot('project-empty');
      await projects.getByRole('button',{name:'清除筛选',exact:true}).focus();
      await page.keyboard.press('Enter');
      await expect(projectSearch).toBeFocused();
      await expect(projects.locator('.project-row')).toHaveCount(2);
      await projects.getByRole('button',{name:'B 水位观测.txt',exact:true}).click();
      await expect(page.locator('dialog.project-editor .project-preview')).toContainText('水位 1.25 m');
      await page.keyboard.press('Escape');
      await projects.getByRole('button',{name:/^Space 页面/}).click();
      await expect(projects.locator('.collection-path [aria-current]')).toHaveText('Space 页面');
      await projects.getByRole('searchbox',{name:'筛选 Space 页面'}).fill('时间');
      await expect(projects.locator('.project-row')).toHaveCount(1);
      await shot('space');
      await projects.getByRole('button',{name:/采样时间表/}).press('Enter');
      await expect(page.locator('dialog.project-editor textarea').first()).toHaveValue('07:30 北岸');
      await page.keyboard.press('Escape');
      await projects.getByRole('button',{name:/采样时间表/}).click();
      await expect(page.locator('dialog.project-editor textarea').first()).toHaveValue('07:30 北岸');
      await page.keyboard.press('Escape');
    }
    await page.keyboard.press('Escape');
    await revealSidebarActions(page);
    await page.locator('#openLibrary').click();
    await expect(library.getByText('A 巡检清单.txt',{exact:true})).toBeVisible();
    await shot('library');
    if (!baseline) {
      const folder = library.getByRole('combobox',{name:'按文件夹筛选'});
      await folder.selectOption({label:'外业记录'});
      await expect(library.locator('.library-item')).toHaveCount(1);
      await expect(library.locator('.collection-path [aria-current]')).toHaveText('外业记录');
      await library.locator('.collection-path button').press('Enter');
      await expect(folder).toBeFocused();
      await expect(library.locator('.library-item')).toHaveCount(2);
      await library.getByRole('combobox',{name:'排序资料'}).selectOption('name');
      await expect(library.locator('.library-item').first()).toContainText('A 巡检清单.txt');
      await expect(library.locator('button.library-star[aria-pressed=true]')).toHaveCount(1);
      await library.getByRole('button',{name:'收藏',exact:true}).click();
      await expect(library.locator('.library-item')).toHaveCount(1);
      await library.getByRole('button',{name:/预览与整理 A/}).press('Enter');
      await expect(library.locator('.library-preview')).toContainText('北岸');
      await library.getByRole('button',{name:'全部',exact:true}).click();
      await library.getByRole('button',{name:'多选',exact:true}).click();
      await library.getByRole('checkbox',{name:/选择 A/}).press('Space');
      await expect(library.getByRole('checkbox',{name:/选择 A/})).toBeFocused();
      await expect(library.getByRole('checkbox',{name:/选择 A/})).toBeChecked();
      await expect(library.locator('.library-item[data-selected=true]')).toHaveCount(1);
      await library.getByRole('button',{name:'选择当前结果'}).click();
      await expect(library.locator('.library-selection')).toContainText('已选 2 项');

      await page.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large'}));
      await resize(740,610);
      await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
      await expect.poll(() => native(win => win.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
      const inside = await library.evaluate(el => {
        const {left,right,top,bottom} = el.getBoundingClientRect();
        return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight && el.scrollWidth <= el.clientWidth + 1;
      });
      assert.ok(inside,'library fits the narrow, enlarged window');
      await shot('library-multiselect-dark');
      await library.getByRole('button',{name:'移入回收站（所选）',exact:true}).click();
      await expect(library.locator('.library-item')).toHaveCount(0);
      await library.getByRole('button',{name:'回收站',exact:true}).click();
      await expect(library.locator('.library-item')).toHaveCount(3);
      await shot('library-trash-dark');
      await library.getByRole('checkbox',{name:/选择 A/}).check();
      await library.getByRole('checkbox',{name:/选择 B/}).check();
      await library.getByRole('button',{name:'恢复所选',exact:true}).click();
      await expect(library.locator('.library-item')).toHaveCount(1);
      await expect(library.locator('.library-item')).toHaveAttribute('data-item-id',ids.trash);
      await library.getByRole('button',{name:'全部',exact:true}).click();
      await expect(library.locator('.library-item')).toHaveCount(2);
      await expect(library.locator('button.library-star[aria-pressed=true]')).toHaveCount(1);
      await page.keyboard.press('Escape');
      await page.locator('#toggleSidebar').click();
      await require('./sidebar-actions-fixture.cjs').revealSidebarActions(page);
    await page.locator('#openProjects').click();
      await expect(projects.locator('.project-row')).toHaveCount(2);
      assert.ok(await projects.evaluate(node => node.scrollWidth <= node.clientWidth), 'Project dialog overflows horizontally');
      await shot('project-dark');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+k');
      await search.fill('巡检');
      await expect(page.locator('.global-search-group')).toHaveCount(2);
      await shot('search-dark');
    }
    await page.keyboard.press('Escape');
    assert.deepEqual(errors,[]);
    console.log(baseline ? 'Captured the original query, project and library.' :
      'PASS: grouped search, keyboard exact hit, project filter reset, Space page, library sorting, selection, trash and restore, light and dark with 130% zoom.');
  } finally {
    if (app) await app.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-visual-v10-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode = 1;});

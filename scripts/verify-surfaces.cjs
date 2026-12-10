'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const requireTest = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = requireTest('playwright');
const {expect} = requireTest('playwright/test');
const output = path.join(root,'build','visual-v09');

async function native(app,page,fn,arg) {
  const win = await app.browserWindow(page);
  try {return await win.evaluate(fn,arg);}
  finally {await win.dispose();}
}

async function shot(app,page,name) {
  if (!process.argv.includes('--screenshots')) return;
  await fs.mkdir(output,{recursive:true});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await native(app,page,async (win,filename) => {
    const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
    if (image.isEmpty()) throw new Error('Electron returned an empty capture');
    await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
  },path.join(output,name+'.png'));
}

async function inViewport(locator) {
  await expect(locator).toBeVisible();
  const bounds = await locator.evaluate(node => {
    const {left,top,right,bottom} = node.getBoundingClientRect();
    return left >= 0 && top >= 0 && right <= document.documentElement.clientWidth &&
      bottom <= document.documentElement.clientHeight;
  });
  assert.ok(bounds,'overlay exceeds visible window');
}

function fixtureChat(id,title,updated,group = '') {
  const question = {id:id+'-q',role:'user',parentId:null,text:'梳理一下本周的工作重点。'};
  const answer = {id:id+'-a',role:'assistant',parentId:question.id,harness:'codex',status:'done',
    text:'先确认巡检、资料归档和协作安排，再分配各自的负责人。'};
  return {id,title,updated,harness:'codex',headId:answer.id,messages:[question,answer],group};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-visual-v09-'));
  let app;
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      hotkey:'',language:'zh-CN',theme:'light',motion:'reduced',tray:false,pet:false,notifications:false,
    }));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({
      version:2,selected:'alpha',chats:[
        fixtureChat('alpha','本周工作梳理',200),
        fixtureChat('beta','湖畔巡检的检查单',100,'项目巡检'),
        ...Array.from({length:8},(_,i) => fixtureChat('filler-'+i,'历史示例 '+(i+1),90-i)),
        fixtureChat('gamma','示例归档清单',50),
      ],
    }));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    const page = await app.firstWindow(), errors = [];
    page.on('pageerror',error => errors.push(error.message));
    const row = id => page.locator('.session-row[data-chat-id="'+id+'"]');
    const open = id => row(id).locator('.session-open');
    const rootMenu = page.locator('#workspaceMenu');
    const submenu = page.locator('#workspaceSubmenu');
    const group = rootMenu.getByRole('menuitem',{name:'移动到分组…',exact:true});
    const modal = page.locator('#modal');
    const commands = page.locator('#commandQuery');
    const palette = page.locator('#openCommands');
    const notification = page.locator('#noticeSurface');
    const resize = (width,height) => native(app,page,(win,size) => win.setContentSize(...size),[width,height]);
    await expect(open('alpha')).toBeVisible();
    await resize(1240,820);

    await page.locator('#prompt').focus();
    await page.keyboard.press('Tab');
    await palette.hover();
    const tip = page.locator('#surfaceTooltip:popover-open');
    await expect(tip).toContainText('Ctrl+Shift+P');
    await inViewport(tip);
    await shot(app,page,'light-tooltip');
    await page.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);

    await open('gamma').click({button:'right',position:{x:120,y:14}});
    await inViewport(rootMenu);
    await expect(rootMenu).toHaveAttribute('data-placement','above');
    await expect(rootMenu.getByRole('menuitem',{name:'重命名…',exact:true})).toBeFocused();
    await rootMenu.getByRole('menuitem',{name:'重命名…',exact:true}).press('End');
    await expect(rootMenu.getByRole('menuitem',{name:'删除对话',exact:true})).toBeFocused();
    await group.focus();
    await page.keyboard.press('ArrowRight');
    await inViewport(submenu);
    await expect(submenu).toHaveAttribute('data-placement','right');
    await expect(submenu.getByRole('menuitem',{name:'项目巡检',exact:true})).toBeFocused();
    await shot(app,page,'light-nested-menu');
    await page.keyboard.press('Escape');
    await expect(submenu).toHaveCount(0);
    await expect(group).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(rootMenu).toHaveCount(0);
    await expect(open('gamma')).toBeFocused();
    await expect(page.locator('#pageTitle')).toHaveText('本周工作梳理');

    await palette.click();
    await commands.fill('无法匹配的视觉验收字符串');
    await expect(page.locator('.command-empty')).toBeVisible();
    await expect(commands).not.toHaveAttribute('aria-activedescendant',/command-/);
    await page.keyboard.press('Escape');
    await expect(commands).toHaveValue('');
    await expect(modal).toBeVisible();
    await commands.fill('桌面 快捷键');
    await expect(page.getByRole('option',{name:/桌面设置/})).toBeVisible();
    await commands.clear();
    const initial = await commands.getAttribute('aria-activedescendant');
    await page.keyboard.press('ArrowDown');
    await expect(commands).not.toHaveAttribute('aria-activedescendant',initial);
    await shot(app,page,'light-command-palette');
    await page.keyboard.press('Escape');
    await expect(palette).toBeFocused();
    await expect(modal).toBeHidden();

    await page.clock.install();
    await row('gamma').locator('.session-menu').click();
    await rootMenu.getByRole('menuitem',{name:'归档对话',exact:true}).click();
    await expect(notification).toBeVisible();
    await expect(notification).toHaveAttribute('data-tone','success');
    await inViewport(notification);
    await shot(app,page,'light-archive-feedback');
    const archived = page.locator('#noticeAction');
    await archived.focus();
    await expect(archived).toBeFocused();
    await page.clock.fastForward(10000);
    await expect(notification).toBeVisible();
    await notification.hover();
    const filterButton = page.locator('#historySettings');
    await filterButton.focus();
    await page.clock.fastForward(10000);
    await expect(notification).toBeVisible();
    await page.mouse.move(10,10);
    await page.clock.fastForward(10000);
    await expect(notification).toBeHidden();
    async function changeHistoryRange(value) {
      await filterButton.click();
      await page.locator('#historyFilter').selectOption(value);
      await modal.getByRole('button',{name:'应用',exact:true}).click();
    }
    await changeHistoryRange('archived');
    await expect(open('gamma')).toBeVisible();
    await open('gamma').focus();
    await page.keyboard.press('Shift+F10');
    await rootMenu.getByRole('menuitem',{name:'恢复对话',exact:true}).click();
    await expect(page.locator('#notice')).toContainText('已恢复');
    await page.locator('#noticeDismiss').click();
    await expect(notification).toBeHidden();
    await changeHistoryRange('recent');
    await row('gamma').locator('.session-menu').click();
    await rootMenu.getByRole('menuitem',{name:'归档对话',exact:true}).click();
    await archived.click();
    await expect(page.locator('#historyRangeFilter')).toHaveText('已归档×');
    await expect(filterButton).toBeFocused();
    await expect(open('gamma')).toBeVisible();
    await page.locator('#historyRangeFilter').press('Enter');
    await expect(filterButton).toBeFocused();

    await page.locator('#desktopSettings').click();
    await page.locator('#pref-theme').selectOption('dark');
    await page.locator('#preference-category-input').click();
    await page.locator('#pref-fontSize').selectOption('13.5');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect.poll(() => native(app,page,win => win.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
    await page.keyboard.press('Escape');
    await resize(740,610);
    await expect(page.locator('#sidebar')).toBeHidden();
    await page.locator('#toggleSidebar').click();
    await expect(page.locator('#sidebarShade')).toBeVisible();
    await expect(page.locator('#main')).toHaveJSProperty('inert',true);
    await row('alpha').click({button:'right',position:{x:192,y:12}});
    await group.click();
    await inViewport(rootMenu);
    await inViewport(submenu);
    await expect(submenu).toHaveAttribute('data-placement','left');
    assert.ok((await submenu.boundingBox()).x + (await submenu.boundingBox()).width <
      (await rootMenu.boundingBox()).x,'submenu overlaps its root');
    await shot(app,page,'dark-narrow-drawer-menu');
    await page.keyboard.press('Escape');
    await expect(group).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(open('alpha')).toBeFocused();
    await expect(page.locator('#sidebarShade')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#toggleSidebar')).toBeFocused();
    await expect(page.locator('#main')).toHaveJSProperty('inert',false);

    await page.locator('#pickHarness').click();
    await inViewport(modal);
    await expect(modal).toHaveAttribute('data-composer-popover','');
    await shot(app,page,'dark-narrow-harness-picker');
    await page.mouse.click(4,4);
    await expect(modal).toBeHidden();
    await expect(page.locator('#pickHarness')).toBeFocused();
    assert.deepEqual(errors,[]);
    console.log('PASS V09: tooltip, edge placement, nested Escape order, command palette, archive feedback, drawer and anchored picker.');
  } finally {
    if (app) await app.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-visual-v09-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

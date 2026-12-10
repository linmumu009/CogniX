'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {png} = require('./attachment-fixtures.cjs');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const baselineShell = process.argv.includes('--shell-before');
const shell = baselineShell || process.argv.includes('--shell');
const capture = shell || process.argv.includes('--screenshots');
const baselineTabs = process.argv.includes('--baseline-single-tab');
const onlyTabs = baselineTabs || process.argv.includes('--single-tab');
const screenshotDir = path.join(root,'build',...(shell ? ['qa-main-visual-06'] : onlyTabs ? ['ui-refinement','02-single-tab'] : ['visual-v02']));
const longTitle = '从主窗口拖出再停靠的测试标签：一段足以触发标题省略的示例对话';
const draft = '这段草稿随标签移动，等待确认后再发送。';

async function onNative(app,page,fn,arg) {
  const handle = await app.browserWindow(page);
  try {return await handle.evaluate(fn,arg);}
  finally {await handle.dispose();}
}

async function resize(app,page,width,height) {
  await onNative(app,page,(win,size) => win.setContentSize(...size),[width,height]);
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
}

async function shot(app,page,name) {
  if (!capture) return;
  await fs.mkdir(screenshotDir,{recursive:true});
  const filename = path.join(screenshotDir,name+'.png');
  if (onlyTabs) {
    await page.screenshot({path:filename,scale:'device'});
    return;
  }
  await onNative(app,page,async (win,filename) => {
    const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
    if (image.isEmpty()) throw new Error('Electron returned an empty capture');
    await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
  },filename);
}

async function captionShot(app,page,name) {
  const id = await onNative(app,page,win => win.getMediaSourceId());
  const filename = path.join(screenshotDir,name+'.png');
  const captured = await app.evaluate(async ({desktopCapturer},{id,filename}) => {
    const sources = await desktopCapturer.getSources({types:['window'],thumbnailSize:{width:1550,height:1025}});
    const image = sources.find(source => source.id === id)?.thumbnail;
    if (!image || image.isEmpty()) return false;
    await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
    return true;
  },{id,filename});
  if (!captured) console.log('Native window capture unavailable. Captured renderer content separately.');
}

async function tabFrame(main) {
  return main.evaluate(() => {
    const header = document.querySelector('#workspaceHeader').getBoundingClientRect();
    const bar = document.querySelector('#windowTabs').getBoundingClientRect();
    const overlay = navigator.windowControlsOverlay.getTitlebarAreaRect();
    const actions = [...document.querySelectorAll('#workspaceHeader button')];
    const strip = document.querySelector('#tabList').getBoundingClientRect();
    const captionHits = actions.filter(button => {
      const b = button.getBoundingClientRect();
      const end = button.closest('#tabList') ? Math.min(b.right,strip.right) : b.right;
      return b.width > 0 && b.top < overlay.bottom && end > overlay.right+1;
    }).map(button => button.id || button.className);
    return {top:Math.min(header.top,bar.top), bottom:Math.max(header.bottom,bar.bottom),
      titlebarHeight:overlay.height, captionHits, dpr:devicePixelRatio};
  });
}

async function verifyShell(app,main) {
  const html = main.locator('html');
  const header = main.locator('#workspaceHeader');
  const close = main.locator('.tab-close').first();
  const active = main.getByRole('tab',{selected:true});
  const stage = baselineShell ? 'before-' : 'after-';
  await expect(main.locator('#startup')).toBeHidden();
  await expect(header).toHaveAttribute('data-tabs','single');
  await expect(active).toHaveText('城市步行计划');
  async function sample(name) {
    await main.mouse.move(5,60);
    await main.evaluate(async () => {
      document.activeElement.blur();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await shot(app,main,stage+name);
  }
  async function theme(value) {
    await main.evaluate(theme => window.cognix.desktop.update({theme}),value);
    await expect(html).toHaveAttribute('data-color-theme',value);
  }
  async function surfaces() {
    return main.evaluate(() => {
      const style = selector => getComputedStyle(document.querySelector(selector));
      return {base:style('#layout').backgroundColor, side:style('#sidebar').backgroundColor,
        work:style('#main').backgroundColor, canvas:style('#canvas').backgroundColor,
        title:style('#workspaceHeader').backgroundColor, headerBorder:style('#workspaceHeader').borderBottomWidth,
        sidebarBorder:style('#sidebar').borderInlineEndWidth, tabBorder:style('#windowTabs').borderBottomWidth,
        top:parseFloat(style('#main').borderStartStartRadius), bottom:parseFloat(style('#main').borderEndStartRadius)};
    });
  }
  for (const value of ['light','dark']) {
    await theme(value);
    if (baselineShell) {
      const s = await surfaces();
      assert.ok([s.headerBorder,s.sidebarBorder].every(border => parseFloat(border)>0),
        'Use the earlier workspace stylesheet to record the baseline.');
    }
    await sample(value+'-single');
    if (!baselineShell) {
      const s = await surfaces();
      assert.equal(s.base,s.side);
      assert.notEqual(s.base,s.work);
      assert.equal(s.work,s.canvas);
      assert.equal(s.base,s.title);
      assert.ok(s.top>=12 && s.top<=16 && s.bottom===s.top,JSON.stringify(s));
      assert.deepEqual([s.headerBorder,s.sidebarBorder,s.tabBorder],['0px','0px','0px']);
      assert.deepEqual((await tabFrame(main)).captionHits,[]);
      await expect(close).toHaveCSS('opacity','0.35');
      await active.hover();
      await expect(close).toHaveCSS('opacity','1');
      await main.mouse.move(5,60);
      await active.press('Tab');
      await expect(close).toBeFocused();
      await expect(close).toHaveCSS('opacity','1');
    }
  }
  if (!baselineShell) {
    await theme('light');
    await resize(app,main,1800,850);
    await main.evaluate(async () => {
      state.projectCatalog = await window.cognix.projectsChange({type:'create',name:'城市规划'});
      selected().projectId = state.projectCatalog.projects.find(project => project.name === '城市规划').id;
      render();
    });
    await expect(main.locator('#tabProject')).toHaveText('城市规划/');
    const edges = await main.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      return {search:rect('#findInChat').right,sidebar:rect('#sidebar').right,tabs:rect('#windowTabs').left,
        commands:rect('#openCommands').right,caption:navigator.windowControlsOverlay.getTitlebarAreaRect().right};
    });
    assert.ok(edges.search < edges.sidebar && edges.tabs >= edges.sidebar && edges.tabs - edges.sidebar < 30,JSON.stringify(edges));
    assert.ok(edges.commands <= edges.caption && edges.caption - edges.commands < 20,JSON.stringify(edges));
    await sample('light-wide-titlebar');
    await captionShot(app,main,'after-native-caption');
    await main.evaluate(() => {selected().projectId = null;render();});
    await expect(main.locator('#tabProject')).toBeHidden();
    await resize(app,main,1240,820);
    await theme('dark');
  }

  await main.locator('#newTab').click();
  await expect(header).toHaveAttribute('data-tabs','multiple');
  await sample('dark-multiple');
  if (!baselineShell) {
    const s = await surfaces();
    assert.deepEqual([s.headerBorder,s.tabBorder],['0px','0px']);
    assert.deepEqual((await tabFrame(main)).captionHits,[]);
    await expect(close).toHaveCSS('opacity','1');
  }
  await main.keyboard.press('Control+Tab');
  await expect(active).toHaveText('城市步行计划');
  await main.locator('.answer-citation').click();
  const divider = main.locator('#previewDivider');
  await expect(divider).toBeVisible();
  const width = Number(await divider.getAttribute('aria-valuenow'));
  await divider.press('ArrowLeft');
  await expect(divider).toHaveAttribute('aria-valuenow',String(width+16));
  await sample('dark-split');
  await divider.press('Escape');
  await expect(main.locator('#answerPreview')).toBeHidden();
  await resize(app,main,736,580);
  await main.keyboard.press('Control+Tab');
  await main.keyboard.press('Control+w');
  await expect(header).toHaveAttribute('data-tabs','single');
  await expect(active).toHaveText('城市步行计划');
  await sample('dark-narrow');
  if (!baselineShell) {
    assert.deepEqual((await tabFrame(main)).captionHits,[]);
    const layout = await main.locator('#layout').evaluate(el => el.scrollWidth-el.clientWidth);
    assert.equal(layout,0);
    await onNative(app,main,win => win.webContents.setZoomFactor(1.2));
    await expect.poll(() => main.evaluate(() => innerWidth)).toBeLessThan(690);
    assert.deepEqual((await tabFrame(main)).captionHits,[]);
    await sample('dark-narrow-zoom');
    await onNative(app,main,win => win.webContents.setZoomFactor(1));
    await onNative(app,main,win => win.maximize());
    await expect.poll(() => onNative(app,main,win => win.isMaximized())).toBe(true);
    await onNative(app,main,win => win.unmaximize());
    await expect.poll(() => onNative(app,main,win => win.isMaximized())).toBe(false);
    await close.press('Enter');
    await expect.poll(() => onNative(app,main,win => win.isMinimized())).toBe(true);
    await onNative(app,main,win => win.restore());
    await expect.poll(() => onNative(app,main,win => win.isMinimized())).toBe(false);
    await main.evaluate(() => window.cognix.desktop.update({contrast:'high'}));
    await expect(html).toHaveAttribute('data-high-contrast','true');
    const s = await surfaces();
    assert.ok([s.headerBorder,s.sidebarBorder].every(border => parseFloat(border)>0));
    await expect(close).toHaveCSS('opacity','1');
  }
  console.log('PASS: workspace shell, tabs, caption clearance, themes and side panel.');
}

async function verifySingleTab(app,main) {
  const frame = main.locator('#workspaceHeader');
  const tab = main.locator('#tabList [role=tab][aria-selected=true]');
  const command = main.locator('#openCommands');
  const control = main.locator('#toggleSidebar');
  const results = {};
  await expect(main.locator('#startup')).toBeHidden();
  await expect(main.locator('html')).toHaveAttribute('data-color-theme','dark');
  await main.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(tab).toHaveText('城市步行计划');
  results.wide = await tabFrame(main);
  await shot(app,main,baselineTabs?'01-before-wide':'03-after-wide');
  await resize(app,main,736,580);
  results.narrow = await tabFrame(main);
  await shot(app,main,baselineTabs?'02-before-narrow':'04-after-narrow');
  if (baselineTabs) {
    console.log(JSON.stringify(results));
    return;
  }
  await expect(frame).toHaveAttribute('data-tabs','single');
  await expect(control).toBeVisible();
  await command.press('Enter');
  await expect(main.locator('#commandQuery')).toBeFocused();
  await main.keyboard.press('Escape');
  await expect(command).toBeFocused();
  await main.locator('#newTab').click();
  await expect(frame).toHaveAttribute('data-tabs','multiple');
  await expect(main.getByRole('tab')).toHaveCount(2);
  await expect(tab).toHaveText('新对话');
  await main.keyboard.press('Control+Tab');
  await expect(tab).toHaveText('城市步行计划');
  results.multiple = await tabFrame(main);
  await shot(app,main,'05-multiple-narrow');
  await tab.press('ArrowRight');
  await expect(tab).toHaveText('新对话');
  await main.keyboard.press('Control+w');
  await expect(frame).toHaveAttribute('data-tabs','single');
  await expect(main.getByRole('tab')).toHaveCount(1);
  await expect(tab).toHaveText('城市步行计划');
  assert.deepEqual(await tabFrame(main),results.narrow);
  await expect(main.locator('#pickHarness')).toBeVisible();
  await resize(app,main,1240,820);
  await expect(tab).toBeVisible();
  if (capture) await captionShot(app,main,'06-native-caption');
  for (const item of [results.wide,results.narrow]) {
    assert.equal(item.top,0);
    assert.ok(item.bottom <= item.titlebarHeight+2,JSON.stringify(item));
    assert.deepEqual(item.captionHits,[]);
  }
  assert.equal(results.multiple.bottom,results.narrow.bottom);
  assert.deepEqual(results.multiple.captionHits,[]);
  console.log(JSON.stringify(results));
}

function transcript(id,title) {
  const question = {
    id:id+'-question',role:'user',parentId:null,text:'把材料和原文放在一起，便于对照。',
    attachments:[{kind:'text',format:'url',name:'城市步行路线 · 样本来源',text:
      'https://example.org/walking-routes\n同一段河岸沿线有两个无障碍入口。建议在出发前检查当日的天气和施工提示。'}],
  };
  const reply = {id:id+'-reply',role:'assistant',parentId:question.id,status:'done',harness:'codex',citationScheme:1,
    text:'先从河岸的公共步道出发，再经过街角公园。\n\n- 出发前核对两个无障碍入口。\n- 临时关闭时，改走平行街道。\n\n路线资料 [1]。'};
  return {id,title,harness:'codex',draft:'',headId:reply.id,messages:[question,reply],updated:12};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-window-frame-'));
  let app;
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),
      JSON.stringify({hotkey:'',language:'zh-CN',theme:onlyTabs?'dark':'light',tray:false,pet:false,notifications:false}));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'alpha',
      chats:[transcript('alpha','城市步行计划'),transcript('beta',longTitle),transcript('gamma','后续安排')]}));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    const main = await app.firstWindow();
    const errors = [];
    main.on('pageerror',error => errors.push(error.message));
    await resize(app,main,1240,820);
    const html = main.locator('html');
    await expect(html).toHaveAttribute('data-native-caption','');
    if (shell) {
      await verifyShell(app,main);
      assert.deepEqual(errors,[]);
      return;
    }
    if (onlyTabs) {
      await verifySingleTab(app,main);
      assert.deepEqual(errors,[]);
      return;
    }
    const overlay = await main.evaluate(() => {
      const bounds = navigator.windowControlsOverlay.getTitlebarAreaRect();
      const tabs = document.querySelector('.window-grip');
      return {width:bounds.width, end:tabs.getBoundingClientRect().right, grip:tabs.getBoundingClientRect().width,
        drag:getComputedStyle(tabs).getPropertyValue('-webkit-app-region'),
        interactive:getComputedStyle(document.querySelector('#newTab')).getPropertyValue('-webkit-app-region')};
    });
    assert.ok(overlay.grip > 20 && overlay.end <= overlay.width+2,JSON.stringify(overlay));
    assert.equal(overlay.drag,'drag');
    assert.equal(overlay.interactive,'no-drag');
    const visible = name => main.getByRole('button',{name,exact:true});
    const panel = main.locator('#answerPreview');
    await expect(panel).toBeHidden();
    await main.locator('.answer-citation').click();
    await expect(panel).toContainText('无障碍入口');
    const divider = main.locator('#previewDivider');
    await expect(divider).toBeVisible();
    await expect(main.locator('#thread')).toBeVisible();
    const originalWidth = Number(await divider.getAttribute('aria-valuenow'));
    const box = await divider.boundingBox();
    await main.mouse.move(box.x+3,box.y+120);
    await main.mouse.down();
    await main.mouse.move(box.x-80,box.y+120,{steps:7});
    await main.mouse.up();
    const resized = Number(await divider.getAttribute('aria-valuenow'));
    assert.ok(resized > originalWidth+65,{originalWidth,resized});
    await divider.focus();
    await main.keyboard.press('ArrowRight');
    const adjusted = resized-16;
    await expect(divider).toHaveAttribute('aria-valuenow',String(adjusted));
    await shot(app,main,'light-split');
    await main.locator('#expandAnswerPreview').click();
    await expect(main.locator('#canvas')).toHaveAttribute('data-preview-mode','full');
    await expect(main.locator('#thread')).toBeHidden();
    await expect(divider).toBeHidden();
    await shot(app,main,'light-full-preview');
    await main.locator('#expandAnswerPreview').click();
    await expect(divider).toHaveAttribute('aria-valuenow',String(adjusted));
    await resize(app,main,760,580);
    await expect(main.locator('#canvas')).toHaveAttribute('data-preview-mode','compact');
    await expect(panel).toBeVisible();
    await expect(main.locator('#expandAnswerPreview')).toBeHidden();
    await expect(main.locator('#thread')).toBeHidden();
    await shot(app,main,'narrow-preview');
    await resize(app,main,1240,820);
    await expect(main.locator('#canvas')).toHaveAttribute('data-preview-mode','split');
    await expect(divider).toHaveAttribute('aria-valuenow',String(adjusted));
    await divider.focus();
    await main.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(main.locator('.answer-citation')).toBeFocused();

    await main.locator('#newTab').click();
    await visible(longTitle).click();
    const active = main.getByRole('tab',{selected:true});
    const identity = await active.getAttribute('id');
    await expect(active).toHaveAttribute('title',longTitle);
    assert.ok(await active.locator('.tab-caption').evaluate(node => node.scrollWidth > node.clientWidth));
    await main.locator('#prompt').fill(draft);
    const prompt = main.locator('#prompt');
    await main.locator('#fileInput').setInputFiles({name:'随草稿移动.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
    await expect(main.locator('#attachments .draft-material')).toHaveCount(1);
    await prompt.fill(draft+'@城市步行计划');
    await expect(main.locator('#mentions').getByRole('option').first()).toContainText('城市步行计划');
    await prompt.press('Enter');
    await expect(prompt).toHaveValue(draft);
    const assertion = async target => {
      const chips = target.locator('#attachments .draft-material');
      await expect(chips).toHaveCount(2);
      await expect(chips).toContainText(['随草稿移动.png','城市步行计划']);
      await expect(chips.first().locator('img')).toBeVisible();
    };
    await assertion(main);
    await expect(active).toHaveAttribute('aria-description','有未发送的草稿');
    await main.locator('#newTab').click();
    await visible('后续安排').click();
    const strip = main.locator('#tabList');
    await expect(strip.getByRole('tab')).toHaveCount(3);
    const toMove = strip.getByRole('tab',{name:longTitle});
    const originalOrder = await strip.getByRole('tab').allTextContents();
    await toMove.click();
    await expect(prompt).toHaveValue(draft);
    await assertion(main);
    await strip.getByRole('tab',{name:'后续安排'}).click();
    const target = await toMove.boundingBox();
    await main.mouse.move(target.x+target.width/2,target.y+target.height/2);
    await main.mouse.down();
    await main.mouse.move(target.x+target.width/2,target.y+target.height+75,{steps:10});
    await expect(main.locator('#tabDragHint')).toBeVisible();
    await shot(app,main,'tab-drag');
    const opened = app.waitForEvent('window');
    await main.mouse.up();
    const detached = await opened;
    detached.on('pageerror',error => errors.push(error.message));
    await expect(detached.locator('#dockTab')).toBeVisible();
    await expect(detached.locator('#prompt')).toHaveValue(draft);
    await assertion(detached);
    await detached.locator('#attachments .draft-material').first().locator('.attachment-name').press('Enter');
    const preview = detached.locator('#modal .attachment-image');
    await expect(preview).toBeVisible();
    await expect.poll(() => preview.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    await detached.keyboard.press('Escape');
    await expect(detached.locator('#modal')).toBeHidden();
    await expect(detached.getByRole('tab',{selected:true})).toHaveAttribute('id',identity);
    await expect(strip.getByRole('tab')).toHaveCount(2);
    await shot(app,detached,'detached-tab');
    await detached.locator('#dockTab').focus();
    await detached.keyboard.press('Enter');
    await expect(strip.getByRole('tab')).toHaveCount(3);
    await expect(main.locator('#prompt')).toHaveValue(draft);
    await assertion(main);
    await expect(main.locator('#pageTitle')).toHaveAttribute('title',longTitle);
    assert.deepEqual(await strip.getByRole('tab').allTextContents(),originalOrder);
    await expect(strip.getByRole('tab',{selected:true})).toBeFocused();
    await expect.poll(() => detached.isClosed()).toBe(true);

    await main.locator('#desktopSettings').click();
    await main.locator('#pref-theme').selectOption('dark');
    await expect(html).toHaveAttribute('data-color-theme','dark');
    await main.keyboard.press('Escape');
    await main.locator('.answer-citation').click();
    await expect(divider).toBeVisible();
    await shot(app,main,'dark-docked-split');
    await main.getByRole('button',{name:'关闭预览',exact:true}).click();
    await resize(app,main,760,580);
    await main.locator('#desktopSettings').click();
    await main.locator('#preference-category-input').click();
    await main.locator('#pref-fontSize').selectOption('13.5');
    await expect.poll(() => onNative(app,main,win => win.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
    await main.keyboard.press('Escape');
    await expect(main.locator('#workspaceHeader #pickFolder')).toHaveCount(0);
    await expect(main.locator('.compose-context #folderName')).toBeVisible();
    await expect(main.locator('#openCommands')).toBeVisible();
    const outsideCaption = await main.locator('#newTab').evaluate(node =>
      node.getBoundingClientRect().right < navigator.windowControlsOverlay.getTitlebarAreaRect().width);
    assert.ok(outsideCaption,'zoomed tab controls overlap the Windows caption');
    await shot(app,main,'zoomed-title');
    assert.deepEqual(errors,[]);
    console.log('PASS: Windows caption bounds, adjustable preview, full width and return, narrow resize, real drag, draft and tab order, dock by keyboard, dark theme and zoom.');
  } finally {
    if (app) await app.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-window-frame-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode = 1;});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname, '..');
const testRequire = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root, 'package.json'));
const {_electron} = testRequire('playwright');
const {expect} = testRequire('playwright/test');
const visual = process.argv.includes('--visual');
const screenshotDir = path.join(root,'build','visual-v11');

async function main() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp, 'cognix-page-edit-'));
  const executable = process.env.COGNIX_REVIEW_EXE;
  const errors = [];
  const original = '第一段。\n依据目标作出结论。';
  const adjusted = original.replace('目标', '证据');
  let app, win;
  const button = name => win.getByRole('button', {name, exact:true});
  const editor = () => win.getByLabel('页面正文', {exact:true});
  async function nativeWindow(action,value) {
    const handle = await app.browserWindow(win);
    try {return await handle.evaluate(action,value);}
    finally {await handle.dispose();}
  }
  async function shot(name) {
    if (!visual) return;
    await fs.mkdir(screenshotDir,{recursive:true});
    await win.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await nativeWindow(async (window,file) => {
      const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty Electron capture');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(screenshotDir,name+'.png'));
  }
  async function launch() {
    app = await _electron.launch({executablePath:executable || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(executable ? [] : [root]), '--user-data-dir=' + profile]});
    win = await app.firstWindow();
    win.on('pageerror', error => errors.push(error.message));
    await expect(win.locator('#toggleSidebarTools')).toBeVisible();
    await nativeWindow(window => window.setContentSize(1240,820));
  }
  async function pages() {
    await require('./sidebar-actions-fixture.cjs').revealSidebarActions(win);
    await win.locator('#openProjects').click();
    await win.getByRole('button', {name:/^Space 页面 ·/}).click();
  }
  async function openPage() {
    await win.locator('.project-pane .project-item-title').filter({hasText:'文稿'}).click();
    await expect(editor()).toBeVisible();
  }
  async function selectGoal() {
    await editor().evaluate(node => {
      const start = node.value.indexOf('目标');
      if (start < 0) throw new Error('找不到测试选区');
      node.focus();
      node.setSelectionRange(start, start + 2);
    });
  }
  async function replaceGoal() {
    await selectGoal();
    await button('修改选区').click();
    await win.getByLabel('替换为', {exact:true}).fill('证据');
    await button('应用修改').click();
    await expect(editor()).toHaveValue(adjusted);
  }
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      theme:'light',language:'zh-CN',tray:false,pet:false,hotkey:'',firstConnectionConfigured:true,
    }));
    await launch();
    await win.evaluate(async () => { await window.cognix.projectsChange({type:'create', name:'修订测试'}); });
    await pages();
    await button('新建页面').click();
    await win.getByLabel('页面标题', {exact:true}).fill('文稿');
    await editor().fill(original);
    await button('保存页面').click();
    await openPage();
    await expect(win.locator('.document-layout')).toHaveAttribute('data-mode','split');
    await selectGoal();
    await button('批注选区').click();
    await win.getByLabel('批注内容', {exact:true}).fill('补充资料来源');
    await button('添加批注').click();
    await expect(win.locator('.page-note')).toContainText('补充资料来源');
    await expect(win.locator('.document-save-state')).toContainText('未保存');
    await shot('document-split-annotations');
    await button('保存页面').click();
    await openPage();
    await replaceGoal();
    await expect(win.locator('.page-note')).toContainText('原文已修改');
    await win.keyboard.press('Escape');
    await expect(win.locator('.document-discard')).toBeVisible();
    await expect(button('继续编辑')).toBeFocused();
    await shot('document-unsaved-revision');
    await button('继续编辑').press('Enter');
    await button('撤销编辑').click();
    await expect(editor()).toHaveValue(original);
    await button('目标').click();
    assert.equal(await editor().evaluate(n => n.value.slice(n.selectionStart, n.selectionEnd)), '目标');
    await replaceGoal();
    await button('预览页面').click();
    await expect(win.locator('.page-preview-content')).toContainText('依据证据作出结论');
    await expect(editor()).not.toBeVisible();
    await win.getByLabel('页面预览缩放').selectOption('150');
    await expect.poll(() => win.locator('.document-reading .cx-md').evaluate(el => getComputedStyle(el).zoom)).toBe('1.5');
    await button('并排').press('Enter');
    await expect(editor()).toBeVisible();
    await win.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large',motion:'reduced'}));
    await expect.poll(() => nativeWindow(window => window.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
    await nativeWindow(window => window.setContentSize(740,610));
    await expect(button('并排')).toBeDisabled();
    await expect(editor()).toHaveValue(adjusted);
    await button('预览页面').press('Enter');
    const portrait = win.locator('.document-reading .page-preview-content');
    await expect(portrait).toBeVisible();
    await expect(win.locator('.document-layout')).toHaveAttribute('data-mode','read');
    await expect(button('保存页面')).toBeInViewport();
    assert.ok(await portrait.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await shot('document-dark-compact');
    await button('编辑').press('Enter');
    await button('保存页面').click();
    await button('打开白板').click();
    const board = win.locator('.board-canvas');
    const area = await board.boundingBox();
    await win.mouse.move(area.x + 60,area.y + 50);
    await win.mouse.down();
    await win.mouse.move(area.x + 95,area.y + 70,{steps:5});
    await win.mouse.up();
    await expect(board.locator('path')).toHaveCount(1);
    await win.getByRole('region',{name:'画布视图'}).focus();
    await win.keyboard.press('Control+z');
    await expect(board.locator('path')).toHaveCount(0);
    await win.keyboard.press('Control+Shift+z');
    await win.getByLabel('便笺文字').fill('图稿注记');
    await board.click({position:{x:100,y:110}});
    await expect(board.locator('text')).toHaveText('图稿注记');
    await win.getByLabel('白板缩放').selectOption('150');
    const viewport = win.getByRole('region',{name:'画布视图'});
    await expect.poll(() => viewport.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    await viewport.press('ArrowRight');
    await expect.poll(() => viewport.evaluate(node => node.scrollLeft)).toBeGreaterThan(0);
    await expect(win.getByLabel('白板缩放')).toBeInViewport();
    await win.keyboard.press('Escape');
    await expect(win.locator('#whiteboardDialog .document-discard')).toBeVisible();
    await button('继续编辑').press('Enter');
    await shot('whiteboard-dark-zoom');
    await button('保存白板').click();
    await expect(win.locator('#whiteboardDialog [role=status]')).toHaveText('白板已保存。');

    await app.close(); app = null; await launch(); await pages();
    await button('打开白板').click();
    await expect(win.locator('.board-canvas path')).toHaveCount(1);
    await expect(win.locator('.board-canvas text')).toHaveText('图稿注记');
    await win.locator('#whiteboardDialog').getByRole('button',{name:'关闭',exact:true}).click();
    await openPage();
    await expect(editor()).toHaveValue(adjusted);
    await button('页面版本').click();
    await win.getByRole('combobox', {name:'查看旧版本'}).selectOption('2');
    await expect(win.locator('.page-history-preview')).toContainText('补充资料来源');
    await shot('document-version-history');
    await button('恢复到草稿').click();
    await expect(editor()).toHaveValue(original);
    await button('保存页面').click();
    const page = await win.evaluate(async () => (await window.cognix.projectsList()).projects[0].pages[0]);
    assert.equal(page.version, 4);
    assert.deepEqual(page.notes, [{start:original.indexOf('目标'), quote:'目标', comment:'补充资料来源'}]);
    assert.deepEqual(errors, []);
    console.log('PASS: wide and compact document, 150% preview, annotations, revisions, undo, discard confirmation, keyboard canvas navigation, saved whiteboard and version recovery.');
  } finally {
    if (app) await app.close().catch(() => {});
    const resolved = await fs.realpath(profile);
    if (path.dirname(resolved) === temp && path.basename(resolved).startsWith('cognix-page-edit-')) {
      await fs.rm(resolved, {recursive:true, force:true, maxRetries:5, retryDelay:200});
    }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

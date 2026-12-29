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
const screenshotDir = process.env.COGNIX_APPEARANCE_SCREENSHOTS ||
  (process.argv.includes('--screenshots') && path.join(root,'build','visual-v01'));

// Measure text against its actual painted ancestor in the Electron renderer.
// The sampled controls use opaque foreground and solid backgrounds.
async function contrast(locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate(node => {
    const sample = document.createElement('canvas');
    sample.width = sample.height = 1;
    const pixel = sample.getContext('2d',{willReadFrequently:true});
    function luminance(color) {
      pixel.clearRect(0,0,1,1);
      pixel.fillStyle = color;
      pixel.fillRect(0,0,1,1);
      const [r,g,b,alpha] = pixel.getImageData(0,0,1,1).data;
      if (alpha !== 255) throw new Error('Contrast sample must use an opaque color');
      const rgb = [r,g,b].map(c => c/255)
        .map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4);
      return rgb[0]*.2126 + rgb[1]*.7152 + rgb[2]*.0722;
    }
    const fg = luminance(getComputedStyle(node).color);
    let ancestor = node;
    while (ancestor && getComputedStyle(ancestor).backgroundColor === 'rgba(0, 0, 0, 0)') ancestor = ancestor.parentElement;
    if (!ancestor) throw new Error('Unable to resolve background');
    const bg = luminance(getComputedStyle(ancestor).backgroundColor);
    return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
  });
}

async function screenshot(app,page,name) {
  if (!screenshotDir) return;
  await fs.mkdir(screenshotDir,{recursive:true});
  const window = await app.browserWindow(page);
  try {
    await window.evaluate(async (win,filename) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Electron returned an empty screenshot');
      await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
    },path.join(screenshotDir,name+'.png'));
  } finally {
    await window.dispose();
  }
}

const paint = (locator,property) => locator.evaluate((node,key) => getComputedStyle(node)[key],property);
const background = locator => paint(locator,'backgroundColor');
const settle = locator => locator.evaluate(async node => {
  await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
});

async function legible(page,selector,minimum = 7) {
  const ratio = await contrast(page.locator(selector).first());
  assert.ok(ratio >= minimum,selector+' contrast is '+ratio.toFixed(2));
}

async function assertFocusRing(locator) {
  assert.equal(await paint(locator,'outlineStyle'),'solid');
  const physicalWidth = await locator.evaluate(node =>
    parseFloat(getComputedStyle(node).outlineWidth) * devicePixelRatio);
  assert.ok(Math.round(physicalWidth) >= 2,'keyboard ring must be at least two screen pixels');
}

async function visibleFocus(locator) {
  await expect(locator).toBeFocused();
  await assertFocusRing(locator);
}

async function composerFocus(app,page,theme) {
  const prompt = page.locator('#prompt');
  const composer = page.locator('#composer');
  const card = () => composer.evaluate(node => {
    const {outlineStyle,borderTopColor,boxShadow} = getComputedStyle(node);
    return {outlineStyle,borderTopColor,boxShadow,rect:node.getBoundingClientRect().toJSON()};
  });
  for (const forcedColors of ['none','active']) {
    await page.emulateMedia({forcedColors});
    await expect(page.locator('html')).toHaveAttribute('data-high-contrast',String(forcedColors === 'active'));
    await page.locator('.message.assistant .message-content').click();
    const idle = await card();
    assert.equal(idle.outlineStyle,'none');
    if (forcedColors === 'none') await screenshot(app,page,theme+'-composer-idle');
    await prompt.click();
    await expect(prompt).toBeFocused();
    assert.equal(await paint(prompt,'outlineStyle'),'none');
    assert.deepEqual(await card(),idle);

    await page.keyboard.type('Focus check');
    await expect(prompt).toHaveValue('Focus check');
    assert.deepEqual(await card(),idle);
    if (forcedColors === 'none') await screenshot(app,page,theme+'-composer-typing');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    await expect(page.locator('#pickFiles')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(prompt).toBeFocused();
    await assertFocusRing(composer);
    assert.deepEqual(await card(),{...idle,outlineStyle:'solid'});
    if (forcedColors === 'none') await screenshot(app,page,theme+'-composer-keyboard');

    await prompt.click();
    assert.deepEqual(await card(),idle);
    await page.keyboard.press('Shift+F6');
    await expect(prompt).toBeFocused();
    await assertFocusRing(composer);
  }
  await page.emulateMedia({forcedColors:'none'});
}

async function controlStates(app,page,theme) {
  await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
  const iconButton = page.locator('#toggleSidebar');
  const back = page.locator('#navBack');
  const body = page.locator('.message.assistant .message-content');
  const disabledSend = page.locator('#send');
  const surface = await background(page.locator('#canvas'));
  const sidebar = await background(page.locator('#sidebar'));
  await body.hover();
  const normal = await background(iconButton);
  await iconButton.hover();
  await settle(iconButton);
  await expect.poll(() => background(iconButton)).not.toBe(normal);
  assert.ok(parseFloat(await paint(iconButton,'transitionDuration')) >= 0.1);
  const hover = await background(iconButton);
  await screenshot(app,page,theme+'-hover');
  await page.mouse.down();
  try {
    await expect.poll(() => iconButton.evaluate(node => node.matches(':active'))).toBe(true);
    await settle(iconButton);
    await expect.poll(() => background(iconButton)).not.toBe(hover);
    const press = await background(iconButton);
    assert.notEqual(press,normal);
    await screenshot(app,page,theme+'-pressed');
    await body.hover(); // Release outside the button to leave the sidebar open.
  } finally {
    await page.mouse.up();
  }
  await expect.poll(() => background(iconButton)).toBe(normal);

  for (const disabled of [back,disabledSend]) {
    await expect(disabled).toBeDisabled();
    const fill = await background(disabled);
    const color = await paint(disabled,'color');
    await disabled.hover();
    await settle(disabled);
    assert.equal(await background(disabled),fill);
    assert.equal(await paint(disabled,'color'),color);
  }
  await page.keyboard.press('Shift+F6');
  await expect(page.locator('#prompt')).toBeFocused();
  assert.equal(await paint(page.locator('#prompt'),'outlineStyle'),'none');
  await assertFocusRing(page.locator('#composer'));
  const icon = iconButton.locator('svg');
  assert.equal(await paint(icon,'width'),'16px');
  assert.equal(await paint(icon,'strokeWidth'),'1.75px');
  for (const selector of ['#toggleSidebar','#prompt','.message.assistant .message-content','#newChat']) {
    await legible(page,selector,4.5);
  }
  assert.notEqual(surface,sidebar);
  assert.notEqual(await background(page.locator('#composer')),surface);
  await screenshot(app,page,theme+'-controls');

  await page.locator('#pickHarness').click();
  const selected = page.locator('.harness-options button[aria-pressed=true]');
  const other = page.locator('.harness-options button:enabled[aria-pressed=false]').first();
  await expect(selected).toBeFocused({timeout:30000});
  await expect(selected).toContainText('Codex');
  await expect(selected.locator('svg')).toHaveCount(1);
  await expect(other.locator('svg')).toHaveCount(0);
  await expect(selected).toHaveCSS('box-shadow','none');
  await expect(selected.locator('.provider-info b')).toHaveCSS('font-weight',await paint(other,'fontWeight'));
  await page.keyboard.press('Tab');
  await visibleFocus(other);
  await screenshot(app,page,theme+'-picker');
  await page.keyboard.press('Escape');
  await visibleFocus(page.locator('#pickHarness'));
}

async function check() {
  const base = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(base,'cognix-appearance-'));
  let app;
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),
      JSON.stringify({tray:false,pet:false,hotkey:'',language:'zh-CN',contrast:'system',notifications:false}));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({
      version:2,selected:'visual-sample',chats:[{
        id:'visual-sample',title:'每周项目回顾',harness:'codex',updated:Date.now(),headId:'visual-answer',messages:[
          {id:'visual-question',role:'user',parentId:null,text:'每周项目回顾可以记下哪些内容？'},
          {id:'visual-answer',role:'assistant',parentId:'visual-question',status:'done',harness:'codex',
            text:'## 每周项目回顾\n\n先记录这周完成的工作，再选一个下周能验证的目标。\n\n1. 写下已经交付的结果。\n2. 记录一个还需要决定的问题。\n3. 给下一步约定时间。'},
        ],
      }],
    }));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    const main = await app.firstWindow();
    async function zoomLevel(page) {
      const window = await app.browserWindow(page);
      try {return await window.evaluate(win => win.webContents.getZoomFactor());}
      finally {await window.dispose();}
    }
    await expect(main.locator('html')).toHaveAttribute('data-window-kind','main');
    await expect(main.locator('.message-content')).toContainText('先记录这周完成的工作');
    await main.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
    await expect(main.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect(main.locator('html')).toHaveAttribute('data-reduced-motion','true');
    await main.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'});
    await expect(main.locator('html')).toHaveAttribute('data-color-theme','light');
    await expect(main.locator('html')).toHaveAttribute('data-reduced-motion','false');
    const set = async (key,value) => {
      await main.locator('#pref-'+key).focus();
      await main.locator('#pref-'+key).selectOption(String(value));
      await expect.poll(() => main.evaluate(async key => (await window.cognix.desktop.info()).settings[key],key)).toBe(value);
    };
    for (const theme of ['light','dark']) {
      if (theme === 'dark') {
        await main.locator('#desktopSettings').click();
        await set('theme','dark');
        await main.keyboard.press('Escape');
      }
      await controlStates(app,main,theme);
      await composerFocus(app,main,theme);
      await main.keyboard.press('Control+,');
      const field = main.locator('#pref-theme');
      await visibleFocus(field);
      await legible(main,'#pref-theme',4.5);
      const fieldColor = await background(field);
      await main.locator('#preference-category-shell').click();
      const muted = main.locator('#pref-notificationLevel');
      await expect(muted).toBeDisabled();
      assert.notEqual(fieldColor,await background(muted));
      await screenshot(app,main,theme+'-form');
      await main.keyboard.press('Escape');
    }
    await main.keyboard.press('Control+,');
    await set('theme','light');await set('contrast','high');
    await expect(main.locator('html')).toHaveAttribute('data-high-contrast','true');
    await expect(main.locator('html')).toHaveAttribute('data-color-theme','light');
    assert.equal(await paint(main.locator('#pref-theme'),'transitionDuration'),'0s');
    await legible(main,'#pref-theme');
    await main.keyboard.press('Escape');
    await legible(main,'#newChat'); await legible(main,'.message-content');
    await main.keyboard.press('Control+,');
    await set('theme','dark');await set('contrast','high');await set('motion','reduced');
    await main.locator('#preference-category-input').click();
    await set('fontSize',13.5);
    await expect.poll(() => zoomLevel(main)).toBeGreaterThan(1);
    await expect(main.locator('#pref-fontSize')).toBeFocused();
    await expect(main.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect(main.locator('html')).toHaveAttribute('data-high-contrast','true');
    await expect(main.locator('html')).toHaveAttribute('data-reduced-motion','true');
    await legible(main,'#pref-fontSize');
    await main.locator('#closeModal').click();
    await legible(main,'#prompt'); await legible(main,'#pickModel'); await legible(main,'#newChat');
    await legible(main,'.message-content');
    assert.ok(parseFloat(await paint(main.locator('#toggleSidebar'),'transitionDuration')) < 0.01);
    await main.keyboard.press('Shift+F6');
    await screenshot(app,main,'dark-high-contrast');
    await revealSidebarActions(main);
    for (const [entry,selector] of [
      ['#openLibrary','#libraryHeading'],['#openProjects','#projectPicker'],['#openTasks','#taskTitle'],
      ['#desktopSettings','#modalTitle'],['#openWorkbench','#workbenchPath'],
    ]) {
      await main.locator(entry).click();
      await legible(main,selector);
      await main.keyboard.press('Escape');
      await expect(main.locator('dialog[open]')).toHaveCount(0);
    }
    const narrow = await app.browserWindow(main);
    try {await narrow.evaluate(win => win.setContentSize(750,560));}
    finally {await narrow.dispose();}
    await expect.poll(() => main.evaluate(() => innerWidth)).toBeLessThan(680);
    await main.keyboard.press('Control+,');
    await visibleFocus(main.locator('#pref-theme'));
    const fitsNarrow = await main.locator('#pref-theme').evaluate(node => {
      const box = node.getBoundingClientRect();
      const modal = node.closest('dialog');
      return box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
        modal.scrollWidth <= modal.clientWidth + 1;
    });
    assert.ok(fitsNarrow,'enlarged form overflows the narrow window');
    await screenshot(app,main,'narrow-high-contrast-form');
    await main.keyboard.press('Escape');
    const opened = app.waitForEvent('window');
    await main.evaluate(() => window.cognix.desktop.action({type:'mini'}));
    const mini = await opened;
    await expect(mini.locator('html')).toHaveAttribute('data-window-kind','mini');
    await expect(mini.locator('html')).toHaveAttribute('data-font-size','13.5');
    assert.equal(await zoomLevel(mini),await zoomLevel(main));
    await legible(mini,'#prompt');
    // At the largest size the input and send button remain on screen in Mini.
    const fits = await mini.evaluate(() => ['prompt','send','openCommands'].every(id => {
      const box = document.getElementById(id).getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= window.innerWidth + 1 &&
        box.top >= 0 && box.bottom <= window.innerHeight + 1;
    }));
    assert.ok(fits,'Mini controls overflowed their viewport');
    await screenshot(app,mini,'mini-high-contrast');
    console.log('PASS: light/dark controls, composer pointer and keyboard focus with forced colors, high contrast, reduced motion and largest text in Mini.');
  } finally {
    if (app) await app.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === base && path.basename(target).startsWith('cognix-appearance-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
check().catch(error => {console.error(error);process.exitCode = 1;});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

// Measure text against its actual painted ancestor in the Electron renderer.
// The sampled controls use opaque foreground and solid backgrounds.
async function contrast(locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate(node => {
    function luminance(color) {
      const rgb = color.match(/[\d.]+/g).slice(0,3).map(c => Number(c)/255)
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

async function check() {
  const base = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(base,'cognix-appearance-'));
  let app;
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({tray:false,pet:false,hotkey:'',language:'zh-CN'}));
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
    await main.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
    await expect(main.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect(main.locator('html')).toHaveAttribute('data-reduced-motion','true');
    await main.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'});
    await expect(main.locator('html')).toHaveAttribute('data-color-theme','light');
    await expect(main.locator('html')).toHaveAttribute('data-reduced-motion','false');
    await main.locator('#desktopSettings').click();
    const set = async (key,value) => {
      await main.locator('#pref-'+key).focus();
      await main.locator('#pref-'+key).selectOption(value);
      await expect.poll(() => main.evaluate(async key => (await window.cognix.desktop.info()).settings[key],key)).toBe(value);
    };
    await set('theme','dark');await set('contrast','high');await set('motion','reduced');
    await set('fontSize','extra-large');
    await expect.poll(() => zoomLevel(main)).toBeGreaterThan(1);
    await expect(main.locator('#pref-fontSize')).toBeFocused();
    await expect(main.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect(main.locator('html')).toHaveAttribute('data-high-contrast','true');
    await expect(main.locator('html')).toHaveAttribute('data-reduced-motion','true');
    async function legible(page,selector) {
      const ratio = await contrast(page.locator(selector).first());
      assert.ok(ratio >= 7,selector+' contrast is '+ratio.toFixed(2));
    }
    await legible(main,'#pref-theme');
    await main.locator('#closeModal').click();
    await legible(main,'#prompt'); await legible(main,'#pickModel'); await legible(main,'#newChat');
    for (const [entry,selector] of [
      ['#openLibrary','#libraryHeading'],['#openProjects','#projectPicker'],['#openTasks','#taskTitle'],
      ['#connections','#modalTitle'],['#openWorkbench','#workbenchPath'],
    ]) {
      await main.locator(entry).click();
      await legible(main,selector);
      await main.keyboard.press('Escape');
      await expect(main.locator('dialog[open]')).toHaveCount(0);
    }
    const opened = app.waitForEvent('window');
    await main.evaluate(() => window.cognix.desktop.action({type:'mini'}));
    const mini = await opened;
    await expect(mini.locator('html')).toHaveAttribute('data-window-kind','mini');
    await expect(mini.locator('html')).toHaveAttribute('data-font-size','extra-large');
    assert.equal(await zoomLevel(mini),await zoomLevel(main));
    await legible(mini,'#prompt');
    // At the largest size the input and send button remain on screen in Mini.
    const fits = await mini.evaluate(() => ['prompt','send','openCommands'].every(id => {
      const box = document.getElementById(id).getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= window.innerWidth + 1 &&
        box.top >= 0 && box.bottom <= window.innerHeight + 1;
    }));
    assert.ok(fits,'Mini controls overflowed their viewport');
    console.log('PASS: system colour and motion changes, explicit high contrast in settings/chat/library/projects/tasks/harness/workbench, largest text in Mini.');
  } finally {
    if (app) await app.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === base && path.basename(target).startsWith('cognix-appearance-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
check().catch(error => {console.error(error);process.exitCode = 1;});

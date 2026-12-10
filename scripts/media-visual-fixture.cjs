'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const baseline = process.argv.includes('--baseline');
const visual = !baseline && process.argv.includes('--visual');
const output = path.join(__dirname,'..','build','visual-v15');

async function snapshot(app,page,name) {
  if (!visual && !baseline) return;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await fs.mkdir(output,{recursive:true});
  const window = await app.browserWindow(page);
  try {
    await window.evaluate(async (win,file) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty media capture');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(output,(baseline ? 'before-' : '')+name+'.png'));
  } finally {await window.dispose();}
}

async function layout(app,page,{width,height,theme,fontSize='standard'}) {
  if (!visual && !baseline) return;
  await page.evaluate(settings => window.cognix.desktop.update(settings),
    {theme,fontSize,motion:'reduced',language:'zh-CN'});
  const window = await app.browserWindow(page);
  try {await window.evaluate((win,size) => win.setContentSize(...size),[width,height]);}
  finally {await window.dispose();}
  await page.waitForFunction(({theme,fontSize}) => document.documentElement.dataset.colorTheme === theme &&
    document.documentElement.dataset.fontSize === (fontSize === 'extra-large' ? '13.5' : '10.5'),{theme,fontSize});
}

async function fits(page,selector) {
  return page.locator(selector).evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left >= 0 && box.right <= innerWidth+1 &&
      box.top >= 0 && box.bottom <= innerHeight+1;
  });
}

module.exports = {snapshot,layout,fits,visual};

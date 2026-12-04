'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const preview = path.resolve(__dirname,'../build/visual-v13');

async function snapshot(app,page,name) {
  await fs.mkdir(preview,{recursive:true});
  const window = await app.browserWindow(page);
  try {
    await window.evaluate(async (win,file) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty workspace capture');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(preview,name+'.png'));
  } finally {await window.dispose();}
}

module.exports = {snapshot};

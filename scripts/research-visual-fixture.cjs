'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const output = path.join(__dirname,'..','build','visual-v14');

async function snapshot(app,page,name) {
  await fs.mkdir(output,{recursive:true});
  const window = await app.browserWindow(page);
  try {
    const id = await window.evaluate(win => win.id);
    await app.evaluate(async ({BrowserWindow,nativeImage},{id,file}) => {
      const win = BrowserWindow.fromId(id);
      const pages = win.contentView.children.filter(view => view.getVisible() && view.webContents && view.webContents !== win.webContents);
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty research capture');
      const {width,height} = image.getSize();
      const scale = width / win.getContentSize()[0];
      const bitmap = image.toBitmap();
      // Each WebContentsView paints its own surface. Include the visible site
      // in the browser screenshot at the same position as the native view.
      for (const view of pages) {
        const page = await view.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (page.isEmpty()) continue;
        const bounds = view.getBounds();
        const resized = page.resize({width:Math.round(bounds.width*scale),height:Math.round(bounds.height*scale)});
        const pixels = resized.toBitmap(), size = resized.getSize();
        const x = Math.round(bounds.x*scale), y = Math.round(bounds.y*scale);
        const rowBytes = Math.min(width-x,size.width)*4;
        for (let row=0;row<Math.min(height-y,size.height);row++) {
          pixels.copy(bitmap,((y+row)*width+x)*4,row*size.width*4,row*size.width*4+rowBytes);
        }
      }
      const png = pages.length ? nativeImage.createFromBitmap(bitmap,{width,height}).toPNG() : image.toPNG();
      await process.getBuiltinModule('node:fs/promises').writeFile(file,png);
    },{id,file:path.join(output,name+'.png')});
  } finally {await window.dispose();}
}

module.exports = {snapshot};

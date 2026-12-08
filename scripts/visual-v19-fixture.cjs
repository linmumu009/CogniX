'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const root=path.resolve(__dirname,'..');

async function appearance(profile,settings,size) {
  const {app,win}=profile;
  await win.evaluate(settings=>window.cognix.desktop.update(settings),settings);
  const handle=await app.browserWindow(win);
  try {await handle.evaluate((win,size)=>win.setContentSize(...size),size);}
  finally {await handle.dispose();}
}

async function capture(profile,selector,name) {
  const {app,win}=profile;
  const fits=await win.locator(selector).evaluate(node=>{
    const box=node.getBoundingClientRect();
    return box.left>=0 && box.top>=0 && box.right<=innerWidth+1 && box.bottom<=innerHeight+1 &&
      node.scrollWidth<=node.clientWidth+1;
  });
  assert.ok(fits,name+' must fit the viewport without horizontal scrolling');
  if (!process.argv.includes('--visual')) return;
  const folder=path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build','visual-v19'));
  await fs.mkdir(folder,{recursive:true});
  // These values belong to the fixture, but the preview must not display live link secrets.
  await win.locator(selector).evaluate(node=>{
    for (const input of node.querySelectorAll('.share-link input,#remoteInvite'))
      input.style.visibility='hidden';
  });
  try {
    await win.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const handle=await app.browserWindow(win);
    try {
      await handle.evaluate(async (win,file)=>{
        const image=await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty V19 capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(folder,name+'.png'));
    } finally {await handle.dispose();}
  } finally {
    await win.locator(selector).evaluate(node=>{
      for (const input of node.querySelectorAll('.share-link input,#remoteInvite')) input.style.removeProperty('visibility');
    });
  }
}

module.exports={appearance,capture};

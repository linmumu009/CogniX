'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const dependencies = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = dependencies('playwright');
const {expect} = dependencies('playwright/test');

async function verify() {
  const base=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-storage-'));
  const profile=path.join(base,'profile'), target=path.join(base,'新 档案'), library=path.join(base,'单独资料库');
  const electron=process.platform==='darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron.exe';
  const executablePath=process.env.COGNIX_ELECTRON || path.join(root,'build',process.platform==='darwin' ?
    'electron-45.6.0-darwin-'+process.arch : 'electron-45.6.0',electron);
  const errors=[];
  let app,page,material;
  let args=[root,'--user-data-dir='+profile];
  const info=()=>page.evaluate(()=>window.cognix.storage('info'));
  const open=async ()=>{
    app=await _electron.launch({executablePath,args,timeout:38000});
    page=await app.firstWindow({timeout:20000});
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(10000);
    await page.locator('#desktopSettings').click();
    await page.locator('#preference-category-storage').click();
    await expect(page.locator('#storage-schedule')).toBeEnabled();
    assert.equal((await info()).warning,'');
  };
  // Automate the native chooser and start the next real process with the exact
  // arguments requested by Electron. Playwright must own it to check the UI.
  async function move(id,folder) {
    const file=path.join(base,'relaunch.json');
    await app.evaluate(({app,dialog},{folder,file})=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});
      dialog.showMessageBox=async(...args)=>{
        const box=args.at(-1);
        if (!box.buttons?.[1]?.includes('迁移')) throw new Error('Unexpected dialog '+box.message);
        return {response:1};
      };
      const fs=process.getBuiltinModule('fs');
      dialog.showErrorBox=(title,detail)=>{fs.writeFileSync(file,JSON.stringify({title,detail}));app.exit(1);};
      app.relaunch=options=>fs.writeFileSync(file,JSON.stringify(options.args));
    },{file,folder});
    const closing=app.waitForEvent('close',{timeout:20000});
    await page.locator('#storage-'+id+' [data-action="'+(folder?'choose':'reset')+'"]').click();
    await closing;
    app=null;
    args=JSON.parse(await fs.readFile(file,'utf8'));
    assert.deepEqual(args,[root,'--user-data-dir='+profile]);
    await fs.unlink(file);
    await open();
    const result=await page.evaluate(async id=>({
      chat:(await window.cognix.loadState()).chats.find(c=>c.id==='source'),
      item:await window.cognix.libraryGet(id),
    }),material.id);
    assert.equal(result.item.text,'已保存的资料');
    assert.equal(result.chat.messages.at(-1).text,'原始回复');
    assert.equal(result.chat.draft,'保留草稿');
    await expect(page.locator('#storage-schedule')).toHaveValue('7');
    console.log('PASS '+id+' '+(folder?'move':'reset')+' with history, draft, SQLite and cleanup settings');
  }
  try {
    for (const dir of [profile,target,library]) await fs.mkdir(dir);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      language:'zh-CN',tray:false,theme:'light',hotkey:'',notifications:false,
    }));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({
      version:2,selected:'source',chats:[{id:'source',title:'迁移样本',draft:'保留草稿',harness:'claude',headId:'a',updated:100,
        messages:[{id:'q',parentId:null,role:'user',text:'原问题'},{id:'a',parentId:'q',role:'assistant',status:'done',text:'原始回复'}]}],
    }));
    const packages=path.join(profile,'client-updates','packages');
    await fs.mkdir(packages,{recursive:true});
    const old=path.join(packages,'CogniX-0.40.0-win-x64.zip');
    const future='CogniX-99.0.0-macos-arm64.dmg';
    await fs.writeFile(old,'old');
    await fs.writeFile(path.join(packages,future),'future');
    await open();
    assert.equal((await info()).root.path,profile);
    material=await page.evaluate(()=>window.cognix.librarySave({kind:'text',format:'txt',name:'历史.txt',text:'已保存的资料'}));
    await page.locator('#storage-schedule').selectOption('7');
    await expect(page.locator('#storage-schedule')).toHaveValue('7');
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:0});});
    await page.locator('#storage-clean').click();
    await expect(page.locator('#storage-schedule')).toBeEnabled();
    await fs.access(old);
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    await page.locator('#storage-clean').click();
    await expect(page.locator('#storage-schedule')).toBeEnabled();
    assert.ok((await info()).cache.lastClean>0);
    await assert.rejects(fs.access(old),{code:'ENOENT'});
    await fs.access(path.join(packages,future));
    await move('root',target);
    assert.equal((await info()).root.path,target);
    await fs.access(path.join(target,'cache','packages',future));
    await assert.rejects(fs.access(path.join(profile,'conversations.json')),{code:'ENOENT'});
    await move('library',library);
    await move('root',null);
    const restored=await info();
    assert.equal(restored.root.path,profile);
    assert.equal(restored.categories.find(row=>row.id==='library').path,path.join(library,'library'));
    await fs.access(path.join(packages,future));
    await move('library',null);
    await fs.access(path.join(profile,'library','materials.sqlite'));
    assert.ok((await info()).categories.every(row=>!row.custom && !row.error));
    assert.deepEqual(errors,[]);
  } finally {
    await app?.close();
    await fs.rm(base,{recursive:true,force:true,maxRetries:4});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

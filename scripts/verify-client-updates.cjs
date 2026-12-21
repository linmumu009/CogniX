'use strict';

// Exercise the real desktop updater and IPC without publishing a release or
// replacing an installation. Only this test entry point injects the fake feed.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const root = path.resolve(__dirname,'..');
const current = require('../package.json').version;
const next = current.split('.').map((n,i)=>i===2 ? Number(n)+1 : n).join('.');
const demo = process.argv.includes('--demo');

function runTestApp() {
  const {app,dialog}=require('electron');
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'cognix-update-preview-'));
  app.setPath('userData',profile);
  app.setPath('sessionData',profile);
  if (demo) {
    app.on('browser-window-created',(_,win)=>{
      win.webContents.once('did-finish-load',()=>{
        void win.webContents.executeJavaScript(`{
          const banner=document.createElement('div');
          banner.id='updateDemo';
          banner.textContent='更新演示 · 临时档案，关闭后清空';
          Object.assign(banner.style,{position:'fixed',pointerEvents:'none',zIndex:'9999',top:'48px',left:'50%',
            transform:'translateX(-50%)',background:'#245849',color:'white',borderRadius:'20px',
            padding:'6px 14px',fontSize:'12px',whiteSpace:'nowrap'});
          document.body.append(banner);
        }`).catch(()=>{});
      });
    });
  }
  app.getVersion=()=>current;
  fs.writeFileSync(path.join(profile,'desktop-navigation.json'),JSON.stringify({
    notifications:false,hotkey:'',language:'zh-CN',theme:'dark',tray:false,motion:'reduced',
  }));
  app.once('quit',()=>{
    if (path.dirname(profile)===os.tmpdir() && path.basename(profile).startsWith('cognix-update-preview-'))
      try {fs.rmSync(profile,{force:true,recursive:true,maxRetries:2});} catch {}
  });
  const mod=require('../desktop/client-updates.cjs');
  const {ClientMaintenance,releaseAPI,repository}=require('../desktop/maintenance.cjs');
  const {PrivacyData}=require('../desktop/privacy.cjs');
  const kind=process.platform==='darwin' ? process.arch : 'portable';
  const suffix=require('../desktop/client-release.cjs').suffixes[kind];
  const name='CogniX-'+next+'-'+suffix;
  const url=repository+'/releases/download/v'+next+'/'+name;
  const block=Buffer.alloc(256*1024,57), count=20;
  const digest='sha256:'+createHash('sha256').update(Buffer.concat(Array(count).fill(block))).digest('hex');
  const report=globalThis.updateQA={checks:0,downloads:0,confirms:0,launches:0,disposals:0,interrupt:true};
  const original=ClientMaintenance.prototype.info;
  ClientMaintenance.prototype.info=function() {return {...original.call(this),packaged:true};};
  const init=PrivacyData.prototype.init;
  PrivacyData.prototype.init=async function(){
    await init.call(this);
    const active=this.active;
    this.active=()=>report.interrupt || active();
  };
  const show=dialog.showMessageBox;
  dialog.showMessageBox=async function(...args){
    if (args.at(-1)?.buttons?.includes('中断并重启')) {
      report.confirms++;
      if (demo) {
        const options=args.at(-1);
        const choice=await show({...options,buttons:['稍后','模拟重启'],
          detail:options.detail+'\n\n这是本地演示，不会中断任务或安装更新。'});
        if (choice.response===1) await show({message:'更新演示已完成，当前版本保持不变。'});
      }
      return {response:0};
    }
    return show.apply(this,args);
  };
  const fetchImpl=async (address,{signal})=>{
    if (address===releaseAPI) {
      report.checks++;
      return Response.json({tag_name:'v'+next,draft:false,prerelease:false,
        body:'## 更新内容\n- 这是本地演示，不会安装新版本。\n- 后台下载时可以继续聊天。\n- 重启前会提醒你处理正在运行的任务。',
        assets:[{name,state:'uploaded',size:block.length*count,digest,browser_download_url:url}]});
    }
    assert.equal(address,url);
    report.downloads++;
    let chunks=0;
    return new Response(new ReadableStream({
      async pull(controller) {
        await new Promise(resolve=>setTimeout(resolve,demo?380:140));
        signal.throwIfAborted();
        controller.enqueue(block);
        if (++chunks===count) controller.close();
      },
    }));
  };
  mod.ClientUpdates=class extends mod.ClientUpdates {
    constructor(opts) {
      super({...opts,packaged:true,detect:async()=>kind,fetchImpl,
        prepare:async()=>({launch:async()=>{report.launches++;throw Error('Test cannot install');},
          dispose:async()=>{report.disposals++;}})});
      if (demo) setTimeout(()=>this.command('check'),2200);
    }
  };
  require('../desktop/main.cjs');
}

async function verify() {
  const fromTests = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
  const {_electron}=fromTests('playwright');
  const {expect}=fromTests('playwright/test');
  const app=await _electron.launch({executablePath:process.env.COGNIX_TEST_ELECTRON ||
    path.join(root,'build/electron-45.6.0/electron.exe'),args:[__filename],timeout:45000});
  const errors=[];
  try {
    const win=await app.firstWindow();
    win.on('pageerror',e=>errors.push(e.message));
    const panel=win.locator('#clientUpdateDialog');
    const sidebar=win.locator('#clientUpdateButton');
    const action=id=>panel.locator('[data-action="'+id+'"]');
    const report=()=>app.evaluate(()=>globalThis.updateQA);
    const screen=async label=>{
      if (!process.env.COGNIX_UPDATE_SCREENSHOTS) return;
      const file=path.resolve(process.env.COGNIX_UPDATE_SCREENSHOTS,label+'.png');
      fs.mkdirSync(path.dirname(file),{recursive:true});
      await win.screenshot({path:file});
    };
    await expect(win.locator('#startup')).toBeHidden({timeout:45000});
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-support').click();
    await expect(win.locator('#clientUpdateAuto')).not.toBeChecked();
    await win.locator('#checkClientUpdate').click();
    await expect(panel).toContainText(next);
    await expect(panel).toContainText('本地演示');
    await screen('available');
    await action('skip').click();
    await expect(sidebar).toBeHidden();
    await win.locator('#checkClientUpdate').click();
    await action('download').click();
    await action('cancel').click();
    await expect(action('download')).toBeVisible();
    await action('later').click();
    await win.keyboard.press('Escape');
    await sidebar.click();
    await action('download').click();
    await action('later').click();
    await expect(sidebar).toContainText('%');
    await sidebar.click();
    await screen('transfer');
    await expect(action('install')).toBeVisible({timeout:15000});
    await screen('ready');
    await action('install').click();
    await expect.poll(async()=> (await report()).disposals).toBe(1);
    assert.equal((await report()).confirms,1);
    assert.equal((await report()).launches,0);
    await expect(action('install')).toBeVisible();
    assert.equal((await report()).downloads,2);
    // With no active work, a failed external hand-off must return to the app.
    await app.evaluate(()=>{globalThis.updateQA.interrupt=false;});
    await action('install').click();
    await expect(action('retry')).toBeVisible({timeout:15000});
    assert.equal((await report()).launches,1);
    assert.equal((await report()).disposals,2);
    await action('later').click();
    await expect(sidebar).toBeVisible();
    assert.deepEqual(errors,[]);
    console.log('PASS: isolated update, skip, check again, cancellation, background progress, integrity, restart warning and installer hand-off failure.');
  } finally {await app.close();}
}
if (process.versions.electron) runTestApp();
else verify().catch(error=>{console.error(error);process.exitCode=1;});

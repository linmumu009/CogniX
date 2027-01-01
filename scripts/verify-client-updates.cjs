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
const incremental = process.argv.includes('--delta');
const signed = process.argv.includes('--signed');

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
  const {suffixes,macZipSuffixes}=require('../desktop/client-release.cjs');
  const suffix=(signed && macZipSuffixes[kind]) || suffixes[kind];
  const name='CogniX-'+next+'-'+suffix;
  const url=repository+'/releases/download/v'+next+'/'+name;
  const chunk=256*1024;
  const full=Buffer.alloc(20*chunk,57);
  const base=incremental ? Buffer.from(full) : null;
  if (base) full.fill(11,15*chunk);
  const payload=base ? require('./update-delta.cjs').makeDelta(base,full) : full;
  const asset=(extra,bytes)=>({name:name+extra,state:'uploaded',size:bytes.length,browser_download_url:url+extra,
    digest:'sha256:'+createHash('sha256').update(bytes).digest('hex')});
  const assets=[asset('',full)];
  if (base) assets.push(asset('.from-'+current+'.delta',payload));
  const body='## 更新内容\n- 这是本地演示，不会安装新版本。\n- 后台下载时可以继续聊天。\n- 重启前会提醒你处理正在运行的任务。';
  const updateKeys=[];
  let envelope;
  const {staticManifest,digest}=require('../desktop/client-manifest.cjs');
  const {siteAsset}=require('../desktop/client-transfer.cjs');
  if (signed) {
    const {privateKey,publicKey}=require('node:crypto').generateKeyPairSync('ed25519');
    updateKeys.push(publicKey.export({type:'spki',format:'der'}).toString('base64'));
    const issuedAt=Date.now();
    const rows=[...Object.values(suffixes),...Object.values(macZipSuffixes)].flatMap(format=>
      assets.map(a=>({name:a.name.replace(suffix,format),sha256:a.digest.slice(7),size:a.size,
        ...(a.name.endsWith('.delta') && {from:current,baseSha256:digest(base),baseSize:base.length})})));
    envelope=require('./sign-client-release.cjs').signManifest({schema:1,product:'CogniX',channel:'stable',
      version:next,issuedAt,expiresAt:issuedAt+3600000,body,assets:rows},privateKey,updateKeys);
  }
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
  const fetchImpl=async (address,{signal,headers})=>{
    if (address===releaseAPI) {
      report.checks++;
      if (signed) return new Response(null,{status:403,headers:{'x-ratelimit-remaining':'0'}});
      return Response.json({tag_name:'v'+next,draft:false,prerelease:false,body,assets});
    }
    if (signed && address===staticManifest) return new Response(envelope);
    const source=assets.at(-1).browser_download_url;
    assert.equal(address,signed ? siteAsset(source) : source);
    report.downloads++;
    // Keep the first delta request open after a single chunk so cancellation
    // and the exact Range header can be checked independently of test speed.
    const pause=incremental && !demo && report.downloads===1;
    const start=incremental && !demo && report.downloads===2 ? chunk : 0;
    if (incremental && !demo) assert.equal(headers.Range,start ? 'bytes='+start+'-' : undefined);
    let position=start;
    return new Response(new ReadableStream({
      async pull(controller) {
        if (pause && position) return new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
        await new Promise(resolve=>setTimeout(resolve,demo?380:incremental?260:140));
        signal.throwIfAborted();
        const bytes=payload.subarray(position,position+(incremental && !pause ? chunk/4 : chunk));
        position+=bytes.length;
        report.transferred=(report.transferred || 0)+bytes.length;
        controller.enqueue(bytes);
        if (position===payload.length) controller.close();
      },
    }),start ? {status:206,headers:{'Content-Range':'bytes '+start+'-'+(payload.length-1)+'/'+payload.length}} : {});
  };
  mod.ClientUpdates=class extends mod.ClientUpdates {
    constructor(opts) {
      super({...opts,packaged:true,detect:async()=>kind,fetchImpl,updateKeys,
        prepare:async()=>({launch:async()=>{report.launches++;throw Error('Test cannot install');},
          dispose:async()=>{report.disposals++;}})});
      if (base) {
        const relative=path.relative(profile,this.directory);
        assert(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
        fs.mkdirSync(this.directory,{recursive:true});
        fs.writeFileSync(path.join(this.directory,'CogniX-'+current+'-'+suffix),base,{flag:'wx'});
        report.deltaSize=payload.length;
      }
      if (demo) setTimeout(()=>this.command('check'),2200);
    }
  };
  require('../desktop/main.cjs');
}

async function verify() {
  const fromTests = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
  const {_electron}=fromTests('playwright');
  const {expect}=fromTests('playwright/test');
  const binary=process.platform==='darwin' ? 'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' :
    'electron-45.6.0/electron.exe';
  const app=await _electron.launch({executablePath:process.env.COGNIX_TEST_ELECTRON || path.join(root,'build',binary),
    args:[__filename,incremental && '--delta',signed && '--signed'].filter(Boolean),timeout:45000});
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
    if (signed) {
      await expect(panel.locator('#clientUpdateMeta')).toContainText('CogniX 官网');
      await expect(panel.locator('#clientUpdateMeta')).toContainText('已验证签名');
      const before=(await report()).checks;
      await action('check').click();
      await expect.poll(async()=>(await report()).checks).toBe(before+1);
      await expect(action('download')).toBeVisible();
    }
    await screen('available');
    await action('skip').click();
    await expect(sidebar).toBeHidden();
    await win.locator('#checkClientUpdate').click();
    await action('download').click();
    if (incremental) await expect(panel.locator('#clientUpdateBytes')).toContainText('262.1 KB');
    await action('cancel').click();
    await expect(action('download')).toBeVisible();
    await action('later').click();
    await win.keyboard.press('Escape');
    await sidebar.click();
    await action('download').click();
    await action('later').click();
    await expect(sidebar).toContainText('%');
    await sidebar.click();
    if (incremental) {
      await expect(panel.locator('#clientUpdateResume')).toContainText('262.1 KB');
      await expect(panel.locator('#clientUpdateSavings')).toContainText('预计节省');
    }
    await screen('transfer');
    await expect(action('install')).toBeVisible({timeout:15000});
    if (incremental) {
      const {transferred,deltaSize}=await report();
      assert.equal(transferred,deltaSize);
      await expect(panel.locator('#clientUpdateMeta')).toContainText('完整包 5.2 MB');
      await expect(panel.locator('#clientUpdateBytes')).toHaveText('增量下载 1.0 MB');
      await expect(panel.locator('#clientUpdateSavings')).toHaveText('已节省 3.9 MB (75%)');
      await expect(panel.locator('#clientUpdateResume')).toContainText('262.1 KB');
      console.log('PASS delta UI: cancel after 262144 bytes, resume, verify download totals and savings',transferred);
    }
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

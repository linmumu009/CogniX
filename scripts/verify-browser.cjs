'use strict';

const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {snapshot}=require('./research-visual-fixture.cjs');
const {createRequire}=require('node:module');
const root=path.resolve(__dirname,'..');
const fromTests=createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=fromTests('playwright');
const {expect}=fromTests('playwright/test');

async function site(title) {
  let pageReady=false,downloadReady=false;
  let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const server=http.createServer(async (req,res)=>{
    if(req.url==='/retriable' && !pageReady){req.socket.destroy();return;}
    if(req.url==='/pending')await pending;
    if(req.url==='/slow') {
      res.writeHead(200,{'content-type':'application/octet-stream','content-disposition':'attachment; filename="slow.txt"',
        'x-content-type-options':'nosniff','content-length':4101});
      res.write('x'.repeat(4096));
      if(downloadReady)res.end(' last');return;
    }
    if(req.url==='/download') {
      res.writeHead(200,{'content-type':'application/octet-stream','content-disposition':'attachment; filename="evidence.txt"'});
      return res.end('verified browser download');
    }
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});
    res.end('<!doctype html><meta charset="utf-8"><title>'+title+'</title>'+
      '<style>body{font:16px/1.65 system-ui;margin:0;color:#253742;background:#fbfaf6}article{max-width:670px;margin:auto;padding:42px 24px}h1{margin:6px 0 16px}nav{display:flex;gap:12px}p{margin-block:14px}footer{margin-top:28px;color:#526475}</style>'+
      '<article><header><small>本机测试资料</small><h1>网页引用示例 · '+title+'</h1></header><p id="quote">original quote '+title+'</p>'+
      '<p>选取一段正文后，可以从浏览器工具栏将引用加入当前对话。报告中保留引用时取得的文字。</p>'+
      '<nav><a href="/download" download>Download</a><a href="/slow" download>Slow</a></nav><footer>CogniX 浏览器测试夹具</footer></article>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {url:'http://127.0.0.1:'+server.address().port+'/',allowPage:()=>{pageReady=true;},allowDownload:()=>{downloadReady=true;},release,
    close:()=>new Promise(resolve=>{release();server.closeAllConnections();server.close(resolve);})};
}

async function verify() {
  const base=await fs.realpath(os.tmpdir()),profile=await fs.mkdtemp(path.join(base,'cognix-browser-e2e-'));
  const [a,b]=await Promise.all([site('Page A'),site('Page B')]);
  const download=path.join(profile,'saved-source.txt'),exe=process.env.COGNIX_REVIEW_EXE;
  let app,main,shell,chatId;
  const shot = (name) => process.argv.includes('--visual') ? snapshot(app,shell,name) : undefined;
  async function boot() {
    app=await _electron.launch({executablePath:exe||path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe?[]:[root]),'--user-data-dir='+profile],timeout:30000});
    main=await app.firstWindow();
    await expect(main.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:15000});
    chatId=await main.evaluate(async()=>{await save(true);return selected().id;});
  }
  async function open(url) {
    await main.evaluate(options=>window.cognix.browser.open(options),{chatId,url});
    await expect.poll(()=>app.windows().some(p=>p.url().endsWith('/browser-shell.html'))).toBe(true);
    shell=app.windows().find(p=>p.url().endsWith('/browser-shell.html'));
    await expect(shell.locator('#referencePage')).toBeEnabled();
  }
  const remote=(url,code)=>app.evaluate(({BrowserWindow},{url,code})=>{
    const wc=BrowserWindow.getAllWindows().filter(w=>w.webContents.getURL().endsWith('/browser-shell.html'))
      .flatMap(w=>w.contentView.children).map(view=>view.webContents).find(w=>w?.getURL()===url);
    if(!wc)throw new Error('Remote test tab missing');
    return wc.executeJavaScript(code,true);
  },{url,code});
  async function address(url) {
    await shell.locator('#address').fill(url);await shell.locator('#address').press('Enter');
    await expect.poll(()=>shell.evaluate(async()=>{const s=await browserControls.act({type:'info'});return s.live&&s.url;})).toBe(url);
  }
  async function panel(name) {await shell.locator('[data-panel="'+name+'"]').click();}
  async function readTool(args) {
    return app.evaluate(async (_e,args)=>{
      try {return await globalThis.verifiedBrowser.read({...globalThis.verifiedContext,...args});}
      catch(error) {return {error:error.message};}
    },args);
  }
  try {
    await boot();await open(a.url);
    if (process.argv.includes('--baseline')) {
      await panel('permissions');await snapshot(app,shell,'before-browser');return;
    }
    await expect(shell.locator('#back svg path')).toHaveCount(1);
    await shell.locator('#address').fill(a.url+'pending');await shell.locator('#address').press('Enter');
    await expect(shell.locator('#loadingPage')).toBeVisible();
    await expect(shell.locator('#referenceSelection')).toBeDisabled();await shot('browser-loading');
    a.release();
    await expect(shell.locator('#referenceSelection')).toBeEnabled();
    await expect(shell.locator('#loadingPage')).toBeHidden();
    await address(a.url);
    const isolated=await app.evaluate(({webContents,session},url)=>{
      const wc=webContents.getAllWebContents().find(w=>w.getURL()===url);
      const toolbar=webContents.getAllWebContents().find(w=>w.getURL().endsWith('/browser-shell.html'));
      return wc.session!==session.defaultSession && wc.session!==toolbar.session;
    },a.url);
    assert.equal(isolated,true);
    assert.equal(await remote(a.url,"[typeof window.cognix,typeof window.browserControls,typeof require].join(',')"),'undefined,undefined,undefined');
    assert.ok((await remote(a.url,"document.cookie='testCookie=normal; SameSite=Strict; Max-Age=3600';document.cookie")).includes('testCookie=normal'));
    const seen=await main.evaluate(()=>document.cookie);assert.ok(!seen.includes('testCookie=normal'));
    await shell.locator('#bookmark').click();await expect(shell.locator('#bookmark')).toHaveAttribute('aria-pressed','true');
    await remote(a.url,"const r=document.createRange();r.selectNodeContents(document.getElementById('quote'));getSelection().removeAllRanges();getSelection().addRange(r);");
    await panel('notes');await shell.locator('#noteText').fill('review annotation');await shell.locator('#saveNote').click();
    await expect(shell.locator('#panelBody')).toContainText('review annotation');
    await expect(shell.locator('blockquote')).toHaveText('original quote Page A');
    await remote(a.url,"document.getElementById('quote').textContent='changed quote'");
    await shell.getByRole('button',{name:'引用这条批注',exact:true}).click();
    await expect.poll(()=>main.evaluate(async()=>{const saved=await cognix.loadState();
      return saved.chats.find(c=>c.id===selected().id)?.draftFiles?.at(-1)?.text;
    })).toBe(a.url+'\n\noriginal quote Page A\n\n用户批注：review annotation');
    await panel('permissions');await shell.locator('#site-geolocation').check();
    await expect(shell.locator('#site-geolocation')).toBeChecked();
    assert.equal(await remote(a.url,"navigator.permissions.query({name:'geolocation'}).then(p=>p.state)"),'granted');
    await shell.locator('#toolGrant').check();
    await expect(shell.locator('.permission-state')).toHaveAttribute('data-granted','true');
    await shot('browser-permissions');
    const position=await remote(a.url,"document.body.style.minHeight='200vh';window.scrollTo(0,210);window.scrollY");
    assert.ok(position>0);
    const closePanel=shell.locator('#closePanel');await closePanel.focus();await shell.keyboard.press('Escape');
    await expect(shell.locator('#panel')).toBeHidden();
    await expect(shell.locator('[data-panel=permissions]')).toBeFocused();
    assert.equal(await remote(a.url,'window.scrollY'),position);
    await panel('permissions');
    // Exercise the same host read used by official harness tool dispatch. Capture
    // its receiver once at the production grants IPC, keeping the check intact.
    await app.evaluate(({app})=>{
      const load=process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
      const proto=load('./desktop/browser.cjs').ResearchBrowser.prototype;
      const grants=proto.grants;
      proto.grants=function(context) {
        proto.grants=grants;globalThis.verifiedBrowser=this;
        const rows=grants.call(this,context);globalThis.verifiedContext={...context,...rows[0]};return rows;
      };
    });
    await expect.poll(()=>main.evaluate(chatId=>cognix.browser.grants({chatId}).then(rows=>rows.length),chatId)).toBe(1);
    assert.equal((await readTool({findText:'changed quote'})).matches,1);
    assert.equal((await readTool({findText:'No such phrase 98233'})).matches,0);
    await shell.locator('#toolGrant').uncheck();
    assert.ok((await readTool({findText:'changed quote'})).error);
    await shell.locator('#toolGrant').check();
    assert.ok((await readTool({findText:'changed quote'})).error,'a new grant must reject an old capability');
    // Find-in-page can scroll to its match. Record the reading position at the
    // actual point where the user changes tabs.
    const tabPosition=await remote(a.url,'window.scrollTo(0,210);window.scrollY');
    await shell.locator('#newTab').click();await address(b.url);
    const active=shell.locator('#tabs [aria-current=page]');await active.focus();
    await shell.keyboard.press('Home');await expect(shell.locator('#tabs [data-tab-role=select]').first()).toBeFocused();
    await shell.keyboard.press('End');await expect(active).toBeFocused();
    await app.evaluate(({webContents},url)=>{
      const site=webContents.getAllWebContents().find(w=>w.getURL()===url);
      site.focus();site.sendInputEvent({type:'keyDown',keyCode:'L',modifiers:['control']});
    },b.url);
    await expect(shell.locator('#address')).toBeFocused();
    await expect(shell.locator('#toolGrant')).not.toBeChecked();
    await expect(shell.locator('#site-geolocation')).not.toBeChecked();
    assert.notEqual(await remote(b.url,"navigator.permissions.query({name:'geolocation'}).then(p=>p.state)"),'granted');
    await expect.poll(()=>main.evaluate(chatId=>cognix.browser.grants({chatId}).then(rows=>rows.length),chatId)).toBe(0);
    const tabButtons=shell.locator('#tabs [data-tab-role=select]');
    await tabButtons.first().press('Enter');
    await expect(shell.locator('#address')).toHaveValue(a.url);
    assert.equal(await remote(a.url,'window.scrollY'),tabPosition);
    await expect(shell.locator('#toolGrant')).not.toBeChecked();
    await tabButtons.last().press('Enter');
    await expect(shell.locator('#address')).toHaveValue(b.url);
    await address(a.url+'second');await shell.locator('#back').click();await expect(shell.locator('#address')).toHaveValue(b.url);
    await shell.locator('#forward').click();await expect(shell.locator('#address')).toHaveValue(a.url+'second');
    await shell.locator('#address').fill(b.url+'retriable');await shell.locator('#address').press('Enter');
    await expect(shell.locator('#errorPage')).toContainText('加载失败');
    await expect(shell.locator('#errorPage')).toBeVisible();await shot('browser-error');
    b.allowPage();await shell.locator('#retryPage').click();
    await expect.poll(()=>shell.evaluate(async()=>{const s=await browserControls.act({type:'info'});return s.live&&s.url;})).toBe(b.url+'retriable');
    await main.evaluate(()=>window.cognix.desktop.update({theme:'dark',fontSize:'extra-large'}));
    const browserWindow=await app.browserWindow(shell);
    try {
      await browserWindow.evaluate(win=>win.setContentSize(690,490));
      await expect.poll(()=>browserWindow.evaluate(win=>win.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
      await expect(shell.locator('html')).toHaveAttribute('data-color-theme','dark');
      await expect.poll(async()=>{
        const chrome=await shell.evaluate(()=>({zoomWidth:innerWidth, chromeHeight:document.getElementById('chrome').getBoundingClientRect().height,
          panelWidth:document.getElementById('panel').getBoundingClientRect().width, scrollWidth:document.body.scrollWidth}));
        const native=await browserWindow.evaluate(win=>({size:win.getContentSize(),page:win.contentView.children.at(-1).getBounds()}));
        // CSS pixels, Chromium zoom, and Windows DPI round independently.
        return chrome.scrollWidth===chrome.zoomWidth && Math.abs(native.page.y-chrome.chromeHeight*1.3)<=2 &&
          Math.abs(native.size[0]-native.page.width-chrome.panelWidth*1.3)<=2 && native.page.height+native.page.y===native.size[1];
      }).toBe(true);
      await shot('browser-dark-130');
    } finally {await browserWindow.dispose();}
    await panel('history');await expect(shell.locator('#panelBody')).toContainText(b.url);
    await panel('bookmarks');await shell.locator('#panelBody button').first().click();await expect(shell.locator('#address')).toHaveValue(a.url);
    // The address field updates before the WebContents commits the bookmarked
    // document. Wait for its actual download link before issuing a click.
    await expect.poll(() => remote(a.url,"Boolean(document.querySelector('a[download]'))").catch(()=>false)).toBe(true);
    // The Windows save dialog decision is isolated to a temporary path. The
    // DownloadItem, network response and bytes on disk are real.
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialogSync=()=>file;},download);
    await remote(a.url,"document.querySelector('a[download]').click()");
    await panel('downloads');await expect(shell.locator('#panelBody')).toContainText('已完成',{timeout:15000});
    assert.equal(await fs.readFile(download,'utf8'),'verified browser download');
    await remote(a.url,"document.querySelector('a[href=\"/slow\"]').click()");
    await shell.getByRole('button',{name:'取消',exact:true}).click();
    await expect(shell.locator('#panelBody')).toContainText('已取消');
    a.allowDownload();await shell.getByRole('button',{name:'重新下载',exact:true}).click();
    await expect.poll(()=>fs.readFile(download,'utf8').catch(()=>''),{timeout:15000}).toBe('x'.repeat(4096)+' last');
    await app.close();app=null;await boot();await open();
    await panel('notes');await expect(shell.locator('blockquote')).toHaveText('original quote Page A');
    await panel('bookmarks');await expect(shell.locator('#panelBody')).toContainText(a.url);
    await panel('downloads');await expect(shell.locator('#panelBody')).toContainText('evidence.txt');
    await panel('permissions');await expect(shell.locator('#toolGrant')).not.toBeChecked();
    assert.ok((await remote(a.url,'document.cookie')).includes('testCookie=normal'));
    // Disable conversation history and open the source. Its partition and browser
    // catalog must no longer share persistent browsing state.
    await main.evaluate(()=>cognix.privacy.update({historyEnabled:false}));
    await main.evaluate(options=>cognix.browser.open(options),{chatId,url:a.url});
    await expect.poll(async()=> {
      for(const p of app.windows().filter(p=>p.url().endsWith('/browser-shell.html')))
        if(await p.locator('#private').isVisible()){shell=p;return true;}
      return false;
    }).toBe(true);
    await expect(shell.locator('#copy')).toBeEnabled();
    await expect(shell.locator('#referencePage')).toBeDisabled();
    await panel('bookmarks');await expect(shell.locator('#panelBody')).not.toContainText(a.url);
    assert.equal(await app.evaluate(async ({webContents,session},url)=>{
      const pages=webContents.getAllWebContents().filter(w=>w.getURL()===url);
      const privatePage=pages.find(w=>w.session!==session.fromPartition('persist:cognix-browser'));
      return privatePage.executeJavaScript('document.cookie');
    },a.url),'');
    console.log('PASS: isolated remote webContents and private session, real tab navigation, persistent bookmarks/history/notes, site permissions, tool grant scope, saved download bytes and restart.');
  } finally {
    if(app)await app.close().catch(()=>{});
    await Promise.all([a.close(),b.close()]);
    if(path.dirname(profile)===base && path.basename(profile).startsWith('cognix-browser-e2e-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

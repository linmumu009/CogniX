'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const {once} = require('node:events');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {researchProvider} = require('./research-provider-fixture.cjs');
const {snapshot} = require('./research-visual-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const wait = {timeout:30000};

async function source(label) {
  let text = label;
  const server = http.createServer((_req,res) => {
    res.writeHead(200,{'content-type':'text/html;charset=utf-8','cache-control':'no-store',
      'set-cookie':'onlyInBrowser=private-cookie-canary; SameSite=Strict'});
    res.end('<title>Research '+label+'</title><p id="quote">'+text+'</p>');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  return {origin,url:origin+'/source',update:value => {text=value;},
    close() {server.closeAllConnections();return new Promise(done => server.close(done));}};
}
async function verify() {
  const tmp = await fs.realpath(os.tmpdir()), directory = await fs.mkdtemp(path.join(tmp,'cognix-research-'));
  const profile = path.join(directory,'source'), migrated = path.join(directory,'imported');
  const backup = path.join(directory,'research.cognix.json');
  const fullBackup = path.join(directory,'full.cognix.json');
  const [a,b,gateway] = await Promise.all([source('OLD_QUOTE_A'),source('SOURCE_B_PRIVATE'),researchProvider()]);
  let app,win,shell,release,chatId;
  const shot = name => process.argv.includes('--visual') ? snapshot(app,win,name) : undefined;
  const errors=[];
  const close = async () => {if (app) {await app.close();app=null;}};
  async function launch(profile) {
    await fs.mkdir(profile,{recursive:true});
    const exe=process.env.COGNIX_REVIEW_EXE;
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:path.join(profile,'test-codex-home')},timeout:30000});
    win=await app.firstWindow(); win.on('pageerror',e=>errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
    await app.evaluate(({dialog},filename)=>{
      dialog.showSaveDialog=async () => ({canceled:false,filePath:filename});
      dialog.showOpenDialog=async () => ({canceled:false,filePaths:[filename]});
    },backup);
  }
  const saved=()=>win.evaluate(async () => {await save(true);return window.cognix.loadState();});
  const last=async ()=>(await saved()).chats.find(c=>c.id===chatId)?.messages.at(-1);
  const grants=()=>win.evaluate(chatId=>window.cognix.browser.grants({chatId}),chatId);
  const findShell=async () => {
    await expect.poll(()=>app.windows().some(page=>page.url().endsWith('/browser-shell.html')),wait).toBe(true);
    shell=app.windows().find(page=>page.url().endsWith('/browser-shell.html'));
  };
  // The fixture page has a stable paragraph. Set its native DOM selection to
  // exercise precisely the same browser capture as a mouse-drag selection.
  const remote=(url,select=false)=>app.evaluate(async ({webContents},{url,select})=>{
    const wc=webContents.getAllWebContents().find(item=>item.getURL()===url);
    if (!wc) return '';
    return wc.executeJavaScript(select ?
      "(()=>{let r=document.createRange();r.selectNodeContents(document.querySelector('#quote'));getSelection().removeAllRanges();getSelection().addRange(r);return getSelection().toString()})()" :
      "document.querySelector('#quote')?.textContent || ''");
  },{url,select});
  const visit=async (website,text) => {
    await shell.locator('#address').fill(website.url);await shell.locator('#address').press('Enter');
    await expect.poll(()=>remote(website.url),wait).toBe(text);
    await expect(shell.locator('#referenceSelection')).toBeEnabled();
  };
  async function options(mode,tabId) {
    await win.locator('#researchOptions').click();await win.locator('#researchMode').selectOption(mode);
    if (tabId) await win.locator('#researchTab').selectOption(tabId);
    await win.locator('#applyResearch').click();
  }
  async function send(text) {
    await win.locator('#prompt').fill(text);await win.locator('#send').click();
  }
  async function completed(text) {
    await expect.poll(async () => {const m=await last();return m?.status==='done' && m.text.includes(text);},wait).toBe(true);
    return last();
  }
  const report=async () => {await win.locator('.research-record').first().click();await expect(win.locator('#researchReport')).toBeVisible();};
  async function oldQuote(restorePosition = false) {
    await report();
    const source = win.locator('.research-input-sources button').first();
    await source.evaluate(el=>el.scrollIntoView({block:'center'}));
    const position = await win.locator('#modal').evaluate(el=>el.scrollTop);
    if (restorePosition) assert.ok(position>0,'Source should be below the first screen in the narrow report');
    await source.press('Enter');
    await expect(win.locator('.attachment-text')).toContainText('OLD_QUOTE_A');
    await expect(win.locator('.attachment-text')).not.toContainText('NEW_CONTENT_A');
    if (restorePosition) {
      await shot('research-snapshot');
      await win.keyboard.press('Escape');
      await expect(win.locator('#researchReport')).toBeVisible();
      await expect(source).toBeFocused();
      await expect.poll(()=>win.locator('#modal').evaluate(el=>el.scrollTop)).toBe(position);
    }
    await win.locator('#closeModal').click();
  }
  try {
    await launch(profile);
    await win.evaluate(row=>window.cognix.providers.save(row),{id:'research-gateway',name:'Research gateway',
      baseUrl:gateway.baseUrl,protocol:'openai-responses',apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}]});
    await close();await launch(profile);
    await openAdvancedModelPicker(win);
    await win.getByLabel('模型连接',{exact:true}).selectOption('research-gateway');
    await win.getByRole('button',{name:'应用',exact:true}).click();
    chatId=(await saved()).selected;
    await win.locator('#openBrowser').click();await findShell();await visit(a,'OLD_QUOTE_A');
    assert.equal(await remote(a.url,true),'OLD_QUOTE_A');
    await shell.locator('#referenceSelection').click();await expect(win.locator('#attachments')).toContainText('Research');

    await options('report');
    const reportText=['## 来源与引用范围',
      '引用快照保存的是发出消息时取得的内容。当前网页可以单独打开，核对这段文字现在是否仍然存在。',
      '### 研究记录',
      '[本地来源 A]('+a.url+') [1] 用于这次对照。记录页保留搜索词与打开的地址。',
      '### 回看方式',
      '网页随后改变时，先检查发送时的快照，再打开当前页面。报告和来源各自保留定位。',
      ...Array.from({length:8},(_,index)=>'#### 核对 '+(index+1)+'\n\n对照页面与快照的文字，逐条记录当前可核对的内容。'),
      'REPORT_READY'].join('\n\n');
    gateway.enqueue({type:'search',query:'verify historical source',url:a.url,text:reportText,gate:new Promise(resolve=>{release=resolve;})});
    await send('比较引用快照与当前网页，并列出能够核对的来源。');
    await expect.poll(()=>gateway.calls.length,wait).toBe(1);
    await report();await expect(win.locator('.research-progress')).toBeVisible();await shot('research-progress');
    release();const first=await completed('REPORT_READY');
    await expect(win.locator('.research-progress')).toBeHidden();
    await expect(win.locator('.research-report-sources button')).toHaveCount(1);
    await expect(win.locator('.research-input-sources button')).toHaveCount(1);
    await shot('research-report');
    await win.locator('#closeModal').click();
    assert.ok(first.sessionId);
    assert.ok(first.research.actions.some(x=>x.queries.includes('verify historical source')));
    assert.ok(first.research.actions.some(x=>x.url===a.url));
    assert.ok(JSON.stringify(gateway.calls[0].input).includes('OLD_QUOTE_A'));
    a.update('NEW_CONTENT_A');
    await shell.locator('#reload').click();await expect.poll(()=>remote(a.url)).toBe('NEW_CONTENT_A');
    const window = await app.browserWindow(win);
    try {
      await window.evaluate(window=>window.setContentSize(740,610));
      await win.evaluate(()=>cognix.desktop.update({theme:'dark',fontSize:'extra-large'}));
      await expect.poll(()=>window.evaluate(window=>window.webContents.getZoomFactor())).toBe(1.3);
      await oldQuote(true);
      await report();
      await expect.poll(()=>win.locator('.research-columns').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
      await win.locator('.research-jump').press('Enter');
      await expect(win.locator('.research-evidence')).toBeFocused();
      await expect(win.locator('.research-report-sources')).toBeInViewport();
      await shot('research-narrow-130');
      await win.locator('#closeModal').click();
      await win.evaluate(()=>cognix.desktop.update({theme:'light',fontSize:'standard'}));
      await window.evaluate(window=>window.setContentSize(1220,800));
    } finally {await window.dispose();}

    await shell.locator('[data-panel="permissions"]').click();await shell.locator('#site-notifications').check();
    await shell.locator('#toolGrant').check();
    await expect.poll(async ()=>(await grants()).length).toBe(1);
    const [tab]=await grants();
    const pair=(args,text,gate)=>gateway.enqueue({type:'browser',args,gate},{type:'answer',text});
    const toolResult=()=>JSON.stringify(gateway.calls.at(-1).input.filter(item=>item.type==='function_call_output').at(-1)?.output);
    await options('off',tab.tabId);pair({tabId:tab.tabId,origin:a.origin,findText:'NEW_CONTENT_A'},'READ_ALLOWED');
    await send('Read the selected page.');assert.equal((await completed('READ_ALLOWED')).sessionId,first.sessionId);
    assert.ok(toolResult().includes('NEW_CONTENT_A'));
    assert.match(toolResult(),/matches/);
    await options('off',tab.tabId);pair({tabId:tab.tabId,origin:b.origin},'WRONG_ORIGIN');
    await send('Check the origin boundary.');await completed('WRONG_ORIGIN');
    assert.ok(!toolResult().includes('SOURCE_B_PRIVATE') && !toolResult().includes('NEW_CONTENT_A'));
    assert.match(toolResult(),/撤销/);
    assert.ok(!gateway.calls.at(-1).tools.some(t=>t.type==='web_search'));
    await options('off',tab.tabId);
    const at=gateway.calls.length;pair({tabId:tab.tabId,origin:a.origin},'REVOKED',new Promise(r=>{release=r;}));
    await send('Check the live grant.');await expect.poll(()=>gateway.calls.length,wait).toBe(at+1);
    await shell.locator('#toolGrant').uncheck();await expect.poll(async ()=>(await grants()).length).toBe(0);
    release();assert.equal((await completed('REVOKED')).sessionId,first.sessionId);
    assert.ok(!toolResult().includes('NEW_CONTENT_A'));
    assert.match(toolResult(),/撤销/);
    await visit(b,'SOURCE_B_PRIVATE');await expect(shell.locator('#copy')).toBeEnabled();
    assert.equal(await remote(b.url,true),'SOURCE_B_PRIVATE');
    await shell.locator('#referenceSelection').click();await expect(win.locator('#attachments')).toContainText('SOURCE_B_PRIVATE');

    await options('search');
    gateway.enqueue({type:'fail'});await send('Retry this search after a provider refusal.');
    await expect.poll(async ()=>(await last())?.status,wait).toBe('error');
    await win.getByRole('button',{name:'重试回复',exact:true}).last().click();
    await expect(win.locator('#retryResearchMode')).toHaveValue('off');
    await win.locator('#retryResearchMode').selectOption('search');
    gateway.enqueue({type:'search',query:'retry B',url:b.url,text:'RETRY_OK'});
    await win.locator('#modal').getByRole('button',{name:'重试',exact:true}).click();
    const retried=await completed('RETRY_OK');assert.ok(retried.research.actions.some(x=>x.url===b.url));

    await close();await launch(profile);await oldQuote();
    await win.evaluate(chatId=>window.cognix.privacy.export({chatId}),chatId);
    const exported=await fs.readFile(backup,'utf8');
    assert.ok(exported.includes('OLD_QUOTE_A') && !exported.includes('private-cookie-canary') &&
      !exported.includes(tab.tabId) && !exported.includes(tab.grantId) && !exported.includes(gateway.apiKey));
    await app.evaluate(({dialog},file) => {dialog.showSaveDialog=async () => ({canceled:false,filePath:file});},fullBackup);
    await win.evaluate(()=>window.cognix.privacy.export({}));
    const all=await fs.readFile(fullBackup,'utf8');
    for (const privateValue of ['private-cookie-canary',tab.tabId,tab.grantId,gateway.apiKey,'browser-data.json'])
      assert.ok(!all.includes(privateValue));
    assert.equal(JSON.parse(all).kind,'full');assert.ok(!JSON.parse(all).settings.sites);
    await close();await launch(migrated);
    const imported=await win.evaluate(async () => {
      const preview=await window.cognix.privacy.previewImport();
      await window.cognix.privacy.restore({token:preview.token,conflicts:'copy'});
      return (await window.cognix.loadState()).chats.find(c=>c.messages.some(m=>m.research));
    });
    assert.ok(imported);chatId=imported.id;
    assert.deepEqual(await app.evaluate(({session})=>session.fromPartition('persist:cognix-browser').cookies.get({})),[]);
    await win.locator('#sessions').getByRole('button',{name:imported.title,exact:true}).click();
    await oldQuote();assert.deepEqual(await grants(),[]);
    await report();await win.locator('.research-report-sources button').first().click();
    await win.locator('#openLiveSource').click();await findShell();await expect.poll(()=>remote(a.url),wait).toBe('NEW_CONTENT_A');
    await expect(win.locator('#researchReport')).toBeVisible();
    await expect(win.locator('.research-report-sources button').first()).toBeFocused();
    await shell.locator('[data-panel="permissions"]').click();await expect(shell.locator('#site-notifications')).not.toBeChecked();
    assert.deepEqual(errors,[]);
    console.log('PASS: Windows Electron and bundled Codex, report and historical selection, actual read, wrong-origin and mid-turn revocation on the same native session, manual navigation after revocation, separate-profile migration and live sources.');
  } finally {
    release?.();await close();await Promise.all([a.close(),b.close(),gateway.close()]);
    if (path.dirname(directory)===tmp && path.basename(directory).startsWith('cognix-research-'))
      await fs.rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

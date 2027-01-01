'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const executable = process.env.COGNIX_REVIEW_EXE;
const output = path.join(root,'build','qa-installed-fonts',executable ? 'portable' : 'source');
const before = process.argv.includes('--before');
const phase = before ? 'before' : 'after';
const profiles = [];
const evidence = {};
const errors = [];
const network = new Set();
let app;

function track(page) {
  page.on('pageerror',error => errors.push(error.message));
  page.on('request',request => {
    if (/^https?:/.test(request.url())) network.add(request.url());
  });
}

async function native(page,callback,arg) {
  const win = await app.browserWindow(page);
  try {return await win.evaluate(callback,arg);}
  finally {await win.dispose();}
}

async function launch(profile,width,height) {
  app = await _electron.launch({executablePath:executable || path.join(root,'build','electron-45.6.0','electron.exe'),
    args:[...(executable ? [] : [root]),'--user-data-dir='+profile],cwd:profile,timeout:30000});
  const page = await app.firstWindow();
  track(page);
  await native(page,(win,size) => win.setContentSize(...size),[width,height]);
  await expect(page.locator('#layout')).not.toHaveAttribute('inert','');
  await expect(page.locator('#toggleSidebarTools')).toHaveAttribute('aria-expanded','false');
  return page;
}

async function screenshot(page,name) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await native(page,async (win,filename) => {
    const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
    if (image.isEmpty()) throw new Error('Empty capture: '+filename);
    await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
  },path.join(output,phase+'-'+name+'.png'));
}

async function renderedFonts(page,selectors) {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const {root:{nodeId}} = await session.send('DOM.getDocument');
    const pairs = [];
    for (const [key,selector] of Object.entries(selectors)) {
      const {nodeId:target} = await session.send('DOM.querySelector',{nodeId,selector});
      assert.ok(target,selector);
      const {fonts} = await session.send('CSS.getPlatformFontsForNode',{nodeId:target});
      assert.ok(fonts.some(font => font.glyphCount > 0),selector);
      pairs.push([key,fonts]);
    }
    return Object.fromEntries(pairs);
  } finally {await session.detach();}
}

const homeSelectors = {heading:'#welcome h1',sidebar:'#newChat span',history:'#historyHeading'};

async function captureHome(page,mode) {
  if (mode === 'narrow-dark-en') await page.locator('#toggleSidebar').click();
  await screenshot(page,mode+'-home');
  evidence[mode+'-home'] = await renderedFonts(page,homeSelectors);
  if (mode === 'narrow-dark-en') await page.locator('#sidebarShade').click({position:{x:260,y:45}});
}

async function openSettings(page) {
  await page.keyboard.press('Control+,');
  await expect(page.locator('#pref-theme')).toBeFocused();
  if (!before) await page.locator('#preference-category-input').click();
}

const families = {
  modern:{zh:/^(Noto Sans SC|Microsoft YaHei( UI)?)$/,en:/^Segoe UI( Variable| Semibold)?$/},
  classic:{zh:/^Microsoft YaHei( UI)?$/,en:/^Segoe UI( Semibold)?$/},
  serif:{zh:/^(Noto Serif SC|SimSun( ExtB)?)$/,en:/^Georgia$/},
  custom:{zh:/^(Noto Sans SC|Microsoft YaHei( UI)?)$/,en:/^Arial$/},
};
const uses = (fonts,pattern) => assert.ok(fonts.some(font=>pattern.test(font.familyName) && !font.isCustomFont),
  'Expected '+pattern+' in '+JSON.stringify(fonts));
const fontSelector = '#pref-fontPreset';

async function selectLocalFont(page) {
  const family = page.locator('#pref-fontFamily');
  await expect(family).toBeHidden();
  await page.locator(fontSelector).selectOption('custom');
  await expect(family).toBeEnabled();
  assert.ok(await family.locator('option').count() > 5);
  await family.selectOption('Arial');
  await expect(page.locator('html')).toHaveCSS('--installed-font','"Arial"');
  await expect(family).toHaveValue('Arial');
}

async function checkPreset(page,mode,preset) {
  await expect(page.locator('html')).toHaveAttribute('data-font-preset',preset);
  await expect(page.locator(fontSelector)).toHaveValue(preset);
  const preview = page.locator('.preference-font-preview');
  await expect(preview).toBeVisible();
  assert.equal(await page.locator('.preference-content').evaluate(el=>el.scrollWidth <= el.clientWidth + 1),true);
  const fonts = await renderedFonts(page,{
    chineseTitle:'.preference-font-sample-title [lang="zh-CN"]',
    englishTitle:'.preference-font-sample-title [lang="en"]',
    chineseText:'.preference-font-sample-text [lang="zh-CN"]',
    englishText:'.preference-font-sample-text [lang="en"]',
  });
  for (const key of ['chineseTitle','chineseText']) uses(fonts[key],families[preset].zh);
  for (const key of ['englishTitle','englishText']) uses(fonts[key],families[preset].en);
  evidence[mode+'-'+preset+'-preview'] = fonts;
}

async function verifyWide(page,mode) {
  const rootFonts = evidence[mode+'-home'];
  uses(rootFonts.heading,families.modern.zh);
  uses(rootFonts.sidebar,families.modern.zh);
  uses(rootFonts.history,families.modern.zh);
  assert.equal(await page.locator('#welcome h1').evaluate(node=>getComputedStyle(node).letterSpacing),'normal');
  assert.deepEqual(await page.evaluate(()=>['#welcome h1','#newChat','#historyHeading'].map(selector =>
    Number(getComputedStyle(document.querySelector(selector)).fontWeight))),[500,500,400]);

  const pendingPeer = app.waitForEvent('window');
  await page.evaluate(()=>window.cognix.desktop.action({type:'window'}));
  const peer = await pendingPeer;
  track(peer);
  await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window');
  await openSettings(peer);
  const peerPreset = peer.locator(fontSelector);
  await peerPreset.focus();
  const pendingBrowser = app.waitForEvent('window');
  await require('./sidebar-actions-fixture.cjs').openBrowser(page);
  const browser = await pendingBrowser;
  track(browser);
  await expect(browser.locator('#newPage h1')).toHaveText('新标签页');

  await openSettings(page);
  await expect(page.getByRole('heading',{name:'字体设置',exact:true})).toBeVisible();
  const select = page.getByLabel('界面字体方案',{exact:true});
  await expect(select).toHaveValue('modern');
  await checkPreset(page,mode,'modern');
  await screenshot(page,mode+'-settings');
  for (const preset of ['classic','serif','modern']) {
    await select.selectOption(preset);
    await checkPreset(page,mode,preset);
    await expect(peer.locator('html')).toHaveAttribute('data-font-preset',preset);
    await expect(peerPreset).toHaveValue(preset);
    await expect(peerPreset).toBeFocused();
    await expect(browser.locator('html')).toHaveAttribute('data-font-preset',preset);
    const browserFonts = await renderedFonts(browser,{zh:'#newPage h1',en:'#brand span'});
    uses(browserFonts.zh,families[preset].zh);
    uses(browserFonts.en,families[preset].en);
    evidence['browser-'+preset] = browserFonts;
    if (preset !== 'modern') await screenshot(page,mode+'-settings-'+preset);
  }
  await selectLocalFont(page);
  await checkPreset(page,mode,'custom');
  await expect(peer.locator('#pref-fontFamily')).toHaveValue('Arial');
  await expect(browser.locator('html')).toHaveAttribute('data-font-preset','custom');
  await expect(browser.locator('html')).toHaveCSS('--installed-font','"Arial"');
  const browserFonts = await renderedFonts(browser,{zh:'#newPage h1',en:'#brand span'});
  uses(browserFonts.zh,families.custom.zh);
  uses(browserFonts.en,families.custom.en);
  evidence['browser-custom'] = browserFonts;
  await expect(page.locator('#pref-fontSize').locator('option:checked')).toHaveText('10.5 磅');
  await screenshot(page,mode+'-settings-custom');
}

async function verifyNarrow(page,mode) {
  const home = evidence[mode+'-home'];
  uses(home.heading,families.modern.en);
  uses(home.sidebar,families.modern.en);
  uses(home.history,families.modern.en);
  await expect(page.locator('html')).toHaveAttribute('lang','en');
  await expect(page.getByRole('heading',{name:'Font settings',exact:true})).toBeVisible();
  const select = page.getByLabel('Interface font preset',{exact:true});
  await checkPreset(page,mode,'modern');
  await expect.poll(() => native(page,win=>win.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
  await expect(select).toBeInViewport();
  await screenshot(page,mode+'-settings');
  await select.selectOption('serif');
  await checkPreset(page,mode,'serif');
  await screenshot(page,mode+'-settings-serif');
  await page.locator('#preference-category-appearance').click();
  await page.getByLabel('Contrast',{exact:true}).selectOption('high');
  await expect(page.locator('html')).toHaveAttribute('data-high-contrast','true');
  await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
  await expect(page.locator('.settings-feedback')).toHaveText('Desktop settings saved.');
  await page.locator('#preference-category-input').click();
  await expect(page.getByLabel('Interface text size',{exact:true})).toHaveValue('13.5');
  await select.focus();
  await expect(select).toBeInViewport();
  const preview = page.locator('.preference-font-preview');
  await preview.scrollIntoViewIfNeeded();
  await expect(preview).toBeInViewport({ratio:.99});
  await screenshot(page,mode+'-settings-serif-high-contrast');
  await selectLocalFont(page);
  const size = page.getByLabel('Interface text size',{exact:true});
  await expect(size.locator('option').first()).toHaveText('8 pt');
  await expect(size.locator('option').last()).toHaveText('18 pt');
  await size.selectOption('14.5');
  await expect(page.locator('html')).toHaveAttribute('data-font-size','14.5');
  await expect(size.locator('option:checked')).toHaveText('14.5 pt');
  await expect.poll(() => native(page,win=>win.webContents.getZoomFactor())).toBeCloseTo(14.5/10.5,5);
  await checkPreset(page,mode,'custom');
  await preview.scrollIntoViewIfNeeded();
  await screenshot(page,mode+'-settings-custom');
}

async function verifyRestart(profile) {
  const project = path.join(profile,'workspace-fixture');
  await fs.mkdir(project);
  await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([project]));
  const chat = {id:'font-check',title:'字体 Font check',cwd:project,harness:'codex',headId:'reply',draft:'',messages:[
    {id:'question',role:'user',parentId:null,text:'字体验证 Font check'},
    {id:'reply',role:'assistant',parentId:'question',status:'done',harness:'codex',
      text:'阅读文字 Reading text\n\n```text\nconst fixedWidth = 123;\n```'},
  ]};
  await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:chat.id,chats:[chat]}));
  const page = await launch(profile,1240,800);
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-font-preset','custom');
  await expect(html).toHaveAttribute('data-font-size','14.5');
  await expect(html).toHaveAttribute('data-color-theme','dark');
  await expect(html).toHaveAttribute('data-high-contrast','true');
  await expect(html).toHaveAttribute('lang','en');
  await expect.poll(() => native(page,win=>win.webContents.getZoomFactor())).toBeCloseTo(14.5/10.5,5);
  await openSettings(page);
  await expect(page.locator('#pref-fontFamily')).toHaveValue('Arial');
  await checkPreset(page,'restarted','custom');
  await page.locator('#closeModal').click();
  const fonts = await renderedFonts(page,{text:'.message.assistant .cx-md p',code:'.message.assistant .cx-md pre code'});
  uses(fonts.text,families.custom.zh);
  uses(fonts.text,families.custom.en);
  uses(fonts.code,/^Consolas$/);
  evidence['restarted-chat'] = fonts;
  await screenshot(page,'restarted-english-chat-with-code');
  await page.locator('#openWorkbench').click();
  await page.locator('#workbenchAdd').click();await page.locator('#wbTool-terminal').click();
  await page.locator('[data-wt="shell"]').selectOption('cmd');
  await page.locator('[data-wt="start"]').click();
  const terminal = page.locator('.wt-screen .xterm-rows');
  await expect(terminal).toContainText(/Microsoft Windows/);
  assert.match(await terminal.evaluate(node=>getComputedStyle(node).fontFamily),/Consolas.*monospace/);
  await screenshot(page,'restarted-english-terminal');
  await close();
}

async function profileFor(options) {
  const profile = await fs.mkdtemp(path.join(output,'profile-'));
  profiles.push(profile);
  await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
    firstConnectionConfigured:true,hotkey:'',tray:false,pet:false,notifications:false,windowsIntegration:false,
    motion:'reduced',...options,
  }));
  return profile;
}

async function close() {
  await app.close();
  app = null;
}

async function run() {
  assert.equal(process.platform,'win32');
  await fs.mkdir(output,{recursive:true});
  try {
    for (const [mode,width,height,options] of [
      ['wide-light-zh',1240,800,{theme:'light',fontSize:'standard',language:'zh-CN'}],
      ['narrow-dark-en',750,590,{theme:'dark',fontSize:'extra-large',language:'en'}],
    ]) {
      const narrow = mode === 'narrow-dark-en';
      const profile = await profileFor(!before && narrow ? {...options,fontPreset:'unknown'} : options);
      const page = await launch(profile,width,height);
      await captureHome(page,mode);
      if (before || narrow) await openSettings(page);
      if (before) await screenshot(page,mode+'-settings');
      else if (narrow) await verifyNarrow(page,mode);
      else await verifyWide(page,mode);
      await close();
      if (!before && narrow) await verifyRestart(profile);
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual([...network],[]);
    await fs.writeFile(path.join(output,phase+'-platform-fonts.json'),JSON.stringify(evidence,null,2)+'\n');
    console.log(before ? 'PASS before Windows Electron captures and CDP platform fonts.' :
      'PASS installed font selection, bilingual platform glyphs and fallback, numeric point sizes and migration, live preview and window synchronization, persistence, Markdown code and Windows terminal.');
  } finally {
    await app?.close();
    const base = await fs.realpath(output);
    for (const profile of profiles) {
      const directory = await fs.realpath(profile);
      if (path.dirname(directory) === base && path.basename(directory).startsWith('profile-'))
        await fs.rm(directory,{recursive:true,force:true,maxRetries:6,retryDelay:200});
    }
  }
}

run().catch(error => {console.error(error);process.exitCode=1;});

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
const development = process.env.COGNIX_TEST_ELECTRON_EXE;
const mac = process.platform === 'darwin';
const runtime = mac ? 'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';
const output = path.join(root,'build','qa-brand',executable ? 'portable' : 'source');

async function imageLoads(locator,pathname) {
  await expect(locator).toHaveCSS('background-image',new RegExp('/brand/'+pathname.replaceAll('.','\\.')+'"?\\)$'));
  await locator.evaluate(async node => {
    const img = new Image();
    img.src = getComputedStyle(node).backgroundImage.slice(5,-2);
    await img.decode();
    if (!img.naturalWidth) throw new Error('Brand image failed to load');
  });
}

async function capture(app,page,filename) {
  const native = await app.browserWindow(page);
  try {
    await native.evaluate(async (win,file) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty brand screenshot');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(output,filename));
  } finally {await native.dispose();}
}

async function verify() {
  await fs.mkdir(output,{recursive:true});
  const profile = await fs.mkdtemp(path.join(output,'profile-'));
  let app;
  const errors = [];
  const watch = page => page.on('pageerror',error => errors.push(error.message));
  const launch = async () => {
    app = await _electron.launch({executablePath:executable || development || path.join(root,'build',runtime),
      args:[...(executable ? [] : [root]),'--user-data-dir='+profile],timeout:45000,
      env:{...process.env,CODEX_HOME:path.join(profile,'cli')}});
    const page = await app.firstWindow();
    watch(page);
    await expect(page.locator('#startup')).toBeHidden({timeout:30000});
    return page;
  };
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      firstConnectionConfigured:true,theme:'light',language:'zh-CN',hotkey:'',tray:true,pet:false,notifications:false,motion:'reduced',
    }));
    const page = await launch();
    const headerMark = target => target.locator('#workspaceHeader .brand-art-mark');
    await expect(page.locator('html')).toHaveAttribute('data-brand-preset','01');
    await imageLoads(headerMark(page),'01/mark-light.svg');
    await expect(headerMark(page)).toHaveCSS('width','18px');
    await expect(page.locator('#layout .brand-art-lockup,#welcome .brand-art-mark')).toHaveCount(0);
    await capture(app,page,'quiet-home.png');
    const peerOpening = app.waitForEvent('window');
    await page.evaluate(() => window.cognix.desktop.action({type:'window'}));
    const peer = await peerOpening;
    watch(peer);
    await expect(peer.locator('#startup')).toBeHidden();
    const browserOpening = app.waitForEvent('window');
    await require('./sidebar-actions-fixture.cjs').openBrowser(page);
    const browser = await browserOpening;
    watch(browser);
    await expect(browser.locator('#newPage h1')).toHaveText('新标签页');
    const status = await app.evaluate(({BrowserWindow,Tray,app,nativeImage}) => {
      globalThis.brandChanges = [];
      const mac = process.platform === 'darwin';
      const methods = mac ? [[app.dock,'setIcon']] : [[BrowserWindow.prototype,'setIcon'],[BrowserWindow.prototype,'setAppDetails']];
      for (const [prototype,method] of [...methods,[Tray.prototype,'setImage']]) {
        const update = prototype[method];
        prototype[method] = function (icon) {
          const result = update.call(this,icon);
          globalThis.brandChanges.push({method,icon});
          return result;
        };
      }
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
      const {brandPresets,brandIcon} = load('./desktop/brand.cjs');
      for (const id of brandPresets) for (const dark of [false,true]) {
        const image = nativeImage.createFromPath(brandIcon(id,dark,'darwin'));
        const rgba = image.toBitmap({scaleFactor:1});
        const alpha = (x,y)=>rgba[(1024*y+x)*4+3];
        if (image.getSize().width!==1024 || alpha(512,96) || alpha(512,927) || alpha(96,512) || alpha(927,512) ||
            !alpha(512,111) || !alpha(512,912) || !alpha(111,512) || !alpha(912,512))
          throw new Error('Unexpected Dock icon bounds for '+id);
      }
      if (mac) {
        const image = load('./desktop/brand.cjs').menuBarImage(nativeImage);
        return {size:image.getSize(),scales:image.getScaleFactors().sort(),template:image.isTemplateImage()};
      }
      return null;
    });
    if (mac) assert.deepEqual(status,{size:{width:16,height:16},scales:[1,2],template:true});
    await page.bringToFront();
    await page.locator('#desktopSettings').click();
    const select = page.getByLabel('品牌标识',{exact:true});
    const icons = page.locator('#pref-iconTheme');
    const preview = page.locator('.preference-brand-preview');
    await expect(icons).toHaveValue('app');
    await expect(icons.locator('option')).toHaveCount(4);
    await expect(select).toHaveValue('01');
    await expect(select.locator('option')).toHaveCount(4);
    await capture(app,page,'01-titanium-light.png');
    for (const theme of ['dark','light']) {
      await page.locator('#pref-theme').selectOption(theme);
      await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
      for (const id of ['00','01','02','03']) {
        await select.selectOption(id);
        const mark = `mark-${theme}.svg`;
        const icon = `app-icon-${theme}.svg`;
        await imageLoads(preview.locator('.brand-art-lockup'),`${id}/lockup-${theme}.svg`);
        await imageLoads(preview.locator('.brand-art-icon'),`${id}/${icon}`);
        await imageLoads(headerMark(peer),`${id}/${mark}`);
        await imageLoads(browser.locator('#brand .brand-art-mark'),`${id}/${mark}`);
        if (id === '02' && theme === 'dark') await capture(app,page,'02-mono-dark.png');
      }
    }
    const changes = await app.evaluate(() => globalThis.brandChanges);
    for (const id of ['00','01','02','03']) for (const theme of ['light','dark']) {
      const file = '/brand/'+id+'/app-icon-'+theme+(mac?'.png':'.ico');
      for (const method of mac ? ['setIcon'] : ['setIcon','setImage','setAppDetails'])
        assert.ok(changes.some(item => item.method===method && (item.icon.appIconPath||item.icon).replaceAll('\\','/').endsWith(file)),method+file);
    }
    if (mac) assert.ok(!changes.some(item=>item.method==='setImage'));
    else {
      const details = changes.find(item => item.method === 'setAppDetails')?.icon;
      assert.equal(details?.appId,'CogniX.Workspace');
      assert.equal(details?.relaunchDisplayName,'CogniX');
      assert.ok(details.relaunchCommand.includes('--user-data-dir='+profile));
    }
    for (const policy of ['dark','light','system','dark']) {
      await icons.selectOption(policy);
      await expect(preview).toHaveAttribute('data-icon-theme',policy==='system' ? /^(light|dark)$/ : policy);
      const mode = policy==='system' ? await app.evaluate(({nativeTheme,systemPreferences}) =>
        (process.platform==='darwin' ? systemPreferences.getUserDefault('AppleInterfaceStyle','string')==='Dark'
          : nativeTheme.shouldUseDarkColorsForSystemIntegratedUI) ? 'dark' : 'light') : policy;
      await imageLoads(preview.locator('.brand-art-icon'),'03/app-icon-'+mode+'.svg');
      if (policy==='system') {
        for (const theme of ['dark','light']) {
          await page.locator('#pref-theme').selectOption(theme);
          await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
          await imageLoads(preview.locator('.brand-art-icon'),'03/app-icon-'+mode+'.svg');
        }
      }
      await imageLoads(headerMark(peer),'03/mark-light.svg');
      await imageLoads(browser.locator('#brand .brand-art-mark'),'03/mark-light.svg');
      const latest = await app.evaluate(()=>globalThis.brandChanges);
      for (const method of mac ? ['setIcon'] : ['setIcon','setImage']) {
        const last = latest.findLast(item=>item.method===method);
        assert.ok(last.icon.endsWith('app-icon-'+mode+(mac?'.png':'.ico')));
      }
    }
    await preview.evaluate(node=>node.scrollIntoView({block:'center',behavior:'instant'}));
    await expect(preview).toBeInViewport();
    if (!mac) await app.evaluate(async ({shell,app},profile)=>{
      const fs = process.getBuiltinModule('node:fs/promises'), path = process.getBuiltinModule('node:path');
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
      const {WindowsEntries} = load('./desktop/windows-entries.cjs');
      const {brandIcon,appId} = load('./desktop/brand.cjs');
      const programs = path.join(profile,'Programs'), desktop = path.join(profile,'Desktop');
      const entries = new WindowsEntries({shell,executable:process.execPath,dataDirectory:profile,programs});
      const links = [entries.shortcut,path.join(programs,'CogniX','CogniX.lnk'),path.join(desktop,'CogniX.lnk')];
      for (const filename of links) {
        await fs.mkdir(path.dirname(filename),{recursive:true});
        if (!shell.writeShortcutLink(filename,'create',filename===entries.shortcut ? entries.options : {
          target:process.execPath,cwd:path.dirname(process.execPath),appUserModelId:appId,args:'--cognix-start',
        })) throw new Error('Failed to create test shortcut');
      }
      for (const icon of [brandIcon('00',false),brandIcon('03',true)]) {
        await entries.syncIcons(icon,{desktop,integrated:true});
        for (const filename of links) {
          const link = shell.readShortcutLink(filename);
          if (link.icon!==icon || link.appUserModelId!==appId || link.args!=='--cognix-start' || link.target!==process.execPath)
            throw new Error('Unexpected shortcut after icon update '+JSON.stringify(link));
        }
      }
    },profile);
    await capture(app,page,'03-light-with-dark-icon.png');
    await app.close();app = null;
    const restarted = await launch();
    await imageLoads(headerMark(restarted),'03/mark-light.svg');
    await restarted.locator('#desktopSettings').click();
    await expect(restarted.getByLabel('品牌标识',{exact:true})).toHaveValue('03');
    await expect(restarted.locator('#pref-iconTheme')).toHaveValue('dark');
    await imageLoads(restarted.locator('.preference-brand-preview .brand-art-icon'),'03/app-icon-dark.svg');
    assert.deepEqual(errors,[]);
    console.log('PASS: four brands, four icon policies, live window, browser, '+(mac?'Dock and menu bar template':'taskbar and tray')+', restart persistence.');
  } finally {
    await app?.close();
    const verified = await fs.realpath(profile);
    if (path.dirname(verified) === await fs.realpath(output) && path.basename(verified).startsWith('profile-'))
      await fs.rm(verified,{force:true,recursive:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

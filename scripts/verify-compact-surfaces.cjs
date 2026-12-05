'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const screenshotDir = path.join(root,'build','visual-v20');
const kind = (page,value) => expect(page.locator('html')).toHaveAttribute('data-window-kind',value);
const act = (page,type,chatId) => page.evaluate(action => window.cognix.desktop.action(action),{type,chatId});

async function native(app,page,fn,args) {
  const window = await app.browserWindow(page);
  try {return await window.evaluate(fn,args);}
  finally {await window.dispose();}
}

async function capture(app,page,name) {
  if (!process.argv.includes('--visual')) return;
  await fs.mkdir(screenshotDir,{recursive:true});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await native(app,page,async (win,filename) => {
    const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
    if (image.isEmpty()) throw new Error('Empty capture: '+filename);
    await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
  },path.join(screenshotDir,name+'.png'));
}

async function verify() {
  assert.equal(process.platform,'win32');
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-compact-v20-'));
  let app, release;
  const gate = new Promise(resolve => {release = resolve;});
  const gateway = await startProviderFixture('openai-responses','v1',gate,'这是在本机验收端点完成的回复。');
  const draft = '小窗草稿：整理下一次检查的要点。';
  const question = '请先列三个检查项目。';
  try {
    const codex = path.join(profile,'codex-home');
    await fs.mkdir(codex);
    await fs.writeFile(path.join(codex,'config.toml'),[
      'model = "'+gateway.model+'"','model_provider = "v20fixture"','[model_providers.v20fixture]',
      'name = "Local V20 fixture"','base_url = "'+gateway.baseUrl+'"','env_key = "COGNIX_FIXTURE_TOKEN"','wire_api = "responses"','',
    ].join('\n'));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      hotkey:'',tray:false,notifications:true,theme:'light',language:'zh-CN',pet:false,
      windowsIntegration:false,firstConnectionConfigured:true,
    }));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:40000,
      env:{...process.env,CODEX_HOME:codex,COGNIX_FIXTURE_TOKEN:gateway.apiKey}});
    const main = await app.firstWindow();
    await kind(main,'main');
    const errors = [];
    main.on('pageerror',error => errors.push(error.message));
    // Construct the real native menus. Capture the balloon payload and relay
    // its click signal without sending a notification into the user's desktop.
    await app.evaluate(({Tray,Menu}) => {
      globalThis.v20 = {};
      const set = Tray.prototype.setContextMenu, create = Menu.buildFromTemplate;
      Menu.buildFromTemplate = function (items) {
        const menu = create.call(this,items);
        if (items.some(item => item.label === '收起桌面伙伴')) {
          globalThis.v20.petMenu = menu;
          menu.popup = () => {globalThis.v20.petOpenedMenu = true;};
        }
        return menu;
      };
      Tray.prototype.setContextMenu = function (menu) {
        Object.assign(globalThis.v20,{tray:this,menu});
        return set.call(this,menu);
      };
      Tray.prototype.displayBalloon = function (balloon) {globalThis.v20.balloon = balloon;};
    });
    await main.evaluate(() => window.cognix.desktop.update({tray:true}));
    const trayOptions = await app.evaluate(() => globalThis.v20.menu.items.filter(item => item.type !== 'separator').map(item => item.label));
    assert.deepEqual(trayOptions,['快速聊天','新建快速对话','Mini 小窗','打开主窗口','退出 CogniX']);
    const openingQuick = app.waitForEvent('window');
    await app.evaluate(() => globalThis.v20.tray.emit('click'));
    const quick = await openingQuick;
    quick.on('pageerror',error => errors.push(error.message));
    await kind(quick,'quick');
    await expect(quick.locator('#prompt')).toBeFocused();
    await quick.locator('#companionRecents').press('Enter');
    await expect(quick.getByRole('menuitem',{name:'暂无最近对话'})).toBeDisabled();
    await quick.keyboard.press('Escape');
    await expect(quick.locator('#companionRecents')).toBeFocused();
    await quick.locator('#prompt').fill(draft);
    await capture(app,quick,'quick-light');

    await act(main,'main');
    await main.locator('#prompt').fill('主窗的另一份草稿。');
    await act(main,'quick');
    await expect(quick.locator('#prompt')).toHaveValue(draft);
    await expect(quick.locator('#prompt')).toBeFocused();
    await quick.locator('#companionRecents').click();
    await expect(quick.getByRole('menuitem',{name:'草稿 · '+draft})).toBeVisible();
    await expect(quick.getByRole('menuitem',{name:'草稿 · 主窗的另一份草稿。'})).toBeVisible();
    await capture(app,quick,'recent-chats');
    await quick.getByRole('menuitem',{name:'草稿 · 主窗的另一份草稿。'}).click();
    await expect(quick.locator('#prompt')).toHaveValue('主窗的另一份草稿。');
    await quick.locator('#companionRecents').click();
    await quick.getByRole('menuitem',{name:'草稿 · '+draft}).click();
    await expect(quick.locator('#prompt')).toHaveValue(draft);
    await quick.locator('#companionRecents').click();
    await quick.getByRole('menuitem',{name:'新建快速对话'}).click();
    await expect(quick.locator('#prompt')).toHaveValue('');
    await app.evaluate(() => {
      const item = globalThis.v20.menu.items.find(item => item.label === 'Mini 小窗');
      item.click();
    });
    await kind(quick,'mini');
    assert.equal(await native(app,quick,win => win.isAlwaysOnTop()),true);
    await quick.locator('#companionDock').press('Enter');
    const leftDock = quick.getByRole('menuitem',{name:'停靠左侧'});
    await expect(leftDock).toBeFocused();
    const outline = await leftDock.evaluate(node => {
      const style = getComputedStyle(node);
      return {style:style.outlineStyle,width:parseFloat(style.outlineWidth)};
    });
    assert.equal(outline.style,'solid');
    assert.ok(outline.width > 0);
    await capture(app,quick,'dock-menu');
    await quick.getByRole('menuitem',{name:'停靠右侧'}).press('Enter');
    await expect(quick.locator('#companionDock')).toHaveAttribute('data-side','right');

    async function position() {return native(app,quick,win => win.getBounds());}
    const area = await app.evaluate(({screen},bounds) => screen.getDisplayMatching(bounds).workArea,await position());
    const rightGap = async () => {
      const b = await position();
      return area.x+area.width-b.x-b.width;
    };
    // Windows rounds both the left origin and the width across differing DPI.
    await expect.poll(async () => Math.abs(await rightGap()-10)).toBeLessThanOrEqual(2);
    // Windows does not emit the interactive end-of-drag event for setPosition.
    const move = (x,y) => native(app,quick,(win,point) => {
      win.setPosition(point.x,point.y); win.emit('moved');
    },{x,y});
    const y = (await position()).y;
    await move(area.x+20,y);
    await expect(quick.locator('#companionDock')).toHaveAttribute('data-side','left');
    await expect.poll(async () => Math.abs((await position()).x-area.x-10)).toBeLessThanOrEqual(1);
    await move(area.x+100,y);
    await expect(quick.locator('#companionDock')).toHaveAttribute('data-side','');
    await quick.locator('#companionDock').click();
    await quick.getByRole('menuitem',{name:'停靠右侧'}).click();
    await quick.locator('#companionMode').click();
    await kind(quick,'quick');
    await expect.poll(async () => Math.abs(await rightGap()-10)).toBeLessThanOrEqual(2);

    await quick.locator('#prompt').fill(question);
    await quick.locator('#send').click();
    await expect.poll(() => gateway.requests.length,{timeout:35000}).toBe(1);
    await act(quick,'hide');
    await expect.poll(() => native(app,quick,win => win.isVisible())).toBe(false);
    await act(main,'main');
    release();
    await expect.poll(() => app.evaluate(() => globalThis.v20.balloon?.content || ''),{timeout:30000}).toContain(question);
    const balloon = await app.evaluate(() => globalThis.v20.balloon);
    assert.match(balloon.title,/完成/);
    assert.match(balloon.content,/打开对话/);
    await app.evaluate(() => globalThis.v20.tray.emit('balloon-click'));
    await expect(main.locator('#messages')).toContainText('这是在本机验收端点完成的回复。');
    await expect(main.locator('#prompt')).toBeFocused();
    await capture(app,main,'notification-destination');

    await act(main,'quick');
    await quick.locator('#prompt').fill(draft);
    await main.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large',motion:'reduced'}));
    await expect(quick.locator('html')).toHaveAttribute('data-color-theme','dark');
    await quick.locator('#companionMode').click();
    await kind(quick,'mini');
    await native(app,quick,win => win.setContentSize(378,310));
    await expect.poll(() => quick.evaluate(() => innerWidth)).toBeLessThan(310);
    for (const id of ['companionRecents','companionDock','openInMain','companionMode','prompt','send']) {
      const fits = await quick.locator('#'+id).evaluate(el => {
        const b = el.getBoundingClientRect();
        return b.width>0 && b.height>0 && b.top>=0 && b.left>=0 && b.right<=innerWidth+1 && b.bottom<=innerHeight+1;
      });
      assert.ok(fits,id+' overflows the zoomed Mini');
    }
    await capture(app,quick,'mini-dark-docked');
    await quick.locator('#openInMain').press('Enter');
    await expect(main.locator('#prompt')).toHaveValue(draft);
    await expect(main.locator('#messages')).toContainText(question);
    await expect(main.locator('#prompt')).toBeFocused();

    const openingPet = app.waitForEvent('window');
    await main.evaluate(() => window.cognix.desktop.update({pet:true,contrast:'high'}));
    const pet = await openingPet;
    await expect(pet.locator('html')).toHaveAttribute('data-theme','dark');
    await expect(pet.locator('html')).toHaveAttribute('data-contrast','high');
    const petAction = pet.getByRole('button',{name:'打开快速聊天'});
    await petAction.press('Shift+F10');
    await expect.poll(() => app.evaluate(() => globalThis.v20.petOpenedMenu)).toBeTruthy();
    assert.equal(await pet.locator('.face i').first().evaluate(node => getComputedStyle(node).animationName),'none');
    await capture(app,pet,'companion-high-contrast');
    await petAction.press('Enter');
    await kind(quick,'quick');
    await expect.poll(() => native(app,quick,win => win.isVisible())).toBe(true);
    await expect(quick.locator('#prompt')).toHaveValue(draft);
    assert.deepEqual(errors,[]);
    console.log('PASS: tray routes, recent chats and keyboard return, defocus and draft, native edge docking and mode, background completion and balloon click landing, main handoff, 130% Mini and floating companion.');
  } finally {
    release();
    if (app) await app.close().catch(()=>{});
    await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-compact-v20-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:6,retryDelay:100});
  }
}
verify().catch(error => {console.error(error);process.exitCode = 1;});

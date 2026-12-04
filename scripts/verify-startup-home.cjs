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
const output = path.join(root,'build','visual-v04');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-home-'));
  let finishReply;
  const gate = new Promise(resolve => { finishReply = resolve; });
  const fixture = await startProviderFixture('openai-responses','v1',gate,'首轮回复：先确认目标，再安排下一步。');
  let app, native, releaseStartup;
  try {
    const cli = path.join(profile,'cli');
    const workspace = path.join(profile,'sample-workspace');
    await fs.mkdir(cli);
    await fs.mkdir(workspace);
    await fs.writeFile(path.join(cli,'config.toml'),[
      'model = "'+fixture.model+'"', 'model_provider = "fixture"',
      '[model_providers.fixture]','name = "V04 fixture"','base_url = "'+fixture.baseUrl+'"',
      'env_key = "COGNIX_FIXTURE_TOKEN"','wire_api = "responses"','',
    ].join('\n'));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      theme:'light', language:'zh-CN', tray:false, pet:false, notifications:false, hotkey:'',
    }));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({
      executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],
      env:{...process.env,CODEX_HOME:cli,COGNIX_FIXTURE_TOKEN:fixture.apiKey},timeout:45000,
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    native = await app.browserWindow(page);
    const resize = (w,h) => native.evaluate((win,size) => win.setContentSize(...size),[w,h]);
    async function shot(name) {
      if (!process.argv.includes('--screenshots')) return;
      await fs.mkdir(output,{recursive:true});
      await native.evaluate(async (win,filename) => {
        const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Electron returned an empty capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
      },path.join(output,name+'.png'));
    }
    const heading = page.locator('#welcome h1');
    const prompt = page.locator('#prompt');
    const send = page.locator('#send');
    const selectScene = async scene => {
      const button = page.locator('#sceneNav [data-scene='+scene+']');
      await button.focus();
      await page.keyboard.press('Enter');
    };
    await expect(page.locator('#layout')).not.toHaveAttribute('inert');
    await resize(1240,820);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1240);
    // Hold only the local boot script on reload so the real Electron view stays in
    // its waiting state long enough to check the visible status and keyboard inertness.
    const startupGate = new Promise(resolve => { releaseStartup = resolve; });
    await page.route('**/app.js',async route => { await startupGate; await route.continue(); });
    const reloaded = page.reload({waitUntil:'domcontentloaded'});
    await expect(page.locator('#startupStatus')).toBeVisible();
    await expect(page.locator('#startupStatus')).toHaveText('正在打开本地工作台…');
    assert.equal(await native.evaluate(win => win.isVisible()),true);
    await expect(page.locator('#layout')).toHaveAttribute('inert','');
    await prompt.focus();
    await expect(prompt).not.toBeFocused();
    await page.emulateMedia({reducedMotion:'reduce'});
    const animation = await page.locator('.startup-content').evaluate(el => getComputedStyle(el,'::after').animationName);
    assert.equal(animation,'none');
    await shot('startup-wait');
    releaseStartup();
    await reloaded;
    await page.unroute('**/app.js');
    await expect(page.locator('#startup')).toBeHidden();
    await expect(heading).toHaveText('今天想做点什么？');
    await expect(page.locator('#homeSetup')).toBeVisible();
    await prompt.blur();
    await shot('first-use-light');

    await app.evaluate(({dialog},directory) => {
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[directory]});
    },workspace);
    await selectScene('work');
    await page.getByRole('button',{name:'新建项目',exact:true}).click();
    await page.getByLabel('项目名称',{exact:true}).fill('示例项目 · 交付计划');
    await page.getByRole('button',{name:'选择目录…',exact:true}).click();
    await page.getByRole('button',{name:'创建项目',exact:true}).click();
    await page.getByRole('button',{name:'进入项目对话',exact:true}).click();
    await expect(heading).toHaveText('接下来要推进什么？');
    await expect(page.locator('#welcomeContext')).toContainText('示例项目 · 交付计划');
    await expect(page.locator('#sceneNav [data-scene=work]')).toHaveAttribute('aria-pressed','true');
    await page.locator('#welcomeContext').press('Enter');
    await expect(page.locator('#projectsDialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#projectsDialog')).toBeHidden();
    await expect(page.locator('#welcomeContext')).toBeFocused();
    await prompt.blur();
    await shot('work-project');

    await prompt.fill('保留这段项目草稿。');
    const starter = page.getByRole('button',{name:'拆解项目里程碑',exact:true});
    await starter.focus();
    await page.keyboard.press('Enter');
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue(/^保留这段项目草稿。\n\n请按目标/);
    assert.equal(fixture.requests.length,0,'starter should only fill the draft');
    const before = await page.evaluate(() => ({id:selected().id,draft:selected().draft,cwd:selected().cwd}));
    await page.locator('#firstConnection').click();
    await expect(page.locator('#setupFinish')).toBeEnabled({timeout:30000});
    await page.locator('#setupFinish').click();
    await expect(page.locator('#modal')).toBeHidden();
    await expect(page.locator('#homeSetup')).toBeHidden();
    await expect(prompt).toBeFocused();
    assert.deepEqual(await page.evaluate(() => ({id:selected().id,draft:selected().draft,cwd:selected().cwd})),before);

    await selectScene('codex');
    await expect(heading).toHaveText('要处理哪个代码问题？');
    await expect(page.locator('#welcomeContext')).toContainText('sample-workspace');
    await expect(page.locator('#sceneNav [data-scene=codex]')).toHaveAttribute('aria-pressed','true');
    await expect(page.getByRole('button',{name:'设计测试',exact:true})).toBeVisible();
    await shot('codex-workspace');
    await page.locator('#navBack').click();
    await expect(prompt).toHaveValue(before.draft);

    await selectScene('chat');
    await expect(heading).toHaveText('今天想做点什么？');
    await expect(page.locator('#homeSetup')).toBeHidden();
    await expect(page.locator('#welcomeContext')).toBeHidden();
    await page.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large',motion:'reduced'}));
    await expect(page.locator('html')).toHaveAttribute('data-font-size','extra-large');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect.poll(() => native.evaluate(win => win.webContents.getZoomFactor())).toBe(1.3);
    await resize(760,585);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(680);
    const fits = await page.evaluate(() => [document.querySelector('#welcome h1'),document.querySelector('#prompt'),
      document.querySelector('#send')].every(el => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0 && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight;
      }));
    assert.ok(fits,'welcome and send fit at 130% in a narrow window');
    const centered = await page.evaluate(() => {
      const c = document.querySelector('#canvas').getBoundingClientRect();
      const p = document.querySelector('#composer').getBoundingClientRect();
      return Math.abs((p.left+p.right)/2-(c.left+c.right)/2) < 3 && c.bottom-p.bottom > 60;
    });
    assert.ok(centered,'the draft starts horizontally centered with space below');
    await shot('configured-dark-narrow');

    const first = '请从一句可执行的下一步开始。';
    await prompt.fill(first);
    await expect(heading).toBeVisible();
    await prompt.press('Enter');
    await expect(page.locator('#welcome')).toBeHidden();
    await expect(page.locator('#homeDetails')).toBeHidden();
    await expect(page.locator('#messages .user .bubble')).toHaveText(first);
    await expect(prompt).toHaveValue('');
    await expect(prompt).toBeFocused();
    await expect(send).toHaveAttribute('data-mode','stop');
    const docked = await page.evaluate(() => {
      const c = document.querySelector('#canvas').getBoundingClientRect();
      const p = document.querySelector('#composer').getBoundingClientRect();
      return c.bottom-p.bottom < 35;
    });
    assert.ok(docked,'the same composer moves to the bottom on the first accepted message');
    await expect.poll(() => fixture.requests.length,{timeout:45000}).toBe(1);
    await shot('first-message-docked');
    finishReply();
    await expect(page.locator('#messages .assistant .message-content')).toContainText('先确认目标，再安排下一步',{timeout:45000});
    await expect(page.locator('#pickHarness')).toBeEnabled();
    await shot('first-reply');
    await page.evaluate(() => window.cognix.desktop.update({language:'en'}));
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    await page.keyboard.press('Control+Shift+O');
    await expect(heading).toHaveText('What would you like to do?');
    await expect(page.getByRole('button',{name:'Draft a message',exact:true})).toBeVisible();
    await expect(page.locator('#homeSetup')).toBeHidden();
    assert.deepEqual(errors,[]);
    console.log('PASS: startup waiting, clean and configured home, three scenes, draft preserved through setup and switching, first message and real Codex reply, dark narrow at 130%.');
  } finally {
    releaseStartup?.();
    finishReply();
    await native?.dispose();
    if (app) await app.close();
    await fixture.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-home-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode = 1;});

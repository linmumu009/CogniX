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
const baseline = process.argv.includes('--baseline-home');
const compare = baseline || process.argv.includes('--compare-home');
const output = process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build',...(compare ? ['ui-refinement','03-home-composer'] : ['visual-v04']));
const metrics = {};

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
      theme:compare ? 'dark' : 'light', language:'zh-CN', tray:false, pet:false, notifications:false, hotkey:'',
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
      },path.join(output,(compare ? baseline ? 'before-' : 'after-' : '')+name+'.png'));
    }
    const heading = page.locator('#welcome h1');
    const prompt = page.locator('#prompt');
    const send = page.locator('#send');
    async function measureHome(name) {
      const layout = await page.evaluate(() => {
        const rect = selector => {
          const {x,y,width,height,bottom} = document.querySelector(selector).getBoundingClientRect();
          return {x,y,width,height,bottom};
        };
        const canvas = rect('#canvas'), form = rect('#composer');
        const heading = rect('#welcome h1'), details = rect('#homeDetails');
        const context = rect('.compose-context'), harness = rect('#pickHarness');
        const send = rect('#send'), prompt = rect('#prompt');
        return {viewport:[innerWidth,innerHeight],dpr:devicePixelRatio,canvas,form,heading,details,context,harness,send,prompt,
          scroll:document.querySelector('#canvas').scrollTop,bottom:canvas.bottom-form.bottom};
      });
      metrics[name] = layout;
      if (baseline) return;
      const {canvas,form,heading,details,context,harness,send,prompt,bottom,scroll} = layout;
      assert.ok(bottom >= 14 && bottom <= 18, name+': desktop composer stays 16 CSS pixels from the bottom');
      assert.ok(Math.abs(form.x+form.width/2-canvas.x-canvas.width/2) < 2, name+': composer centered horizontally');
      assert.ok(heading.y >= canvas.y && heading.bottom <= details.y && details.bottom <= form.y, name+': welcome and suggestions remain above the input');
      assert.ok(!context.height || (context.y >= details.bottom - 1 && Math.abs(context.bottom - form.y) <= 1),
        name+': context row sits directly above the composer '+JSON.stringify({details,context,form}));
      assert.ok(harness.width > 0 && harness.bottom <= form.bottom && send.bottom <= form.bottom && prompt.bottom <= send.y + send.height/2, name+': composer controls fit');
      assert.equal(scroll,0,name+': the initial viewport does not need to scroll');
    }
    const selectScene = async scene => {
      await require('./sidebar-actions-fixture.cjs').chooseChatPreset(page,scene,{keyboard:true});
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
    if (compare) await resize(2048,1106);
    await expect(heading).toHaveText('今天想做点什么？');
    if (!baseline) {
      const mark = page.locator('#welcome .welcome-mark');
      await expect(mark).toBeVisible();
      await expect(mark).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      await expect(heading).toHaveCSS('font-weight','500');
      assert.deepEqual(await mark.locator('svg path').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('d'))),
        await page.locator('#sidebar .brand-logo svg').first().locator('path').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('d'))));
    }
    await expect(page.locator('#homeSetup')).toBeVisible();
    await prompt.blur();
    await shot(compare ? 'first-use-dark' : 'first-use-light');

    await app.evaluate(({dialog},directory) => {
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[directory]});
    },workspace);
    await selectScene('work');
    await page.getByRole('button',{name:'新建项目',exact:true}).click();
    await page.getByLabel('项目名称',{exact:true}).fill('示例项目 · 交付计划');
    await page.getByRole('button',{name:'选择目录…',exact:true}).click();
    await page.getByRole('button',{name:'创建项目',exact:true}).click();
    await page.getByRole('button',{name:'进入项目对话',exact:true}).click();
    await expect(heading).toHaveText(baseline ? '接下来要推进什么？' : '想在「示例项目 · 交付计划」里做什么？');
    const projectContext = page.locator(baseline ? '#welcomeContext' : '#composerProject');
    await expect(projectContext).toContainText('示例项目 · 交付计划');
    assert.equal(await page.evaluate(() => selected().scene),'work');
    await projectContext.press('Enter');
    const projectMenu = page.locator(baseline ? '#projectsDialog' : '#modal[data-surface=composer-workspace]');
    await expect(projectMenu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(projectMenu).toBeHidden();
    await expect(projectContext).toBeFocused();
    await prompt.blur();
    await shot('work-project');
    if (!baseline) {
      await page.locator('#detachComposerProject').click();
      await expect(heading).toHaveText('今天想做点什么？');
      await selectScene('work');
      const projects = page.locator('#projectsDialog');
      await projects.locator('#projectPicker').selectOption({label:'示例项目 · 交付计划'});
      await projects.getByRole('button',{name:'进入项目对话',exact:true}).click();
      await expect(heading).toHaveText('想在「示例项目 · 交付计划」里做什么？');
    }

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
    await prompt.fill('');
    await prompt.blur();
    await measureHome('work-home');
    await shot('work-home');
    await prompt.fill(before.draft);

    await selectScene('codex');
    await expect(heading).toHaveText(baseline ? '要处理哪个代码问题？' : '想在「示例项目 · 交付计划」里做什么？');
    await expect(page.locator(baseline ? '#welcomeContext' : '#folderName')).toContainText('sample-workspace');
    assert.equal(await page.evaluate(() => selected().scene),'codex');
    await expect(page.getByRole('button',{name:'设计测试',exact:true})).toBeVisible();
    await prompt.blur();
    await measureHome('codex-home');
    await shot('codex-workspace');
    await page.locator('#navBack').click();
    await expect(prompt).toHaveValue(before.draft);

    await selectScene('chat');
    await expect(heading).toHaveText('今天想做点什么？');
    await expect(page.locator('#homeSetup')).toBeHidden();
    if (baseline) await expect(projectContext).toBeHidden();
    else {
      await expect(projectContext).toHaveText('选择项目');
      await expect(page.locator('#detachComposerProject')).toBeHidden();
    }
    await prompt.blur();
    await measureHome('chat-home');
    await shot('chat-home');
    await page.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large',motion:'reduced'}));
    await expect(page.locator('html')).toHaveAttribute('data-font-size','13.5');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect.poll(() => native.evaluate(win => win.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
    if (!baseline) await shot('configured-dark-wide');
    await resize(760,585);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(680);
    const fits = await page.evaluate(() => [document.querySelector('#welcome h1'),document.querySelector('#prompt'),
      document.querySelector('#send')].every(el => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && b.height > 0 && b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight;
      }));
    assert.ok(fits,'welcome and send fit at 130% in a narrow window');
    if (!baseline) await expect(page.locator('#welcome .welcome-mark')).toBeVisible();
    await measureHome('chat-narrow');
    await shot('configured-dark-narrow');

    const multiline = Array.from({length:20},(_,i) => '需要保留的草稿第 '+(i+1)+' 行。').join('\n');
    await prompt.fill(multiline);
    await measureHome('chat-narrow-multiline');
    if (!baseline) {
      assert.ok(metrics['chat-narrow-multiline'].form.height > metrics['chat-narrow'].form.height);
      assert.ok(await prompt.evaluate(el => el.scrollHeight > el.clientHeight),'long drafts scroll within the editor');
    }
    await shot('chat-narrow-multiline');
    if (baseline) return;

    await page.locator('#pickHarness').click();
    await page.locator('.harness-options .provider-row').filter({hasText:'Gemini CLI'}).click();
    await expect(page.locator('#currentHarness')).toHaveText('Gemini CLI');
    await page.locator('#pickHarness').click();
    await page.locator('.harness-options .provider-row').filter({hasText:'Codex'}).click();
    await expect(page.locator('#currentHarness')).toHaveText('Codex');
    await expect(prompt).toHaveValue(multiline);
    await page.locator('#pickModel').click();
    await expect(page.locator('#modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#pickModel')).toBeFocused();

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
    assert.ok(docked,'the same composer stays at the bottom after the first accepted message');
    await expect.poll(() => fixture.requests.length,{timeout:45000}).toBe(1);
    await shot('first-message-docked');
    finishReply();
    await expect(page.locator('#messages .assistant .message-content')).toContainText('先确认目标，再安排下一步',{timeout:45000});
    await expect(page.locator('#pickHarness')).toBeEnabled();
    const reply = page.locator('#messages .assistant .message-content');
    await expect(reply).toHaveCSS('font-weight','400');
    const sizes = await page.evaluate(() => ['.thread-date','.run-fold-time','.message-content'].map(selector =>
      parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)));
    assert.ok(sizes[0] >= 11.9 && sizes[1] >= 11.9 && sizes[2] >= 16 && sizes[2] > sizes[0] && sizes[2] > sizes[1],
      'date and duration stay readable but smaller than the reply: '+sizes.join(', '));
    await expect(page.locator('#pickHarness')).toHaveCSS('font-weight','400');
    await expect(page.locator('.workspace-tab.chosen .tab-trigger')).toHaveCSS('font-weight','500');
    await expect(page.locator('#newChat')).toHaveCSS('font-weight','500');
    await shot('first-reply');
    await resize(1320,850);
    await prompt.blur();
    await page.evaluate(() => window.cognix.desktop.update({theme:'light',fontSize:'standard'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','light');
    await shot('reply-light-wide');
    await page.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await shot('reply-dark-wide');
    await page.evaluate(() => window.cognix.desktop.update({fontSize:'extra-large'}));
    await expect(page.locator('html')).toHaveAttribute('data-font-size','13.5');

    await resize(1240,820);
    const replyFor = async (scene,text) => {
      await selectScene(scene);
      if (scene === 'work') {
        const projects = page.locator('#projectsDialog');
        await projects.locator('#projectPicker').selectOption({label:'示例项目 · 交付计划'});
        await projects.getByRole('button',{name:'进入项目对话',exact:true}).click();
      }
      await expect(heading).toBeVisible();
      await resize(760,585);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(680);
      await prompt.blur();
      await measureHome(scene+'-narrow');
      await shot(scene+'-narrow');
      await prompt.fill(text);
      await prompt.press('Enter');
      await expect(page.locator('#messages .assistant .message-content')).toContainText('先确认目标，再安排下一步',{timeout:45000});
      await expect(heading).toBeHidden();
      await expect(page.locator('#composerProject')).toContainText('示例项目 · 交付计划');
      await expect(page.locator('#composerProject')).toBeVisible();
      await expect(page.locator('#pickHarness')).toBeVisible();
      await expect(page.locator('#pickModel')).toBeVisible();
      assert.ok(await page.locator('#composer').evaluate(el => document.querySelector('#canvas').getBoundingClientRect().bottom-el.getBoundingClientRect().bottom < 28));
      await shot(scene+'-with-history');
      await resize(1240,820);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThan(850);
    };
    await replyFor('work','请列出项目验收事项。');
    await replyFor('codex','请说明改动后怎样走一遍验证。');
    assert.equal(fixture.requests.length,3);
    await page.evaluate(() => window.cognix.desktop.update({language:'en'}));
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    await selectScene('chat');
    await page.keyboard.press('Control+Shift+O');
    await expect(heading).toHaveText('What would you like to do?');
    await expect(page.getByRole('button',{name:'Draft a message',exact:true})).toBeVisible();
    await expect(page.locator('#homeSetup')).toBeHidden();
    assert.deepEqual(errors,[]);
    console.log('PASS: startup, Chat/Work/Codex homes and replies, draft and context across scenes, bottom docking, multiline and narrow at 130%.');
  } finally {
    if (compare && process.argv.includes('--screenshots')) {
      await fs.mkdir(output,{recursive:true});
      await fs.writeFile(path.join(output,baseline ? 'before.json' : 'after.json'),JSON.stringify(metrics,null,2)+'\n');
    }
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

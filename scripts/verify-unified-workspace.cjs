'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const {chooseChatPreset} = require('./sidebar-actions-fixture.cjs');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const before = process.argv.includes('--before');
const output = path.join(root,'build','qa-unified-workspace');
const wait = {timeout:45000};

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-unified-workspace-'));
  const gateway = await startProviderFixture('openai-responses','v1',undefined,'已通过工作台首轮发送检查。');
  const cli = path.join(profile,'codex'), folder = path.join(profile,'示例项目目录');
  const exe = process.env.COGNIX_REVIEW_EXE;
  const errors = [];
  let app, win, page;

  async function launch() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],
      env:{...process.env,CODEX_HOME:cli,COGNIX_FIXTURE_TOKEN:gateway.apiKey,NO_PROXY:'127.0.0.1,localhost'},timeout:45000});
    page = await app.firstWindow();
    win = await app.browserWindow(page);
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
  }
  async function close() {await win.dispose();await app.close();win=app=null;}
  const locator = id => page.locator('#'+id);
  const selectedChat = () => page.evaluate(() => {
    const {id,scene,harness,projectId,cwd,draft,model} = selected();
    return {id,scene,harness,projectId,cwd,draft,model};
  });
  const row = id => page.locator('#sessions [data-chat-id="'+id+'"] .session-open');

  async function resize(width,height) {
    await win.evaluate((window,size) => {window.setMinimumSize(440,400);window.setContentSize(...size);},[width,height]);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
  }
  async function shot(name) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await win.evaluate(async (window,file) => {
      const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty workspace screenshot');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(output,(before ? 'before-' : 'after-')+name+'.png'));
  }

  try {
    await Promise.all([fs.mkdir(output,{recursive:true}),fs.mkdir(cli),fs.mkdir(folder)]);
    await fs.writeFile(path.join(cli,'config.toml'),[
      'model = '+JSON.stringify(gateway.model), 'model_provider = "fixture"',
      '[model_providers.fixture]', 'name = "Workspace fixture"', 'base_url = '+JSON.stringify(gateway.baseUrl),
      'env_key = "COGNIX_FIXTURE_TOKEN"', 'wire_api = "responses"', '',
    ].join('\n'));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
      language:'zh-CN',theme:'light',hotkey:'',tray:false,pet:false,notifications:false,motion:'reduced'}));
    const old = (id,title,harness,scene,pinned=false) => ({id,title,harness,scene,pinned,updated:Date.now(),
      messages:[{id:id+'-q',role:'user',text:'这段历史记录仍可阅读。'}],headId:id+'-q',draft:''});
    const coding = old('old-code','旧代码任务','qwen','codex');
    coding.draft = '保留的旧代码草稿'; coding.model = 'saved-qwen-model';
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'home',chats:[
      {id:'home',harness:'codex',title:'新对话',messages:[],draft:'',updated:Date.now()},
      old('old-chat','置顶讨论','codex','chat',true),coding,
    ]}));
    await launch();
    await app.evaluate(({dialog},directory) => {dialog.showOpenDialog = async () => ({canceled:false,filePaths:[directory]});},folder);
    const projectId = await page.evaluate(async () => {
      const directory = await window.cognix.chooseDirectory();
      state.projectCatalog = await window.cognix.projectsChange({type:'create',name:'示例项目',directory});
      const projectId = state.projectCatalog.projects[0].id;
      state.chats.push({id:'old-work',title:'旧项目对话',harness:'codex',scene:'work',projectId,cwd:directory,updated:Date.now(),
        messages:[{id:'work-q',role:'user',text:'保留旧项目内容。'}],headId:'work-q',draft:''});
      renderSidebar();await save(true);
      return projectId;
    });

    for (const theme of ['light','dark']) {
      await page.evaluate(theme => window.cognix.desktop.update({theme}),theme);
      await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
      await resize(1320,850);
      await locator('prompt').blur();
      await expect(locator('newChat')).toBeVisible();
      await shot(theme+'-wide');
      await resize(580,740);
      await expect(locator('sidebar')).toBeHidden();
      await shot(theme+'-narrow');
      await locator('toggleSidebar').press('Enter');
      await expect(locator('newChat')).toBeFocused();
      await shot(theme+'-narrow-sidebar');
      await page.keyboard.press('Tab');
      if (!before) {
        await expect(locator('newChatPresets')).toBeFocused();
        await expect(locator('newChatPresets')).toHaveCSS('outline-style','solid');
        await page.keyboard.press('ArrowDown');
        await expect(locator('newChatPreset-chat')).toBeFocused();
        await expect(locator('workspaceMenu').getByRole('menuitem')).toHaveCount(3);
        const menu = await locator('workspaceMenu').boundingBox(), split = await page.locator('.new-chat-split').boundingBox();
        assert.ok(Math.abs(menu.x-split.x)<=1 && Math.abs(menu.width-split.width)<=1,'Preset menu follows its row at narrow width');
        await shot(theme+'-keyboard-presets');
        await page.keyboard.press('Escape');
        await expect(locator('newChatPresets')).toBeFocused();
      }
      await locator('sidebarShade').click({position:{x:540,y:100}});
    }
    if (before) {
      await expect(locator('sceneNav')).toHaveCount(1);
      return;
    }
    await resize(1320,850);
    await expect(locator('sceneNav')).toHaveCount(0);
    await expect(locator('historyHeading')).toHaveText('对话');
    await expect(locator('sessions')).toContainText('示例项目');
    await row('old-code').click();
    const saved = await selectedChat();
    assert.equal(saved.scene,'codex');
    await chooseChatPreset(page,'codex');
    assert.equal((await selectedChat()).harness,'qwen');
    await expect(locator('currentHarness')).toHaveText('Qwen Code');
    await expect(locator('welcome')).toContainText('今天想做点什么？');
    await locator('pickHarness').click();
    await page.locator('#modal button.provider-row').filter({hasText:'Codex'}).click();
    await page.locator('#modal .switch-native').click();
    await expect(locator('currentHarness')).toHaveText('Codex');
    assert.equal((await selectedChat()).scene,'codex');
    await row('old-code').click();
    assert.deepEqual(await selectedChat(),saved);
    await chooseChatPreset(page,'work');
    await locator('projectPicker').selectOption({label:'示例项目'});
    await locator('projectsDialog').getByRole('button',{name:'进入项目对话',exact:true}).click();
    const project = await selectedChat();
    assert.equal(project.projectId,projectId);
    assert.equal(project.cwd,folder);
    await expect(locator('composerProject')).toHaveText('示例项目');
    await row('old-work').click();
    await expect(locator('messages')).toContainText('保留旧项目内容。');
    await locator('newChat').click();
    assert.equal((await selectedChat()).projectId,projectId);
    await chooseChatPreset(page,'chat',{keyboard:true});
    assert.equal((await selectedChat()).projectId,null);
    await expect(locator('pickHarness')).toBeVisible();
    await expect(locator('pickModel')).toBeVisible();
    await expect.poll(() => page.evaluate(() => availability.get('codex')?.available),wait).toBe(true);
    await locator('prompt').fill('请确认工作台的新对话可以正常使用。');
    await locator('prompt').press('Enter');
    await expect(locator('messages')).toContainText('已通过工作台首轮发送检查。',wait);
    assert.equal(gateway.requests.at(-1).model,gateway.model);
    await shot('first-reply');
    await close();await launch();
    await row('old-code').click();
    assert.deepEqual(await selectedChat(),saved);
    await expect(locator('prompt')).toHaveValue(saved.draft);
    assert.deepEqual(errors,[]);
    console.log('PASS: one workspace, keyboard presets in both themes, project and legacy chat, independent harness, real CLI reply, restart.');
  } finally {
    await win?.dispose();await app?.close();await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-unified-workspace-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

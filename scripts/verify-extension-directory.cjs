'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const baseline = process.argv.includes('--baseline');
const scopes = process.argv.includes('--scopes');
const visual = baseline || scopes || process.argv.includes('--visual');
const output = path.join(root,scopes ? 'build/qa-extension-scopes' : 'build/visual-v16');

async function capture(app,page,name) {
  if (!visual) return;
  await fs.mkdir(output,{recursive:true});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const win = await app.browserWindow(page);
  try {
    await win.evaluate(async (window,file) => {
      const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty Electron capture');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(output,(baseline ? 'before-' : '')+name+'.png'));
  } finally {await win.dispose();}
}

async function viewport(app,page,theme,fontSize,width,height) {
  await page.evaluate(settings => window.cognix.desktop.update(settings),{theme,fontSize,motion:'reduced',language:'zh-CN'});
  await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
  await expect(page.locator('html')).toHaveAttribute('data-font-size',fontSize === 'extra-large' ? '13.5' : '10.5');
  const win = await app.browserWindow(page);
  try {
    await win.evaluate((window,{width,height}) => window.setContentSize(width,height),{width,height});
    await expect.poll(() => win.evaluate(window => window.webContents.getZoomFactor())).toBeCloseTo(fontSize === 'extra-large' ? 13.5/10.5 : 1,5);
  } finally {await win.dispose();}
}

async function fixture(app) {
  await app.evaluate(({ipcMain}) => {
    globalThis.extensionFixture = {operations:[],pending:null,fail:true,status:'uninstalled',connected:false};
    const state = globalThis.extensionFixture;
    const row = (id,kind,name,description,extra = {}) => ({id,kind,name,description,
      source:'本机验收目录 · '+name,enabled:true,status:'已启用',permissions:[],actions:[],...extra});
    function plugin() {
      const installed = state.status !== 'uninstalled', enabled = state.status === 'enabled';
      return row('local-notes','plugin','笔记助手','整理本地会议笔记并列出待办。',{
        enabled,status:installed ? (enabled ? '已安装并启用' : '已安装，已停用') : '可发现，未安装',
        permissions:['读取插件中的技能说明','安装时检查插件授权要求'],
        actions:installed ? [enabled ? 'disable' : 'enable','remove'] : ['install']});
    }
    function data({harness}) {
      if (harness !== 'codex') return {harness,scopeKey:'fixture:'+harness,scope:'本机隔离配置',available:false,version:'',
        items:[],addKinds:[],notices:['请在智能体管理中安装此 CLI，然后刷新。']};
      return {harness,scopeKey:'fixture:codex',scope:'本机隔离配置',version:'0.117.0',available:true,
        notices:[],addKinds:['mcp'],items:[
          plugin(),row('sample-library','extension','资料检索扩展','检索本地资料的扩展。'),
          row('local-service','mcp','笔记索引服务','HTTP · 本机回环服务',{
            status:state.connected ? '上次连接发现 2 个工具 · OAuth 已连接' : '未发现可调用工具 · 尚未完成 OAuth 登录',
            permissions:['向远程服务发送工具参数','移除本地配置后，可在服务商账号中撤销已授予的权限'],
            actions:state.connected ? ['reconnect','authorize','logout','disable'] : ['reconnect','authorize','disable']}),
          row('local-skill','skill','笔记整理技能','把要点转为清单。',{permissions:['技能由当前会话处理']}),
          row('local-agent','agent','目录助手','阅读当前工作目录中的说明。',{scope:'workspace',permissions:['声明可用工具 · read_file']}),
        ]};
    }
    ipcMain.removeHandler('extensions:list');
    ipcMain.removeHandler('extensions:change');
    ipcMain.handle('extensions:list',(_,ctx) => data(ctx));
    ipcMain.handle('extensions:change',async (_,ctx,op) => {
      state.operations.push(op);
      if (op.type === 'install') {
        await new Promise(resolve => {state.pending=resolve;});
        state.pending=null;
        if (state.fail) {state.fail=false;throw new Error('验收插件的安装包无法读取，请重试。');}
        state.status='enabled';
        return {...data(ctx),notices:['此插件还需要连接账号 · 笔记服务']};
      }
      if (op.id === 'local-notes') {
        state.status = {remove:'uninstalled',enable:'enabled',disable:'disabled'}[op.type] || state.status;
      }
      if (op.id === 'local-service' && op.type === 'authorize') state.connected=true;
      return data(ctx);
    });
  });
}

async function seedScopes(profile,isolated) {
  const alpha = path.join(isolated,'alpha'), beta = path.join(isolated,'beta');
  const skill = async (home,name) => {
    const dir = path.join(home,'skills',name);
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(dir,'SKILL.md'),`---\nname: ${name}\ndescription: Checks the selected workspace for the desktop test.\n---\nReview the workspace.\n`);
  };
  await Promise.all([
    skill(path.join(alpha,'.qwen'),'qa-alpha-check'),skill(path.join(beta,'.qwen'),'qa-beta-check'),
    skill(path.join(alpha,'.qwen'),'qa-duplicate'),skill(path.join(isolated,'.qwen'),'qa-duplicate'),
    skill(path.join(beta,'.stepcode'),'qa-step-check'),
    fs.mkdir(path.join(beta,'.stepcode','prompts'),{recursive:true}).then(() =>
      fs.writeFile(path.join(beta,'.stepcode','prompts','qa-step-template.md'),'Review the current workspace.')),
  ]);
  await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([alpha,beta]));
  return {alpha,beta};
}

async function verifyScopes(app,page,{alpha,beta}) {
  const prompt = page.locator('#prompt'), list = page.locator('#mentions'), status = page.locator('#mentionStatus');
  const modal = page.locator('#modal');
  const catalog = modal.locator('.extension-manager'), context = catalog.locator('.extension-context');
  const button = name => page.getByRole('button',{name,exact:true});
  const card = name => catalog.locator('.extension-item').filter({has:page.getByText(name,{exact:true})});
  const candidate = name => list.getByRole('option').filter({hasText:name});
  async function selectProject(name) {
    await page.locator('#composerProject').press('Enter');
    await modal.getByRole('button',{name,exact:true}).press('Enter');
    await expect(page.locator('#composerProject')).toHaveText(name);
  }
  async function chooseAgent(name) {
    await page.locator('#pickHarness').press('Enter');
    await modal.locator('.provider-row').filter({hasText:name}).press('Enter');
    await expect(modal).toBeHidden();
  }
  async function openCatalog() {
    if (!await page.locator('#desktopSettings').isVisible()) await page.locator('#toggleSidebar').press('Enter');
    await page.locator('#desktopSettings').press('Enter');
    await page.locator('#preference-category-agents').click();
    await page.locator('#manageExtensions').press('Enter');
  }
  await expect(page.locator('#startup')).toBeHidden();
  await expect.poll(() => page.evaluate(() => ['qwen','stepcode'].every(id => availability.get(id)?.available)),{timeout:45000}).toBe(true);
  await page.evaluate(async ([alpha,beta]) => {
    const api = window.cognix;
    await api.projectsChange({type:'create',name:'验收项目甲',directory:alpha});
    state.projectCatalog = await api.projectsChange({type:'create',name:'验收项目乙',directory:beta});
    render();
  },[alpha,beta]);
  await viewport(app,page,'light','standard',1240,820);
  await chooseAgent('Qwen Code');
  await selectProject('验收项目甲');
  await openCatalog();
  await expect(context).toContainText('验收项目甲');
  await expect(context).toContainText(alpha);
  await expect(card('qa-alpha-check')).toContainText('技能 · Qwen Code · 当前工作目录');
  await expect(card('qa-alpha-check')).toContainText('本地已安装 · 已读到本地声明');
  await expect(card('qa-duplicate')).toHaveCount(2);
  for (const conflict of await card('qa-duplicate').all()) await expect(conflict).toContainText('同名待核对');
  await expect(card('qa-beta-check')).toHaveCount(0);
  await catalog.getByRole('searchbox',{name:'搜索扩展',exact:true}).fill('qa-');
  await capture(app,page,'project-alpha-catalog');
  await page.locator('#closeModal').press('Enter');
  await expect(modal).toBeHidden();
  await selectProject('验收项目乙');
  await prompt.fill('/qa-');
  await expect(candidate('qa-beta-check')).toBeVisible();
  await expect(candidate('qa-alpha-check')).toHaveCount(0);
  await expect(list.getByRole('group',{name:'Qwen Code · 验收项目乙'})).toBeVisible();
  await expect(candidate('qa-beta-check')).toHaveAttribute('aria-description','当前工作目录 · 可插入提示词引用');
  await expect(candidate('qa-duplicate')).toHaveAttribute('aria-selected','true');
  await prompt.press('ArrowDown');
  await expect(candidate('qa-beta-check')).toHaveAttribute('aria-selected','true');
  await capture(app,page,'project-beta-slash');
  await prompt.press('Enter');
  await expect(prompt).toHaveValue('请使用 qa-beta-check 技能处理以下任务 ');

  await chooseAgent('Step Code');
  await viewport(app,page,'dark','extra-large',740,650);
  await prompt.fill('/qa-');
  await expect(candidate('qa-step-check')).toBeVisible();
  await expect(candidate('qa-step-template')).toHaveCount(0);
  await expect(candidate('qa-beta-check')).toHaveCount(0);
  await expect(list.getByRole('group',{name:'Step Code · 验收项目乙'})).toBeVisible();
  await capture(app,page,'step-slash-dark-narrow');
  await prompt.press('Escape');
  await openCatalog();
  await card('qa-step-template').press('Enter');
  await expect(catalog.locator('#extensionDetailTitle')).toBeFocused();
  await expect(catalog.locator('#extensionDetail')).toContainText('在官方 CLI 交互界面使用');
  await expect(button('在当前对话中使用')).toHaveCount(0);
  await capture(app,page,'step-cli-only-detail');
  await catalog.locator('#extensionHarness').selectOption('qwen');
  await expect(context).toContainText('当前聊天使用 Step Code');
  await card('qa-beta-check').press('Enter');
  await expect(catalog.locator('#extensionDetail')).toContainText('当前聊天使用其他智能体');
  await expect(button('在当前对话中使用')).toHaveCount(0);
  await page.locator('#closeModal').press('Enter');
  await expect(modal).toBeHidden();

  await viewport(app,page,'dark','standard',1100,700);
  await chooseAgent('Qwen Code');
  await fs.writeFile(path.join(beta,'.qwen','settings.json'),'invalid json');
  await prompt.fill('/qa-');
  await expect(status).toContainText('settings.json');
  await expect(candidate('qa-beta-check')).toHaveCount(0);
  await expect(candidate('管理扩展与预设')).toBeVisible();
  await prompt.press('Enter');
  await expect(catalog.locator('.extension-status')).toContainText('settings.json');
  await expect(button('打开智能体管理')).toBeVisible();
  await capture(app,page,'repair-configuration');
  console.log('PASS: real Qwen and Step catalogs, project switch, inactive harness preview, conflict, native-only template, keyboard insertion and configuration recovery.');
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-v16-'));
  let app;
  try {
    const exe = process.env.COGNIX_REVIEW_EXE;
    const isolated = path.join(profile,'native');
    await fs.mkdir(isolated);
    const scopeDirs = scopes ? await seedScopes(profile,isolated) : null;
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),
      JSON.stringify({tray:false,pet:false,hotkey:'',theme:'light',language:'zh-CN'}));
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env:{...process.env,HOME:isolated,USERPROFILE:isolated,
        CODEX_HOME:path.join(isolated,'.codex'),GEMINI_CLI_HOME:isolated,QWEN_HOME:path.join(isolated,'.qwen'),
        STEP_CODING_AGENT_DIR:path.join(isolated,'.stepcode','agent'),COGNIX_USER_HARNESS_DIR:path.join(isolated,'harnesses')},timeout:45000});
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('html')).toHaveAttribute('data-window-kind','main');
    if (scopes) {
      await verifyScopes(app,page,scopeDirs);
      assert.deepEqual(errors,[]);
      return;
    }
    await fixture(app);
    await viewport(app,page,'light','standard',1240,820);
    const button = name => page.getByRole('button',{name,exact:true});
    const card = name => page.locator('.extension-item').filter({has:page.getByText(name,{exact:true})});
    async function open() {
      if (baseline) await page.locator('#connections').click();
      else {
        await page.locator('#desktopSettings').click();
        await page.locator('#preference-category-agents').click();
      }
      await page.locator('#manageExtensions').click();
      await expect(card('笔记助手')).toBeVisible();
    }
    await open();
    if (baseline) {
      await capture(app,page,'catalog');
      await card('笔记助手').click();
      await button('安装').click();
      await capture(app,page,'install-confirmation');
      if (await button('取消').isVisible()) await button('取消').click();
      await button('返回目录').click();
      await viewport(app,page,'dark','extra-large',740,610);
      await card('笔记索引服务').click();
      await capture(app,page,'narrow-connection');
      return;
    }
    const manager = page.locator('.extension-manager'), detail = page.locator('.extension-detail');
    const heading = detail.locator('h3'), state = detail.locator('.extension-badge');
    const search = page.getByRole('searchbox',{name:'搜索扩展',exact:true});
    const operation = detail.locator('.extension-operation');
    const feedback = operation.locator('[role=status]');
    const category = key => page.locator('.extension-filter[data-category='+key+']');
    const back = () => detail.getByRole('button',{name:'返回目录',exact:true}).click();
    const releaseInstall = async () => {
      await expect.poll(() => app.evaluate(() => Boolean(globalThis.extensionFixture.pending))).toBe(true);
      await app.evaluate(() => {globalThis.extensionFixture.pending();});
    };
    await expect(manager.locator('.extension-item')).toHaveCount(5);
    await expect(detail).toBeHidden();
    await capture(app,page,'catalog-light');
    await category('apps').click();
    await search.fill(' 笔记 ');
    await expect(manager.locator('.extension-item')).toHaveCount(1);
    await card('笔记助手').focus();
    assert.ok(await card('笔记助手').evaluate(node => parseFloat(getComputedStyle(node).outlineWidth) >= 2));
    await page.keyboard.press('Enter');
    await expect(heading).toBeFocused();
    await expect(state).toHaveText('未安装');
    await expect(operation.getByRole('button',{name:'安装',exact:true})).toBeVisible();
    await expect(detail.locator('.extension-permissions li')).toHaveText(['读取插件中的技能说明','安装时检查插件授权要求']);
    await capture(app,page,'not-installed');

    await button('安装').click();
    await expect(button('取消')).toBeFocused();
    await expect(operation.getByRole('region',{name:'来源与权限'})).toContainText('安装时检查插件授权要求');
    await capture(app,page,'permission-confirmation');
    await button('取消').click();
    await expect(button('安装')).toBeFocused();
    await button('安装').click();await operation.getByRole('button',{name:'安装',exact:true}).click();
    await expect(operation.getByRole('button',{name:'正在安装…',exact:true})).toBeDisabled();
    await expect(state).toHaveText('安装中');
    await expect(card('笔记助手').locator('.extension-badge')).toHaveText('安装中');
    await expect(feedback).toHaveAttribute('data-tone','working');
    await capture(app,page,'installing');
    await releaseInstall();
    await expect(state).toHaveText('安装失败');
    await expect(card('笔记助手').locator('.extension-badge')).toHaveText('安装失败');
    await expect(feedback).toHaveText('验收插件的安装包无法读取，请重试。');
    await expect(button('重试安装')).toBeFocused();
    await capture(app,page,'installation-failed');
    await button('重试安装').press('Enter');await releaseInstall();
    await expect(state).toHaveText('需要连接');
    await expect(detail.locator('.extension-state-note')).toContainText('还需要连接账号 · 笔记服务');
    await capture(app,page,'plugin-connection-required');
    await back();
    await expect(category('apps')).toHaveAttribute('aria-pressed','true');
    await expect(search).toHaveValue(' 笔记 ');
    await expect(card('笔记助手')).toHaveAttribute('aria-current','true');
    await expect(card('笔记助手')).toBeFocused();
    await page.locator('#refreshExtensions').click();
    await expect(card('笔记助手')).toHaveAttribute('aria-current','true');
    await expect(search).toHaveValue(' 笔记 ');
    await button('任务预设').click();
    await expect(page.getByRole('searchbox',{name:'搜索预设',exact:true})).toBeVisible();
    await button('扩展目录').click();
    await expect(search).toHaveValue(' 笔记 ');
    await expect(category('apps')).toHaveAttribute('aria-pressed','true');

    await viewport(app,page,'dark','extra-large',740,610);
    await card('笔记助手').click();
    await expect(manager.locator('.extension-catalog')).toBeHidden();
    await expect(operation.getByRole('button',{name:'停用',exact:true})).toBeInViewport();
    await button('停用').click();
    await expect(state).toHaveText('已停用');
    await expect(button('启用')).toBeInViewport();
    await capture(app,page,'disabled-dark-130');
    await back();
    await expect(card('笔记助手')).toBeFocused();
    await expect(search).toHaveValue(' 笔记 ');
    await category('connections').click();
    await card('笔记索引服务').click();
    await expect(state).toHaveText('需要连接');
    await expect(button('授权 / 重新登录')).toBeInViewport();
    await expect(detail.locator('.extension-state-note')).toContainText('尚未完成 OAuth 登录');
    assert.ok(await page.locator('#modal').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await capture(app,page,'mcp-connection-dark-130');
    await button('授权 / 重新登录').click();
    await expect(state).toHaveText('已就绪');
    await expect(button('重新连接')).toBeInViewport();
    await capture(app,page,'ready-dark-130');
    await back();
    await expect(category('connections')).toHaveAttribute('aria-pressed','true');
    await expect(card('笔记索引服务')).toBeFocused();
    await search.fill('无匹配项');
    await expect(manager.locator('.extension-empty')).toContainText('没有匹配项');
    await button('清除筛选').click();
    await expect(search).toBeFocused();
    await expect(category('all')).toHaveAttribute('aria-pressed','true');
    await page.locator('#extensionHarness').selectOption('qwen');
    await expect(manager.locator('.extension-notices')).toContainText('请在智能体管理中安装此 CLI');
    await page.locator('#extensionHarness').selectOption('codex');
    await expect(card('笔记索引服务')).toHaveAttribute('aria-current','true');
    const ops = await app.evaluate(() => globalThis.extensionFixture.operations);
    assert.deepEqual(ops.map(op => [op.type,op.id,op.scopeKey]),[
      ['install','local-notes','fixture:codex'],['install','local-notes','fixture:codex'],
      ['disable','local-notes','fixture:codex'],['authorize','local-service','fixture:codex'],
    ]);
    assert.deepEqual(errors,[]);
    console.log('PASS: categories, search, permissions, six extension states, inline install/retry, focus, refreshed selection, and dark 130% narrow detail.');
  } finally {
    if (app) await app.close().catch(()=>{});
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-v16-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

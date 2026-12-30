'use strict';
const {showChatModelList,chatModelOption} = require('./model-picker-fixture.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const kit = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = kit('playwright');
const {expect} = kit('playwright/test');
const before = process.argv.includes('--baseline');
const focusBaseline = process.argv.includes('--focus-baseline');
const focusOnly = focusBaseline || process.argv.includes('--focus-inputs');
const visual = before || focusOnly || process.argv.includes('--visual');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-v18-'));
  const fixture = await startProviderFixture();
  let app,page;
  const measurements = {};
  const modal = () => page.locator('#modal');
  const button = name => modal().getByRole('button',{name,exact:true});
  const field = name => modal().getByLabel(name,{exact:true});
  const status = () => modal().locator('.settings-feedback:visible').first();

  async function viewport(width,height,zoom,stress=false) {
    const window = await app.browserWindow(page);
    try {
      await window.evaluate((win,{size,stress}) => {
        if (stress) win.setMinimumSize(300,300);
        win.setContentSize(...size);
      },{size:[width,height],stress});
      await expect.poll(() => window.evaluate(win=>win.webContents.getZoomFactor())).toBe(zoom);
      const [actualWidth,actualHeight] = await window.evaluate(win => win.getContentSize());
      // The renderer receives the new viewport after the main process applies zoom.
      await expect.poll(() => page.evaluate(([w,h,z]) =>
        Math.max(Math.abs(innerWidth-w/z),Math.abs(innerHeight-h/z)),[actualWidth,actualHeight,zoom])
      ).toBeLessThanOrEqual(2);
    } finally {await window.dispose();}
  }
  async function shot(name) {
    if (!visual) return;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const folder = path.join(root,'build',process.env.COGNIX_SETTINGS_SHOTS || 'visual-v18');
    await fs.mkdir(folder,{recursive:true});
    const nav = modal().locator('.preference-nav,.provider-settings-nav');
    measurements[name] = {
      window:await modal().boundingBox(),
      navigation:await nav.count() ? await nav.first().boundingBox() : null,
    };
    await fs.writeFile(path.join(folder,(before ? 'before' : 'after')+'-measurements.json'),JSON.stringify(measurements,null,2));
    const window = await app.browserWindow(page);
    try {
      await window.evaluate(async (win,file) => {
        const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty settings capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(folder,name+'.png'));
    } finally {await window.dispose();}
  }
  async function category(name) {
    const item = modal().locator('.preference-nav').getByRole('button',{name,exact:true});
    await item.press('Enter');
    await expect(item).toHaveAttribute('aria-current','page');
    await expect(modal().getByRole('heading',{name,exact:true})).toBeFocused();
  }
  async function checkInputFocus(name, input, sample) {
    const style = () => input.evaluate(node => {
      const css = getComputedStyle(node);
      const {x,y,width,height} = node.getBoundingClientRect();
      return {border:css.borderColor,shadow:css.boxShadow,outline:css.outlineStyle,outlineWidth:css.outlineWidth,
        background:css.backgroundColor,bounds:[x,y,width,height]};
    });
    await input.scrollIntoViewIfNeeded();
    await page.mouse.move(4,4);
    const resting = await style();
    const original = await input.inputValue();
    await input.click();
    await expect(input).toBeFocused();
    const clicked = await style();
    await page.keyboard.press('Control+a');
    await page.keyboard.type(sample);
    await expect(input).toHaveValue(sample);
    const typing = await style();
    if (focusBaseline) {
      assert.equal(clicked.outline,'solid',name+' baseline shows the focus outline');
      assert.equal(typing.outline,'solid',name+' baseline keeps the outline while typing');
    } else {
      assert.equal(resting.outline,'none',name+' starts with no outline');
      assert.deepEqual(clicked,resting,name+' has stable appearance on click');
      assert.deepEqual(typing,resting,name+' has stable appearance while typing');
    }
    await shot(name+'-pointer');
    await page.keyboard.press('Shift+Tab');
    await expect(input).not.toBeFocused();
    await page.keyboard.press('Tab');
    await expect(input).toBeFocused();
    const keyboard = await style();
    assert.equal(keyboard.outline,'solid',name+' has a visible keyboard outline');
    assert.equal(keyboard.outlineWidth,'2px');
    assert.deepEqual(keyboard.bounds,resting.bounds);
    await shot(name+'-keyboard');
    await input.fill(original);
  }
  async function verifyInputFocus() {
    await page.evaluate(({baseUrl,apiKey,model}) => window.cognix.providers.save({
      id:'focus-fixture',name:'设置焦点验收',protocol:'openai-responses',baseUrl,apiKey,models:[{id:model}],
    }),{baseUrl:fixture.baseUrl,apiKey:fixture.apiKey,model:fixture.model});
    await page.locator('#desktopSettings').click();
    for (const theme of ['light','dark']) {
      await category('外观与阅读');
      await page.locator('#pref-theme').selectOption(theme);
      await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
      await category('快捷键与系统入口');
      await checkInputFocus('focus-'+theme+'-shortcut',page.locator('#globalShortcut'),'Ctrl+Alt+Space');
      await category('模型设置');
      await modal().locator('.connection-nav-item[data-id=focus-fixture]').click();
      await checkInputFocus('focus-'+theme+'-provider',field('显示名称'),'Local Gateway');
      await button('编辑模型 '+fixture.model).click();
      const editor = page.getByRole('dialog',{name:'模型配置'});
      await editor.getByRole('button',{name:'关闭',exact:true}).focus();
      await checkInputFocus('focus-'+theme+'-model',editor.getByLabel('显示名称',{exact:true}),'Fixture Model');
      await editor.getByRole('button',{name:'关闭',exact:true}).click();
    }
    if (focusBaseline) return;
    await viewport(420,640,1,true);
    await button('编辑模型 '+fixture.model).click();
    const editor = page.getByRole('dialog',{name:'模型配置'});
    const group = editor.getByRole('group',{name:'输入类型'});
    const image = group.getByRole('checkbox',{name:'图片',exact:true});
    const pdf = group.getByRole('checkbox',{name:'PDF 原件',exact:true});
    await expect(image).toHaveJSProperty('indeterminate',true);
    await group.getByText('图片',{exact:true}).click();
    await expect(image).toBeChecked();
    await expect(pdf).toHaveJSProperty('indeterminate',true);
    await group.getByText('PDF 原件',{exact:true}).click();
    await expect(pdf).toBeChecked();
    await shot('capabilities-narrow-dark');
    await editor.getByRole('button',{name:'保存模型',exact:true}).click();
    await button('编辑模型 '+fixture.model).click();
    await expect(image).toBeChecked();
    await expect(pdf).toBeChecked();
    await expect(editor).toBeInViewport({ratio:1});
    assert.ok(await editor.evaluate(node => node.scrollWidth<=node.clientWidth+1));
    await editor.getByRole('button',{name:'关闭',exact:true}).click();
  }
  async function matchingPages(label) {
    const home = await modal().boundingBox();
    const rail = modal().locator('.preference-nav');
    const navigation = await rail.boundingBox();
    const captions = await rail.locator('[aria-controls]').allTextContents();
    assert.equal(captions.length,9);
    for (const name of captions) {
      await category(name);
      assert.deepEqual(await modal().boundingBox(),home,name+' changes the settings window');
      assert.deepEqual(await rail.boundingBox(),navigation,name+' moves the settings navigation');
      assert.equal(await modal().locator('.preference-group:visible').count(),1);
      const active = modal().locator('.preference-group:visible');
      await expect(active.getByRole('heading',{name,exact:true})).toBeVisible();
      const pageId = await active.getAttribute('id');
      if (pageId === 'settings-section-providers') await expect(active.locator('.connection-nav-item[data-id="chatgpt:signin"]')).toBeVisible();
      if (pageId === 'settings-section-agents' || pageId === 'settings-section-storage') {
        await expect(modal().locator('#pref-harness-storage')).toHaveCount(1);
        await expect(active.locator('#pref-harness-storage')).toBeVisible();
      }
      if (pageId === 'settings-section-agents') await expect(active.locator('.manager-row').first()).toBeVisible();
      if (pageId === 'settings-section-storage') {
        await expect(active.locator('#storage-schedule')).toBeEnabled();
        await expect(active.locator('.storage-folder .agent-storage-path:not(:empty)')).toHaveCount(5);
      }
      if (pageId === 'settings-section-data') await expect(active.locator('#privacy-memoryEnabled')).toBeEnabled();
      if (pageId === 'settings-section-support') await expect(active.locator('#clientVersion')).toContainText('CogniX');
      await shot(label+'-'+pageId);
      await dialogFits();
      assert.ok(await modal().locator('.preference-content').evaluate(node => node.scrollWidth <= node.clientWidth+1),name+' overflows the content column');
    }
  }
  async function dialogFits() {
    assert.ok(await modal().evaluate(node => {
      const bounds=node.getBoundingClientRect();
      return bounds.left>=0 && bounds.right<=innerWidth+1 && bounds.top>=0 &&
        bounds.bottom<=innerHeight+1 && node.scrollWidth<=node.clientWidth+1;
    }),'settings dialog overflows viewport');
  }
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      tray:false,pet:false,hotkey:'',theme:'light',language:'zh-CN',notifications:false,motion:'reduced',
    }));
    const codexHome = path.join(profile,'codex');
    await fs.mkdir(codexHome);
    const exe = process.env.COGNIX_REVIEW_EXE;
    if ((before || focusBaseline) && !exe) throw new Error('Set COGNIX_REVIEW_EXE to the previous portable build for baseline capture.');
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:codexHome},timeout:30000});
    const errors=[];
    page = await app.firstWindow();
    page.on('pageerror',error=>errors.push(error.message));
    await viewport(1240,800,1);
    if (focusOnly) {
      await verifyInputFocus();
      assert.deepEqual(errors,[]);
      console.log('PASS Mouse and keyboard focus on shortcut, provider and model fields, in light and dark settings.');
      return;
    }
    if (before) {
      await page.locator('#desktopSettings').click();
      await expect(page.locator('#pref-theme')).toBeFocused();
      await shot('before-appearance');
      await page.locator('#preferencesProviders').click();
      await expect(page.locator('.connection-form')).toBeVisible();
      await shot('before-models');
      await page.locator('#closeModal').click();
      await page.locator('#connections').click();
      await expect(page.locator('#manageProviders')).toBeVisible();
      await shot('before-agents');
      return;
    }
    await page.locator('#desktopSettings').click();
    await expect(page.locator('#pref-theme')).toBeFocused();
    await shot('01-settings-light');
    await expect(page.locator('#connections')).toHaveCount(0);
    await matchingPages('wide-light');
    await category('数据控制');
    await button('管理存储位置').click();
    await expect(modal().locator('#settings-section-storage-title')).toBeFocused();
    await button('返回').click();
    await expect(button('管理存储位置')).toBeFocused();
    const search = modal().locator('#settingsSearch');
    await search.fill('自动清理缓存');
    await search.press('Enter');
    await expect(modal().locator('#storage-cleanup')).toBeFocused();
    await expect(modal().locator('#storage-schedule')).toBeEnabled();
    await shot('storage-cleanup');
    await search.fill('智能体安装位置');
    await search.press('Enter');
    await expect(modal().locator('#settings-section-agents #pref-harness-storage')).toBeFocused();
    await category('智能体管理');
    const shell = await modal().locator('.desktop-preferences').elementHandle();
    await page.locator('#manageProviders').click();
    assert.equal(await shell.evaluate(node => node.isConnected),true);
    await shell.dispose();
    await expect(page.locator('#preference-category-providers')).toHaveAttribute('aria-current','page');
    await button('返回').click();
    await expect(page.locator('#manageProviders')).toBeFocused();
    await category('字体和语言');
    await page.locator('#pref-language').selectOption('en');
    await expect(page.locator('#modalTitle')).toHaveText('Desktop settings');
    await matchingPages('wide-en');
    await category('Fonts and language');
    await page.locator('#pref-language').selectOption('zh-CN');
    await expect(page.locator('#modalTitle')).toHaveText('桌面设置');
    await category('快捷键与系统入口');
    await expect(page.locator('#pref-notifications')).toHaveAttribute('role','switch');
    await page.locator('#pref-notifications').press('Space');
    await expect(page.locator('#pref-notifications')).toBeChecked();
    await expect(status()).toHaveAttribute('data-state','success');
    await expect(page.locator('#pref-notifications')).toBeFocused();
    await page.locator('#globalShortcut').fill('not a shortcut');
    await button('保存快捷键').click();
    await expect(status()).toHaveAttribute('data-state','error');
    await expect(status()).toContainText('Ctrl+Alt+Space');
    await category('账号与连接');
    await page.locator('#preferencesProviders').click();
    await button('＋ 添加供应商').click();
    const url = field('API 地址');
    const key = field('API 密钥');
    await field('供应商 ID').fill('v18-local');
    await field('显示名称').fill('本地测试供应商');
    await url.fill('http://not-local.example/v1');
    await expect(url).toHaveAttribute('aria-invalid','true');
    const advanced = modal().locator('.connection-advanced');
    await expect(advanced).not.toHaveAttribute('open','');
    await expect(modal().locator('.connection-address-error')).toContainText('HTTPS');
    await url.fill(fixture.baseUrl);
    await field('API 协议').selectOption('openai-responses');
    await advanced.locator('summary').press('Enter');
    await expect(modal().locator('.connection-preview')).toContainText('/v1/responses');
    await expect(modal().locator('.connection-preview')).toBeVisible();
    await expect(url).not.toHaveAttribute('aria-invalid','true');
    await advanced.locator('summary').press('Enter');
    await key.fill('fixture-invalid');
    await button('获取可用模型').click();
    await expect(status()).toHaveAttribute('data-state','error');
    await expect(status()).toContainText(/401|鉴权|认证/i);
    await expect(field('显示名称')).toHaveValue('本地测试供应商');
    await shot('02-provider-auth-error');
    await key.fill(fixture.apiKey);
    await button('获取可用模型').click();
    await expect(status()).toContainText('发现 1 个模型');
    await field('搜索供应商模型').fill('no-such-model');
    await expect(modal()).toContainText('没有匹配的模型');
    await field('搜索供应商模型').clear();
    await modal().getByRole('checkbox',{name:fixture.model,exact:true}).check();
    await button('编辑模型 '+fixture.model).click();
    await page.getByRole('dialog',{name:'模型配置'}).getByLabel('显示名称',{exact:true}).fill('同名模型');
    await button('保存模型').click();
    await button('保存供应商').click();
    await expect(status()).toHaveAttribute('data-state','success');
    await expect(status()).toContainText('供应商已保存');
    await expect(key).toHaveValue('');
    await expect(advanced).not.toHaveAttribute('open','');
    await expect(advanced.locator('input[readonly]')).toHaveValue('v18-local');
    await expect(modal().locator('.connection-nav-item[data-id=v18-local]')).toHaveAttribute('aria-current','true');
    await expect(modal().locator('.connection-test-actions button:enabled').first()).toBeFocused();
    await shot('03-provider-saved');
    await button('返回').click();
    await expect(page.locator('#preferencesProviders')).toBeFocused();

    await category('外观与阅读');
    await page.locator('#pref-theme').selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await page.locator('#pref-contrast').selectOption('high');
    await expect(page.locator('html')).toHaveAttribute('data-high-contrast','true');
    const contrast = await page.locator('#pref-theme').evaluate(node => {
      const style=getComputedStyle(node);
      const luminance=color=>color.match(/[0-9.]+/g).slice(0,3).map(value=>Number(value)/255)
        .map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4)
        .reduce((total,value,index)=>total+value*[.2126,.7152,.0722][index],0);
      const [low,high]=[luminance(style.color),luminance(style.backgroundColor)].sort((a,b)=>a-b);
      return (high+.05)/(low+.05);
    });
    assert.ok(contrast >= 7,'high contrast settings selection');
    await page.locator('#pref-contrast').selectOption('standard');
    await expect(page.locator('html')).toHaveAttribute('data-high-contrast','false');
    await category('字体和语言');
    await page.locator('#pref-fontSize').selectOption('13.5');
    await viewport(750,590,13.5/10.5);
    await matchingPages('narrow-dark');
    await category('数据控制');
    await dialogFits();
    const memory = modal().locator('#privacy-memoryEnabled');
    await expect(memory).toHaveAttribute('role','switch');
    const wasChecked = await memory.isChecked();
    await memory.press('Space');
    await expect(modal().locator('.privacy-status')).toContainText('已保存');
    assert.notEqual(await memory.isChecked(),wasChecked);
    assert.equal(await page.evaluate(async () => (await window.cognix.privacy.info()).memoryEnabled),!wasChecked);
    await dialogFits();
    await shot('04-privacy-dark-130');
    await category('客户端维护');
    const inAppUpdate=await app.evaluate(({app})=>{
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
      const {ClientMaintenance}=load('./desktop/maintenance.cjs');
      let calls=0;
      if (app.isPackaged && load('node:fs').existsSync(app.getAppPath()+'/desktop/client-updates.cjs')) {
        const {ClientUpdates}=load('./desktop/client-updates.cjs');
        ClientUpdates.prototype.latest=async()=>{
          if (!calls++) throw Object.assign(new Error('Offline fixture'),{code:'offline'});
          return null;
        };
        return true;
      }
      ClientMaintenance.prototype.check=async () => {
        if (!calls++) return {release:{state:'offline'},source:{state:'offline'}};
        return {release:{state:'empty'},source:{state:'current',version:'0.22.0'}};
      };
    });
    await page.locator('#checkClientUpdate').click();
    await expect(modal().locator('.maintenance-status').first()).toHaveAttribute('data-state','error');
    await page.locator('#checkClientUpdate').click();
    await expect(modal().locator('.maintenance-status').first()).toContainText(inAppUpdate?'已是最新版本':'main 源码');
    await page.locator('#previewDiagnostics').click();
    await expect(page.locator('#diagnosticPreview')).toBeVisible({timeout:35000});
    const report=await page.locator('#diagnosticPreview').inputValue();
    for (const privateValue of [profile,fixture.apiKey,fixture.baseUrl,'v18-local']) assert.ok(!report.includes(privateValue));
    await shot('09-diagnostics-dark-130');
    await page.locator('#repairManageClis').click();
    await expect(page.locator('#preference-category-agents')).toHaveAttribute('aria-current','page');
    await button('返回').click();
    await expect(page.locator('#repairManageClis')).toBeFocused();
    await page.locator('#repairModelSettings').click();
    await expect(page.locator('#preference-category-providers')).toHaveAttribute('aria-current','page');
    await page.evaluate(async input => {
      await window.cognix.providers.save(input);
      await refreshProviderConnections();
    },{
      id:'v18-second',name:'第二个本地供应商',protocol:'openai-responses',baseUrl:fixture.baseUrl,apiKey:fixture.apiKey,
      models:[{id:fixture.model,name:'同名模型'}],
    });
    await button('返回').click();
    await expect(page.locator('#repairModelSettings')).toBeFocused();
    await expect(page.locator('#repairConnection option[value=v18-second]')).toHaveText('第二个本地供应商');
    await expect(page.locator('#diagnosticPreview')).toHaveValue(report);
    await category('数据控制');
    assert.equal(await memory.isChecked(),!wasChecked);
    await page.locator('#privacy-historyEnabled').uncheck();
    await expect(page.locator('html')).toHaveAttribute('data-history-enabled','false');
    await page.locator('#privacy-historyEnabled').check();
    await expect(page.locator('html')).toHaveAttribute('data-history-enabled','true');
    await category('账号与连接');
    await page.locator('#preferencesProviders').click();
    await expect(modal().locator('.connection-nav-item[data-id=v18-local]')).toBeVisible();
    await dialogFits();
    await shot('10-provider-dark-130');
    await button('返回').click();
    await app.evaluate(({ipcMain}) => {
      // A render fixture for a known upstream quota. The separate account test
      // leaves the real account IPC in place and checks the unknown SIWC quota.
      ipcMain.removeHandler('account-usage:read');
      ipcMain.handle('account-usage:read',() => ({ok:true,value:{name:'Codex 测试额度',account:'fixture@example.test',
        source:'native',state:'authorized',plan:'Fixture',windows:[{bucket:'Codex',period:'primary',usedPercent:36,
          durationMins:300,resetsAt:Date.now()+60000}],credits:[],balances:[],notes:[],checkedAt:Date.now()}}));
    });
    await page.locator('#preferencesUsage').click();
    await expect(modal().locator('meter')).toHaveJSProperty('value',36);
    await expect(modal()).toContainText('已使用 36%');
    await shot('11-usage-known-dark-130');
    await button('返回').click();
    await page.keyboard.press('Escape');
    await expect(modal()).not.toBeVisible();
    await expect(page.locator('#toggleSidebar')).toBeFocused();

    const models = await showChatModelList(page);
    await expect(models.locator('.picker-group-label')).toHaveText(['本地测试供应商','第二个本地供应商','Codex · CLI']);
    await expect(chatModelOption(models,'v18-second',fixture.model)).toBeVisible();
    await chatModelOption(models,'v18-local',fixture.model).click();
    await expect(page.locator('#currentModel')).toContainText('同名模型');

    async function command(name,heading) {
      await page.keyboard.press('Control+Shift+p');
      await modal().locator('#commandQuery').fill(name);
      await expect(modal().locator('#commandOptions [aria-selected=true]')).toContainText(name);
      await modal().locator('#commandQuery').press('Enter');
      await expect(modal().getByRole('heading',{name:heading,exact:true})).toBeFocused();
      await expect(modal().locator('.preference-nav [aria-controls]')).toHaveCount(9);
      await expect(modal().locator('.preference-nav [aria-current=page]')).toBeInViewport({ratio:0.99});
    }
    await command('隐私与数据','数据控制');
    await expect(memory).toBeEnabled();
    await page.keyboard.press('Escape');
    await command('帮助与诊断','客户端维护');
    await page.locator('#maintenanceGuide').click();
    await expect(modal()).toContainText('开始第一段对话');
    await button('帮助与诊断').click();
    await expect(page.locator('#maintenanceGuide')).toBeFocused();
    await page.keyboard.press('Escape');
    for (const [entry,id] of [['preferencesPrivacy','data'],['preferencesMaintenance','support']]) {
      await page.evaluate(entry => window.CognixPreferences.open(entry),entry);
      await expect(page.locator('#settings-section-'+id+'-title')).toBeFocused();
      await expect(page.locator('#preference-category-'+id)).toBeInViewport({ratio:0.99});
      await page.keyboard.press('Escape');
    }
    await page.keyboard.press('Control+,');
    await category('字体和语言');
    await page.locator('#pref-language').selectOption('en');
    await expect(page.locator('#modalTitle')).toHaveText('Desktop settings');
    await matchingPages('narrow-dark-en');
    assert.deepEqual(errors,[]);
    console.log('PASS Settings: identical bounds and navigation across all 9 categories in Chinese and English, wide/light and narrow/dark at 13.5 pt, storage paths and shared agent installation panel, provider validation and save, inline privacy persistence, maintenance diagnostics/update retry and return focus, command and legacy deep links, quota, high contrast and same-name model picker.');
  } finally {
    try {await app?.close();} finally {await fixture.close();}
    const directory = await fs.realpath(profile);
    if (path.dirname(directory)===temp && path.basename(directory).startsWith('cognix-v18-'))
      await fs.rm(directory,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

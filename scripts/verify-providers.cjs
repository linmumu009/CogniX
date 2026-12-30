'use strict';
const {showChatModelList,chatModelOption,chooseChatModel,manageChatModels,showChatEfforts} = require('./model-picker-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const connectionBaseline = process.argv.includes('--capture-connection-before');
const oldFields = connectionBaseline || process.argv.some(flag => ['--capture-before','--capture-inputs-before'].includes(flag));

// Exercise isolated desktop storage and the actual bundled Codex. Both local
// gateways advertise the same model, but each accepts only its own fixture key.
async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-provider-ui-'));
  const gateways = [];
  const errors = [];
  let app, win;
  const button = name => win.getByRole('button',{name,exact:true});
  const field = name => win.getByLabel(name,{exact:true});
  const advanced = () => win.locator('.connection-editor .connection-advanced');
  const disclosure = () => advanced().locator('summary');
  const preview = () => win.locator('.connection-editor .connection-preview');
  const activeProvider = () => win.locator('.connection-nav-item[aria-current=true]');
  const shots = process.env.COGNIX_PROVIDER_SCREENSHOTS;
  async function capture(name) {
    if (!shots) return;
    await fs.mkdir(shots,{recursive:true});
    await win.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const native = await app.browserWindow(win);
    try {
      await native.evaluate(async (window,file) => {
        const frame = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (frame.isEmpty()) throw new Error('Empty model workspace capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,frame.toPNG());
      },path.join(shots,name+'.png'));
    } finally {await native.dispose();}
  }
  async function launch() {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    win = await app.firstWindow();
    win.on('pageerror',e => errors.push(e.message));
    const window = await app.browserWindow(win);
    try {await window.evaluate(native => {native.unmaximize();native.setContentSize(1220,840);});}
    finally {await window.dispose();}
    await expect(win.locator('#pickModel')).toBeVisible();
  }
  async function openSettings() {
    if (process.argv.includes('--capture-before')) await win.locator('#connections').click();
    else {
      await win.locator('#desktopSettings').click();
      await win.locator('#preference-category-agents').click();
    }
    await win.locator('#manageProviders').click();
  }
  async function addGateway(id, gateway) {
    await expect(button('＋ 添加供应商')).toBeVisible();
    await button('＋ 添加供应商').click();
    await field('供应商 ID').fill(id);
    await field('显示名称').fill(id);
    await field('API 地址').fill(gateway.baseUrl);
    await field('API 协议').selectOption('openai-responses');
    await field('API 密钥').fill(gateway.apiKey);
    await expect(preview()).toContainText(gateway.baseUrl+'/responses');
    if (!oldFields) await expect(preview()).toBeHidden();
    await button('获取可用模型').click();
    await win.getByRole('checkbox',{name:gateway.model,exact:true}).check();
    await field('手动添加模型 ID').fill('manual-model');
    await button('添加模型').click();
    await button('保存供应商').click();
    if (oldFields) await expect(field('供应商 ID')).toHaveJSProperty('readOnly',true);
    else await expect(advanced().locator('input[readonly]')).toHaveValue(id);
    await expect(field('API 密钥')).toHaveValue('');
    await expect(win.locator('.connection-model-list')).toContainText('manual-model');
  }
  async function checkProviderSettings(gateway) {
    const list = () => win.evaluate(() => window.cognix.providers.list());
    const source = (await list()).find(row => row.id === 'fixture-a');
    const select = id => win.locator('.connection-nav-item[data-id="'+id+'"]').click();
    const save = button('保存供应商');
    const urls = win.locator('.connection-protocols input[type=url]');
    await button('＋ 添加供应商').click();
    await field('供应商 ID').fill('unused-draft');
    await select(source.id);
    await button('复制供应商').click();
    await expect(field('供应商 ID')).toHaveValue('fixture-a-copy');
    await expect(field('API 密钥')).toHaveValue('');
    await expect(win.locator('.connection-model-list')).toContainText('manual-model');
    await expect(urls).toHaveValue(gateway.baseUrl);
    await capture('provider-copy');
    await button('＋ 添加协议').click();
    await urls.last().fill(gateway.baseUrl+'/anthropic');
    await button('编辑模型 manual-model').click();
    const dialog = win.locator('.connection-model-dialog');
    const automatic = dialog.getByLabel('自动使用供应商的兼容协议');
    await automatic.uncheck();
    await dialog.getByLabel('OpenAI Responses').uncheck();
    await dialog.getByLabel('Anthropic Messages').uncheck();
    await button('保存模型').click();
    await expect(dialog).toContainText('至少选择一种协议');
    await dialog.getByLabel('Anthropic Messages').check();
    await expect(dialog.locator('.settings-feedback')).toBeEmpty();
    await capture('model-protocols');
    await button('保存模型').click();
    await expect(dialog).toHaveCount(0);
    await expect(win.locator('.connection-model').filter({hasText:'manual-model'})).toContainText('Messages');
    await win.locator('.connection-claude summary').click();
    await win.locator('.connection-claude select[data-role=main]').selectOption('manual-model');
    assert.ok(!(await list()).some(row => row.id === 'fixture-a-copy'));
    await save.click();
    await expect(activeProvider()).toHaveAttribute('data-id','fixture-a-copy');
    const saved = await list();
    const copy = saved.find(row => row.id === 'fixture-a-copy');
    assert.deepEqual(saved.find(row => row.id === source.id),source);
    assert.notEqual(copy.revision,source.revision);
    assert.equal(copy.hasKey,false);
    assert.deepEqual(copy.models.find(item=>item.id===gateway.model),source.models.find(item=>item.id===gateway.model));
    assert.deepEqual(copy.models.find(item=>item.id==='manual-model').protocols,['anthropic-messages']);
    await field('测试智能体').selectOption('codex');
    await expect(field('测试模型选择').locator('option[value=manual-model]')).toHaveCount(0);
    await field('测试智能体').selectOption('claude');
    await field('测试模型选择').selectOption('manual-model');
    await expect(field('测试协议')).toHaveValue('anthropic-messages');
    await field('测试智能体').selectOption('deepseek');
    await expect(field('测试协议').locator('option')).toHaveCount(1);
    assert.deepEqual(await win.evaluate(() => connectionCatalog.providers.filter(item =>
      (item.ownerId || item.id) === 'fixture-a-copy' && enabledModels(item).some(model => model.id === 'manual-model'))
      .map(item => item.protocol)),['anthropic-messages']);
    const switched = await win.evaluate(({id,revision,model}) => {
      const defaults = state.modelDefaults.codex;
      const origin = {harness:'codex',model,providerId:id,providerRevision:revision};
      try {
        state.modelDefaults.codex = origin;
        const claude = modelRouteForHarness(origin,'claude');
        const back = modelRouteForHarness({...claude,harness:'claude'},'codex');
        return [claude.model,chatConnection(claude.providerId).protocol,back.model,back.providerId];
      } finally {
        if (defaults) state.modelDefaults.codex = defaults;
        else delete state.modelDefaults.codex;
      }
    },{id:copy.id,revision:copy.revision,model:gateway.model});
    assert.deepEqual(switched,['manual-model','anthropic-messages',gateway.model,copy.id]);
    await button('编辑模型 manual-model').click();
    await automatic.check();
    await button('保存模型').click();
    await expect(dialog).toHaveCount(0);
    await field('测试智能体').selectOption('codex');
    await field('测试模型选择').selectOption('manual-model');
    await button('复制供应商').click();
    await expect(urls).toHaveCount(2);
    await button('移除协议').first().click();
    await expect(field('API 协议')).toHaveValue('anthropic-messages');
    await expect(urls).toHaveValue(gateway.baseUrl+'/anthropic/v1');
    await button('放弃副本').click();
    await expect(activeProvider()).toHaveAttribute('data-id',copy.id);
    await select(source.id);
    await button('复制供应商').click();
    await expect(field('供应商 ID')).toHaveValue('fixture-a-copy-2');
    await button('放弃副本').click();
    await expect(activeProvider()).toHaveAttribute('data-id',source.id);
    await button('＋ 添加供应商').click();
    await expect(field('供应商 ID')).toHaveValue('unused-draft');
    const hint=win.locator('.connection-protocol-hint');
    await field('供应商预设').selectOption('deepseek');
    await field('API 协议').selectOption('openai-responses');
    await expect(urls).toHaveValue('https://api.deepseek.com');
    await expect(preview()).toHaveText('https://api.deepseek.com/responses');
    await expect(hint).toContainText('DeepSeek 支持 Chat、Responses 和 Messages');
    await capture('deepseek-protocols');
    await urls.fill('https://gateway.example/team/v1');
    await expect(hint).toContainText('网关文档');
    await field('供应商预设').selectOption('dashscope');
    await expect(hint).toContainText('百炼支持 Chat、Responses 和 Messages');
    await expect(field('供应商预设').locator('option[value^=dashscope]')).toHaveCount(1);
    await field('API 协议').selectOption('anthropic-messages');
    await expect(urls).toHaveValue('https://dashscope.aliyuncs.com/apps/anthropic');
    await field('API 协议').selectOption('openai-responses');
    await expect(urls).toHaveValue('https://dashscope.aliyuncs.com/compatible-mode/v1');
    await save.click();
    await expect(activeProvider()).toHaveAttribute('data-id','unused-draft');
    await expect(hint).toContainText('百炼支持');
    await expect(button('测试模型')).toBeDisabled();
    assert.deepEqual((await list()).find(row => row.id === 'unused-draft').models,[]);
    await button('＋ 添加协议').click();
    await field('附加协议').selectOption('gemini');
    await urls.last().fill('https://dashscope.aliyuncs.com/v1beta');
    await expect(hint).toContainText('百炼官方文档暂未列出 Gemini API');
    const compatible=win.locator('.connection-protocols').getByText(/兼容的智能体/);
    await expect(compatible).toContainText('Codex');
    await expect(compatible).not.toContainText('Gemini CLI');
    await button('移除协议').click();
    await expect(hint).toContainText('百炼支持');
    await field('手动添加模型 ID').fill('local-model');
    await button('添加模型').click();
    await save.click();
    await expect(button('测试模型')).toBeEnabled();
    await capture('provider-overview');
    // Restore the Messages-only model after testing automatic selection.
    await select(copy.id);
    await button('编辑模型 manual-model').click();
    await automatic.uncheck();
    await dialog.getByLabel('OpenAI Responses').uncheck();
    await dialog.getByLabel('Anthropic Messages').check();
    await button('保存模型').click();
    await expect(dialog).toHaveCount(0);
    await win.locator('#closeModal').click();
    const messages=(await list()).find(row=>row.ownerId===copy.id && row.protocol==='anthropic-messages');
    async function picker(harness,route) {
      await win.evaluate(async ({harness,route,model})=>{
        closeModal();
        await refreshProviderConnections();
        newChat();
        Object.assign(selected(),{harness,providerId:route.id,providerRevision:chatConnection(route.id).revision,model});
        render();
        editModel('models');
      },{harness,route,model:gateway.model});
      return win.locator('#modal[open] .chat-model-picker[data-page=models]');
    }
    const claude=await picker('claude',messages);
    const original=chatModelOption(claude,source.id,gateway.model);
    await expect(original).toBeDisabled();
    await expect(original).toHaveAccessibleName(/需要 Messages/);
    await expect(chatModelOption(claude,messages.id,gateway.model)).toHaveAttribute('aria-pressed','true');
    await expect(chatModelOption(claude,'fixture-b',gateway.model)).toBeDisabled();
    await expect(chatModelOption(claude,copy.id,gateway.model)).toHaveCount(0);
    await capture('claude-copy-picker');
    const search=claude.getByRole('searchbox');
    await search.fill(source.id);
    await expect(original).toBeDisabled();
    await search.press('ArrowDown');
    await expect(chatModelOption(claude,messages.id,gateway.model)).toBeFocused();
    await search.press('Enter');
    await expect(claude).toHaveCount(0);
    assert.equal(await win.evaluate(()=>selected().providerId),messages.id);
    const codex=await picker('codex',source);
    await expect(chatModelOption(codex,source.id,gateway.model)).toBeEnabled();
    await expect(chatModelOption(codex,copy.id,gateway.model)).toBeEnabled();
    await expect(chatModelOption(codex,copy.id,'manual-model')).toBeDisabled();
    const deepseek=await picker('deepseek',source);
    await expect(chatModelOption(deepseek,copy.id,'manual-model')).toHaveCount(0);
    await expect(chatModelOption(deepseek,messages.id,'manual-model')).toBeEnabled();
    await expect(chatModelOption(deepseek,copy.id,gateway.model)).toBeEnabled();
    await expect(chatModelOption(deepseek,messages.id,gateway.model)).toBeEnabled();
    await capture('multiple-routes-picker');
  }
  async function send(message,reply) {
    await win.locator('#prompt').fill(message);
    await win.locator('#send').click();
    await expect(win.locator('#messages .message-content').last()).toContainText(reply,{timeout:60000});
    await expect(win.locator('#send')).toHaveAttribute('aria-label','发送消息');
    // Use the same flush path as app shutdown before reading persisted history.
    const data = await win.evaluate(async () => {
      await save(true);
      return window.cognix.loadState();
    });
    return data.chats.find(c => c.id === data.selected).messages.at(-1);
  }
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      theme:'dark',language:'zh-CN',tray:false,pet:false,notifications:false,hotkey:'',motion:'reduced',
    }));
    const metadata={context_window:48000,max_input_tokens:32000,input_modalities:['text','image','pdf'],
      supported_reasoning_levels:[{effort:'low'},{effort:'high'}]};
    gateways.push(await startProviderFixture('openai-responses','v1',undefined,undefined,metadata),await startProviderFixture());
    const [a,b] = gateways;
    await launch(); await openSettings();
    await addGateway('fixture-a',a); await addGateway('fixture-b',b);
    if (process.argv.includes('--configuration-only')) {
      await checkProviderSettings(a);
      assert.deepEqual(errors,[]);
      console.log('Provider presets, independent drafts, duplication and per-model protocols passed.');
      return;
    }
    if (connectionBaseline) {
      await win.locator('.connection-nav-item[data-id="fixture-a"]').click();
      await win.locator('.connection-form h3').scrollIntoViewIfNeeded();
      await expect(preview()).toBeVisible();
      await capture('connection-before');
      return;
    }
    await win.locator('#closeModal').click();
    await win.locator('#desktopSettings').click();
    if (!process.argv.includes('--capture-before')) await win.locator('#preference-category-account').click();
    await win.locator('#preferencesProviders').click();
    if (process.argv.includes('--capture-before')) {
      await win.locator('.connection-nav-item[data-id="fixture-a"]').click();
      await capture('before-directory');
      const oldEditor = win.locator('.connection-model-caps').first();
      await oldEditor.locator('summary').click();
      await oldEditor.locator('.connection-levels').scrollIntoViewIfNeeded();
      await capture('before-model-editor');
      return;
    }
    const workspace = win.locator('.model-settings-workspace');
    const modelRow = workspace.locator('.connection-model').filter({has:button('编辑模型 '+a.model)});
    const edit = modelRow.getByRole('button',{name:'编辑模型 '+a.model,exact:true});
    const detail = win.getByRole('dialog',{name:'模型配置',exact:true});
    const toggle = modelRow.getByRole('switch',{name:'启用模型 '+a.model,exact:true});
    const imageInput = detail.getByRole('checkbox',{name:'图片',exact:true});
    const pdfInput = detail.getByRole('checkbox',{name:'PDF 原件',exact:true});
    const resetInputs = detail.getByRole('button',{name:'重置为未知',exact:true});
    const editManual = workspace.getByRole('button',{name:'编辑模型 manual-model',exact:true});
    if (process.argv.includes('--capture-inputs-before')) {
      await editManual.click();
      await detail.getByText('输入能力与推理',{exact:true}).click();
      await expect(detail.getByRole('combobox',{name:'图像输入',exact:true})).toHaveValue('');
      await capture('model-inputs-before');
      return;
    }
    await expect(workspace.locator('[aria-current=page]')).toHaveText('模型设置');
    if (!oldFields) {
      await expect(workspace.locator('.connection-nav-item[data-id="chatgpt:signin"]')).toBeVisible();
      await expect(disclosure()).toBeVisible();
      await expect(advanced()).not.toHaveAttribute('open','');
      await expect(button('获取可用模型')).toBeVisible();
      await expect(button('测试模型')).toBeVisible();
      await win.locator('.connection-form h3').scrollIntoViewIfNeeded();
      await capture('connection-dark');
      await disclosure().press('Enter');
      await expect(disclosure()).toBeFocused();
      await expect(preview()).toHaveText(a.baseUrl+'/responses');
      await expect(preview()).toBeVisible();
      await expect(field('供应商 ID')).toHaveJSProperty('readOnly',true);
      await expect(field('清除已保存的密钥')).not.toBeChecked();
      await win.evaluate(() => window.cognix.desktop.update({theme:'light'}));
      await expect(win.locator('html')).toHaveAttribute('data-color-theme','light');
      const native = await app.browserWindow(win);
      try {
        await native.evaluate(window => {window.setMinimumSize(300,300);window.setContentSize(550,690);});
        await expect.poll(() => win.evaluate(() => innerWidth)).toBeLessThanOrEqual(550);
        await preview().scrollIntoViewIfNeeded();
        const fits = await advanced().evaluate(node => node.scrollWidth<=node.clientWidth+1);
        assert.ok(fits,'Advanced connection must fit the narrow settings pane');
        await capture('connection-advanced-narrow');
        await native.evaluate(window => window.setContentSize(1220,840));
        await expect.poll(() => win.evaluate(() => innerWidth)).toBeGreaterThan(1000);
        await win.locator('.connection-form h3').scrollIntoViewIfNeeded();
        await capture('connection-advanced-light');
      } finally {await native.dispose();}
      await win.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
      await expect(win.locator('html')).toHaveAttribute('data-color-theme','dark');
      await disclosure().press('Space');
      await expect(preview()).toBeHidden();
    }
    await expect(modelRow).toContainText('48K');
    await expect(modelRow).toContainText('图像');
    await expect(modelRow).toContainText('PDF');
    await expect(toggle).toBeChecked();
    await capture('after-directory');
    await edit.press('Enter');
    await expect(detail).toBeVisible();
    await expect(imageInput).toBeInViewport({ratio:1});
    await expect(imageInput).toBeChecked();
    await expect(pdfInput).toBeChecked();
    await expect(detail.getByLabel('最大输入 token 数',{exact:true})).toHaveValue('32000');
    await capture('after-model-editor');
    await imageInput.click();
    await detail.getByLabel('显示名称',{exact:true}).fill('应被取消的名称');
    await win.keyboard.press('Escape');
    await expect(detail).toBeHidden(); await expect(edit).toBeFocused();
    await expect(modelRow).not.toContainText('应被取消的名称');

    await edit.click();
    await expect(imageInput).toBeChecked();
    await detail.getByLabel('显示名称',{exact:true}).fill('本地对话模型');
    await button('保存模型').click();
    await expect(edit).toBeFocused();
    await expect(modelRow).toContainText('本地对话模型');
    const saved = await win.evaluate(async () => (await window.cognix.providers.list()).find(p => p.id === 'fixture-a'));
    assert.equal(saved.models.find(m=>m.contextWindow===48000).name,'本地对话模型');
    await capture('after-model-saved');

    const savedManual = () => win.evaluate(async () => (await window.cognix.providers.list())
      .find(provider => provider.id === 'fixture-a').models.find(model => model.id === 'manual-model'));
    await editManual.click();
    await expect(imageInput).toHaveJSProperty('indeterminate',true);
    await expect(pdfInput).toHaveJSProperty('indeterminate',true);
    await detail.getByRole('button',{name:'保存模型'}).click();
    await expect(editManual).toBeFocused();
    assert.equal(Object.hasOwn(await savedManual(),'imageInput'),false);
    await editManual.click();
    await imageInput.click();
    await expect(imageInput).toBeChecked();
    await expect(imageInput).toHaveJSProperty('indeterminate',false);
    await expect(pdfInput).toHaveJSProperty('indeterminate',true);
    await capture('model-inputs-one-click');
    await detail.getByRole('button',{name:'保存模型'}).click();
    await expect(editManual).toBeFocused();
    const once = await savedManual();
    assert.equal(once.imageInput,true);
    assert.equal(Object.hasOwn(once,'pdfInput'),false);
    await editManual.click();
    await expect(imageInput).toBeChecked();
    await imageInput.press('Space');
    await pdfInput.click();
    await detail.getByRole('button',{name:'保存模型'}).click();
    await expect(editManual).toBeFocused();
    const changedInputs = await savedManual();
    assert.equal(changedInputs.imageInput,false);
    assert.equal(changedInputs.pdfInput,true);
    await editManual.click();
    await expect(imageInput).not.toBeChecked();
    await expect(imageInput).toHaveJSProperty('indeterminate',false);
    await expect(pdfInput).toBeChecked();
    await resetInputs.click();
    await expect(imageInput).toHaveJSProperty('indeterminate',true);
    await expect(pdfInput).toHaveJSProperty('indeterminate',true);
    await detail.getByRole('button',{name:'保存模型'}).click();
    await expect(editManual).toBeFocused();
    const reset = await savedManual();
    assert.equal(Object.hasOwn(reset,'imageInput'),false);
    assert.equal(Object.hasOwn(reset,'pdfInput'),false);
    const native = await app.browserWindow(win);
    try {
      await native.evaluate(window => {window.setContentSize(690,640);window.webContents.setZoomFactor(1.3);});
      await expect(workspace).toBeVisible();
      await expect.poll(() => win.locator('#modal').evaluate(node => {
        const bounds = node.getBoundingClientRect();
        return node.scrollWidth <= node.clientWidth + 1 && bounds.right <= innerWidth + 1 &&
          bounds.bottom <= innerHeight + 1;
      })).toBe(true);
      await capture('after-narrow');
      await modelRow.evaluate(row => row.scrollIntoView({block:'center'}));
      await expect(modelRow.getByRole('switch')).toBeInViewport({ratio:1});
      await capture('after-narrow-directory');
      await native.evaluate(window => {window.webContents.setZoomFactor(1);window.setContentSize(1220,840);});
    } finally {await native.dispose();}
    await button('返回').click(); await expect(win.locator('#preferencesProviders')).toBeFocused();
    await win.locator('#closeModal').click();await chooseChatModel(win,'fixture-a',a.model);
    await (await showChatEfforts(win)).locator('[data-effort=low]').click();
    await win.locator('#pickModel').press('Enter');
    await button('设为新对话默认').click();
    await button('已设为新对话默认').waitFor();
    await win.keyboard.press('Escape');
    const first = await send('FIRST-A','COGNIX-OK-1');
    assert.equal(first.providerId,'fixture-a');
    assert.equal(first.reasoningEffort,'low');
    assert.equal(a.requests.at(-1).reasoning.effort,'low');
    assert.ok(first.sessionId);
    const resumed = await send('RESUME-A','COGNIX-OK-2');
    assert.equal(resumed.sessionId, first.sessionId);
    assert.equal(a.requests.at(-1).reasoning.effort,'low');
    assert.equal(b.requests.length,0);
    await capture('after-reply');
    await manageChatModels(win);
    await toggle.press('Space');
    await expect(toggle).not.toBeChecked();
    await expect(workspace.locator('.connection-form').getByRole('status')).toHaveText('模型已停用。');
    await capture('after-disabled');
    await button('返回').click();
    const candidates=win.locator('.chat-model-picker[data-page=models]');
    await expect(chatModelOption(candidates,'fixture-a',a.model)).toHaveCount(0);
    await expect(chatModelOption(candidates,'fixture-a','manual-model')).toBeVisible();
    await assert.rejects(win.evaluate(({providerId,providerRevision,model}) =>
      window.cognix.schedules.save({harness:'codex',providerId,providerRevision,model}),
    {providerId:'fixture-a',providerRevision:saved.revision,model:a.model}),/计划任务的模型已停用/);
    await capture('after-picker-disabled');
    await win.keyboard.press('Escape');
    await win.keyboard.press('Escape');
    await expect(win.locator('#currentModelName')).toHaveText('本地对话模型');
    await win.locator('#prompt').fill('DISABLED-MUST-NOT-SEND');
    await win.locator('#send').click();
    await expect(win.locator('#composerRouteText')).toHaveText('当前模型已停用。');
    assert.equal(a.requests.length,2);
    await win.locator('#prompt').clear();
    await win.evaluate(() => window.cognix.privacy.update({historyEnabled:false}));
    await expect(win.locator('#historyOffCompose')).toBeVisible();
    await win.locator('#newChat').click();
    const temporaryModel = win.locator('#temporaryModel');
    await expect(win.locator('#temporaryStatus')).toHaveText('先前的模型已停用，请选择一个启用的模型。');
    await expect(temporaryModel).toHaveValue('');
    assert.equal(await temporaryModel.locator('option[value="'+a.model+'"]').count(),0);
    await expect(temporaryModel.locator('option[value=manual-model]')).toHaveCount(1);
    await win.locator('#temporaryPrompt').fill('TEST DISABLED DEFAULT');
    await expect(win.locator('#temporarySend')).toBeDisabled();
    await capture('after-temporary-disabled');
    await win.locator('#endTemporary').click();
    await win.evaluate(() => window.cognix.privacy.update({historyEnabled:true}));
    await expect(win.locator('#composer')).toBeVisible();
    await openSettings();
    await toggle.press('Space');
    await expect(toggle).toBeChecked();
    await expect(workspace.locator('.connection-form').getByRole('status')).toHaveText('模型已启用。');
    await capture('after-reenabled');
    await win.locator('#closeModal').click();
    await expect(chatModelOption(await showChatModelList(win),'fixture-a',a.model)).toContainText('本地对话模型');
    await chooseChatModel(win,'fixture-b',a.model);await button('打开空白对话').click();
    const second = await send('FIRST-B','COGNIX-OK-1');
    assert.equal(second.providerId,'fixture-b'); assert.ok(second.sessionId);
    assert.notEqual(second.sessionId, first.sessionId);
    assert.doesNotMatch(JSON.stringify(b.requests[0].input),/FIRST-A|RESUME-A/);
    assert.equal(a.requests.length,2);
    await app.close();app=null;
    await launch(); await expect(win.locator('#currentModel')).toContainText('fixture-b');
    await openSettings();
    await win.locator('.connection-nav-item[data-id="fixture-b"]').click();
    await button('获取可用模型').click();
    await expect(win.getByRole('checkbox',{name:b.model,exact:true})).toBeChecked();
    await expect(win.locator('.connection-model-list')).toContainText('manual-model');
    await button('保存供应商').click();await expect(field('API 密钥')).toHaveValue('');
    await win.locator('#closeModal').click();
    const again = await send('AFTER-RESTART','COGNIX-OK-2');
    assert.equal(again.sessionId,second.sessionId);
    await win.locator('#newChat').click();
    await expect(win.locator('#currentProvider')).toContainText('fixture-a');
    await expect(win.locator('#currentEffort')).toHaveText('低');
    const stored=await win.evaluate(()=>window.cognix.loadState());
    assert.ok(stored.chats.some(chat=>chat.messages.some(message=>message.sessionId===first.sessionId && message.reasoningEffort==='low')));

    await openSettings();
    await button('＋ 添加供应商').press('Enter');
    await field('供应商 ID').fill('inline-test');
    await field('显示名称').fill('新连接验收');
    await field('API 地址').fill(a.baseUrl);
    await field('API 协议').selectOption('openai-responses');
    await field('API 密钥').fill(a.apiKey);
    await field('手动添加模型 ID').fill('unlisted-model');
    await field('手动添加模型 ID').press('Enter');
    a.failNextCatalog();
    await button('获取可用模型').click();
    await expect(button('重试获取可用模型')).toBeEnabled();
    await expect(win.locator('.connection-catalog .settings-feedback')).toHaveAttribute('data-state','error');
    await expect(win.locator('.connection-model-list')).toContainText('unlisted-model');
    await expect(field('显示名称')).toHaveValue('新连接验收');
    await capture('api-catalog-retry');
    await button('重试获取可用模型').press('Enter');
    await win.getByRole('checkbox',{name:a.model,exact:true}).check();
    const runTest = button('测试模型');
    await expect(runTest).toBeDisabled();
    await button('保存供应商').press('Enter');
    await expect(win.locator('.connection-nav-item[data-id="inline-test"]')).toHaveAttribute('aria-current','true');
    await expect(field('API 密钥')).toHaveValue('');
    await expect(runTest).toBeFocused();
    await field('测试模型选择').selectOption(a.model);
    await field('测试智能体').selectOption('codex');
    const requestsBeforeTest = a.requests.length;
    await runTest.press('Enter');
    const testResult = win.locator('.connection-test .settings-feedback');
    await expect(testResult).toContainText('Codex 已收到模型回复',{timeout:65000});
    await expect(testResult).toBeInViewport({ratio:1});
    const resultVisible = await testResult.evaluate(result => {
      const footer = result.closest('form').querySelector('.connection-save');
      return result.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top + 1;
    });
    assert.ok(resultVisible,'The settings actions must not cover the model test result.');
    assert.equal(a.requests.length,requestsBeforeTest+1);
    assert.equal(a.requests.at(-1).model,a.model);
    assert.equal(a.requests.at(-1).reasoning?.effort,'high');
    await expect(win.locator('#modal')).toBeVisible();
    await capture('api-connection-test');
    await field('显示名称').fill('尚未保存');
    await expect(runTest).toBeDisabled();
    await win.locator('.connection-nav-item[data-id="fixture-a"]').click();
    await win.locator('.connection-nav-item[data-id="inline-test"]').click();
    await expect(field('显示名称')).toHaveValue('尚未保存');
    await expect(runTest).toBeDisabled();

    const inlineProvider = async () => (await win.evaluate(() => window.cognix.providers.list())).find(row => row.id==='inline-test');
    const original = await inlineProvider();
    const keyInput = field('API 密钥');
    const clear = field('清除已保存的密钥');
    const saveProvider = button('保存供应商');
    await field('显示名称').fill(original.name);
    await field('API 地址').fill(b.baseUrl);
    await saveProvider.click();
    await expect(win.locator('.connection-save [data-state=error]')).toContainText('API 地址已变化');
    assert.deepEqual(await inlineProvider(),original);
    await field('API 地址').fill(original.baseUrl);
    await disclosure().press('Enter');
    await clear.check();
    await disclosure().press('Enter');
    await expect(disclosure()).toContainText('保存后清除密钥');
    assert.equal((await inlineProvider()).hasKey,true);
    await win.locator('#closeModal').click();

    const draft = '保留这个草稿，然后从模型设置返回。';
    await win.locator('#prompt').fill(draft);
    const list = await showChatModelList(win);
    await list.locator('.picker-search').fill('fixture-a');
    await manageChatModels(win);
    await expect(activeProvider()).toHaveAttribute('data-id','fixture-a');
    await win.locator('.connection-nav-item[data-id="inline-test"]').click();
    await expect(advanced()).not.toHaveAttribute('open','');
    await disclosure().press('Enter');
    await expect(clear).not.toBeChecked();
    await clear.check();
    await disclosure().press('Enter');
    await saveProvider.click();
    await expect(win.locator('.connection-save [data-state=success]')).toContainText('供应商已保存');
    assert.equal((await inlineProvider()).hasKey,false);
    await disclosure().press('Enter');
    await expect(clear).toHaveCount(0);
    await keyInput.fill(a.apiKey);
    await saveProvider.click();
    await expect(keyInput).toHaveValue('');
    assert.equal((await inlineProvider()).hasKey,true);
    await button('返回').click();
    await expect(list.locator('.picker-search')).toHaveValue('fixture-a');
    await expect(list.locator('.picker-provider-settings')).toBeFocused();
    await expect(chatModelOption(list,'fixture-a',a.model)).toHaveAttribute('aria-pressed','true');
    await win.keyboard.press('Escape');
    await win.keyboard.press('Escape');
    await expect(win.locator('#prompt')).toHaveValue(draft);
    await expect(win.locator('#currentEffort')).toHaveText('低');
    // Configure Messages first. The order in the provider form must not
    // determine which endpoint is used when returning to Qwen Code.
    await openSettings();
    await button('＋ 添加供应商').click();
    await field('供应商 ID').fill('dual');
    await field('API 协议').selectOption('anthropic-messages');
    await field('API 地址').fill(a.baseUrl+'/anthropic');
    await button('＋ 添加协议').click();
    await win.locator('.connection-routes input').fill(a.baseUrl);
    await field('API 密钥').fill(a.apiKey);
    for (const model of [a.model,'fast-model']) {
      await field('手动添加模型 ID').fill(model);
      await field('手动添加模型 ID').press('Enter');
    }
    await win.locator('.connection-claude summary').click();
    await field('Haiku').selectOption('fast-model');
    await field('主模型使用 1M 上下文').check();
    await saveProvider.click();
    await expect(activeProvider()).toHaveAttribute('data-id','dual');
    const testProtocols = () => field('测试协议').locator('option').evaluateAll(items => items.map(item => item.value));
    await field('测试智能体').selectOption('codex');
    assert.deepEqual(await testProtocols(),['openai-responses']);
    await expect(field('测试协议')).toHaveValue('openai-responses');
    await field('测试智能体').selectOption('claude');
    assert.deepEqual(await testProtocols(),['anthropic-messages']);
    await expect(field('测试协议')).toHaveValue('anthropic-messages');
    await field('测试智能体').selectOption('deepseek');
    await expect(field('测试协议').locator('option')).toHaveCount(2);
    await field('测试协议').selectOption('openai-responses');
    await button('检测网络').click();
    await expect(testResult).toContainText('网络可达');
    const routes = await win.evaluate(model => {
      const source = chatConnection('dual');
      const cc = {providerId:source.id,providerRevision:source.revision,harness:'claude',model};
      const qwen = modelRouteForHarness(cc,'qwen');
      const back = modelRouteForHarness({...qwen,harness:'qwen'},'claude');
      const dsh = modelRouteForHarness({...qwen,harness:'qwen'},'deepseek');
      const repaired = modelRouteForHarness({...qwen,harness:'claude'},'claude');
      const stale = modelRouteForHarness({...qwen,providerRevision:'changed',harness:'claude'},'claude');
      return [chatConnection(qwen.providerId).protocol,back.providerId,back.model,source.claude,
        chatConnection(dsh.providerId).protocol,repaired.providerId,stale.providerRevision];
    },a.model);
    assert.deepEqual(routes,['openai-responses','dual',a.model,{haiku:'fast-model',longContext:true},
      'openai-responses','dual','changed']);
    // An agent can speak more protocols than a particular deployed model.
    const snapshot=await win.evaluate(() => {
      const model='deepseek-v4.1-flash-1214', baseUrl='https://dashscope.aliyuncs.com';
      const owner={id:'fixture-bailian',revision:'r',models:[{id:model},{id:'custom'}],name:'Bailian',kind:'api',
        protocol:'openai-responses',baseUrl:baseUrl+'/compatible-mode/v1',
        routes:[{protocol:'gemini',baseUrl:baseUrl+'/v1beta'}]};
      const extra={...owner,...owner.routes[0],id:'extra-gemini',ownerId:owner.id};
      connectionCatalog.providers.push(owner,extra);
      try {
        const root=document.createElement('div');
        providerEditor(root,owner,()=>{},'','deepseek');
        const [models,agent,protocol]=root.querySelectorAll('.connection-test select');
        const selected=()=>[agent.value,models.value,...[...protocol.options].map(item=>item.value)];
        const first=selected();
        models.value='custom';
        models.dispatchEvent(new Event('change',{bubbles:true}));
        const switched=modelRouteForHarness({harness:'codex',providerId:owner.id,providerRevision:'r',model},'deepseek');
        return [first,selected(),switched.providerId,enabledModels(extra).map(item=>item.id)];
      } finally {connectionCatalog.providers.splice(-2);}
    });
    assert.deepEqual(snapshot,[['deepseek','deepseek-v4.1-flash-1214','openai-responses'],
      ['deepseek','custom','openai-responses','gemini'],'fixture-bailian',['custom']]);
    const forms=await win.evaluate(() => {
      const inspect = id => {
        const root=document.createElement('div');
        providerEditor(root,null,()=>{},'',id);
        const protocols=root.querySelector('.connection-protocols .connection-pair select');
        return [...protocols.options].map(option=>option.value);
      };
      const initial=availability.get('qwen');
      try {
        availability.set('qwen',{...initial,version:'1.0.0-preview.1'});
        return ['codex','claude','gemini','qwen','stepcode','deepseek'].map(inspect);
      } finally {if (initial) availability.set('qwen',initial); else availability.delete('qwen');}
    });
    assert.deepEqual(forms,[['openai-responses'],['anthropic-messages'],['gemini'],['openai-chat','openai-responses'],
      ['openai-chat','openai-responses','anthropic-messages'],['openai-chat','openai-responses','anthropic-messages','gemini']]);
    await checkProviderSettings(a);
    assert.deepEqual(errors,[]);
    console.log('Provider workspace, model editor, catalog retry, Codex test, credentials, return to chat and restart passed.');
  } catch (error) {
    if (errors.length) console.error(errors);
    if (win && !win.isClosed()) await capture('failure');
    throw error;
  } finally {
    if (app) await app.close();
    for (const gateway of gateways) await gateway.close();
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-provider-ui-')) {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:3});
    }
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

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
  const shots = process.env.COGNIX_PROVIDER_SCREENSHOTS;
  async function capture(name) {
    if (!shots) return;
    await fs.mkdir(shots,{recursive:true});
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
    await button('＋ 添加供应商').click();
    await field('供应商 ID').fill(id);
    await field('显示名称').fill(id);
    await field('API 地址').fill(gateway.baseUrl);
    await field('API 协议').selectOption('openai-responses');
    await field('API 密钥').fill(gateway.apiKey);
    await expect(win.locator('.connection-preview')).toContainText(gateway.baseUrl+'/responses');
    await button('获取可用模型').click();
    await win.getByRole('checkbox',{name:gateway.model,exact:true}).check();
    await field('手动添加模型 ID').fill('manual-model');
    await button('添加模型').click();
    await button('保存供应商').click();
    await expect(field('供应商 ID')).toHaveJSProperty('readOnly',true);
    await expect(field('API 密钥')).toHaveValue('');
    await expect(win.locator('.connection-model-list')).toContainText('manual-model');
  }
  async function choose(id) {
    await openAdvancedModelPicker(win);
    await field('模型连接').selectOption(id);
    await field('连接中的模型').selectOption(gateways[0].model);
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
      theme:'dark',language:'zh-CN',tray:false,pet:false,notifications:false,hotkey:'',
    }));
    const metadata={context_window:48000,max_input_tokens:32000,input_modalities:['text','image','pdf'],
      supported_reasoning_levels:[{effort:'low'},{effort:'high'}]};
    gateways.push(await startProviderFixture('openai-responses','v1',undefined,undefined,metadata),await startProviderFixture());
    const [a,b] = gateways;
    await launch(); await openSettings();
    await addGateway('fixture-a',a); await addGateway('fixture-b',b);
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
    await win.locator('#closeModal').click();await choose('fixture-a');
    await expect(win.locator('.model-limits')).toContainText('32,000');
    await field('思考强度').selectOption('low');
    await win.getByRole('checkbox',{name:'用于 Codex 的新对话'}).check();
    await button('测试模型').click();
    await expect(win.locator('.connection-status')).toContainText('已收到模型回复',{timeout:60000});
    await button('应用').click();
    const first = await send('FIRST-A','COGNIX-OK-2');
    assert.equal(first.providerId,'fixture-a');
    assert.equal(first.reasoningEffort,'low');
    assert.equal(a.requests.at(-1).reasoning.effort,'low');
    assert.ok(first.sessionId);
    const resumed = await send('RESUME-A','COGNIX-OK-3');
    assert.equal(resumed.sessionId, first.sessionId);
    assert.equal(a.requests.at(-1).reasoning.effort,'low');
    assert.equal(b.requests.length,0);
    await capture('after-reply');
    await openAdvancedModelPicker(win);
    await button('模型设置').click();
    await toggle.press('Space');
    await expect(toggle).not.toBeChecked();
    await expect(workspace.locator('.connection-form').getByRole('status')).toHaveText('模型已停用。');
    await capture('after-disabled');
    await button('返回').click();
    await expect(field('模型连接')).toHaveValue('fixture-a');
    await expect(field('连接中的模型')).toHaveValue('');
    await expect(field('连接中的模型')).toContainText('当前模型已停用');
    assert.equal(await field('连接中的模型').locator('option[value="'+a.model+'"]').count(),0);
    await assert.rejects(win.evaluate(({providerId,providerRevision,model}) =>
      window.cognix.schedules.save({harness:'codex',providerId,providerRevision,model}),
    {providerId:'fixture-a',providerRevision:saved.revision,model:a.model}),/计划任务的模型已停用/);
    await capture('after-picker-disabled');
    await win.locator('#closeModal').click();
    await expect(win.locator('#currentModelName')).toHaveText('本地对话模型');
    await win.locator('#prompt').fill('DISABLED-MUST-NOT-SEND');
    await win.locator('#send').click();
    await expect(win.getByText('当前模型已停用，请点击模型选择器重新选择。',{exact:true})).toBeVisible();
    assert.equal(a.requests.length,3);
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
    await choose('fixture-a');
    await expect(field('连接中的模型').locator('option[value="'+a.model+'"]')).toHaveText('本地对话模型 · '+a.model);
    await win.locator('#closeModal').click();
    await choose('fixture-b');await button('应用').click();await button('打开空白对话').click();
    const second = await send('FIRST-B','COGNIX-OK-1');
    assert.equal(second.providerId,'fixture-b'); assert.ok(second.sessionId);
    assert.notEqual(second.sessionId, first.sessionId);
    assert.doesNotMatch(JSON.stringify(b.requests[0].input),/FIRST-A|RESUME-A/);
    assert.equal(a.requests.length,3);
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
    await win.locator('#newChat').click();await openAdvancedModelPicker(win);
    await expect(field('模型连接')).toHaveValue('fixture-a');
    await expect(field('思考强度')).toHaveValue('low');
    await win.locator('#closeModal').click();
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
    const runTest = button('测试此连接');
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
    assert.deepEqual(errors,[]);
    console.log('Provider workspace, model editor and switches, in-place catalog retry, inline Codex test, session isolation and restart passed.');
  } finally {
    if (app) await app.close();
    for (const gateway of gateways) await gateway.close();
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-provider-ui-')) {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:3});
    }
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

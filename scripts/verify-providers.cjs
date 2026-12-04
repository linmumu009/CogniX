'use strict';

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
  async function launch() {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    win = await app.firstWindow();
    win.on('pageerror',e => errors.push(e.message));
    await win.setViewportSize({width:1220,height:840});
    await expect(win.locator('#pickModel')).toBeVisible();
  }
  async function openSettings() {
    await win.locator('#connections').click();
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
    await win.locator('#pickModel').click();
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
    const metadata={context_window:48000,max_input_tokens:32000,supported_reasoning_levels:[{effort:'low'},{effort:'high'}]};
    gateways.push(await startProviderFixture('openai-responses','v1',undefined,undefined,metadata),await startProviderFixture());
    const [a,b] = gateways;
    await launch(); await openSettings();
    await addGateway('fixture-a',a); await addGateway('fixture-b',b);
    await win.locator('#closeModal').click();await choose('fixture-a');
    await expect(win.locator('.model-limits')).toContainText('32,000');
    await field('推理强度').selectOption('low');
    await win.getByRole('checkbox',{name:'设为 Codex 新对话的默认模型'}).check();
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
    await win.locator('#newChat').click();await win.locator('#pickModel').click();
    await expect(field('模型连接')).toHaveValue('fixture-a');
    await expect(field('推理强度')).toHaveValue('low');
    await win.locator('#closeModal').click();
    const stored=await win.evaluate(()=>window.cognix.loadState());
    assert.ok(stored.chats.some(chat=>chat.messages.some(message=>message.sessionId===first.sessionId && message.reasoningEffort==='low')));
    assert.deepEqual(errors,[]);
    console.log('Provider settings, discovery, manual models, Codex test and replies, session isolation and restart passed.');
  } finally {
    if (app) await app.close();
    for (const gateway of gateways) await gateway.close();
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-provider-ui-')) {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:3});
    }
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

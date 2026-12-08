'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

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

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-first-connection-'));
  const fixture = await startProviderFixture();
  const codexHome = path.join(profile,'fixture-cli');
  let app, win;
  const issues = [];
  const button = label => win.getByRole('button',{name:label,exact:true});
  const field = label => win.getByLabel(label,{exact:true});
  const openFlow = () => win.locator('#firstConnection').click();
  async function launch() {
    const exe=process.env.COGNIX_REVIEW_EXE;
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],
      env:{...process.env,CODEX_HOME:codexHome,COGNIX_FIXTURE_TOKEN:fixture.apiKey},timeout:45000});
    win=await app.firstWindow(); win.on('pageerror',error => issues.push(error.message));
    await expect(win.locator('#desktopSettings')).toBeVisible();
  }
  try {
    await fs.mkdir(codexHome);
    await fs.writeFile(path.join(codexHome,'config.toml'),[
      'model = "'+fixture.model+'"','model_provider = "fixture"',
      '[model_providers.fixture]','name = "isolated test"','base_url = "'+fixture.baseUrl+'"',
      'env_key = "COGNIX_FIXTURE_TOKEN"','wire_api = "responses"','',
    ].join('\n'));
    await launch();
    const invalid = await win.evaluate(async () => {
      const api = window.cognix;
      const cases = [
        () => api.providers.preview('http://127.0.0.1:1','not-a-protocol'),
        () => api.chatgpt.select({id:'not-a-string'}),
        () => api.commitState({edits:[null]}),
        () => api.startRun({harness:'codex',runId:'invalid',chatId:'missing',prompt:5}),
        () => api.controlRun('invalid',{type:'respond',replyId:'answer',requestId:'review',decision:'invalid'}),
      ];
      return Promise.all(cases.map(async call => {
        try {await call();return ''; } catch (error) {return error.message;}
      }));
    });
    assert.match(invalid[0],/桌面请求参数无效.*providers:preview/);
    assert.match(invalid[1],/桌面请求参数无效.*chatgpt:select/);
    assert.match(invalid[2],/桌面请求参数无效.*state:commit/);
    assert.match(invalid[3],/桌面请求参数无效.*run:start/);
    assert.match(invalid[4],/桌面请求参数无效.*run:control/);
    assert.equal(await win.evaluate(() => typeof window.cognix.invokeCore), 'undefined');
    await openFlow();
    await expect(win.locator('#setupTest')).toBeEnabled({timeout:40000});
    await button('发送测试请求').click();
    await expect(win.getByRole('status').filter({hasText:'已收到模型回复'})).toBeVisible({timeout:60000});
    await expect(button('打开官方 CLI 登录')).toHaveCount(0);
    await button('模型设置').click();
    await button('＋ 添加供应商').click();
    await field('供应商 ID').fill('setup-test');await field('显示名称').fill('首次配置网关');
    await field('API 地址').fill(fixture.baseUrl);await field('API 协议').selectOption('openai-responses');
    await field('API 密钥').fill('invalid-fixture-key');
    await field('手动添加模型 ID').fill(fixture.model); await button('添加模型').click();
    await button('保存供应商').click(); await expect(field('供应商 ID')).toHaveJSProperty('readOnly',true);
    await button('返回').click();
    await expect(field('模型连接')).toHaveValue('setup-test');
    await button('发送测试请求').click();
    await expect(win.locator('#modalBody .settings-feedback')).toContainText(/401|unauthorized|鉴权|认证/i,{timeout:65000});
    await button('模型设置').click();
    await field('API 密钥').fill(fixture.apiKey); await button('保存供应商').click();
    await expect(field('API 密钥')).toHaveValue('');
    await button('返回').click();
    await field('连接中的模型').selectOption(fixture.model);
    await button('发送测试请求').click();
    await expect(win.locator('#modalBody .settings-feedback')).toContainText('已收到模型回复',{timeout:65000});
    await button('保存并开始聊天').click();
    await expect(win.locator('#modal')).not.toBeVisible();
    await expect(win.locator('#currentModel')).toContainText('首次配置网关');
    await win.locator('#prompt').fill('FIRST-SETUP');await win.locator('#send').click();
    await expect(win.locator('#messages .message-content').last()).toContainText('COGNIX-OK-3',{timeout:60000});
    await app.close();app=null;
    await launch();
    await expect(win.locator('#messages .message-content').last()).toContainText('COGNIX-OK-3');
    if (process.argv.includes('--update-cli')) {
      const lastReply = () => win.evaluate(async () => {
        await save(true);
        const data=await window.cognix.loadState();
        return data.chats.find(chat=>chat.id===data.selected).messages.at(-1);
      });
      const original = await lastReply();
      assert.ok(original.sessionId);
      for (const [operation,nextReply] of [
        ['update','COGNIX-OK-4'],['install','COGNIX-OK-5'],['rollback','COGNIX-OK-6']
      ]) {
        await win.locator('#desktopSettings').click();
        await win.locator('#preference-category-agents').click();
        const row=win.locator('.manager-row[data-harness=codex]');
        await row.locator('[data-operation='+operation+']').click();
        const status=row.getByRole('status');
        await expect(status).toContainText(/启动检查通过|已恢复|操作未完成/,{timeout:360000});
        assert.match(await status.innerText(),operation==='rollback'?/已恢复/:/启动检查通过/);
        await expect(row.locator('[data-operation='+(operation==='rollback'?'update':'rollback')+']')).toBeVisible({timeout:45000});
        await win.locator('#closeModal').click();
        await win.locator('#prompt').fill(operation+' continuity');
        await win.locator('#send').click();
        await expect(win.locator('#messages .message-content').last()).toContainText(nextReply,{timeout:60000});
        await expect(win.locator('#send')).toHaveAttribute('aria-label','发送消息');
        assert.equal((await lastReply()).sessionId,original.sessionId);
      }
      console.log('PASS: official Codex update, same-version reinstall and rollback all continued the original chat.');
    }
    await openAdvancedModelPicker(win);await button('账号、套餐与额度').click();
    await expect(win.locator('#modalBody')).toContainText('未知');
    await win.locator('#closeModal').click();
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-agents').click();await button('配置聊天连接').click();
    await button('保存并开始聊天').click();
    await expect(win.locator('#modal')).not.toBeVisible();
    const data = await win.evaluate(() => window.cognix.loadState());
    assert.equal(data.modelDefaults.codex.providerId,'setup-test');
    assert.ok(data.chats.some(chat=>chat.messages.some(m=>m.text?.includes('COGNIX-OK-3'))));
    assert.equal(data.chats.find(chat=>chat.id===data.selected).messages.length,0);
    assert.ok(!JSON.stringify(data).includes(fixture.apiKey));
    await expect(win.locator('#firstConnection')).toBeHidden();
    await win.evaluate(() => window.cognix.privacy.update({historyEnabled:false}));
    await expect(win.locator('#historyOffCompose')).toBeVisible();
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-agents').click();await button('配置聊天连接').click();
    await button('开始临时聊天').click();
    await expect(win.locator('#temporaryProvider')).toHaveValue('setup-test');
    await expect(win.locator('#temporaryModel')).toHaveValue(fixture.model);
    await win.locator('#endTemporary').click();
    assert.equal((await win.evaluate(() => window.cognix.loadState())).chats.length,data.chats.length);
    assert.deepEqual(issues,[]);
    console.log('PASS: fresh profile, native CLI test, provider auth failure and repair, actual Codex chat, plan unknown, restart and original history retained.');
  } finally {
    try {await app?.close();} finally {await fixture.close();}
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-first-connection-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

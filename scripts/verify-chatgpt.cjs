'use strict';
const {chooseChatModel,manageChatModels} = require('./model-picker-fixture.cjs');
const installChatGPTFixture = require('./chatgpt-signin-fixture.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname, '..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root, 'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp, 'cognix-chatgpt-'));
  const exe = process.env.COGNIX_REVIEW_EXE;
  const gateway = await startProviderFixture();
  let app;
  try {
    await fs.writeFile(path.join(profile,'providers.json'), JSON.stringify([{id:'test-gateway', name:'测试网关',
      baseUrl:'http://127.0.0.1:1/v1', protocol:'openai-responses', revision:'original-route',
      encryptedKey:'', models:[{id:'gateway-model',name:'网关模型'}]}]));
    const codexHome = path.join(profile,'codex');
    await fs.mkdir(codexHome);
    const launcher = path.join(exe ? path.dirname(exe) : root,exe ? 'resources' : 'build','harnesses','launchers','codex.cjs');
    const shim = path.join(profile,'harnesses','codex');
    await fs.mkdir(shim,{recursive:true});
    await fs.writeFile(path.join(shim,'launch.cjs'), `
      const assert = require('node:assert/strict');
      const args = process.argv.slice(2);
      const official = 'model_providers.openai_chatgpt_plan.base_url="https://api.openai.com/v1"';
      const index = args.indexOf(official);
      if (process.env.ACCESS_TOKEN === 'fixture-access') {
        assert.ok(index > 0);
        assert.deepEqual(args.slice(0,3),['app-server','--listen','stdio://']);
        assert.ok(!args.some(arg => arg.includes('fixture-access')));
        assert.equal(process.env.COGNIX_MODEL_API_KEY,undefined);
        args[index] = 'model_providers.openai_chatgpt_plan.base_url=' + JSON.stringify(${JSON.stringify(gateway.baseUrl)});
        process.env.ACCESS_TOKEN = ${JSON.stringify(gateway.apiKey)};
      } else assert.equal(index,-1);
      process.argv = [process.execPath,${JSON.stringify(launcher)},...args];
      require(${JSON.stringify(launcher)});
    `,'utf8');
    app = await _electron.launch({executablePath:exe || path.join(root, 'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]), '--user-data-dir=' + profile],
      env:{...process.env,CODEX_HOME:codexHome,NO_PROXY:'127.0.0.1,localhost,::1',
        HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}, timeout:30000});
    const win = await app.firstWindow();
    const errors = [];
    win.on('pageerror', error => errors.push(error.message));
    const button = name => win.getByRole('button', {name, exact:true});
    const draft = () => win.evaluate(async () => {
      await save(true);
      const snapshot = await window.cognix.loadState();
      return snapshot.chats.find(chat => chat.id === snapshot.selected);
    });
    await app.evaluate(installChatGPTFixture);
    const external = async () => {
      await expect.poll(() => app.evaluate(() => globalThis.cognixTestExternal.length)).toBeGreaterThan(0);
      return new URL(await app.evaluate(() => globalThis.cognixTestExternal.shift()));
    };
    const registration = 'fixture-issued-registration';
    async function deliverCode(authorization, code, issuedClient) {
      const query = authorization.searchParams;
      const url = new URL(query.get('redirect_uri'));
      assert.equal(url.origin, 'http://127.0.0.1:' + url.port);
      assert.equal(url.pathname, '/auth/callback');
      url.searchParams.set('state',query.get('state'));
      url.searchParams.set('code',code);
      if (issuedClient) url.searchParams.set('client_id',issuedClient);
      const response = await fetch(url,{redirect:'error'});
      assert.equal(response.status,200);
      const page = await response.text();
      assert.match(page,/已收到授权码/);
      assert.ok(!page.includes(code) && !page.includes(query.get('state')));
    }
    const modal = win.locator('#modal');
    const catalog = win.locator('.chat-model-picker[data-page="models"]');
    const accountOptions = catalog.locator('.picker-option[data-provider^="chatgpt:"]');
    const apiOption = catalog.locator('[data-provider="test-gateway"][data-model="gateway-model"]');
    const accountPanel = modal.locator('.connection-editor .settings-account');
    async function showCatalog() {
      await win.locator('#pickModel').click();
      await modal.locator('[data-open="models"]').click();
      await expect(catalog).toBeVisible();
      // Waiting for the positive API control makes absence checks meaningful.
      await expect(apiOption).toBeVisible();
    }
    async function closeCatalog() {
      await win.keyboard.press('Escape');
      await win.keyboard.press('Escape');
      await expect(modal).toBeHidden();
    }
    async function openAccountSettings() {
      await win.locator('#desktopSettings').click();
      await win.locator('#preference-category-providers').click();
      await modal.locator('.connection-nav-item[data-id="chatgpt:signin"]').click();
      await expect(accountPanel).toBeVisible();
    }
    const accountActions = modal.locator('.settings-account-options summary');
    async function capture(name) {
      if (!process.argv.includes('--visual')) return;
      await win.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const directory = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build','chatgpt-provider-ui'));
      await fs.mkdir(directory,{recursive:true});
      const window = await app.browserWindow(win);
      try {
        await window.evaluate(async (win,file) => {
          const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
          if (image.isEmpty()) throw new Error('Empty account capture');
          await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
        },path.join(directory,name+'.png'));
      } finally {await window.dispose();}
    }
    await showCatalog();
    await expect(accountOptions).toHaveCount(0);
    await closeCatalog();
    await win.locator('#desktopSettings').click();
    for (const page of ['agents','account','support']) {
      await win.locator('#preference-category-'+page).click();
      await expect(modal.getByRole('button',{name:/Continue with ChatGPT|管理 ChatGPT 账号|Codex · ChatGPT 账号|^ChatGPT 账号$/})).toHaveCount(0);
    }
    await win.locator('#closeModal').click();
    await openAccountSettings();
    await expect(modal.locator('.connection-nav-item[data-id="test-gateway"]')).toBeVisible();
    const start = accountPanel.getByRole('button', {name:/Continue with ChatGPT/});
    const cancel = accountPanel.getByRole('button', {name:'取消登录', exact:true});
    const status = accountPanel.locator('.settings-feedback');
    await expect(start).toBeVisible();
    await expect(cancel).toBeHidden();
    await capture('01-account-provider-signed-out');
    await modal.getByRole('button', {name:'查看 ChatGPT 用量与授权'}).click();
    assert.equal((await external()).href, 'https://chatgpt.com/settings/usage');

    await start.click();
    await expect(cancel).toBeVisible();
    await expect(start).toBeDisabled();
    await expect(cancel).toBeFocused();
    await capture('05-account-awaiting-approval');
    const first = await external();
    assert.equal(first.origin + first.pathname, 'https://auth.openai.com/api/accounts/authorize');
    const query = first.searchParams;
    assert.equal(query.get('agent_name_hint'), 'CogniX');
    assert.equal(query.get('client_id'), 'dynamic_agent_client');
    assert.equal(query.get('resource'), 'https://api.openai.com/v1');
    assert.ok(query.get('scope').split(' ').includes('chatgpt.tokens.use.direct'));
    assert.equal(query.get('code_challenge_method'), 'S256');
    assert.ok(query.get('state') && query.get('nonce') && query.get('code_challenge'));
    const callback = new URL(query.get('redirect_uri'));
    assert.equal(callback.hostname, '127.0.0.1');
    assert.equal(callback.pathname, '/auth/callback');
    callback.searchParams.set('error','access_denied');
    callback.searchParams.set('state','wrong-state');
    assert.equal((await fetch(callback)).status, 400);
    await expect(start).toBeDisabled();
    callback.searchParams.set('state', query.get('state'));
    const denial = await fetch(callback);
    assert.equal(denial.status, 200);
    assert.match(await denial.text(),/授权已取消/);
    await expect(status).toContainText('取消本次 ChatGPT 授权');
    await expect(start).toBeEnabled();
    await expect(start).toBeFocused();
    await expect(cancel).toBeHidden();

    await start.click();
    const second = await external();
    assert.equal(second.searchParams.get('ext_agent_host_id'), query.get('ext_agent_host_id'));
    assert.notEqual(second.searchParams.get('state'), query.get('state'));
    await cancel.click();
    await expect(status).toContainText('取消');
    await expect(start).toBeEnabled();
    await assert.rejects(fetch(second.searchParams.get('redirect_uri')));
    const saved = JSON.parse(await fs.readFile(path.join(profile,'chatgpt-accounts.json'), 'utf8'));
    assert.deepEqual(saved.accounts, []);
    assert.equal(saved.active, null);
    assert.equal(saved.hostId, query.get('ext_agent_host_id'));

    await win.locator('#closeModal').click();
    await chooseChatModel(win,'test-gateway','gateway-model');
    const original = await draft();
    assert.equal(original.providerId, 'test-gateway');
    assert.equal(original.providerRevision, 'original-route');
    assert.equal(original.messages.length, 0);

    await openAccountSettings();
    await start.click();
    await deliverCode(await external(),'fixture-client-rejected',registration);
    await expect(status).toContainText('未接受本次登录的应用注册（HTTP 401，invalid_client）');
    await expect(status).not.toContainText('授权已失效');
    await expect(start).toBeEnabled();
    const rejected = await win.evaluate(() => window.cognix.chatgpt.list());
    assert.deepEqual(rejected.accounts,[]);
    assert.equal(rejected.active,null);
    await capture('09-code-exchange-refused');
    await start.click();
    const originalAttempt = await external();
    assert.equal(originalAttempt.searchParams.get('client_id'),'dynamic_agent_client');
    await deliverCode(originalAttempt,'fixture-stale-code',registration);
    const recovered = await external();
    assert.equal(recovered.searchParams.get('client_id'),registration);
    for (const field of ['state','nonce','code_challenge']) {
      assert.ok(recovered.searchParams.get(field) && recovered.searchParams.get(field) !== originalAttempt.searchParams.get(field),field + ' must be fresh');
    }
    assert.ok(recovered.searchParams.get('ext_agent_host_id') === originalAttempt.searchParams.get('ext_agent_host_id'));
    await app.evaluate(() => {
      const gates = globalThis.cognixTestOAuthGates;
      for (const name of ['exchange','catalog']) gates[name] = new Promise(resolve => {gates[name+'Done']=resolve;});
      gates.failCatalog = true;
    });
    await deliverCode(recovered,'fixture-fresh-code');
    await expect(status).toContainText('已收到浏览器回调');
    await expect(accountPanel.locator('[aria-current=step]')).toHaveText('浏览器授权');
    await capture('10-callback-received');
    await app.evaluate(() => globalThis.cognixTestOAuthGates.exchangeDone());
    await expect(status).toContainText('登录凭证已保存，正在获取模型目录');
    await expect(accountPanel.locator('[aria-current=step]')).toHaveText('获取模型目录');
    await expect(accountPanel.locator('[data-phase=complete]')).toHaveCount(2);
    await expect(accountPanel.locator('.chatgpt-profile')).toContainText('fixture@example.test');
    await expect(accountPanel.locator('.settings-account-empty')).toBeHidden();
    await expect(button('重试加载模型目录')).toBeHidden();
    await capture('11-credentials-saved');
    const during = await win.evaluate(() => window.cognix.providers.list());
    assert.ok(during.some(row=>row.kind==='api' && row.authMethod==='api-key'));
    assert.ok(during.some(row=>row.authState==='connected' && row.catalogState==='unloaded' && !row.models.length));
    await app.evaluate(() => globalThis.cognixTestOAuthGates.catalogDone());
    await expect(status).toContainText('模型目录获取失败');
    await expect(button('重试加载模型目录')).toBeVisible();
    await capture('12-catalog-retry');
    await win.locator('#closeModal').click();
    await showCatalog();
    await expect(accountOptions).toHaveCount(0);
    await closeCatalog();
    await openAccountSettings();
    await button('重试加载模型目录').press('Enter');
    await expect(status).toContainText('模型目录已更新');
    await expect(button('刷新模型')).toBeFocused();
    await expect(modal).toContainText('fixture@example.test');
    await expect(modal).toContainText('当前账号 · 1 个模型');
    await capture('02-account-provider-connected');
    await win.locator('#closeModal').click();
    await showCatalog();
    await expect(accountOptions).toHaveCount(1);
    await expect(accountOptions.first()).toHaveAttribute('data-model','account-a');
    await closeCatalog();
    await openAccountSettings();
    await accountActions.press('Enter');
    await expect(button('重新授权')).toBeVisible();
    await accountActions.press('Escape');
    await expect(button('重新授权')).toBeHidden();
    await expect(accountActions).toBeFocused();
    await accountActions.press('Enter');
    await capture('06-account-actions');
    await button('账号、套餐与额度').click();
    const usage = modal.locator('.account-usage');
    await expect(usage).toContainText('ChatGPT 应用授权');
    await expect(usage).toContainText('工作区　未知');
    await expect(usage).toContainText('套餐　未知');
    await expect(usage).toContainText('可用额度　未知');
    await capture('07-usage-unknown');
    await button('在官方后台查看').click();
    assert.equal((await external()).href,'https://chatgpt.com/settings/usage');
    await modal.locator('.connection-editor').getByRole('button',{name:'返回',exact:true}).click();
    await button('刷新模型').click();
    await expect(modal).toContainText('当前账号 · 2 个模型');
    await accountPanel.getByRole('combobox').selectOption('gpt-5.4');
    const connected = await win.evaluate(() => window.cognix.chatgpt.list());
    const account = connected.accounts[0];
    assert.equal(account.connected, true);
    assert.equal(connected.active, account.id);
    await button('使用此账号聊天').click();
    await expect(modal).toHaveJSProperty('open', false);
    const selected = await draft();
    assert.equal(selected.id, original.id);
    assert.equal(selected.harness, 'codex');
    assert.equal(selected.providerId, account.id);
    assert.equal(selected.providerRevision, account.revision);
    assert.equal(selected.model, 'gpt-5.4');
    await expect(win.locator('#currentModel')).toContainText('账号模型 B');

    await showCatalog();
    await expect(accountOptions).toHaveCount(2);
    await expect(accountOptions.filter({hasText:'账号模型 B'})).toHaveAttribute('aria-pressed','true');
    await capture('03-account-models-in-chat');
    await manageChatModels(win);
    await expect(modal.locator('.connection-nav-item[data-id="chatgpt:signin"]')).toHaveAttribute('aria-current','true');
    await expect(accountPanel.locator('.chatgpt-profile[data-account-id="'+account.id+'"]')).toContainText('fixture@example.test');
    await capture('14-manage-chatgpt-from-picker');
    await modal.locator('.settings-back').press('Enter');
    await expect(modal.getByRole('button',{name:'管理模型',exact:true})).toBeFocused();
    await closeCatalog();
    await win.locator('#prompt').fill('Verify the signed-in account route. Reply OK.');
    await win.locator('#send').click();
    const reply = win.locator('#messages .assistant').last();
    await expect(reply).toHaveAttribute('data-state',/^(done|error)$/,{timeout:45000});
    assert.equal(await reply.getAttribute('data-state'),'done',await reply.locator('.message-state').innerText());
    await expect(reply).toContainText('COGNIX-OK-1');
    assert.equal(gateway.requests.length,1);
    assert.equal(gateway.requests[0].model,'gpt-5.4');
    await capture('13-account-conversation');
    const opened = app.waitForEvent('window');
    await win.evaluate(() => window.cognix.desktop.action({type:'quick'}));
    const quick = await opened;
    await quick.locator('#pickModel').click();
    await quick.locator('#modal [data-open="models"]').click();
    const quickModels = quick.locator('.chat-model-picker[data-page="models"]');
    const quickAccount = quickModels.locator('[data-provider^="chatgpt:"]');
    await expect(quickAccount).toHaveCount(2);
    await win.bringToFront();
    await openAccountSettings();
    await accountActions.click();
    await button('重新授权').click();
    const reconnect = await external();
    assert.equal(reconnect.searchParams.get('client_id'),registration);
    await deliverCode(reconnect,'fixture-reauthorization');
    await expect(status).toContainText('已连接 ChatGPT 账号');
    await expect(modal).toContainText('当前账号 · 1 个模型');
    await expect(quickAccount).toHaveCount(1);
    await accountActions.click();
    await button('断开连接').click();
    await button('取消').click();
    await expect(accountActions).toBeFocused();
    await button('断开连接').click();
    await button('确认断开').click();
    await expect(status).toContainText('账号已断开');
    const disconnected = await win.evaluate(() => window.cognix.chatgpt.list());
    assert.equal(disconnected.accounts[0].connected, false);
    assert.equal(disconnected.accounts[0].models.length, 0);
    assert.equal(disconnected.active, null);
    await expect(button('重新授权')).toBeVisible();
    await capture('08-account-disconnected');
    await win.locator('#closeModal').click();
    await showCatalog();
    await expect(accountOptions).toHaveCount(0);
    await expect(apiOption).toBeVisible();
    await expect(quickModels).toBeVisible();
    await expect(quickAccount).toHaveCount(0);
    await expect(quickModels.locator('[data-provider="test-gateway"]')).toBeVisible();
    const history=await draft();
    assert.equal(history.providerId,account.id);
    assert.equal(history.providerRevision,account.revision);
    assert.equal(history.model,'gpt-5.4');
    assert.ok(history.messages.some(row=>row.role==='assistant' && row.text.includes('COGNIX-OK-1')));
    const disconnectedProviders=await win.evaluate(() => window.cognix.providers.list());
    assert.equal(disconnectedProviders.find(row=>row.id==='test-gateway').revision,'original-route');
    assert.equal(disconnectedProviders.find(row=>row.id===account.id).authState,'signed-out');
    await closeCatalog();
    await win.locator('#prompt').fill('This account is disconnected.');
    await win.locator('#send').click();
    const issue=win.locator('#composerRouteNotice');
    await expect(issue.getByRole('status')).toContainText('ChatGPT 账号已断开');
    await expect(issue.getByRole('button',{name:'模型设置',exact:true})).toBeFocused();
    assert.equal(gateway.requests.length,1);
    const stats = await app.evaluate(() => globalThis.cognixTestOAuthStats);
    assert.deepEqual(stats,{exchanges:4,identities:2,catalogs:4,revocations:1});
    assert.deepEqual(errors, []);
    console.log('PASS: loopback PKCE and identity, separate callback and credential-save status, catalog failure and retry, real Codex turn, reauthorization, disconnect and preserved API route/history.');
  } finally {
    if (app) await app.close().catch(() => {});
    await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-chatgpt-'))
      await fs.rm(target, {recursive:true, force:true, maxRetries:5, retryDelay:200});
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

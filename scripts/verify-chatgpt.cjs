'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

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
  let app;
  try {
    await fs.writeFile(path.join(profile,'providers.json'), JSON.stringify([{id:'test-gateway', name:'测试网关',
      baseUrl:'http://127.0.0.1:1/v1', protocol:'openai-responses', revision:'original-route',
      encryptedKey:'', models:[{id:'gateway-model',name:'网关模型'}]}]));
    app = await _electron.launch({executablePath:exe || path.join(root, 'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]), '--user-data-dir=' + profile], timeout:30000});
    const win = await app.firstWindow();
    const errors = [];
    win.on('pageerror', error => errors.push(error.message));
    const button = name => win.getByRole('button', {name, exact:true});
    const draft = () => win.evaluate(async () => {
      await save(true);
      const snapshot = await window.cognix.loadState();
      return snapshot.chats.find(chat => chat.id === snapshot.selected);
    });
    await app.evaluate(({shell}) => {
      // Exercise production UI, main IPC, and loopback listener without opening a personal browser session.
      globalThis.cognixTestExternal = [];
      shell.openExternal = async url => { globalThis.cognixTestExternal.push(url); };
    });
    const external = async index => {
      await expect.poll(() => app.evaluate(() => globalThis.cognixTestExternal.length)).toBe(index + 1);
      return new URL(await app.evaluate((_, i) => globalThis.cognixTestExternal[i], index));
    };
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-agents').click();
    await win.locator('#manageChatGPT').click();
    const modal = win.locator('#modal');
    const accountActions = modal.locator('.settings-account-options summary');
    async function capture(name) {
      if (!process.argv.includes('--visual')) return;
      await win.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const directory = path.join(root,'build','visual-v18');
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
    await expect(modal).toContainText('Codex · ChatGPT 账号');
    const start = modal.getByRole('button', {name:/Continue with ChatGPT/});
    const cancel = modal.getByRole('button', {name:'取消登录', exact:true});
    const status = modal.getByRole('status');
    await expect(start).toBeVisible();
    await expect(cancel).toBeHidden();
    await modal.getByRole('button', {name:'查看 ChatGPT 用量与授权'}).click();
    assert.equal((await external(0)).href, 'https://chatgpt.com/settings/usage');

    await start.click();
    await expect(cancel).toBeVisible();
    await expect(start).toBeDisabled();
    await expect(cancel).toBeFocused();
    await capture('05-account-awaiting-approval');
    const first = await external(1);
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
    assert.equal((await fetch(callback)).status, 200);
    await expect(status).toContainText('授权未完成');
    await expect(start).toBeEnabled();
    await expect(start).toBeFocused();
    await expect(cancel).toBeHidden();

    await start.click();
    const second = await external(2);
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
    await openAdvancedModelPicker(win);
    await win.getByLabel('模型连接', {exact:true}).selectOption('test-gateway');
    await win.getByLabel('连接中的模型', {exact:true}).selectOption('gateway-model');
    await button('应用').click();
    const original = await draft();
    assert.equal(original.providerId, 'test-gateway');
    assert.equal(original.providerRevision, 'original-route');
    assert.equal(original.messages.length, 0);

    // Simulate only the upstream authorization, catalog, and revocation. Keep the
    // production account store, OS encryption, IPC, picker, and chat persistence.
    await app.evaluate(({app}) => {
      const appRequire = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json');
      const {ChatGPTAccounts} = appRequire('./desktop/chatgpt-accounts.cjs');
      const originalSignIn = ChatGPTAccounts.prototype.signIn;
      ChatGPTAccounts.prototype.signIn = function(...args) {
        let catalogs = 0;
        this.oauth = {
          authorize:async () => ({issuer:'https://auth.openai.com',clientId:'synthetic-registration',subject:'fixture-subject',
            email:'fixture@example.test', workspace:'测试工作区', scope:'chatgpt.tokens.use.direct',
            accessToken:'fixture-access',refreshToken:'fixture-refresh',expiresAt:Date.now()+3600000}),
          models:async () => ++catalogs === 1 ? [{id:'account-a',name:'账号模型 A'}] :
            [{id:'account-a',name:'账号模型 A'}, {id:'account-b',name:'账号模型 B'}],
          revoke:async () => {},
        };
        return originalSignIn.apply(this,args);
      };
    });
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-agents').click();
    await win.locator('#manageChatGPT').click();
    await start.click();
    await expect(status).toContainText('登录成功');
    await expect(modal).toContainText('fixture@example.test');
    await expect(modal).toContainText('测试工作区');
    await expect(modal).toContainText('当前账号 · 1 个模型');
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
    await expect(usage).toContainText('工作区　测试工作区');
    await expect(usage).toContainText('套餐　未知');
    await expect(usage).toContainText('可用额度　未知');
    await capture('07-usage-unknown');
    await button('在官方后台查看').click();
    assert.equal((await external(3)).href,'https://chatgpt.com/settings/usage');
    await button('返回').click();
    await accountActions.click();
    await button('刷新模型').click();
    await expect(modal).toContainText('当前账号 · 2 个模型');
    await modal.getByRole('combobox').selectOption('account-b');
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
    assert.equal(selected.model, 'account-b');
    await expect(win.locator('#currentModel')).toContainText('账号模型 B');

    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-agents').click();
    await win.locator('#manageChatGPT').click();
    await accountActions.click();
    await button('重新授权').click();
    await expect(status).toContainText('已连接 ChatGPT 账号');
    await expect(modal).toContainText('当前账号 · 1 个模型');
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
    assert.deepEqual(errors, []);
    console.log('PASS: Windows Electron ChatGPT sign-in, usage link, loopback denial/cancellation; synthetic account authorization, catalog refresh, switch a provider-selected draft to account model and revision, disconnect.');
  } finally {
    if (app) await app.close().catch(() => {});
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-chatgpt-'))
      await fs.rm(target, {recursive:true, force:true, maxRetries:5, retryDelay:200});
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });

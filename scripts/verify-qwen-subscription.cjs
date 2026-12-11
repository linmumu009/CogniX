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

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-qwen-ui-'));
  let app;
  try {
    const home = path.join(profile,'home');
    await fs.mkdir(home);
    const env = {...process.env,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,XDG_CONFIG_HOME:home,XDG_DATA_HOME:home};
    for (const key of Object.keys(env))
      if (/^(?:QWEN|CODEX|OPENAI|GEMINI|GOOGLE|ANTHROPIC|STEPFUN|DASHSCOPE)_/i.test(key)) delete env[key];
    Object.assign(env,{CODEX_HOME:path.join(home,'codex'),QWEN_HOME:path.join(home,'qwen'),GEMINI_CLI_HOME:path.join(home,'gemini')});
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      language:'zh-CN',motion:'reduced',theme:'light',hotkey:'',notifications:false,tray:false,pet:false,
    }));
    app = await _electron.launch({executablePath:path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[root,'--user-data-dir='+profile,'--disable-background-networking'],cwd:root,env,timeout:50000});
    assert.equal(await app.evaluate(({app}) => app.getPath('userData')),profile);
    // Substitute only the vendor authorization step. IPC, profile storage,
    // catalog updates, renderer navigation and route selection run as shipped.
    await app.evaluate(({shell},repo) => {
      const path = process.getBuiltinModule('node:path'), fs = process.getBuiltinModule('node:fs/promises');
      const load = process.getBuiltinModule('node:module').createRequire(path.join(repo,'package.json'));
      const {QwenSubscriptionAccount} = load('./desktop/qwen-account.cjs');
      const signIn = QwenSubscriptionAccount.prototype.signIn;
      shell.openExternal = () => {throw new Error('Unexpected external navigation during offline verification');};
      globalThis.qwenFixture = {started:0,cancelled:0,approve:false};
      QwenSubscriptionAccount.prototype.signIn = function(owner) {
        this.authorize = async (revision,signal) => {
          await fs.mkdir(path.join(this.root,revision),{recursive:true});
          qwenFixture.started++;
          if (qwenFixture.approve) return {modelId:'qwen-fixture-sub-model'};
          return new Promise((resolve,reject) => {
            const abort = () => {qwenFixture.cancelled++;reject(signal.reason);};
            if (signal.aborted) abort();else signal.addEventListener('abort',abort,{once:true});
          });
        };
        return signIn.call(this,owner);
      };
    },root);
    const page = await app.firstWindow(), errors = [];
    page.on('pageerror',error => errors.push(error.message));
    page.setDefaultTimeout(45000);
    const modal = page.locator('#modal'), qwen = modal.locator('[data-id="qwen:subscription"]');
    const button = name => modal.getByRole('button',{name,exact:true});
    const login = button('使用 Qwen 订阅登录'), use = button('使用此账号聊天');
    await page.locator('#firstConnection').click();
    await expect(modal.locator('.settings-setup')).toHaveAttribute('aria-busy','false',{timeout:45000});
    await modal.locator('#setupHarness').selectOption('qwen');
    await modal.locator('#setupQwenSubscription').click();
    await expect(qwen).toHaveAttribute('aria-current','true');
    await login.click();
    await expect.poll(() => app.evaluate(() => qwenFixture.started)).toBe(1);
    await button('取消登录').click();
    await expect(login).toBeVisible();
    assert.equal(await app.evaluate(() => qwenFixture.cancelled),1);
    await login.click();
    await expect.poll(() => app.evaluate(() => qwenFixture.started)).toBe(2);
    await modal.locator('[data-id="chatgpt:signin"]').click();
    await expect.poll(() => app.evaluate(() => qwenFixture.cancelled)).toBe(2);
    await qwen.click();
    await app.evaluate(() => {qwenFixture.approve=true;});
    await login.click();
    await expect(use).toBeVisible();
    await expect(qwen).toHaveCount(1);
    await expect(modal.locator('.connection-editor')).toContainText('qwen-fixture-sub-model');
    if (process.argv.includes('--screenshots')) {
      const output = path.join(root,'build','qa-qwen-subscription');
      await fs.mkdir(output,{recursive:true});await page.screenshot({path:path.join(output,'connected.png')});
    }
    await use.click();
    await expect(modal.getByLabel('模型连接',{exact:true})).toHaveValue('qwen:subscription');
    await expect(modal.getByLabel('连接中的模型',{exact:true})).toHaveValue('qwen-fixture-sub-model');
    await modal.locator('#setupFinish').click();
    await expect(modal).toBeHidden();
    const route = await page.evaluate(async () => {
      const [row] = (await window.cognix.providers.list()).filter(p => p.kind === 'qwen-subscription');
      return {current:selected().providerRevision,registered:row.revision};
    });
    assert.ok(route.registered);assert.equal(route.current,route.registered);
    await page.evaluate(() => window.CognixTemporary.open());
    await expect(page.locator('#temporaryDialog')).toBeVisible();
    await expect(page.locator('#temporaryProvider option[value="qwen:subscription"]')).toHaveCount(0);
    await page.locator('#temporaryPrompt').fill('fixture');
    await expect(page.locator('#temporarySend')).toBeDisabled();
    await page.locator('#endTemporary').click();
    await page.locator('#desktopSettings').click();
    await modal.locator('#preference-category-providers').click();
    await expect(qwen).toHaveAttribute('aria-current','true');
    await button('断开连接').click();await button('确认断开').click();
    await expect(login).toBeVisible();
    assert.deepEqual(await page.evaluate(async () => (await window.cognix.providers.list()).filter(p => p.kind === 'qwen-subscription')),[]);
    assert.deepEqual(errors,[]);
    console.log('PASS: Qwen subscription setup, cancellation, provider selection, saved model route, temporary chat isolation and disconnect.');
  } finally {
    await app?.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-qwen-ui-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

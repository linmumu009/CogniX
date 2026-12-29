'use strict';
const {chooseChatModel} = require('./model-picker-fixture.cjs');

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
const output = path.join(root,'build','qa-harness-model-route');
const wait = {timeout:60000};

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-first-connection-'));
  const fixture = await startProviderFixture();
  const duplicate = await startProviderFixture('openai-responses','v1',undefined,'SECOND-PROVIDER');
  const qwen = await startProviderFixture('openai-chat','v1',undefined,'QWEN-PROVIDER');
  const codexHome = path.join(profile,'fixture-cli');
  let app, win;
  const issues = [];
  const button = label => win.getByRole('button',{name:label,exact:true});
  const field = label => win.getByLabel(label,{exact:true});
  const openFlow = () => win.locator('#firstConnection').click();
  async function shot(name,width=1240,height=860) {
    if (!process.argv.includes('--screenshots')) return;
    await fs.mkdir(output,{recursive:true});
    const window=await app.browserWindow(win);
    try {
      await window.evaluate((native,size) => {native.setMinimumSize(300,300);native.setContentSize(...size);},[width,height]);
      await expect.poll(() => win.evaluate(() => innerWidth)).toBe(width);
      await win.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await window.evaluate(async (native,file) => {
        const image=await native.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty renderer screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(output,name+'.png'));
    } finally {await window.dispose();}
  }
  async function launch() {
    const exe=process.env.COGNIX_REVIEW_EXE;
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],
      env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codexHome,COGNIX_FIXTURE_TOKEN:fixture.apiKey,
        NO_PROXY:'127.0.0.1,localhost,::1',...(!process.argv.includes('--update-cli') && {
          HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',
        })},timeout:45000});
    win=await app.firstWindow(); win.on('pageerror',error => issues.push(error.message));
    await expect(win.locator('#startup')).toBeHidden(wait);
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
    await win.locator('#prompt').fill('FIRST-SETUP');
    await openFlow();
    await expect(win.locator('#setupTest')).toBeEnabled({timeout:40000});
    await button('发送测试请求').click();
    await expect(win.getByRole('status').filter({hasText:'已收到模型回复'})).toBeVisible({timeout:60000});
    await expect(button('打开官方 CLI 登录')).toHaveCount(0);
    await shot('01-first-connection');
    await button('添加 API 供应商').press('Enter');
    await field('供应商 ID').fill('setup-test');await field('显示名称').fill('首次配置网关');
    await field('API 地址').fill(fixture.baseUrl);
    await expect(field('API 协议').locator('option')).toHaveCount(1);
    await expect(field('API 协议')).toHaveValue('openai-responses');
    await field('API 密钥').fill('invalid-fixture-key');
    await field('手动添加模型 ID').fill(fixture.model); await button('添加模型').click();
    await button('保存供应商').click();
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
    await expect(win.locator('#prompt')).toHaveValue('FIRST-SETUP');
    await expect(win.locator('#prompt')).toBeFocused();
    await win.locator('#prompt').press('Enter');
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
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-agents').click();await button('账号、套餐与额度').click();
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
    if (process.argv.includes('--route-switch')) {
      await win.evaluate(() => window.cognix.privacy.update({historyEnabled:true}));
      await expect(win.locator('#prompt')).toBeVisible();
      const [other,chatOnly]=await win.evaluate(async ([baseB,keyB,baseQ,keyQ,model]) => {
        const saveRoute=(id,name,protocol,baseUrl,apiKey,reasoningLevels) => window.cognix.providers.save({
          id,name,protocol,baseUrl,apiKey,models:[{id:model,reasoningLevels}],
        });
        const routes=[await saveRoute('other-response','第二供应商','openai-responses',baseB,keyB,['low','medium','high']),
          await saveRoute('qwen-chat','Qwen 专用网关','openai-chat',baseQ,keyQ,['low','high'])];
        await refreshProviderConnections();
        return routes;
      },[duplicate.baseUrl,duplicate.apiKey,qwen.baseUrl,qwen.apiKey,fixture.model]);
      const trigger=win.locator('#pickModel'), harness=win.locator('#pickHarness'), modal=win.locator('#modal');
      const modelPage=modal.locator('[data-page=models]');
      async function showModels() {
        await trigger.press('Enter');
        await modal.locator('[data-open=models]').press('Enter');
        await expect(modelPage.getByRole('searchbox')).toBeFocused();
      }
      const send=async (prompt,answer) => {
        await win.locator('#prompt').fill(prompt);await win.locator('#prompt').press('Enter');
        await expect(win.locator('#messages .message-content').last()).toHaveText(answer,wait);
        await expect(win.locator('#send')).toHaveAttribute('aria-label','发送消息',wait);
      };
      const originalId=data.chats.find(row=>row.messages.some(m=>m.text?.includes('COGNIX-OK-3'))).id;
      await win.locator('#sessions [data-chat-id="'+originalId+'"] .session-open').click();
      await showModels();
      await modelPage.getByRole('searchbox').fill(fixture.model);
      await expect(modelPage.getByRole('button',{name:fixture.model+' · 首次配置网关',exact:true})).toBeVisible();
      const sameId=modelPage.getByRole('button',{name:fixture.model+' · 第二供应商',exact:true});
      await expect(sameId).toBeVisible();
      await expect(modelPage.locator('[data-provider=qwen-chat]')).toBeDisabled();
      await shot('02-same-model-other-provider');
      await sameId.press('Enter');
      await expect(modal).toContainText('切换后，下一条消息将发送至 第二供应商');
      await win.keyboard.press('Escape');
      await expect(win.locator('#currentProvider')).toContainText('首次配置网关');

      await chooseChatModel(win,other.id,fixture.model);
      await field('设为新对话默认').check();
      await expect(modal).toContainText('切换后，下一条消息将发送至 第二供应商');
      await win.keyboard.press('Escape');
      assert.equal((await win.evaluate(async () => {await save(true);return window.cognix.loadState();})).modelDefaults.codex.providerId,'setup-test');
      await showModels();
      await sameId.press('Enter');
      await button('带上文字继续').press('Enter');
      await expect(win.locator('#currentProvider')).toContainText('第二供应商');
      await expect(win.locator('#currentEffort')).toHaveText('中');
      await send('SECOND-CODEX-ROUTE','SECOND-PROVIDER');
      const second=duplicate.requests.find(body=>JSON.stringify(body.input).includes('SECOND-CODEX-ROUTE'));
      assert.equal(second?.reasoning?.effort,'medium');

      await harness.press('Enter');
      const qwenOption=modal.getByRole('button',{name:/Qwen Code/});
      await qwenOption.press('Enter');
      await expect(modal).toBeHidden();
      await expect(win.locator('#currentHarness')).toHaveText('Qwen Code');
      assert.equal(await win.evaluate(()=>selected().providerId),other.id);
      await chooseChatModel(win,chatOnly.id);
      await button('打开空白对话').press('Enter');
      await expect(win.locator('#currentHarness')).toHaveText('Qwen Code');
      await expect(win.locator('#currentProvider')).toContainText('Qwen 专用网关');
      await expect(win.locator('#currentEffort')).toHaveText('高');
      await send('QWEN-HARNESS-ROUTE','QWEN-PROVIDER');
      const request=qwen.requests.find(body=>JSON.stringify(body.messages).includes('QWEN-HARNESS-ROUTE'));
      assert.equal(request?.reasoning_effort,'high');

      // An older profile can keep a provider ID even when the attached protocol no longer matches.
      const saved=await win.evaluate(async () => {await save(true);return window.cognix.loadState();});
      assert.equal(saved.chats.find(row=>row.id===originalId).providerId,'setup-test');
      assert.equal(saved.modelDefaults.codex.providerId,'setup-test');
      const legacy={...saved.chats.find(row=>row.id===saved.selected),id:'legacy-incompatible',title:'旧连接协议验收',harness:'codex',
        messages:[],headId:null,model:fixture.model,draft:'PRESERVE THIS DRAFT'};
      const stale={...legacy,id:'stale-provider',title:'模型连接重新确认',providerId:other.id,
        providerRevision:'stale-revision',reasoningEffort:'high',draft:'PRESERVE STALE DRAFT'};
      saved.chats.unshift(legacy,stale);saved.selected=legacy.id;
      await app.close();app=null;
      await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify(saved));
      await launch();
      // Restored window tabs can select a different chat than the last saved data snapshot.
      const restoredTrigger=win.locator('#pickModel');
      await win.locator('#sessions [data-chat-id="'+legacy.id+'"] .session-open').click();
      const issue=win.locator('#composerRouteNotice');
      await expect(issue.getByRole('status')).toContainText('不兼容',wait);
      const sentBefore=qwen.requests.length;
      await win.locator('#prompt').press('Enter');
      await expect(issue.getByRole('button')).toBeFocused();
      assert.equal(qwen.requests.length,sentBefore);
      await win.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
      await expect(win.locator('html')).toHaveAttribute('data-color-theme','dark');
      await shot('03-incompatible-narrow',420,760);
      await expect(win.locator('#currentHarness')).toBeVisible();
      await expect(win.locator('#currentModelName')).toBeVisible();
      await issue.getByRole('button').press('Enter');
      const repair=win.locator('#modal [data-page=models]');
      await expect(repair.getByRole('searchbox')).toBeFocused();
      await expect(issue).toBeHidden();
      await expect(repair.locator('.picker-route-issue')).toContainText('不兼容');
      await expect(repair.getByRole('searchbox')).toHaveAccessibleDescription(/不兼容/);
      assert.doesNotMatch(await restoredTrigger.getAttribute('title') || '',/不兼容/);
      await shot('03-incompatible-picker-narrow',420,760);
      await expect(repair.locator('[data-provider=qwen-chat]')).toBeDisabled();
      await repair.locator('[data-provider="'+other.id+'"]').press('Enter');
      await expect(issue).toBeHidden();
      await expect(win.locator('#prompt')).toHaveValue('PRESERVE THIS DRAFT');
      await send('RECOVER-COMPATIBLE-ROUTE','SECOND-PROVIDER');
      assert.equal(duplicate.requests.find(body=>JSON.stringify(body.input).includes('RECOVER-COMPATIBLE-ROUTE'))?.reasoning?.effort,'medium');
      await shot('04-recovered-narrow',420,760);
      await win.evaluate(() => window.cognix.desktop.update({theme:'light'}));
      const staleChat=win.locator('#sessions [data-chat-id="'+stale.id+'"] .session-open');
      if (!await staleChat.isVisible()) await win.locator('#toggleSidebar').click();
      await staleChat.click();
      await expect(issue.getByRole('status')).toContainText('已更改');
      await restoredTrigger.press('Enter');
      await expect(repair.getByRole('searchbox')).toBeFocused();
      const reconfirm=repair.locator('[data-reconfirm]');
      await expect(reconfirm).toHaveAttribute('aria-pressed','false');
      await shot('05-reconfirm-model-light');
      await reconfirm.press('Enter');
      await expect(restoredTrigger).toBeFocused();
      await expect(issue).toBeHidden();
      await expect(win.locator('#prompt')).toHaveValue('PRESERVE STALE DRAFT');
      await expect(win.locator('#currentEffort')).toHaveText('高');
      await send('RECONFIRMED-PROVIDER-ROUTE','SECOND-PROVIDER');
      assert.equal(duplicate.requests.find(body=>JSON.stringify(body.input).includes('RECONFIRMED-PROVIDER-ROUTE'))?.reasoning?.effort,'high');
      console.log('PASS: duplicate model IDs, confirmed provider switch, real Codex and Qwen wire efforts, narrow-window route recovery, saved defaults and original history.');
    }
    assert.deepEqual(issues,[]);
    console.log('PASS: fresh profile, native CLI test, provider auth failure and repair, actual Codex chat, plan unknown, restart and original history retained.');
  } finally {
    try {await app?.close();} finally {await Promise.all([fixture.close(),duplicate.close(),qwen.close()]);}
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-first-connection-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

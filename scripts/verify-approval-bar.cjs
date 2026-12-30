'use strict';
const {chooseChatModel} = require('./model-picker-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');
const {providerProfile} = require('../desktop/provider-runtime.cjs');
const {approvalFor} = require('../desktop/approval-modes.cjs');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

async function verify() {
  const temp = path.join(root,'build','ui-refinement-0.26','10');
  await fs.mkdir(temp,{recursive:true});
  const profile = await fs.mkdtemp(path.join(temp,'cognix-approval-'));
  const visual = process.argv.includes('--visual');
  let app,win,gateway,qwen;
  try {
    gateway = await taskProvider();
    const codexHome = path.join(profile,'codex-home');
    const workspace = path.join(profile,'approval-workspace');
    await fs.mkdir(codexHome);
    await fs.mkdir(workspace);
    await fs.mkdir(path.join(profile,'codex-permissions'));
    await fs.writeFile(path.join(profile,'codex-permissions','config.toml'),
      'sandbox_mode = "read-only"\napproval_policy = "never"\n');
    const qwenFilename = path.join(workspace,'no-plan-write.txt');
    let qwenAttempted = false;
    qwen = await startProviderFixture('openai-chat',undefined,undefined,'QWEN_PLAN_FINISHED',{},payload => {
      if (qwenAttempted || !payload.messages.some(row=>row.role === 'user' && JSON.stringify(row).includes('VERIFY_QWEN_PLAN'))) return;
      qwenAttempted = true;
      return {name:'write_file',args:{file_path:qwenFilename,content:'UNEXPECTED_PLAN_WRITE'}};
    });
    await fs.writeFile(path.join(profile,'desktop-navigation.json'), JSON.stringify({
      firstConnectionConfigured:true,language:'zh-CN',theme:'dark',tray:false,hotkey:'',pet:false,
    }));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'approval-qa',
      chats:[{id:'approval-qa',title:'审批验收',scene:'codex',harness:'codex',cwd:workspace,updated:1,messages:[],draft:''}]}));
    await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([workspace]));
    const exe = process.env.COGNIX_REVIEW_EXE;
    const launch = () => _electron.launch({executablePath:exe || process.env.COGNIX_TEST_ELECTRON_EXE ||
      path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--headless','--force-device-scale-factor=1.25','--user-data-dir='+profile],timeout:45000,
      env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codexHome,QWEN_HOME:profile,
        GEMINI_CLI_HOME:profile,STEP_CODING_AGENT_DIR:profile,NO_PROXY:'127.0.0.1,localhost,::1',
        HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}});
    app = await launch();
    let page = await app.firstWindow();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    win = await app.browserWindow(page);
    const resize = (width,height) => win.evaluate((w,[width,height]) => w.setContentSize(width,height),[width,height]);
    const screenshot = async (name,target = page) => {
      if (!visual) return;
      const out = path.join(root,'build','qa-approval-menu');
      await fs.mkdir(out,{recursive:true});
      await target.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const captureWindow = target === page ? win : await app.browserWindow(target);
      try {
        await captureWindow.evaluate(async (w,file) => {
          const frame = await w.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
          if (frame.isEmpty()) throw new Error('Empty window capture');
          await process.getBuiltinModule('node:fs/promises').writeFile(file,frame.toPNG());
        },path.join(out,name+'.png'));
      } finally {
        if (captureWindow !== win) await captureWindow.dispose();
      }
    };
    await resize(1240,820);
    await expect(page.locator('#startup')).toBeHidden({timeout:30000});
    const trigger = page.locator('#composerApproval'), modal = page.locator('#modal');
    const menu = page.locator('#workspaceMenu');
    const modes = menu.getByRole('menuitemradio');
    for (const [agent,policy] of [
      ['Codex','请求批准'],['Gemini CLI','CLI 默认'],
      ['Qwen Code','CLI 默认'],['Step Code','扩展确认'],
    ]) {
      await page.locator('#pickHarness').click();
      await modal.locator('.provider-row').filter({hasText:agent}).click();
      if (agent!=='Codex') await modal.locator('.switch-native').click();
      await expect(trigger).toHaveAccessibleName('操作批准 · '+agent+' · '+policy,{timeout:30000});
      await trigger.press('Enter');
      await expect(menu).toBeVisible();
      await expect(modal).toBeHidden();
      await expect(menu).toHaveAttribute('data-placement','above');
      await expect(menu.locator('.surface-menu-heading')).toHaveText('应如何批准 '+agent+' 的操作？');
      await expect(menu.locator('.surface-menu-note')).toHaveText('更改仅对下次发送生效。');
      const supported=await page.evaluate(()=>availability.get(selected().harness).approval.modes.text);
      await expect(modes).toHaveCount(supported.length+(agent==='Codex' ? 0 : 1));
      if (agent === 'Codex') assert.deepEqual(await modes.evaluateAll(rows => rows.map(row => row.getAttribute('aria-label'))),
        ['请求批准','帮我批准','完全访问权限','自定义（config.toml）']);
      await expect(modes.first()).toHaveAttribute('aria-checked','true');
      await expect(modes.first()).toBeFocused();
      const [panel,anchor] = await Promise.all([menu.boundingBox(),trigger.boundingBox()]);
      assert.ok(panel.width <= 258 && Math.abs(panel.x-anchor.x) < 1 && panel.y+panel.height <= anchor.y);
      if (agent === 'Codex') await screenshot('codex-dark-options');
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      if (agent === 'Codex' && visual) {
        await page.evaluate(() => window.cognix.desktop.update({theme:'light'}));
        await expect(page.locator('html')).toHaveAttribute('data-color-theme','light');
        await trigger.click();
        await expect(menu).toBeVisible();
        await screenshot('codex-light-options');
        await page.locator('#prompt').click();
        await expect(menu).toBeHidden();
        await expect(page.locator('#prompt')).toBeFocused();
        await page.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
        await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
        // Render on-demand agents without installing them or changing a saved chat.
        for (const [id,name,version,labels] of [
          ['zcode','ZCode','0.18.0',['变更前确认','自动编辑','自主模式','完全访问','计划模式']],
          ['deepseek','DeepSeek Harness','0.3.0-rc.2',['工作区内修改','仅可查看','仅限工作区','完全权限']],
        ]) {
          await page.evaluate(({id,version,approval})=>{
            const previous=availability.get(id);
            availability.set(id,{id,version,available:true,approval});
            try {
              CognixApproval.composer({...selected(),harness:id},[]);
              document.querySelector('#composerApproval').click();
            } finally {
              if (previous) availability.set(id,previous);
              else availability.delete(id);
            }
          },{id,version,approval:approvalFor(id,version)});
          await expect(menu.locator('.surface-menu-heading')).toHaveText('应如何批准 '+name+' 的操作？');
          assert.deepEqual(await modes.evaluateAll(rows=>rows.map(row=>row.getAttribute('aria-label'))),labels);
          await expect(trigger).toHaveAccessibleName('操作批准 · '+name+' · '+labels[0]);
          await screenshot(id+'-dark-options');
          await page.keyboard.press('Escape');
          await page.evaluate(()=>syncSend());
        }
      }
    }
    // The last selected CLI is Step Code. Change the real desktop preference and reopen its menu.
    await page.keyboard.press('Control+,');
    await page.locator('#preference-category-agents').click();
    await page.locator('#pref-approval-stepcode').selectOption('step-auto');
    await expect(page.locator('.settings-feedback')).toHaveText('桌面设置已保存。');
    await page.locator('#closeModal').click();
    await expect(trigger).toHaveAccessibleName('操作批准 · Step Code · 自动批准');
    await trigger.press('Enter');
    const stepAuto = menu.getByRole('menuitemradio',{name:'自动批准',exact:true});
    await expect(menu.getByRole('menuitemradio',{name:/自动批准/})).toHaveCount(1);
    await expect(modes).toHaveCount(4);
    await expect(menu.getByRole('menuitemradio',{checked:true})).toHaveCount(1);
    await expect(stepAuto).toHaveAttribute('aria-checked','true');
    await expect(stepAuto).toBeFocused();
    await screenshot('step-auto-desktop-default');
    await page.keyboard.press('Escape');
    await page.locator('#pickHarness').click();
    await modal.locator('.provider-row').filter({hasText:'Gemini CLI'}).click();
    await modal.locator('.switch-native').click();
    // Media uses the CLI default until the user picks an override.
    await page.locator('#pdfInput').setInputFiles({name:'original.pdf',mimeType:'application/pdf',
      buffer:Buffer.from(require('./attachment-fixtures.cjs').blankPdf(),'base64')});
    await expect(trigger).toHaveAccessibleName(/CLI 默认/);
    await trigger.click();
    await expect(menu.locator('.surface-menu-note')).toContainText('额外权限请求会交给你确认');
    await expect(modes.filter({hasText:'自动批准编辑'})).toBeVisible();
    await screenshot('gemini-attachment-options');
    await menu.getByRole('menuitemradio',{name:'自动批准编辑'}).click();
    await expect(trigger).toHaveAccessibleName(/自动批准编辑/);
    await trigger.press('Enter');
    await expect(menu.getByRole('menuitemradio',{name:'自动批准编辑'})).toBeFocused();
    await expect(menu.getByRole('menuitemradio',{name:'自动批准编辑'})).toHaveAttribute('aria-checked','true');
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'移除 original.pdf'}).click();
    await expect(trigger).toHaveAccessibleName(/CLI 默认/);
    await page.locator('#pdfInput').setInputFiles({name:'original.pdf',mimeType:'application/pdf',
      buffer:Buffer.from(require('./attachment-fixtures.cjs').blankPdf(),'base64')});
    await page.keyboard.press('Escape');

    await win.evaluate(w => w.setMinimumSize(300,300));
    await resize(385,560);
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveAccessibleName(/CLI 默认/);
    await expect(page.locator('#pickHarness')).toBeVisible();
    await expect(page.locator('#pickModel')).toBeVisible();
    await page.locator('#prompt').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#pickFiles')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Space');
    await expect(menu).toBeVisible();
    const fits = await menu.evaluate(el => {
      const b=el.getBoundingClientRect();
      return b.left>=0 && b.top>=0 && b.right<=innerWidth+1 && b.bottom<=innerHeight+1;
    });
    assert.ok(fits,'narrow approval panel should fit the native viewport');
    await screenshot('narrow-approval');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await page.keyboard.press('Shift+F6');
    await expect(page.locator('#prompt')).toBeFocused();

    await resize(1240,820);
    await page.evaluate(draft => window.cognix.providers.save(draft),{id:'approval-test',name:'Approval test',
      protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{id:gateway.model}]});
    const qwenProvider = await page.evaluate(draft => window.cognix.providers.save(draft),{id:'approval-qwen',name:'Qwen approval test',
      protocol:'openai-chat',baseUrl:qwen.baseUrl,apiKey:qwen.apiKey,models:[{id:qwen.model}]});
    // Deliberately give just this disposable connection a more permissive
    // default so falling back from plan mode would actually write the marker.
    const {directory:qwenHome} = providerProfile({providerDirectory:path.join(profile,'provider-sessions')},'qwen',qwen.model,
      {...qwenProvider,id:'approval-qwen',protocol:'openai-chat',baseUrl:qwen.baseUrl});
    await fs.mkdir(qwenHome,{recursive:true});
    await fs.writeFile(path.join(qwenHome,'settings.json'),JSON.stringify({tools:{approvalMode:'auto-edit'}}));
    await page.locator('#newTemporaryChat').click();
    const temporary = page.locator('#temporaryApproval');
    await page.locator('#temporaryHarness').selectOption('codex');
    await expect(temporary).toHaveAccessibleName(/只读/);
    await temporary.press('Enter');
    await expect(menu.locator('.surface-menu-note')).toContainText('只读沙箱');
    await expect(modes).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(temporary).toBeFocused();
    await page.locator('#temporaryHarness').selectOption('stepcode');
    await expect(temporary).toHaveAccessibleName(/临时会话/);
    await temporary.press('Enter');
    await expect(page.locator('#temporaryDialog #workspaceMenu')).toBeVisible();
    await expect(menu.getByRole('menuitemradio',{name:'拒绝权限请求'})).toBeVisible();
    await screenshot('temporary-step');
    await menu.getByRole('menuitemradio',{name:'拒绝权限请求'}).click();
    await expect(temporary).toHaveAccessibleName(/拒绝权限请求/);
    await page.locator('#endTemporary').click();
    await page.locator('#newTemporaryChat').click();
    await page.locator('#temporaryHarness').selectOption('stepcode');
    await page.locator('#temporaryProvider').selectOption('approval-qwen');
    await expect(temporary).toHaveAccessibleName(/临时会话/);
    await temporary.click();
    await menu.getByRole('menuitemradio',{name:'拒绝权限请求'}).click();
    await expect(temporary).toHaveAccessibleName(/拒绝权限请求/);
    await page.locator('#temporaryPrompt').fill('Verify the reopened temporary session.');
    await page.locator('#temporarySend').click();
    await expect(page.locator('#temporaryStatus')).toContainText('回复已完成',{timeout:45000});
    await page.locator('#endTemporary').click();
    await page.getByRole('button',{name:'移除 original.pdf'}).click();
    await expect(trigger).toHaveAccessibleName(/CLI 默认/);
    await page.locator('#pickHarness').click();
    await modal.locator('.provider-row').filter({hasText:'Codex'}).click();
    await chooseChatModel(page,'approval-test',gateway.model);
    const switchCli = async name => {
      await page.locator('#pickHarness').click();
      await page.locator('#modal .harness-options .provider-row').filter({hasText:name}).click();
      await expect(modal).toBeHidden();
    };
    await page.locator('#prompt').fill('Keep this draft');
    const selectedModel = () => page.evaluate(() => {
      const {model,providerId,providerRevision,reasoningEffort} = selected();
      return {model,providerId,providerRevision,reasoningEffort};
    });
    const originalModel = await selectedModel();
    await switchCli('Qwen Code');
    await expect(page.locator('#currentHarness')).toHaveText('Qwen Code');
    assert.deepEqual(await selectedModel(),originalModel);
    await expect(page.locator('#send')).toBeEnabled();
    await switchCli('Gemini CLI');
    await expect(page.locator('#currentModelName')).toHaveText(gateway.model);
    assert.equal((await selectedModel()).providerId,'api:approval-test:gemini');
    await expect(page.locator('#send')).toBeEnabled();
    await switchCli('Codex');
    await expect(page.locator('#prompt')).toHaveValue('Keep this draft');
    assert.deepEqual(await selectedModel(),originalModel);
    await page.locator('#prompt').fill('TASKCASE_DENY');
    await page.locator('#send').click();
    await expect(page.locator('#turnProgress')).toContainText('待处理',{timeout:45000});
    await trigger.click();
    await screenshot('codex-pending-request');
    await menu.getByRole('menuitem',{name:'查看本轮请求'}).click();
    const deny = page.locator('#taskDialog').getByRole('button',{name:'拒绝并停止本轮'});
    await expect(page.locator('#taskDialog').getByRole('button',{name:'拒绝本次',exact:true})).toHaveCount(0);
    await deny.click();
    const idle = () => expect(page.locator('#composer')).toHaveAttribute('data-running','false',{timeout:45000});
    await idle();
    await expect(page.locator('#messages .message.assistant').last()).toHaveAttribute('data-state','cancelled');
    if (await page.locator('#taskDialog').isVisible()) await page.keyboard.press('Escape');
    const selectCustom = async () => {
      await trigger.click();
      await menu.getByRole('menuitemradio',{name:'自定义（config.toml）'}).click();
      await expect(trigger).toHaveAccessibleName(/自定义/);
    };
    // Opening and dismissing the menu does not apply a choice.
    await trigger.click();
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAccessibleName(/请求批准/);
    await selectCustom();
    await page.locator('#prompt').fill('TASKCASE_NEVER');
    await page.locator('#send').click();
    await expect.poll(() => gateway.calls.filter(row=>row.scenario==='NEVER').at(-1)?.outputs.at(-1)?.output,
      {timeout:30000}).toMatch(/approval policy|never|reject/i);
    await assert.rejects(fs.access(path.join(workspace,'cognix-approval-test.txt')),{code:'ENOENT'});
    await idle();
    await expect(trigger).toHaveAccessibleName(/请求批准/);
    await page.locator('#prompt').fill('TASKCASE_ALLOW');
    await page.locator('#send').click();
    await expect.poll(() => gateway.counts.get('ALLOW'),{timeout:30000}).toBe(2);
    gateway.release('ALLOW');
    await expect(page.locator('#turnProgress')).toContainText('待处理',{timeout:45000});
    await trigger.click();
    await expect(modes.filter({hasText:'下次发送'})).toHaveCount(4);
    await expect(menu).toContainText('预选仅用于下次手动发送');
    await menu.getByRole('menuitem',{name:'查看本轮请求'}).click();
    await page.locator('#taskDialog').getByRole('button',{name:'允许本次'}).click();
    await expect.poll(() => gateway.calls.filter(row=>row.scenario==='ALLOW').at(-1)?.outputs.at(-1)?.output,
      {timeout:30000}).toMatch(/COGNIX_SAFE_APPROVAL/);
    assert.match(await fs.readFile(path.join(workspace,'cognix-approval-test.txt'),'utf8'),/COGNIX_SAFE_APPROVAL/);
    await idle();
    if (await page.locator('#taskDialog').isVisible()) await page.keyboard.press('Escape');
    await selectCustom();
    await page.locator('#prompt').fill('TASKCASE_CANCEL');
    await page.locator('#send').click();
    await expect.poll(() => gateway.counts.get('CANCEL'),{timeout:30000}).toBe(1);
    await trigger.click();
    await expect(modes.filter({hasText:'下次发送'})).toHaveCount(4);
    await expect(menu).toContainText('自定义（config.toml）');
    await screenshot('codex-running-locked');
    await page.keyboard.press('Escape');
    const peerOpening = app.waitForEvent('window');
    await page.evaluate(() => window.cognix.desktop.action({type:'window',chatId:selected().id}));
    const peer = await peerOpening;
    await expect(peer.locator('#composerApproval')).toHaveAccessibleName(/自定义/,{timeout:30000});
    await peer.locator('#composerApproval').click();
    await expect(peer.locator('#workspaceMenu').getByRole('menuitemradio')).toHaveCount(0);
    await expect(peer.locator('#workspaceMenu')).toContainText('本轮结束后可更改');
    await screenshot('codex-peer-locked',peer);
    await peer.evaluate(() => {delete activeIn(selected().id).reply.runApprovalMode;syncSend();});
    await expect(peer.locator('#composerApproval')).toHaveAccessibleName(/方式未记录/);
    await peer.keyboard.press('Escape');
    await page.locator('#send').click();
    await idle();
    await expect(trigger).toHaveAccessibleName(/请求批准/);
    await switchCli('Qwen Code');
    await expect(page.locator('#currentHarness')).toHaveText('Qwen Code');
    assert.equal((await selectedModel()).providerId,'approval-test');
    assert.equal((await selectedModel()).model,gateway.model);
    await switchCli('Codex');
    await expect(page.locator('#currentHarness')).toHaveText('Codex');
    await selectCustom();
    await win.dispose();
    win = null;
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    win = await app.browserWindow(page);
    await resize(1240,820);
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('#composerApproval')).toHaveAccessibleName(/请求批准/,{timeout:30000});
    const currentTrigger = page.locator('#composerApproval');
    const choosePlan = async () => {
      await currentTrigger.click();
      await page.locator('#workspaceMenu').getByRole('menuitemradio',{name:'计划模式'}).click();
      await expect(currentTrigger).toHaveAccessibleName(/计划模式/);
    };
    await page.evaluate(async ({workspace,model}) => {
      await refreshProviderConnections();
      const connection = chatConnection('approval-qwen');
      const route = {cwd:workspace,harness:'qwen',model,providerId:connection.id,providerRevision:connection.revision};
      for (const title of ['QA Qwen A','QA Qwen B']) state.chats.unshift({...createChat(route),title});
      openChat(state.chats.find(chat=>chat.title==='QA Qwen A').id);
      await save(true);
    },{workspace,model:qwen.model});
    await choosePlan();
    await page.evaluate(() => openChat(state.chats.find(chat=>chat.title==='QA Qwen B').id));
    await expect(currentTrigger).toHaveAccessibleName(/CLI 默认/);
    await choosePlan();
    const qwenBefore = qwen.requests.length;
    await page.evaluate(() => {
      window.approvalVerifiedQwen = availability.get('qwen');
      availability.set('qwen',{...window.approvalVerifiedQwen,versionVerified:false,approval:undefined});
      syncSend();
    });
    await expect(currentTrigger).toHaveAccessibleName(/不可用/);
    await page.locator('#prompt').fill('VERIFY_QWEN_PLAN');
    await page.locator('#send').click();
    await expect(currentTrigger).toHaveAccessibleName(/不可用/);
    assert.equal(qwen.requests.length,qwenBefore);
    await currentTrigger.click();
    await expect(page.locator('#workspaceMenu').getByRole('menuitemradio',{name:'使用 CLI 默认'})).toHaveAttribute('aria-checked','false');
    await screenshot('qwen-mode-unavailable');
    await page.keyboard.press('Escape');
    await page.evaluate(() => {availability.set('qwen',window.approvalVerifiedQwen);syncSend();});
    await expect(currentTrigger).toHaveAccessibleName(/计划模式/);
    await page.keyboard.press('Control+,');
    await page.locator('#preference-category-agents').click();
    for (const [harness,mode] of [['codex','codex-custom'],['gemini','auto_edit'],['qwen','plan'],['stepcode','confirm']]) {
      const select = page.locator('#pref-approval-'+harness);
      await expect(select).toBeEnabled();
      await select.selectOption(mode);
      await expect(page.locator('.settings-feedback')).toHaveText('桌面设置已保存。');
    }
    await screenshot('cli-approval-defaults');
    await page.locator('#closeModal').click();
    await currentTrigger.click();
    await page.locator('#workspaceMenu').getByRole('menuitemradio',{name:'使用 CLI 默认'}).click();
    await expect(currentTrigger).toHaveAccessibleName(/CLI 默认/);
    await currentTrigger.click();
    await expect(page.locator('#workspaceMenu').getByRole('menuitemradio',{name:'使用 CLI 默认'})).toHaveAttribute('aria-checked','true');
    await page.locator('#workspaceMenu').getByRole('menuitemradio',{name:'计划模式',exact:true}).click();
    await expect(currentTrigger).toHaveAccessibleName(/计划模式/);
    await page.locator('#send').click();
    await expect.poll(() => qwen.requests.at(-1)?.messages.findLast(row=>row.role==='tool')?.content,
      {timeout:45000}).toEqual(expect.arrayContaining([expect.objectContaining({text:expect.stringMatching(/declined|deny|plan mode/i)})]));
    assert.equal(qwenAttempted,true);
    await assert.rejects(fs.access(qwenFilename),{code:'ENOENT'});
    await expect(page.locator('#composer')).toHaveAttribute('data-running','false',{timeout:45000});
    await expect(currentTrigger).toHaveAccessibleName(/计划模式/);
    await win.dispose();
    win = null;
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('#composerApproval')).toHaveAccessibleName(/计划模式/,{timeout:30000});
    assert.deepEqual(await page.evaluate(async () => (await window.cognix.desktop.info()).settings.approvalDefaults),
      {codex:'codex-custom',gemini:'auto_edit',qwen:'plan',stepcode:'confirm'});
    assert.deepEqual(errors,[]);
    assert.deepEqual(gateway.errors,[]);
    console.log('PASS: four bundled harnesses, attachments, temporary reopen, keyboard, narrow window, real Codex allow/deny, shared active mode, cancellation, restart, Qwen chat switch and invalidation.');
  } finally {
    await win?.dispose();
    await app?.close();
    await gateway?.close();
    await qwen?.close();
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-approval-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5}).catch(error=>console.error('Temporary profile cleanup:',error.message));
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

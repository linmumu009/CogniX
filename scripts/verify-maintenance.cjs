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

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-maintenance-'));
  const gateway = await startProviderFixture();
  const exe = process.env.COGNIX_REVIEW_EXE;
  const version = require('../package.json').version;
  const id = 'private-test-provider', name = 'Private QA connection';
  const errors = [];
  let app;
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',language:'zh-CN',notifications:false}));
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    const win = await app.firstWindow();win.on('pageerror',e => errors.push(e.message));
    const modal = win.locator('#modal'), button = name => modal.getByRole('button',{name,exact:true});
    await expect(win.locator('#firstUseHelp')).toBeVisible();
    await win.locator('#firstUseHelp').click();await expect(modal).toContainText('开始第一段对话');
    await button('打开智能体管理').click();await expect(win.locator('#manageProviders')).toBeVisible();
    await win.locator('#closeModal').click();
    // Seed one isolated saved route; exercise the real catalog with a deliberately
    // invalid fixture key. The repair editor below replaces it interactively.
    await win.evaluate(async input => {
      await window.cognix.providers.save(input);
      try {await window.cognix.providers.discover({baseUrl:input.baseUrl,protocol:input.protocol},input.id);}
      catch {return;}
      throw new Error('Expected the fixture to reject the wrong key.');
    },{id,name,protocol:'openai-responses',baseUrl:gateway.baseUrl,models:[{id:gateway.model}],apiKey:'fixture-deliberately-invalid'});
    await app.evaluate(({shell}) => {
      globalThis.maintenanceExternal=[];
      shell.openExternal=async url=>{globalThis.maintenanceExternal.push(url);};
    });
    await win.evaluate(()=>{navigator.clipboard.writeText=async text=>{window.copiedMaintenanceReport=text;};});
    await win.locator('#desktopSettings').click();await win.locator('#preference-category-support').click();
    await expect(win.locator('#clientVersion')).toContainText('CogniX '+version);
    await expect(win.locator('#copyDiagnostics')).toBeDisabled();
    await win.locator('#previewDiagnostics').click();
    const report = win.locator('#diagnosticPreview');
    await expect(report).toHaveValue(/鉴权或账号权限失败/,{timeout:45000});
    const initial = await report.inputValue();
    for (const raw of [id,name,gateway.apiKey,gateway.baseUrl,gateway.model,profile,'fixture-deliberately-invalid']) {
      assert.ok(!initial.includes(raw),'support preview contains private fixture data');
    }
    await win.locator('#copyDiagnostics').click();
    assert.equal(await win.evaluate(()=>window.copiedMaintenanceReport),initial);
    await button('在 GitHub 填写反馈').click();
    assert.deepEqual(await app.evaluate(()=>globalThis.maintenanceExternal),['https://github.com/linmumu009/CogniX/issues/new']);
    await win.locator('#checkClientUpdate').click();
    if (await win.locator('#clientUpdateAuto').count()) {
      const status=win.locator('.maintenance-status').first();
      await expect(status).toHaveText(/已是最新版本|发现新版本|重启以更新|无法连接|限流|发布信息|更新服务|暂无适用/,{timeout:35000});
      console.log(await status.innerText());
      if (await win.locator('#clientUpdateDialog').isVisible()) await win.locator('#clientUpdateClose').click();
    } else {
      const status=win.locator('.maintenance-status').filter({hasText:'GitHub 稳定发布'});
      await expect(status).toContainText('main 源码',{timeout:35000});
      console.log(await status.innerText());
    }
    await win.locator('#repairEdit').click();
    await expect(modal.locator('.connection-nav-item[aria-current=true]')).toHaveAttribute('data-id',id);
    await win.getByLabel('API 密钥',{exact:true}).fill(gateway.apiKey);
    await button('获取可用模型').click();
    await expect(modal.getByRole('checkbox',{name:gateway.model,exact:true})).toBeVisible();
    await button('保存供应商').click();
    await expect(win.getByLabel('API 密钥',{exact:true})).toHaveValue('');
    await button('返回').click();
    await expect(win.locator('#repairConnection')).toHaveValue(id);
    await expect(win.locator('#repairEdit')).toBeFocused();
    await win.locator('#repairHarness').selectOption('codex');
    await win.locator('#repairTest').click();
    await expect(modal).toContainText('所选模型已返回测试回复。',{timeout:65000});
    await win.locator('#previewDiagnostics').click();await expect(report).toHaveValue(/单次推理测试 · codex · 自定义连接 · 成功/,{timeout:45000});
    assert.equal(gateway.requests.length,1);
    await win.evaluate(()=>window.cognix.desktop.update({language:'en'}));
    await expect(modal.getByRole('heading',{name:'App maintenance',exact:true})).toBeVisible();
    await expect(report).toHaveValue(/Model test · codex · Custom connection · OK/);
    await expect(win.locator('#repairConnection')).toHaveValue(id);
    assert.deepEqual(errors,[]);
    console.log('PASS: first-run and reopened help; client/source/release checks; actual catalog rejection, private preview, explicit copy and bare issue URL; targeted provider credential repair and real Codex reply.');
  } finally {
    if (app) await app.close().catch(()=>{});
    await gateway.close();
    const dir=await fs.realpath(profile);
    if (path.dirname(dir)===temp && path.basename(dir).startsWith('cognix-maintenance-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

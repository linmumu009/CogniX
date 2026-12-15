'use strict';

// Run with a prepared default bundle and the CLI distributions from a previous
// CogniX installation. A second library can supply DeepSeek and Claude.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const installed = process.argv[2];
const wait = {timeout:45000};

async function verify() {
  if (!installed) throw new Error('Pass the path to a CogniX harnesses directory containing installed Antigravity and ZCode distributions.');
  const output = path.join(root,'build','qa-agent-settings');
  await fs.mkdir(output,{recursive:true});
  const profile = await fs.mkdtemp(path.join(output,'profile-'));
  const library = path.join(profile,'harnesses');
  const managed = ['antigravity','zcode'];
  const eligible = ['codex','gemini','qwen','stepcode'];
  const bundled = process.env.COGNIX_REVIEW_EXE ?
    JSON.parse(await fs.readFile(path.join(path.dirname(process.env.COGNIX_REVIEW_EXE),'distribution.json'),'utf8')).harnesses.map(row=>row.id) : eligible;
  let app,page;
  const errors = [];
  const manager = () => page.locator('#settings-section-agents');
  const defaults = () => manager().locator('.preference-approval-defaults select');
  const prefs = () => page.evaluate(async () => (await window.cognix.desktop.info()).settings.approvalDefaults);
  const retry = () => manager().getByRole('button',{name:'重新检测',exact:true}).click();
  async function launch() {
    app = await _electron.launch({executablePath:process.env.COGNIX_REVIEW_EXE || process.env.COGNIX_TEST_ELECTRON_EXE ||
      path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(process.env.COGNIX_REVIEW_EXE ? [] : [root]),'--headless','--user-data-dir='+profile],
      env:{...process.env,USERPROFILE:profile,HOME:profile},timeout:45000});
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
    page = await app.firstWindow(wait);
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
    await page.locator('#desktopSettings').click();
    await page.locator('#preference-category-agents').click();
    await expect(manager().locator('h4')).toHaveText(['CLI 默认批准方式','开源智能体管理','闭源智能体管理']);
    await expect(manager().locator('.manager-row')).toHaveCount(8,wait);
  }
  function checkDefaults(ids) {
    return expect.poll(() => defaults().evaluateAll(nodes => nodes.map(n => n.id.replace('pref-approval-',''))),wait).toEqual(ids);
  }
  function row(id) {return manager().locator('.manager-row[data-harness="'+id+'"]');}
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
      language:'zh-CN',hotkey:'',notifications:false,tray:false,pet:false}));
    await launch();
    const ids = section => manager().getByRole('region',{name:section})
      .locator('.manager-row').evaluateAll(nodes => nodes.map(n => n.dataset.harness));
    assert.deepEqual(await ids('开源智能体管理'),[...eligible,'zcode','deepseek']);
    assert.deepEqual(await ids('闭源智能体管理'),['antigravity','claude']);
    await checkDefaults(bundled);
    await expect(row('deepseek').locator('select.harness-channel')).toHaveValue('preview');
    await expect(row('claude').locator('select.harness-channel option')).toHaveText(['稳定版','最新版']);
    for (const id of [...eligible,...managed,'deepseek','claude'].filter(id=>!bundled.includes(id))) {
      await expect(row(id).getByRole('button',{name:/下载并安装/})).toBeVisible();
      await expect(row(id).getByRole('button',{name:'打开独立 CLI 登录'})).toHaveCount(0);
      await assert.rejects(fs.access(path.join(library,id)),{code:'ENOENT'});
    }
    console.log('Fresh profile: eight management rows, only installed agents have approval controls.');
    await fs.mkdir(library,{recursive:true});
    for (const id of managed) await fs.cp(path.join(installed,id),path.join(library,id),{recursive:true});
    await retry();
    await checkDefaults([...bundled,...managed]);
    for (const [id,value] of [['antigravity','auto'],['zcode','ask']]) {
      await expect(row(id).getByRole('button',{name:'打开独立 CLI 登录'})).toBeVisible();
      await manager().locator('#pref-approval-'+id).selectOption(value);
      await expect.poll(async () => (await prefs())[id]).toBe(value);
    }
    const held = path.join(profile,'held-antigravity');
    await fs.rename(path.join(library,'antigravity'),held);
    await retry();
    await checkDefaults([...bundled,'zcode']);
    await manager().locator('#pref-approval-zcode').selectOption('plan');
    await expect.poll(prefs).toEqual({antigravity:'auto',zcode:'plan'});
    await app.close();app = undefined;
    await fs.rename(held,path.join(library,'antigravity'));
    await launch();
    await checkDefaults([...bundled,...managed]);
    await expect(manager().locator('#pref-approval-antigravity')).toHaveValue('auto');
    await expect(manager().locator('#pref-approval-zcode')).toHaveValue('plan');
    if (process.argv[3]) {
      for (const id of ['deepseek','claude']) await fs.cp(path.join(process.argv[3],id),path.join(library,id),{recursive:true});
      await retry();
      await checkDefaults([...bundled,...managed,'deepseek','claude']);
      await expect(row('claude').getByRole('button',{name:'打开独立 CLI 登录'})).toBeVisible();
      await expect(row('deepseek').getByRole('button',{name:'打开独立 CLI 登录'})).toHaveCount(0);
      await expect(manager().locator('#pref-approval-deepseek option')).toHaveCount(1);
      await expect(manager().locator('#pref-approval-claude option')).toHaveCount(3);
    }
    assert.deepEqual(errors,[]);
    console.log('Existing installations: both independent login actions and saved defaults restored after a CLI went offline and the app restarted.');
  } finally {
    await app?.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target)===await fs.realpath(output) && path.basename(target).startsWith('profile-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

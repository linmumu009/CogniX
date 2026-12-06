'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-approval-'));
  const visual = process.argv.includes('--visual');
  let app,win,gateway;
  try {
    gateway = await taskProvider();
    const codexHome = path.join(profile,'codex-home');
    await fs.mkdir(codexHome);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'), JSON.stringify({
      firstConnectionConfigured:true,language:'zh-CN',theme:'dark',tray:false,hotkey:'',pet:false,
    }));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--headless','--user-data-dir='+profile],timeout:45000,env:{...process.env,CODEX_HOME:codexHome}});
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    win = await app.browserWindow(page);
    const resize = (width,height) => win.evaluate((w,[width,height]) => w.setContentSize(width,height),[width,height]);
    const screenshot = async name => {
      if (!visual) return;
      const out = path.join(root,'build','ui-next-review','approval');
      await fs.mkdir(out,{recursive:true});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await win.evaluate(async (w,file) => {
        const frame = await w.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (frame.isEmpty()) throw new Error('Empty window capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,frame.toPNG());
      },path.join(out,name+'.png'));
    };
    await resize(1260,820);
    await expect(page.locator('#startup')).toBeHidden({timeout:30000});
    const trigger = page.locator('#composerApproval'), modal = page.locator('#modal');
    for (const [agent,policy,detail] of [
      ['Codex','按需批准','任务运行面板'],['Gemini CLI','CLI 配置','文本对话通道'],
      ['Qwen Code','CLI 配置','文本对话通道'],['Step Code','扩展确认','工具的执行权限'],
    ]) {
      await page.locator('#pickHarness').click();
      await modal.locator('.provider-row').filter({hasText:agent}).click();
      await expect(trigger).toHaveAccessibleName('操作批准 · '+agent+' · '+policy,{timeout:30000});
      await trigger.press('Enter');
      await expect(modal.locator('.approval-detail')).toContainText(detail);
      if (agent === 'Codex') await screenshot('codex-dark-policy');
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
    }
    await page.locator('#pickHarness').click();
    await modal.locator('.provider-row').filter({hasText:'Gemini CLI'}).click();
    // Only original media, not text excerpts, takes the ACP permission path.
    await page.locator('#pdfInput').setInputFiles({name:'original.pdf',mimeType:'application/pdf',
      buffer:Buffer.from(require('./attachment-fixtures.cjs').blankPdf(),'base64')});
    await expect(trigger).toHaveAccessibleName(/不追加授权/);
    await trigger.click();
    await expect(modal.locator('.approval-detail')).toContainText('取消该请求');
    await page.keyboard.press('Escape');

    await win.evaluate(w => w.setMinimumSize(300,300));
    await resize(385,560);
    await expect(page.locator('#composerApproval span')).toBeHidden();
    await expect(page.locator('#pickHarness')).toBeVisible();
    await expect(page.locator('#pickModel')).toBeVisible();
    await page.locator('#prompt').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#pickFiles')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Space');
    await expect(modal).toBeVisible();
    const fits = await modal.evaluate(el => {
      const b=el.getBoundingClientRect();
      return b.left>=0 && b.top>=0 && b.right<=innerWidth+1 && b.bottom<=innerHeight+1;
    });
    assert.ok(fits,'narrow approval panel should fit the native viewport');
    await screenshot('narrow-approval');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+F6');
    await expect(page.locator('#prompt')).toBeFocused();

    await resize(1260,820);
    await page.evaluate(draft => window.cognix.providers.save(draft),{id:'approval-test',name:'Approval test',
      protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{id:gateway.model}]});
    await page.locator('#newTemporaryChat').click();
    const temporary = page.locator('#temporaryApproval');
    await page.locator('#temporaryHarness').selectOption('codex');
    await expect(temporary).toHaveAccessibleName(/只读/);
    await temporary.press('Enter');
    await expect(modal.locator('.approval-detail')).toContainText('只读沙箱');
    await page.keyboard.press('Escape');
    await expect(temporary).toBeFocused();
    await page.locator('#temporaryHarness').selectOption('stepcode');
    await expect(temporary).toHaveAccessibleName(/临时会话/);
    await temporary.press('Enter');
    await expect(modal.locator('.approval-detail')).toContainText('独立配置');
    await screenshot('temporary-step');
    await page.keyboard.press('Escape');
    await page.locator('#endTemporary').click();
    await page.getByRole('button',{name:'移除 original.pdf'}).click();
    await expect(trigger).toHaveAccessibleName(/CLI 配置/);
    await page.locator('#pickHarness').click();
    await modal.locator('.provider-row').filter({hasText:'Codex'}).click();
    await page.evaluate(() => refreshProviderConnections());
    await page.locator('#pickModel').click();
    await modal.getByLabel('模型连接',{exact:true}).selectOption('approval-test');
    await modal.getByLabel('连接中的模型',{exact:true}).selectOption(gateway.model);
    await modal.getByRole('button',{name:'应用',exact:true}).click();
    await page.locator('#prompt').fill('TASKCASE_DENY');
    await page.locator('#send').click();
    await expect(page.locator('#turnProgress')).toContainText('待处理',{timeout:45000});
    await trigger.click();
    await screenshot('codex-pending-request');
    await modal.getByRole('button',{name:'查看本轮请求'}).click();
    const deny = page.locator('#taskDialog').getByRole('button',{name:'拒绝本次'});
    await deny.click();
    await expect.poll(() => gateway.calls.at(-1)?.outputs.at(-1)?.output,{timeout:30000}).toMatch(/rejected by user/i);
    assert.deepEqual(errors,[]);
    console.log('PASS: four bundled harnesses, original media, temporary sessions, keyboard focus, narrow window and real Codex denial');
  } finally {
    await win?.dispose();
    await app?.close();
    await gateway?.close();
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-approval-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {imageGateway,images} = require('./media-image-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

async function verify() {
  const tmp = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(tmp,'cognix-image-ui-'));
  const profile = path.join(dir,'source'),backup=path.join(dir,'single.cognix.json'),out=path.join(dir,'result.png');
  const gw = await imageGateway();
  let app,win;
  const errors = [];
  async function launch(data) {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+data],timeout:30000});
    win = await app.firstWindow();win.on('pageerror',e => errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:15000});
    await app.evaluate(({dialog},{backup,out}) => {
      dialog.showSaveDialog = async (_owner,options) =>
        ({canceled:false,filePath:options.defaultPath.endsWith('.json') ? backup : out});
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[backup]});
    },{backup,out});
  }
  const chat = () => win.evaluate(async () => {
    const state = await window.cognix.loadState();return state.chats.find(c=>c.id === state.selected);
  });
  async function studio() {await win.locator('#openMedia').click();await win.locator('#openMediaImages').click();}
  const results = () => win.locator('.media-image-result');
  const submit = () => win.locator('#imageSubmit').click();
  async function close() {if (app) {await app.close();app=null;}}
  try {
    await launch(profile);
    await win.evaluate(baseUrl=>window.cognix.providers.save({id:'media-test',name:'测试图像端点',protocol:'openai-responses',
      baseUrl,apiKey:'fixture-only',models:[{id:'fixture-image',name:'Fixture image'}]}),gw.baseUrl);
    await win.locator('#prompt').fill('这是保留的文字草稿');
    await studio();
    await win.locator('#imagePrompt').fill('一张草绿色的卡片');
    await win.locator('#imageSize').selectOption('1024x1536');
    gw.behavior.next='error';await submit();await expect(win.locator('#imageStatus')).toContainText('403');
    assert.equal((await chat()).messages.length,0);
    gw.behavior.next='hold';await submit();
    await expect.poll(()=>gw.calls.length).toBe(2);await win.locator('#imageCancel').click();
    await expect(win.locator('#imageStatus')).toContainText('取消');assert.equal((await chat()).messages.length,0);
    for (const dismissal of ['close button','Escape']) {
      const before = gw.calls.length;
      gw.behavior.next='hold';await submit();
      await expect.poll(()=>gw.calls.length).toBe(before+1);
      if (dismissal === 'Escape') await win.keyboard.press('Escape');
      else await win.locator('#closeModal').click();
      await expect(win.locator('#modal')).not.toBeVisible();
      await expect.poll(()=>gw.calls[before].cancelled,{message:dismissal+' must abort the upstream HTTP request'}).toBe(true);
      assert.equal((await chat()).messages.length,0);await expect(win.locator('#prompt')).toHaveValue('这是保留的文字草稿');
      await studio();await win.locator('#imagePrompt').fill('一张草绿色的卡片');await win.locator('#imageSize').selectOption('1024x1536');
    }
    await submit();await expect(results()).toHaveCount(1);
    assert.equal(gw.calls.at(-1).size,'1024x1536');assert.equal(gw.calls.at(-1).model,'fixture-image');
    await results().first().locator('.media-image-preview').click();
    await expect(win.locator('#answerPreview .answer-preview-image')).toBeVisible();
    await win.locator('#answerPreview').getByRole('button',{name:'保存到资料库'}).click();
    await expect(win.locator('#answerPreview')).toContainText('已保存到本机资料库');await win.locator('#answerPreview').getByRole('button',{name:'关闭预览'}).click();
    await results().first().locator('.image-edit').click();await win.locator('#imagePrompt').fill('改为蓝绿色');await submit();
    await expect(results()).toHaveCount(2);assert.equal(gw.calls.at(-1).url,'/v1/images/edits');assert.equal(gw.calls.at(-1).image,images[0]);
    await results().nth(1).locator('.image-variation').click();
    await expect(win.locator('#imagePrompt')).not.toHaveValue('');await submit();
    await expect(results()).toHaveCount(3);assert.equal(gw.calls.at(-1).image,images[1]);
    await results().nth(1).locator('.image-save-as').click();
    await expect.poll(()=>fs.readFile(out).then(b=>b.toString('base64')).catch(()=>'' )).toBe(images[1]);
    await results().nth(1).getByRole('button',{name:'加入本轮附件'}).click();
    await expect(win.locator('#attachments .file-chip')).toHaveCount(1);
    await expect(win.locator('#prompt')).toHaveValue('这是保留的文字草稿');
    const source = await chat();
    await win.evaluate(async chatId => {
      await save(true);await window.cognix.privacy.export({chatId});
    },source.id);
    await close();await launch(profile);
    await expect(results()).toHaveCount(3);await expect(win.locator('#attachments .file-chip')).toHaveCount(1);
    await results().nth(1).locator('.media-image-preview').click();
    await expect(win.locator('#answerPreview .answer-preview-image')).toHaveAttribute('src','data:image/png;base64,'+images[1]);
    await close();await launch(path.join(dir,'restored'));
    const imported = await win.evaluate(async () => {
      const preview = await window.cognix.privacy.previewImport();
      return window.cognix.privacy.restore({token:preview.token,conflicts:'copy'});
    });
    await win.evaluate(id=>window.cognix.desktop.action({type:'main',chatId:id}),imported.firstChatId);
    await expect(results()).toHaveCount(3);
    await results().nth(1).locator('.media-image-preview').click();
    await expect(win.locator('#answerPreview .answer-preview-image')).toHaveAttribute('src','data:image/png;base64,'+images[1]);
    assert.deepEqual(errors,[]);
    console.log('PASS: Windows image generation, edit and prompted variation; rejected and cancelled calls, retry, selected size, saved original bytes, library, editable text and image draft, restart and single-chat restore with both originals.');
  } finally {
    await close();await gw.close();
    if (path.dirname(dir) === tmp && path.basename(dir).startsWith('cognix-image-ui-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

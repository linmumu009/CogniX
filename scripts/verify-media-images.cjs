'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {imageGateway,images:microImages} = require('./media-image-fixture.cjs');
const {snapshot,layout,fits,visual} = require('./media-visual-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

async function verify() {
  const tmp = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(tmp,'cognix-image-ui-'));
  const profile = path.join(dir,'source'),backup=path.join(dir,'single.cognix.json'),out=path.join(dir,'result.png');
  const images = [...microImages];
  const gw = await imageGateway(images);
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
  async function studio() {await win.locator('#pickFiles').click();await win.locator('#openMedia').click();await win.locator('#openMediaImages').click();}
  const results = () => win.locator('.media-image-result');
  const submit = () => win.locator('#imageSubmit').click();
  async function close() {if (app) {await app.close();app=null;}}
  try {
    await launch(profile);
    await layout(app,win,{width:1240,height:820,theme:'light'});
    if (visual) {
      // Test-only landscape cards exercise realistic image bounds and zoom.
      const cards = await win.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 480;canvas.height = 720;
        const ctx = canvas.getContext('2d');
        return [['#b2c6ae','#f5e6bd','#52745f','#254d45'],['#9ebfc2','#ebe8d9','#4b7e82','#204d56']].map(palette => {
          const sky = ctx.createLinearGradient(0,0,0,560);
          sky.addColorStop(0,palette[0]);sky.addColorStop(1,palette[1]);
          ctx.fillStyle = sky;ctx.fillRect(0,0,480,720);
          ctx.fillStyle = '#fff4d4';ctx.beginPath();ctx.arc(330,215,56,0,2*Math.PI);ctx.fill();
          for (const [height,ink] of [[320,palette[2]],[412,palette[3]]]) {
            ctx.fillStyle = ink;ctx.beginPath();ctx.moveTo(0,height+65);
            ctx.bezierCurveTo(115,height-110,175,height+85,281,height+10);
            ctx.quadraticCurveTo(384,height-56,480,height+38);
            ctx.lineTo(480,720);ctx.lineTo(0,720);ctx.fill();
          }
          ctx.fillStyle = '#fff4d4';ctx.font = '32px Segoe UI';ctx.fillText('纸上远山',38,644);
          return canvas.toDataURL('image/png').split(',')[1];
        });
      });
      images.splice(0,images.length,...cards);
    }
    await win.evaluate(baseUrl=>window.cognix.providers.save({id:'media-test',name:'测试图像端点',protocol:'openai-responses',
      baseUrl,apiKey:'fixture-only',models:[{id:'fixture-image',name:'Fixture image'}]}),gw.baseUrl);
    await win.locator('#prompt').fill('这是保留的文字草稿');
    await studio();
    await win.locator('#imagePrompt').fill('一张草绿色的卡片');
    await win.locator('#imageSize').selectOption('1024x1536');
    gw.behavior.next='error';await submit();await expect(win.locator('#imageStatus')).toContainText('403');
    if (visual) await expect(win.locator('.image-stage')).toHaveAttribute('data-phase','error');
    await snapshot(app,win,'image-failed');
    assert.equal((await chat()).messages.length,0);
    gw.behavior.next='hold';await submit();
    await expect.poll(()=>gw.calls.length).toBe(2);
    if (visual) {
      await expect(win.locator('.image-stage')).toHaveAttribute('data-phase','working');
      await expect(win.locator('#imageCancel')).toBeFocused();
    }
    await snapshot(app,win,'image-generating');
    await win.locator('#imageCancel').click();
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
    if (visual) {
      await expect(results().first().locator('.media-image-preview')).toHaveAttribute('data-state','ready');
      await snapshot(app,win,'image-result');
      if (await win.locator('#noticeDismiss').isVisible()) await win.locator('#noticeDismiss').click();
    }
    assert.equal(gw.calls.at(-1).size,'1024x1536');assert.equal(gw.calls.at(-1).model,'fixture-image');
    await results().first().locator('.media-image-preview').click();
    await expect(win.locator('#answerPreview .answer-preview-image')).toBeVisible();
    if (visual) {
      const image = win.locator('#answerPreview .answer-preview-image');
      const originalWidth = (await image.boundingBox()).width;
      await win.locator('#answerPreview .document-zoom select').selectOption('150');
      await expect.poll(async () => (await image.boundingBox()).width).toBeGreaterThan(originalWidth);
      await snapshot(app,win,'image-zoom');
    }
    await win.locator('#answerPreview').getByRole('button',{name:'保存到资料库'}).click();
    await expect(win.locator('#answerPreview')).toContainText('已保存到本机资料库');await win.locator('#answerPreview').getByRole('button',{name:'关闭预览'}).click();
    if (visual) {
      await expect(results().first().locator('.media-image-preview')).toBeFocused();
      await layout(app,win,{width:740,height:610,theme:'dark',fontSize:'extra-large'});
    }
    await results().first().locator('.image-edit').click();await win.locator('#imagePrompt').fill('改为蓝绿色');
    if (visual) {
      await expect(win.locator('.image-stage-reference')).toBeVisible();
      await expect(win.locator('#imageSubmit')).toHaveText('应用编辑');
      assert.ok(await fits(win,'#imageSubmit'));
      await snapshot(app,win,'image-edit-dark');
    }
    await submit();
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

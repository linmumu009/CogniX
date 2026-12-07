'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {createRequire} = require('node:module');
const {imageGateway,images} = require('./media-image-fixture.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');
const {blankPdf} = require('./attachment-fixtures.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

// Keep the provider ID, endpoint, model and credential identical on retry.
// Reject one native request before forwarding subsequent ones to the usual fixture.
async function retryFixture() {
  const backend = await startProviderFixture('openai-chat');
  const target = new URL(backend.baseUrl);
  let rejectNext = false;
  const rejected = [];
  const server = http.createServer(async (req,res)=>{
    if (rejectNext && req.method === 'POST' && req.url === '/v1/chat/completions' &&
        req.headers.authorization === 'Bearer '+backend.apiKey) {
      rejectNext = false;
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      rejected.push(JSON.parse(Buffer.concat(chunks)));
      res.writeHead(422,{'content-type':'application/json'});
      res.end(JSON.stringify({error:{message:'STEP_IMAGE_REJECTED',code:'unsupported_image_input'}}));
      return;
    }
    const upstream = http.request({hostname:target.hostname,port:target.port,path:req.url,method:req.method,headers:req.headers},response=>{
      res.writeHead(response.statusCode,response.headers); response.pipe(res);
    });
    upstream.on('error',()=>res.destroy());
    req.pipe(upstream);
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  return {...backend,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',rejected,reject() {rejectNext=true;},
    async close() {server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)); await backend.close();}};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-native-attachment-ui-'));
  const studio = await imageGateway();
  const chat = await retryFixture();
  const errors = [];
  const marker = 'STEP-UI-IMAGES-草稿';
  const pdf = blankPdf();
  let app,win;
  function watch(page) {page.on('pageerror',e=>errors.push(e.message));}
  async function open() {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000,
      env:{...process.env,QWEN_CODE_MODELS_DEV_REFRESH:'off',NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}});
    win = await app.firstWindow(); watch(win);
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:15000});
  }
  async function chooseModel(id) {
    await openAdvancedModelPicker(win);
    await win.getByLabel('模型连接',{exact:true}).selectOption('step-chat');
    await win.getByLabel('连接中的模型',{exact:true}).selectOption(id);
    await win.getByRole('button',{name:'应用',exact:true}).click();
    await expect(win.locator('#modal')).not.toBeVisible();
  }
  async function originalPdf() {
    await win.locator('#pickFiles').click();
    const chooser = win.waitForEvent('filechooser');
    await win.getByRole('button',{name:'添加 PDF 原件…'}).click();
    await (await chooser).setFiles({name:'original.pdf',mimeType:'application/pdf',buffer:Buffer.from(pdf,'base64')});
    await expect(win.locator('#attachments .attachment-name').filter({hasText:'original.pdf'})).toBeVisible();
  }
  try {
    await open();
    // Both secrets are generated fixtures. Configure only this temporary profile.
    await win.evaluate(async ({chat,studio})=>{
      await window.cognix.providers.save({id:'step-chat',name:'Step 图片测试',protocol:'openai-chat',
        baseUrl:chat.url,apiKey:chat.key,models:[{id:chat.model,name:'多模态测试模型',imageInput:true,pdfInput:true},{id:'text-only',name:'纯文本测试模型',imageInput:false}]});
      await window.cognix.providers.save({id:'image-studio',name:'本地图像服务',protocol:'openai-responses',
        baseUrl:studio,apiKey:'fixture-only',models:[{id:'fixture-image',name:'Fixture image'}]});
    },{chat:{url:chat.baseUrl,key:chat.apiKey,model:chat.model},studio:studio.baseUrl});
    // Seeded through the settings IPC, then boot like a user with saved
    // connections so the model selector uses the committed provider catalog.
    await app.close(); app=null;
    await open();
    await win.locator('#pickHarness').click();
    await win.locator('.provider-row').filter({hasText:'Step Code'}).click();
    await chooseModel('text-only');
    await win.locator('#prompt').fill(marker);
    await win.locator('#fileInput').setInputFiles({name:'ordinary.png',mimeType:'image/png',buffer:Buffer.from(images[1],'base64')});
    await expect(win.locator('#deliveryNote')).toContainText('不支持图片');
    await expect(win.locator('#send')).toBeDisabled();
    await win.locator('#prompt').press('Enter');
    assert.equal(chat.requests.length,0);
    await chooseModel(chat.model);
    await expect(win.locator('#send')).toBeEnabled();
    // The dedicated original-PDF chooser must preserve the distinction from extracted text.
    await originalPdf();
    await expect(win.locator('#deliveryNote')).toContainText('无法发送 PDF 原件');
    await expect(win.locator('#send')).toBeDisabled();
    await win.locator('#prompt').press('Enter');
    assert.equal(chat.requests.length,0);
    await win.getByRole('button',{name:'移除 original.pdf',exact:true}).click();
    await expect(win.locator('#send')).toBeEnabled();

    await win.locator('#openMedia').click();
    await win.locator('#openMediaImages').click();
    await win.locator('[data-media-provider]').selectOption('image-studio');
    await win.locator('#imagePrompt').fill('生成一张绿色方块作为附件');
    await win.locator('#imageSubmit').click();
    const result = win.locator('.media-image-result').first();
    await expect(result).toBeVisible();
    assert.equal(studio.calls.length,1);
    await result.getByRole('button',{name:'加入本轮附件'}).click();
    await expect(win.locator('#attachments .file-chip')).toHaveCount(2);
    await expect(win.locator('#prompt')).toHaveValue(marker);
    await app.close(); app=null;
    await open();
    await expect(win.locator('#attachments .file-chip')).toHaveCount(2);
    await expect(win.locator('#prompt')).toHaveValue(marker);
    const next = app.waitForEvent('window');
    await win.keyboard.press('Control+Shift+n');
    const peer = await next; watch(peer);
    await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window');
    await expect(peer.locator('#currentHarness')).toHaveText('Step Code');
    await expect(peer.locator('#attachments .file-chip')).toHaveCount(2);
    await expect(peer.locator('#prompt')).toHaveValue(marker);
    assert.equal(chat.requests.length,0);
    chat.reject();
    await peer.locator('#send').click();
    await expect(peer.locator('#messages .message-state').last()).toContainText('STEP_IMAGE_REJECTED',{timeout:65000});
    assert.equal(chat.rejected.length,1);assert.equal(chat.requests.length,0);
    await peer.getByRole('button',{name:'重试回复',exact:true}).last().click();
    await peer.getByRole('button',{name:'重试',exact:true}).click();
    await expect(peer.locator('#messages .message-content').last()).toContainText('COGNIX-OK-1',{timeout:65000});
    await expect(win.locator('#messages .message-content').last()).toContainText('COGNIX-OK-1');
    assert.equal(chat.requests.length,1);
    for (const body of [chat.rejected[0],chat.requests[0]]) {
      const last = body.messages.findLast(m=>m.role==='user');
      assert.ok(last.content.some(c=>c.type==='text' && c.text.includes(marker)));
      assert.deepEqual(last.content.filter(c=>c.type==='image_url').map(c=>c.image_url.url),
        [images[1],images[0]].map(b64=>'data:image/png;base64,'+b64));
    }
    await win.locator('#newChat').click();
    await win.locator('#pickHarness').click();
    await win.locator('.provider-row').filter({hasText:'Qwen Code'}).click();
    await chooseModel(chat.model);
    await win.locator('#prompt').fill('QWEN-UI-PDF-ORIGINAL');
    await originalPdf();
    await win.locator('#fileInput').setInputFiles({name:'chart.png',mimeType:'image/png',buffer:Buffer.from(images[1],'base64')});
    await expect(win.locator('#attachments .file-chip')).toHaveCount(2);
    await expect(win.locator('#deliveryNote')).toContainText('Qwen Code');
    await expect(win.locator('#send')).toBeEnabled();
    await win.locator('#send').click();
    await expect(win.locator('#messages .message-content').last()).toContainText('COGNIX-OK-2',{timeout:65000});
    const mixed = chat.requests.find(body=>body.messages?.some(m=>m.role==='user' && JSON.stringify(m.content).includes('QWEN-UI-PDF-ORIGINAL')));
    const parts = mixed.messages.findLast(m=>m.role==='user').content;
    assert.deepEqual(parts.filter(c=>c.type==='file' || c.type==='image_url').map(c=>c.file?.file_data || c.image_url.url),
      ['data:application/pdf;base64,'+pdf,'data:image/png;base64,'+images[1]]);
    assert.deepEqual(errors,[]);
    console.log('Verified Step model/PDF blocks, generated and imported images, restart and separate-window send, visible 422 and byte-exact retry. Qwen Code delivered an original PDF and PNG with byte-identical payloads.');
  } finally {
    if (app) await app.close();
    await studio.close();await chat.close();
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-native-attachment-ui-')) {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:3});
    }
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

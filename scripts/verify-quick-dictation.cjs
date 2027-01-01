'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const {once} = require('node:events');
const root = path.resolve(__dirname,'..');
const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

async function verify() {
  const profile = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-dictation-'));
  const issues = [], requests = [];
  const server = http.createServer(async (req,res) => {
    try {
      assert.equal(req.method,'POST');
      assert.equal(req.url,'/v1/audio/transcriptions');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const form = await new Response(Buffer.concat(chunks),{headers:{'content-type':req.headers['content-type']}}).formData();
      assert.equal(form.get('model'),'audio-only');
      const audio = Buffer.from(await form.get('file').arrayBuffer());
      assert.equal(audio.readUInt32BE(),0x1a45dfa3);
      requests.push(audio);
      if (requests.length === 1) res.writeHead(503).end();
      else res.end(JSON.stringify({text:'听写草稿。'}));
    } catch (error) {issues.push(error.message);res.writeHead(400).end();}
  });
  // Chromium and fetch block a few low ports even for loopback fixtures.
  for (;;) {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const port=server.address().port;
    if (port < 6665 || port > 6669 && port !== 6697 && port !== 10080) break;
    await new Promise(resolve=>server.close(resolve));
  }
  let app, page;
  const id = key => page.locator('#'+key);
  async function launch() {
    const runtime = process.platform === 'darwin' ?
      'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';
    app = await _electron.launch({executablePath:path.join(root,'build',runtime),
      args:[root,'--user-data-dir='+profile,'--use-fake-device-for-media-stream','--force-device-scale-factor=1'],
      env:{...process.env,CODEX_HOME:path.join(profile,'codex')},timeout:45000});
    page = await app.firstWindow();
    page.on('pageerror',e=>issues.push(e.message));
    await expect(id('startup')).toBeHidden({timeout:45000});
    await expect(id('dictate')).toBeVisible();
    page.setDefaultTimeout(10000);
  }
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({language:'zh-CN',theme:'light',
      tray:false,pet:false,hotkey:'',firstConnectionConfigured:true}));
    await launch();
    await expect(page.locator('#sidebar .sidebar-tools,#sidebar #openBrowser,#composer #openMedia,#composer #researchOptions')).toHaveCount(0);
    await expect(page.locator('#dictate + #send')).toBeVisible();
    await expect(id('openProjects')).toBeHidden();
    await id('toggleSidebarTools').click();
    await expect(id('openProjects')).toBeVisible();
    await id('toggleSidebarTools').click();
    await page.evaluate(async () => {
      for (const name of ['Alpha','Beta']) state.projectCatalog = await window.cognix.projectsChange({type:'create',name});
      render();
    });
    const project = page.locator('.history-disclosure').filter({hasText:'Alpha'});
    await project.press('Shift+F10');
    await page.getByRole('menuitem',{name:'项目设置',exact:true}).click();
    await expect(page.locator('#projectPicker option:checked')).toHaveText('Alpha');
    await expect(page.locator('[data-project-settings]')).toBeVisible();
    await page.keyboard.press('Escape');
    await id('openWorkbench').click();
    await id('workbenchAdd').click();
    await expect(id('openBrowser')).toBeVisible();
    await page.keyboard.press('Escape');
    await id('openWorkbench').click();
    for (const [key,inside] of [['researchOptions','.research-settings'],['openMedia','#openMediaRealtime']]) {
      await id('pickFiles').click();
      await id(key).click();
      await expect(page.locator(inside)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(id('pickFiles')).toBeFocused();
    }
    await id('dictate').click();
    await expect(id('dictationProvider')).toBeDisabled();
    await expect(id('saveDictation')).toBeDisabled();
    await page.keyboard.press('Escape');
    await page.evaluate(port=>window.cognix.providers.save({id:'local',name:'本地听写',protocol:'openai-chat',
      baseUrl:'http://127.0.0.1:'+port+'/v1',models:[]}),server.address().port);
    await id('dictate').click();
    await id('dictationProvider').selectOption('local');
    await id('dictationModel').fill('audio-only');
    await id('saveDictation').click();
    await expect(id('clearDictation')).toBeVisible();
    await page.screenshot({path:path.join(root,'build','qa-dictation-settings.png')});
    await page.keyboard.press('Escape');
    assert.equal(requests.length,0);
    await app.close();
    await launch();
    await app.evaluate(({dialog})=>{
      globalThis.micCount=0;
      const original=dialog.showMessageBox.bind(dialog);
      dialog.showMessageBox=async (win,options)=>{
        if (!options.checkboxLabel || !options.detail.includes('audio-only')) return original(win,options);
        globalThis.micCount++;
        return {response:0,checkboxChecked:true};
      };
    });
    await page.evaluate(()=>{
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.tracks=[];
      window.meters=[];
      window.AudioContext=class extends AudioContext {
        constructor(...args) {super(...args);window.meters.push(this);}
      };
      // Observe the normal form submission without contacting a chat provider.
      window.sent=[];
      document.getElementById('composer').addEventListener('submit',event=>{
        event.preventDefault();
        event.stopImmediatePropagation();
        window.sent.push(document.getElementById('prompt').value);
      },true);
      navigator.mediaDevices.getUserMedia=async options=>{
        const stream=await get(options);
        window.tracks.push(...stream.getAudioTracks());
        return stream;
      };
    });
    const live = ()=>page.evaluate(()=>window.tracks.some(track=>track.readyState==='live'));
    await id('prompt').fill('已有草稿');
    await page.screenshot({path:path.join(root,'build','qa-dictation-main.png')});
    await id('dictate').click();
    await expect(id('dictationFinish')).toBeVisible({timeout:15000});
    assert.ok(await live());
    await expect(page.locator('dialog[open],#speechDialog')).toHaveCount(0);
    await expect(id('prompt')).toBeHidden();
    await expect(id('dictationSend')).toBeVisible();
    await expect(id('dictationBar')).toHaveAttribute('data-phase','recording');
    await id('composer').evaluate(el=>{el.style.width='306px';});
    const geometry=await id('composer').evaluate(el=>({
      height:el.offsetHeight, fits:el.scrollWidth<=el.clientWidth,
      meter:el.querySelector('canvas').clientWidth,
      controls:[...el.querySelectorAll('button')].filter(btn=>btn.offsetWidth).map(btn=>btn.id),
    }));
    assert.ok(geometry.height<=56 && geometry.fits && geometry.meter>70,JSON.stringify(geometry));
    assert.deepEqual(geometry.controls,['dictationCancel','dictationFinish','dictationSend']);
    await id('composer').evaluate(el=>{el.style.width='';});
    await page.keyboard.press('Escape');
    await expect.poll(live).toBe(false);
    assert.equal(requests.length,0);
    await expect.poll(()=>page.evaluate(()=>window.meters[0]?.state)).toBe('closed');
    await expect(id('dictationBar')).toHaveCount(0);
    await expect(id('prompt')).toHaveValue('已有草稿');
    await id('dictate').click();
    // Chromium's virtual device emits short tones. Tall bars must appear beyond the silence dots.
    await expect.poll(()=>page.locator('#dictationBar canvas').evaluate(el=>{
      const data=el.getContext('2d').getImageData(0,0,el.width,Math.floor(el.height/3)).data;
      return data.some((value,i)=>i%4===3 && value>0);
    }),{timeout:10000}).toBe(true);
    await expect(page.locator('.audio-clock')).not.toHaveText('0:00');
    await page.screenshot({path:path.join(root,'build','qa-dictation-recording.png')});
    await id('dictationFinish').click();
    await expect(id('dictationRetry')).toBeVisible();
    assert.equal(await live(),false);
    await expect(id('speechStatus')).toContainText('503');
    await id('dictationRetry').click();
    await expect(id('dictationBar')).toHaveCount(0);
    await expect(id('prompt')).toHaveValue('已有草稿\n听写草稿。');
    assert.equal(requests.length,2);
    assert.deepEqual(requests[0],requests[1]);
    assert.deepEqual(await page.evaluate(()=>window.sent),[]);
    await page.evaluate(()=>window.cognix.desktop.update({theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await id('prompt').fill('带上原草稿');
    await id('dictate').click();
    await expect(id('dictationSend')).toBeVisible();
    await page.waitForTimeout(1800);
    await id('composer').screenshot({path:path.join(root,'build','qa-dictation-dark.png')});
    await id('dictationSend').click();
    await expect.poll(()=>page.evaluate(()=>window.sent)).toEqual(['带上原草稿\n听写草稿。']);
    assert.equal(requests.length,3);
    assert.equal(await live(),false);
    await id('dictate').click();
    await expect(id('dictationFinish')).toBeVisible();
    await page.evaluate(()=>{
      runningTurns.set('test',{id:'test',chatId:selected().id,reply:{id:'test-answer'}});
      syncSend();
    });
    await expect(id('dictationSend')).toBeDisabled();
    await expect(id('dictationFinish')).toBeEnabled();
    await page.evaluate(()=>{runningTurns.delete('test');syncSend();});
    await id('dictationCancel').click();
    await expect.poll(live).toBe(false);
    await id('dictate').click();
    await expect(id('dictationFinish')).toBeVisible();
    await page.evaluate(()=>newChat());
    await expect(id('dictationBar')).toHaveCount(0);
    await expect.poll(live).toBe(false);
    await expect(id('prompt')).toHaveValue('');
    assert.ok(await page.evaluate(()=>window.meters.every(ctx=>ctx.state==='closed')));
    assert.equal(await app.evaluate(()=>globalThis.micCount),1);
    assert.deepEqual(await page.evaluate(async ()=>(await window.cognix.providers.list()).find(r=>r.id==='local').models),[]);
    await id('desktopSettings').click();
    await id('settingsSearch').fill('听写');
    await page.locator('.preference-search-result').filter({hasText:'听写模型'}).click();
    await expect(id('dictationModel')).toHaveValue('audio-only');
    await id('clearDictation').click();
    await expect(id('clearDictation')).toBeHidden();
    assert.equal(await page.evaluate(()=>window.cognix.media.dictation()),null);
    await page.keyboard.press('Escape');
    await id('dictate').click();
    await expect(id('dictationProvider')).toHaveValue('');
    assert.equal(await live(),false);
    assert.equal(requests.length,3);
    assert.deepEqual(issues,[]);
    console.log(process.platform,process.arch,'project settings, browser, tools, microphone, restart, inline waveform, cancel, retry, draft, explicit send and chat switch verified');
  } finally {
    await app?.close().catch(()=>{});
    server.close();server.closeAllConnections();
    await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

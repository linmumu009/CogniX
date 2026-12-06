'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');
const {imageGateway} = require('./media-image-fixture.cjs');
const {researchProvider} = require('./research-provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const baseline = process.argv.includes('--baseline');
const output = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build/input-refinement-0.28/02'));
const exe = process.env.COGNIX_REVIEW_EXE || (baseline ? path.join(root,'dist/CogniX-0.27.0-win-x64/CogniX.exe') : null);
const prefix = baseline ? 'before' : 'after';
const wait = {timeout:30000};

async function verify() {
  await fs.mkdir(output,{recursive:true});
  const profile = await fs.mkdtemp(path.join(output,'composer-tools-profile-'));
  const work = path.join(profile,'workspace'), codex = path.join(profile,'codex');
  let app, page, win, research, images, release;
  const errors = [];
  const loc = id => page.locator('#'+id);
  const web = () => loc('researchOptions');
  const media = () => loc('openMedia');
  const modal = () => loc('modal');
  async function open() {
    app = await _electron.launch({executablePath:exe || process.env.COGNIX_TEST_ELECTRON_EXE ||
      path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--headless','--force-device-scale-factor=1','--user-data-dir='+profile],
      env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codex,NO_PROXY:'127.0.0.1,localhost,::1',
        HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'},timeout:45000});
    page = await app.firstWindow();
    win = await app.browserWindow(page);
    page.on('pageerror',error => errors.push(error.message));
    await expect(loc('startup')).toBeHidden(wait);
    await expect(loc('send')).toBeVisible(wait);
  }
  async function close() {await win?.dispose();win = null;await app?.close();app = null;}
  async function resize(width,height) {
    await win.evaluate((window,size) => {window.setMinimumSize(300,300);window.setContentSize(...size);},[width,height]);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
  }
  async function shot(name) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await win.evaluate(async (window,file) => {
      const frame = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (frame.isEmpty()) throw new Error('Empty Electron capture');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,frame.toPNG());
    },path.join(output,prefix+'-'+name+'.png'));
  }
  async function bounds(width) {
    return page.evaluate(({width,baseline}) => {
      const tools = ['pickFiles','composerApproval','pickHarness','pickModel','researchOptions','openMedia','send'];
      const row = document.querySelector('.compose-tools').getBoundingClientRect();
      const items = tools.map(id => {
        const button = document.getElementById(id);
        const box = button.getBoundingClientRect();
        if (box.width < 24 || box.left < row.left-1 || box.right > row.right+1 ||
            box.top < row.top-1 || box.bottom > row.bottom+1) throw new Error(id+' does not fit in the composer');
        return {id,width:box.width,height:box.height,left:box.left,right:box.right,top:box.top,bottom:box.bottom};
      });
      for (const [index,a] of items.entries()) for (const b of items.slice(index+1)) {
        if (a.left < b.right-.5 && b.left < a.right-.5 && a.top < b.bottom-.5 && b.top < a.bottom-.5)
          throw new Error(a.id+' overlaps '+b.id);
      }
      const icons = items.slice(-3,-1);
      if (!baseline && icons.some(icon => icon.width !== width || icon.height !== width))
        throw new Error('Tool targets must be '+width+' square CSS pixels: '+JSON.stringify(icons));
      return Object.fromEntries(items.map(item => [item.id,Math.round(item.width)]));
    },{width,baseline});
  }
  async function tip(trigger,label) {
    await loc('prompt').hover();
    await trigger.hover();
    const tooltip = page.locator('#surfaceTooltip:popover-open');
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText(label);
  }
  async function opened(trigger,title) {
    await expect(modal()).toHaveAccessibleName(title);
    await expect(modal()).toHaveAttribute('data-composer-popover','');
    await expect(trigger).toHaveAttribute('aria-expanded','true');
    assert.ok(await modal().evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.left >= 0 && box.top >= 0 && box.right <= innerWidth+1 && box.bottom <= innerHeight+1;
    }));
  }
  async function escape(trigger) {
    await page.keyboard.press('Escape');
    await expect(modal()).toBeHidden();
    await expect(trigger).toHaveAttribute('aria-expanded','false');
    await expect(trigger).toBeFocused();
  }
  async function icons(zh) {
    for (const [button,name,symbol] of [[web(),zh ? '本轮网页工具' : 'Web tools for this turn','globe'],
      [media(),zh ? '图像与语音' : 'Images and voice','image-voice']]) {
      await expect(button).toBeVisible();
      await expect(button).toBeEnabled();
      await expect(button).toHaveAccessibleName(name);
      await expect(button).toHaveText('');
      await expect(button.locator('[data-icon="'+symbol+'"] svg path').first()).toBeVisible();
    }
  }
  try {
    [research,images] = await Promise.all([researchProvider(),imageGateway()]);
    await Promise.all([work,codex].map(dir => fs.mkdir(dir)));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      firstConnectionConfigured:true,theme:'light',language:'zh-CN',motion:'reduced',hotkey:'',tray:false,notifications:false,pet:false,
    }));
    await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([work]));
    await open();
    const saveProvider = draft => page.evaluate(draft => window.cognix.providers.save(draft),draft);
    const connection = await saveProvider({id:'tool-review-text',name:'本地测试连接',baseUrl:research.baseUrl,
      protocol:'openai-responses',apiKey:research.apiKey,models:[{id:research.model,name:'对话模型 · 长名称布局验收'}]});
    await saveProvider({id:'tool-review-media',name:'媒体测试连接',baseUrl:images.baseUrl,
      protocol:'openai-responses',apiKey:'fixture-only',models:[{id:'fixture-image',name:'Fixture image'}]});
    await close();
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'review-tools',chats:[{
      id:'review-tools',title:'输入框工具验收',scene:'chat',harness:'codex',model:research.model,
      providerId:connection.id,providerRevision:connection.revision,cwd:work,updated:Date.now(),messages:[],draft:'',
    }]}));
    await open();
    await resize(1240,820);
    await expect(loc('currentModelName')).toHaveText('对话模型 · 长名称布局验收');
    await expect(loc('composerApproval')).toHaveAccessibleName(/按需批准/,wait);
    const wide = await bounds(30);
    if (baseline) {
      await expect(web()).toHaveText('网页工具');
      await expect(media()).toHaveText('图像与语音');
      assert.ok(wide.researchOptions+wide.openMedia > 100);
    } else await icons(true);
    await shot('wide-zh');

    if (!baseline) {
      await tip(media(),'图像与语音');
      await shot('media-tooltip-zh');
      await media().click();
      await opened(media(),'图像与语音');
      for (const id of ['openMediaImages','openMediaDictation','openMediaRealtime']) await expect(loc(id)).toBeVisible();
      await expect(loc('openMediaImages')).toBeFocused();
      await shot('media-menu-zh');
      await escape(media());
      await loc('prompt').focus();
    }

    await page.evaluate(() => window.cognix.desktop.update({language:'en',theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await resize(385,610);
    const narrow = await bounds(30);
    await shot('narrow-en');
    const metrics = {wide,narrow};
    if (!baseline) {
      await icons(false);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
      await expect.poll(() => page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
      metrics.touch = await bounds(44);
      const box = await media().boundingBox();
      const point = {x:box.x+4,y:Math.round(box.y+box.height/2)};
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await opened(media(),'Images and voice');
      await shot('touch-menu-en');
      await loc('closeModal').click();
      await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false});
      await cdp.detach();

      const approval = loc('composerApproval');
      await loc('prompt').focus();
      for (const trigger of [loc('pickFiles'),approval,loc('pickHarness'),loc('pickModel'),web()]) {
        await page.keyboard.press('Tab');
        await expect(trigger).toBeFocused();
      }
      assert.equal(await web().evaluate(button => button.matches(':focus-visible') && getComputedStyle(button).outlineWidth),'2px');
      await page.keyboard.press('Space');
      await opened(web(),'Web tools for this turn');
      await expect(loc('researchMode')).toBeFocused();
      await expect(loc('researchTab')).toBeDisabled();
      await page.keyboard.press('End');
      await expect(loc('researchMode')).toHaveValue('report');
      await loc('applyResearch').press('Enter');
      await expect(loc('prompt')).toBeFocused();
      await expect(web()).toHaveAccessibleDescription('Multi-source report');
      await expect(web()).toHaveAttribute('data-active','true');
      await tip(web(),'Web tools for this turn · Multi-source report');
      await shot('web-tooltip-en');
      await web().press('Enter');
      await opened(web(),'Web tools for this turn');
      await expect(loc('researchMode')).toHaveValue('report');
      await shot('web-menu-en');
      await escape(web());
      await page.keyboard.press('Tab');
      await expect(media()).toBeFocused();
      await page.keyboard.press('Enter');
      await opened(media(),'Images and voice');
      await escape(media());
      await approval.press('Enter');
      await expect(modal().locator('.approval-option')).toHaveCount(3);
      await escape(approval);

      research.enqueue({text:'COMPOSER_REPORT_OK',gate:new Promise(resolve => {release = resolve;})});
      await loc('prompt').fill('检查网页模式');
      await loc('send').click();
      await expect.poll(() => research.calls.length,wait).toBe(1);
      await expect(loc('composer')).toHaveAttribute('data-running','true');
      await expect(web()).toBeDisabled();
      await expect(web()).toHaveAttribute('title',/^Web tools for this turn/);
      await expect(media()).toBeEnabled();
      await expect(loc('pickHarness')).toBeDisabled();
      await expect(loc('pickModel')).toBeDisabled();
      await shot('running-en');
      assert.match(JSON.stringify(research.calls[0].input),/compare independent sources/);
      assert.ok(research.calls[0].tools.some(tool => tool.type === 'web_search'));
      release();
      await expect(loc('composer')).toHaveAttribute('data-running','false',wait);
      await expect(loc('messages')).toContainText('COMPOSER_REPORT_OK');
      await expect(web()).toBeEnabled();
      await web().click();
      await loc('researchMode').selectOption('off');
      await loc('applyResearch').click();
      await expect(web()).toHaveAccessibleDescription('Search off');
      research.enqueue({text:'COMPOSER_SEARCH_OFF_OK'});
      await loc('prompt').fill('关闭网页检索');
      await loc('send').click();
      await expect(loc('messages')).toContainText('COMPOSER_SEARCH_OFF_OK',wait);
      assert.ok(!research.calls[1].tools.some(tool => tool.type === 'web_search'));

      await resize(1240,820);
      // Work's non-Codex harness keeps the common browser and history actions.
      await page.evaluate(() => window.cognix.projectsChange({type:'create',name:'Composer review project'}));
      await page.locator('#sceneNav [data-scene=work]').click();
      await loc('projectPicker').selectOption({label:'Composer review project'});
      await loc('projectsDialog').getByRole('button',{name:'Open project chat'}).click();
      await expect(page.locator('#sceneNav [data-scene=work]')).toHaveAttribute('aria-pressed','true');
      await loc('pickHarness').click();
      await modal().locator('.provider-row').filter({hasText:'Qwen Code'}).click();
      await expect(loc('currentHarness')).toHaveText('Qwen Code');
      await icons(false);
      await web().click();
      await expect(loc('researchMode')).toHaveCount(0);
      await expect(modal().getByRole('button',{name:'Web browser',exact:true})).toBeVisible();
      await modal().getByRole('button',{name:'Research history',exact:true}).click();
      await expect(modal()).toHaveAccessibleName('Research history');
      await loc('closeModal').click();
      await page.locator('#sceneNav [data-scene=codex]').click();
      await expect(page.locator('#sceneNav [data-scene=codex]')).toHaveAttribute('aria-pressed','true');
      await icons(false);
      await web().click();
      await expect(loc('researchMode')).toHaveValue('native');
      await escape(web());
      await media().click();
      await expect(loc('openMediaRealtime')).toBeVisible();
      await loc('openMediaImages').click();
      await expect(loc('imagePrompt')).toBeVisible();
      await page.locator('[data-media-provider]').selectOption('tool-review-media');
      await expect(page.locator('[data-media-model]')).toHaveValue('fixture-image');
      await loc('imagePrompt').fill('输入框图标验收');
      await loc('imageSize').selectOption('1024x1536');
      await loc('imageSubmit').click();
      await expect(page.locator('.media-image-result')).toHaveCount(1,wait);
      assert.equal(images.calls.length,1);
      const {url,key,model,prompt,size} = images.calls[0];
      assert.deepEqual({url,key,model,prompt,size},
        {url:'/v1/images/generations',key:'Bearer fixture-only',model:'fixture-image',prompt:'输入框图标验收',size:'1024x1536'});
      await expect(modal()).toBeHidden();
      await media().click();
      await loc('openMediaImages').click();
      await expect(page.locator('[data-media-provider]')).toHaveValue('tool-review-media');
      await expect(page.locator('[data-media-model]')).toHaveValue('fixture-image');
      await loc('closeModal').click();
      await loc('newTemporaryChat').click();
      await expect(loc('temporaryDialog')).toBeVisible();
      await expect(loc('temporaryDialog').locator('#researchOptions,#openMedia')).toHaveCount(0);
      await loc('endTemporary').click();
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(research.errors,[]);
    await fs.writeFile(path.join(output,prefix+'-measurements.json'),JSON.stringify(metrics,null,2)+'\n');
    console.log(prefix+' metrics: '+JSON.stringify(metrics));
    console.log(baseline ? 'PASS 0.27.0 baseline capture.' : 'PASS Windows Electron composer tools, both menus, keyboard and touch, Chat/Work/Codex, provider request and research turn.');
  } catch (error) {
    if (win && !page.isClosed()) await shot('failure').catch(() => {});
    throw error;
  } finally {
    release?.();
    await close().catch(() => {});
    await Promise.all([research?.close(),images?.close()]);
    if (path.dirname(profile) === output && path.basename(profile).startsWith('composer-tools-profile-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

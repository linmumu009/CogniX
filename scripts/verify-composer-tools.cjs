'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');
const {setTimeout:delay} = require('node:timers/promises');
const {imageGateway} = require('./media-image-fixture.cjs');
const {researchProvider} = require('./research-provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const baseline = process.argv.includes('--baseline');
const output = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build/desktop-fixes-0.29/02'));
const exe = process.env.COGNIX_REVIEW_EXE || (baseline ? path.join(root,'dist/CogniX-0.28.0-win-x64/CogniX.exe') : null);
const prefix = baseline ? 'before' : 'after';
const wait = {timeout:30000};

async function verify() {
  assert.equal(process.platform,'win32');
  await fs.mkdir(output,{recursive:true});
  const outputDirectory = await fs.realpath(output);
  const profile = await fs.realpath(await fs.mkdtemp(path.join(outputDirectory,'composer-tools-profile-')));
  const work = path.join(profile,'workspace'), codex = path.join(profile,'codex');
  let app, page, win, research, images, release;
  const errors = [];
  const loc = id => page.locator('#'+id);
  const web = () => loc('researchOptions');
  const media = () => loc('openMedia');
  const modal = () => loc('modal');
  const mic = () => loc('dictate');
  const add = () => loc('pickFiles');
  const anchor = item => baseline ? item : add();
  async function showTools() {
    if (!baseline) await add().click();
  }
  async function openWeb() {
    await showTools();
    await web().click();
  }
  async function open() {
    app = await _electron.launch({executablePath:exe || process.env.COGNIX_TEST_ELECTRON_EXE ||
      path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],
      env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codex,NO_PROXY:'127.0.0.1,localhost,::1',
        HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'},timeout:45000});
    page = await app.firstWindow();
    win = await app.browserWindow(page);
    assert.equal(await app.evaluate(({app}) => app.getPath('userData')),profile);
    await ready(page,'main');
  }
  async function ready(target,kind) {
    target.on('pageerror',error => errors.push(error.message));
    await expect(target.locator('html')).toHaveAttribute('data-window-kind',kind,wait);
    await expect(target.locator('#startup')).toBeHidden(wait);
    await expect(target.locator('#send')).toBeVisible(wait);
  }
  async function close() {await win?.dispose();win = null;await app?.close();app = null;}
  async function resize(width,height,stress = false) {
    await win.evaluate((window,{size,stress}) => {
      if (stress) window.setMinimumSize(300,300);
      window.setContentSize(...size);
    },{size:[width,height],stress});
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
    return page.evaluate(width => {
      const options = document.getElementById('dictate') ? ['dictate'] : ['researchOptions','openMedia'];
      const tools = ['pickFiles','composerApproval','pickHarness','pickModel',...options,'send']
        .filter(id => !document.getElementById(id).hidden);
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
      const icons = items.filter(item => options.includes(item.id));
      if (icons.some(icon => icon.width !== width || icon.height !== width))
        throw new Error('Tool targets must be '+width+' square CSS pixels: '+JSON.stringify(icons));
      return Object.fromEntries(items.map(item => [item.id,Math.round(item.width)]));
    },width);
  }
  async function tip(trigger, label, input, running = false) {
    const tooltip = page.locator('#surfaceTooltip:popover-open');
    const target = trigger === 'mic' ? mic() : trigger === 'web' ? web() : media();
    await loc('prompt').hover();
    if (input === 'mouse') {
      await loc('prompt').click();
      await target.hover();
      assert.equal(await target.evaluate(button => button.matches(':hover') && !button.matches(':focus-visible')),true);
    } else {
      await loc('prompt').focus();
      for (let step = 0; step < 7; step += 1) {
        await page.keyboard.press('Tab');
        if (await target.evaluate(button => button === document.activeElement)) break;
      }
      await expect(target).toBeFocused();
      assert.equal(await target.evaluate(button => {
        const style = getComputedStyle(button);
        return !button.matches(':hover') && button.matches(':focus-visible') && style.outlineStyle === 'solid' && style.outlineWidth;
      }),'2px');
    }
    if (!(running && trigger === 'web')) {
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toHaveText(label);
    } else {
      // The renderer's shared tooltip opens after 350 ms. Give its timer time to run.
      await delay(600);
      await expect(tooltip).toHaveCount(0);
    }
    if (!baseline) await iconOnly(target);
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
  async function icons(zh, running = false) {
    if (!baseline) {
      await expect(mic()).toBeEnabled();
      await expect(mic()).toHaveAccessibleName(zh ? '听写' : 'Dictate');
      await expect(mic().locator('[data-icon=microphone] svg')).toBeVisible();
      await iconOnly(mic());
      await expect(loc('composer').locator('#openMedia,#researchOptions')).toHaveCount(0);
      await showTools();
      await expect(web()).toHaveAccessibleName(zh ? '本轮网页工具' : 'Web tools for this turn');
      await expect(web()).toBeEnabled({enabled:!running});
      await expect(media()).toHaveAccessibleName(zh ? '图像与语音' : 'Images and voice');
      await expect(media()).toBeEnabled();
      await escape(add());
      return;
    }
    for (const [button,name,symbol] of [[web(),zh ? '本轮网页工具' : 'Web tools for this turn','globe'],
      [media(),zh ? '图像与语音' : 'Images and voice','image-voice']]) {
      await expect(button).toBeVisible();
      if (running && symbol === 'globe') await expect(button).toBeDisabled();
      else await expect(button).toBeEnabled();
      await expect(button).toHaveAccessibleName(name);
      await expect(button).toHaveText('');
      await expect(button.locator('[data-icon="'+symbol+'"] svg path').first()).toBeVisible();
      if (!baseline) await iconOnly(button);
    }
  }
  async function iconOnly(button) {
    assert.deepEqual(await button.evaluate(node => ({
      nativeTitle:node.hasAttribute('title'),
      generatedText:[...node.querySelectorAll('*'),node].flatMap(child =>
        ['::before','::after'].map(part => getComputedStyle(child,part).content))
        .filter(content => !['none','normal','""',"''"].includes(content)),
    })),{nativeTitle:false,generatedText:[]});
  }
  async function checkTips(zh, stage, detail = '') {
    await icons(zh);
    const webName = zh ? '本轮网页工具' : 'Web tools for this turn';
    const mediaName = zh ? '图像与语音' : 'Images and voice';
    const tips = baseline ? [['web',[webName,detail].filter(Boolean).join(' · ')],['media',mediaName]] : [['mic',zh ? '听写' : 'Dictate']];
    for (const [trigger,label] of tips) {
      for (const input of ['mouse','keyboard']) {
        await tip(trigger,label,input);
        await shot(stage+'-'+trigger+'-'+input);
      }
    }
    console.log(stage+': tool entries, accessible names, hover and keyboard focus');
    await loc('prompt').click();
  }
  async function mediaMenu(zh) {
    await showTools();
    await media().click();
    await opened(anchor(media()),zh ? '图像与语音' : 'Images and voice');
    for (const name of zh ? ['生成或编辑图片','听写到草稿','实时语音对话'] :
        ['Generate or edit an image','Dictate into draft','Realtime voice conversation']) {
      await expect(modal().getByRole('button',{name,exact:true})).toBeVisible();
    }
  }
  async function secondaryWindows() {
    const main = page, mainWin = win;
    for (const kind of ['window','quick']) {
      const opening = app.waitForEvent('window');
      await main.evaluate(type => window.cognix.desktop.action({type,chatId:'review-tools'}),kind);
      page = await opening;
      win = await app.browserWindow(page);
      try {
        await ready(page,kind);
        for (const presentation of kind === 'quick' ? ['quick','mini'] : ['window']) {
          if (presentation === 'mini') {
            await loc('companionMode').click();
            await expect(page.locator('html')).toHaveAttribute('data-window-kind','mini');
          }
          console.log(presentation+' viewport: '+await page.evaluate(() => [innerWidth,innerHeight].join('×')));
          await checkTips(false,presentation+'-en');
          await openWeb();
          await opened(anchor(web()),'Web tools for this turn');
          await expect(loc('applyResearch')).toHaveText('Apply to this turn');
          await escape(anchor(web()));
          await mediaMenu(false);
          await escape(anchor(media()));
        }
      } finally {
        await win.evaluate(window => window.close()).catch(() => {});
        await win.dispose();
        page = main;
        win = mainWin;
      }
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
    const version = await app.evaluate(({app}) => app.getVersion());
    if (baseline) assert.equal(version,'0.28.0');
    console.log(prefix+' app version '+version+' ('+(exe || 'working tree on Windows Electron')+')');
    await resize(1240,820);
    await expect(loc('currentModelName')).toHaveText('对话模型 · 长名称布局验收');
    await expect(loc('composerApproval')).toHaveAccessibleName(/请求批准/,wait);
    const wide = await bounds(30);
    await checkTips(true,'chat-wide-zh');
    await shot('wide-zh');
    await mediaMenu(true);
    await expect(loc('openMediaImages')).toBeFocused();
    await shot('media-menu-zh');
    await escape(anchor(media()));

    await page.evaluate(() => window.cognix.desktop.update({language:'en',theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await resize(720,610);
    const narrow = await bounds(30);
    await checkTips(false,'chat-native-narrow-en');
    await resize(385,610,true);
    const stress = await bounds(30);
    await checkTips(false,'chat-stress-narrow-en');
    const metrics = {wide,narrow,stress};
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
    await expect.poll(() => page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);
    metrics.touch = await bounds(44);
    await showTools();
    await media().scrollIntoViewIfNeeded();
    const box = await media().boundingBox();
    const point = {x:box.x+4,y:Math.round(box.y+box.height/2)};
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await opened(anchor(media()),'Images and voice');
    await shot('touch-menu-en');
    await loc('closeModal').click();
    await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false});
    await cdp.detach();

    const approval = loc('composerApproval');
    await loc('prompt').focus();
    for (const trigger of (baseline ? [add(),approval,web()] : [add(),approval,loc('pickHarness'),loc('pickModel'),mic()])) {
      await page.keyboard.press('Tab');
      await expect(trigger).toBeFocused();
    }
    assert.equal(await (baseline ? web() : mic()).evaluate(button => button.matches(':focus-visible') && getComputedStyle(button).outlineWidth),'2px');
    if (!baseline) await add().press('Enter');
    await web().press('Space');
    await opened(anchor(web()),'Web tools for this turn');
    await expect(loc('researchMode')).toBeFocused();
    await expect(loc('researchTab')).toBeDisabled();
    await page.keyboard.press('End');
    await expect(loc('researchMode')).toHaveValue('report');
    await loc('applyResearch').press('Enter');
    await expect(loc('prompt')).toBeFocused();
    await expect(anchor(web())).toHaveAccessibleDescription('Multi-source report');
    await checkTips(false,'chat-report-enabled-en','Multi-source report');
    await showTools();
    await expect(web()).toHaveAttribute('data-active','true');
    await web().press('Enter');
    await opened(anchor(web()),'Web tools for this turn');
    await expect(loc('researchMode')).toHaveValue('report');
    await expect(loc('researchMode').locator('option')).toHaveText([
      'Use Codex search settings','Off','Web search','Multi-source report']);
    await expect(modal().getByRole('button',{name:'Web browser',exact:true})).toBeVisible();
    await expect(modal().getByRole('button',{name:'Research history',exact:true})).toBeVisible();
    await shot('web-menu-en');
    await escape(anchor(web()));
    if (baseline) await page.keyboard.press('Tab');
    else {await add().press('Enter');await media().focus();}
    await expect(media()).toBeFocused();
    await page.keyboard.press('Enter');
    await opened(anchor(media()),'Images and voice');
    await escape(anchor(media()));
    await approval.press('Enter');
    await expect(baseline ? modal().locator('.approval-option') :
      page.locator('#workspaceMenu').getByRole('menuitemradio')).toHaveCount(baseline ? 3 : 4);
    await escape(approval);

    research.enqueue({text:'COMPOSER_REPORT_OK',gate:new Promise(resolve => {release = resolve;})});
    await loc('prompt').fill('检查网页模式');
    await loc('send').click();
    await expect.poll(() => research.calls.length,wait).toBe(1);
    await expect(loc('composer')).toHaveAttribute('data-running','true');
    await icons(false,true);
    if (baseline) {
      const title = await web().getAttribute('title');
      assert.match(title,/^Web tools for this turn/);
      console.log('chat-running-en: baseline native Windows title = '+JSON.stringify(title));
    }
    await expect(loc('pickHarness')).toBeDisabled();
    await expect(loc('pickModel')).toBeDisabled();
    if (baseline) await tip('web','Web tools for this turn','mouse',true);
    await shot('chat-running-en-web-mouse');
    for (const input of ['mouse','keyboard']) {
      if (baseline) await tip('media','Images and voice',input,true);
      else await tip('mic','Dictate',input,true);
      await shot('chat-running-en-media-'+input);
    }
    console.log('chat-running-en: web disabled, media enabled, both visually checked');
    assert.match(JSON.stringify(research.calls[0].input),/compare independent sources/);
    assert.ok(research.calls[0].tools.some(tool => tool.type === 'web_search'));
    release();
    await expect(loc('composer')).toHaveAttribute('data-running','false',wait);
    await expect(loc('messages')).toContainText('COMPOSER_REPORT_OK');
    await showTools();
    await expect(web()).toBeEnabled();
    await web().click();
    await loc('researchMode').selectOption('off');
    await loc('applyResearch').click();
    await expect(anchor(web())).toHaveAccessibleDescription('Search off');
    if (baseline) await tip('web','Web tools for this turn · Search off','mouse');
    await shot('chat-search-off-en-web-mouse');
    research.enqueue({text:'COMPOSER_SEARCH_OFF_OK'});
    await loc('prompt').fill('关闭网页检索');
    await loc('send').click();
    await expect(loc('messages')).toContainText('COMPOSER_SEARCH_OFF_OK',wait);
    assert.ok(!research.calls[1].tools.some(tool => tool.type === 'web_search'));

    await resize(1240,820);
    await secondaryWindows();
    // A non-Codex harness keeps the common browser and history actions.
    const {chooseChatPreset} = require('./sidebar-actions-fixture.cjs');
    await page.evaluate(() => window.cognix.projectsChange({type:'create',name:'Composer review project'}));
    await chooseChatPreset(page,'work');
    await loc('projectPicker').selectOption({label:'Composer review project'});
    await loc('projectsDialog').getByRole('button',{name:'Open project chat'}).click();
    assert.equal(await page.evaluate(() => selected().scene),'work');
    await loc('pickHarness').click();
    await modal().locator('.provider-row').filter({hasText:'Qwen Code'}).click();
    await expect(loc('currentHarness')).toHaveText('Qwen Code');
    await checkTips(false,'work-qwen-en');
    await openWeb();
    await expect(loc('researchMode')).toHaveCount(0);
    await expect(modal().getByRole('button',{name:'Web browser',exact:true})).toBeVisible();
    await modal().getByRole('button',{name:'Research history',exact:true}).click();
    await expect(modal()).toHaveAccessibleName('Research history');
    await loc('closeModal').click();
    await mediaMenu(false);
    await escape(anchor(media()));
    await chooseChatPreset(page,'codex');
    assert.equal(await page.evaluate(() => selected().scene),'codex');
    await expect(loc('currentHarness')).toHaveText('Qwen Code');
    await loc('pickHarness').click();
    await modal().locator('.provider-row').filter({hasText:'Codex'}).click();
    await checkTips(false,'codex-en');
    await openWeb();
    await expect(loc('researchMode')).toHaveValue('native');
    await escape(anchor(web()));
    await mediaMenu(false);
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
    await showTools();
    await media().click();
    await loc('openMediaImages').click();
    await expect(page.locator('[data-media-provider]')).toHaveValue('tool-review-media');
    await expect(page.locator('[data-media-model]')).toHaveValue('fixture-image');
    await loc('closeModal').click();
    await loc('newTemporaryChat').click();
    await expect(loc('temporaryDialog')).toBeVisible();
    await expect(loc('temporaryDialog').locator('#researchOptions,#openMedia,#dictate')).toHaveCount(0);
    await expect(loc('temporaryDialog').getByRole('button',{name:/Web tools for this turn|Images and voice/})).toHaveCount(0);
    await shot('temporary-en');
    console.log('temporary-en: the active chat dialog does not offer either tool trigger');
    await loc('endTemporary').click();
    assert.deepEqual(errors,[]);
    assert.deepEqual(research.errors,[]);
    await fs.writeFile(path.join(output,prefix+'-measurements.json'),JSON.stringify(metrics,null,2)+'\n');
    console.log(prefix+' metrics: '+JSON.stringify(metrics));
    console.log('PASS '+prefix+' Windows Electron composer tools, menus, keyboard and touch, main/narrow/independent/Quick Chat/Mini, Temporary Chat and Chat/Work/Codex, image request and research turns.');
  } catch (error) {
    if (win && !page.isClosed()) await shot('failure').catch(() => {});
    throw error;
  } finally {
    release?.();
    await close().catch(() => {});
    await Promise.all([research?.close(),images?.close()]);
    if (path.dirname(profile) === outputDirectory && path.basename(profile).startsWith('composer-tools-profile-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

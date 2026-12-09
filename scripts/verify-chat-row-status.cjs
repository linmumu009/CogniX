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
const exe = process.env.COGNIX_REVIEW_EXE && path.resolve(process.env.COGNIX_REVIEW_EXE);
const output = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build','ui-refinement-0.27','05'));
const before = process.argv.includes('--before');
const phase = before ? 'before' : 'after';
const wait = {timeout:25000};
const title = '同名对话 · 发布验收';

async function verify() {
  const profile = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-chat-row-status-'));
  const gateway = await taskProvider({gateChild:true});
  const filename = path.join(profile,'conversations.json');
  const readJson = async basename => JSON.parse(await fs.readFile(path.join(profile,basename),'utf8'));
  const errors = [];
  let app, main, peer, stage;
  const step = name => {stage=name;console.log('Checking '+name);};
  const row = (id,page=main) => page.locator(`#sessions .session-row[data-chat-id="${id}"]`);
  const open = (id,page=main) => row(id,page).locator('.session-open');
  const visit = (id,page=main) => open(id,page).click();
  const indicator = (id,page=main) => row(id,page).locator('.session-indicator');
  const stored = async id => (await readJson('conversations.json')).chats.find(chat => chat.id === id);
  const savedReply = (id,status) => expect.poll(async () => (await stored(id)).messages.at(-1)?.status,wait).toBe(status);
  const savedUnread = (id,unread) => expect.poll(async () => (await stored(id)).unread,wait).toBe(unread);
  const requested = scenario => expect.poll(() => gateway.counts.get(scenario) || 0,wait).toBeGreaterThan(0);
  const track = page => page.on('pageerror',error => errors.push(error.message));
  async function nativeWindow(page,fn,value) {
    const handle = await app.browserWindow(page);
    try {return await handle.evaluate(fn,value);} finally {await handle.dispose();}
  }
  const isFocused = page => nativeWindow(page,window => window.isFocused());
  async function focus(page) {
    await nativeWindow(page,window => {
      if (!window.isVisible()) window.show();
      if (window.isMinimized()) window.restore();
      window.focus();
    });
    await expect.poll(() => isFocused(page),wait).toBe(true);
  }
  async function switchForeground(from,to) {
    assert.equal(await isFocused(from),true,'The peer still owns native focus before switching');
    await nativeWindow(to,window => {
      if (!window.isVisible() || window.isMinimized() || window.isFocused()) {
        throw new Error('Expected a visible, inactive target window before switching');
      }
      return new Promise((resolve,reject) => {
        const onFocus = () => {clearTimeout(timer);resolve();};
        const timer = setTimeout(() => {
          window.removeListener('focus',onFocus);
          reject(new Error('The desktop did not emit a native focus event for the target window'));
        },5000);
        window.once('focus',onFocus);
        window.focus();
      });
    });
    await expect.poll(() => isFocused(to),wait).toBe(true);
    await expect.poll(() => isFocused(from),wait).toBe(false);
  }
  async function shot(name,page=main) {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await nativeWindow(page,async (window,destination) => {
      const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty screenshot: '+destination);
      await process.getBuiltinModule('node:fs/promises').writeFile(destination,image.toPNG());
    },path.join(output,phase+'-'+name+'.png'));
  }
  async function launch() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],cwd:profile,timeout:30000});
    main = await app.firstWindow();track(main);
    await expect(main.locator('#startup')).toBeHidden(wait);
    await nativeWindow(main,window => window.setContentSize(1240,810));
    await focus(main);
  }
  async function stopApp() {await app.close();app=null;}
  async function send(id,scenario) {
    await visit(id);
    await main.locator('#prompt').fill('TASKCASE_'+scenario);
    await main.locator('#send').click();
    await requested(scenario);
    await savedReply(id,'pending');
  }
  async function layout(id) {
    return row(id).evaluate(el => {
      const bounds = selector => el.querySelector(selector).getBoundingClientRect();
      const row = el.getBoundingClientRect(), mark = bounds('.session-indicator'),
        shape = bounds('.session-indicator > *'), menu = bounds('.session-menu'), text = bounds('.session-title');
      return {right:row.right-mark.right,x:shape.x+shape.width/2,
        width:shape.width,separate:menu.right<=mark.left,aligned:Math.abs(text.y+text.height/2-mark.y-mark.height/2)<=1};
    });
  }

  try {
    step('isolated profile and real Codex connection');
    await fs.mkdir(output,{recursive:true});
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({theme:'light',language:'zh-CN',
      hotkey:'',tray:false,pet:false,notifications:false}));
    await launch();
    const {id,revision} = await main.evaluate(draft => window.cognix.providers.save(draft),{
      id:'chat-row-fixture',name:'状态验收模型',protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,
      models:[{id:gateway.model,name:gateway.model}]});
    const projectId = await main.evaluate(async () => {
      const created = await window.cognix.projectsChange({type:'create',name:'发布验收项目'});
      const id = created.projects[0].id;
      await window.cognix.projectsChange({type:'setPinned',projectId:id,pinned:true});
      return id;
    });
    await stopApp();
    const make = (chatId,name,project) => ({id:chatId,title:name,projectId:project || null,scene:project ? 'work' : 'chat',
      draft:'',harness:'codex',model:gateway.model,providerId:id,providerRevision:revision,
      unread:false,headId:chatId+'-first',updated:Date.now(),messages:[
        {id:chatId+'-first',parentId:null,role:'user',text:'在这里跟进发布验收。'},
      ]});
    await fs.writeFile(filename,JSON.stringify({version:2,selected:'other',chats:[make('other','核对发布记录'),
      make('recent',title),make('project',title,projectId)]}));
    await launch();
    await expect(row('recent').locator('xpath=ancestor::section[contains(@class,"history-group")]')).toHaveCount(1);
    await expect(row('project').locator('xpath=ancestor::section[contains(@class,"history-project")]')).toHaveCount(1);

    step('two simultaneous same-title conversations in Recent and the project tree');
    await send('project','REVIEWB');
    const recentHeading = main.locator('[data-history-key=recent]');
    if (await recentHeading.getAttribute('aria-expanded') === 'false') await recentHeading.click();
    await send('recent','WAIT');
    await visit('other');
    await main.mouse.move(830,145);
    for (const key of ['recent','project']) {
      await expect(open(key)).toHaveAccessibleName(title);
      await expect(open(key)).toHaveAccessibleDescription('运行中');
      if (before) await expect(row(key).locator('.session-task')).toHaveText('运行中');
      else {
        await expect(row(key)).not.toContainText('运行中');
        await expect(indicator(key)).toHaveAttribute('data-status','running');
        await expect(indicator(key)).toHaveAttribute('aria-hidden','true');
        await expect(indicator(key).locator('.session-spinner')).toHaveCSS('animation-name','session-spin');
        assert.ok((await layout(key)).aligned);
      }
    }
    await shot('running');
    const running = before ? null : await layout('recent');
    gateway.release('WAIT');
    await savedReply('recent','done');
    await savedUnread('recent',true);
    await expect(row('recent').locator('.session-unread')).toBeVisible();
    await expect(open('recent')).toHaveAccessibleDescription(/未读/);
    await expect(open('project')).toHaveAccessibleDescription('运行中');
    await shot('background-complete');
    if (!before) {
      const unread = await layout('recent');
      assert.ok(Math.abs(unread.x-running.x) < 0.25,'running and unread share the same center');
      assert.equal(unread.right,running.right);
      assert.ok(unread.aligned && unread.separate && running.separate && unread.width < running.width);
    }
    await row('recent').locator('.session-unread').click();
    await expect(main.locator('#messages .assistant').last()).toContainText('WAIT_FINISHED',wait);
    await savedUnread('recent',false);
    await expect(row('recent').locator('.session-unread')).toHaveCount(0);
    await visit('project');
    if (!before) await expect(indicator('project')).toHaveAttribute('data-status','running');
    await focus(main);
    gateway.release('REVIEWB');
    await savedReply('project','done');
    await savedUnread('project',false);
    await expect(row('project').locator('.session-unread')).toHaveCount(0);
    await visit('other');
    await main.mouse.move(830,145);
    await shot('opened');
    if (before) {
      assert.deepEqual(errors,[]);
      assert.deepEqual(gateway.errors,[]);
      console.log('PASS: captured the shared 0.26.0 renderer with item 04 and before item 05.');
      return;
    }

    step('run state, unread and reading semantics across real workspace windows');
    const opened = app.waitForEvent('window');
    await main.keyboard.press('Control+Shift+n');
    peer = await opened;track(peer);
    await expect(peer.locator('#startup')).toBeHidden(wait);
    await focus(main);
    await send('recent','CANCEL');
    await focus(peer);
    await visit('other',peer);
    await expect(indicator('recent',peer)).toHaveAttribute('data-status','running',wait);
    await peer.locator('#sessions').locator('.session-row[data-chat-id=recent] .session-menu').focus();
    await expect(row('recent',peer).locator('.session-menu')).toHaveCSS('opacity','1');
    await row('recent',peer).locator('.session-menu').press('Enter');
    await expect(peer.locator('#workspaceMenu').getByRole('menuitem',{name:'删除对话',exact:true})).toBeDisabled();
    await peer.keyboard.press('Escape');
    await expect(row('recent',peer).locator('.session-menu')).toBeFocused();
    await focus(main);
    await send('project','CHILD');
    await focus(peer);
    await visit('recent',peer);
    await peer.locator('#send').click();
    await savedReply('recent','cancelled');
    await savedUnread('recent',false);
    await expect(indicator('recent',peer)).toHaveAttribute('data-status','cancelled');
    await expect(indicator('recent')).toHaveAttribute('data-status','cancelled');
    await visit('other',peer);
    await expect(open('project')).toHaveAttribute('aria-current','page');
    await expect(indicator('project',peer)).toHaveAttribute('data-status','running',wait);
    assert.equal(await isFocused(peer),true);
    gateway.release('CHILD');
    await savedReply('project','done');
    await savedUnread('project',true);
    await expect(indicator('project',peer)).toHaveAttribute('data-status','unread',wait);
    await shot('peer-project-unread',peer);
    await switchForeground(peer,main);
    await savedUnread('project',false);
    await expect(indicator('project',peer)).toHaveCount(0);

    if (await recentHeading.getAttribute('aria-expanded') === 'false') await recentHeading.click();
    await send('recent','BACKGROUND');
    await visit('other');
    await visit('other',peer);
    await focus(peer);
    gateway.release('BACKGROUND');
    await savedReply('recent','error');
    await savedUnread('recent',true);
    await expect(indicator('recent',peer)).toHaveAttribute('data-status','error',wait);
    await expect(indicator('recent')).toHaveAttribute('data-status','error',wait);
    await expect(open('recent',peer)).toHaveAccessibleDescription(/未读/);
    await expect(open('recent')).toHaveAccessibleDescription(/未读/);
    await visit('recent',peer);
    await savedUnread('recent',false);
    await expect(indicator('recent')).toHaveAttribute('data-status','error');
    await expect(open('recent')).not.toHaveAccessibleDescription(/未读/);
    const closed = peer.waitForEvent('close',wait);
    await nativeWindow(peer,window => window.close());
    await closed;

    step('real approval remains actionable');
    await focus(main);
    await send('recent','DENY');
    await visit('other');
    await expect(row('recent').locator('.session-task')).toHaveText('1 项待处理',wait);
    await expect(indicator('recent')).toHaveAttribute('data-status','waiting');
    await expect(open('recent')).toHaveAccessibleDescription('1 项待处理');
    await shot('approval');
    await visit('recent');
    assert.equal(await isFocused(main),true,'The approval window is in the foreground');
    await main.locator('#composerApprovalRequests [data-decision=cancel]').click();
    await savedReply('recent','cancelled');
    assert.equal(await isFocused(main),true,'The approval window is still in the foreground after completion');
    await savedUnread('recent',false);

    step('selected running row under reduced motion');
    await send('project','ASK');
    await main.evaluate(() => window.cognix.desktop.update({motion:'reduced',theme:'dark'}));
    await expect(main.locator('html')).toHaveAttribute('data-reduced-motion','true');
    await expect(indicator('project').locator('.session-spinner')).toHaveCSS('animation-name','none');
    await expect(open('project')).toHaveAttribute('aria-current','page');
    await main.mouse.move(830,145);
    await shot('selected-reduced-motion');
    await main.locator('#send').click();
    await savedReply('project','cancelled');
    await visit('other');

    step('read markers stay cleared after reload and a full restart');
    await expect.poll(async () => (await readJson('conversations.json')).selected,wait).toBe('other');
    await expect.poll(async () => (await readJson('desktop-views.json')).main,wait).toBe('other');
    await main.reload();
    await expect(main.locator('#startup')).toBeHidden(wait);
    if (await recentHeading.getAttribute('aria-expanded') === 'false') await recentHeading.click();
    for (const key of ['recent','project']) {
      await expect(open(key)).toBeVisible();
      await expect(indicator(key)).toHaveAttribute('data-status','cancelled');
      await savedUnread(key,false);
    }
    await stopApp();await launch();
    await expect(open('other')).toHaveAttribute('aria-current','page');
    for (const key of ['recent','project']) {
      await expect(open(key)).toBeVisible();
      await expect(indicator(key)).toHaveAttribute('data-status','cancelled');
      await savedUnread(key,false);
    }
    await shot('restarted');
  } catch (error) {
    console.error('Stage:',stage,'Gateway calls:',gateway.calls.map(({scenario,count}) => [scenario,count]),'Errors:',gateway.errors);
    if (main) await shot('failure').catch(() => {});
    throw error;
  } finally {
    if (app) await stopApp();
    await gateway.close();
    await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
  assert.deepEqual(errors,[]);
  assert.deepEqual(gateway.errors,[]);
  console.log('PASS: real Codex turns, right-edge states, approval, same titles, window focus, reload, and restart.');
}

verify().catch(error => {console.error(error);process.exitCode=1;});

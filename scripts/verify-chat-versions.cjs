'use strict';

const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const wait = {timeout:30000};

async function verify() {
  const tmp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(tmp,'cognix-chat-versions-'));
  let app, win, release, stage = 'setup';
  const gate = new Promise(resolve => {release = resolve;});
  const mainGateway = await startProviderFixture('openai-responses','v1',gate);
  const handoffGateway = await startProviderFixture('openai-chat');
  const exe = process.env.COGNIX_REVIEW_EXE;
  const errors = [];
  const step = name => {stage=name;console.log('Checking '+stage);};
  const button = (name,scope=win) => scope.getByRole('button',{name,exact:true});
  const modal = () => win.locator('#modal');
  const row = id => win.locator('#message-'+id);
  const saved = () => win.evaluate(() => window.cognix.loadState());
  const chat = async id => (await saved()).chats.find(c => c.id === id);
  const reply = async id => {const found = await chat(id);return found?.messages.find(m => m.id === found.headId);};
  const status = (id,value) => expect.poll(async () => (await reply(id))?.status,wait).toBe(value);
  const sentReply = (id,previous) => expect.poll(async () => {
    const message = await reply(id);
    return message?.id !== previous && message?.status;
  },wait).toBe('done');
  const submit = async text => {await win.locator('#prompt').fill(text);await win.locator('#send').click();};
  const menu = () => win.locator('#mentions');
  const uniqueChat = async predicate => (await saved()).chats.filter(predicate);
  const previewPairs = async () => {
    const texts = await modal().locator('.context-text').allTextContents();
    return Array.from({length:texts.length/2},(_,i) => ({user:texts[i*2],assistant:texts[i*2+1]}));
  };
  const contextIn = rows => {
    const texts = rows.filter(r=>r.role==='user').flatMap(r =>
      typeof r.content === 'string' ? [r.content] : (r.content || []).map(part => part.text || ''));
    const wire = texts.find(text => text.includes('文字节选（JSON，仅供参考）'));
    return JSON.parse(wire.match(/文字节选（JSON，仅供参考）：\n([^\n]*)\n/)[1]);
  };

  async function launch() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000,
      env:{...process.env,CODEX_HOME:path.join(profile,'codex-home'),QWEN_CODE_HOME:path.join(profile,'qwen-home')}});
    win = await app.firstWindow();win.on('pageerror',error => errors.push(error.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
    await expect.poll(() => win.evaluate(() => availability.size),wait).toBeGreaterThan(0);
  }

  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',notifications:false}));
    await launch();
    const cwd = path.join(profile,'branch-workspace');
    await fs.mkdir(cwd);
    await app.evaluate(({dialog},folder) => {dialog.showOpenDialog = async () => ({canceled:false,filePaths:[folder]});},cwd);
    const projectId = await win.evaluate(async () => {
      const directory = await window.cognix.chooseDirectory();
      const catalog = await window.cognix.projectsChange({type:'create',name:'原任务工作区',directory});
      return catalog.projects.find(project => project.name === '原任务工作区').id;
    });
    for (const [id,gateway,protocol] of [['chat-main',mainGateway,'openai-responses'],['other-route',handoffGateway,'openai-chat']]) {
      await win.evaluate(draft => window.cognix.providers.save(draft),{id,name:id,baseUrl:gateway.baseUrl,
        apiKey:gateway.apiKey,protocol,models:[{id:gateway.model,name:gateway.model}]});
    }
    await app.close();app=null;
    const message = (id,parentId,role,text,extra={}) => ({id,parentId,role,text,...extra});
    const messages = [message('q1',null,'user','FIRST_VISIBLE_QUESTION',{
      files:['source-data.txt'],attachments:[{kind:'text',name:'source-data.txt',text:'NOT_COPIED_ATTACHMENT'}]}),
    message('a1','q1','assistant','FIRST_VISIBLE_ANSWER',{status:'done',harness:'codex',sessionId:'source-old-session'}),
    message('q2','a1','user','SECOND_VISIBLE_QUESTION'),
    message('a2','q2','assistant','SECOND_VISIBLE_ANSWER',{status:'done',harness:'codex'}),
    message('hidden','q2','assistant','NOT_OTHER_ANSWER_VERSION',{status:'done',harness:'codex'})];
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'main-chat',chats:[{
      id:'main-chat',title:'原任务',harness:'codex',providerId:'chat-main',model:mainGateway.model,scene:'chat',cwd,projectId,
      headId:'a2',draft:'',messages,updated:Date.now(),
    }]}));
    await launch();

    step('a running turn and a real side chat overlap');
    await submit('MAIN_RUNNING_QUESTION');await status('main-chat','pending');
    await expect.poll(() => mainGateway.requests.length,wait).toBe(1);
    await win.locator('#prompt').fill('MAIN_UNSENT_DRAFT\n/asi');
    await expect(menu()).toContainText('/aside');
    await win.locator('#prompt').press('Enter');
    await expect(modal()).toContainText('开启旁聊');
    await button('取消',modal()).click();
    assert.equal((await saved()).chats.some(c => c.sideChat),false);
    await win.locator('#openSideChat').click();
    const preview = await modal().locator('.context-preview').innerText();
    const sidePreview = await previewPairs();
    for (const marker of ['FIRST_VISIBLE_QUESTION','FIRST_VISIBLE_ANSWER','SECOND_VISIBLE_QUESTION','SECOND_VISIBLE_ANSWER']) {
      assert.ok(preview.includes(marker),marker);
    }
    for (const marker of ['NOT_COPIED_ATTACHMENT','NOT_OTHER_ANSWER_VERSION','MAIN_UNSENT_DRAFT','MAIN_RUNNING_QUESTION','正在生成测试回复']) {
      assert.ok(!preview.includes(marker),marker);
    }
    await button('带上文字开旁聊',modal()).click();
    await expect(win.getByRole('tab',{name:'旁聊 · 原任务'})).toHaveAttribute('aria-selected','true');
    await expect(win.locator('#prompt')).toHaveValue('');
    await expect.poll(async () => (await uniqueChat(c => c.sideChat)).length).toBe(1);
    const [side] = await uniqueChat(c => c.sideChat);
    assert.deepEqual(side.sideChat,{chatId:'main-chat',replyId:'a2'});
    assert.equal(side.projectId,null);assert.equal(side.cwd,'');
    for (const m of side.messages) {
      assert.equal(m.inherited,true);assert.equal(m.sessionId,undefined);assert.equal(m.attachments,undefined);
    }
    await submit('SIDE_ONLY_QUESTION');await sentReply(side.id,side.headId);
    assert.equal((await reply('main-chat')).status,'pending');
    const sideWire = JSON.stringify(mainGateway.requests[1].input);
    assert.deepEqual(contextIn(mainGateway.requests[1].input),sidePreview);
    for (const marker of ['SIDE_ONLY_QUESTION','FIRST_VISIBLE_ANSWER','SECOND_VISIBLE_ANSWER']) assert.ok(sideWire.includes(marker),marker);
    for (const marker of ['MAIN_RUNNING_QUESTION','MAIN_UNSENT_DRAFT','NOT_COPIED_ATTACHMENT','NOT_OTHER_ANSWER_VERSION']) assert.ok(!sideWire.includes(marker),marker);
    const folder = createHash('sha256').update(side.id).digest('hex');
    assert.ok((await fs.stat(path.join(profile,'side-chat-workspaces',folder))).isDirectory());
    await win.locator('#sideChatSource button').click();
    await expect(win.locator('#pageTitle')).toHaveText('原任务');
    await expect(win.locator('#prompt')).toHaveValue('MAIN_UNSENT_DRAFT\n');
    assert.equal((await reply('main-chat')).status,'pending');
    release();await status('main-chat','done');
    const originalHead = (await chat('main-chat')).headId;

    step('feedback and edited question versions survive restart');
    await button('有帮助',row('a2')).click();
    await expect(button('有帮助',row('a2'))).toHaveAttribute('aria-pressed','true');
    await button('编辑消息',row('q2')).click();
    await modal().getByLabel('修改消息').fill('SECOND_EDITED_QUESTION');
    await button('发送修改',modal()).click();
    await expect.poll(async () => (await chat('main-chat')).headId,wait).not.toBe(originalHead);
    await status('main-chat','done');
    const editedHead = (await chat('main-chat')).headId;
    await button('无帮助',row(editedHead)).click();
    await expect(button('无帮助',row(editedHead))).toHaveAttribute('aria-pressed','true');
    await button('无帮助',row(editedHead)).click();
    await expect(button('无帮助',row(editedHead))).toHaveAttribute('aria-pressed','false');
    await button('无帮助',row(editedHead)).click();
    await expect.poll(async () => (await reply('main-chat')).feedback).toBe('unhelpful');
    await app.close();app=null;await launch();
    await expect(row(editedHead)).toBeVisible();
    await expect(button('无帮助',row(editedHead))).toHaveAttribute('aria-pressed','true');
    await button('上一版本',win.locator('#messages .user').last()).click();
    await expect(row(originalHead)).toBeVisible();
    await expect(button('有帮助',row('a2'))).toHaveAttribute('aria-pressed','true');
    await expect(button('无帮助',row('a2'))).toHaveAttribute('aria-pressed','false');

    step('a branch opens directly from an older reply and sends the same excerpts in the inherited configuration');
    const source = await chat('main-chat');
    await button('从这里继续',row('a2')).click();
    await expect(modal()).toBeHidden();
    await expect(win.getByRole('tab',{name:'新分支 · 原任务',exact:true})).toHaveAttribute('aria-selected','true');
    await expect(win.locator('#sidebar .continuation-icon')).toHaveCount(0);
    await expect.poll(async () => (await uniqueChat(c => c.title === '新分支 · 原任务')).length).toBe(1);
    const [branch] = await uniqueChat(c => c.title === '新分支 · 原任务');
    for (const key of ['harness','providerId','providerRevision','model','scene','cwd','projectId','reasoningEffort']) {
      assert.equal(branch[key],source[key],key);
    }
    assert.equal(branch.draft,'');
    assert.equal(branch.messages.length,4);
    assert.ok(branch.messages.every(m => m.inherited && !m.attachments && !m.sessionId));
    const divider = win.locator('#messages .branch-divider');
    await expect(win.locator('#branchContext,#nativeBranchToggle')).toHaveCount(0);
    await expect(divider).toHaveText('继承自 · 原任务');
    await expect(row(branch.headId).locator('+ .branch-divider')).toBeVisible();
    const branchPreview = [
      {user:'FIRST_VISIBLE_QUESTION',assistant:'FIRST_VISIBLE_ANSWER'},
      {user:'SECOND_VISIBLE_QUESTION',assistant:'SECOND_VISIBLE_ANSWER'},
    ];
    await submit('DIRECT_BRANCH_QUESTION');
    await sentReply(branch.id,branch.headId);
    await expect(divider).toHaveText('继承自 · 原任务');
    assert.equal(await divider.evaluate(el=>el.previousElementSibling.dataset.id),branch.headId);
    const wire = mainGateway.requests.at(-1).input;
    assert.ok(!JSON.stringify(wire).includes('继承自 · 原任务'));
    assert.deepEqual(contextIn(wire),branchPreview);
    for (const marker of ['NOT_COPIED_ATTACHMENT','MAIN_RUNNING_QUESTION','SECOND_EDITED_QUESTION']) {
      assert.ok(!JSON.stringify(wire).includes(marker),marker);
    }
    assert.equal((await chat(source.id)).headId,source.headId);

    step('changing the CLI explicitly still supports a Qwen handoff');
    // This legacy fixture has no provider revision. Confirm the desired
    // connection directly in the destination picker instead of guessing.
    const handoffPreview = await win.evaluate(()=>branchExchanges(selected(),selected().headId).map(({user,assistant})=>({user,assistant})));
    await win.locator('#pickHarness').click();
    await modal().locator('.provider-row').filter({hasText:'Qwen Code'}).click();
    await expect(modal().locator('.chat-model-picker[data-page=models]')).toBeVisible();
    await require('./model-picker-fixture.cjs').chooseChatModel(win,'other-route');
    await expect(win.locator('#currentHarness')).toHaveText('Qwen Code');
    await expect(modal()).toBeHidden();
    const handoff = JSON.stringify(handoffPreview);
    assert.ok(handoff.includes('SECOND_VISIBLE_ANSWER'));
    assert.ok(!handoff.includes('MAIN_RUNNING_QUESTION') && !handoff.includes('SECOND_EDITED_QUESTION'));
    await expect.poll(async () => (await uniqueChat(c => c.harness==='qwen' && c.providerId==='other-route')).length).toBe(1);
    const [handoffChat] = await uniqueChat(c => c.harness==='qwen' && c.providerId==='other-route');
    await submit('QWEN_HANDOFF_QUESTION');await sentReply(handoffChat.id,handoffChat.headId);
    const otherWire=JSON.stringify(handoffGateway.requests[0].messages);
    assert.deepEqual(contextIn(handoffGateway.requests[0].messages),handoffPreview);
    for (const marker of ['QWEN_HANDOFF_QUESTION','FIRST_VISIBLE_ANSWER','SECOND_VISIBLE_ANSWER']) assert.ok(otherWire.includes(marker),marker);
    for (const marker of ['NOT_COPIED_ATTACHMENT','MAIN_RUNNING_QUESTION','SECOND_EDITED_QUESTION']) assert.ok(!otherWire.includes(marker),marker);

    step('slash commands share workspace actions and respect project context');
    const {chooseChatPreset} = require('./sidebar-actions-fixture.cjs');
    await chooseChatPreset(win,'chat');
    await win.locator('#prompt').fill('/');
    await expect(menu()).toContainText('/temporary');
    await expect(menu()).toContainText('/workspace');
    await expect(menu()).not.toContainText('/context');
    await menu().getByRole('option',{name:/\/temporary/}).click();
    await expect(win.locator('#temporaryDialog')).toBeVisible();
    await win.locator('#endTemporary').click();
    await chooseChatPreset(win,'codex');
    await win.locator('#prompt').fill('/');
    await expect(menu()).toContainText('/workspace');
    await expect(menu()).toContainText('/schedule');
    await win.locator('#prompt').press('Escape');
    await win.evaluate(() => window.cognix.projectsChange({type:'create',name:'斜杠验收项目'}));
    await chooseChatPreset(win,'work');
    await win.locator('#projectPicker').selectOption({label:'斜杠验收项目'});
    await button('进入项目对话',win.locator('#projectsDialog')).click();
    await win.locator('#prompt').fill('/');
    await expect(menu()).toContainText('/schedule');
    await expect(menu()).toContainText('/context');
    await expect(menu()).toContainText('/workspace');
    await win.locator('#prompt').press('Escape');
    await win.locator('#openSideChat').click();
    await button('打开空白旁聊',modal()).click();
    await expect.poll(async () => (await uniqueChat(c => c.sideChat)).length).toBe(2);
    const [blank] = await uniqueChat(c => c.sideChat && c.id !== side.id);
    assert.equal(blank.projectId,null);assert.deepEqual(blank.messages,[]);
    await win.evaluate(() => window.cognix.privacy.update({historyEnabled:false}));
    await expect(win.locator('#openSideChat')).toBeHidden();
    await expect(win.locator('#historyOffCompose')).toBeVisible();
    assert.deepEqual(errors,[]);
    console.log('PASS: direct branch with inherited configuration and exact context, independent side chat, restart and per-version feedback, real Qwen handoff, scene and temporary commands.');
  } catch (error) {
    throw new Error('Chat version check failed during '+stage,{cause:error});
  } finally {
    release();
    if (app) await app.close().catch(() => {});
    await Promise.all([mainGateway.close(),handoffGateway.close()]);
    if (path.dirname(profile) === tmp && path.basename(profile).startsWith('cognix-chat-versions-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

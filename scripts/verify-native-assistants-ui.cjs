'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTest = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTest('playwright');
const {expect} = fromTest('playwright/test');
const wait = {timeout:45000};

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-assistant-ui-'));
  const native = path.join(profile,'native'), workspace = path.join(profile,'workspace');
  const env = {...process.env,HOME:native,USERPROFILE:native,CODEX_HOME:path.join(native,'.codex'),
    GEMINI_CLI_HOME:native,QWEN_HOME:path.join(native,'.qwen'),GEMINI_CLI_NO_RELAUNCH:'true',
    GEMINI_CLI_TRUSTED_FOLDERS_PATH:path.join(native,'gemini-trust.json'),COGNIX_USER_HARNESS_DIR:path.join(native,'harnesses')};
  delete env.GEMINI_CLI_TRUST_WORKSPACE;
  const fixture = new Map(), errors = [];
  let releaseQwen;
  const qwenGate = new Promise(resolve=>{releaseQwen=resolve;});
  const exe = process.env.COGNIX_REVIEW_EXE;
  let app,win;
  const button = name => win.getByRole('button',{name,exact:true});
  const rows = () => win.locator('.extension-list');
  const row = name => rows().getByRole('button').filter({has:win.getByText(name,{exact:true})});
  async function start() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env,timeout:30000});
    win = await app.firstWindow();win.on('pageerror',e => errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
  }
  async function open() {
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-agents').click();await win.locator('#manageExtensions').click();
    await expect(button('新建工作区助手')).toBeVisible(wait);
  }
  async function chatFor(h) {
    await win.locator('#newChat').click();await win.locator('#pickHarness').click();
    await win.locator('.provider-row').filter({hasText:h === 'qwen' ? 'Qwen Code' : 'Gemini CLI'}).click();
    await chooseConnection('test-'+h);
  }
  async function chooseConnection(id) {
    await openAdvancedModelPicker(win);await win.getByLabel('模型连接',{exact:true}).selectOption(id);
    await button('应用').click();
  }
  const catalog = () => win.evaluate(() => window.cognix.extensions.list({chatId:selected().id,harness:selected().harness}));
  async function approveGemini(name,prompt,source) {
    const item = (await catalog()).items.find(r=>r.name===name);
    assert.ok(item.actions.includes('acknowledge'));assert.ok(!item.insertText);
    await expect(button('将任务交给此助手')).toHaveCount(0);
    const suggested = await win.evaluate(async name=>(await window.CognixExtensions.suggestions(selected(),name)).map(i=>i.label),name);
    assert.ok(!suggested.some(label=>label.endsWith(name)));
    await button('确认此版本').click();
    const review = win.locator('.extension-pane').first();
    for (const value of [source,workspace,'test-gemini',name,'read_file','Read-only workspace guide']) await expect(review).toContainText(value);
    assert.equal(await review.locator('pre').textContent(),prompt);
    await button('确认并允许此版本').click();await expect(button('将任务交给此助手')).toBeVisible(wait);
  }
  async function run(h) {
    await chatFor(h);const marker = 'TASK_UI_'+h, name = 'desk-reader-'+h;
    const prompt = h === 'gemini' ? 'Review workspace documentation. '.repeat(105)+'END_OF_FULL_INSTRUCTIONS' :
      'Review the workspace documentation and cite the file you read.';
    const initial = '保留这段草稿 '+marker;
    await win.locator('#prompt').fill(initial);await open();
    await row('manual-guide-'+h).click();
    await win.getByText('预览助手指令',{exact:true}).click();
    await expect(win.locator('details[open] .extension-preview')).toContainText('Handwritten workspace guide');
    await button('新建工作区助手').click();await expect(win.locator('.extension-form')).toContainText(workspace);
    await win.locator('#nativeAssistantName').fill(name);
    await win.locator('#nativeAssistantDescription').fill('Read-only workspace guide');
    await win.locator('#nativeAssistantPrompt').fill(prompt);
    await win.locator('#nativeAssistantTools').fill('read_file');
    await button('保存助手').click();await row(name).click();
    const data = await catalog(), added = data.items.find(r => r.name === name);
    assert.equal(added.scope,'workspace');assert.deepEqual(added.definition.tools,['read_file']);
    const filename = path.join(workspace,'.'+h,'agents',name+'.md');
    assert.equal(path.resolve(added.source),path.resolve(filename));
    if (h==='gemini') {
      await approveGemini(name,prompt,filename);
      await win.locator('#closeModal').click();await chooseConnection('test-gemini-other');await open();await row(name).click();
      await win.evaluate(()=>window.CognixI18n.setLanguage('en'));
      await expect(button('Review and approve')).toBeVisible(wait);
      await expect(win.locator('.extension-detail')).toContainText('awaiting approval for this connection');
      await expect(button('Draft a task for this assistant')).toHaveCount(0);
      await button('Review and approve').click();await expect(win.locator('.extension-facts')).toContainText('test-gemini-other');
      await button('Back to catalog').click();await expect(button('Review and approve')).toBeVisible(wait);
      await win.locator('#closeModal').click();await win.evaluate(()=>window.CognixI18n.setLanguage('zh-CN'));
      await chooseConnection('test-gemini');await open();await row(name).click();
      await expect(button('将任务交给此助手')).toBeVisible(wait);
    } else {
      await win.getByText('Qwen 委派权限',{exact:true}).click();
      await expect(win.locator('details[open]')).toContainText(data.qwenSettings);
      await expect(win.locator('details[open]')).toContainText('Agent('+name+')');
    }
    const invocation=(await catalog()).items.find(r=>r.name===name).insertText;
    assert.ok(invocation);
    await button('编辑助手').click();
    await fs.appendFile(filename,'\nManual edit to the declaration.\n');
    await win.locator('#nativeAssistantPrompt').fill('This stale edit must not overwrite a manual change.');
    await button('保存助手').click();
    await expect(win.locator('.extension-status')).not.toHaveText('正在应用更改…',wait);
    await expect(win.locator('.extension-status')).toContainText('助手文件已变化');
    await expect(win.locator('#nativeAssistantPrompt')).toHaveValue('This stale edit must not overwrite a manual change.');
    assert.match(await fs.readFile(filename,'utf8'),/Manual edit to the declaration/);
    await button('返回目录').click();await row(name).click();await button('编辑助手').click();
    await expect(win.locator('#nativeAssistantPrompt')).toHaveValue(/Manual edit to the declaration/);
    await win.locator('#nativeAssistantPrompt').fill(prompt+' Keep responses short.');await button('保存助手').click();
    await expect(row(name)).toBeVisible(wait);
    if (h==='gemini') await approveGemini(name,prompt+' Keep responses short.',filename);
    await button('将任务交给此助手').click();
    await expect(win.locator('#prompt')).toHaveValue(invocation+' '+initial);
    assert.equal(fixture.get(h).requests.length,0);
    await open();await row(name).click();await button('停用').click();await expect(button('启用')).toBeVisible(wait);
    await win.locator('#closeModal').click();await win.locator('#send').click();
    await expect(win.locator('#notice')).toContainText(/更改|停用|移除/,wait);assert.equal(fixture.get(h).requests.length,0);
    await open();await row(name).click();await button('启用').click();await expect(button('停用')).toBeVisible(wait);
    if (h==='gemini' && (await catalog()).items.find(r=>r.name===name).actions.includes('acknowledge'))
      await approveGemini(name,prompt+' Keep responses short.',filename);
    await win.locator('#closeModal').click();
    await win.locator('#prompt').fill(initial+'\n/'+name);
    await win.getByRole('option',{name:'助手 · '+name,exact:true}).click();
    await expect(win.locator('#prompt')).toHaveValue(invocation+' '+initial+'\n');
    await app.close();app = null;await start();
    await expect(win.locator('#prompt')).toHaveValue(invocation+' '+initial+'\n',wait);
    assert.equal(fixture.get(h).requests.length,0);
    await win.locator('#send').click();
    if (h==='qwen') {
      await expect.poll(()=>fixture.get(h).requests.length,wait).toBeGreaterThan(0);
      await win.locator('#prompt').fill('Next assistant task\n/'+name);
      await win.getByRole('option',{name:'助手 · '+name,exact:true}).click();
      await expect(win.locator('#queueFollowup')).toBeDisabled();
      await expect(win.locator('#controlMaterialHint')).toContainText('助手任务已保留在草稿中');
      releaseQwen();
    }
    await expect(win.locator('#messages .message-content').last()).toContainText('UI_CONFIRMED_'+h,wait);
    if (h==='qwen') await expect(win.locator('#prompt')).toHaveValue(invocation+' Next assistant task\n');
    assert.ok(fixture.get(h).requests.some(req=>JSON.stringify(req).includes(marker)));
    const actual = JSON.stringify(fixture.get(h).requests);
    assert.ok(actual.includes(name),'native call includes the selected assistant name');
    await expect(button('重试回复').last()).toBeVisible(wait);
    await open();await row(name).click();await button('停用').click();await expect(button('启用')).toBeVisible(wait);
    const count = fixture.get(h).requests.length;
    await win.locator('#closeModal').click();await button('重试回复').last().click();await button('重试').click();
    await expect(win.locator('.form-error')).toContainText('重新选择助手',wait);
    assert.equal(fixture.get(h).requests.length,count);
    await win.locator('#closeModal').click();await open();await row(name).click();await button('启用').click();
    await expect(button('停用')).toBeVisible(wait);
    if (h==='gemini' && (await catalog()).items.find(r=>r.name===name).actions.includes('acknowledge'))
      await approveGemini(name,prompt+' Keep responses short.',filename);
    await win.locator('#closeModal').click();await button('重试回复').last().click();await button('重试').click();
    await expect.poll(()=>fixture.get(h).requests.length,wait).toBeGreaterThan(count);
    await expect(win.locator('#messages .message-content').last()).toContainText('UI_CONFIRMED_'+h,wait);
    await expect(button('重试回复').last()).toBeVisible(wait);
    console.log(h+' passed: manual discovery, create/edit/conflict, scoped permissions, disable/enable, draft, slash, restart and explicit send via bundled CLI.');
  }
  try {
    await fs.mkdir(native,{recursive:true});
    for (const h of ['gemini','qwen']) {
      const folder = path.join(workspace,'.'+h,'agents'), name = 'manual-guide-'+h;
      await fs.mkdir(folder,{recursive:true});await fs.writeFile(path.join(folder,name+'.md'),
        '---\nname: '+name+'\ndescription: Manually declared assistant\ntools: [read_file]\n---\nHandwritten workspace guide.\n');
    }
    await fs.writeFile(env.GEMINI_CLI_TRUSTED_FOLDERS_PATH,JSON.stringify({[workspace]:'TRUST_FOLDER'}));
    await start();
    for (const [h,protocol] of [['qwen','openai-chat'],['gemini','gemini']]) {
      const gw = await startProviderFixture(protocol,protocol === 'gemini' ? 'v1beta' : 'v1',h==='qwen' ? qwenGate : null,'UI_CONFIRMED_'+h);
      fixture.set(h,gw);
      for (const id of (h==='gemini' ? ['test-gemini','test-gemini-other'] : ['test-qwen'])) {
        await win.evaluate(data => window.cognix.providers.save(data),{id,name:id,
          protocol,baseUrl:gw.baseUrl,apiKey:gw.apiKey,models:[{id:gw.model,name:gw.model}]});
      }
    }
    await app.close();app = null;await start();
    for (const h of ['qwen','gemini']) await run(h);
    await win.evaluate(() => window.cognix.privacy.update({historyEnabled:false}));
    await expect(win.locator('html')).toHaveAttribute('data-history-enabled','false');
    await open();await row('desk-reader-gemini').click();await expect(button('将任务交给此助手')).toHaveCount(0);
    assert.deepEqual(errors,[]);
  } finally {
    releaseQwen();
    if (app) await app.close().catch(()=>{});
    await Promise.all([...fixture.values()].map(item=>item.close()));
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-assistant-ui-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:200});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

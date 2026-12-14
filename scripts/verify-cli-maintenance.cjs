'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const official = process.argv.includes('--official-update');
const output = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build',official ? 'qa-official-cli-update' : 'qa-cli-maintenance-08','portable'));
const wait = {timeout:65000};

async function verify() {
  assert.equal(process.platform,'win32');
  assert.ok(process.env.COGNIX_REVIEW_EXE,'Set COGNIX_REVIEW_EXE to a fresh Windows portable build.');
  const executablePath = path.resolve(process.env.COGNIX_REVIEW_EXE);
  await fs.mkdir(output,{recursive:true});
  const profile = await fs.mkdtemp(path.join(await fs.realpath(output),'profile-'));
  const checkout = path.join(profile,'workspace'), codexHome = path.join(profile,'codex');
  const marker = path.join(checkout,'cognix-approval-test.txt');
  const gateway = await taskProvider({planBeforeApproval:false});
  const errors = [], observations = [];
  let app, page;
  const modal = () => page.locator('#modal');
  const approval = () => page.locator('#composerApproval');
  const card = () => page.locator('#composerApprovalCards .composer-approval-card');
  const installed = () => page.evaluate(async () => (await window.cognix.listHarnesses()).find(row => row.id==='codex'));
  async function screenshot(name) {
    const win = await app.browserWindow(page);
    try {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await win.evaluate(async (window,file) => {
        const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty Electron capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(output,name+'.png'));
    } finally {await win.dispose();}
  }
  async function maintenance(action,version) {
    await page.evaluate(() => {window.fixturePhases.length=0;});
    await page.locator('#desktopSettings').click();
    await page.locator('#preference-category-agents').click();
    const row = page.locator('[data-harness-maintenance=codex]');
    if (action==='official-update') {
      const lookup = row.locator('[data-operation=check-official]'), offer = row.locator('[data-operation=official-update]');
      await expect(offer).toBeHidden();
      await lookup.click();
      await expect(lookup).toBeEnabled(wait);
      const description = await row.locator('.harness-release-status').innerText();
      assert.equal(await offer.isVisible(),true,description);
      version=(await offer.textContent()).match(/\d+\.\d+\.\d+$/)?.[0];
      assert.ok(version,description);
      const source = await row.locator('[data-operation=release-source]').getAttribute('title');
      assert.match(source,/^https:\/\/(github\.com\/openai\/codex\/releases|www\.npmjs\.com\/package\/@openai\/codex)/);
      assert.equal((await installed()).version,'0.117.0');
      observations.push({action:'check',description,source,installedUnchanged:true});
      console.log('Official release check:',description);
      await screenshot('official-release-offer');
    }
    await row.locator(`[data-operation=${action}]`).click();
    const status = row.locator('.harness-maintenance-feedback');
    await expect(status).toHaveAttribute('data-phase',/^(done|failed)$/,{timeout:360000});
    assert.equal(await status.getAttribute('data-phase'),'done',await status.innerText());
    const cli = await installed();
    assert.equal(cli.version,version);
    assert.equal(cli.available,true);
    if (action!=='official-update') assert.equal(cli.approval.interactiveRequests,true);
    await expect(row).toContainText(version);
    const phases = await page.evaluate(() => window.fixturePhases);
    assert.deepEqual(phases,action==='rollback' ? (cli.source==='随应用安装' ? ['restoring','done'] : ['restoring','starting','done']) :
      ['preparing','download','verifying','installing','starting','done']);
    observations.push({action,version,phases,source:cli.source});
    console.log(`${action} ${version}: ${phases.join(' → ')}`);
    await screenshot(`${action}-installed`);
    await page.locator('#closeModal').click();
    await expect(modal()).toBeHidden();
    if (action!=='official-update') await expect(approval()).toHaveAccessibleName(/请求批准/,wait);
  }
  async function send(scenario) {
    const prompt = 'TASKCASE_'+scenario;
    await page.locator('#prompt').fill(prompt);
    await page.locator('#send').click();
    await expect(page.locator('#messages .message.user').last()).toContainText(prompt,wait);
  }
  async function result(scenario,finished='done') {
    await expect(page.locator('#messages .message.assistant').last()).toHaveAttribute('data-state',finished,wait);
    await expect(page.locator('#composer')).toHaveAttribute('data-running','false',wait);
    if (finished==='done') await expect(page.locator('#messages .message-content').last()).toContainText(scenario+'_FINISHED',wait);
    return page.evaluate(async () => {
      await save(true);
      const data = await window.cognix.loadState();
      const current = data.chats.find(chat=>chat.id===data.selected);
      return {chat:current.id,session:current.messages.at(-1).sessionId};
    });
  }
  async function conversation(stage,allow,deny) {
    await page.locator('#newChat').click();
    await expect(page.locator('#currentModelName')).toHaveText('维护验收模型',wait);
    await expect(page.locator('#currentEffort')).toHaveText('中',wait);
    await send(allow);
    if (allow==='ALLOW') {
      await expect.poll(() => gateway.counts.get(allow),wait).toBe(1);
      gateway.release(allow);
    }
    await expect(card()).toBeVisible(wait);
    await assert.rejects(fs.access(marker),{code:'ENOENT'});
    await screenshot(`${stage}-approval`);
    await card().locator('[data-decision=allow]').click();
    const first = await result(allow);
    assert.ok(first.session,'new conversation has no native session');
    assert.match(await fs.readFile(marker,'utf8'),/COGNIX_SAFE_APPROVAL/);
    await fs.unlink(marker);

    const followup = stage==='update' ? 'AFTERUPDATE' : 'AFTERROLLBACK';
    await send(followup);
    assert.deepEqual(await result(followup),first);
    await send(deny);
    await expect(card()).toBeVisible(wait);
    await card().locator('[data-decision=cancel]').click();
    assert.equal((await result(deny,'cancelled')).chat,first.chat);
    await assert.rejects(fs.access(marker),{code:'ENOENT'});
    const wire = gateway.calls.find(call => call.scenario===allow);
    assert.equal(wire.model,gateway.model);
    assert.equal(wire.effort,'medium');
    observations.push({stage,newChat:true,sameSession:true,approvedOnce:true,denialPreventedWrite:true,
      model:wire.model,effort:wire.effort});
    console.log(`${stage}: new and resumed conversation, explicit approval and rejection, real model ${wire.model}/${wire.effort}`);
  }
  try {
    await Promise.all([fs.mkdir(checkout),fs.mkdir(codexHome)]);
    await Promise.all([
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
        theme:'dark',language:'zh-CN',hotkey:'',notifications:false,tray:false,pet:false})),
      fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([checkout])),
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'baseline',chats:[{
        id:'baseline',title:'新对话',harness:'codex',cwd:checkout,messages:[],draft:'',updated:Date.now(),
      }]})),
    ]);
    app = await _electron.launch({executablePath,timeout:45000,args:[...(official ? ['--headless'] : []),'--user-data-dir='+profile,'--force-device-scale-factor=1'],
      env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codexHome,NO_PROXY:'127.0.0.1,localhost,::1'}});
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
    const resources = path.join(path.dirname(executablePath),'resources');
    for (const file of ['desktop-ipc.js','model-capabilities.js'])
      assert.deepEqual(await fs.readFile(path.join(resources,'app','build','shared',file)),await fs.readFile(path.join(root,'build','shared',file)));
    page = await app.firstWindow();
    page.on('pageerror',error=>errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
    const clean = !(await installed()).available;
    assert.match(await page.evaluate(async () => {
      try {await window.cognix.providers.preview('http://127.0.0.1:1','invalid');return '';} catch (error) {return error.message;}
    }),/桌面请求参数无效.*providers:preview/);

    await page.evaluate(async draft => {
      await window.cognix.providers.save(draft);
      await refreshProviderConnections();
      window.fixturePhases = [];
      window.cognix.onHarnessMaintenance(state => {
        const row = state.operations.find(item => item.id==='codex');
        if (row && row.phase!==window.fixturePhases.at(-1)) window.fixturePhases.push(row.phase);
      });
    },{id:'maintenance-fixture',name:'本机验收供应商',protocol:'openai-responses',apiKey:gateway.apiKey,baseUrl:gateway.baseUrl,
      models:[{id:gateway.model,name:'维护验收模型',reasoningLevels:['low','medium','high']}]});
    if (clean) {
      assert.equal(await page.evaluate(async ()=>(await window.cognix.listHarnesses()).some(row=>row.available)),false);
      await expect(page.locator('#composerRouteAction')).toHaveText('下载并安装',wait);
      await maintenance('install','0.117.0');
      assert.deepEqual(await page.evaluate(async ()=>(await window.cognix.listHarnesses()).filter(row=>row.available).map(row=>row.id)),['codex']);
    }
    assert.equal((await installed()).version,'0.117.0');
    assert.equal((await installed()).approval.interactiveRequests,true);
    await page.locator('#pickModel').click();
    await modal().locator('[data-open=models]').click();
    await modal().locator('[data-provider=maintenance-fixture]').click();
    await expect(page.locator('#currentModelName')).toHaveText('维护验收模型',wait);
    await expect(page.locator('#currentEffort')).toHaveText('中',wait);
    await screenshot('portable-model-selected');
    await send('BEFOREUPDATE');
    const baseline = await result('BEFOREUPDATE');
    assert.ok(baseline.session);

    if (official) {
      await maintenance('official-update');
      await maintenance('rollback','0.117.0');
    }
    await maintenance('update','0.173.0');
    await send('RESUMEUPGRADED');
    assert.deepEqual(await result('RESUMEUPGRADED'),baseline);
    await conversation('update','ALLOW','DENY');
    await maintenance('rollback','0.117.0');
    await page.locator(`#sessions [data-chat-id="${baseline.chat}"] .session-open`).click();
    await send('RESUMERESTORED');
    assert.deepEqual(await result('RESUMERESTORED'),baseline);
    await conversation('rollback','GALLOW','GDENY');
    assert.deepEqual(gateway.errors,[]);
    assert.deepEqual(errors,[]);
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({executablePath,observations,
      retainedOriginalSession:true,compiledSharedModules:true,rejectedInvalidIPC:true},null,2)+'\n');
    console.log('PASS packaged IPC and model selection, verified official update + rollback, new and resumed turns, and approvals on both Codex versions.');
  } finally {
    gateway.release('ALLOW');
    await app?.close();
    await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target)===await fs.realpath(output) && path.basename(target).startsWith('profile-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

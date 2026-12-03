'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright'), {expect} = fromTests('playwright/test');

async function checkDisk(directory,markers) {
  for (const entry of await fs.readdir(directory,{withFileTypes:true})) {
    if (entry.isSymbolicLink()) continue;
    const filename = path.join(directory,entry.name);
    if (entry.isDirectory()) await checkDisk(filename,markers);
    else if (entry.isFile()) {
      const bytes = await fs.readFile(filename);
      for (const text of markers) {
        assert.ok(!bytes.includes(Buffer.from(text)) && !bytes.includes(Buffer.from(text,'utf16le')),
          'Temporary content remained in '+filename);
      }
    }
  }
}

async function verify() {
  const base = await fs.realpath(os.tmpdir()), profile = await fs.mkdtemp(path.join(base,'cognix-temp-ui-'));
  const marker = 'TMP-'+randomUUID(), draft = 'UNSENT-'+randomUUID();
  const personal = 'MEMORY-'+randomUUID();
  const servers = [];
  let app,main,release;
  const gate = new Promise(resolve => {release=resolve;});
  const exe = process.env.COGNIX_REVIEW_EXE;
  const launch = async () => {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    main = await app.firstWindow();
    await expect(main.locator('html')).toHaveAttribute('data-window-kind','main');
  };
  const saved = () => main.evaluate(async () => {await save(true);return window.cognix.loadState();});
  async function send(win,text) {
    await win.locator('#temporaryPrompt').fill(text);await win.locator('#temporarySend').click();
  }
  try {
    servers.push(await startProviderFixture(),await startProviderFixture('openai-responses','v1',gate));
    await launch();
    for (const [i,gateway] of servers.entries()) {
      await main.evaluate(row => window.cognix.providers.save(row),{
        id:'temporary-gateway-'+i,name:'Temporary '+i,protocol:'openai-responses',baseUrl:gateway.baseUrl,
        apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}]});
    }
    await main.evaluate(memory => window.cognix.projectsChange({type:'personalMemory',text:memory}),personal);
    await main.locator('#prompt').fill('A durable draft');
    const baseline = await saved();
    await main.locator('#newTemporaryChat').click();
    await main.locator('#temporaryHarness').selectOption('codex');
    await main.locator('#temporaryProvider').selectOption('temporary-gateway-0');
    await send(main,marker+' first');await expect(main.locator('#temporaryMessages')).toContainText('COGNIX-OK-1',{timeout:45000});
    await expect(main.locator('#temporaryStatus')).toHaveText('回复已完成。',{timeout:45000});
    await send(main,marker+' second');await expect(main.locator('#temporaryMessages')).toContainText('COGNIX-OK-2',{timeout:45000});
    await expect(main.locator('#temporaryStatus')).toHaveText('回复已完成。',{timeout:45000});
    assert.equal(servers[0].requests.length,2);
    assert.ok(JSON.stringify(servers[0].requests[1]).includes(marker+' first'));
    assert.ok(!JSON.stringify(servers[0].requests).includes(personal));
    await main.locator('#temporaryPrompt').fill(draft);
    const opened = app.waitForEvent('window');
    await main.evaluate(() => window.cognix.desktop.action({type:'window'}));
    const peer = await opened;
    await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window');
    await expect(peer.locator('#temporaryDialog')).toBeHidden();
    assert.ok(!(await peer.locator('body').textContent()).includes(marker));
    await main.locator('#endTemporary').click();
    await expect(main.locator('#prompt')).toHaveValue('A durable draft');
    assert.deepEqual((await saved()).chats,baseline.chats);
    await main.evaluate(() => window.cognix.privacy.update({historyEnabled:false}));
    await expect(peer.locator('#composer')).toBeHidden();
    await peer.locator('#historyOffCompose').click();
    await expect(peer.locator('#temporaryMessages')).toBeEmpty();
    await peer.locator('#temporaryProvider').selectOption('temporary-gateway-1');
    await send(peer,marker+' cancelled');await expect(peer.locator('#temporaryMessages')).toContainText('正在生成测试回复。',{timeout:20000});
    const native = await app.browserWindow(peer);await native.evaluate(win => win.close());await native.dispose();
    release();
    await expect.poll(() => fs.readdir(path.join(profile,'temporary-runs'))).toEqual([]);
    await app.close();app=null;
    await checkDisk(profile,[marker,draft,'COGNIX-OK-1','COGNIX-OK-2']);
    await launch();
    await expect(main.locator('#composer')).toBeHidden();
    await main.locator('#newChat').click();await expect(main.locator('#temporaryDialog')).toBeVisible();
    await expect(main.locator('#temporaryMessages')).toBeEmpty();await expect(main.locator('#temporaryPrompt')).toHaveValue('');
    await main.locator('#endTemporary').click();
    await main.evaluate(() => window.cognix.privacy.update({historyEnabled:true}));
    await expect(main.locator('#prompt')).toHaveValue('A durable draft');
    assert.deepEqual((await saved()).chats,baseline.chats);
    console.log('PASS: isolated official Codex replies, follow-up, no saved memory, concurrent peer isolation, native close during a turn, history-off restart and clean profile-content scan.');
  } finally {
    release();if (app) await app.close().catch(() => {});
    for (const server of servers) await server.close();
    if (path.dirname(profile) === base && path.basename(profile).startsWith('cognix-temp-ui-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:100});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

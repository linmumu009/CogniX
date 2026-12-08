'use strict';

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash,randomBytes} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {createRequire} = require('node:module');

const repo = path.resolve(__dirname,'..');
const load = createRequire(path.join(process.env.COGNIX_PLAYWRIGHT_ROOT || repo,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const output = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(repo,'build','qa-harness-download'));
const wait = {timeout:45000};

async function verify() {
  await fs.mkdir(output,{recursive:true});
  const fixture = await fs.mkdtemp(path.join(output,'fixture-'));
  const project = path.join(fixture,'app'), profile = path.join(fixture,'profile'), payload = path.join(fixture,'payload');
  const folders = ['desktop','native','scripts','build'].map(dir=>path.join(project,dir));
  await Promise.all([...folders,profile,payload].map(dir=>fs.mkdir(dir,{recursive:true})));
  const archive = path.join(fixture,'release.zip');
  await fs.writeFile(path.join(payload,'gemini.js'),`
    setTimeout(() => console.log(process.argv.includes('--version') ? '0.71.1' : 'stream-json --resume'), 800);
  `);
  await fs.writeFile(path.join(payload,'LICENSE'),'Test fixture');
  await fs.writeFile(path.join(payload,'padding'),randomBytes(2*1024*1024));
  execFileSync('tar.exe',['-a','-cf',archive,'-C',payload,'gemini.js','LICENSE','padding'],{windowsHide:true});
  const bytes = await fs.readFile(archive);
  const firstChunk = Math.floor(bytes.length/4);
  const expectedPercent = String(Math.floor(100*firstChunk/bytes.length));
  let attempts=0, finishTransfer;
  const server = http.createServer((_request,response) => {
    const attempt = ++attempts;
    response.writeHead(200,attempt<=3 ? {'Content-Length':bytes.length} : {});
    response.write(bytes.subarray(0,firstChunk));
    finishTransfer = () => {
      if (attempt===1) {response.destroy();return;}
      const tail = Buffer.from(bytes.subarray(firstChunk));
      if (attempt===2) tail[0] ^= 1;
      response.end(tail);
    };
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let app,window;
  try {
    await Promise.all([
      fs.cp(path.join(repo,'desktop'),path.join(project,'desktop'),{recursive:true}),
      fs.cp(path.join(repo,'renderer'),path.join(project,'renderer'),{recursive:true}),
      fs.copyFile(path.join(repo,'package.json'),path.join(project,'package.json')),
      fs.copyFile(path.join(repo,'native','events.cjs'),path.join(project,'native','events.cjs')),
      fs.symlink(path.join(repo,'native','target'),path.join(project,'native','target'),'junction'),
      fs.symlink(path.join(repo,'build','harnesses'),path.join(project,'build','harnesses'),'junction'),
      fs.cp(path.join(repo,'build','shared'),path.join(project,'build','shared'),{recursive:true}),
      fs.symlink(path.join(repo,'node_modules'),path.join(project,'node_modules'),'junction'),
    ]);
    const catalogPath=path.join(project,'desktop','harness-releases.json');
    const catalog=JSON.parse(await fs.readFile(catalogPath,'utf8'));
    catalog.gemini.digest=createHash('sha256').update(bytes).digest('hex');
    await fs.writeFile(catalogPath,JSON.stringify(catalog));
    const provision=await fs.readFile(path.join(repo,'scripts','provision-harness.ps1'),'utf8');
    // Keep the production HTTPS catalog checks. Substitute the transport URL only in this isolated copy.
    const installer=provision.replace('[Net.WebRequest]::Create($Url)',
      `[Net.WebRequest]::Create('http://127.0.0.1:${server.address().port}/release.zip')`);
    assert.notEqual(installer,provision);
    await fs.writeFile(path.join(project,'scripts','provision-harness.ps1'),installer);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({language:'zh-CN',theme:'dark',tray:false,pet:false}));
    app=await _electron.launch({executablePath:path.join(repo,'build','electron-45.6.0','electron.exe'),
      args:[project,'--user-data-dir='+profile,'--force-device-scale-factor=1'],timeout:45000});
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
    const page=await app.firstWindow();
    window=await app.browserWindow(page);
    await window.evaluate(win=>win.setContentSize(1150,900));
    const screenshot=name=>window.evaluate(async (win,file)=>{
      const frame=await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      await process.getBuiltinModule('node:fs/promises').writeFile(file,frame.toPNG());
    },path.join(output,name+'.png'));
    await expect(page.locator('#startup')).toBeHidden(wait);
    await page.evaluate(() => {
      window.fixturePhases = [];
      window.cognix.onHarnessMaintenance(state => {
        const operation = state.operations.find(row => row.id==='gemini');
        if (operation && window.fixturePhases.at(-1)!==operation.phase) window.fixturePhases.push(operation.phase);
      });
    });
    await page.locator('#desktopSettings').click();
    const agents=page.locator('#preference-category-agents');
    await agents.click();
    const row=page.locator('[data-harness-maintenance="gemini"]');
    const action=row.locator('button[data-operation="install"],button[data-operation="update"]');
    const progress=row.getByRole('progressbar');
    const feedback=row.locator('.harness-maintenance-feedback');
    await expect(action).toBeEnabled(wait);
    await action.click();
    await expect(progress).toHaveAttribute('aria-valuenow',expectedPercent,wait);
    finishTransfer();
    await expect(feedback).toHaveAttribute('data-phase','failed',wait);
    await expect(action).toBeEnabled(wait);
    await screenshot('01-failed-can-retry');
    await action.click();
    await expect(progress).toHaveAttribute('aria-valuenow',expectedPercent,wait);
    finishTransfer();
    await expect(feedback).toContainText('checksum mismatch',wait);
    await expect(action).toBeEnabled(wait);
    await screenshot('02-checksum-can-retry');
    await action.click();
    await expect(progress).toHaveAttribute('aria-valuenow',expectedPercent,wait);
    await expect(page.locator('button[data-harness="codex"][data-operation]').first()).toBeDisabled();
    await page.locator('#preference-category-support').click();
    await agents.click();
    await expect(progress).toBeVisible();
    await expect(progress).toHaveText(expectedPercent+'%');
    await screenshot('03-known-download');
    finishTransfer();
    await expect(feedback).toHaveAttribute('data-phase','installing',wait);
    await screenshot('04-installing');
    await expect(feedback).toHaveAttribute('data-phase','starting',wait);
    await screenshot('05-starting');
    await expect(feedback).toHaveAttribute('data-phase','done',wait);
    await expect(action).toBeEnabled(wait);
    await screenshot('06-installed');
    await action.click();
    await expect(progress).toBeVisible(wait);
    await expect.poll(()=>attempts,wait).toBe(4);
    await expect(progress).not.toHaveAttribute('aria-valuenow');
    await screenshot('07-unknown-length');
    finishTransfer();
    await expect(feedback).toHaveAttribute('data-phase','done',wait);
    const phases=await page.evaluate(()=>window.fixturePhases);
    const successful=['preparing','download','verifying','installing','starting','done'];
    assert.deepEqual(phases,['preparing','download','failed','preparing','download','verifying','failed',...successful,...successful]);
    await fs.writeFile(path.join(output,'phases.json'),JSON.stringify({attempts,phases},null,2)+'\n');
    console.log('Windows Electron verified interrupted transfer retry, checksum rejection, measured and indeterminate progress, installation and startup.');
  } finally {
    finishTransfer?.();
    server.closeAllConnections();
    await window?.dispose();
    await app?.close();
    await new Promise(resolve=>server.close(resolve));
    if (path.dirname(fixture)===output && path.basename(fixture).startsWith('fixture-'))
      await fs.rm(fixture,{recursive:true,force:true,maxRetries:3});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

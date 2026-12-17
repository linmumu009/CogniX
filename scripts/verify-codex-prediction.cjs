'use strict';

// Run a managed Codex against a local Responses fixture, in a fresh Electron
// profile. Pass the harness library path, not an existing desktop profile.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const {chooseChatModel} = require('./model-picker-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTest = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTest('playwright');
const {expect} = fromTest('playwright/test');

async function verify(library) {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cx-prediction-'));
  let release,started;
  const paused = new Promise(resolve=>{release=resolve;});
  const sampling = new Promise(resolve=>{started=resolve;});
  const gateway = await startProviderFixture('openai-responses','v1',async (_progress,count)=>{
    if (count === 8) {started();await paused;}
  });
  const errors = [];
  const env = {};
  for (const [key,value] of Object.entries(process.env)) {
    if (/^(Path|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|LANG|TMPDIR|TMP|TEMP)$/i.test(key)) env[key]=value;
  }
  for (const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','CODEX_HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME','XDG_DATA_HOME']) env[key]=profile;
  Object.assign(env,{NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
  let app,win;
  async function start() {
    app = await _electron.launch({executablePath:process.env.COGNIX_ELECTRON || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[root,'--user-data-dir='+profile],env,timeout:30000});
    win = await app.firstWindow();
    win.on('pageerror',e=>errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:30000});
    await win.waitForFunction(()=>typeof ready!=='undefined' && ready);
  }
  try {
    const {version}=JSON.parse(await fs.readFile(path.join(library,'codex','distribution.json'),'utf8'));
    await fs.cp(path.join(library,'codex'),path.join(profile,'harnesses','codex'),{recursive:true});
    await start();
    await win.evaluate(data=>window.cognix.providers.save(data),{id:'local-test',name:'Local test',
      protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}]});
    await win.locator('#desktopSettings').click();
    await win.locator('#preference-category-shell').click();
    const agents=['claude','zcode','qwen','codex'];
    for (const id of agents) await expect(win.locator('#pref-'+id+'Predictions')).not.toBeChecked();
    for (const id of agents) {
      const toggle=win.locator('#pref-'+id+'Predictions');
      await toggle.check();
      await win.waitForFunction(key=>window.CognixPreferences.current[key]===true,id+'Predictions');
      if (id!=='codex') {
        await expect(win.locator('#pref-codexPredictions')).not.toBeChecked();
        await toggle.uncheck();
        await win.waitForFunction(key=>window.CognixPreferences.current[key]===false,id+'Predictions');
      }
    }
    await win.waitForFunction(()=>window.CognixPreferences.current.codexPredictions===true);
    await app.close();
    await start();
    await win.waitForFunction(()=>window.CognixPreferences.current.codexPredictions===true);
    assert.deepEqual(await win.evaluate(ids=>ids.map(id=>window.CognixPreferences.current[id+'Predictions']),agents),[false,false,false,true]);
    await chooseChatModel(win,'local-test');
    const prompt = win.locator('#prompt');
    const offer = win.locator('#acceptPrediction');
    async function send(text) {
      await prompt.fill(text);
      await prompt.press('Enter');
      await expect(offer).toBeVisible({timeout:25000});
      await expect(prompt).toHaveValue('');
      await expect(win.locator('#send')).toBeDisabled();
    }
    await send('Original turn');
    await expect(prompt).toHaveAttribute('placeholder','COGNIX-OK-2');
    assert.equal(gateway.requests.length,2);
    assert.ok(JSON.stringify(gateway.requests[1].input).includes('Original turn'));
    assert.ok(JSON.stringify(gateway.requests[1].input).includes('Predict the user'));
    assert.ok(!await win.evaluate(()=>JSON.stringify(selected()).includes('COGNIX-OK-2')));
    await prompt.press('Tab');
    await expect(prompt).toHaveValue('COGNIX-OK-2');
    await expect(offer).toBeHidden();
    assert.equal(gateway.requests.length,2);
    await send('My own follow-up');
    const input = JSON.stringify(gateway.requests[2].input);
    assert.ok(input.includes('Original turn') && input.includes('My own follow-up'));
    assert.ok(!input.includes('Predict the user') && !input.includes('COGNIX-OK-2'));
    await prompt.press('Escape');
    await expect(offer).toBeHidden();
    await expect(prompt).toHaveValue('');
    await send('Another turn');
    await prompt.fill('Typing independently');
    await expect(offer).toBeHidden();
    await expect(prompt).toHaveValue('Typing independently');
    // Hold the sample while the next draft is started. The main answer and
    // input must be usable without waiting for this second response.
    await prompt.press('Enter');
    let timeout;
    try {
      await Promise.race([sampling,new Promise((_,reject)=>{
        timeout=setTimeout(()=>reject(Error('Missing background prediction')),25000);
      })]);
    } finally {clearTimeout(timeout);}
    assert.equal(await win.evaluate(()=>selected().messages.at(-1).status),'done');
    await expect(win.locator('#send')).toHaveAttribute('data-mode','send');
    await prompt.fill('New draft while sampling');
    release();
    await win.evaluate(()=>window.cognix.desktop.update({codexPredictions:false}));
    await win.waitForFunction(()=>!window.CognixPreferences.current.codexPredictions);
    await expect(prompt).toHaveValue('New draft while sampling');
    await prompt.press('Enter');
    await win.waitForFunction(()=>selected().messages.at(-1)?.text==='COGNIX-OK-9' && selected().messages.at(-1).status==='done');
    assert.equal(gateway.requests.length,9);
    await expect(offer).toBeHidden();
    assert.deepEqual(errors,[]);
    console.log(version,'Codex prediction, isolated resume, Tab, Escape, typing and opt-out OK');
  } catch (error) {
    console.error('Test errors',errors,'requests',gateway.requests.length);
    console.error(await win?.evaluate(()=>({status:typeof selected==='function' && selected()?.messages.at(-1)?.status,
      note:typeof selected==='function' && selected()?.messages.at(-1)?.note,modal:document.querySelector('#modal[open] h2')?.textContent})).catch(()=>null));
    throw error;
  } finally {
    release();
    if (app) await app.close().catch(()=>{});
    await gateway.close();
    if (path.dirname(profile)===temp && path.basename(profile).startsWith('cx-prediction-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
assert.ok(process.argv[2],'Provide a managed harness library');
verify(path.resolve(process.argv[2])).catch(error=>{console.error(error);process.exitCode=1;});

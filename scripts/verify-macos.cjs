'use strict';

// Shared macOS runners often exhaust GitHub's anonymous quota. Remove the
// read-only job token before importing libraries or constructing any child env.
const releaseToken = process.env.COGNIX_QA_RELEASE_TOKEN;
delete process.env.COGNIX_QA_RELEASE_TOKEN;

async function verifyQwen(resources) {
  const original = globalThis.fetch;
  const repo = 'https://api.github.com/repos/QwenLM/qwen-code/';
  if (releaseToken) {
    globalThis.fetch = (url,options) => {
      const route = typeof url === 'string' && url.startsWith(repo) ? url.slice(repo.length) : '';
      if (route !== 'git/matching-refs/tags/v1.' && !/^releases\/tags\/v[0-9][a-zA-Z0-9.-]*$/.test(route))
        return original(url,options);
      const headers = new Headers(options?.headers);
      headers.set('Authorization','Bearer '+releaseToken);
      return original(url,{...options,headers,redirect:'error'});
    };
  }
  try {
    await require('./verify-qwen-preview.cjs').verify(resources,true);
  } finally {
    globalThis.fetch = original;
  }
}

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {promisify} = require('node:util');
const {execFile,spawn} = require('node:child_process');
const {once} = require('node:events');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.join(process.env.COGNIX_PLAYWRIGHT_ROOT || path.join(root,'build','mac-qa'),'package.json'));
const {chromium} = load('playwright');
const {expect} = load('playwright/test');
const exec = promisify(execFile);
const wait = {timeout:45000};

function devToolsEndpoint(child) {
  return new Promise((resolve,reject)=>{
    let output = '';
    const timer = setTimeout(()=>reject(new Error('CogniX did not open DevTools.\n'+output)),wait.timeout);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data',data=>{
      output = (output+data).slice(-8000);
      const endpoint = output.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1];
      if (endpoint) {clearTimeout(timer);resolve(endpoint);}
    });
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('exit',(code,signal)=>{
      clearTimeout(timer);
      reject(new Error('CogniX exited ('+(code ?? signal)+').\n'+output));
    });
  });
}

async function verify(file) {
  assert.equal(process.platform,'darwin');
  assert.ok(file,'Pass the CogniX DMG.');
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-macos-'));
  const volume = path.join(base,'volume'), profile = path.join(base,'profile');
  const appFolder = path.join(base,'applications','CogniX.app');
  const resources = path.join(appFolder,'Contents','Resources');
  const executablePath = path.join(appFolder,'Contents','MacOS','CogniX');
  const nativeHome = path.join(base,'cli-home'), workspace = path.join(base,'workspace');
  await Promise.all([fs.mkdir(volume),fs.mkdir(profile),fs.mkdir(nativeHome),fs.mkdir(workspace)]);
  const env = {...process.env,HOME:nativeHome,CODEX_HOME:path.join(nativeHome,'.codex'),NO_PROXY:'127.0.0.1,localhost'};
  const gateway = await startProviderFixture();
  let mounted = false, child, browser, desktopLog = '';
  try {
    await exec('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-mountpoint',volume,path.resolve(file)],{timeout:90000});
    mounted = true;
    assert.equal(await fs.readlink(path.join(volume,'Applications')),'/Applications');
    await exec('/usr/bin/ditto',[path.join(volume,'CogniX.app'),appFolder],{timeout:90000});
    await exec('/usr/bin/codesign',['--verify','--deep','--strict',appFolder],{timeout:90000});
    for (const file of ['LICENSE','NOTICE','TRADEMARKS.md','THIRD_PARTY_NOTICES.md']) {
      assert.deepEqual(await fs.readFile(path.join(resources,'app',file)),
        await fs.readFile(path.join(__dirname,'..',file)),file);
    }
    for (const file of ['LICENSE','LICENSES.chromium.html','harnesses/NODE-LICENSE.txt'])
      assert.ok((await fs.stat(path.join(resources,file))).size > 0,file);
    const loadApp = createRequire(path.join(resources,'app','package.json'));
    const {bridgePaths,listHarnesses,installHarness,launchTurn} = loadApp('./desktop/bridge.cjs');
    const {HarnessStorage}=loadApp('./desktop/harness-storage.cjs');
    const storage=await new HarnessStorage(profile,appFolder).load();
    const resolvePaths=location=>{
      const paths=bridgePaths(path.join(resources,'app'),true,resources,profile,location);
      paths.env={...env,...paths.env,HOME:nativeHome,CODEX_HOME:env.CODEX_HOME,NO_PROXY:env.NO_PROXY};
      return paths;
    };
    let paths=resolvePaths(storage);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(resources,'distribution.json'),'utf8')).harnesses,[]);
    const listing=await fs.readdir(path.join(resources,'harnesses'));
    assert.deepEqual(listing.sort(),['.on-demand','NODE-LICENSE.txt','node']);
    assert.ok((await listHarnesses(paths,true)).every(item=>!item.available));
    await verifyQwen(resources);
    const managed=async()=> (await listHarnesses(paths,true)).filter(item=>item.available);
    await installHarness(paths,'codex');
    assert.deepEqual((await managed()).map(item=>[item.id,item.version]),[['codex','0.117.0']]);
    console.log('Clean installation downloaded only Codex.');
    const destination=path.join(base,'智能体 CLI');
    await fs.mkdir(destination);
    assert.deepEqual(await storage.change(paths,destination,async ()=>true),{cleanupFailed:false});
    const reload=await new HarnessStorage(profile,appFolder).load();
    paths=resolvePaths(reload);
    assert.equal(paths.env.COGNIX_USER_HARNESS_DIR,destination);
    assert.equal((await managed())[0].version,'0.117.0');
    await installHarness(paths,'codex','update');
    assert.equal((await managed())[0].version,'0.173.0');
    await installHarness(paths,'codex','rollback');
    assert.equal((await managed())[0].version,'0.117.0');
    console.log('Codex upgrade and rollback passed.');
    for (const id of ['gemini','qwen','stepcode','antigravity','zcode']) {
      await installHarness(paths,id);
      const harness = (await listHarnesses(paths,true)).find(item=>item.id===id);
      assert.equal(harness.available,true,JSON.stringify(harness));
      assert.equal(harness.source,'已安装到 CogniX');
      console.log('Verified',id,harness.version);
    }
    // Simulate a Mac that can reach npm but not the primary Claude host.
    // Keep actual downloads, checksums, extraction, startup and storage locks.
    const originalFetch=globalThis.fetch;
    let fallback=false;
    try {
      globalThis.fetch=(url,options)=>{
        if (url.startsWith('https://downloads.claude.ai/')) throw new TypeError('fetch failed');
        if (url.startsWith('https://registry.npmjs.org/@anthropic-ai/') && url.endsWith('.tgz')) fallback=true;
        return originalFetch(url,options);
      };
      const work=['deepseek','claude'].map(id=>installHarness(paths,id));
      assert.deepEqual(loadApp('./desktop/harness-updates.cjs').maintenanceState().activeIds,['deepseek','claude']);
      await Promise.all(work);
      assert.ok(fallback);
    } finally {globalThis.fetch=originalFetch;}
    assert.equal((await managed()).length,8);
    console.log('Concurrent DeepSeek and Claude installs passed with the Claude primary host offline.');
    assert.equal((await storage.info()).count,8);
    assert.deepEqual(await storage.change(paths,null,async ()=>true),{cleanupFailed:false});
    paths=resolvePaths(storage);
    assert.equal((await managed()).length,8);
    console.log('All eight agents work after moving the installation back to the default folder.');
    // Exercise the reported releases without depending on today's latest tags.
    const {officialRelease}=loadApp('./desktop/harness-publishers.cjs');
    const {provisionRuntime}=loadApp('./desktop/harness-macos.cjs');
    const before=await managed();
    for (const [id,version,channel] of [['codex','0.178.0','stable'],['deepseek','0.3.0-rc.2','preview']]) {
      const current=before.find(agent=>agent.id===id);
      const {asset}=await officialRelease(id,current,async url=>{
        if (url.endsWith('/@openai/codex/latest')) return {name:'@openai/codex',version};
        if (url.includes('raw.githubusercontent.com/')) return null;
        const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});
        assert.ok(response.ok,url);
        const doc=await response.json();
        if (id==='deepseek') doc.releases={'0.3.0rc2':doc.releases['0.3.0rc2']};
        return doc;
      },undefined,channel);
      assert.equal(asset.version,version);
      await provisionRuntime(paths,id,'official-update',{...asset,expectedActive:current.version},null,()=>{});
      const updated=(await managed()).find(agent=>agent.id===id);
      assert.equal(updated.version,version);
      assert.deepEqual(updated.approval.modes.text,id==='codex' ?
        ['ask','guardian','codex-full-access','codex-custom'] : ['ask','deepseek-read-only','never','deepseek-full-access']);
      console.log('Verified',id,version,updated.approval.modes.text);
    }
    // dsh can write to both /tmp and os.tmpdir() without approval. Its
    // denied-write probe must live outside these roots and the chat folder.
    const checks=await fs.mkdtemp(path.join(root,'build','managed-cli-'));
    try {
      await require('./verify-managed-agents.cjs').verifyManagedAgents(paths,launchTurn,checks);
    } finally {await fs.rm(checks,{recursive:true,force:true,maxRetries:4});}
    const provider = {id:'macos-fixture',revision:'v1',protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};
    let sessionId;
    for (const prompt of ['Start the macOS fixture.','Continue the macOS fixture.']) {
      const events = [];
      const turn = launchTurn({...paths,interactiveCodex:true},
        {runId:sessionId?'resume':'first',harness:'codex',prompt,model:gateway.model,approvalMode:'ask',sessionId},
        profile,event=>events.push(event),provider);
      let timer;
      try {
        await Promise.race([turn.closed,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('Codex did not close. Events: '+JSON.stringify(events)+
            ' Model requests: '+JSON.stringify(gateway.routes))),45000);
        })]);
      } catch (error) {
        void turn.stop().catch(()=>{});
        throw error;
      } finally { clearTimeout(timer); }
      assert.equal(events.at(-1)?.type,'done',JSON.stringify(events));
      const next = events.find(event=>event.type==='session')?.sessionId;
      assert.ok(next);
      if (sessionId) assert.equal(next,sessionId);
      sessionId = next;
    }
    console.log('Real Codex app-server started and resumed a chat with the requested approval policy.');
    const messages = [];
    for (let index=1;index<=3;index++) {
      const question = 'question-'+index, reply = 'reply-'+index;
      messages.push({id:question,parentId:messages.at(-1)?.id ?? null,role:'user',text:'Fixture question '+index},
        {id:reply,parentId:question,role:'assistant',harness:'codex',status:'done',text:'Fixture reply '+index});
    }
    await Promise.all([
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
        hotkey:'',tray:false,pet:false,language:'en',firstConnectionConfigured:true,
      })),
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({
        version:2,selected:'macos-qa',chats:[{id:'macos-qa',title:'macOS smoke',cwd:workspace,
          harness:'codex',draft:'',messages,headId:messages.at(-1).id,updated:Date.now()}],
      })),
      fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([workspace])),
    ]);
    child = spawn(executablePath,['--user-data-dir='+profile,'--remote-debugging-port=0','--enable-logging=stderr'],{
      env,stdio:['ignore','ignore','pipe'],
    });
    child.stderr.on('data',data=>{desktopLog = (desktopLog+data).slice(-8000);});
    const endpoint = await devToolsEndpoint(child);
    browser = await chromium.connectOverCDP(endpoint,wait);
    console.log('Connected to the installed Electron application.');
    const mainPage = () => browser.contexts().flatMap(context=>context.pages())
      .find(page=>page.url() === 'app://cognix/index.html');
    await expect.poll(()=>Boolean(mainPage()),wait).toBe(true);
    const page = mainPage();
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
    await expect(page.locator('#pageTitle')).toHaveText('macOS smoke',wait);
    await expect(page.locator('#composerApproval')).toHaveAccessibleName(/Ask for approval/,wait);
    const turnNav = page.getByRole('navigation',{name:'Conversation turns'});
    await expect(turnNav.getByRole('button')).toHaveCount(3,wait);
    const firstTurn = turnNav.getByRole('button',{name:/Jump to turn 1/});
    await firstTurn.hover(wait);
    await expect(turnNav.getByRole('tooltip')).toContainText('Fixture reply 1',wait);
    await firstTurn.click(wait);
    await expect(page.locator('#message-question-1')).toBeFocused(wait);
    const terminal = await page.evaluate(async () => {
      const bridge = window.cognix.workbench;
      const chat = selected();
      const context = {chatId:chat.id,cwd:chat.cwd,projectId:chat.projectId};
      const result = await bridge.terminal(context,{type:'commands'});
      const session = await bridge.terminal(context,{type:'start',shell:'zsh',title:'macOS smoke',command:'printf COGNIX_MAC_TERMINAL'});
      return {shells:result.shells,id:session.id,context};
    });
    assert.deepEqual(terminal.shells.map(shell=>shell.id),['zsh','bash']);
    await expect.poll(() => page.evaluate(({context,id})=>window.cognix.workbench.terminal(context,{type:'read',id}),terminal),wait)
      .toMatchObject({info:{status:'done'},text:expect.stringContaining('COGNIX_MAC_TERMINAL')});
    assert.deepEqual(errors,[]);
    console.log('PASS: DMG mounted and copied, signatures verified, chat and resume, desktop startup, turn navigation and Zsh terminal.');
  } catch (error) {
    if (desktopLog) console.error(desktopLog);
    throw error;
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child,'exit');
      child.kill();
      const timer = setTimeout(()=>child.kill('SIGKILL'),3000);
      try {await exited;} finally {clearTimeout(timer);}
    }
    child?.stderr.destroy();
    await browser?.close();
    await gateway.close();
    if (mounted) await exec('/usr/bin/hdiutil',['detach',volume],{timeout:30000});
    await fs.rm(base,{recursive:true,force:true,maxRetries:4});
  }
}

verify(process.argv[2]).catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{
  // A disconnected DevTools session can leave a transport timer active.
  setTimeout(()=>process.exit(process.exitCode || 0),1500).unref();
});

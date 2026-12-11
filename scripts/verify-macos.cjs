'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {promisify} = require('node:util');
const {execFile} = require('node:child_process');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.join(process.env.COGNIX_PLAYWRIGHT_ROOT || path.join(root,'build','mac-qa'),'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const exec = promisify(execFile);
const wait = {timeout:45000};

async function verify(file) {
  assert.equal(process.platform,'darwin');
  assert.ok(file,'Pass the CogniX DMG.');
  const base = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-macos-'));
  const volume = path.join(base,'volume'), profile = path.join(base,'profile');
  const appFolder = path.join(base,'applications','CogniX.app');
  const resources = path.join(appFolder,'Contents','Resources');
  const executablePath = path.join(appFolder,'Contents','MacOS','Electron');
  const nativeHome = path.join(base,'cli-home'), workspace = path.join(base,'workspace');
  await Promise.all([fs.mkdir(volume),fs.mkdir(profile),fs.mkdir(nativeHome),fs.mkdir(workspace)]);
  const env = {...process.env,HOME:nativeHome,CODEX_HOME:path.join(nativeHome,'.codex'),NO_PROXY:'127.0.0.1,localhost'};
  const gateway = await startProviderFixture();
  let mounted = false, app;
  try {
    await exec('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-mountpoint',volume,path.resolve(file)],{timeout:90000});
    mounted = true;
    assert.equal(await fs.readlink(path.join(volume,'Applications')),'/Applications');
    await exec('/usr/bin/ditto',[path.join(volume,'CogniX.app'),appFolder],{timeout:90000});
    await exec('/usr/bin/codesign',['--verify','--deep','--strict',appFolder],{timeout:90000});
    const loadApp = createRequire(path.join(resources,'app','package.json'));
    const {bridgePaths,listHarnesses,launchTurn} = loadApp('./desktop/bridge.cjs');
    const paths = bridgePaths(path.join(resources,'app'),true,resources,profile);
    paths.env = {...env,...paths.env,HOME:nativeHome,CODEX_HOME:env.CODEX_HOME,NO_PROXY:env.NO_PROXY};
    const catalog = await listHarnesses(paths,true);
    for (const id of ['codex','gemini','qwen','stepcode']) {
      const harness = catalog.find(item=>item.id===id);
      assert.equal(harness.available,true,JSON.stringify(harness));
      assert.equal(harness.source,'随应用安装');
    }
    console.log('All four bundled CLI programs are available.');
    const provider = {id:'macos-fixture',revision:'v1',protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};
    let sessionId;
    for (const prompt of ['Start the macOS fixture.','Continue the macOS fixture.']) {
      const events = [];
      const turn = launchTurn({...paths,interactiveCodex:true,onTransportReady:()=>console.log('Codex transport opened.')},
        {runId:sessionId?'resume':'first',harness:'codex',prompt,model:gateway.model,approvalMode:'ask',sessionId},
        profile,event=>{events.push(event);console.log('Codex event:',event.type);},provider);
      let timer;
      try {
        await Promise.race([turn.closed,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('Codex did not close. Events: '+JSON.stringify(events)+
            ' Model requests: '+JSON.stringify(gateway.routes))),45000);
        })]);
      } catch (error) {
        console.error(error.message);
        const {stdout} = await exec('/bin/ps',['-a','-x','-o','pid,ppid,pgid,stat,comm'],{timeout:5000});
        console.error(stdout.split('\n').filter(line=>/cognix|codex/i.test(line)).join('\n'));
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
    await Promise.all([
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
        hotkey:'',tray:false,pet:false,language:'en',firstConnectionConfigured:true,
      })),
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({
        version:2,selected:'macos-qa',chats:[{id:'macos-qa',title:'macOS smoke',cwd:workspace,
          harness:'codex',draft:'',messages:[],headId:null,updated:Date.now()}],
      })),
      fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([workspace])),
    ]);
    app = await _electron.launch({executablePath,args:['--user-data-dir='+profile],env,timeout:45000});
    const page = await app.firstWindow(wait);
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
    assert.equal(await app.evaluate(({app})=>app.isPackaged),true);
    await expect(page.locator('#composerApproval')).toHaveAccessibleName(/Ask for approval/,wait);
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
    console.log('PASS: DMG mounted and copied, signatures verified, chat and resume, desktop startup and Zsh terminal.');
  } finally {
    await app?.close();
    await gateway.close();
    if (mounted) await exec('/usr/bin/hdiutil',['detach',volume],{timeout:30000});
    await fs.rm(base,{recursive:true,force:true,maxRetries:4});
  }
}

verify(process.argv[2]).catch(error=>{console.error(error);process.exitCode=1;});

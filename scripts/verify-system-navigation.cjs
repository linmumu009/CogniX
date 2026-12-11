'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {randomUUID} = require('node:crypto');
const {execFile} = require('node:child_process');
const {createRequire} = require('node:module');
const exec = require('node:util').promisify(execFile);
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

async function verify() {
  assert.equal(process.platform,'win32');
  const temp = await fs.realpath(os.tmpdir());
  const base = await fs.mkdtemp(path.join(temp,'cognix-shell-'));
  const profile = path.join(base,'desktop profile');
  const token = randomUUID();
  const registryRun = 'Software\\CogniX.EntryTest.'+token;
  const registryRoot = registryRun+'\\Classes';
  const regExe = path.join(process.env.SystemRoot,'System32','reg.exe');
  const reg = args => exec(regExe,args,{windowsHide:true});
  const exe = process.env.COGNIX_REVIEW_EXE;
  let app, registryCreated = false;
  try {
    await fs.mkdir(profile);
    const privateDir = path.join(profile,'shell profile');
    await fs.mkdir(privateDir);
    await fs.writeFile(path.join(privateDir,'desktop-navigation.json'),JSON.stringify({
      hotkey:'',notifications:true,tray:true,pet:false,windowsIntegration:false,
    }));
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    await app.firstWindow();
    const status = await app.evaluate(async (electron,{dir,profile,registryRoot}) => {
      const appRequire = process.getBuiltinModule('node:module').createRequire(electron.app.getAppPath()+'/package.json');
      const {SystemNavigation} = appRequire('./desktop/system-navigation.cjs');
      const {WindowsEntries} = appRequire('./desktop/windows-entries.cjs');
      globalThis.shellTestActions = [];
      const agent = new SystemNavigation({electron,dataDirectory:dir,onAction:action => globalThis.shellTestActions.push(action)});
      globalThis.shellUnderTest = agent;
      globalThis.shellTestEntries = new WindowsEntries({shell:electron.shell,dataDirectory:profile,profileDirectory:profile,executable:process.execPath,
        programs:dir+'/Programs',registryRoot});
      return agent.start();
    },{dir:privateDir,profile,registryRoot});
    assert.equal(status.tray,true);
    await app.evaluate(()=>globalThis.shellUnderTest.configure({pet:true}));
    const pet = app.windows().find(win=>win.url().endsWith('/pet.html'));
    assert.ok(pet,'floating companion should have its own isolated window');
    const before = await app.evaluate(()=>globalThis.shellTestActions.length);
    await pet.getByRole('button',{name:'打开快速聊天'}).click();
    await expect.poll(()=>app.evaluate(()=>globalThis.shellTestActions.length)).toBe(before+1);
    const action = await app.evaluate(async () => {
      const agent = globalThis.shellUnderTest;
      agent.notify('desktop-smoke-chat','CogniX 桌面入口测试');
      agent.tray.emit('balloon-click');
      await Promise.resolve();
      return globalThis.shellTestActions.at(-1);
    });
    assert.deepEqual(action,{type:'chat',chatId:'desktop-smoke-chat'});

    registryCreated = true;
    const shortcut = await app.evaluate(async ({shell,app})=>{
      const entries = globalThis.shellTestEntries;
      const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
      const {WindowsEntries} = load('./desktop/windows-entries.cjs');
      const fs = process.getBuiltinModule('node:fs/promises'), path = process.getBuiltinModule('node:path');
      const oldPath = path.join(path.dirname(entries.shortcut),'Previous release','CogniX.exe');
      await fs.mkdir(path.dirname(oldPath),{recursive:true});
      await fs.writeFile(oldPath,'test shortcut target');
      const old = new WindowsEntries({shell,executable:oldPath,dataDirectory:entries.profileDirectory,
        profileDirectory:entries.profileDirectory,programs:path.dirname(entries.shortcut),registryRoot:entries.registryRoot});
      await old.set(true);
      if (!await entries.reconnect()) throw new Error('Could not relocate the previous owned portable shortcut: '+
        JSON.stringify(shell.readShortcutLink(entries.shortcut)));
      if (!shell.writeShortcutLink(entries.shortcut,'replace',{...entries.options,appUserModelId:'CogniX.Desktop'}))
        throw new Error('Could not prepare the earlier CogniX shortcut.');
      const legacyReady = await entries.installed();
      await entries.set(true);
      return {legacyReady,link:shell.readShortcutLink(entries.shortcut),ready:await entries.installed()};
    });
    assert.equal(shortcut.legacyReady,false);
    assert.equal(shortcut.ready,true);
    assert.equal(shortcut.link.appUserModelId,'CogniX.Workspace');
    assert.equal(shortcut.link.args,'"--user-data-dir='+profile+'" --cognix-start');
    const coldLink = path.join(base,'Portable cold start.lnk');
    if (exe) {
      await fs.copyFile(path.join(privateDir,'Programs','CogniX.lnk'),coldLink);
      const argv = await app.evaluate(async ({app,shell}) => {
        let resolveStart;
        const launched = new Promise(resolve=>{resolveStart=resolve;});
        const onStart = (_event,argv) => resolveStart(argv);
        app.on('second-instance',onStart);
        const timer = setTimeout(()=>resolveStart([]),20000);
        try {
          const error = await shell.openPath(globalThis.shellTestEntries.shortcut);
          if (error) throw new Error(error);
          return await launched;
        } finally { clearTimeout(timer); app.removeListener('second-instance',onStart); }
      });
      assert.ok(argv.includes('--cognix-start') && argv.includes('--user-data-dir='+profile),'Windows shortcut must launch the existing test profile');
    }
    const key = 'HKCU\\'+registryRoot;
    const directory = await reg(['QUERY',key+'\\Directory\\Background\\shell\\CogniX.Open\\command','/ve']);
    assert.ok(directory.stdout.includes('--open-dir "%V\\."'));
    const uri = await reg(['QUERY',key+'\\cognix\\shell\\open\\command','/ve']);
    assert.ok(uri.stdout.includes('"--user-data-dir='+profile+'" -- "%1"'));
    await reg(['ADD',key+'\\cognix','/v','CogniXOwner','/t','REG_SZ','/d','foreign','/f']);
    assert.equal(await app.evaluate(()=>globalThis.shellTestEntries.reconnect()),false);
    assert.equal(await app.evaluate(async()=>{
      try {await globalThis.shellTestEntries.set(true);return false;} catch {return true;}
    }),true);
    await app.evaluate(()=>globalThis.shellTestEntries.set(false));
    await reg(['QUERY',key+'\\cognix','/v','CogniXOwner']);
    await assert.rejects(reg(['QUERY',key+'\\Directory\\shell\\CogniX.Open']));
    await assert.rejects(fs.access(path.join(privateDir,'Programs','CogniX.lnk')));
    if (exe) {
      // End the test instance. Open an exact copy of the repaired shortcut
      // through Windows and verify the process and profile of its first window.
      const page = (await app.windows()).find(win=>win.url().startsWith('app://cognix/index.html'));
      await page.evaluate(()=>window.cognix.desktop.update({tray:false,pet:false,hotkey:''}));
      await app.evaluate(()=>globalThis.shellUnderTest.dispose());
      await app.close();app=null;
      const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
      const command = `
        $ErrorActionPreference='Stop'
        $p=Start-Process -FilePath $env:COGNIX_QA_LINK -PassThru
        if (!$p -or $p.MainModule.FileName -ne $env:COGNIX_QA_EXE) {throw 'Unexpected cold-start target'}
        try {
          $cmd=(Get-CimInstance Win32_Process -Filter ("ProcessId="+$p.Id)).CommandLine
          if (!$cmd.Contains(('--user-data-dir='+$env:COGNIX_QA_PROFILE)) -or !$cmd.Contains('--cognix-start')) {throw 'Unexpected cold-start profile'}
          $timer=[Diagnostics.Stopwatch]::StartNew()
          do {Start-Sleep -Milliseconds 250; $p.Refresh()} while (!$p.HasExited -and $p.MainWindowHandle -eq 0 -and $timer.Elapsed.TotalSeconds -lt 45)
          if ($p.HasExited -or $p.MainWindowHandle -eq 0) {throw 'Portable client did not create its own window'}
          if (!$p.CloseMainWindow() -or !$p.WaitForExit(20000)) {throw 'Portable client did not shut down'}
        } finally {if (!$p.HasExited) {$p.Kill(); $p.WaitForExit()}}
      `;
      await exec(ps,['-NoProfile','-NonInteractive','-Command',command],{windowsHide:true,timeout:80000,
        env:{...process.env,COGNIX_QA_LINK:coldLink,COGNIX_QA_EXE:path.resolve(exe),COGNIX_QA_PROFILE:profile}});
    }
    console.log('PASS: floating companion click; simulated native balloon activation; isolated Windows shortcut/AUMID, directory verbs and protocol registrations including conflict rollback and owned-only removal.'+
      (exe ? ' Windows launched the repaired portable shortcut into the running profile and cold-started the same profile after exit.' : ''));
  } finally {
    if (app) {
      await app.evaluate(()=>globalThis.shellUnderTest?.dispose()).catch(()=>{});
      await app.close().catch(()=>{});
    }
    if (registryCreated && /^Software\\CogniX\.EntryTest\.[a-f0-9-]{36}$/.test(registryRun)) {
      await reg(['DELETE','HKCU\\'+registryRun,'/f']).catch(()=>{});
      await assert.rejects(reg(['QUERY','HKCU\\'+registryRun]));
    }
    const location = await fs.realpath(base);
    if (path.dirname(location) === temp && path.basename(location).startsWith('cognix-shell-'))
      await fs.rm(location,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

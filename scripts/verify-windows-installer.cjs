'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const exec = promisify(execFile);
const uninstallKey = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\CogniX.Workspace.WindowsInstaller_is1';
const sha = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');

async function windowsValue(command) {
  const powershell = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const {stdout} = await exec(powershell,['-NoProfile','-NonInteractive','-Command',
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = "Stop"; '+command],
  {windowsHide:true,timeout:15000,encoding:'utf8'});
  return stdout.trim();
}

function registeredDirectory() {
  return windowsValue("if (Test-Path -LiteralPath '"+uninstallKey+"') { "+
    "$entry = Get-ItemProperty -LiteralPath '"+uninstallKey+"'; "+
    "if ($entry.InstallLocation) { $entry.InstallLocation } else { '[unknown installation path]' } }");
}

async function verify() {
  const [setup,portable] = process.argv.slice(2);
  assert.ok(setup && portable,'Pass the setup EXE and the matching portable CogniX.exe.');
  assert.equal(await registeredDirectory(),'','An installed CogniX already exists for this Windows user. Use a clean test account.');
  const parent = path.join(root,'build','qa-windows-installer');
  await fs.mkdir(parent,{recursive:true});
  const output = await fs.mkdtemp(path.join(parent,'case-'));
  const installed = path.join(output,'program'), profile = path.join(output,'profile');
  const installedExe = path.join(installed,'CogniX.exe');
  const shortcut = path.join(await windowsValue("[Environment]::GetFolderPath('Programs')"),'CogniX','CogniX.lnk');
  await assert.rejects(fs.access(shortcut),{code:'ENOENT'},'A CogniX installer shortcut already exists for this Windows user.');
  const files = {history:path.join(profile,'conversations.json'),settings:path.join(profile,'desktop-navigation.json')};
  let app;
  const run = (file,args,log) => exec(file,[...args,'/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/LOG='+path.join(output,log)],
    {windowsHide:true,timeout:240000});
  async function launch(file) {
    app = await _electron.launch({executablePath:path.resolve(file),args:['--headless','--user-data-dir='+profile],timeout:45000});
    const identity = await app.evaluate(({app})=>({name:app.name,profile:app.getPath('userData'),packaged:app.isPackaged}));
    assert.deepEqual(identity,{name:'CogniX',profile,packaged:true});
    const page = await app.firstWindow();
    await expect(page.locator('#startup')).toBeHidden({timeout:45000});
    await expect(page.locator('#pageTitle')).toHaveText('安装前的对话');
    return page;
  }
  async function quit() {if (app) {await app.close();app = undefined;}}
  async function uninstall() {
    const directory = await registeredDirectory();
    if (!directory) return;
    assert.equal(path.resolve(directory).toLowerCase(),installed.toLowerCase(),'Refusing to remove an unrelated CogniX installation.');
    const uninstaller = (await fs.readdir(installed)).find(name=>/^unins\d+\.exe$/i.test(name));
    assert.ok(uninstaller,'Expected a registered uninstaller in the QA directory.');
    await run(path.join(installed,uninstaller),[],'uninstall.log');
    await expect.poll(registeredDirectory,{timeout:15000}).toBe('');
  }
  try {
    await fs.mkdir(profile);
    await fs.writeFile(files.history,JSON.stringify({version:2,selected:'existing',chats:[{
      id:'existing',title:'安装前的对话',harness:'codex',draft:'安装前的草稿',headId:'a1',updated:100,messages:[
        {id:'q1',parentId:null,role:'user',text:'安装前的问题'},
        {id:'a1',parentId:'q1',role:'assistant',status:'done',text:'安装前的回答'},
      ],
    }]}));
    const beforePage = await launch(portable);
    const id = await beforePage.evaluate(async () => {
      const api = window.cognix;
      await api.desktop.update({theme:'dark',fontSize:12,hotkey:'',tray:false,language:'zh-CN',approvalDefaults:{codex:'guardian'}});
      const item = await api.librarySave({kind:'text',format:'txt',name:'安装前.txt',text:'原有资料'});
      await api.libraryChange({type:'favorite',id:item.id,value:true});
      return item.id;
    });
    await quit();
    const profileHashes = () => Promise.all(Object.values(files).map(sha));
    const beforeInstall = await profileHashes();
    await run(path.resolve(setup),['/DIR='+installed,'/MERGETASKS=!desktopicon','/LANG=chinesesimplified'],'install.log');
    assert.deepEqual(await profileHashes(),beforeInstall,'Setup should not rewrite the profile.');
    assert.equal(path.resolve(await registeredDirectory()).toLowerCase(),installed.toLowerCase());
    assert.equal((await fs.stat(shortcut)).isFile(),true);
    for (const relative of ['CogniX.exe','distribution.json','resources/bin/cognix-bridge.exe','resources/app/package.json']) {
      assert.equal(await sha(path.join(installed,relative)),await sha(path.join(path.dirname(path.resolve(portable)),relative)),relative);
    }
    const page = await launch(installedExe);
    await expect(page.locator('#messages')).toContainText('安装前的回答');
    await expect(page.locator('#prompt')).toHaveValue('安装前的草稿');
    const settings = await page.evaluate(async itemId=>({
      prefs:(await window.cognix.desktop.info()).settings,
      item:(await window.cognix.libraryList()).items.find(item=>item.id===itemId),
    }),id);
    assert.equal(settings.prefs.theme,'dark');
    assert.equal(settings.prefs.fontSize,12);
    assert.equal(settings.prefs.approvalDefaults.codex,'guardian');
    assert.equal(settings.item.favorite,true);
    await quit();
    const beforeUninstall = await profileHashes();
    await uninstall();
    assert.deepEqual(await profileHashes(),beforeUninstall,'Uninstall should leave chats and settings intact.');
    await assert.rejects(fs.access(installedExe),{code:'ENOENT'});
    await assert.rejects(fs.access(shortcut),{code:'ENOENT'});
    await launch(portable);
    console.log('PASS: setup and uninstall registration, Start menu shortcut, portable payload parity, shared preferences, chat, draft, library and portable reuse after uninstall.');
  } finally {
    await quit();
    await uninstall();
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

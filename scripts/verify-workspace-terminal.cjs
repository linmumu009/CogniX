'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createRequire}=require('node:module');
const root=path.resolve(__dirname,'..');
const req=createRequire(path.join(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=req('playwright');
const {expect}=req('playwright/test');

async function verify() {
  const temp=await fs.realpath(os.tmpdir());
  const profile=await fs.mkdtemp(path.join(temp,'cognix-terminal-ui-'));
  const project=path.join(profile,'中文 工程');
  const exe=process.env.COGNIX_REVIEW_EXE;
  const errors=[];
  let app,win;
  const field=s=>win.locator('[data-wt="'+s+'"]');
  const output=()=>win.locator('.wt-screen .xterm');
  const content=file=>fs.readFile(path.join(project,file),'utf8').then(v=>v.trim()).catch(()=>'');
  async function launch() {
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    win=await app.firstWindow();win.on('pageerror',e=>errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:20000});
  }
  async function open() {
    await win.locator('#openWorkbench').click();
    await win.locator('#workbenchAdd').click();await win.locator('#wbTool-terminal').click();
    await expect(field('shell').locator('option[value=cmd]')).toBeAttached();
  }
  async function input(command) {
    await output().locator('textarea').focus();
    // In accessibility mode xterm handles printable keys at keypress and
    // leaves the input event to assistive software for character echo.
    if (await win.evaluate(() => window.CognixPreferences.current.screenReaderActive)) await win.keyboard.type(command);
    else await win.keyboard.insertText(command);
    await win.keyboard.press('Enter');
  }
  try {
    await fs.mkdir(project);
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'term-chat',chats:[
      {id:'term-chat',title:'终端验收',cwd:project,harness:'codex',draft:'',messages:[],headId:null,updated:Date.now()},
    ]}));
    await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([project]));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:true}));
    await fs.writeFile(path.join(project,'env.cmd'),'@set "COGNIX_UI_TERM=ready"\r\n');
    await launch();await open();
    await field('shell').selectOption('cmd');
    await field('start').click();
    await expect(field('state')).toContainText('运行中');
    const sessionId=await field('session').inputValue();
    await input('echo COGNIX_TERM_LIVE>live.txt');
    await expect.poll(()=>content('live.txt')).toBe('COGNIX_TERM_LIVE');
    await app.evaluate(({app}) => app.setAccessibilitySupportEnabled(true));
    await expect.poll(() => win.evaluate(() => window.CognixPreferences.current.screenReaderActive)).toBe(true);
    await input('set COGNIX_DISPLAY=ready');
    await input('echo screen-%COGNIX_DISPLAY%');
    await expect(output().locator('.xterm-rows')).toContainText('screen-ready');
    await expect(output().locator('textarea')).toHaveAccessibleDescription(/Ctrl\+Shift\+F6/);
    await win.keyboard.press('Control+Shift+F6');
    await expect(field('session')).toBeFocused();
    await input('ping.exe -n 3 127.0.0.1>nul && echo COGNIX_BACKGROUND>background.txt');
    await win.locator('#closeWorkbench').click();
    await expect.poll(()=>content('background.txt')).toBe('COGNIX_BACKGROUND');
    const main=win;
    const [peer]=await Promise.all([app.waitForEvent('window'),main.keyboard.press('Control+Shift+n')]);
    win=peer;
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','window');
    await open();await expect(field('session')).toHaveValue(sessionId);
    await input('echo %COGNIX_DISPLAY%>peer.txt');await expect.poll(()=>content('peer.txt')).toBe('ready');
    const peerHandle=await app.browserWindow(peer);await peerHandle.evaluate(window=>window.close());await peerHandle.dispose();
    win=main;await open();
    await expect(field('session')).toHaveValue(sessionId);
    await input('echo COGNIX_TERM_REATTACHED>reattached.txt');
    await expect.poll(()=>content('reattached.txt')).toBe('COGNIX_TERM_REATTACHED');
    await field('toggle').click();await field('shell').selectOption('cmd');
    await field('title').fill('工程命令');await field('setup').fill('env.cmd');
    await field('command').fill('echo %COGNIX_UI_TERM%>preset.txt');
    await field('save').click();
    await expect(field('preset').locator('option:checked')).toHaveText('工程命令');
    await field('execute').click();await expect.poll(()=>content('preset.txt')).toBe('ready');
    await expect(field('state')).toContainText('退出码 0');
    await field('session').selectOption(sessionId);
    await field('stop').click();await expect(field('state')).toContainText('已停止');
    await app.close();app=null;await launch();await open();
    await field('session').selectOption(sessionId);await expect(field('state')).toContainText('已停止');
    await field('toggle').click();await expect(field('preset').locator('option').filter({hasText:'工程命令'})).toHaveCount(1);
    assert.deepEqual(errors,[]);
    console.log('PASS: Windows ConPTY in Electron, real keyboard input and rendered output, background job while hidden, cross-window reattach, saved setup/command, stop and exit status after restart.');
  } catch (error) {
    if (win) console.error('Terminal status:',await win.locator('.wt-feedback').allTextContents().catch(()=>[]));
    const saved=await fs.readFile(path.join(profile,'workspace-terminals.json'),'utf8').then(JSON.parse).catch(()=>null);
    if (saved) console.error('Exit diagnostics:',saved.sessions.map(({title,status,exitCode,error})=>({title,status,exitCode,error})));
    throw error;
  } finally {
    await app?.close().catch(()=>{});
    if(path.dirname(profile)===temp && path.basename(profile).startsWith('cognix-terminal-ui-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

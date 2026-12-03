'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const {createRequire} = require('node:module');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(temp,'cognix-git-ui-'));
  const profile = path.join(dir,'profile'),cwd = path.join(dir,'工作目录'),remote = path.join(dir,'remote.git');
  const branch = 'main',mixed = '用户原有.txt',selected = '提交选择.md';
  const write = (file,body) => fs.writeFile(path.join(cwd,file),body);
  const git = async (...args) => (await exec('git',args,{cwd,windowsHide:true})).stdout.trimEnd();
  let app,win;
  try {
    await fs.mkdir(cwd);await fs.mkdir(profile);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:false,pet:false}));
    await git('init','-b',branch);await git('config','user.name','CogniX Git UI');await git('config','user.email','cognix@example.invalid');
    await git('config','core.autocrlf','false');
    await write(mixed,'first\nsecond\nthird\n');await write(selected,'base\n');
    await git('add','.');await git('commit','-m','base');
    await write(mixed,'first\nstaged original\nthird\n');await git('add',mixed);
    const originalContent='an extra line\nfirst\nstaged original\nexisting unstaged\n';
    await write(mixed,originalContent);
    const originalIndex=await git('rev-parse',':'+mixed);
    await write(selected,'stage me\n');
    await git('init','--bare',remote);await git('remote','add','origin',remote);
    const launch = async () => {
      const exe=process.env.COGNIX_REVIEW_EXE;
      app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
        args:[...(exe?[]:[root]),'--user-data-dir='+profile],timeout:30000});
      win=await app.firstWindow();await expect(win.locator('#windowTabs')).toBeVisible();
    };
    await launch();
    // Only the native folder-picker response is supplied by the fixture.
    await app.evaluate(({dialog},cwd)=>{
      const original=dialog.showOpenDialog.bind(dialog);
      dialog.showOpenDialog=(window,options)=>options?.title==='选择工作目录'
        ? Promise.resolve({canceled:false,filePaths:[cwd]}) : original(window,options);
    },cwd);
    await win.locator('#pickFolder').click();
    await expect(win.locator('#pickFolder')).toHaveAttribute('title',cwd);
    const panel=win.locator('#workspaceDialog');
    const btn = name=>panel.getByRole('button',{name,exact:true});
    const group = text=>panel.locator('.git-group').filter({has:win.locator('h4').filter({hasText:text})});
    await win.locator('#openWorkbench').click();await panel.getByRole('tab',{name:'Git',exact:true}).click();
    await group('已暂存').getByRole('button',{name:mixed,exact:true}).click();
    const line=panel.locator('.git-line.added').filter({hasText:'+staged original'}).getByRole('button');
    await expect(line).toHaveAttribute('title','在工作文件中打开第 3 行');
    await line.click();
    await expect(panel.locator('.wb-code-line[aria-current=location]')).toHaveAttribute('data-line','3');
    await expect(panel.locator('.wb-code-line[aria-current=location]')).toContainText('staged original');
    await panel.getByRole('tab',{name:'Git',exact:true}).click();
    await group('未暂存').getByRole('button',{name:selected,exact:true}).click();
    await btn('暂存此文件').click();
    await expect(group('已暂存').getByRole('button',{name:selected,exact:true})).toBeVisible();
    await write(selected,'later unstaged edits\n');
    await btn('刷新 Git').click();
    await group('已暂存').getByRole('checkbox',{name:'提交 '+selected,exact:true}).check();
    await panel.getByRole('textbox',{name:'提交说明'}).fill('selected by desktop');
    await btn('提交所选暂存文件（1）').click();
    await expect(panel.locator('.git-status').first()).toContainText('已提交',{timeout:10000});
    const head=await git('rev-parse','HEAD');
    assert.equal(await git('show','HEAD:'+selected),'stage me');
    assert.equal(await fs.readFile(path.join(cwd,selected),'utf8'),'later unstaged edits\n');
    await btn('推送当前分支').click();await btn('确认推送').click();
    await expect(panel.locator('.git-status').first()).toContainText('已推送',{timeout:15000});
    assert.equal(await git('--git-dir='+remote,'rev-parse','main'),head);
    assert.equal(await git('rev-parse',':'+mixed),originalIndex);
    assert.equal(await fs.readFile(path.join(cwd,mixed),'utf8'),originalContent);
    await app.close();app=null;await launch();
    await win.locator('#openWorkbench').click();
    const restored=win.locator('#workspaceDialog');
    await restored.getByRole('tab',{name:'Git',exact:true}).click();
    await expect(restored.locator('.git-toolbar').first()).toContainText(head.slice(0,9));
    await expect(restored.getByRole('checkbox',{name:'提交 '+mixed,exact:true})).toBeVisible();
    console.log('PASS: Git desktop panel mapped staged line 2 to working line 3, staged and committed only selected index content, pushed to a bare remote, retained unrelated mixed file bytes/index and recovered state after restart.');
  } finally {
    if (app) await app.close().catch(()=>{});
    if (path.dirname(dir)===temp && path.basename(dir).startsWith('cognix-git-ui-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

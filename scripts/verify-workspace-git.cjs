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
const {snapshot} = require('./workspace-visual-fixture.cjs');
const runtime = process.platform === 'darwin' ?
  'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';

async function menuAction(win,id) {
  await win.locator('#workbenchAdd').click();
  await win.locator('#'+id).click();
}

async function tool(win,name) {
  const tab=win.locator('[data-workspace-tab="'+name+'"]');
  if (await tab.count()) await tab.click();
  else await menuAction(win,'wbTool-'+name);
  await expect(tab).toHaveAttribute('aria-selected','true');
}

async function visualChecks({app,win,git,write,mixed,selected}) {
  const panel=win.locator('#workspaceDialog');
  const btn=name=>panel.getByRole('button',{name,exact:true});
  const preview=panel.locator('.wb-file-preview:visible');
  const code=preview.locator('.wb-code:visible');
  await btn('展开为全宽').click();
  const staged=panel.locator('.git-group').filter({has:win.getByRole('heading',{name:/^已暂存/})});
  await staged.getByRole('button',{name:mixed}).click();
  const hunk=panel.locator('.wb-diff-hunk').filter({has:win.locator('.git-line.added').filter({hasText:'+staged original'})});
  const header=hunk.locator('summary');
  const line=hunk.locator('.git-line.added').filter({hasText:'+staged original'});
  await expect(line).toBeVisible();
  await header.press('Enter');await expect(line).toBeHidden();
  await header.press('Enter');await expect(line).toBeVisible();
  await expect(line.locator('.git-line-number')).toBeEmpty();
  await expect(line.getByRole('button')).toHaveText('2');
  const gitDivider=panel.getByRole('separator',{name:'调整 Git 文件列表'});
  await expect(gitDivider).toHaveAttribute('aria-orientation','vertical');
  const before=Number(await gitDivider.getAttribute('aria-valuenow'));
  const handle=await gitDivider.boundingBox();
  await win.mouse.move(handle.x+handle.width/2, handle.y+handle.height/2);
  await win.mouse.down();
  try {
    await expect(gitDivider).toHaveAttribute('data-resizing','true');
    await win.mouse.move(handle.x-55,handle.y+handle.height/2);
    await expect.poll(async()=>Number(await gitDivider.getAttribute('aria-valuenow'))).toBeLessThan(before-35);
  } finally {await win.mouse.up();}
  const narrowed=Number(await gitDivider.getAttribute('aria-valuenow'));
  await gitDivider.press('ArrowRight');
  await expect(gitDivider).toHaveAttribute('aria-valuenow',String(narrowed+16));
  await snapshot(app,win,'git-diff');

  await line.getByRole('button').click();
  const selectedLine=code.locator('.wb-code-line[aria-current=location]');
  await expect(selectedLine).toHaveAttribute('data-line','3');
  await expect(code).toBeFocused();
  await snapshot(app,win,'files-and-line');
  await preview.locator('.wb-file-more summary').click();
  await btn('在 Git 查看差异').click();
  await expect(panel.locator('.git-line[aria-current=location]')).toContainText('+staged original');
  await expect(panel.locator('.git-detail')).toBeFocused();
  await expect(gitDivider).toHaveAttribute('aria-valuenow',String(narrowed+16));
  await staged.getByRole('checkbox',{name:'提交 '+mixed}).check();
  await panel.getByRole('textbox',{name:'提交说明'}).fill('界面验收示例');
  await expect(btn('提交所选暂存文件（1）')).toBeEnabled();
  await snapshot(app,win,'staged-commit');
  await staged.getByRole('checkbox',{name:'提交 '+mixed}).uncheck();

  await tool(win,'files');
  await panel.locator('.wb-tree-button').filter({hasText:selected}).click();
  const draft='unsaved content in editor fixture\n';
  await expect(preview).toContainText('later unstaged edits');
  await preview.locator('.wb-file-more summary').click();
  await expect(preview.locator('.wb-disk-note')).toContainText('未保存');
  await preview.locator('.wb-file-more summary').click();
  await menuAction(win,'workbenchRefresh');
  await expect(preview).toContainText('later unstaged edits');
  await expect(preview).not.toContainText(draft.trim());
  await snapshot(app,win,'disk-snapshot');
  await write(selected,draft);
  await menuAction(win,'workbenchRefresh');
  await expect(preview).toContainText(draft.trim());

  await git('add','.');await git('commit','-m','V13 clean fixture');
  await tool(win,'git');
  await expect(panel.locator('.git-content')).toContainText('工作树干净');
  await snapshot(app,win,'clean');
  await git('switch','-c','fixture-side');
  await write(selected,'fixture branch side\n');await git('add',selected);await git('commit','-m','side');
  await git('switch','main');
  await write(selected,'fixture main side\n');await git('add',selected);await git('commit','-m','main side');
  await assert.rejects(git('merge','fixture-side'),error=>/CONFLICT/.test(error.stdout));
  await btn('刷新 Git').click();
  await panel.locator('.git-row-conflict').getByRole('button',{name:selected}).click();
  await expect(panel.locator('.git-conflict')).toContainText('合并冲突');
  await expect(btn('暂存此文件')).toHaveCount(0);
  await snapshot(app,win,'conflict');
  await btn('查看工作文件').click();
  await expect(preview).toContainText('<<<<<<< HEAD');
  await tool(win,'git');
  await btn('打开终端').click();
  await expect(win.locator('#wbTabTerminal')).toBeFocused();
  await expect(panel.locator('.wt-empty')).toBeVisible();
  await panel.locator('[data-wt=shell]').selectOption(process.platform==='win32' ? 'cmd' : 'bash');
  await btn('新建终端').click();await expect(panel.locator('.wt-screen .xterm')).toBeVisible({timeout:15000});
  await snapshot(app,win,'terminal');

  await panel.locator('#closeWorkbench').click();
  await win.locator('#desktopSettings').click();
  await win.locator('#pref-theme').selectOption('dark');
  await expect(win.locator('html')).toHaveAttribute('data-color-theme','dark');
  await win.locator('#preference-category-input').click();
  await win.locator('#pref-fontSize').selectOption('13.5');
  await expect(win.locator('html')).toHaveAttribute('data-font-size','13.5');
  await win.keyboard.press('Escape');
  const native=await app.browserWindow(win);
  try {await native.evaluate(window=>window.setContentSize(740,590));}
  finally {await native.dispose();}
  await win.locator('#openWorkbench').click();
  await tool(win,'files');
  await expect(panel.getByRole('separator',{name:'调整文件树面板'})).toHaveCount(0);
  await expect(panel.locator('.wb-file-list')).toBeVisible();
  await expect(preview).toHaveCount(0);
  await panel.locator('.wb-tree-button').filter({hasText:selected}).click();
  const fileTab=panel.locator('[data-workspace-tab="file:'+selected+'"]');
  await expect(fileTab).toHaveAttribute('aria-selected','true');
  await expect(preview).toBeVisible();
  await expect(panel.locator('.wb-file-list')).toBeHidden();
  await snapshot(app,win,'narrow-dark');
  await fileTab.press('Home');
  await expect(win.locator('#wbTabSummary')).toHaveAttribute('aria-selected','true');
  await win.locator('#wbTabSummary').press('ArrowRight');
  await expect(win.locator('#wbTabGit')).toHaveAttribute('aria-selected','true');
  await win.keyboard.press('Escape');
  await expect(win.locator('#openWorkbench')).toBeFocused();
  console.log('PASS: expandable hunks, two gutters, pointer and keyboard splitter, round-trip line 3, commit area, disk snapshot, clean/conflict, terminal and narrow dark layout with separate tree and file tabs.');
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(temp,'cognix-git-ui-'));
  const profile = path.join(dir,'profile'),cwd = path.join(dir,'工作目录'),remote = path.join(dir,'remote.git');
  const branch = 'main',mixed = '用户原有.txt',selected = '提交选择.md';
  const write = (file,body) => fs.writeFile(path.join(cwd,file),body);
  const git = async (...args) => (await exec('git',args,{cwd,windowsHide:true})).stdout.trimEnd();
  let app,win;
  const errors=[];
  try {
    await fs.mkdir(cwd);await fs.mkdir(profile);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
      hotkey:'',tray:false,pet:false,notifications:false,language:'zh-CN',theme:'light'}));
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
      app=await _electron.launch({executablePath:exe || process.env.COGNIX_ELECTRON || path.join(root,'build',runtime),
        args:[...(exe?[]:[root]),'--user-data-dir='+profile],timeout:30000,
        env:{...process.env,HOME:dir,USERPROFILE:dir,CODEX_HOME:path.join(dir,'cli')}});
      win=await app.firstWindow();
      win.on('pageerror',error=>errors.push(error.message));
      assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
      await expect(win.locator('#startup')).toBeHidden({timeout:35000});
      await expect(win.locator('#windowTabs')).toBeVisible();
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
    await win.locator('#openWorkbench').click();await tool(win,'git');
    await group('已暂存').getByRole('button',{name:mixed,exact:true}).click();
    const line=panel.locator('.git-line.added').filter({hasText:'+staged original'}).getByRole('button');
    await expect(line).toHaveAttribute('title','在工作文件中打开第 3 行');
    await line.click();
    await expect(panel.locator('[data-workspace-tab="file:'+mixed+'"]')).toHaveAttribute('aria-selected','true');
    const current=panel.locator('.wb-code:visible .wb-code-line[aria-current=location]');
    await expect(current).toHaveAttribute('data-line','3');
    await expect(current).toContainText('staged original');
    await tool(win,'git');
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
    await tool(win,'git');
    await expect(restored.locator('.git-toolbar').first()).toContainText(head.slice(0,9));
    await expect(restored.getByRole('checkbox',{name:'提交 '+mixed,exact:true})).toBeVisible();
    if (process.argv.includes('--visual')) await visualChecks({app,win,git,write,mixed,selected});
    assert.deepEqual(errors,[]);
    console.log('PASS: Git desktop panel mapped staged line 2 to working line 3, staged and committed only selected index content, pushed to a bare remote, retained unrelated mixed file bytes/index and recovered state after restart.');
  } finally {
    if (app) await app.close().catch(()=>{});
    if (path.dirname(dir)===temp && path.basename(dir).startsWith('cognix-git-ui-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

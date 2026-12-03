'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const exec = promisify(execFile);
const timeout = {timeout:25000};

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-file-ui-'));
  const data = path.join(profile,'cognix'), editorData = path.join(profile,'editor');
  const folder = path.join(profile,'普通目录'), repo = path.join(profile,'repo'), linked = path.join(profile,'关联 工作树');
  const marker = 'CogniX-'+randomUUID();
  const filename = 'jump-'+randomUUID()+'.txt';
  const editorRequested = process.argv.includes('--with-editor');
  const exe = process.env.COGNIX_REVIEW_EXE;
  const env = {...process.env,VSCODE_APPDATA:editorData,VSCODE_EXTENSIONS:path.join(editorData,'extensions'),
    VSCODE_AGENT_PLUGINS:path.join(editorData,'agent-plugins'),HOME:profile,USERPROFILE:profile};
  delete env.VSCODE_PORTABLE;
  const git = (cwd,args) => exec('git',args,{cwd,windowsHide:true});
  let app,win,editorOpened=false;
  const launch = async () => {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+data],env,timeout:35000});
    win=await app.firstWindow();
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',timeout);
  };
  const button = name => win.getByRole('button',{name,exact:true});
  const currentLine = () => win.locator('.wb-code-line[aria-current=location]');
  const selectFolder = async directory => {
    // Replace only the native folder-picker choice.
    await app.evaluate(({dialog},value) => {
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[value]});
    },directory);
    await win.locator('#pickFolder').click();
    await expect(win.locator('#pickFolder')).toHaveAttribute('title',directory);
    await win.locator('#openWorkbench').click();
    await expect(win.locator('#workbenchPath')).toHaveText(directory);
  };
  const search = async (mode,query) => {
    await win.getByLabel('搜索范围',{exact:true}).selectOption(mode);
    await win.getByLabel('搜索工作区',{exact:true}).fill(query);
    await button('搜索').click();
  };
  const editorWindow = async close => {
    // Inspect only the title belonging to this test's disposable VS Code
    // profile. No personal editor windows are selected or closed.
    const source = [
      '$items = @(Get-Process -Name Code -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle.Contains($env:COGNIX_EDITOR_MARK) })',
      'foreach ($item in $items) {',
      '  [Console]::WriteLine($item.MainWindowTitle)',
      ...(close ? ['  [void]$item.CloseMainWindow()'] : []),
      '}',
    ].join('\n');
    const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',source],{
      env:{...process.env,COGNIX_EDITOR_MARK:marker},windowsHide:true,timeout:10000,
    });
    return stdout.trim();
  };
  try {
    await Promise.all([data,folder,repo].map(directory=>fs.mkdir(directory)));
    const settings=path.join(editorData,'Code','User');
    await fs.mkdir(settings,{recursive:true});
    await fs.writeFile(path.join(settings,'settings.json'),JSON.stringify({
      'window.title':'${activeEditorShort} '+marker,'workbench.startupEditor':'none',
      'window.restoreWindows':'none','update.mode':'none','telemetry.telemetryLevel':'off',
    }));
    await fs.writeFile(path.join(data,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:true,notifications:false}));
    await fs.mkdir(path.join(folder,'src'));
    const lines=Array.from({length:325},(_,i)=>'sample '+(i+1));
    lines[284]='这是精确命中 · file explorer fixture';
    const original=lines.join('\r\n');
    await fs.writeFile(path.join(folder,'src',filename),original);
    await git(repo,['init','-q','-b','main']);
    await fs.writeFile(path.join(repo,'tracked.md'),'tracked content\n');
    await git(repo,['add','tracked.md']);
    await git(repo,['-c','user.name=QA','-c','user.email=qa@localhost','commit','-qm','fixture']);
    await git(repo,['worktree','add','-q','-b','local-review',linked]);
    await fs.appendFile(path.join(linked,'tracked.md'),'linked workspace evidence\n');
    await launch();
    await selectFolder(folder);
    await win.locator('[data-workspace-tab=git]').click();
    await expect(win.locator('.wb-git')).toContainText('此目录没有 Git 工作树');
    await win.locator('[data-workspace-tab=files]').click();
    await win.locator('[data-file-path="src"]').click();
    await win.locator('[data-file-path="src/'+filename+'"]').click();
    await expect(currentLine()).toHaveAttribute('data-line','1');
    await win.getByLabel('行号',{exact:true}).fill('300');await button('跳到行').click();
    await expect(currentLine()).toContainText('sample 300');
    await search('name',filename);
    await expect(win.locator('.wb-hit')).toHaveCount(1);
    await search('content','精确命中');
    await win.locator('.wb-hit').click();
    await expect(currentLine()).toHaveAttribute('data-line','285');
    await expect(currentLine()).toContainText(lines[284]);
    if (editorRequested) {
      await win.getByLabel('外部编辑器',{exact:true}).selectOption('vscode');
      await button('在编辑器打开').click();
      await expect(win.locator('#workbenchStatus')).toContainText('Visual Studio Code');
      editorOpened=true;
      await expect.poll(()=>editorWindow(false),{timeout:60000,intervals:[600,1000]}).toContain(filename);
      console.log('Windows activated Visual Studio Code with the target filename in the isolated editor profile.');
      await editorWindow(true);
      await expect.poll(()=>editorWindow(false),timeout).toBe('');
      // VS Code writes its file editor view state when the window closes.
      // Only inspect databases created inside this test profile.
      const {DatabaseSync}=require('node:sqlite');
      const storages=path.join(editorData,'Code','User','workspaceStorage');
      await expect.poll(async () => {
        for (const dir of await fs.readdir(storages).catch(()=>[])) {
          const file=path.join(storages,dir,'state.vscdb');
          if (!(await fs.stat(file).catch(()=>null))?.isFile()) continue;
          const db=new DatabaseSync(file,{readOnly:true});
          try {
            const row=db.prepare("SELECT 1 FROM ItemTable WHERE key LIKE 'memento/workbench.editors.%' AND instr(value,?) AND instr(value,?)")
              .get(filename,'"lineNumber":285');
            if (row) return true;
          } finally {db.close();}
        }
        return false;
      },timeout).toBe(true);
      console.log('VS Code persisted the requested cursor at line 285.');
      editorOpened=false;
    }
    await button('关闭工作区').click();
    await selectFolder(linked);
    await search('content','linked workspace evidence');
    await win.locator('.wb-hit').click();
    await expect(currentLine()).toHaveAttribute('data-line','2');
    await expect(currentLine()).toContainText('linked workspace evidence');
    await win.locator('[data-workspace-tab=git]').click();
    await expect(win.locator('.wb-git')).toContainText('tracked.md');
    await app.close();app=null;await launch();
    await win.locator('#openWorkbench').click();
    await expect(win.locator('#workbenchPath')).toHaveText(linked);
    await expect(win.locator('[data-file-path="tracked.md"]')).toBeVisible();
    assert.equal(await fs.readFile(path.join(folder,'src',filename),'utf8'),original);
    assert.equal((await git(linked,['diff','--name-only'])).stdout.trim(),'tracked.md');
    await button('关闭工作区').click();
    const vanished=path.join(profile,'temporary-empty-directory');
    await fs.mkdir(vanished);await selectFolder(vanished);await button('关闭工作区').click();
    await fs.rmdir(vanished);
    await win.locator('#openWorkbench').click();
    await expect(win.locator('#workbenchBody')).toContainText('工作目录不可读取');
    await win.locator('[data-workspace-tab=review]').click();
    await expect(win.locator('.wb-review')).toContainText('此对话尚无轮次审阅记录');
    await fs.mkdir(vanished);
    await win.locator('[data-workspace-tab=files]').click();await button('刷新当前视图').click();
    await expect(win.locator('.wb-file-list')).toContainText('此目录为空');
    console.log('PASS: ordinary directory, real linked Git worktree, file tree, name/content search, exact line, unchanged original bytes, working-directory recovery, review access after directory removal and retry.');
  } finally {
    if (editorOpened) await editorWindow(true).catch(()=>{});
    if (app) await app.close().catch(()=>{});
    const target=await fs.realpath(profile);
    if (path.dirname(target)===temp && path.basename(target).startsWith('cognix-file-ui-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:8,retryDelay:250});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

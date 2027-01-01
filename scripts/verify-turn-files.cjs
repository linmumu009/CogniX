'use strict';

// Exercise the actual renderer, IPC, SQLite records, document extraction and
// copy. Intercept OS boundaries so no personal clipboard or editor is touched.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname,'..');
const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const {LibraryStore} = require('../desktop/library.cjs');
const {WorkspaceReviews} = require('../desktop/workspace-review.cjs');
const {ArtifactStore,TurnOutputs} = require('../desktop/artifacts.cjs');

async function verify() {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-turn-files-')));
  const cwd = path.join(dir,'验证 folder'), profile = path.join(dir,'profile');
  const doc = '检查 记录-new.docx', report = '报告.md', copy = path.join(dir,'saved.docx');
  const library = new LibraryStore(path.join(profile,'library'));
  let app,win;
  const errors = [];
  try {
    await fs.mkdir(cwd);
    const reviews = new WorkspaceReviews(library), artifacts = new ArtifactStore(library);
    const turn = await reviews.begin(cwd,{runId:'run',chatId:'chat',harness:'claude'});
    await fs.mkdir(path.join(dir,'word'));
    await fs.writeFile(path.join(dir,'word/document.xml'),'<w:document xmlns:w="urn:word"><w:p><w:t>已验证的文档</w:t></w:p></w:document>');
    const archive = path.join(dir,'test.zip');
    execFileSync(process.platform === 'win32' ? 'tar.exe' : '/usr/bin/tar',['-acf',archive,'-C',dir,'word/document.xml'],{windowsHide:true});
    await fs.copyFile(archive,path.join(cwd,doc));
    for (const folder of ['a','b']) {
      await fs.mkdir(path.join(cwd,folder));
      await fs.writeFile(path.join(cwd,folder,'same.txt'),folder);
    }
    await fs.writeFile(path.join(cwd,report),'# text\r\n正文');
    await fs.writeFile(path.join(cwd,'a','unique.txt'),'subfolder');
    const outputs = new TurnOutputs(cwd);
    outputs.add(report);
    const saved = await artifacts.finish(outputs);
    await reviews.finish(turn,[doc,report,'a/same.txt','b/same.txt','a/unique.txt'],'done');
    library.close();
    const messages = [{role:'user',id:'q',parentId:null,text:'复制文档'},{
      role:'assistant',id:'reply',parentId:'q',status:'done',reviewId:turn.id,...saved,
      text:'新文件 \x60'+doc+'\x60。报告.md 和 [下载](报告.md)。再看“'+doc+'”以及 \x60'+path.join(cwd,report)+'\x60。\n\n\x60same.txt\x60 \x60a/same.txt\x60 \x60../报告.md\x60 \x60原件.docx\x60\n\n[根目录](./unique.txt) [子目录](a/unique.txt) [指定行](a/unique.txt%23L2)\n\n\x60\x60\x60\n报告.md\n\x60\x60\x60',
    }];
    const chat = {id:'chat',title:'文件回归',cwd,messages,headId:'reply',draft:'',updated:Date.now(),harness:'codex',model:'gpt-5'};
    const write = (name,data)=>fs.writeFile(path.join(profile,name+'.json'),JSON.stringify(data));
    await write('conversations',{version:2,chats:[chat],selected:'chat'});
    await write('desktop-navigation',{hotkey:'',tray:true,notifications:false,language:'zh-CN'});
    await write('approved-folders',[cwd]);
    const executable = process.env.COGNIX_REVIEW_EXE;
    const binary = process.platform === 'darwin' ? 'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' :
      'electron-45.6.0/electron.exe';
    app = await _electron.launch({executablePath:executable || path.join(root,'build',binary),
      args:[...(executable ? [] : [root]),'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:path.join(dir,'cli')}});
    win = await app.firstWindow();
    win.on('pageerror',error=>errors.push(error.message));
    await app.evaluate(({Menu,dialog,clipboard,shell},copy)=>{
      globalThis.qa = {actions:[],menu:null};
      Menu.prototype.popup = function(){globalThis.qa.menu=this;};
      clipboard.writeText = text => globalThis.qa.actions.push(text);
      dialog.showSaveDialog = async()=>({canceled:false,filePath:copy});
      shell.openPath = async file => {globalThis.qa.actions.push(file);return '';};
      shell.showItemInFolder = file => globalThis.qa.actions.push(file);
    },copy);
    const link = win.locator('.turn-file-link').filter({hasText:doc}).first();
    await expect(link).toBeVisible({timeout:15000});
    await expect(win.locator('.turn-file-link')).toHaveText([doc,report,doc,path.join(cwd,report),'a/same.txt','子目录']);
    // A link explicitly targeting the root must not jump to a matching
    // basename elsewhere. Leave line links to the workspace editor.
    await expect(win.locator('.answer-link').filter({hasText:'根目录'})).toHaveAttribute('title','unique.txt');
    await expect(win.locator('.answer-link').filter({hasText:'指定行'})).toHaveAttribute('title','a/unique.txt');
    const change = win.locator('#messages button.message-review-path').filter({hasText:doc});
    await expect(change).toBeVisible();
    await expect(win.locator('#messages .message-review')).toContainText('本轮检测到');
    await link.click();
    await expect(win.locator('#answerPreview')).toContainText('已验证的文档');
    await win.locator('.answer-preview-head button').last().click();
    const menu = async target => {
      await app.evaluate(()=>{globalThis.qa.menu=null;});
      await target.click({button:'right'});
      await expect.poll(()=>app.evaluate(()=>!!globalThis.qa.menu)).toBe(true);
      return app.evaluate(()=>globalThis.qa.menu.items.map(item=>item.label));
    };
    const choose = label=>app.evaluate(({BrowserWindow},label)=>{
      const item=globalThis.qa.menu.items.find(item=>item.label===label);
      item.click(item,BrowserWindow.getFocusedWindow(),{});
    },label);
    const labels = await menu(change);
    assert.ok(labels.includes('打开文件') && labels.includes('另存为…') && !labels.includes('复制文件内容'));
    await choose('另存为…');
    await expect.poll(()=>fs.readFile(copy).then(bytes=>bytes.length,()=>0)).toBe((await fs.stat(archive)).size);
    assert.deepEqual(await fs.readFile(copy),await fs.readFile(archive));
    await menu(link);
    await choose('复制路径');
    const actions = () => app.evaluate(()=>globalThis.qa.actions);
    await expect.poll(actions).toEqual([path.join(cwd,doc)]);
    assert.ok((await menu(win.locator('.answer-artifact'))).includes('复制文件内容'));
    await choose('复制文件内容');
    await expect.poll(actions).toEqual([path.join(cwd,doc),'# text\r\n正文']);
    await menu(change);
    await choose('打开文件');
    await expect.poll(actions).toHaveLength(3);
    await menu(change);
    await choose(process.platform === 'darwin' ? '在 Finder 中显示' : '在资源管理器中显示');
    await expect.poll(actions).toEqual([path.join(cwd,doc),'# text\r\n正文',path.join(cwd,doc),path.join(cwd,doc)]);
    await fs.rename(path.join(cwd,doc),path.join(cwd,'old.docx'));
    await fs.writeFile(path.join(cwd,doc),'replacement');
    await change.click();
    await expect(win.locator('#answerPreview')).toContainText('无法预览文件');
    assert.deepEqual(errors,[]);
    console.log('PASS: DOCX, plain/inline links, ambiguous names, review provenance, native menu, Save As, clipboard, replacement.');
  } catch(error) {
    console.error(errors,await win?.locator('body').innerText().then(s=>s.slice(0,1200)).catch(()=>null));
    throw error;
  } finally {
    library.close();
    await app?.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

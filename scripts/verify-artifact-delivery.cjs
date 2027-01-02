'use strict';

// The real renderer, preload, IPC and desktop store in an isolated profile.
// Use the system's temporary directory, never a user's conversation or API.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createRequire} = require('node:module');
const {LibraryStore} = require('../desktop/library.cjs');
const {ArtifactStore,TurnOutputs} = require('../desktop/artifacts.cjs');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

async function verify() {
  const parent=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(parent,'cognix-versions-'));
  const cwd=path.join(dir,'交付 folder'), profile=path.join(dir,'profile');
  const name='评审记录.md', file=path.join(cwd,name), dest=path.join(dir,'交付副本.md');
  const library=new LibraryStore(path.join(profile,'library'));
  const first='# 项目预算\n\n初稿 42 万', latest='# 项目预算\n\n调整为 38 万';
  const errors=[];
  let app,win,pane,card;
  async function start() {
    const binary=process.platform==='darwin' ? 'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' :
      'electron-45.6.0/electron.exe';
    const exe=process.env.COGNIX_REVIEW_EXE;
    app=await _electron.launch({executablePath:exe || path.join(root,'build',binary),
      args:[...(exe?[]:[root]),'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:path.join(dir,'cli')}});
    win=await app.firstWindow();
    win.on('pageerror',error=>errors.push(error.message));
    await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},dest);
    pane=win.locator('#answerPreview');
    card=win.locator('#messages .answer-artifact').filter({hasText:name});
    await expect(card).toBeVisible({timeout:15000});
  }
  const click=label=>pane.getByRole('button',{name:label,exact:true}).click({timeout:8000});
  const shot=async (key,page=win)=>{
    if (!process.env.COGNIX_DELIVERY_SCREENSHOTS) return;
    const folder=path.join(root,'build','qa-deliveries');
    await fs.mkdir(folder,{recursive:true});
    await page.screenshot({path:path.join(folder,key+'.png')});
  };
  try {
    await fs.mkdir(cwd);
    const turn=new TurnOutputs(cwd,{chatId:'chat',replyId:'reply',runId:'run',harness:'codex'});
    const reader=new TurnOutputs(cwd,{chatId:'observer',replyId:'reference',runId:'read',harness:'claude'});
    turn.watch();reader.watch();
    const noEvents=process.argv.includes('--no-reader-events');
    if (noEvents) reader.stopWatching();
    await new Promise(resolve=>setTimeout(resolve,35));
    await fs.writeFile(file,first);
    turn.add(name);
    const link='已阅读 [评审记录]('+name+')。';
    reader.append(link);
    const store=new ArtifactStore(library);
    const [saved,seen]=await Promise.all([store.finish(turn),store.finish(reader)]);
    assert.deepEqual(saved.artifacts.map(f=>f.evidence),['reported']);
    assert.deepEqual(seen.artifacts.map(f=>f.evidence),['reference']);
    if (noEvents) {
      assert.equal(reader.observed.size,0);
      assert.equal(seen.artifactNote,'');
      console.log('Recovered a linked reference with no reader directory notifications.');
    }
    library.close();
    const messages=[{role:'user',id:'q',parentId:null,text:'请核对项目预算。'},
      {role:'assistant',id:'reply',parentId:'q',status:'done',harness:'codex',...saved,
        text:'已核对预算，见 [评审记录]('+name+')。'}];
    const chat={id:'chat',title:'项目预算核对',cwd,messages,headId:'reply',draft:'',updated:Date.now(),harness:'codex',model:'gpt-5'};
    const write=(name,data)=>fs.writeFile(path.join(profile,name+'.json'),JSON.stringify(data));
    const observer={...chat,id:'observer',headId:'reference',title:'交叉检查',harness:'claude',messages:[
      {role:'user',id:'read-q',parentId:null,text:'只查看评审记录。'},
      {role:'assistant',id:'reference',parentId:'read-q',status:'done',harness:'claude',...seen,text:link}]};
    await write('conversations',{version:2,chats:[chat,observer],selected:'chat'});
    await write('desktop-navigation',{hotkey:'',tray:true,notifications:false,language:'zh-CN'});
    await write('approved-folders',[cwd]);
    await start();
    await expect(card.locator('.artifact-evidence')).toHaveText('工具报告写入');
    await win.evaluate(()=>CognixWorkspace.open('summary'));
    await expect(win.locator('.wb-summary-files')).toContainText(name);
    await win.evaluate(()=>CognixNavigation.openConversation('observer'));
    await expect(win.locator('#messages .answer-references .artifact-evidence')).toHaveText('引用 · 观察到变化');
    await expect(win.locator('#messages .answer-outputs')).toHaveCount(0);
    await win.evaluate(()=>CognixWorkspace.open('summary'));
    await expect(win.locator('.wb-summary-files')).toContainText('暂无成果文件');
    await shot('00-reference');
    await win.evaluate(()=>CognixWorkspace.open('outputs'));
    await expect(win.locator('.wb-output-list')).toContainText('此对话暂无成果文件');
    await card.click();
    await expect(pane.locator('.answer-preview-body')).toContainText('初稿 42 万');
    await pane.locator('.delivery-info summary').click();
    await click('仅标记交付');
    await expect(card.locator('.artifact-evidence')).toHaveText('已交付 · 引用');
    await win.evaluate(()=>CognixNavigation.openConversation('chat'));
    await expect(card.locator('.artifact-evidence')).toHaveText('工具报告写入');
    await win.evaluate(()=>CognixWorkspace.open('outputs'));
    await expect(win.locator('.wb-output-list')).toContainText(name);
    await win.evaluate(()=>CognixWorkspace.close());
    console.log('Writer and concurrent reader kept separate receipts, summary, output lists and delivery evidence.');
    await card.click();
    await expect(pane.locator('.answer-preview-body')).toContainText('初稿 42 万');
    await pane.locator('.delivery-info summary').click();
    await expect(pane.locator('.delivery-detail')).toContainText('来源任务 · 项目预算核对');
    await shot('01-before-delivery');
    await click('仅标记交付');
    await expect(card.locator('.artifact-evidence')).toHaveText('已交付');
    await expect(pane.locator('.delivery-info summary')).toContainText('未留副本，仅当前文件');
    await expect(pane.locator('.delivery-digest')).toHaveText(/^SHA-256 [a-f0-9]{64}$/);
    await click('保留交付副本');
    await expect(pane.locator('.delivery-tab')).toHaveCount(2);
    await fs.writeFile(file,latest);
    await click('刷新');
    await expect(pane.locator('.answer-preview-body')).toContainText('调整为 38 万');
    await click('交付时版本');
    await expect(pane.locator('.answer-preview-body')).toContainText('初稿 42 万');
    await expect(pane.locator('.artifact-preview-toolbar')).not.toContainText(/分享|原件/);
    await shot('02-delivered-version');
    await click('另存交付时版本…');
    await expect.poll(()=>fs.readFile(dest,'utf8').catch(()=>null)).toBe(first);
    await click('当前文件');
    await expect(pane.locator('.answer-preview-body')).toContainText('调整为 38 万');
    await shot('02-current-version');
    await app.close();
    app=null;
    await fs.rename(file,path.join(cwd,'moved.md'));
    await fs.writeFile(file,'同名替换');
    await start();
    await expect(card.locator('.artifact-evidence')).toHaveText('已交付');
    await card.click();
    await expect(pane.locator('.answer-preview-body')).toContainText('无法预览文件');
    await click('交付时版本');
    await expect(pane.locator('.answer-preview-body')).toContainText('初稿 42 万');
    // Deletion from a second window must invalidate a still-open snapshot.
    const opening=app.waitForEvent('window',{timeout:15000});
    await win.evaluate(()=>window.cognix.desktop.action({type:'window',chatId:selected().id}));
    const peer=await opening;
    peer.on('pageerror',error=>errors.push(error.message));
    await expect(peer.locator('#messages .answer-artifact .artifact-evidence')).toHaveText('已交付',{timeout:15000});
    await peer.evaluate(()=>window.CognixPrivacy.open());
    await peer.locator('#privacyDeliveries').click({timeout:8000});
    const manager=peer.locator('.delivery-management');
    await expect(manager).toContainText(name);
    await shot('03-data-controls',peer);
    await manager.getByRole('button',{name:'删除副本',exact:true}).click();
    await manager.getByRole('button',{name:'确认删除副本',exact:true}).click();
    await expect(manager).toContainText('没有可清理的交付副本');
    await peer.keyboard.press('Escape');
    await expect(pane.locator('.delivery-tab')).toHaveCount(0);
    await expect(pane.locator('.answer-preview-body')).toContainText('无法预览文件');
    await expect(card.locator('.artifact-evidence')).toHaveText('已交付');
    assert.equal(await fs.readFile(file,'utf8'),'同名替换');
    assert.equal(await fs.readFile(dest,'utf8'),first);
    assert.deepEqual(errors,[]);
    console.log('PASS: evidence, confirmed digest, opt-in copy, 42 vs 38, save, restart, replacement, cross-window cleanup, original preserved.');
  } catch(error) {
    await shot('error').catch(()=>{});
    console.error(errors,await win?.locator('body').innerText().then(s=>s.slice(0,1500)).catch(()=>null));
    throw error;
  } finally {
    library.close();
    await app?.close();
    if (path.dirname(dir)===parent && path.basename(dir).startsWith('cognix-versions-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

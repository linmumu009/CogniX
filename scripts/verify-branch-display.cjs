'use strict';

// Real Electron, IPC, review database and DOCX extraction. The CLI boundary
// records the outgoing request without starting an agent or using an API key.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');
const {LibraryStore} = require('../desktop/library.cjs');
const {WorkspaceReviews} = require('../desktop/workspace-review.cjs');
const {ArtifactStore,TurnOutputs} = require('../desktop/artifacts.cjs');
const root = path.resolve(__dirname,'..');
const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const doc = '检查 记录-new3.docx', report = '结果.md';

async function seed(dir,profile,cwd) {
  await fs.mkdir(cwd);
  const library = new LibraryStore(path.join(profile,'library'));
  const messages = [];
  for (let n=1;n<=6;n++) {
    messages.push({id:'q'+n,parentId:messages.at(-1)?.id || null,role:'user',text:'问题'+n},
      {id:'a'+n,parentId:'q'+n,role:'assistant',harness:'codex',status:'done',text:'回答'+n});
  }
  // Both legacy excerpt limits must be gone in smart mode.
  messages[4].attachments=[{kind:'text',name:'manual.txt',text:'MANUAL_ATTACHMENT_ONLY'}];
  messages[4].files=['manual.txt'];
  messages[9].text += '甲'.repeat(1600)+'DISPLAY_ONLY'+'乙'.repeat(1600);
  messages[0].inherited = messages[1].inherited = true;
  // Older replies can omit their harness. They still belong to the source CLI.
  delete messages[3].harness;
  const finishedAt = Date.now();
  try {
    const reviews = new WorkspaceReviews(library), outputs = new TurnOutputs(cwd);
    const turn = await reviews.begin(cwd,{runId:'review-only',chatId:'source',harness:'codex'});
    await fs.mkdir(path.join(dir,'word'));
    await fs.writeFile(path.join(dir,'word/document.xml'),
      '<w:document xmlns:w="urn:word"><w:p><w:t>文档预览内容</w:t></w:p></w:document>');
    const archive = path.join(dir,'test.zip');
    execFileSync(process.platform==='win32' ? 'tar.exe':'/usr/bin/tar',
      ['-acf',archive,'-C',dir,'word/document.xml'],{windowsHide:true});
    await fs.copyFile(archive,path.join(cwd,doc));
    await fs.writeFile(path.join(cwd,report),'# ARTIFACT_ONLY');
    outputs.add(report);
    const artifacts = await new ArtifactStore(library).finish(outputs);
    await reviews.finish(turn,[doc,report],'done');
    Object.assign(messages.at(-1),artifacts,{
      text:'已复制完成，新文件为 \x60'+doc+'\x60。',reviewId:turn.id,
      model:'source-model',providerId:'original',providerName:'源供应商',sessionId:'codex-only-session',
      startedAt:finishedAt-12000,finishedAt,usage:{turn:{total:321}},
      timeline:[{id:'step',kind:'tool',title:'TOOL_ONLY',status:'done'}],
      contextNote:'已附上最近 4 轮对话文字节选',
    });
  } finally {library.close();}
  messages.push({id:'alt',parentId:'q6',role:'assistant',status:'done',text:'HIDDEN_VERSION',harness:'codex'});
  const source = {id:'source',title:'新分支 · 原任务',branchSourceTitle:'原任务',cwd,messages,headId:'a6',draft:'',updated:finishedAt,harness:'codex'};
  const write = (name,data)=>fs.writeFile(path.join(profile,name+'.json'),JSON.stringify(data));
  await write('conversations',{version:2,chats:[source],selected:source.id});
  await write('desktop-navigation',{language:'zh-CN',hotkey:'',tray:false,notifications:false});
  await write('approved-folders',[cwd]);
  return new Date(finishedAt).toISOString();
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(temp,'cognix-branch-display-'));
  const profile = path.join(dir,'profile'), cwd = path.join(dir,'验证 folder');
  const binary = process.platform==='darwin' ?
    'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';
  const errors = [];
  let app,win;
  async function launch() {
    app = await _electron.launch({executablePath:process.env.COGNIX_ELECTRON || path.join(root,'build',binary),
      args:[root,'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:path.join(dir,'cli')}});
    win=await app.firstWindow();
    win.on('pageerror',error=>{errors.push(error.message);console.error(error.message);});
    await app.evaluate(({Menu,clipboard,ipcMain})=>{
      globalThis.qa={};
      Menu.prototype.popup=function(){globalThis.qa.menu=this;};
      clipboard.writeText=text=>{globalThis.qa.copied=text;};
      ipcMain.removeHandler('run:start');
      ipcMain.handle('run:start',(_event,request)=>{
        globalThis.qa.request=request;
        return {ok:true,value:undefined};
      });
    });
    await expect(win.locator('#startup')).toBeHidden({timeout:35000});
    await win.evaluate(async()=>{
      await detect();
      for (const [id,version] of [['claude','2.1.345'],['codex','0.178.0'],['qwen','1.0.0-preview.2'],
        ['deepseek','0.3.0-rc.2'],['gemini','0.71.1'],['stepcode','0.1.8'],['zcode','0.18.0'],['antigravity','1.5.31']])
        availability.set(id,{id,version,available:true});
    });
  }

  async function switchTo(label,id) {
    await win.locator('#pickHarness').click();
    const modal=win.locator('#modal');
    await modal.locator('.provider-row').filter({hasText:label}).first().click();
    await expect(modal).not.toBeVisible();
    await expect(modal.locator('#branchHarness')).toHaveCount(0);
    await expect.poll(()=>win.evaluate(()=>selected().harness)).toBe(id);
    const preview=await win.evaluate(()=>CognixHandoffUI.automatic(selected(),selected().headId,'').exchanges);
    assert.ok(preview.length>=6);
    assert.ok(JSON.stringify(preview).includes('DISPLAY_ONLY'));
    return preview;
  }

  async function checkFiles(finishedAt) {
    const row=win.locator('#messages .message.assistant').filter({hasText:doc});
    await expect(row).toHaveCount(1);
    const link=row.locator('.turn-file-link').filter({hasText:doc});
    const change=row.locator('button.message-review-path').filter({hasText:doc});
    await row.scrollIntoViewIfNeeded();
    await expect(link).toBeVisible();
    await expect(change).toBeVisible();
    await expect(row.locator('.reply-route')).toContainText('Codex · source-model · 源供应商');
    await expect(row.locator('.reply-turn-total')).toContainText('321');
    await expect(row.locator('.reply-meta-time')).toHaveAttribute('datetime',finishedAt);
    await expect(row.locator('.run-fold-time')).toContainText('12');
    await expect(row.locator('.message-state')).toContainText('最近 4 轮');
    const toggle=row.locator('.run-fold-toggle');
    await toggle.click();
    await expect(row.locator('.run-recent')).toContainText('TOOL_ONLY');
    await toggle.click();
    await link.click();
    await expect(win.locator('#answerPreview')).toContainText('文档预览内容');
    await win.locator('#answerPreview .answer-preview-return').click();
    await expect(link).toBeFocused();
    for (const [target,filename] of [[change,doc],[link,doc],[row.locator('.answer-artifact'),report]]) {
      await app.evaluate(()=>{globalThis.qa.menu=null;globalThis.qa.copied=null;});
      await target.click({button:'right'});
      await expect.poll(()=>app.evaluate(()=>Boolean(globalThis.qa.menu))).toBe(true);
      const labels=await app.evaluate(()=>{
        const items=globalThis.qa.menu.items;
        items.find(item=>item.label==='复制路径')?.click();
        return items.map(item=>item.label);
      });
      assert.ok(labels.includes('另存为…') && labels.includes('复制路径'));
      await expect.poll(()=>app.evaluate(()=>globalThis.qa.copied)).toBe(path.join(cwd,filename));
    }
    await expect(win.locator('#messages')).toContainText('回答1');
    await expect(win.locator('#messages .message.assistant').filter({hasText:'回答2'}).locator('.reply-route')).toContainText('Codex');
    await expect(win.locator('#messages')).toContainText('DISPLAY_ONLY');
    await expect(win.locator('#messages')).not.toContainText('HIDDEN_VERSION');
    await expect(win.locator('.branch-divider').first()).toHaveText('继承自 · 原任务');
  }

  async function checkHistoryPanels() {
    const row=win.locator('#messages .message.assistant').filter({hasText:doc});
    await row.locator('.run-fold-toggle').click();
    await row.locator('.run-record').click();
    await expect(win.locator('#taskDialog')).toContainText('TOOL_ONLY');
    await win.locator('#closeTasks').click();
    await row.locator('.run-summary-trigger').click();
    await expect(win.locator('#runSummary')).toContainText('TOOL_ONLY');
    await win.locator('.run-summary-close').click();
    await row.locator('.run-fold-toggle').click();
    await row.locator('.message-review-open').click();
    const panel=win.locator('#wbPanel-review');
    await expect(panel.getByLabel('选择审阅文件')).toContainText(doc);
    await expect(panel).toContainText('来自原对话，批注只读。');
    await expect(panel.locator('.wr-note-button')).toHaveCount(0);
    await win.locator('#workbenchAdd').click();await win.locator('#wbTool-outputs').click();
    const output=win.locator('.wb-output-item').filter({hasText:report});
    await expect(output).toHaveCount(1);
    await output.click();
    await expect(win.locator('#answerPreview')).toContainText('ARTIFACT_ONLY');
    await win.locator('#answerPreview .answer-preview-head button').last().click();
    if (await win.locator('#closeWorkbench').isVisible()) await win.locator('#closeWorkbench').click();
  }

  try {
    const finishedAt=await seed(dir,profile,cwd);
    await launch();
    await win.evaluate(async()=>{
      for (const [id,protocol,model] of [['original','openai-responses','source-model'],['other','anthropic-messages','target-model']]) {
        await api.providers.save({id,name:id,protocol,apiKey:'isolated',baseUrl:'http://127.0.0.1:32123/v1',models:[{id:model}]});
      }
      await refreshProviderConnections();
      Object.assign(selected(),{providerId:'original',providerRevision:chatConnection('original').revision,model:'source-model'});
      render();
      await save(true);
    });
    await checkFiles(finishedAt);
    console.log('Source history, Word preview and file menus verified');
    const preview=await switchTo('Claude Code','claude');
    assert.deepEqual(await win.evaluate(()=>[selected().providerId,selected().model]),['api:original:anthropic-messages','source-model']);
    await expect(win.locator('.branch-divider').last()).toHaveText('已切换至 Claude Code');
    await win.locator('#previewHandoff').click();
    await expect(win.locator('#handoffPreview')).toContainText('6 轮问答');
    await expect(win.locator('#handoffPreview')).toContainText('DISPLAY_ONLY');
    await expect(win.locator('#handoffPreview')).not.toContainText('TOOL_ONLY');
    await expect(win.locator('#modalBody .handoff-items input')).not.toBeChecked();
    await win.locator('#closeModal').click();
    await win.evaluate(()=>CognixPreferences.open(null,{page:'handoff'}));
    await expect(win.locator('#pref-handoffMode')).toHaveValue('smart');
    await win.locator('#pref-handoffMode').selectOption('recent');
    await expect.poll(()=>win.evaluate(()=>CognixPreferences.current.handoffMode)).toBe('recent');
    assert.equal(await win.evaluate(()=>CognixHandoffUI.automatic(selected(),selected().headId,'').direct),4);
    await win.locator('#pref-handoffMode').selectOption('smart');
    await expect.poll(()=>win.evaluate(()=>CognixPreferences.current.handoffMode)).toBe('smart');
    await win.locator('#closeModal').click();
    await win.locator('#prompt').fill('@原任务');
    await win.locator('#mentions .mention-option').filter({hasText:'原任务'}).first().click();
    await win.locator('#handoffScope').selectOption('summary');
    await expect(win.locator('#handoffPreview')).toContainText('6 轮摘要');
    await win.locator('#handoffScope').selectOption('selected');
    await win.locator('#modalBody > .handoff-items input').nth(2).check();
    await expect(win.locator('#handoffPreview')).toContainText('问题3');
    await expect(win.locator('#handoffPreview')).not.toContainText('问题1');
    await win.locator('.handoff-group').filter({hasText:'manual.txt'}).locator('summary').click();
    await win.locator('.handoff-group').filter({hasText:'manual.txt'}).locator('input').check();
    await win.locator('#modalBody .dialog-btn.primary').click();
    await expect(win.locator('#modal')).not.toBeVisible();
    await expect(win.locator('#prompt')).toHaveValue('');
    const quoted=await win.evaluate(()=>files(selected()).map(f=>f.text));
    assert.equal(quoted[0],'MANUAL_ATTACHMENT_ONLY');
    assert.match(quoted[1],/问题3/);
    assert.doesNotMatch(quoted[1],/TOOL_ONLY|问题1|MANUAL_ATTACHMENT_ONLY/);
    await win.evaluate(()=>replaceDraftFiles(selected(),[]));
    await checkFiles(finishedAt);
    // A state refresh can replace the transcript before the asynchronous
    // <details> toggle event. Neither expanding nor collapsing may be lost.
    const activity=win.locator('#messages .message.assistant').filter({hasText:doc}).locator('.run-fold');
    const redrawOnClick=()=>activity.locator('summary').evaluate(control=>{control.click();render();});
    await redrawOnClick();
    await expect(activity.locator('.run-recent')).toBeVisible();
    await expect(activity.locator('.run-recent')).toContainText('TOOL_ONLY');
    await redrawOnClick();
    await expect(activity.locator('.run-recent')).toBeHidden();
    await win.keyboard.press(process.platform==='darwin' ? 'Meta+f' : 'Control+f');
    const finder=win.locator('#chatFindInput');
    await finder.fill('DISPLAY_ONLY');
    await expect(win.locator('#chatFindCount')).toHaveText('1 / 1');
    await expect(win.locator('#messages mark.chat-find-current')).toHaveText('DISPLAY_ONLY');
    await finder.press('Escape');
    await win.locator('#prompt').fill('继续工作');
    await win.locator('#send').click();
    await expect.poll(()=>app.evaluate(()=>Boolean(globalThis.qa.request))).toBe(true);
    const request=await app.evaluate(()=>globalThis.qa.request);
    assert.equal(request.harness,'claude');
    assert.ok(!request.forkFrom && !request.sessionId);
    assert.deepEqual(JSON.parse(request.prompt.match(/文字节选（JSON，仅供参考）：\n([^\n]*)\n/)[1]),preview);
    assert.match(request.prompt,/问题1/);
    assert.match(request.prompt,/DISPLAY_ONLY/);
    assert.equal(preview.at(-1).results.done,1);
    assert.ok(preview.at(-1).results.files.includes(report));
    assert.doesNotMatch(JSON.stringify(request),/MANUAL_ATTACHMENT_ONLY|TOOL_ONLY|ARTIFACT_ONLY|HIDDEN_VERSION|codex-only-session|review-only/);
    await win.evaluate(async runId=>{
      onEvent({type:'delta',text:'Claude 新回复',runId});
      onEvent({type:'done',runId});
      await save(true);
    },request.runId);
    await expect(win.locator('#messages')).toContainText('Claude 新回复');
    await expect(win.locator('.handoff-receipt').last()).toContainText('6 轮问答');
    await checkHistoryPanels();
    await switchTo('Codex','codex');
    await checkFiles(finishedAt);
    const id=await win.evaluate(async()=>{
      // Advancing the source after switching must not change the historical cut.
      const source=state.chats.find(chat=>chat.id==='source');
      source.messages.push({id:'later',parentId:source.headId,role:'user',text:'ONLY_IN_ORIGINAL'},
        {id:'answer',parentId:'later',role:'assistant',status:'done',harness:'codex',text:'Later reply'});
      source.headId='answer';
      await save(true);
      return selected().id;
    });
    assert.notEqual(id,'source');
    await app.close();app=null;
    await launch();
    await expect.poll(()=>win.evaluate(()=>selected().id)).toBe(id);
    await expect(win.locator('#messages')).toContainText('Claude 新回复');
    await expect(win.locator('#messages')).not.toContainText('ONLY_IN_ORIGINAL');
    await expect(win.locator('.branch-divider')).toHaveText(['继承自 · 原任务','已切换至 Claude Code','已切换至 Codex']);
    await checkFiles(finishedAt);
    await win.evaluate(()=>openChat('source'));
    await expect(win.locator('#messages')).toContainText('ONLY_IN_ORIGINAL');
    await expect(win.locator('#messages')).not.toContainText('Claude 新回复');
    await checkFiles(finishedAt);
    // Exercise the other six destinations through the same UI path.
    for (const [label,target] of [['Qwen Code','qwen'],['DeepSeek Harness','deepseek'],['Gemini CLI','gemini'],
      ['Step Code','stepcode'],['ZCode','zcode'],['Antigravity','antigravity']]) {
      await switchTo(label,target);
      await expect(win.locator('.branch-divider').last()).toHaveText('已切换至 '+label);
      await expect(win.locator('#messages .turn-file-link').filter({hasText:doc})).toBeVisible();
      await expect(win.locator('#messages button.message-review-path').filter({hasText:doc})).toBeVisible();
      await win.evaluate(()=>openChat('source'));
    }
    await win.evaluate(id=>openChat(id),id);
    // A new file at the original path must not inherit the previous grant.
    const change=win.locator('#messages button.message-review-path').filter({hasText:doc});
    await expect(change).toBeVisible();
    await fs.rename(path.join(cwd,doc),path.join(cwd,'old.docx'));
    await fs.writeFile(path.join(cwd,doc),'replacement');
    await change.click();
    await expect(win.locator('#answerPreview')).toContainText('无法预览文件');
    assert.deepEqual(errors,[]);
    await win.evaluate(async()=>{
      state.chats=state.chats.filter(c=>c.id!=='source');
      await save(true);
    });
    await app.close();app=null;
    await launch();
    await expect(win.locator('#messages')).toContainText('DISPLAY_ONLY');
    await expect(win.locator('#messages')).toContainText('问题1');
    await expect(win.locator('#messages')).not.toContainText('ONLY_IN_ORIGINAL');
    await expect(win.locator('#messages .turn-file-link')).toHaveCount(0);
    assert.deepEqual(errors,[]);
    console.log('PASS: all eight agents, verified files, preview, budgeted handoff, deletion and restart.');
  } catch (error) {
    // A broken renderer cannot respond to the quit-time draft flush. End
    // only this disposable fixture so CI reports the original failure.
    if (app) {
      await app.evaluate(({app})=>app.exit(1)).catch(()=>{});
      app=null;
    }
    throw error;
  } finally {
    await app?.close();
    if (path.dirname(dir)===temp && path.basename(dir).startsWith('cognix-branch-display-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

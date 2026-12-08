'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const testRequire = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = testRequire('playwright');
const {expect} = testRequire('playwright/test');

const legacyTitle = 'A 带附件的旧聊天';
const notesTitle = 'M 工作笔记';
const projectTitle = 'Z 分支方案';
const projectName = '验收项目';
const term = '对照点';
const shared = '跨项目线索';
const question = '提问里的对照点。';
const oldText = '这里记录跨项目线索。第二处 **对照点**，第三处 对照点。';
const newText = '已采用新方案。';

// This CLI waits until the test leaves the conversation before returning its answer.
function fixtureCli(gate) {
  if (process.argv.includes('--version')) {console.log('codex 1.0.0'); return;}
  const fs = require('node:fs');
  process.stdin.resume().on('end',async () => {
    const deadline = Date.now() + 25000;
    while (!fs.existsSync(gate)) {
      if (Date.now() >= deadline) throw new Error('验收未释放后台回复。');
      await new Promise(resolve => setTimeout(resolve,40));
    }
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'后台回复已经完成。'}}));
  });
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-history-'));
  const filename = path.join(profile,'conversations.json');
  const gate = path.join(profile,'finish-background');
  const errors = [];
  let app, win;
  const button = name => win.getByRole('button',{name,exact:true});
  const filter = () => win.locator('#historyFilter');
  const row = title => win.locator('#sessions .session-row').filter({has:win.getByRole('button',{name:title,exact:true})});
  const opener = title => row(title).locator('.session-open');
  const saved = async () => JSON.parse(await fs.readFile(filename,'utf8'));
  const snapshot = () => win.evaluate(()=>window.cognix.loadState());

  async function launch() {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    win = await app.firstWindow();
    win.on('pageerror', e=>errors.push(e.message));
    // The static HTML already contains a title while native startup is still
    // hidden. Send keyboard shortcuts only when the user could press them.
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main');
    const window = await app.browserWindow(win);
    try {await expect.poll(()=>window.evaluate(w=>w.isVisible())).toBe(true);}
    finally {await window.dispose();}
  }
  async function close() {await app.close(); app = null;}
  async function restart() {await close(); await launch();}
  async function manage(title,action) {
    await row(title).locator('.session-menu').click();
    await win.locator('#workspaceMenu').getByRole('menuitem',{name:action,exact:true}).click();
  }
  async function titles(expected) {
    const project = await win.evaluate(() => selected()?.projectId || '');
    await expect(win.locator('#sessions .session-row[data-project-id='+JSON.stringify(project)+'] .session-title')).toHaveText(expected);
  }
  async function options(label,value) {
    await button('筛选与排序').click();
    await win.getByRole('combobox',{name:label,exact:true}).selectOption({label:value});
    await button('应用').click();
  }
  async function search(text) {
    await win.keyboard.press('Control+k');
    await win.locator('#globalSearchInput').fill(text);
    return win.locator('#modal .session-search-result');
  }
  async function hit(messageId,offset,count) {
    await expect(win.locator('#chatFindCount')).toHaveText(count);
    const marker = win.locator('#message-'+messageId+' mark.chat-find-current');
    await expect(marker).toBeInViewport();
    await expect(marker).toHaveText(term);
    await expect(marker).toHaveAttribute('data-offset',String(offset));
  }

  try {
    const cli = path.join(profile,'harnesses','codex');
    await fs.mkdir(cli,{recursive:true});
    await fs.copyFile(process.execPath,path.join(cli,'..','node.exe'));
    await fs.writeFile(path.join(cli,'launch.cjs'),'('+fixtureCli.toString()+')('+JSON.stringify(gate)+');');

    // A v1 chat predates both message parent IDs and all history fields.
    await fs.writeFile(filename,JSON.stringify({version:1,selected:'legacy',chats:[
      {id:'legacy',title:legacyTitle,updated:100,sessionId:'old-cli-session',messages:[
        {id:'legacy-q',role:'user',text:shared+'来自普通对话。',files:['原稿.txt']},
        {id:'legacy-a',role:'assistant',status:'done',text:'已阅读旧稿。'},
      ]},
      {id:'notes',title:notesTitle,updated:300,messages:[{id:'notes-q',role:'user',text:'工作记录'}]},
    ]}));
    await launch();
    await expect(win.locator('#message-legacy-q')).toContainText('原稿.txt');
    await expect(win.locator('#message-legacy-a')).toContainText('已阅读旧稿。');
    await win.evaluate(async name=>window.cognix.projectsChange({type:'create',name}),projectName);
    await close();
    const migrated = await saved();
    const legacy = migrated.chats.find(c=>c.id==='legacy');
    assert.equal(legacy.messages[0].parentId,null);
    assert.equal(legacy.messages[1].parentId,'legacy-q');
    assert.equal(legacy.messages[1].sessionId,'old-cli-session');
    assert.deepEqual(legacy.messages[0].files,['原稿.txt']);

    // Seed an existing 0.4 branch without history metadata. All subsequent
    // history edits, project moves and search navigation use the window UI.
    migrated.chats.push({id:'versions',title:projectTitle,updated:200,headId:'a-new',messages:[
      {id:'version-q',parentId:null,role:'user',text:question},
      {id:'a-old',parentId:'version-q',role:'assistant',text:oldText,status:'done'},
      {id:'a-new',parentId:'version-q',role:'assistant',text:newText,status:'done'},
    ]});
    await fs.writeFile(filename,JSON.stringify(migrated));
    await launch();
    await titles([notesTitle,projectTitle,legacyTitle]);
    await manage(legacyTitle,'置顶对话');
    await titles([legacyTitle,notesTitle,projectTitle]);
    await filter().selectOption('pinned'); await titles([legacyTitle]);
    await filter().selectOption('recent');
    await options('历史排序','最早更新'); await titles([legacyTitle,projectTitle,notesTitle]);
    await options('历史排序','按标题'); await titles([legacyTitle,notesTitle,projectTitle]);
    await options('历史排序','最近更新');
    await manage(notesTitle,'标为未读');
    await filter().selectOption('unread'); await titles([notesTitle]);
    await opener(notesTitle).click();
    await expect(win.locator('#pageTitle')).toHaveText(notesTitle);
    await filter().selectOption('unread'); await titles([]);
    await filter().selectOption('recent');

    await manage(legacyTitle,'移动到分组…');
    await win.locator('#workspaceSubmenu').getByRole('menuitem',{name:'新建分组…',exact:true}).click();
    await win.getByRole('textbox',{name:'新分组名称'}).fill('要复核');
    await button('新建并移入').click();
    await manage(notesTitle,'移动到分组…'); await win.locator('#workspaceSubmenu').getByRole('menuitem',{name:'要复核',exact:true}).click();
    await options('历史分组','要复核'); await titles([legacyTitle,notesTitle]);
    await manage(notesTitle,'移动到分组…'); await win.locator('#workspaceSubmenu').getByRole('menuitem',{name:'移出分组',exact:true}).click();
    await titles([legacyTitle]);
    await options('历史分组','全部分组');
    await manage(projectTitle,'移动到项目…'); await win.locator('#modal').getByRole('button',{name:projectName,exact:true}).click();
    await expect(win.locator('#currentProjectLabel')).toHaveText(projectName);
    await titles([projectTitle]);
    await expect(win.locator('#message-a-new')).toContainText(newText);
    await manage(projectTitle,'归档对话');
    await filter().selectOption('recent'); await titles([]);
    await filter().selectOption('archived'); await titles([projectTitle]);
    await restart();

    let matches = await search(shared);
    await expect(matches).toHaveCount(2);
    const scope = win.getByRole('combobox',{name:'搜索范围'});
    await scope.selectOption('active'); await expect(matches).toHaveCount(1);
    await expect(matches).toContainText(legacyTitle);
    await scope.selectOption('archived'); await expect(matches).toHaveCount(1);
    await expect(matches).toContainText(projectTitle);
    await scope.selectOption('all'); await expect(matches).toHaveCount(2);
    const projectScope = win.getByRole('combobox',{name:'项目范围',exact:true});
    await projectScope.selectOption({label:projectName}); await expect(matches).toHaveCount(1);
    await expect(matches).toContainText('正文匹配');
    const otherVersion = matches.filter({hasText:projectTitle});
    await expect(otherVersion).toContainText(projectName);
    await expect(otherVersion).toContainText('已归档');
    await expect(otherVersion).toContainText('其他版本');
    await expect(otherVersion.locator('mark')).toHaveText(shared);
    await otherVersion.click();
    await expect(win.locator('#pageTitle')).toHaveText(projectTitle);
    await expect(win.locator('#message-a-old')).toContainText('第二处');
    await expect(win.locator('#message-a-new')).toHaveCount(0);
    await filter().selectOption('archived'); await titles([projectTitle]);

    // Verify the actual visual occurrence, including two matches in the same
    // Markdown reply. Use the narrower supported desktop window for this path.
    await win.setViewportSize({width:720,height:540});
    await win.keyboard.press('Control+f');
    await win.locator('#chatFindInput').fill(term);
    await hit('version-q',question.indexOf(term),'1 / 3');
    await button('下一处').click(); await hit('a-old',oldText.indexOf(term),'2 / 3');
    await win.locator('#chatFindInput').press('Enter'); await hit('a-old',oldText.lastIndexOf(term),'3 / 3');
    await win.locator('#chatFindInput').press('Shift+Enter'); await hit('a-old',oldText.indexOf(term),'2 / 3');
    await win.locator('#chatFindInput').press('Escape');
    await expect(win.locator('#chatFindBar')).toBeHidden();
    await expect(win.locator('mark.chat-find-current')).toHaveCount(0);

    // Select the newer reply then locate an individual occurrence in the hidden reply.
    await button('下一版本').click();
    await expect(win.locator('#message-a-new')).toBeVisible();
    await win.keyboard.press('Control+f');
    await win.locator('#chatFindInput').fill('**');
    await expect(win.locator('#message-a-old .chat-find-excerpt mark')).toHaveText('**');
    await expect(win.locator('#chatFindCount')).toHaveText('1 / 2');
    await button('下一处').click();
    await expect(win.locator('#message-a-old .chat-find-excerpt mark')).toHaveAttribute('data-offset',String(oldText.lastIndexOf('**')));
    await button('关闭聊天查找').click();
    await button('下一版本').click();
    matches = await search(term);
    await expect(matches).toHaveCount(3);
    await matches.filter({hasText:'其他版本'}).last().click();
    await hit('a-old',oldText.lastIndexOf(term),'3 / 3');
    await button('关闭聊天查找').click();
    await expect(filter()).toBeInViewport();
    await filter().selectOption('archived');
    await manage(projectTitle,'恢复对话');
    await filter().selectOption('recent'); await titles([projectTitle]);
    await restart();
    matches = await search(projectTitle); await expect(matches).toHaveCount(1);
    await expect(matches).not.toContainText('已归档');
    await expect(matches).toContainText('标题匹配'); await matches.click();
    await expect(win.locator('#message-a-old')).toBeVisible();
    const recovered = await snapshot();
    const restoredChat = recovered.chats.find(c=>c.id==='versions');
    assert.ok(!restoredChat.archived);
    assert.deepEqual(restoredChat.messages.map(m=>m.id),['version-q','a-old','a-new']);
    assert.equal(recovered.chats.find(c=>c.id==='legacy').pinned,true);
    assert.equal(recovered.chats.find(c=>c.id==='legacy').group,'要复核');

    matches = await search('词条完全不存在'); await expect(matches).toHaveCount(0);
    await win.locator('#globalSearchInput').press('Escape');
    await expect(win.locator('#modal')).toHaveJSProperty('open',false);
    // Continue the older answer from an archive, with its sibling still saved.
    await manage(projectTitle,'归档对话');
    await filter().selectOption('archived'); await opener(projectTitle).click();
    await expect(win.locator('#restoreChat')).toBeVisible();
    await expect(win.locator('#message-a-old')).toBeVisible();
    const followup = '请回复本次进展';
    await win.locator('#prompt').fill(followup);
    await button('发送消息').click();
    await expect(button('停止生成')).toBeVisible();
    await expect(win.locator('#restoreChat')).toBeHidden();
    await expect(filter()).toHaveValue('recent');
    await titles([projectTitle]);
    await win.locator('#newChat').click();
    await fs.writeFile(gate,'complete');
    await filter().selectOption('unread');
    await expect(opener(projectTitle)).toBeVisible({timeout:20000});
    await expect(row(projectTitle).locator('.session-unread')).toBeVisible();
    await expect.poll(async () => (await snapshot()).chats.find(chat=>chat.id==='versions').unread).toBe(true);
    await restart();
    await filter().selectOption('unread');
    await expect(row(projectTitle).locator('.session-unread')).toBeVisible();
    await opener(projectTitle).click();
    await expect(win.locator('.message.assistant').last()).toContainText('后台回复已经完成。');
    await filter().selectOption('unread'); await titles([]);
    await filter().selectOption('archived'); await titles([]);
    await filter().selectOption('recent'); await titles([projectTitle]);
    await restart();
    await expect(win.locator('#pageTitle')).toHaveText(projectTitle);
    await expect(win.locator('#message-a-old')).toContainText('第二处');
    const continued = (await snapshot()).chats.find(c=>c.id==='versions');
    assert.equal(continued.archived,false);
    assert.equal(continued.messages.length,5);
    assert.deepEqual(continued.messages.slice(0,3).map(m=>[m.id,m.parentId,m.text]),[
      ['version-q',null,question],['a-old','version-q',oldText],['a-new','version-q',newText],
    ]);
    const [nextQuestion,nextAnswer] = continued.messages.slice(3);
    assert.deepEqual([nextQuestion.role,nextQuestion.parentId,nextQuestion.text],['user','a-old',followup]);
    assert.deepEqual([nextAnswer.role,nextAnswer.parentId,nextAnswer.text],['assistant',nextQuestion.id,'后台回复已经完成。']);
    await button('下一版本').click();
    await expect(win.locator('#message-a-new')).toContainText(newText);
    await expect(win.locator('#message-'+nextAnswer.id)).toHaveCount(0);
    await button('上一版本').click();
    await expect(win.locator('#message-'+nextAnswer.id)).toContainText('后台回复已经完成。');

    matches = await search(legacyTitle); await matches.click();
    await expect(win.locator('#pageTitle')).toHaveText(legacyTitle);
    await filter().selectOption('recent');

    await manage(notesTitle,'重命名…');
    const renamed = 'M 整理完毕';
    await win.getByRole('textbox',{name:'对话标题'}).fill(renamed);
    await button('保存标题').click();
    await expect(opener(renamed)).toBeVisible();
    await manage(renamed,'删除对话'); await button('取消').click();
    await expect(opener(renamed)).toBeVisible();
    await manage(renamed,'删除对话'); await button('删除').click();
    await expect(opener(renamed)).toHaveCount(0);
    await restart();
    matches = await search(renamed); await expect(matches).toHaveCount(0);
    assert.deepEqual(errors,[]);
    console.log('PASS: legacy chat migration, pin/read/group/sort/filter, project move, manual archive recovery and automatic recovery by continuing an older answer, both branches after restart, cross-chat previews, three exact matches including an older Markdown reply, narrow window navigation, background unread, rename and delete.');
  } finally {
    if (app) await app.close().catch(()=>{});
    const resolved = await fs.realpath(profile);
    if (path.dirname(resolved)===temp && path.basename(resolved).startsWith('cognix-history-'))
      await fs.rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}

verify().catch(error=>{console.error(error); process.exitCode=1;});

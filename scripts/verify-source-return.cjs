'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const output = path.join(root,'build','qa-source-return');
const wait = {timeout:30000};

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-source-return-'));
  const workspace = path.join(profile,'workspace');
  const outside = path.join(profile,'outside.txt').replaceAll('\\','/');
  let app;
  try {
    await fs.mkdir(workspace);
    await fs.mkdir(output,{recursive:true});
    const source = {id:'source',title:'原始工作日志',harness:'codex',headId:'source-answer',messages:[
      {id:'source-question',role:'user',parentId:null,text:'检查工作日志。'},
      {id:'source-answer',role:'assistant',parentId:'source-question',status:'done',text:'真正的来源回答。'},
    ]};
    const question = {id:'q-old',role:'user',parentId:null,text:'请核对这轮材料。',
      files:['原项目.txt','失效会话','仅记录名称.txt'],attachments:[
        {kind:'text',format:'txt',name:'原项目.txt',text:'保存时的附件文字。'},
        {kind:'text',format:'chat',name:'失效会话',text:'保留的会话摘录。',sourceChatId:'deleted'},
      ]};
    const reply = {id:'a-old',role:'assistant',parentId:question.id,status:'done',harness:'codex',citationScheme:1,
      taskWorkspace:workspace,text:[
        '历史材料 [1]。会话引用 [2]。',
        '[既有项目文件](notes.txt#L2) · [权限测试](denied.txt) · [目录外文件](<'+outside+'>)。',
      ].join('\n\n')};
    const messages=[question,reply,
      {id:'q-source',role:'user',parentId:reply.id,text:'回到项目里的原回答。',files:['保存的回答'],attachments:[
        {kind:'text',format:'chat',name:'保存的回答',text:'保存的回答副本。',sourceChatId:source.id,
          projectContext:{projectName:'历史项目',source:{chatId:source.id,messageId:'source-answer'}}},
      ]},
      {id:'a-source',role:'assistant',parentId:'q-source',status:'done',text:'另见 [旧目录里的同名文件](notes.txt)。',taskWorkspace:path.join(profile,'old-workspace')},
    ];
    for (let i=1;i<=51;i++) messages.push({id:'filler-'+i,parentId:messages.at(-1).id,
      role:i%2 ? 'user' : 'assistant',status:'done',text:'历史记录 '+i+'。此内容用于验证分页和阅读位置。'});
    const chat={id:'review',title:'历史回跳验收',harness:'codex',headId:messages.at(-1).id,cwd:workspace,messages,draft:'这份草稿保留。'};
    await Promise.all([
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:chat.id,chats:[chat,source]})),
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({theme:'light',language:'zh-CN',motion:'reduced',
        firstConnectionConfigured:true,hotkey:'',notifications:false,tray:false,pet:false})),
      fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([workspace])),
      fs.writeFile(path.join(workspace,'notes.txt'),'Opening\nSelected line\nClosing'),
    ]);
    const exe = process.env.COGNIX_REVIEW_EXE;
    app=await _electron.launch({executablePath:exe || path.join(root,'build',process.platform==='darwin' ?
        'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000});
    const page=await app.firstWindow();
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const dock=page.locator('#workspaceDialog');
    const preview=dock.locator('#answerPreview');
    const opener = name => page.getByRole('button',{name,exact:true});
    const button = name => dock.getByRole('button',{name,exact:true});
    await expect(page.locator('#startup')).toBeHidden(wait);
    await expect(page.locator('#message-a-old')).toHaveCount(0);
    await page.locator('[data-direction=older]').click();
    await expect(page.locator('#message-a-old')).toBeVisible();

    async function size(width,height) {
      const native=await app.browserWindow(page);
      try {await native.evaluate((win,size)=>win.setContentSize(...size),[width,height]);}
      finally {await native.dispose();}
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    }
    async function shot(name) {
      const native=await app.browserWindow(page);
      try {
        await native.evaluate(async (win,file)=>{
          const image=await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
          if (image.isEmpty()) throw new Error('Empty renderer screenshot');
          await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
        },path.join(output,name+'.png'));
      } finally {await native.dispose();}
    }
    async function show(control) {
      const offset=await control.evaluate(el=>{
        el.scrollIntoView({block:'center'});el.focus({preventScroll:true});
        return el.getBoundingClientRect().top-document.getElementById('thread').getBoundingClientRect().top;
      });
      await page.keyboard.press('Enter');
      await expect(dock).toBeVisible();
      return offset;
    }
    async function back(control,offset) {
      await button('返回原消息').press('Enter');
      await expect(dock).toBeHidden();
      await expect(control).toBeFocused();
      const result=await control.evaluate(el=>el.getBoundingClientRect().top-document.getElementById('thread').getBoundingClientRect().top);
      assert.ok(Math.abs(result-offset)<=3,`Reader offset drifted from ${offset} to ${result}`);
    }

    await size(1360,900);
    const citation = opener('来源 1 · 原项目.txt');
    let offset=await show(citation);
    await expect(preview).toContainText('保存时的附件文字。');
    await expect(page.locator('#canvas')).toHaveAttribute('data-preview-mode','split');
    await page.evaluate(() => render());
    await shot('01-history-citation');
    await back(citation,offset);

    const file=opener('既有项目文件');
    offset=await show(file);
    await expect(dock.locator('.wb-code-line[aria-current=location]')).toHaveAttribute('data-line','2');
    await expect(dock.locator('.wb-code')).toContainText('Selected line');
    await back(file,offset);
    await fs.rename(path.join(workspace,'notes.txt'),path.join(workspace,'renamed.txt'));
    offset=await show(file);
    await expect(dock.locator('.wb-file-tab[aria-selected=true]')).toHaveText('notes.txt');
    await expect(dock.locator('[role=status]').filter({hasText:'可能已移动或删除'})).toBeVisible();
    await expect(button('在编辑器打开')).toHaveCount(0);
    await shot('02-file-moved');
    await back(file,offset);

    const inaccessible=opener('目录外文件');
    offset=await show(inaccessible);
    await expect(preview).toContainText('此文件不在当前工作目录内');
    await expect(button('在编辑器打开')).toHaveCount(0);
    await back(inaccessible,offset);
    const oldRoot=opener('旧目录里的同名文件');
    offset=await show(oldRoot);
    await expect(preview).toContainText('此前的工作目录');
    await back(oldRoot,offset);

    await app.evaluate(({ipcMain})=>{
      const channel='workbench:files', original=ipcMain._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel,(event,...args)=>{
        if (args.some(arg=>arg?.type==='preview' && arg.path==='denied.txt')) throw new Error('EACCES: fixture denied');
        return original(event,...args);
      });
    });
    const denied=opener('权限测试');
    offset=await show(denied);
    await expect(dock.locator('[role=status]').filter({hasText:'检查读取权限'})).toBeVisible();
    await shot('03-file-access-denied');
    await back(denied,offset);

    const oldName=opener('仅记录名称.txt · 仅保存文件名');
    offset=await show(oldName);
    await expect(preview).toContainText('这条旧消息仅保存了文件名。');
    await back(oldName,offset);
    await size(760,680);
    const missing=opener('来源 2 · 失效会话');
    offset=await show(missing);
    await expect(page.locator('#canvas')).toHaveAttribute('data-preview-mode','compact');
    await expect(preview).toContainText('保留的会话摘录。');
    await button('查看来源聊天').press('Enter');
    await expect(preview.locator('.answer-preview-status')).toContainText('原消息已移除');
    await shot('04-missing-source-narrow');
    await back(missing,offset);

    const original = opener('保存的回答 · 线程引用');
    offset=await show(original);
    await expect(preview).toContainText('保存的回答副本。');
    await button('查看来源回答').press('Enter');
    await expect(page.locator('#message-source-answer')).toBeFocused();
    await page.keyboard.press('Alt+ArrowLeft');
    await expect(original).toBeVisible();
    const after=await original.evaluate(el=>el.getBoundingClientRect().top-document.getElementById('thread').getBoundingClientRect().top);
    assert.ok(Math.abs(after-offset)<=3,'Returning from the source chat lost the original reading position');
    await expect(page.locator('#prompt')).toHaveValue('这份草稿保留。');
    // Protecting a chat invalidates this window's old renderer, including its IPC promise.
    await page.evaluate(() => {void window.cognix.vault.lock({chatId:'source',password:'isolated-source-test-57'});});
    await page.waitForFunction(() => window.CognixVault?.has('source'),undefined,wait);
    if (!await original.isVisible()) await page.locator('[data-direction=older]').click();
    offset=await show(original);
    await button('查看来源回答').press('Enter');
    await expect(preview.locator('.answer-preview-status')).toContainText('来源聊天已锁定');
    await expect(button('查看来源回答')).toBeFocused();
    await expect(page.locator('#vaultDialog')).toBeHidden();
    await shot('05-locked-source');
    await back(original,offset);
    assert.deepEqual(errors,[]);
    console.log('PASS: paged history, exact focus/offset, native file and line, moved file, scope and permission errors, name-only, missing and locked sources, source answer and history back.');
  } finally {
    await app?.close();
    const target=await fs.realpath(profile);
    if (path.dirname(target)===temp && path.basename(target).startsWith('cognix-source-return-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

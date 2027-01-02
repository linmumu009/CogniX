'use strict';

// Real window and local project. Stub the available routes, dispatch and stop
// callbacks so this exercises UI interactions without a CLI or credentials.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {LibraryStore} = require('../desktop/library.cjs');
const {ProjectStore} = require('../desktop/projects.cjs');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const binary = process.platform==='darwin' ?
  'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';

async function seed(profile) {
  const library = new LibraryStore(path.join(profile,'library'));
  let project;
  try {
    const projects = new ProjectStore(library,{approvedDirectories:new Set()});
    project = (await projects.change({type:'create',name:'线程协作'})).projects[0];
  } finally {library.close();}
  const base = {projectId:project.id,cwd:'',draft:'',updated:Date.now(),harness:'qwen',scene:'work',model:'qwen4-max'};
  const user = (id,text,parentId=null) => ({role:'user',id,text,parentId});
  const answer = (id,parentId,text) => ({role:'assistant',id,parentId,text,status:'done',harness:'qwen',
    model:'qwen4-max',startedAt:base.updated-3000,finishedAt:base.updated,timeline:[]});
  const linked = {chatId:'child',replyId:'child-answer'};
  const chats = [
    {...base,id:'parent',draft:'保留原草稿',title:'新建线程询问身份',headId:'source-answer',messages:[
      user('source-question','在这个项目下新建一个线程，问问它是谁。'),
      {...answer('source-answer','source-question','对方回复说它是千问，可以协助编程。'),threadLinks:[linked],
        subagents:[{id:'341511',status:'done'},{id:'112329',status:'done'}]},
    ]},
    {...base,id:'child',title:'通义千问身份介绍',headId:'child-later',messages:[
      {...user('child-question','你是谁？'),threadSource:{chatId:'parent',replyId:'source-answer'}},
      answer('child-answer','child-question','我是千问，可以帮你编写代码。👋\nqa@example.test · api_key=fixture_only\n'+
        '我可以阅读项目中的源文件，解释程序的运行方式，或协助定位报错。你可以直接向我提问，也可以打开这条对话，继续补充需求。'+
        '如果需要修改项目，请先说明目标、不能改变的行为以及你希望如何验证结果。这样我可以先了解现有功能，再把工作拆成能单独检查的步骤。'+
        '涉及多处文件时，我会先说明可能受影响的区域，并在改动后逐项核对。完成后，我会列出具体改动、测试结果，以及尚未在实际设备上验证的部分。'+
        '如果只是咨询代码，也可以要求我只读分析。请不要分享账号密码、访问令牌或其他敏感信息。'),
      user('child-next','另一个问题','child-answer'),answer('child-later','child-next','另一轮的回答'),
    ]},
    {...base,id:'aside',title:'旁聊讨论',projectId:null,headId:'side-answer',sideChat:{chatId:'parent',replyId:'source-answer'},
      messages:[user('side-question','旁聊问题'),answer('side-answer','side-question','旁聊回答')]},
  ];
  const write = (name,data) => fs.writeFile(path.join(profile,name+'.json'),JSON.stringify(data));
  await write('conversations',{version:2,chats,selected:'parent'});
  await write('desktop-navigation',{language:'zh-CN',firstConnectionConfigured:true,hotkey:'',tray:false,notifications:false,theme:'light'});
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir()), profile = await fs.mkdtemp(path.join(temp,'cognix-threads-ui-'));
  let app,win,view;
  const errors = [];
  const locator = selector => win.locator(selector);
  const panel = '#wbPanel-threads';
  const wide = process.platform==='darwin' ? 1180 : 1390;
  const resize = async width => {
    await view.evaluate((w,n)=>{w.setMinimumSize(360,340);w.setContentSize(n,850);},width);
    await expect.poll(()=>win.evaluate(()=>window.innerWidth)).toBe(width);
  };
  async function shot(name) {
    if (!process.env.COGNIX_TASK_SCREENSHOTS) return;
    const dir = process.env.COGNIX_TASK_SCREENSHOTS;
    await fs.mkdir(dir,{recursive:true});
    await win.screenshot({path:path.join(dir,'thread-'+name+'.png')});
  }
  async function fit() {
    const tooWide = await win.evaluate(() => [...document.querySelectorAll(
      '.workbench-tabs,.workbench-tabs button,#wbPanel-threads,.thread-item,.thread-visit,.thread-receipt,.thread-form'
    )].filter(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1).map(el=>el.id || el.className));
    assert.deepEqual(tooWide,[]);
  }
  try {
    await seed(profile);
    app=await _electron.launch({executablePath:process.env.COGNIX_ELECTRON || path.join(root,'build',binary),
      args:[root,'--user-data-dir='+profile,'--force-device-scale-factor=1'],
      env:{...process.env,CODEX_HOME:path.join(profile,'cli')}});
    win=await app.firstWindow();
    win.on('pageerror',error=>errors.push(error.message));
    view=await app.browserWindow(win);
    await expect(locator('#startup')).toBeHidden({timeout:45000});
    await resize(wide);
    await win.evaluate(() => {
      window.threadCalls=[];
      window.qwenRoute='initial';
      availability.set('qwen',{available:true,id:'qwen'});
      window.CognixProjectThreads={...window.CognixProjectThreads,
        choices:()=>[{id:'qwen',name:'Qwen Code',model:'qwen4-max',snapshot:window.qwenRoute},
          {id:'codex',name:'Codex',model:'default'},{id:'gemini',name:'Gemini CLI',disabled:true}],
        submit:async (chat,options)=>{window.threadCalls.push([chat.id,options]);return true;}};
      render();
    });
    const prompt=locator('#prompt');
    await prompt.focus();
    await win.evaluate(()=>CognixProjectThreadUI.open({automatic:true}));
    await expect(locator(panel)).toBeVisible();
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue('保留原草稿');
    await expect(locator('#workbenchPath')).toHaveText('线程协作');
    await expect(locator('#workbenchTitle')).toHaveText('项目线程');
    await expect(locator(panel+' h3')).toHaveText(['关联对话','旁聊','子智能体']);
    await locator('#wbTabSummary').click();
    const summary=locator('#wbPanel-summary');
    await summary.getByRole('button',{name:'旁聊讨论'}).click();
    await expect(locator('.wb-related:visible')).toContainText('旁聊回答');
    await expect(prompt).toHaveValue('保留原草稿');
    await locator('#workspaceDialog [role=tab][aria-selected=true]').press('Delete');
    await locator('#wbTabSummary').click();
    await summary.locator('[data-thread-control="run-source-answer"]').click();
    await expect(locator('.wb-related:visible .thread-visit')).toHaveCount(2);
    await expect(locator('.wb-related:visible')).toContainText('2 完成');
    await locator('#workspaceDialog [role=tab][aria-selected=true]').press('Delete');
    await locator('#wbTabThreads').click();
    await expect(locator(panel+' .thread-item')).toHaveCount(1);
    await expect(locator(panel+' .thread-item')).toContainText('通义千问身份介绍');
    await expect(locator(panel)).toContainText('旁聊讨论');
    await expect(locator(panel)).toContainText('2 完成');
    await expect(locator('.thread-receipt')).toContainText('你是谁？');
    await expect(locator('.thread-receipt')).not.toContainText('另一个问题');
    await fit();await shot('wide');
    await win.evaluate(()=>{
      Object.assign(selected().messages[1],{providerId:'rates-fixture',providerName:'测试网关',
        usage:{turn:{total:300,input:200,output:100,cacheRead:80,cacheWrite:10},session:{total:9000}}});
      CognixProjectThreadUI.sync();
    });
    const usage=locator('.thread-usage');
    await expect(usage.locator('summary')).toContainText('300 token · 1 次未上报');
    await usage.locator('summary').press('Enter');
    await expect(usage).toContainText('缓存读取 80');
    await expect(usage).not.toContainText('9,000');
    await fit();await shot('task-usage');
    await usage.getByRole('button',{name:'按 API 单价试算费用'}).click();
    await locator('.thread-rates input[type=text]').nth(0).fill('2');
    await locator('.thread-rates input[type=text]').nth(1).fill('3');
    await expect(locator('.thread-estimate-total')).toContainText('1/2 次 · CNY 0.0007');
    await locator('.thread-rate-toggle input').check();
    await expect(locator('.thread-estimate-total')).toContainText('暂无可计算');
    await locator('.thread-rates input[type=text]').nth(2).fill('1');
    await locator('.thread-rates input[type=text]').nth(3).fill('4');
    await expect(locator('.thread-estimate-total')).toContainText('1/2 次 · CNY 0.00064');
    await shot('task-rate');
    await win.keyboard.press('Escape');
    await expect(locator('#modal')).toBeHidden();
    await usage.locator('summary').press('Enter');
    await win.evaluate(()=>{
      for (const key of ['providerId','providerName','usage']) delete selected().messages[1][key];
      CognixProjectThreadUI.sync();
    });
    const preview=locator('.thread-preview');
    await expect(preview.locator('p')).toBeHidden();
    await preview.locator('summary').press('Enter');
    await expect(preview.locator('p')).toBeVisible();
    await expect(preview).toContainText('我是千问');
    await expect(preview).not.toContainText('另一轮的回答');
    await expect(preview).not.toContainText('fixture_only');
    const excerpt=await preview.locator('p').textContent();
    assert.equal([...excerpt].length,240);
    assert.ok(excerpt.endsWith('…') && excerpt.isWellFormed());
    await win.evaluate(()=>{
      document.documentElement.dataset.streamerMode='true';
      selected().messages[1].threadWaitTimedOut=true;
      CognixProjectThreadUI.sync();
    });
    await expect(preview.locator('summary')).toBeFocused();
    await expect(preview.locator('p')).toBeVisible();
    await expect(locator('.thread-receipt :is(.thread-timeout,.thread-wait-note)')).toHaveCount(0);
    await expect(locator('.thread-receipt .thread-status')).toHaveText('已完成');
    await expect.poll(()=>win.evaluate(()=>[...(CSS.highlights.get('cx-private') || [])].some(range=>
      range.startContainer.parentElement?.matches('.thread-preview p') && range.toString()==='qa@example.test'))).toBe(true);
    await fit();await shot('preview');
    await win.evaluate(()=>{
      document.documentElement.dataset.streamerMode='false';
      delete selected().messages[1].threadWaitTimedOut;
      CognixProjectThreadUI.sync();
    });
    await preview.locator('summary').press('Enter');
    const activeBranch=await win.evaluate(()=>{
      const child=state.chats.find(c=>c.id==='child'), head=child.headId;
      child.messages.push({...child.messages[1],id:'other-reply',status:'pending',pendingRunId:'other-run'});
      child.headId='other-reply';
      document.querySelector('.thread-receipt .thread-visit').click();
      const result=[selected().id,child.headId,activeIn(child.id)?.id];
      child.messages.pop();
      child.headId=head;
      notice('');
      return result;
    });
    assert.deepEqual(activeBranch,['parent','other-reply','other-run']);
    // A parallel request may have four identical prompts. Keep the numbering,
    // answer and navigation target paired even before titles are generated.
    const batch=await win.evaluate(()=>{
      const source=selected(), msg=source.messages[1], original=msg.threadLinks;
      const child=state.chats.find(c=>c.id==='child'), size=state.chats.length;
      try {
        msg.threadLinks=[1,2,3,4].map(n=>{
          const chatId='batch'+n, replyId='result'+n;
          const question={...child.messages[0],id:'question'+n};
          const reply={...child.messages[1],id:replyId,parentId:question.id,text:'reply'+n};
          state.chats.push({...child,id:chatId,messages:[question,reply],headId:replyId});
          return {chatId,replyId};
        });
        const row=document.createElement('article');
        CognixProjectThreadUI.renderReply(row,source,msg);
        return [...row.querySelectorAll('.thread-result')].map(box=>[box.querySelector('.thread-title').textContent,
          box.querySelector('.thread-preview p').textContent,box.querySelector('.thread-full').dataset.threadControl]);
      } finally {
        state.chats.length=size;
        msg.threadLinks=original;
      }
    });
    assert.deepEqual(batch,[1,2,3,4].map(n=>[n+' · 你是谁？','reply'+n,'full-result'+n]));
    await locator(panel+' .thread-agent-count').click();
    await expect(locator('#taskDialog .task-agent')).toHaveCount(2);
    await locator('#closeTasks').click();

    await locator(panel+' .thread-new').click();
    await expect(locator('#threadPrompt')).toBeFocused();
    await expect(locator('#threadRoute option[value=gemini]')).toBeDisabled();
    await locator('#threadRoute').selectOption('codex');
    await locator('#threadCount').selectOption('2');
    await expect(locator('#threadSendHelp')).toContainText('原对话的智能体会汇总');
    await locator('#threadPrompt').fill('  /compact');
    await expect(locator('.thread-form button[type=submit]')).toBeDisabled();
    await locator('#threadPrompt').fill('x'.repeat(32001));
    await expect(locator('.thread-form button[type=submit]')).toBeDisabled();
    await locator('#threadPrompt').fill('按原样转发 <literal> & 文字');
    await expect(locator('.thread-form button[type=submit]')).toBeEnabled();
    await win.evaluate(()=>{
      const submit = CognixProjectThreads.submit;
      CognixProjectThreads.submit = async (_chat,_options,onError) => {
        CognixProjectThreads.submit=submit;
        onError('无法保留当前权限限制');
        return false;
      };
    });
    await locator('.thread-form button[type=submit]').click();
    await expect(locator('#threadSendHelp.thread-warning')).toHaveText('无法保留当前权限限制');
    await expect(locator('#threadPrompt')).toHaveValue('按原样转发 <literal> & 文字');
    await locator('#threadPrompt').dispatchEvent('input');
    await expect(locator('#threadSendHelp')).toContainText('原对话的智能体会汇总');
    const createButton = locator('.thread-form button[type=submit]');
    await locator('#threadPrompt').hover();
    const foreground = await createButton.evaluate(btn=>{
      const sample=document.createElement('span');
      sample.style.color='var(--action-fg)';
      btn.append(sample);
      const color=getComputedStyle(sample).color;
      sample.remove();
      return color;
    });
    await expect(createButton).toHaveCSS('color',foreground);
    await createButton.hover();
    await expect(createButton).toHaveCSS('color',foreground);
    await fit();await shot('create');
    await locator('#threadPrompt').press(process.platform==='darwin' ? 'Meta+Enter' : 'Control+Enter');
    await expect(locator('#modal')).toBeHidden();
    await expect(prompt).toHaveValue('保留原草稿');
    assert.deepEqual(await win.evaluate(()=>JSON.parse(JSON.stringify(window.threadCalls))),[
      ['parent',{prompt:'按原样转发 <literal> & 文字',harness:'codex',count:2,placement:'copy'}],
    ]);
    await win.evaluate(()=>CognixProjectThreadUI.compose(selected(),undefined,{count:8,prompt:'等待明确选择'}));
    await expect(locator('#threadCount')).toHaveValue('');
    await expect(locator('.thread-form button[type=submit]')).toBeDisabled();
    await locator('#threadCount').selectOption('1');
    await expect(locator('.thread-form button[type=submit]')).toBeEnabled();
    // Simulate incoming changes during confirmation, including a different
    // connection with an identical display name, and a replaced source object.
    async function rejectChange(change,restore) {
      await win.evaluate(change);
      await locator('.thread-form button[type=submit]').click();
      await expect(locator('#threadSendHelp')).toContainText('消息尚未发送');
      await expect(locator('.thread-form button[type=submit]')).toBeDisabled();
      assert.equal(await win.evaluate(()=>window.threadCalls.length),1);
      await win.evaluate(restore);
      await locator('.thread-form button').filter({hasText:'重新确认'}).click();
      await expect(locator('#threadPrompt')).toHaveValue('等待明确选择');
      await expect(locator('.thread-form button[type=submit]')).toBeEnabled();
    }
    await rejectChange(()=>{window.qwenRoute='changed';},()=>{window.qwenRoute='initial';});
    await rejectChange(()=>{
      const index=state.chats.indexOf(selected());
      state.chats[index]={...selected(),headId:'source-question'};
    },()=>{selected().headId='source-answer';});
    await rejectChange(()=>{selected().model='changed-model';},()=>{selected().model='qwen4-max';});
    await rejectChange(()=>{window.originalProject=selected().projectId;selected().projectId=null;},
      ()=>{selected().projectId=window.originalProject;});
    await win.evaluate(()=>{selected().cwd='changed-while-choosing-files';});
    await locator('.thread-form button[type=submit]').click();
    await locator('.thread-form button').filter({hasText:'重新确认'}).click();
    await expect(locator('#threadSendHelp')).toContainText('请重新打开');
    await expect(locator('.thread-form button[type=submit]')).toBeDisabled();
    await expect(locator('#threadPrompt')).toHaveValue('等待明确选择');
    assert.equal(await win.evaluate(()=>window.threadCalls.length),1);
    await win.evaluate(()=>{selected().cwd='';});
    await win.keyboard.press('Escape');

    await win.evaluate(()=>{
      const child=state.chats.find(c=>c.id==='child');
      child.messages.find(m=>m.id===child.headId).status='cancelled';
      CognixProjectThreads.intercept(selected(),'追问刚才的线程：接着完成。');
    });
    await expect(locator('#threadSendHelp.thread-warning')).toContainText('之前的问题不会自动重发');
    await expect(locator('#threadPrompt')).toHaveValue('接着完成。');
    await win.keyboard.press('Escape');
    assert.equal(await win.evaluate(()=>window.threadCalls.length),1);
    await expect(prompt).toHaveValue('保留原草稿');
    await win.evaluate(()=>{
      const child=state.chats.find(c=>c.id==='child');
      child.messages.find(m=>m.id===child.headId).status='done';
      connectionCatalog.providers.push({id:'qa-provider',name:'本地模拟供应商'});
      state.chats.find(c=>c.id==='child').providerId='qa-provider';
    });
    await locator(panel+' [data-thread-control="follow-child-answer"]').click();
    await expect(locator('#threadRoute')).toHaveValue('child');
    await expect(locator('#threadSendHelp')).toContainText('原对话的智能体会收到本次问题和回答');
    await expect(locator('#threadCount')).toHaveCount(0);
    await expect(locator('#threadSendHelp')).toContainText('Qwen Code · 本地模拟供应商 · qwen4-max');
    await locator('#threadPrompt').fill('等待明确选择');
    await rejectChange(()=>{state.chats.find(c=>c.id==='child').messages.find(m=>m.id==='child-later').status='error';},
      ()=>{state.chats.find(c=>c.id==='child').messages.find(m=>m.id==='child-later').status='done';});
    await rejectChange(()=>{state.chats.find(c=>c.id==='child').headId='child-answer';},
      ()=>{state.chats.find(c=>c.id==='child').headId='child-later';});
    await locator('#threadPrompt').fill('保持对话上下文吗？');
    await locator('.thread-form button[type=submit]').click();
    await expect.poll(()=>win.evaluate(()=>window.threadCalls[1]?.[1]?.targetChatId)).toBe('child');
    await expect(locator('.thread-form')).toBeHidden();
    // The receipt describes the original turn, even if the linked chat has
    // switched to another connection with the same name and model ID.
    await win.evaluate(()=>{
      const answer=state.chats.find(c=>c.id==='child').messages[1];
      connectionCatalog.providers.push({id:'qa-original',name:'本地模拟供应商'});
      Object.assign(answer,{providerId:'qa-original',providerName:'本地模拟供应商'});
      CognixProjectThreadUI.sync();
    });
    await expect(locator('.thread-receipt .thread-route')).toContainText('本地模拟供应商 · qa-original / qwen4-max');
    await expect(locator('.thread-receipt .thread-route')).not.toContainText('qa-provider');
    await win.evaluate(()=>{
      const child=state.chats.find(c=>c.id==='child');
      delete child.providerId;
      delete child.messages[1].providerId;
      delete child.messages[1].providerName;
      connectionCatalog.providers=connectionCatalog.providers.filter(c=>!['qa-provider','qa-original'].includes(c.id));
      CognixProjectThreadUI.sync();
    });
    const project=locator('.history-project-current');
    await project.press('ArrowLeft');
    await expect(project).toHaveAttribute('aria-expanded','false');
    await preview.locator('summary').click();
    await preview.locator('.thread-full').click();
    await expect.poll(()=>win.evaluate(()=>selected().id)).toBe('child');
    await expect(locator('#message-child-answer')).toBeFocused();
    await expect(project).toHaveAttribute('aria-expanded','false');
    await expect(locator('#sideChatSource')).toContainText('返回原对话');
    await locator('#historySettings').click();
    await locator('#historyFilter').selectOption('pinned');
    await locator('#modal .history-form button[type=submit]').click();
    await expect(locator('#historyRangeFilter')).toBeVisible();
    await locator('#sideChatSource button').click();
    await expect.poll(()=>win.evaluate(()=>selected().id)).toBe('parent');
    await expect(locator('#message-source-answer')).toBeFocused();
    await expect(locator('#historyRangeFilter')).toBeVisible();
    await locator('.thread-receipt .thread-visit').click();
    await expect(locator('#message-child-answer')).toBeFocused();
    await expect(locator('#historyRangeFilter')).toBeVisible();
    await win.evaluate(()=>CognixProjectThreadUI.open());
    await expect(locator(panel+' h3')).toHaveText(['来源对话','关联对话','旁聊','子智能体']);
    await locator(panel+' [data-thread-control=visit-parent]').click();
    await expect(locator('#message-source-answer')).toBeFocused();
    await locator('#historyRangeFilter').click();
    await expect(project).toHaveAttribute('aria-expanded','false');
    await expect(prompt).toHaveValue('保留原草稿');
    await locator('#newChatPresets').click();
    await locator('#newChatPreset-thread').click();
    await expect(locator('#threadPrompt')).toBeFocused();
    await win.keyboard.press('Escape');

    await project.hover();
    await locator('.project-history-new').click();
    await expect.poll(()=>win.evaluate(()=>selected()?.messages.length)).toBe(0);
    const blank=await win.evaluate(()=>({id:selected().id,size:selected().messages.length}));
    assert.equal(blank.size,0);
    await expect(locator('#projectThreadShortcut')).toHaveText('新建线程');
    await shot('blank');
    await locator('#projectThreadShortcut').click();
    await locator('#threadPrompt').fill('这是新项目对话的第一条提问。');
    await locator('.thread-form button[type=submit]').click();
    await expect.poll(()=>win.evaluate(()=>window.threadCalls[2]?.[0])).toBe(blank.id);
    await expect(locator('.thread-form')).toBeHidden();
    assert.equal(await win.evaluate(()=>window.threadCalls.length),3);
    await prompt.fill('/thread');
    await locator('#mentions [role=option]').filter({hasText:'/thread ·'}).click();
    await expect(locator('#threadPrompt')).toBeFocused();
    await win.keyboard.press('Escape');
    await win.evaluate(()=>CognixNavigation.openConversation('parent'));

    // Returning to a conversation restores its open panel. Start the automatic
    // narrow-window check from an explicitly collapsed panel.
    await expect(locator(panel)).toBeVisible();
    await locator('#closeWorkbench').click();
    await resize(480);
    await win.evaluate(()=>CognixProjectThreadUI.open({automatic:true}));
    await expect(locator('#workspaceDialog')).toBeHidden();
    await win.evaluate(()=>CognixProjectThreadUI.open());
    await expect(locator('#canvas')).toHaveAttribute('data-preview-mode','compact');
    await expect(locator('#wbTabThreads')).toBeFocused();
    await fit();await shot('narrow');
    // Use the same persisted preference as Settings. Saving the divider width
    // also broadcasts preferences and must not reset the language under test.
    await win.evaluate(async()=>{
      CognixPreferences.apply(await api.desktop.update({language:'en'}));
      CognixProjectThreadUI.sync();
    });
    await expect(locator('#wbTabThreads')).toHaveText('Threads');
    await expect(locator('#workbenchTitle')).toHaveText('Project threads');
    await expect(locator(panel+' h3')).toHaveText(['Linked chats','Side chats','Subagents']);
    await fit();
    await locator('#wbTabThreads').press('Escape');
    await expect(locator('#workspaceDialog')).toBeHidden();
    await resize(wide);
    await win.evaluate(()=>CognixProjectThreadUI.open());
    await fit();await shot('english');
    await locator('#previewDivider').press('Home');
    await expect(locator('#previewDivider')).toHaveAttribute('aria-valuenow','300');
    await win.evaluate(async()=>{
      // A scoped fake run. No launch/cancel request ever reaches the host.
      CognixPreferences.apply(await api.desktop.update({theme:'dark',menuDensity:'comfortable'}));
      window.threadStops=[];
      window.stopTurn=(run,reply)=>window.threadStops.push([run,reply]);
      const target=state.chats.find(c=>c.id==='child').messages[1];
      Object.assign(target,{status:'pending',pendingRunId:'qa-run',
        timeline:[{kind:'approval',status:'waiting',id:'qa-step',title:'Review this change'}]});
      Object.assign(selected().messages[1],{status:'pending',pendingRunId:'qa-parent'});
      CognixProjectThreadUI.sync();
    });
    const control=action=>locator(panel+' [data-thread-control="'+action+'-child-answer"]');
    await expect(control('stop')).toBeVisible();
    await expect(control('follow')).toHaveCount(0);
    await expect(locator(panel+' .thread-new')).toBeDisabled();
    await expect(locator('#projectThreadShortcut')).toHaveText('View threads');
    await expect(control('open')).toContainText('Approval needed');
    await fit();await shot('approval');
    await control('request').click();
    await expect(locator('#taskDialog')).toContainText('Review this change');
    await locator('#closeTasks').click();
    await control('stop').focus();
    await win.evaluate(()=>{
      state.chats.find(c=>c.id==='child').messages[1].timeline[0].kind='question';
      CognixProjectThreadUI.sync();
    });
    await expect(control('open')).toContainText('Input needed');
    await expect(control('stop')).toBeFocused();
    await control('stop').press('Enter');
    await win.evaluate(()=>{
      // A stale stop button must never affect a later run.
      state.chats.find(c=>c.id==='child').messages[1].pendingRunId='new-run';
      document.querySelector('#wbPanel-threads [data-thread-control="stop-child-answer"]').click();
    });
    assert.deepEqual(await win.evaluate(()=>window.threadStops),[['qa-run','child-answer']]);
    await win.evaluate(()=>{
      notice('');
      for (const chat of state.chats.filter(c=>['parent','child'].includes(c.id))) {
        const reply=chat.messages[1];
        delete reply.pendingRunId;
        Object.assign(reply,{timeline:[],status:'done'});
      }
      document.documentElement.dataset.menuDensity='compact';
      CognixProjectThreadUI.sync();
    });
    await expect(control('follow')).toBeEnabled();
    await expect(locator(panel+' .thread-new')).toBeEnabled();
    await fit();
    await win.evaluate(()=>{
      state.chats.find(c=>c.id==='child').messages[1].status='unexpected';
      CognixProjectThreadUI.sync();
    });
    await expect(control('open')).toContainText('Unknown status');
    await expect(preview).toHaveCount(0);
    await win.evaluate(()=>{
      const child=state.chats.find(c=>c.id==='child');
      child.messages[1].status='done';
      child.sealed=true;
      CognixProjectThreadUI.sync();
    });
    await expect(locator(panel)).not.toContainText('通义千问身份介绍');
    await expect(locator('.thread-receipt')).not.toContainText('你是谁？');
    await expect(preview).toHaveCount(0);
    await expect(locator(panel+' .thread-item .thread-visit')).toBeDisabled();
    assert.deepEqual(errors,[]);
    console.log('PASS project threads, blank projects, sidebar filters, exact turns, masked previews, busy branches, focus, draft isolation, routes, stale confirmations, follow-up, approvals, targeted stop, language and sizing.');
  } catch (error) {
    console.error(errors);
    if (win) {
      await shot('failure').catch(()=>{});
      console.error('Thread UI at failure',await win.evaluate(()=>({
        help:document.querySelector('#threadSendHelp')?.textContent,
        choices:document.querySelectorAll('.thread-form input:checked').length,
        calls:window.threadCalls?.length,
        selected:typeof selected==='function' && selected()?.id,
      })).catch(()=>null));
    }
    throw error;
  } finally {
    await view?.dispose();
    await app?.close();
    if (path.dirname(profile)===temp && path.basename(profile).startsWith('cognix-threads-ui-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:6});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

'use strict';
const {revealSidebarActions} = require('./sidebar-actions-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const wait = {timeout:30000};
const visual = process.argv.includes('--visual');
const previewDir = path.resolve(process.env.COGNIX_TASK_SCREENSHOTS || path.join(root,'build','visual-v12'));

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-task-runs-'));
  const gateway = await taskProvider({gateChild:true});
  const exe = process.env.COGNIX_REVIEW_EXE;
  const codexHome = path.join(profile,'cli-home');
  const qwenRoot = path.resolve(process.env.COGNIX_VERIFY_QWEN_DIR || path.join(root,'build/provider-test-harnesses'),'qwen');
  const names = {ALLOW:'并行运行 A',DENY:'并行运行 B',ASK:'工具追问',SUB:'上游子任务',WAIT:'一次性 CLI 排队',CANCEL:'停止与恢复',
    ABORT:'停止等待中的请求',FAIL:'失败与重试',BACKGROUND:'后台错误通知',EXIT:'退出时正在运行',AGENTS:'界面验收 · 混合子智能体状态'};
  let app,win,stage='setup';
  const errors = [];
  const step = name => {stage=name; console.log('Checking '+name);};
  const btn = (name,scope=win) => scope.getByRole('button',{name,exact:true});
  const choose = key => win.locator('#sessions').getByRole('button',{name:names[key],exact:true}).click();
  const saved = () => win.evaluate(() => window.cognix.loadState());
  const replies = async key => (await saved()).chats.find(c => c.id === key).messages.filter(m => m.role === 'assistant');
  const current = async key => (await replies(key)).at(-1);
  const sidebarRow = key => win.locator('#sessions .session-row[data-chat-id="'+key+'"]');
  const progress = () => win.locator('#turnProgress');
  const attach = async (name,contents) => {
    await win.locator('#fileInput').setInputFiles({name,mimeType:'text/plain',buffer:Buffer.from(contents)});
    await expect(win.locator('#attachments')).toContainText(name,wait);
  };
  const waitStatus = (key,status) => expect.poll(async () => (await current(key))?.status,wait).toBe(status);
  const waiting = (key,kind) => expect.poll(async () => (await current(key))?.timeline?.some(entry => entry.kind === kind && entry.status === 'waiting'),wait).toBe(true);
  const send = async key => {
    await choose(key);await win.locator('#prompt').fill('TASKCASE_'+key);
    await win.locator('#send').click();
  };
  const latestRun = (page=win) => page.locator('.run-activity:not([hidden])').last();
  const expandRun = async (page=win) => {
    const activity = latestRun(page);
    if (await activity.locator('.run-fold').getAttribute('open') === null) {
      await activity.locator('.run-fold-toggle').press('Enter');
    }
    return activity;
  };
  const detail = async (page=win) => {
    const activity = await expandRun(page);
    await activity.getByRole('button',{name:'运行记录',exact:true}).click();
    return page.locator('#taskDialog');
  };
  const closed = async (page=win) => {await page.locator('#closeTasks').click();};
  const requestCard = dialog => dialog.locator('.task-step[data-kind=approval]').last();
  async function size(width,height) {
    const handle=await app.browserWindow(win);
    try {await handle.evaluate((window,dimensions)=>window.setContentSize(...dimensions),[width,height]);}
    finally {await handle.dispose();}
  }
  async function shot(name) {
    if (!visual) return;
    await fs.mkdir(previewDir,{recursive:true});
    const handle=await app.browserWindow(win);
    try {
      await handle.evaluate(async (window,destination) => {
        const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('No Electron frame to capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(destination,image.toPNG());
      },path.join(previewDir,name+'.png'));
    } finally {
      await handle.dispose();
    }
  }
  const count = key => gateway.counts.get(key) || 0;
  const log = (key,field) => (gateway.calls.filter(c => c.scenario === key).at(-1) || {})[field];
  const notification = (id,reason) => expect.poll(()=>app.evaluate((_,target)=>
    globalThis.taskTestNotifications.some(n=>n.id===target.id && n.reason===target.reason),{id,reason}),wait).toBe(true);
  async function launch() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000,
      env:{...process.env,CODEX_HOME:codexHome}});
    win = await app.firstWindow();win.on('pageerror',e => errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
  }
  try {
    // Exercise the same two official programs as an installed end user. The
    // local test profile reuses the already provisioned Qwen distribution.
    const qwenDist = JSON.parse(await fs.readFile(path.join(qwenRoot,'distribution.json'),'utf8'));
    assert.equal(qwenDist.id,'qwen');await fs.access(path.join(qwenRoot,'launch.cjs'));
    const shim = path.join(profile,'harnesses/qwen');
    await fs.mkdir(shim,{recursive:true});
    await fs.writeFile(path.join(shim,'distribution.json'),JSON.stringify(qwenDist));
    await fs.writeFile(path.join(shim,'launch.cjs'),'require('+JSON.stringify(path.join(qwenRoot,'launch.cjs'))+');');
    await fs.mkdir(codexHome);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({theme:'light',language:'zh-CN',hotkey:'',tray:true,notifications:true}));
    await launch();
    const provider = await win.evaluate(draft=>window.cognix.providers.save(draft),{
      id:'run-fixture',name:'验收模型',protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,
      models:[{id:gateway.model,name:gateway.model}]});
    await app.close();app=null;
    const chats=Object.entries(names).map(([key,title]) => ({id:key,title,draft:'',messages:[],
      harness:['WAIT','CANCEL'].includes(key) ? 'qwen' : 'codex',model:gateway.model,providerId:'run-fixture',
      providerRevision:provider.revision || '',cwd:'',headId:null,updated:Date.now()}));
    const fixture = chats.find(chat => chat.id === 'AGENTS');
    const {createHash} = require('node:crypto');
    const subagents = ['done','done','error','cancelled','closed','done'].map((status,index) => ({
      id:createHash('sha256').update('visual-agent-'+index).digest('hex').slice(0,24),status,
    }));
    const start = Date.now()-4000;
    fixture.messages.push({id:'fixture-question',parentId:null,role:'user',text:'核对窗口、侧栏和设置页面的展示。'},
      {id:'fixture-answer',parentId:'fixture-question',role:'assistant',status:'done',subagents,harness:'codex',
        startedAt:start,finishedAt:start+3900,text:'界面验收已结束。可在上方打开子智能体明细，查看每项结果。',timeline:
          [{id:'fixture-operation',kind:'subtask',status:'done',title:'子任务 · wait',detail:'已记录测试样例的任务状态。'}]});
    fixture.headId='fixture-answer';
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,chats,selected:'ALLOW'}));
    await launch();
    // Observe only host notification dispatch. Avoid publishing test messages
    // to the user's real Windows Action Center for each repeat of this suite.
    await app.evaluate(({app}) => {
      const appRequire=process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
      const {SystemNavigation}=appRequire('./desktop/system-navigation.cjs');
      globalThis.taskTestNotifications=[];
      SystemNavigation.prototype.notify=function(id,title,reason) {globalThis.taskTestNotifications.push({id,reason});return true;};
    });
    step('single-window parallel Codex runs');
    await size(1240,820);
    await send('ALLOW');await expect.poll(()=>count('ALLOW'),wait).toBe(2);
    await expect(sidebarRow('ALLOW')).toHaveAttribute('data-run-state','pending');
    await expect(progress()).toHaveAttribute('data-state','pending');
    await expect(latestRun().locator('.run-agent-link')).toBeHidden();
    const fold = latestRun().locator('summary');
    await expect(fold).toHaveAttribute('data-state','pending');
    await fold.focus();await win.keyboard.press('Enter');
    await expect(latestRun().locator('.run-recent')).toBeVisible();
    await expect(fold).toBeFocused();
    const elapsed=fold.locator('.task-elapsed');
    const initial=await elapsed.textContent();
    await expect(elapsed).not.toHaveText(initial);
    await shot('01-running');
    await send('DENY');await waiting('DENY','approval');
    await expect(latestRun().locator('summary')).toHaveAttribute('data-state','waiting');
    await latestRun().locator('summary').press('Enter');
    await expect(latestRun().locator('.run-recent [data-state=waiting]')).toBeVisible();
    gateway.release('ALLOW');await waiting('ALLOW','approval');
    await expect(win.locator('#taskCount')).toContainText('2 待处理',wait);
    await expect(win.locator('#toggleSidebarTools')).toHaveAttribute('data-needs-response','');
    await expect(win.locator('#toggleSidebarTools')).toHaveAttribute('aria-description','2 待处理');
    await expect(sidebarRow('ALLOW')).toHaveAttribute('data-run-state','waiting');
    await expect(progress()).toHaveAttribute('data-state','waiting');
    const recent=win.locator('#sessions [data-history-key="recent"]');
    await recent.press('Enter');
    await expect(recent).toHaveAttribute('aria-description',/2 项待处理/);
    await shot('02a-collapsed-pending');
    await recent.press('Enter');
    await notification('ALLOW','approval');
    await revealSidebarActions(win);
    await win.locator('#openTasks').click();
    await expect(win.locator('#taskDialog')).toContainText(names.ALLOW);
    await expect(win.locator('#taskDialog')).toContainText(names.DENY);
    await closed();
    const d=await detail();
    await expect(d).toContainText('核对测试输出');await expect(d).toContainText('cognix-approval-test.txt');
    const request = requestCard(d);
    await expect(request.locator('summary')).toBeFocused();
    await expect(request.locator('.task-detail')).toBeVisible();
    const refusal = await request.locator('[data-decision="deny"]').count() ? 'deny' : 'cancel';
    const refusalButton = request.locator('[data-decision="'+refusal+'"]');
    await request.locator('summary').press('Space');
    await expect(refusalButton).toBeHidden();
    await request.locator('summary').press('Space');
    await expect(btn('允许本次',request)).toBeVisible();
    await shot('02-waiting');
    await refusalButton.press('Enter');
    await expect(request.locator('.task-step-state')).toHaveText(refusal==='deny' ? '已拒绝本次' : '已取消',wait);
    await expect(request.locator('[data-decision]')).toHaveCount(0);
    await expect(request.locator('.task-detail')).toContainText('cognix-approval-test.txt');
    const deniedState = refusal==='deny' ? 'done' : 'cancelled';
    await waitStatus('DENY',deniedState);
    await expect(sidebarRow('DENY')).toHaveAttribute('data-run-state',deniedState);
    await expect(d.locator('.task-meta')).toHaveAttribute('data-state',deniedState);
    await expect(d.locator('.task-meta .task-elapsed')).not.toHaveAttribute('data-start',/.+/);
    await shot('03-denied-complete');
    await win.keyboard.press('Escape');
    await expect(latestRun().getByRole('button',{name:'运行记录'})).toBeFocused();
    if (refusal==='deny') assert.match(JSON.stringify(log('DENY','outputs').at(-1).output),/rejected by user/i);
    const marker=path.join(profile,'workspace','cognix-approval-test.txt');
    await assert.rejects(fs.access(marker));
    step('peer-window approval and turn guidance');
    await choose('ALLOW');
    await expect(latestRun().locator('summary')).toHaveAttribute('data-state','waiting');
    await expect(latestRun().locator('.run-recent [data-state=waiting]')).toBeVisible();
    const opened=app.waitForEvent('window');await win.keyboard.press('Control+Shift+n');
    const peer=await opened;await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window',wait);
    await peer.locator('#prompt').fill('VERIFY_GUIDE_IN_SAME_TURN');
    await peer.locator('#steerTurn').click();
    await expect.poll(async()=> (await current('ALLOW')).timeline.some(item=>item.kind==='steer'),wait).toBe(true);
    await peer.locator('#prompt').fill('VERIFY_QUEUE_GUIDE');
    await peer.locator('#queueFollowup').click();
    await expect(win.locator('#composerQueue .queue-summary')).toHaveText('VERIFY_QUEUE_GUIDE',wait);
    await win.locator('#composerQueue .queue-guide').click();
    await expect(peer.locator('#composerQueue')).toBeHidden(wait);
    await expect.poll(async()=> (await current('ALLOW')).timeline.filter(item=>item.kind==='steer').length,wait).toBe(2);
    const pd=await detail(peer);await btn('允许本次',pd).click();
    await expect(requestCard(pd).locator('.task-step-state')).toHaveText('已允许本次',wait);
    await expect(requestCard(pd).locator('[data-decision]')).toHaveCount(0);await closed(peer);
    await waitStatus('ALLOW','done');
    assert.match(JSON.stringify(log('ALLOW','outputs').at(-1).output),/Exit code: 0[\s\S]*COGNIX_SAFE_APPROVAL/);
    assert.ok(gateway.calls.some(c=>c.scenario==='ALLOW' && c.userText.includes('VERIFY_GUIDE_IN_SAME_TURN')));
    assert.ok(gateway.calls.some(c=>c.scenario==='ALLOW' && c.userText.includes('VERIFY_QUEUE_GUIDE')));
    assert.equal((await fs.readFile(marker,'utf8')).replace(/^\uFEFF/,'').trim(),'COGNIX_SAFE_APPROVAL');
    await (await app.browserWindow(peer)).evaluate(w=>w.close());
    step('structured user question returned to the real harness');
    await send('ASK');await expect.poll(()=>count('ASK'),wait).toBe(1);
    await choose('DENY');gateway.release('ASK');await waiting('ASK','question');
    await notification('ASK','question');await choose('ASK');
    await size(740,610);
    await win.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large'}));
    await expect(win.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect(win.locator('html')).toHaveAttribute('data-font-size','13.5');
    const question=await detail();
    await expect(question.locator('.task-question-count')).toHaveText('问题 1 / 2');
    await expect(question.getByLabel('请选择报告视图')).toBeHidden();
    await question.getByLabel('请选择验收颜色').fill('蓝色');
    await btn('下一题',question).press('Enter');
    await expect(question.getByLabel('请选择报告视图')).toBeFocused();
    await question.getByLabel('请选择报告视图').fill('明细');
    await btn('上一题',question).press('Enter');
    await expect(question.getByLabel('请选择验收颜色')).toHaveValue('蓝色');
    await btn('下一题',question).press('Enter');
    await expect(question.getByLabel('请选择报告视图')).toHaveValue('明细');
    const panel = await question.boundingBox();
    const action = await btn('提交答复',question).boundingBox();
    assert.ok(panel && action && action.x >= panel.x && action.x+action.width <= panel.x+panel.width &&
      action.y >= panel.y && action.y+action.height <= panel.y+panel.height,'question navigation fits the narrow dialog');
    await shot('04-dark-question');
    await btn('提交答复',question).press('Enter');
    await expect(question).toContainText('已答复',wait);
    await win.keyboard.press('Escape');
    await expect(latestRun().getByRole('button',{name:'运行记录'})).toBeFocused();
    await waitStatus('ASK','done');
    assert.match(JSON.stringify(log('ASK','outputs').at(-1).output),/蓝色/);
    assert.match(JSON.stringify(log('ASK','outputs').at(-1).output),/明细/);
    await win.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'standard'}));
    await size(1240,820);
    step('native Codex subagent and completed child result');
    await send('SUB');await expect.poll(()=>count('CHILD'),wait).toBe(1);
    await expandRun();
    const summary=latestRun().locator('.run-agent-link');
    await expect(summary).toHaveAccessibleName('查看子智能体运行记录 · 1 运行中',wait);
    const identity=summary.locator('.subagent-mark').first();
    const icon=await identity.innerHTML();
    const tone=await identity.getAttribute('data-tone');
    await shot('05a-subagent-running');
    await summary.focus();
    await summary.press('Enter');
    const sub=win.locator('#taskDialog');
    await expect(sub.locator('#taskAgentsHeading')).toBeFocused();
    await expect(sub.locator('.task-agent')).toHaveAttribute('data-state','running');
    gateway.release('CHILD');
    await waitStatus('SUB','done');
    await expect(sub.locator('.task-agent')).toHaveAttribute('data-state','done');
    assert.equal(await sub.locator('.subagent-mark').innerHTML(),icon);
    assert.equal(await sub.locator('.subagent-mark').getAttribute('data-tone'),tone);
    const answers=gateway.calls.filter(c=>c.scenario==='SUB' && c.answer).map(c=>c.answer);
    assert.equal(answers[0],'SUB_FINISHED');
    assert.equal((await current('SUB')).text,answers.join('\n\n'));
    assert.match(JSON.stringify(log('SUB','outputs').at(-1).output),/CHILD_FINISHED/);
    assert.ok((await current('SUB')).timeline.some(item=>item.kind==='subtask' && item.detail.includes('CHILD_FINISHED')));
    const child=sub.locator('.task-step[data-kind=subtask]',{hasText:'CHILD_FINISHED'}).last();
    await expect(child.locator('.task-detail')).toBeHidden();
    await child.locator('summary').press('Enter');
    await expect(child.locator('.task-detail')).toBeVisible();
    await shot('05b-subagent-detail');await win.keyboard.press('Escape');
    await expect(summary).toBeFocused();
    await expect(summary).toHaveAccessibleName('查看子智能体运行记录 · 1 完成');
    assert.equal(await identity.innerHTML(),icon);
    assert.deepEqual((await current('SUB')).subagents.map(agent=>agent.status),['done']);
    await shot('05c-subagent-completed');
    step('subagent overflow, failed and stopped statuses in a persisted reply');
    await choose('AGENTS');
    await expandRun();
    await expect(summary).toHaveAccessibleName('查看子智能体运行记录 · 3 完成 · 1 失败 · 1 停止 · 1 已结束');
    await expect(summary.locator('.subagent-mark')).toHaveCount(4);
    await expect(summary.locator('.run-agent-overflow')).toHaveText('+2');
    await shot('05d-subagent-overflow');
    await size(750,610);
    await win.evaluate(() => window.cognix.desktop.update({theme:'light'}));
    await expect(win.locator('html')).toHaveAttribute('data-color-theme','light');
    await summary.click();
    await expect(sub.locator('.task-agent')).toHaveCount(6);
    await shot('05e-subagent-narrow-light');await closed();
    await size(1240,820);
    step('one-shot Qwen queue running in background');
    await send('WAIT');await expect.poll(()=>count('WAIT'),wait).toBe(1);
    await expect(win.locator('#steerTurn')).toBeHidden();await win.locator('#prompt').fill('TASKCASE_QUEUED');
    await attach('queued-notes.txt','Verified deferred attachment content');
    await win.locator('#queueFollowup').press('Enter');
    await expect.poll(async ()=>(await current('WAIT'))?.queuedFollowup?.text,wait).toBe('TASKCASE_QUEUED');
    await expect(win.locator('#prompt')).toHaveValue('');
    await expect(win.locator('#attachments')).toBeHidden();
    const queue=win.locator('#composerQueue');
    const rows=queue.locator('.queue-row');
    await expect(rows.first().locator('.queue-material')).toHaveAttribute('title',/queued-notes\.txt/);
    await win.locator('#prompt').fill('TASKCASE_TOEDIT');
    await win.locator('#prompt').press('Enter');
    await expect(rows).toHaveCount(2);
    await rows.last().locator('.queue-summary').click();
    await win.locator('.queue-editor').fill('TASKCASE_LAST');
    await win.locator('.queue-editor').press('Control+Enter');
    await expect(queue.locator('.queue-summary')).toHaveText(['TASKCASE_QUEUED','TASKCASE_LAST']);
    await win.locator('#prompt').fill('TASKCASE_TOREMOVE');
    await win.locator('#queueFollowup').click();
    await expect(rows).toHaveCount(3);
    await rows.last().locator('.queue-more').click();
    await win.getByRole('menuitem',{name:'上移'}).click();
    await expect(queue.locator('.queue-summary')).toHaveText(['TASKCASE_QUEUED','TASKCASE_TOREMOVE','TASKCASE_LAST']);
    await rows.nth(1).locator('.queue-remove').click();
    await expect(queue.locator('.queue-summary')).toHaveText(['TASKCASE_QUEUED','TASKCASE_LAST']);
    await expect(queue.locator('.queue-guide')).toHaveCount(0);
    await shot('05f-queued-followups');
    await choose('DENY');gateway.release('WAIT');
    await expect.poll(async ()=>(await current('WAIT'))?.text,wait).toContain('LAST_FINISHED');
    await waitStatus('WAIT','done');
    const answered=await replies('WAIT');
    assert.equal(answered.length,3);
    assert.match(answered[1].text,/QUEUED_FINISHED/);
    assert.equal(count('TOEDIT')+count('TOREMOVE'),0);
    assert.equal((await saved()).chats.find(c=>c.id==='WAIT').messages.filter(m=>m.role==='user' && m.text==='TASKCASE_QUEUED').length,1);
    assert.ok(gateway.calls.some(call=>call.scenario==='QUEUED' && call.userText.includes('Verified deferred attachment content')));
    step('cancellation and recovery of a queued message');
    await send('CANCEL');await expect.poll(()=>count('CANCEL'),wait).toBe(1);
    await win.locator('#prompt').fill('TASKCASE_RECOVER');
    await attach('stopped-notes.txt','Keep these attachment bytes after stopping');
    await win.locator('#queueFollowup').click();
    await expect.poll(async ()=>(await current('CANCEL'))?.queuedFollowup?.text,wait).toBe('TASKCASE_RECOVER');
    await win.locator('#prompt').fill('new draft');
    await win.locator('#send').click();await waitStatus('CANCEL','cancelled');assert.equal(count('RECOVER'),0);
    await expect(sidebarRow('CANCEL')).toHaveAttribute('data-run-state','cancelled');
    await expect(progress()).toContainText('取回草稿');
    await expect(queue).toContainText('队列已暂停');
    await expect(queue.locator('.queue-summary')).toHaveText('TASKCASE_RECOVER');
    await shot('06a-stopped-recovery');
    await progress().press('Enter');
    const restore=btn('取回草稿',win.locator('#taskDialog'));
    await expect(restore).toBeFocused();
    await restore.press('Enter');
    await expect(win.locator('#taskDialog')).toBeHidden();
    await expect(win.locator('#prompt')).toBeFocused();
    await expect(win.locator('#prompt')).toHaveValue('new draft\nTASKCASE_RECOVER');
    await expect(win.locator('#attachments')).toContainText('stopped-notes.txt');
    await shot('06b-restored-draft');
    await win.locator('#prompt').press('Enter');
    await expect.poll(async ()=>(await current('CANCEL'))?.text,wait).toContain('RECOVER_FINISHED');
    await waitStatus('CANCEL','done');
    assert.equal((await saved()).chats.find(c=>c.id==='CANCEL').messages.filter(m=>m.role==='user' && m.text.includes('TASKCASE_RECOVER')).length,1);
    assert.ok(gateway.calls.some(call=>call.scenario==='RECOVER' && call.userText.includes('Keep these attachment bytes after stopping')));
    step('stop a live question and retain the expired request');
    await send('ABORT');await waiting('ABORT','question');
    const stopped=await detail();
    await btn('停止生成',stopped).click();await waitStatus('ABORT','cancelled');
    await expect(stopped.locator('.task-meta')).toHaveAttribute('data-state','cancelled');
    await expect(stopped.locator('.task-step[data-kind=question] .task-step-state')).toHaveText('已失效');
    await expect(stopped.locator('[data-decision]')).toHaveCount(0);
    await expect(btn('停止生成',stopped)).toHaveCount(0);
    await shot('06-stopped');await closed();
    step('failed reply and versioned retry');
    await send('FAIL');await expect.poll(()=>count('FAIL'),wait).toBe(2);
    await win.locator('#prompt').fill('after failure');
    await attach('failure-notes.txt','Preserve attached draft on failure');
    await win.locator('#queueFollowup').click();
    await expect.poll(async ()=>(await current('FAIL'))?.queuedFollowup?.text,wait).toBe('after failure');
    const failed=await detail();
    await failed.locator('.task-step[data-kind=plan] summary').press('Enter');
    gateway.release('FAIL');await waitStatus('FAIL','error');
    await expect(failed.locator('.task-meta')).toHaveAttribute('data-state','error');
    await expect(failed.locator('.task-result-note')).toContainText('TASK_GATEWAY_REJECTED');
    await expect(failed.locator('.task-step[data-kind=plan] .task-detail')).toBeVisible();
    await expect(btn('停止生成',failed)).toHaveCount(0);
    await expect(sidebarRow('FAIL')).toHaveAttribute('data-run-state','error');
    await shot('07-failed');
    await btn('取回草稿',failed).click();
    await expect(win.locator('#taskDialog')).toBeHidden();
    await expect(win.locator('#prompt')).toHaveValue('after failure');
    await expect(win.locator('#attachments')).toContainText('failure-notes.txt');
    const original=(await current('FAIL')).id;
    await btn('重试回复').click();await btn('重试',win.locator('#modal')).click();
    await expect.poll(async ()=>(await current('FAIL'))?.text,wait).toContain('FAIL_FINISHED');
    await waitStatus('FAIL','done');assert.equal((await replies('FAIL')).find(row=>row.id===original).status,'error');
    step('notification for a failed background conversation');
    await send('BACKGROUND');await expect.poll(()=>count('BACKGROUND'),wait).toBe(1);
    await choose('ALLOW');gateway.release('BACKGROUND');
    await waitStatus('BACKGROUND','error');await notification('BACKGROUND','error');
    step('shutdown and persistent run history');
    await send('EXIT');await waiting('EXIT','question');
    await app.close();app=null;
    await launch();
    assert.equal((await current('EXIT')).status,'cancelled');
    assert.ok((await current('EXIT')).timeline.some(i=>i.kind==='question' && i.outcome==='expired'));
    assert.ok((await current('ALLOW')).timeline.some(i=>i.kind==='approval' && i.outcome==='allow'));
    assert.ok((await current('DENY')).timeline.some(i=>i.kind==='approval' && i.outcome===refusal));
    await choose('ALLOW');const review=await detail();
    await expect(review).toContainText('核对测试输出');await expect(review).toContainText('COGNIX_SAFE_APPROVAL');
    await expect(btn('允许本次',review)).toHaveCount(0);
    assert.deepEqual(gateway.errors,[]);assert.deepEqual(errors,[]);
    console.log('PASS: real Codex approvals (allow/deny), plans, command output, finished subagent, user input, steer, independent parallel runs, notification dispatch, real Qwen '+qwenDist.version+' queue and cancellation, errors, versioned retry, restart expiration of pending input.');
  } catch(error) {
    console.error('Stage:',stage,'Requests:',JSON.stringify([...gateway.counts]),'Gateway errors:',gateway.errors,'Page errors:',errors);
    console.error('Task request summaries:',gateway.calls.map(c => [c.scenario,c.tools.length,c.userText.match(/TASKCASE_[A-Z]+/g)]));
    if (win && !win.isClosed()) console.error('Reply summaries:',(await saved()).chats.flatMap(c=>c.messages.filter(m=>m.role==='assistant').map(m=>[c.id,m.status,m.text.slice(0,100),m.note?.slice(0,180),m.queuedFollowup?.text])));
    if (win && !win.isClosed()) console.error('Visible feedback:',await win.locator('#notice').textContent().catch(()=>''));
    throw error;
  } finally {
    if (app) await app.close().catch(()=>{});
    await gateway.close();
    const local=await fs.realpath(profile);
    if (path.dirname(local) === temp && path.basename(local).startsWith('cognix-task-runs-'))
      await fs.rm(local,{recursive:true,force:true,maxRetries:8,retryDelay:150});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

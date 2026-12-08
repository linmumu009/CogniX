'use strict';
const {revealSidebarActions}=require('./sidebar-actions-fixture.cjs');

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');

const root=path.resolve(__dirname,'..');
const fromTests=createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=fromTests('playwright');
const {expect}=fromTests('playwright/test');
const wait={timeout:35000};
const output=path.join(root,'build','qa-schedule-details');
async function verify() {
  const base=await fs.realpath(os.tmpdir()), profile=await fs.mkdtemp(path.join(base,'cognix-schedule-e2e-'));
  const gateway=await taskProvider(), home=path.join(profile,'codex-home');
  const exe=process.env.COGNIX_REVIEW_EXE;
  let app,win,recovery,stage='startup';
  const errors=[], draft='UNSENT_PRIVATE_SCHEDULE_DRAFT', name='计划产物验收';
  const launch=async () => {
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:home},timeout:30000});
    win=await app.firstWindow();win.on('pageerror',e=>errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
  };
  const dialog=()=>win.locator('#scheduleDialog');
  const button=(name,where=dialog())=>where.getByRole('button',{name,exact:true});
  const snapshot=()=>win.evaluate(()=>window.cognix.schedules.list());
  const state=()=>win.evaluate(()=>window.cognix.loadState());
  const open=async ()=>{
    await revealSidebarActions(win);
    await win.locator('#openSchedules').click();await expect(dialog()).toBeVisible();
  };
  const create=async (title,instruction) => {
    await button('新建计划任务').click();
    await dialog().getByLabel('任务名称',{exact:true}).fill(title);
    await dialog().getByLabel('任务指令',{exact:true}).fill(instruction);
    await dialog().getByLabel('执行智能体',{exact:true}).selectOption('codex');
    await dialog().getByLabel('模型连接',{exact:true}).selectOption('local-schedule');
    await dialog().getByLabel('连接中的模型',{exact:true}).selectOption(gateway.model);
    await dialog().getByLabel('时区',{exact:true}).fill('UTC');
  };
  const finishCreate=async title=>{
    await button('创建并启用').click();
    await expect(dialog().getByRole('heading',{name:title,exact:true})).toBeVisible(wait);
    return (await snapshot()).tasks.find(t=>t.name===title);
  };
  const runFor=async taskId=>(await snapshot()).runs.filter(r=>r.taskId===taskId).sort((a,b)=>b.createdAt-a.createdAt)[0];
  const shot=async name=>{
    const window=await app.browserWindow(win);
    try {
      await window.evaluate(async (main,file)=>{
        const image=await main.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty scheduled task screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(output,name+'.png'));
    } finally {await window.dispose();}
  };
  try {
    await fs.mkdir(home);
    await fs.mkdir(output,{recursive:true});
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:true,notifications:false,
      language:'zh-CN',theme:'light',motion:'reduced',pet:false}));
    const legacy={id:'legacy-schedule',name:'旧计划任务',prompt:'从旧版保留的任务',harness:'codex',revision:'legacy-rev',
      model:'',providerId:'',cwd:'',projectId:null,trigger:{type:'daily',timezone:'UTC',time:'09:00'},missed:'skip',state:'archived',nextAt:null};
    await fs.writeFile(path.join(profile,'schedules.json'),JSON.stringify({version:1,tasks:[legacy],receipts:{},runs:[{
      id:'legacy-run',taskId:legacy.id,taskName:legacy.name,source:'timer',status:'failed',detail:'旧连接的错误详情',
      createdAt:Date.UTC(2026,10,1,9),finishedAt:Date.UTC(2026,10,1,9,10),chatId:null,replyId:null,
    }]}));
    await launch();
    await win.evaluate(d=>window.cognix.providers.save(d),{id:'local-schedule',name:'计划模型',protocol:'openai-responses',
      baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{name:gateway.model,id:gateway.model}]});
    stage='legacy history and keyboard disclosure';
    await open();
    await dialog().getByLabel('筛选计划任务').selectOption('archived');
    await expect(dialog().getByRole('heading',{name:legacy.name})).toBeVisible();
    const legacySummary=dialog().locator('.schedule-run-details summary');
    await legacySummary.press('Enter');
    await expect(dialog().locator('.schedule-run-details')).toHaveAttribute('open','');
    await expect(dialog().locator('.schedule-run')).toContainText('按计划当前时区显示旧记录');
    await expect(dialog().locator('.schedule-run')).toContainText('旧连接的错误详情');
    await shot('01-legacy-keyboard');
    await dialog().getByLabel('筛选计划任务').selectOption('live');
    await win.locator('#closeSchedules').click();
    await win.locator('#prompt').fill(draft);
    const startChat=await win.evaluate(()=>selected().id);
    stage='manual run, approval, artifact and result';
    await open();await create(name,'TASKCASE_SCHEDULE');
    await dialog().getByLabel('频率',{exact:true}).selectOption('once');
    await dialog().getByLabel('日期',{exact:true}).fill('2099-08-14');
    await dialog().getByLabel('当地时间',{exact:true}).fill('15:00');
    const scheduled=await finishCreate(name);
    assert.equal(scheduled.providerId,'local-schedule');assert.ok(scheduled.providerRevision);
    await expect(dialog().locator('.schedule-run-overview time')).toHaveAttribute('datetime','2099-08-14T15:00:00.000Z');
    await expect(dialog().locator('.schedule-detail')).toContainText('Codex · 计划模型 · '+gateway.model);
    await shot('02-created');
    await button('立即运行').click();
    await expect.poll(()=>gateway.counts.get('SCHEDULE') || 0,wait).toBe(2);
    assert.equal(await win.evaluate(()=>selected().id),startChat);
    assert.equal(await win.locator('#prompt').inputValue(),draft);
    assert.equal(gateway.calls.some(call=>call.userText.includes(draft)),false);
    await fs.access(path.join(profile,'workspace','cognix-approval-test.txt')).then(
      ()=>{throw new Error('Command executed before approval');},err=>assert.equal(err.code,'ENOENT'));
    await button('编辑').click();
    await expect(dialog().locator('#scheduleEditEffects')).toContainText('正在运行的一轮会继续使用原设置');
    await dialog().getByLabel('时区',{exact:true}).fill('Asia/Shanghai');
    await shot('03-edit-impact');
    await button('保存更改').click();
    await expect(dialog().locator('.schedule-run-overview time').first()).toHaveAttribute('datetime','2099-08-14T07:00:00.000Z');
    await button('查看进度').click();
    const pendingRun=win.locator('#messages .run-activity').filter({has:win.locator('summary[data-state=waiting]')});
    await pendingRun.getByRole('button',{name:'运行记录',exact:true}).click(wait);
    await button('允许本次',win.locator('#taskDialog')).click();
    await win.locator('#closeTasks').click();
    await expect.poll(async ()=>(await runFor(scheduled.id))?.status,wait).toBe('done');
    const record=await runFor(scheduled.id), marker=path.join(profile,'workspace','cognix-approval-test.txt');
    assert.equal((await fs.readFile(marker,'utf8')).replace(/^\uFEFF/,'').trim(),'COGNIX_SAFE_APPROVAL');
    await open();
    await expect(dialog().locator('.schedule-run time').first()).toContainText('UTC');
    await expect(dialog().locator('.schedule-run-overview')).toContainText('Asia/Shanghai');
    await dialog().locator('.schedule-run-details summary').press('Space');
    await expect(dialog().locator('.schedule-run-details')).toContainText('计划模型');
    await shot('04-completed-history');
    await button('打开结果').click();
    const reply=win.locator('[data-id="'+record.replyId+'"]');
    await expect(reply).toContainText('SCHEDULE_FINISHED');
    await reply.locator('.answer-artifact').filter({hasText:'cognix-approval-test.txt'}).click();
    await expect(win.locator('.answer-preview')).toContainText('COGNIX_SAFE_APPROVAL');
    const chat=(await state()).chats.find(c=>c.id===record.chatId);
    assert.ok(chat.messages.find(m=>m.id===record.replyId).timeline.some(i=>i.outcome==='allow'));
    stage='pause, archive and restart';
    await open();await button('暂停').click();
    await expect(button('立即运行')).toBeDisabled();
    await button('归档').click();await expect(button('移回已暂停')).toBeVisible();
    const callsBefore=gateway.calls.length;
    await app.close();app=null;await launch();await open();
    await dialog().getByLabel('筛选计划任务').selectOption('archived');
    await expect(dialog().getByRole('heading',{name,exact:true})).toBeVisible();
    await button('打开结果').click();await expect(win.locator('#messages')).toContainText('SCHEDULE_FINISHED');
    assert.equal(gateway.calls.length,callsBefore);
    await open();await dialog().getByLabel('筛选计划任务').selectOption('archived');
    await button('移回已暂停').click();await expect(button('启用任务')).toBeVisible();
    await button('启用任务').click();await expect(button('立即运行')).toBeEnabled();
    stage='one real wall-clock trigger';
    const timerName='真实分钟触发';await create(timerName,'TASKCASE_TIMER');
    await dialog().getByLabel('频率',{exact:true}).selectOption('once');
    const due=new Date(Math.ceil((Date.now()+12000)/60000)*60000), iso=due.toISOString();
    await dialog().getByLabel('日期',{exact:true}).fill(iso.slice(0,10));
    await dialog().getByLabel('当地时间',{exact:true}).fill(iso.slice(11,16));
    const timer=await finishCreate(timerName);
    assert.equal(timer.nextAt,due.getTime());
    await expect.poll(async ()=>(await runFor(timer.id))?.status,{timeout:100000}).toBe('done');
    assert.equal((await runFor(timer.id)).source,'timer');
    assert.equal(gateway.counts.get('TIMER'),1);
    stage='session event and expired credential';
    await win.locator('#closeSchedules').click();
    const projectId=await win.evaluate(async ()=>{
      state.projectCatalog=await window.cognix.projectsChange({type:'create',name:'版本发布项目'});
      const project=state.projectCatalog.projects.find(row=>row.name==='版本发布项目');
      openRecentChat(project.id);
      return project.id;
    });
    await open();
    const eventName='Windows 解锁事件';await create(eventName,'TASKCASE_UNLOCK');
    await dialog().getByLabel('频率',{exact:true}).selectOption('unlock');
    await dialog().getByLabel('工作区',{exact:true}).selectOption('chat');
    const unlock=await finishCreate(eventName);
    assert.equal(unlock.projectId,projectId);
    await expect(dialog().locator('.schedule-detail')).toContainText('版本发布项目 · 项目托管工作目录');
    await app.evaluate(({powerMonitor})=>{powerMonitor.emit('lock-screen');powerMonitor.emit('unlock-screen');powerMonitor.emit('unlock-screen');});
    await expect.poll(async ()=>(await runFor(unlock.id))?.status,wait).toBe('done');
    assert.equal(gateway.counts.get('UNLOCK'),1);assert.equal((await runFor(unlock.id)).source,'event');
    gateway.revoke();
    await button('立即运行').click();
    await expect.poll(async ()=>(await runFor(unlock.id))?.status,{timeout:75000}).toBe('failed');
    assert.ok(gateway.denied>=1);
    const failed=await runFor(unlock.id);
    assert.ok(failed.detail);assert.equal(failed.detail.includes(gateway.apiKey),false);
    const history=await snapshot();assert.equal(JSON.stringify(history).includes(gateway.apiKey),false);
    await expect(dialog().locator('.schedule-run').first()).toContainText('失败');
    await shot('05-failed');
    stage='review changed model connection before saving an existing schedule';
    recovery=await taskProvider();
    const replaceRoute=()=>win.evaluate(d=>window.cognix.providers.save(d,d.id),{id:'local-schedule',name:'计划模型',
      protocol:'openai-responses',baseUrl:recovery.baseUrl,apiKey:recovery.apiKey,models:[{name:recovery.model,id:recovery.model}]});
    await replaceRoute();await win.locator('#closeSchedules').click();await open();
    await expect(dialog().locator('.schedule-route-issue')).toContainText('连接已更改');
    await expect(button('重试')).toBeDisabled();
    await shot('06-disconnected-history');
    await button('编辑').click();
    const model=dialog().getByLabel('连接中的模型',{exact:true});
    await expect(model).toHaveValue('');
    await button('保存更改').click();
    await expect(dialog().locator('#scheduleFormError')).toContainText('选择');
    await model.selectOption(gateway.model);
    const revisionBefore=unlock.revision;
    await replaceRoute();
    await button('保存更改').click();
    await expect(dialog().locator('#scheduleFormError')).toContainText('连接已变化');
    assert.equal((await snapshot()).tasks.find(t=>t.id===unlock.id).revision,revisionBefore);
    await win.locator('#closeSchedules').click();await open();await button('编辑').click();
    await model.selectOption(gateway.model);await button('保存更改').click();
    await expect.poll(async ()=>(await snapshot()).tasks.find(t=>t.id===unlock.id)?.revision).not.toBe(revisionBefore);
    stage='retry from the failure row and open its separate conversation';
    const failedRow=dialog().locator('.schedule-run').filter({has:win.getByRole('button',{name:'重试',exact:true})});
    await expect(button('重试',failedRow)).toBeEnabled();
    await button('重试',failedRow).press('Enter');
    await expect.poll(async ()=>(await runFor(unlock.id))?.status,wait).toBe('done');
    const retried=await runFor(unlock.id);
    assert.equal(retried.retryOf,failed.id);
    assert.equal(retried.target.projectId,projectId);
    assert.notEqual(retried.chatId,failed.chatId);
    assert.equal((await snapshot()).runs.find(row=>row.id===failed.id).status,'failed');
    const retryRow=dialog().locator('.schedule-run').first();
    await expect(retryRow).toContainText('重试');
    await retryRow.locator('summary').press('Enter');
    await expect(retryRow).toContainText('重试来源');
    await expect(retryRow).toContainText('版本发布项目');
    await shot('07-retry');
    await button('打开结果',retryRow).press('Enter');
    await expect(win.locator('[data-id="'+retried.replyId+'"]')).toContainText('UNLOCK_FINISHED');
    assert.deepEqual(gateway.errors,[]);assert.deepEqual(recovery.errors,[]);assert.deepEqual(errors,[]);
    console.log('PASS: legacy run, keyboard, manual and timed dispatch, approval, edit while running, archived history, offline target, failure retry on the current binding, and original/retry chat navigation.');
  } catch (error) {
    console.error('Stage:',stage,'Accepted requests:',Object.fromEntries(gateway.counts),'Denied:',gateway.denied,'Errors:',errors);
    if (win && !win.isClosed()) {
      console.error('Schedule feedback:',await dialog().locator('#scheduleFormError,#scheduleStatus').allTextContents().catch(()=>[]));
      console.error('Runs:',await snapshot().then(s=>s.runs.map(r=>[r.status,r.source,r.detail])).catch(()=>[]));
    }
    throw error;
  } finally {
    if (app) await app.close().catch(()=>{});
    await recovery?.close();
    await gateway.close();
    const created=await fs.realpath(profile);
    if (path.dirname(created)===base && path.basename(created).startsWith('cognix-schedule-e2e-'))
      await fs.rm(created,{recursive:true,force:true,maxRetries:6,retryDelay:150});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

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
async function verify() {
  const base=await fs.realpath(os.tmpdir()), profile=await fs.mkdtemp(path.join(base,'cognix-schedule-e2e-'));
  const gateway=await taskProvider(), home=path.join(profile,'codex-home');
  const exe=process.env.COGNIX_REVIEW_EXE;
  let app,win,stage='startup';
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
  try {
    await fs.mkdir(home);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:true,notifications:false}));
    await launch();
    await win.evaluate(d=>window.cognix.providers.save(d),{id:'local-schedule',name:'计划模型',protocol:'openai-responses',
      baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{name:gateway.model,id:gateway.model}]});
    await win.locator('#prompt').fill(draft);
    const startChat=await win.evaluate(()=>selected().id);
    stage='manual run, approval, artifact and result';
    await open();await create(name,'TASKCASE_SCHEDULE');
    await dialog().getByLabel('频率',{exact:true}).selectOption('once');
    await dialog().getByLabel('日期',{exact:true}).fill('2099-08-14');
    await dialog().getByLabel('当地时间',{exact:true}).fill('15:00');
    const scheduled=await finishCreate(name);
    assert.equal(scheduled.providerId,'local-schedule');assert.ok(scheduled.providerRevision);
    await button('立即运行').click();
    await expect.poll(()=>gateway.counts.get('SCHEDULE') || 0,wait).toBe(2);
    assert.equal(await win.evaluate(()=>selected().id),startChat);
    assert.equal(await win.locator('#prompt').inputValue(),draft);
    assert.equal(gateway.calls.some(call=>call.userText.includes(draft)),false);
    await fs.access(path.join(profile,'workspace','cognix-approval-test.txt')).then(
      ()=>{throw new Error('Command executed before approval');},err=>assert.equal(err.code,'ENOENT'));
    await button('查看进度').click();
    const pendingRun=win.locator('#messages .run-activity').filter({has:win.locator('summary[data-state=waiting]')});
    await pendingRun.getByRole('button',{name:'运行记录',exact:true}).click(wait);
    await button('允许本次',win.locator('#taskDialog')).click();
    await win.locator('#closeTasks').click();
    await expect.poll(async ()=>(await runFor(scheduled.id))?.status,wait).toBe('done');
    const record=await runFor(scheduled.id), marker=path.join(profile,'workspace','cognix-approval-test.txt');
    assert.equal((await fs.readFile(marker,'utf8')).replace(/^\uFEFF/,'').trim(),'COGNIX_SAFE_APPROVAL');
    await open();await button('打开结果').click();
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
    const eventName='Windows 解锁事件';await create(eventName,'TASKCASE_UNLOCK');
    await dialog().getByLabel('频率',{exact:true}).selectOption('unlock');
    const unlock=await finishCreate(eventName);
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
    stage='review changed model connection before saving an existing schedule';
    const replaceRoute=()=>win.evaluate(d=>window.cognix.providers.save(d,d.id),{id:'local-schedule',name:'计划模型',
      protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{name:gateway.model,id:gateway.model}]});
    await replaceRoute();await win.locator('#closeSchedules').click();await open();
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
    assert.deepEqual(gateway.errors,[]);assert.deepEqual(errors,[]);
    console.log('PASS: isolated Electron and real Codex, timed and manual dispatch, native approval, actual artifact preview, draft isolation, archive/restore/restart, synthetic Windows session event deduplication, HTTP 401 failure and explicit rebinding after provider changes.');
  } catch (error) {
    console.error('Stage:',stage,'Accepted requests:',Object.fromEntries(gateway.counts),'Denied:',gateway.denied,'Errors:',errors);
    if (win && !win.isClosed()) {
      console.error('Schedule feedback:',await dialog().locator('#scheduleFormError,#scheduleStatus').allTextContents().catch(()=>[]));
      console.error('Runs:',await snapshot().then(s=>s.runs.map(r=>[r.status,r.source,r.detail])).catch(()=>[]));
    }
    throw error;
  } finally {
    if (app) await app.close().catch(()=>{});
    await gateway.close();
    const created=await fs.realpath(profile);
    if (path.dirname(created)===base && path.basename(created).startsWith('cognix-schedule-e2e-'))
      await fs.rm(created,{recursive:true,force:true,maxRetries:6,retryDelay:150});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

'use strict';
const {revealSidebarActions}=require('./sidebar-actions-fixture.cjs');

const assert = require('node:assert/strict');
const {createHmac,randomUUID} = require('node:crypto');
const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const wait = {timeout:45000};

// A sender implemented independently of the receiver, using the protocol shown in the UI.
async function deliver(endpoint,key,eventId,{timestamp=Math.floor(Date.now()/1000),body='{}'}={}) {
  const url=new URL(endpoint);
  assert.equal(url.hostname,'127.0.0.1');
  const bindingId=url.pathname.split('/').pop();
  const signature=createHmac('sha256',key)
    .update(['cognix-schedule-webhook-v1',bindingId,timestamp,eventId,''].join('\n'))
    .update(Buffer.from(body)).digest('hex');
  return new Promise((resolve,reject)=>{
    const req=http.request(url,{method:'POST',signal:AbortSignal.timeout(5000),
      headers:{'Content-Type':'application/json','X-CogniX-Timestamp':String(timestamp),
        'X-CogniX-Event-Id':eventId,'X-CogniX-Signature':'v1='+signature}},res=>{
      res.on('end',()=>resolve(res.statusCode));res.on('error',reject);res.resume();
    });
    req.on('error',reject);req.end(body);
  });
}

async function verify() {
  const temp=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(temp,'cognix-webhook-e2e-'));
  const source=path.join(dir,'source'),target=path.join(dir,'target'),backup=path.join(dir,'source.cognix.json');
  const gateway=await taskProvider(),errors=[];
  const draft='UNSENT_PRIVATE_WEBHOOK_DRAFT',taskName='签名计划验收',firstEvent='webhook-'+randomUUID();
  let app,win,portHolder,stage='startup';
  async function launch(profile) {
    const home=path.join(profile,'codex-home');
    await fs.mkdir(home,{recursive:true});
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:true,notifications:false}));
    const exe=process.env.COGNIX_REVIEW_EXE;
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:home},timeout:30000});
    win=await app.firstWindow();
    win.on('pageerror',e=>errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
  }
  async function close() {await app.close();app=null;}
  const dialog=()=>win.locator('#scheduleDialog');
  const button=(name,where=dialog())=>where.getByRole('button',{name,exact:true});
  const field=name=>dialog().getByLabel(name,{exact:true});
  const list=()=>win.evaluate(()=>window.cognix.schedules.list());
  const info=id=>win.evaluate(id=>window.cognix.schedules.webhookInfo(id),id);
  const open=async ()=>{
    await revealSidebarActions(win);
    await win.locator('#openSchedules').click();await expect(dialog()).toBeVisible();
  };
  const closeDialog=()=>win.locator('#closeSchedules').click();
  const runStatus=async count=>{
    const runs=(await list()).runs;
    return runs.length===count && runs.every(r=>r.status==='done' && r.source==='webhook');
  };
  const keyInput=()=>field('本次签名密钥');
  try {
    await launch(source);
    await win.evaluate(d=>window.cognix.providers.save(d),{id:'local-hook',name:'本机模型',
      protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}]});
    await win.locator('#prompt').fill(draft);
    stage='create, bind and enable from the schedule UI';
    await open();await button('新建计划任务').click();
    await field('任务名称').fill(taskName);await field('任务指令').fill('TASKCASE_SCHEDULE');
    await field('频率').selectOption('webhook');await field('时区').fill('UTC');
    await field('执行智能体').selectOption('codex');await field('模型连接').selectOption('local-hook');
    await field('连接中的模型').selectOption(gateway.model);
    await button('创建计划').click();await expect(dialog().getByRole('heading',{name:taskName})).toBeVisible(wait);
    await expect(button('启用任务')).toBeDisabled();
    const created=(await list()).tasks[0];
    assert.equal(created.state,'paused');assert.equal(created.webhookBindingId,undefined);
    await button('绑定 Webhook').click();
    await expect(keyInput()).toBeVisible();
    await expect(keyInput()).toHaveAttribute('type','password');
    const key=await keyInput().inputValue(),endpoint=await field('本机接收地址').inputValue();
    assert.ok(key.length>=32);assert.equal((await info(created.id)).endpoint,endpoint);
    await button('显示密钥').click();await expect(keyInput()).toHaveAttribute('type','text');
    assert.equal(await deliver(endpoint,key,'not-enabled'),409);
    await closeDialog();await open();await expect(button('更换签名密钥')).toBeVisible();
    await expect(keyInput()).toHaveCount(0);
    assert.equal(Object.hasOwn(await info(created.id),'secret'),false);
    assert.equal(JSON.stringify(await list()).includes(key),false);
    assert.equal((await fs.readFile(path.join(source,'schedules.json'),'utf8')).includes(key),false);
    await button('启用任务').click();await expect(button('暂停')).toBeVisible();
    stage='expired, unsigned and out-of-scope deliveries';
    const deniedId=randomUUID(),tamper='UNAPPROVED_WEBHOOK_CONTENT';
    assert.equal(await deliver(endpoint,'invalid',deniedId),401);
    assert.equal(await deliver(endpoint,key,deniedId,{timestamp:Math.floor(Date.now()/1000)-360}),401);
    const body=JSON.stringify({prompt:tamper,model:tamper,cwd:tamper,providerId:tamper,approval:'allow'});
    assert.equal(await deliver(endpoint,key,deniedId,{body}),400);
    assert.equal((await list()).runs.length,0);assert.equal(gateway.calls.length,0);
    stage='duplicate signed delivery, fixed task, actual Codex approval and reply';
    const statuses=await Promise.all([deliver(endpoint,key,firstEvent),deliver(endpoint,key,firstEvent)]);
    assert.deepEqual(statuses.sort(),[200,202]);
    await expect.poll(()=>gateway.counts.get('SCHEDULE') || 0,wait).toBe(2);
    const artifact=path.join(source,'workspace','cognix-approval-test.txt');
    await assert.rejects(fs.access(artifact),{code:'ENOENT'});
    assert.equal(await win.locator('#prompt').inputValue(),draft);
    assert.equal((await list()).runs.length,1);
    assert.equal(await deliver(endpoint,key,'another-while-busy'),503);
    await button('查看进度').click();
    const pendingRun=win.locator('#messages .run-activity').filter({has:win.locator('summary[data-state=waiting]')});
    await pendingRun.getByRole('button',{name:'运行记录',exact:true}).click(wait);
    await button('允许本次',win.locator('#taskDialog')).click();await win.locator('#closeTasks').click();
    await expect.poll(()=>runStatus(1),wait).toBe(true);
    assert.equal((await fs.readFile(artifact,'utf8')).replace(/^\uFEFF/,'').trim(),'COGNIX_SAFE_APPROVAL');
    const record=(await list()).runs[0],saved=await win.evaluate(()=>window.cognix.loadState());
    const chat=saved.chats.find(c=>c.id===record.chatId);
    assert.equal(chat.providerId,'local-hook');assert.equal(chat.model,gateway.model);assert.equal(chat.harness,'codex');
    const reply=chat.messages.find(m=>m.id===record.replyId);
    assert.ok(reply.text.includes('SCHEDULE_FINISHED'));assert.ok(reply.timeline.some(row=>row.outcome==='allow'));
    assert.ok(gateway.calls.every(call=>[draft,tamper,firstEvent,key].every(v=>!call.userText.includes(v))));
    stage='full backup while enabled and restart with same address';
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},backup);
    await win.evaluate(()=>window.cognix.privacy.export({}));
    const exported=await fs.readFile(backup,'utf8'),bindingId=new URL(endpoint).pathname.split('/').pop();
    for (const value of [key,firstEvent,bindingId,'webhookBindings']) assert.equal(exported.includes(value),false);
    const calls=gateway.calls.length;
    await close();
    portHolder=net.createServer(socket=>socket.destroy());
    await new Promise((resolve,reject)=>{
      portHolder.once('error',reject);
      portHolder.listen({port:Number(new URL(endpoint).port),host:'127.0.0.1',exclusive:true},resolve);
    });
    await launch(source);await open();
    await expect(button('重试监听')).toBeVisible();
    assert.equal((await info(created.id)).available,false);
    await new Promise(resolve=>portHolder.close(resolve));portHolder=null;
    await button('重试监听').click();await expect(button('重试监听')).toHaveCount(0);
    await expect.poll(async()=>(await info(created.id)).available,wait).toBe(true);
    await expect(field('本机接收地址')).toHaveValue(endpoint);
    await expect(keyInput()).toHaveCount(0);
    assert.equal(await deliver(endpoint,key,firstEvent),200);
    assert.equal(gateway.calls.length,calls);
    stage='history preferences stop and restore the receiver';
    await win.evaluate(()=>window.cognix.privacy.update({historyEnabled:false}));
    await expect(dialog()).toContainText('聊天历史已关闭，Webhook 接收已暂停');
    await expect(button('更换签名密钥')).toBeDisabled();
    await expect(button('重试监听')).toHaveCount(0);
    await assert.rejects(deliver(endpoint,key,firstEvent),{code:'ECONNREFUSED'});
    await win.evaluate(()=>window.cognix.privacy.update({historyEnabled:true}));
    await expect(button('更换签名密钥')).toBeEnabled();
    assert.equal(await deliver(endpoint,key,firstEvent),200);
    assert.equal(gateway.calls.length,calls);
    stage='pause, rotate and revoke';
    await button('暂停').click();await expect(button('启用任务')).toBeVisible();
    const second='retry-'+randomUUID();
    assert.equal(await deliver(endpoint,key,second),409);
    await button('更换签名密钥').click();await expect(keyInput()).toBeVisible();
    const next=await keyInput().inputValue();assert.ok(next.length>=32 && next!==key);
    assert.equal(await field('本机接收地址').inputValue(),endpoint);
    assert.equal(await deliver(endpoint,key,second),401);
    assert.equal(await deliver(endpoint,next,firstEvent),200);
    assert.equal(await deliver(endpoint,next,second),409);
    await button('已保存密钥').click();await expect(keyInput()).toHaveCount(0);
    await button('启用任务').click();await expect(button('暂停')).toBeVisible();
    assert.equal(await deliver(endpoint,next,second),202);
    await expect.poll(()=>runStatus(2),wait).toBe(true);
    await button('解绑 Webhook').click();await expect(button('绑定 Webhook')).toBeVisible();
    await expect(button('启用任务')).toBeDisabled();assert.equal((await info(created.id)).bound,false);
    await button('绑定 Webhook').click();await expect(keyInput()).toBeVisible();
    const replacement=await field('本机接收地址').inputValue();
    assert.notEqual(replacement,endpoint);
    assert.equal(await deliver(endpoint,next,'after-revocation'),401);
    stage='restoring enabled task in a fresh profile';
    const beforeRestore=gateway.calls.length;
    await close();await launch(target);
    async function restore() {
      await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});},backup);
      await win.evaluate(async()=>{const api=window.cognix.privacy;const preview=await api.previewImport();
        await api.restore({token:preview.token,conflicts:'skip'});});
    }
    await restore();await restore();
    let result=await list();
    assert.equal(result.tasks.length,1);assert.equal(result.runs.length,1);assert.equal(result.runs[0].source,'webhook');
    const imported=result.tasks[0];
    assert.equal(imported.needsBinding,true);assert.equal(imported.state,'paused');assert.ok(!imported.webhookBindingId);
    assert.equal((await info(imported.id)).bound,false);
    await win.evaluate(id=>window.cognix.schedules.openResult(id),result.runs[0].id);
    await expect(win.locator('#messages')).toContainText('SCHEDULE_FINISHED');
    await close();await launch(target);await open();
    await expect(button('绑定 Webhook')).toBeDisabled();await expect(button('启用任务')).toBeDisabled();
    result=await list();assert.equal(result.runs.length,1);assert.equal(gateway.calls.length,beforeRestore);
    stage='rebind execution target and a fresh sender in destination profile';
    await closeDialog();
    await win.evaluate(d=>window.cognix.providers.save(d),{id:'target-hook',name:'目标档案模型',
      protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}]});
    await open();await button('绑定执行目标').click();
    await field('执行智能体').selectOption('codex');await field('模型连接').selectOption('target-hook');
    await field('连接中的模型').selectOption(gateway.model);await field('工作区').selectOption('default');
    await button('绑定并保存').click();await expect(button('绑定 Webhook')).toBeEnabled();
    await expect(button('启用任务')).toBeDisabled();assert.equal((await list()).tasks[0].providerId,'target-hook');
    await button('绑定 Webhook').click();await expect(keyInput()).toBeVisible();
    const targetKey=await keyInput().inputValue(),targetEndpoint=await field('本机接收地址').inputValue();
    assert.ok(targetKey!==key && targetKey!==next);
    assert.notEqual(new URL(targetEndpoint).pathname,new URL(endpoint).pathname);
    const fresh='restored-'+randomUUID();
    assert.equal(await deliver(targetEndpoint,key,fresh),401);
    assert.equal(await deliver(targetEndpoint,targetKey,fresh),409);
    assert.equal(gateway.calls.length,beforeRestore);
    await button('启用任务').click();await expect(button('暂停')).toBeVisible();
    assert.equal(await deliver(targetEndpoint,targetKey,fresh),202);
    await expect.poll(()=>runStatus(2),wait).toBe(true);
    const destinationRun=(await list()).runs.find(r=>r.id!==result.runs[0].id);
    const destinationChat=await win.evaluate(async id=>(await window.cognix.loadState()).chats.find(c=>c.id===id),destinationRun.chatId);
    assert.equal(destinationChat.providerId,'target-hook');
    assert.ok(destinationChat.messages.find(m=>m.id===destinationRun.replyId).text.includes('SCHEDULE_FINISHED'));
    assert.equal(gateway.calls.length,beforeRestore+1);
    assert.deepEqual(gateway.errors,[]);assert.deepEqual(errors,[]);
    console.log('PASS: signed local webhook, duplicate delivery, fixed instructions, approved official Codex execution and artifact, port conflict and restart recovery, rotation, revocation, silent repeated backup restore and explicit rebind in a second profile.');
  } catch (error) {
    console.error('Stage:',stage,'Gateway calls:',gateway.calls.length,'Page errors:',errors);
    if (win && !win.isClosed()) console.error('Schedule status:',await win.locator('#scheduleStatus').textContent().catch(()=>''));
    throw error;
  } finally {
    if (portHolder?.listening) await new Promise(resolve=>portHolder.close(resolve));
    if (app) await app.close().catch(()=>{});
    await gateway.close();
    const created=await fs.realpath(dir);
    if (path.dirname(created)===temp && path.basename(created).startsWith('cognix-webhook-e2e-'))
      await fs.rm(created,{recursive:true,force:true,maxRetries:6,retryDelay:150});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

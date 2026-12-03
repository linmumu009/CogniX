'use strict';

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

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-task-runs-'));
  const gateway = await taskProvider();
  const exe = process.env.COGNIX_REVIEW_EXE;
  const codexHome = path.join(profile,'cli-home');
  const qwenRoot = path.resolve(process.env.COGNIX_VERIFY_QWEN_DIR || path.join(root,'build/provider-test-harnesses'),'qwen');
  const names = {ALLOW:'并行运行 A',DENY:'并行运行 B',ASK:'工具追问',SUB:'上游子任务',WAIT:'一次性 CLI 排队',CANCEL:'停止与恢复',FAIL:'失败与重试',EXIT:'退出时正在运行'};
  let app,win,stage='setup';
  const errors = [];
  const step = name => {stage=name; console.log('Checking '+name);};
  const btn = (name,scope=win) => scope.getByRole('button',{name,exact:true});
  const choose = key => win.locator('#sessions').getByRole('button',{name:names[key],exact:true}).click();
  const saved = () => win.evaluate(() => window.cognix.loadState());
  const replies = async key => (await saved()).chats.find(c => c.id === key).messages.filter(m => m.role === 'assistant');
  const current = async key => (await replies(key)).at(-1);
  const waitStatus = (key,status) => expect.poll(async () => (await current(key))?.status,wait).toBe(status);
  const waiting = (key,kind) => expect.poll(async () => (await current(key))?.timeline?.some(entry => entry.kind === kind && entry.status === 'waiting'),wait).toBe(true);
  const send = async key => {
    await choose(key);await win.locator('#prompt').fill('TASKCASE_'+key);
    await win.locator('#send').click();
  };
  const detail = async (page=win) => {
    await page.getByRole('button',{name:'运行记录',exact:true}).last().click();
    return page.locator('#taskDialog');
  };
  const closed = async (page=win) => {await page.locator('#closeTasks').click();};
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
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:true,notifications:true}));
    await launch();
    const provider = await win.evaluate(draft=>window.cognix.providers.save(draft),{
      id:'run-fixture',name:'验收模型',protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,
      models:[{id:gateway.model,name:gateway.model}]});
    await app.close();app=null;
    const chats=Object.entries(names).map(([key,title]) => ({id:key,title,draft:'',messages:[],
      harness:['WAIT','CANCEL'].includes(key) ? 'qwen' : 'codex',model:gateway.model,providerId:'run-fixture',
      providerRevision:provider.revision || '',cwd:'',headId:null,updated:Date.now()}));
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
    await send('ALLOW');await expect.poll(()=>count('ALLOW'),wait).toBe(2);
    await send('DENY');await waiting('DENY','approval');
    gateway.release('ALLOW');await waiting('ALLOW','approval');
    await expect(win.locator('#taskCount')).toContainText('2 待处理',wait);
    await notification('ALLOW','approval');
    await win.locator('#openTasks').click();
    await expect(win.locator('#taskDialog')).toContainText(names.ALLOW);
    await expect(win.locator('#taskDialog')).toContainText(names.DENY);
    await closed();
    const d=await detail();
    await expect(d).toContainText('核对测试输出');await expect(d).toContainText('cognix-approval-test.txt');
    await btn('拒绝本次',d).click();await expect(d).toContainText('已拒绝本次',wait);await closed();
    await waitStatus('DENY','done');
    assert.match(JSON.stringify(log('DENY','outputs').at(-1).output),/rejected by user/i);
    const marker=path.join(profile,'workspace','cognix-approval-test.txt');
    await assert.rejects(fs.access(marker));
    step('peer-window approval and turn guidance');
    await choose('ALLOW');
    const opened=app.waitForEvent('window');await win.keyboard.press('Control+Shift+n');
    const peer=await opened;await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window',wait);
    await peer.locator('#prompt').fill('VERIFY_GUIDE_IN_SAME_TURN');
    await peer.locator('#steerTurn').click();
    await expect.poll(async()=> (await current('ALLOW')).timeline.some(item=>item.kind==='steer'),wait).toBe(true);
    const pd=await detail(peer);await btn('允许本次',pd).click();
    await expect(pd).toContainText('已允许本次',wait);await closed(peer);
    await waitStatus('ALLOW','done');
    assert.match(JSON.stringify(log('ALLOW','outputs').at(-1).output),/Exit code: 0[\s\S]*COGNIX_SAFE_APPROVAL/);
    assert.ok(gateway.calls.some(c=>c.scenario==='ALLOW' && c.userText.includes('VERIFY_GUIDE_IN_SAME_TURN')));
    assert.equal((await fs.readFile(marker,'utf8')).replace(/^\uFEFF/,'').trim(),'COGNIX_SAFE_APPROVAL');
    await (await app.browserWindow(peer)).evaluate(w=>w.close());
    step('structured user question returned to the real harness');
    await send('ASK');await expect.poll(()=>count('ASK'),wait).toBe(1);
    await choose('DENY');gateway.release('ASK');await waiting('ASK','question');
    await notification('ASK','question');await choose('ASK');
    const question=await detail();
    await question.getByLabel('请选择验收颜色').fill('蓝色');await btn('提交答复',question).click();
    await expect(question).toContainText('已答复',wait);await closed();await waitStatus('ASK','done');
    assert.match(JSON.stringify(log('ASK','outputs').at(-1).output),/蓝色/);
    step('native Codex subagent and completed child result');
    await send('SUB');await waitStatus('SUB','done');
    const answers=gateway.calls.filter(c=>c.scenario==='SUB' && c.answer).map(c=>c.answer);
    assert.equal(answers[0],'SUB_FINISHED');
    assert.equal((await current('SUB')).text,answers.join('\n\n'));
    assert.match(JSON.stringify(log('SUB','outputs').at(-1).output),/CHILD_FINISHED/);
    assert.ok((await current('SUB')).timeline.some(item=>item.kind==='subtask' && item.detail.includes('CHILD_FINISHED')));
    const sub=await detail();await expect(sub).toContainText('CHILD_FINISHED');await closed();
    step('one-shot Qwen queue running in background');
    await send('WAIT');await expect.poll(()=>count('WAIT'),wait).toBe(1);
    await expect(win.locator('#steerTurn')).toBeHidden();await win.locator('#prompt').fill('TASKCASE_QUEUED');
    await win.locator('#queueFollowup').click();
    await expect.poll(async ()=>(await current('WAIT'))?.queuedFollowup?.text,wait).toBe('TASKCASE_QUEUED');
    await choose('DENY');gateway.release('WAIT');
    await expect.poll(async ()=>(await current('WAIT'))?.text,wait).toContain('QUEUED_FINISHED');
    await waitStatus('WAIT','done');
    assert.equal((await replies('WAIT')).length,2);
    assert.equal((await saved()).chats.find(c=>c.id==='WAIT').messages.filter(m=>m.role==='user' && m.text==='TASKCASE_QUEUED').length,1);
    step('cancellation and recovery of a queued message');
    await send('CANCEL');await expect.poll(()=>count('CANCEL'),wait).toBe(1);
    await win.locator('#prompt').fill('TASKCASE_RECOVER');
    await win.locator('#queueFollowup').click();
    await expect.poll(async ()=>(await current('CANCEL'))?.queuedFollowup?.text,wait).toBe('TASKCASE_RECOVER');
    await win.locator('#send').click();await waitStatus('CANCEL','cancelled');assert.equal(count('RECOVER'),0);
    const retry=await detail();await btn('发送排队追问',retry).click();
    await expect.poll(async ()=>(await current('CANCEL'))?.text,wait).toContain('RECOVER_FINISHED');
    await waitStatus('CANCEL','done');await closed();
    assert.equal((await saved()).chats.find(c=>c.id==='CANCEL').messages.filter(m=>m.role==='user' && m.text==='TASKCASE_RECOVER').length,1);
    step('failed reply and versioned retry');
    await send('FAIL');await expect.poll(()=>count('FAIL'),wait).toBe(1);
    await choose('ALLOW');gateway.release('FAIL');await waitStatus('FAIL','error');
    await notification('FAIL','error');await choose('FAIL');
    const original=(await current('FAIL')).id;
    await btn('重试回复').click();await btn('重试',win.locator('#modal')).click();
    await expect.poll(async ()=>(await current('FAIL'))?.text,wait).toContain('FAIL_FINISHED');
    await waitStatus('FAIL','done');assert.equal((await replies('FAIL')).find(row=>row.id===original).status,'error');
    step('shutdown and persistent run history');
    await send('EXIT');await waiting('EXIT','question');
    await app.close();app=null;
    await launch();
    assert.equal((await current('EXIT')).status,'cancelled');
    assert.ok((await current('EXIT')).timeline.some(i=>i.kind==='question' && i.outcome==='expired'));
    assert.ok((await current('ALLOW')).timeline.some(i=>i.kind==='approval' && i.outcome==='allow'));
    assert.ok((await current('DENY')).timeline.some(i=>i.kind==='approval' && i.outcome==='deny'));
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

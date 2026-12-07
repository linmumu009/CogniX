'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');
const {revealSidebarActions}=require('./sidebar-actions-fixture.cjs');

const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const {createRequire} = require('node:module');
const {bridgePaths} = require('../desktop/bridge.cjs');
const {providerEnvironment} = require('../desktop/provider-runtime.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');

async function verifyDesktop(dir,gateway,harnessDirectory) {
  const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
  const {_electron} = fromTests('playwright');
  const {expect} = fromTests('playwright/test');
  const profile = path.join(dir,'desktop'), managed = path.join(profile,'harnesses');
  await fs.mkdir(managed,{recursive:true});
  await fs.symlink(path.resolve(harnessDirectory,'qwen'),path.join(managed,'qwen'),'junction');
  await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:false,notifications:false}));
  await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'goals',
    chats:[{id:'goals',title:'Qwen 目标验收',harness:'qwen',messages:[],draft:'',headId:null}]}));
  const exe = process.env.COGNIX_REVIEW_EXE;
  let app, win;
  async function launch() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env:{...process.env,HOME:dir,USERPROFILE:dir,
        NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}});
    win = await app.firstWindow();
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main');
  }
  const latest = () => win.evaluate(async () => (await window.cognix.loadState()).chats.find(c => c.id === 'goals').messages.at(-1));
  async function goal(operation,objective) {
    await revealSidebarActions(win);
    await win.locator('#openTasks').click();
    await win.getByRole('button',{name:'管理 Qwen 持续目标',exact:true}).click();
    await win.locator('#goalOperation').selectOption(operation);
    if (objective) await win.locator('#goalObjective').fill(objective);
    await win.getByRole('button',{name:'放入对话草稿'}).click();
    await expect(win.locator('#prompt')).toHaveValue(['/goal',operation,objective].filter(Boolean).join(' '));
    await win.locator('#send').click();
  }
  try {
    await launch();
    await win.evaluate(draft => window.cognix.providers.save(draft),{
      id:'local-goals',name:'local-goals',baseUrl:gateway.baseUrl,protocol:'openai-chat',apiKey:gateway.apiKey,
      models:[{id:gateway.model,name:gateway.model}]});
    await app.close();app=null;await launch();
    await openAdvancedModelPicker(win);
    await win.getByLabel('模型连接',{exact:true}).selectOption('local-goals');
    await win.getByRole('button',{name:'应用',exact:true}).click();
    await goal('set','Report the local fixture status');
    await expect.poll(async () => (await latest())?.goalRecorded,{timeout:35000}).toBe(true);
    await expect.poll(() => gateway.requests.length,{timeout:35000}).toBe(1);
    const origin = (await latest()).goalSessionId;
    assert.ok(origin,'expected the native goal session before stopping');
    await win.locator('#send').click();
    await expect.poll(async () => (await latest())?.status).toBe('cancelled');
    await app.close();app=null;await launch();
    await goal('pause');
    await expect.poll(async () => (await latest())?.status,{timeout:90000}).toBe('done');
    assert.match((await latest()).text,/Goal paused/);
    assert.equal((await latest()).sessionId,origin);
    await goal('clear');
    await expect.poll(async () => (await latest())?.text,{timeout:25000}).toContain('Goal cleared');
    await expect.poll(async () => (await latest())?.status).toBe('done');
    assert.equal((await latest()).sessionId,origin);
    console.log('PASS: Qwen desktop goal creation, native stop, restart, pause and clear in the original session.');
  } catch (error) {
    if (win && !win.isClosed()) {
      const m = await latest().catch(() => null);
      console.error('Qwen goal desktop state:',m?.status,m?.note,m?.timeline?.map(s=>s.title),
        await win.locator('#notice').textContent().catch(()=>''));
      console.error('Qwen test composer:',await win.evaluate(() => ({
        prompt:$('prompt').value,draft:selected().draft,ready,pending:Boolean(activeIn(selected().id)),
        reservations:reservations.size,imports:jobsFor(selected()).length,
        questions:selected().messages.filter(m => m.role === 'user').map(m => m.text),
      })));
    }
    throw error;
  } finally {
    if (app) await app.close();
  }
}

async function verify() {
  const base = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(base,'cognix-qwen-goal-'));
  const gateway = await startProviderFixture('openai-chat');
  try {
    const exe = process.env.COGNIX_REVIEW_EXE;
    const paths = bridgePaths(root,Boolean(exe),exe ? path.join(path.dirname(exe),'resources') : '',dir);
    Object.assign(paths.env,{HOME:dir,USERPROFILE:dir,COGNIX_USER_HARNESS_DIR:
      process.env.COGNIX_VERIFY_QWEN_DIR || path.join(root,'build','provider-test-harnesses'),
      NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const env = providerEnvironment(paths,'qwen',gateway.model,{id:'test',revision:'v1',
      protocol:'openai-chat',apiKey:gateway.apiKey,baseUrl:gateway.baseUrl});
    const cwd = path.join(dir,'project');
    await fs.mkdir(cwd);
    const args = ['run','--harness','qwen','--provider-protocol','openai-chat','--model',gateway.model];
    let session;
    async function command(prompt,stopAtActive = false) {
      const startedSession = session;
      const child = spawn(paths.executable,session ? args.concat('--session',session) : args,
        {env,cwd,windowsHide:true,stdio:['pipe','pipe','pipe']});
      const events = [], messages = [];
      let stopped = false,timedOut = false;
      // Qwen 0.28.6 can spend up to 62 seconds reclaiming the transcript lock
      // after the previous process was stopped. Let the official CLI finish.
      const timeout = setTimeout(() => {timedOut=true;child.kill();},90000);
      const closed = new Promise((resolve,reject) => {child.once('error',reject);child.once('close',resolve);});
      const lines = readline.createInterface({input:child.stdout});
      lines.on('line',line => {
        const frame = JSON.parse(line);
        if (frame.type === 'error') messages.push(frame.text);
        if (frame.type !== 'record') return;
        const row = JSON.parse(frame.line);
        if (row.session_id) session = row.session_id;
        if (row.event?.type === 'goal_state') {
          events.push(row.event);
          if (stopAtActive && !stopped && row.event.goal_state?.goal?.status === 'active') {
            stopped=true;child.kill();
          }
        }
        if (typeof row.result === 'string') messages.push(row.result);
      });
      child.stderr.resume();
      child.stdin.on('error',() => {});
      child.stdin.end(prompt);
      try {
        const exitCode = await closed;
        assert.equal(timedOut,false,'Qwen timed out for '+prompt+': '+messages.join(' / '));
        if (stopAtActive) assert.ok(stopped,'Qwen did not report an active goal: '+messages.join(' / '));
        else assert.equal(exitCode,0,'Qwen failed for '+prompt+': '+messages.join(' / '));
        if (startedSession) assert.equal(session,startedSession,'Qwen returned a different session');
      } finally {clearTimeout(timeout);lines.close();}
      return {events,messages};
    }
    await command('Reply OK');
    assert.ok(session,'expected a journaled Qwen session');
    const initial = await command('/goal');
    assert.equal(initial.events.at(-1)?.goal_state.goal,null);
    const set = await command('/goal set Report the local fixture status',true);
    assert.equal(set.events[0]?.goal_state.goal.status,'active');
    const paused = await command('/goal pause');
    assert.equal(paused.events.at(-1)?.goal_state.goal?.status,'paused','Qwen pause result: '+JSON.stringify(paused));
    const cleared = await command('/goal clear');
    assert.equal(cleared.events.at(-1)?.goal_state.clearedGoal.goalId,set.events[0].goal_state.goal.goalId);
    console.log('PASS: Qwen native persistent goal state, stop, pause and clear via the Rust bridge.');
    if (process.argv.includes('--desktop')) {
      // Hold the native worker on its first inference. A fast local model
      // otherwise lets Qwen auto-pause before Windows receives the Stop click.
      let release;
      const gate = new Promise(resolve => {release = resolve;});
      const desktopGateway = await startProviderFixture('openai-chat','v1',gate);
      try { await verifyDesktop(dir,desktopGateway,paths.env.COGNIX_USER_HARNESS_DIR); }
      finally {release(); await desktopGateway.close();}
    }
  } finally {
    await gateway.close();
    if (path.dirname(dir) === base && path.basename(dir).startsWith('cognix-qwen-goal-'))
      await fs.rm(dir,{force:true,recursive:true,maxRetries:5,retryDelay:100});
  }
}

verify().catch(error => {console.error(error.message);process.exitCode = 1;});

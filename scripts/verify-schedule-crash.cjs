'use strict';

const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {promisify} = require('node:util');
const {startProviderFixture} = require('./provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const exec = promisify(execFile);

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-schedule-crash-'));
  const exe = process.env.COGNIX_REVIEW_EXE;
  const executablePath = exe || path.join(root,'build/electron-45.6.0/electron.exe');
  let release, app,win;
  const gate = new Promise(resolve => {release=resolve;});
  const endpoint = await startProviderFixture('openai-responses','v1',gate);
  const wait = {timeout:45000};
  async function launch() {
    app = await _electron.launch({executablePath,args:[...(exe ? [] : [root]),'--user-data-dir='+profile],
      env:{...process.env,CODEX_HOME:path.join(profile,'test-codex')},timeout:30000});
    win = await app.firstWindow();
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
  }
  const list = () => win.evaluate(() => window.cognix.schedules.list());
  const disk = name => fs.readFile(path.join(profile,name),'utf8').then(JSON.parse);

  // Only the clock in the isolated scheduler is controlled. Drive its real
  // wake handler and wait for a completed tick at that exact timestamp.
  async function wakeAt(ms) {
    await app.evaluate(({app,powerMonitor},stamp) => {
      if (!globalThis.scheduleTestClock) {
        const local = process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
        const {Schedules} = local('./desktop/schedules.cjs');
        const tick = Schedules.prototype.tick;
        const clock = globalThis.scheduleTestClock = {};
        Schedules.prototype.tick = async function() {
          const at = clock.now;
          this.now = () => clock.now;
          const records = await tick.call(this);
          clock.lastTick = at;
          return records;
        };
      }
      Object.assign(globalThis.scheduleTestClock,{now:stamp,lastTick:null});
      powerMonitor.emit('resume');
    },ms);
    await expect.poll(() => app.evaluate(() => globalThis.scheduleTestClock.lastTick),wait).toBe(ms);
  }

  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',notifications:false,tray:true}));
    await launch();
    const time = Math.ceil((Date.now()+120000)/60000)*60000;
    const token = 'COGNIX_SCHEDULE_CRASH_ONCE';
    const task = await win.evaluate(async details => {
      const api = window.cognix;
      const id = 'crash-fixture';
      await api.providers.save({id,name:'崩溃验收网关',protocol:'openai-responses',baseUrl:details.url,
        apiKey:details.key,models:[{id:details.model,name:details.model}]});
      const provider = (await api.providers.list()).find(row => row.id === id);
      return api.schedules.save({name:'崩溃恢复测试',prompt:details.token,harness:'codex',model:details.model,
        providerId:id,providerRevision:provider.revision,trigger:{type:'daily',timezone:'UTC',time:details.hhmm},missed:'latest'});
    },{url:endpoint.baseUrl,key:endpoint.apiKey,model:endpoint.model,token,hhmm:new Date(time).toISOString().slice(11,16)});
    assert.equal(task.nextAt,time);
    await wakeAt(time);
    await expect.poll(() => endpoint.requests.length,wait).toBe(1);
    assert.ok(JSON.stringify(endpoint.requests[0]).includes(token));
    await expect.poll(async () => (await list()).runs.find(r => r.taskId === task.id)?.status,wait).toBe('running');
    const persisted = await disk('schedules.json');
    const [run] = persisted.runs;
    assert.equal(run.source,'timer');assert.equal(run.dueAt,time);
    assert.equal(run.status,'running');assert.equal(run.finishedAt,null);
    const after = persisted.tasks[0].nextAt;
    assert.ok(after>time);
    const savedReply = async () => (await disk('conversations.json')).chats.find(c => c.id === run.chatId)
      ?.messages.find(m => m.id === run.replyId);
    assert.equal((await savedReply()).status,'pending');

    const child = app.process();
    const identity = await app.evaluate(({app}) => ({
      profile:app.getPath('userData'),pid:process.pid,parent:process.ppid,exe:process.execPath,
    }));
    assert.equal(path.resolve(identity.profile),path.resolve(profile));
    assert.equal((await fs.realpath(identity.exe)).toLowerCase(),(await fs.realpath(executablePath)).toLowerCase());
    // Playwright on Windows can return the launcher shell's ChildProcess.
    assert.ok(child.pid===identity.pid || child.pid===identity.parent,'Playwright must own this Electron process');
    assert.equal(child.exitCode,null);
    // Terminate only this verified test app and its children. No before-quit
    // handshake can finish the pending reply or cancel it cleanly.
    const crashed = app.waitForEvent('close',{timeout:30000});
    await Promise.all([crashed,exec(path.join(process.env.SystemRoot,'System32','taskkill.exe'),
      ['/T','/F','/PID',String(identity.pid)],{windowsHide:true,timeout:20000})]);
    app=null;release();
    assert.equal((await disk('schedules.json')).runs[0].status,'running');
    assert.equal((await savedReply()).status,'pending');
    await launch();
    const cold = await list();
    assert.equal(cold.runs.length,1);assert.equal(cold.runs[0].status,'interrupted');
    assert.equal(cold.runs[0].id,run.id);assert.equal(cold.tasks[0].nextAt,after);
    assert.equal((await savedReply()).status,'cancelled');
    for (const instant of [time-60000,time,time+60000]) {
      await wakeAt(instant);
      await win.evaluate(id => window.cognix.schedules.openResult(id),run.id);
      await expect(win.locator('#messages')).toContainText(token);
      assert.equal((await list()).runs.length,1);
    }
    assert.equal(endpoint.requests.length,1);
    // Hold the next occurrence at the real last-mile launch gate. Pause it
    // through public IPC after the renderer has requested its scheduled turn.
    await app.evaluate(({app},text) => {
      const local = process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
      const {ScheduleHost} = local('./desktop/schedule-host.cjs');
      const original = ScheduleHost.prototype.authorize;
      ScheduleHost.prototype.authorize = async function(owner,request) {
        if (request.prompt === text) {
          ScheduleHost.prototype.authorize=original;
          await new Promise(resolve => {globalThis.releasePausedSchedule=resolve;});
        }
        return original.call(this,owner,request);
      };
    },token);
    await wakeAt(after);
    await expect.poll(()=>app.evaluate(()=>typeof globalThis.releasePausedSchedule),wait).toBe('function');
    const next=(await list()).runs.find(row=>row.dueAt===after);
    assert.equal(next.status,'claimed');
    await win.evaluate(item => window.cognix.schedules.updateState({id:item.id,revision:item.revision,state:'paused'}),task);
    await app.evaluate(()=>globalThis.releasePausedSchedule());
    await expect.poll(async()=> {
      const chat=(await disk('conversations.json')).chats.find(c=>c.id===next.chatId);
      const status=chat?.messages.find(m=>m.id===next.replyId)?.status;
      return ['error','cancelled'].includes(status);
    },wait).toBe(true);
    assert.equal((await list()).runs.find(r=>r.id===next.id).status,'cancelled');
    assert.equal(endpoint.requests.length,1);
    console.log('PASS: one real Codex request at the controlled due minute. Forced test process-tree termination left a durable running claim and pending reply. Restart marked it interrupted; rollback, repeated wake and reading the result issued no additional requests. Pausing the next claimed timer before launch rejected its queued callback without contacting the gateway.');
  } finally {
    release();
    if (app) {
      await app.evaluate(()=>globalThis.releasePausedSchedule?.()).catch(()=>{});
      await app.close().catch(()=>{});
    }
    await endpoint.close();
    if (path.dirname(profile)===temp && path.basename(profile).startsWith('cognix-schedule-crash-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

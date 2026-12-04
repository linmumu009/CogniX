'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {profile} = require('./backup-fixture.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

async function verify() {
  const temp=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(temp,'cognix-schedule-restore-'));
  const dest=path.join(dir,'destination');
  const backup=path.join(dir,'export.cognix.json');
  const gateway=await startProviderFixture();
  let app,win;
  async function launch() {
    const exe=process.env.COGNIX_REVIEW_EXE;
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+dest],env:{...process.env,CODEX_HOME:path.join(dir,'cli')}});
    win=await app.firstWindow();
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:20000});
    await app.evaluate(({dialog},file) => {dialog.showOpenDialog=async () => ({canceled:false,filePaths:[file]});},backup);
  }
  const restore=() => win.evaluate(async () => {
    const api=window.cognix.privacy;
    const preview=await api.previewImport();
    return api.restore({token:preview.token,conflicts:'skip'});
  });
  const lockAndUnlock=() => app.evaluate(({powerMonitor}) => {
    powerMonitor.emit('lock-screen');powerMonitor.emit('unlock-screen');powerMonitor.emit('unlock-screen');powerMonitor.emit('resume');
  });
  const list=() => win.evaluate(() => window.cognix.schedules.list());
  try {
    const source=await profile(path.join(dir,'source'));
    let task,run;
    try {
      task=await source.schedules.save({name:'隔离验证',prompt:'Reply OK.',harness:'codex',model:gateway.model,
        providerId:'source-only',providerRevision:'source-revision',cwd:source.dataDirectory,
        trigger:{type:'unlock',timezone:'Asia/Shanghai'},missed:'skip'});
      [run]=await source.schedules.event(source.schedules.captureLock());
      await source.schedules.begin(run.id);
      const chatId='schedule-'+run.id, replyId='result-'+run.id;
      const chat={id:chatId,title:task.name,draft:'',harness:'codex',headId:replyId,
        messages:[{id:'q1',role:'user',parentId:null,text:task.prompt},{id:replyId,role:'assistant',parentId:'q1',
          status:'pending',text:'源档案生成中的回答',pendingRunId:run.id}]};
      await source.shared.commit({edits:[{id:chatId,create:chat}]});
      await source.schedules.link(run.id,{chatId,replyId});
      await source.backup.exportFile(backup);
    } finally {source.library.close();}
    await launch();
    await restore();await restore();
    let snapshot=await list();
    assert.equal(snapshot.tasks.length,1);assert.equal(snapshot.runs.length,1);
    const imported=snapshot.tasks[0], old=snapshot.runs[0];
    assert.equal(imported.state,'paused');assert.equal(imported.needsBinding,true);
    assert.equal(imported.providerId,'');assert.equal(imported.cwd,'');assert.equal(old.status,'interrupted');
    assert.notEqual(old.chatId,'schedule-'+run.id);
    await win.evaluate(id=>window.cognix.schedules.openResult(id),old.id);
    await expect(win.locator('#messages')).toContainText('源档案生成中的回答');
    await lockAndUnlock();
    await app.close();app=null;await launch();await lockAndUnlock();
    await assert.rejects(win.evaluate(task=>window.cognix.schedules.updateState({...task,state:'active'}),imported),/目标/);
    assert.equal((await list()).runs.length,1);assert.equal(gateway.routes.length,0);

    const row=await win.evaluate(async gateway=>{
      const api=window.cognix;
      await api.providers.save({id:'target-only',name:'目标档案网关',baseUrl:gateway.baseUrl,protocol:'openai-responses',
        apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}]});
      return (await api.providers.list()).find(row=>row.id==='target-only');
    },{baseUrl:gateway.baseUrl,model:gateway.model,apiKey:gateway.apiKey});
    const rebound=await win.evaluate(input=>window.cognix.schedules.save(input),
      {...imported,bind:true,providerId:row.id,providerRevision:row.revision,model:gateway.model});
    assert.equal(rebound.state,'paused');await lockAndUnlock();assert.equal(gateway.routes.length,0);
    await win.evaluate(task=>window.cognix.schedules.updateState({...task,state:'active'}),rebound);
    await lockAndUnlock();
    await expect.poll(async()=> (await list()).runs.find(r=>r.id!==old.id)?.status,{timeout:45000}).toBe('done');
    snapshot=await list();
    assert.equal(snapshot.runs.length,2);assert.equal(gateway.requests.length,1);
    await restore();
    assert.equal((await list()).tasks[0].providerId,'target-only');assert.equal(gateway.requests.length,1);
    console.log('PASS: repeated full restore, reading interrupted result and restart stay idle; explicit local rebinding and activation dispatch one real Codex request on simulated Windows unlock.');
  } finally {
    if(app) await app.close().catch(()=>{});
    await gateway.close();
    if(path.dirname(dir)===temp && path.basename(dir).startsWith('cognix-schedule-restore-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

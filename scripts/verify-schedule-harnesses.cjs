'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createRequire}=require('node:module');
const {startProviderFixture}=require('./provider-fixture.cjs');
const root=path.resolve(__dirname,'..');
const fromTests=createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=fromTests('playwright');
const {expect}=fromTests('playwright/test');

async function verify() {
  const temp=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(temp,'cognix-schedule-clis-'));
  const profile=path.join(dir,'profile'), workspace=path.join(profile,'workspace');
  const home=path.join(dir,'cli-home'), trust=path.join(home,'.gemini','trustedFolders.json');
  const gateways=[];
  const exe=process.env.COGNIX_REVIEW_EXE;
  const cases=[['qwen','openai-chat'],['gemini','gemini'],['stepcode','anthropic-messages']];
  let app;
  try {
    await fs.mkdir(workspace,{recursive:true});
    await fs.mkdir(path.dirname(trust),{recursive:true});
    await fs.writeFile(trust,JSON.stringify({[workspace]:'TRUST_FOLDER'}));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:true,notifications:false}));
    const env={...process.env,HOME:home,USERPROFILE:home,GEMINI_CLI_HOME:home,CODEX_HOME:path.join(home,'.codex'),
      GEMINI_CLI_NO_RELAUNCH:'true',GEMINI_CLI_TRUSTED_FOLDERS_PATH:trust,
      NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'};
    delete env.GEMINI_CLI_TRUST_WORKSPACE;
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env});
    const win=await app.firstWindow();
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:30000});
    const installed=await win.evaluate(()=>window.cognix.listHarnesses());
    let task,taskId;
    const chatIds=new Set();
    for (const [harness,protocol] of cases) {
      const cli=installed.find(row=>row.id===harness);
      assert.ok(cli?.available && cli.versionVerified,`${harness} bundled CLI unavailable or changed version`);
      const gateway=await startProviderFixture(protocol);
      gateways.push(gateway);
      const id='schedule-'+harness;
      const provider=await win.evaluate(async draft=>{
        await window.cognix.providers.save(draft);
        return (await window.cognix.providers.list()).find(row=>row.id===draft.id);
      },{id,name:harness,baseUrl:gateway.baseUrl,protocol,apiKey:gateway.apiKey,
        models:[{id:gateway.model,name:gateway.model}]});
      const marker='SCHEDULE_VERIFY_'+harness.toUpperCase();
      task=await win.evaluate(input=>window.cognix.schedules.save(input),{...task,name:'验证同一计划切换智能体',
        prompt:marker+' Reply OK without using tools.',harness,model:gateway.model,providerId:id,providerRevision:provider.revision,
        trigger:{type:'once',date:'2099-08-14',time:'15:00',timezone:'UTC'},missed:'skip'});
      if (taskId) assert.equal(task.id,taskId);
      taskId=task.id;
      const run=await win.evaluate(row=>window.cognix.schedules.manual(row.id,row.manualKey),task);
      const result=()=>win.evaluate(async runId=>(await window.cognix.schedules.list()).runs.find(r=>r.id===runId),run.id);
      await expect.poll(async()=>['done','failed','interrupted','cancelled'].includes((await result())?.status),
        {timeout:90000}).toBe(true);
      const saved=await result();
      assert.equal(saved.status,'done',harness+' '+saved.detail);
      const chat=await win.evaluate(async chatId=>(await window.cognix.loadState()).chats.find(c=>c.id===chatId),saved.chatId);
      assert.ok(!chatIds.has(chat.id));chatIds.add(chat.id);
      const reply=chat.messages.find(message=>message.id===saved.replyId);
      assert.equal(reply.harness,harness);assert.equal(reply.providerId,id);assert.equal(reply.model,gateway.model);
      assert.match(reply.text,/COGNIX-OK-\d+/);
      assert.ok(gateway.requests.some(request=>JSON.stringify(request).includes(marker)));
      assert.ok(gateway.routes.some(route=>route.method==='POST' && route.authorized));
      console.log(harness+' '+cli.version+' '+protocol+' PASS');
    }
    assert.equal((await win.evaluate(()=>window.cognix.schedules.list())).tasks.length,1);
  } finally {
    if (app) await app.close().catch(()=>{});
    await Promise.all(gateways.map(gateway=>gateway.close()));
    const created=await fs.realpath(dir);
    if (path.dirname(created)===temp && path.basename(created).startsWith('cognix-schedule-clis-'))
      await fs.rm(created,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

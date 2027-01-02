'use strict';

// node scripts/verify-managed-thread-assignments.cjs <managed library> [<library>...]
// Use the same publisher samples as --channels. Two fresh desktop profiles
// suffice for the entire matrix. All model traffic uses local fixtures.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {inventory,samples}=require('./verify-project-thread-pairs.cjs');
const {prepareDesktop,readDesktop,expect}=require('./verify-project-thread-desktop.cjs');
const {startProviderFixture}=require('./provider-fixture.cjs');

// The first entry of each row is the parent. Each available build gets a
// turn as parent and each agent also receives a separately addressed brief.
// For recovery rows the last agent alone receives a synthetic HTTP 400.
const plans=[
  {
    assignments:[
      ['codex','zcode','deepseek','gemini','antigravity'],
      ['stepcode','codex','qwen','claude'],
      ['zcode','stepcode','antigravity'],
      ['gemini','qwen','zcode'],
      ['qwen','claude','codex'],
      ['claude','zcode','deepseek'],
    ],
    recovery:[['qwen','deepseek','codex'],['codex','zcode','claude'],['antigravity','gemini','qwen']],
  },
  {
    assignments:[
      ['deepseek','codex','qwen','claude','gemini'],
      ['antigravity','deepseek','gemini'],
      ['gemini','codex','claude'],
      ['qwen','gemini','antigravity'],
      ['codex','zcode','deepseek'],
      ['claude','codex','qwen'],
    ],
    recovery:[['zcode','qwen','deepseek']],
  },
];

async function configure(win,routes) {
  return win.evaluate(async routes=>{
    await detect();
    state.projectCatalog=await api.projectsChange({type:'create',name:'分工验证'});
    for (const {id,harness,version,model,protocol,baseUrl,apiKey} of routes) {
      const d=availability.get(harness);
      if (!d?.available || !d.cognixInstalled || d.version!==version)
        throw Error('Unexpected managed build of '+harness+' '+version);
      await api.providers.save({id:'split-'+id,name:'Split '+id,protocol,apiKey,baseUrl,models:[{id:model}]});
    }
    await refreshProviderConnections();
    for (const {harness,model} of routes.filter(r=>r.harness===r.id)) {
      const providerId='split-'+harness;
      state.modelDefaults[harness]={harness,providerId,model,providerRevision:chatConnection(providerId).revision};
    }
    await save(true);
    return state.projectCatalog.projects[0].id;
  },routes);
}

// Only rotate a synthetic key in the disposable profile. Restore the same
// fixture before the next request, keeping the name, model and URL identical.
async function rotateConnection(win,key,gateway) {
  await win.evaluate(async ({key,apiKey})=>{
    const {id,name,protocol,baseUrl,models,revision}=chatConnection('split-'+key);
    const draft={id,name,protocol,baseUrl,models:models.map(({id})=>({id}))};
    await api.providers.save({...draft,clearKey:true},id);
    const next=await api.providers.save({...draft,apiKey},id);
    await refreshProviderConnections();
    if (next.revision===revision || next.revision!==chatConnection(id).revision)
      throw Error('Failed to rotate the fixture connection');
    if (state.modelDefaults[key]?.providerId===id) {
      state.modelDefaults[key].providerRevision=next.revision;
      await save(true);
    }
  },{key,apiKey:gateway.apiKey});
}

async function pickModel(model,id) {
  const label=(await model.locator('option').allTextContents()).find(text=>text.startsWith('Split '+id+' / '));
  assert.ok(label,'Missing compatible provider '+id);
  await model.selectOption({label});
}

async function reselect(win,submit,task,key='') {
  const model=win.locator('#threadModel'+key);
  const confirm=win.locator('.thread-confirm input');
  await expect(model).toHaveValue('');
  await expect(win.locator('#threadSendHelp')).toContainText('请重新选择模型');
  await confirm.check();
  await expect(submit).toBeDisabled();
  await pickModel(model,task.id);
  await expect(confirm).not.toBeChecked();
  await confirm.check();
  await expect(submit).toBeEnabled();
}

async function review(win,tasks,planner) {
  const same=tasks.every(t=>t.harness===tasks[0].harness);
  if (planner) {
    await win.locator('#prompt').fill('/team 新开'+tasks.length+'个线程，用不同智能体，最后一人核对第一人的答复');
    await win.locator('#prompt').press('Enter');
    await expect(win.locator('#threadAdvisorModel option:checked')).toContainText('Split '+planner+' / ');
    await win.locator('#threadGenerate').click();
    await expect(win.locator('#threadFrom'+(tasks.length-1)+'-1')).toBeChecked();
  } else {
    await win.locator('#projectThreadShortcut').click();
    await win.locator('#threadCount').selectOption(String(tasks.length));
    if (same) {
      await expect(win.locator('#threadDistinct')).not.toBeChecked();
      await win.locator('#threadRoute').selectOption(tasks[0].harness);
    } else await win.locator('#threadDistinct').check();
    await win.locator('#threadMode button').last().click();
  }
  for (const [index,{id,harness,fields}] of tasks.entries()) {
    const key=index || '';
    if (planner) await expect(win.locator('#threadRoute'+key)).toHaveValue(harness);
    else if (!same) await win.locator('#threadRoute'+key).selectOption(harness);
    const prefix='Split '+id+' / ';
    const model=win.locator('#threadModel'+key);
    if (same) await pickModel(model,id);
    await expect(model.locator('option:checked')).toContainText(prefix);
    if (!planner) await win.locator('.thread-card').nth(index).locator('summary').click();
    for (const [field,text] of Object.entries(fields)) {
      if (planner && field!=='Material') await expect(win.locator('#thread'+field+key)).toHaveValue(text);
      else await win.locator('#thread'+field+key).fill(text);
    }
  }
  const place=win.locator('#threadPlacement');
  await expect(place).toHaveValue('copy');
  // Some Step Code builds have no verified approval mode. Only accept
  // sequential execution after the UI explicitly blocks a parallel launch.
  if ((await win.locator('#threadSendHelp').innerText()).includes('无法核验权限模式')) {
    assert.ok(tasks.some(t=>t.harness==='stepcode'));
    await expect(win.locator('.thread-form button[type=submit]')).toBeDisabled();
    await place.selectOption('serial');
  }
  const confirm=win.locator('.thread-confirm input');
  if (await confirm.isVisible()) await confirm.check();
  return place.inputValue();
}

async function completed(win,count) {
  await expect.poll(async()=>{
    const s=await readDesktop(win);
    return s.count===count && s.status && s.status!=='pending';
  },{timeout:105000,intervals:[200,400,700]}).toBe(true);
  const s=await readDesktop(win);
  assert.equal(s.status,'done',s.note);
  return s;
}

async function send(win,submit) {
  // On a cold profile, resolving the managed binaries and persisting new
  // workspaces can take longer than Playwright's default assertion timeout.
  if (await submit.textContent()==='审阅计划') {
    await submit.click();
    await expect(win.locator('.thread-plan-review')).toBeVisible();
    await expect(submit).toContainText('批准并执行');
  }
  await submit.click();
  try {await expect(submit).toBeHidden({timeout:30000});}
  catch (error) {
    console.error('Dispatch did not close',await win.locator('#threadSendHelp').textContent().catch(()=>''));
    throw error;
  }
}

function verifyBrief(request,assigned,tasks) {
  const body=JSON.stringify(request);
  for (const t of tasks) for (const [field,text] of Object.entries(t.fields))
    assert.equal(body.includes(text),t===assigned,assigned.id+' received incorrect '+field+' from '+t.id);
}

async function exercise(win,projectId,gateways,[parent,...ids],reject=false) {
  const source=await win.evaluate(async ({parent,projectId})=>{
    const c=createChat({...state.modelDefaults[parent],harness:parent,projectId});
    c.title='验证 '+parent;
    state.chats.unshift(c);
    openChat(c.id);
    await save(true);
    return c.id;
  },{parent,projectId});
  const tasks=ids.map(id=>({id,harness:id.replace(/-second$/,''),fields:Object.fromEntries(['Prompt','Role','Deliverable','Material']
    .map(field=>[field,id+'-'+field+'-'+randomUUID()]))}));
  const counts=()=>Object.fromEntries(Object.entries(gateways).map(([id,g])=>[id,g.requests.length]));
  const before=counts();
  const submit=win.locator('.thread-form button[type=submit]');
  await review(win,tasks);
  await expect(submit).toBeEnabled();
  await win.keyboard.press('Escape');
  await expect(submit).toBeHidden();
  assert.deepEqual(counts(),before);
  const planned=!reject && !ids[1].endsWith('-second');
  if (planned) {
    gateways[parent].planOnce(input=>{
      const spec=input.tools[0],name=spec.name || spec.function?.name || spec.functionDeclarations?.[0].name;
      const prompt=input.input || input.messages?.[0]?.content || input.contents[0].parts[0].text;
      const data=JSON.parse(prompt.split('\n').at(-1));
      assert.equal(name,'cognix_propose_plan');
      assert.equal(data.constraints.count,tasks.length);
      assert.ok(data.constraints.distinct);
      assert.doesNotMatch(prompt,/127\.0\.0\.1|split-|fixture-[a-f0-9]{8}-/);
      return {name,args:{tasks:tasks.map(({harness,fields},i)=>({
        route:data.list_models.find(r=>r.agent===harness).route,
        prompt:fields.Prompt,role:fields.Role,deliverable:fields.Deliverable,
        ...(i===tasks.length-1 && {after:[1]}),
      }))}};
    });
    before[parent]++;
  }
  const mode=await review(win,tasks,planned ? parent : undefined);
  if (ids[1]==='codex-second') {
    const firstModel=await win.locator('#threadModel').inputValue();
    // Repeat the stale review, including hiding and restoring the second
    // card. The first provider must never become the second card's default.
    for (let pass=0;pass<2;pass++) {
      await rotateConnection(win,ids[1],gateways[ids[1]]);
      await submit.click();
      await expect(win.locator('#threadSendHelp')).toContainText('消息尚未发送');
      await win.locator('.thread-form button').filter({hasText:'重新确认'}).click();
      await expect(win.locator('#threadModel1')).toHaveValue('');
      await win.locator('#threadCount').selectOption('1');
      await win.locator('#threadCount').selectOption('2');
      await expect(win.locator('#threadModel')).toHaveValue(firstModel);
      await expect(win.locator('#threadPrompt1')).toHaveValue(tasks[1].fields.Prompt);
      await reselect(win,submit,tasks[1],'1');
    }
  }
  assert.deepEqual(counts(),before);
  const failed=reject && ids.at(-1);
  if (failed) gateways[failed].rejectGenerations(true);
  await send(win,submit);
  const first=await completed(win,2);
  assert.equal(first.id,source);
  assert.deepEqual(first.linked.map(r=>r.harness),tasks.map(t=>t.harness));
  const after=counts();
  const expected={...before,[parent]:before[parent]+1};
  for (const [index,task] of tasks.entries()) {
    const {id}=task;
    const r=first.linked[index];
    assert.equal(r.status,id===failed?'error':'done',id);
    assert.equal(r.provider,'split-'+id);
    assert.equal(r.projectId,projectId);
    assert.ok(after[id]>before[id]);
    expected[id]=id===failed?after[id]:before[id]+1;
    verifyBrief(gateways[id].requests.slice(before[id]),task,tasks);
    if (planned) assert.equal(JSON.stringify(gateways[id].requests.at(-1)).includes('COGNIX-OK-'+ids[0]+'-END'),
      index===tasks.length-1,'Only the approved dependent may receive the first reply');
    await expect(win.locator('#sidebar [data-chat-id="'+r.id+'"]').first()).toBeVisible();
  }
  assert.deepEqual(after,expected,'An unrelated provider was called or a task was duplicated');
  if (mode==='copy') {
    const markers=await win.evaluate(()=>CognixProjectThreads.describe(selected(),selected().messages.at(-1))
      .map(r=>r.chat.threadWorkspace));
    assert.ok(markers.every(marker=>marker?.mode==='copy' && marker.id));
    assert.equal(new Set(markers.map(marker=>marker.id)).size,ids.length);
  }
  expected[parent]++;
  if (failed) {
    gateways[failed].rejectGenerations(false);
    const retry=win.locator('.thread-receipt [data-thread-control^="retry-"]').last();
    await retry.click();
    await expect(win.locator('#threadCount')).toHaveValue('1');
    await expect(win.locator('#threadRoute')).toHaveValue(failed);
    await expect(win.locator('#threadModel option:checked')).toContainText('Split '+failed);
    for (const [key,text] of Object.entries(tasks.at(-1).fields)) await expect(win.locator('#thread'+key)).toHaveValue(text);
    await expect(submit).toBeDisabled();
    await win.keyboard.press('Escape');
    await expect(submit).toBeHidden();
    assert.deepEqual(counts(),after);
    await rotateConnection(win,failed,gateways[failed]);
    await retry.click();
    await reselect(win,submit,tasks.at(-1));
    assert.deepEqual(counts(),after);
    await send(win,submit);
    expected[failed]++;
  } else {
    await win.locator('.thread-receipt [data-thread-control^="summary-"]').last().click();
    await win.locator('#modal .dialog-btn.primary').click();
  }
  const last=await completed(win,4);
  assert.deepEqual(counts(),expected,'Unexpected model calls during recovery');
  assert.equal(last.id,source);
  if (failed) {
    const [kept,replaced]=last.linked;
    assert.deepEqual(kept,first.linked[0]);
    assert.notEqual(replaced.id,first.linked[1].id);
    assert.notEqual(replaced.replyId,first.linked[1].replyId);
    assert.equal(replaced.harness,failed);
    verifyBrief(gateways[failed].requests.at(-1),tasks.at(-1),tasks);
  } else assert.deepEqual(last.linked,first.linked);
  const report=JSON.stringify(gateways[parent].requests.at(-1));
  assert.equal(new Set([last.session,...last.linked.map(r=>r.session)]).size,ids.length+1);
  for (const [i,r] of last.linked.entries()) {
    assert.equal(r.status,'done');
    assert.ok(r.session && r.replyId && report.includes(r.replyId) && report.includes(r.answer));
    assert.ok(r.answer.includes('COGNIX-OK-'+ids[i]+'-END'));
  }
  for (const gateway of Object.values(gateways)) {
    assert.ok(gateway.routes.every(route=>route.authorized));
    assert.ok(!report.includes(gateway.apiKey));
  }
  console.log('PASS',parent,'→',ids.join(', '),mode,failed?'retry only '+failed:planned?'planned + dependent + summary':'summary only');
}

async function verifyProfile(builds,plan,dir) {
  const {launch,paths,profile}=await prepareDesktop(dir,builds);
  const gateways={},routes=[],errors=[];
  let app;
  try {
    for (const {harness,version,model,protocol} of builds) {
      for (const id of [harness,harness+'-second']) {
        const gateway=gateways[id]=await startProviderFixture(protocol,undefined,undefined,'COGNIX-OK-'+id+'-END',{id:model});
        routes.push({id,harness,version,model,protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey});
      }
    }
    app=await launch();
    const win=await app.firstWindow({timeout:30000});
    win.setDefaultTimeout(30000);
    win.on('pageerror',error=>errors.push(error.message));
    await expect(win.locator('#startup')).toBeHidden({timeout:45000});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1440,910));
    const projectId=await configure(win,routes);
    await fs.writeFile(paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH,JSON.stringify({
      [path.join(profile,'project-workspaces',projectId)]:'TRUST_FOLDER',
      [path.join(profile,'thread-workspaces')]:'TRUST_FOLDER',
    }));
    for (const row of [...plan.assignments,...plan.recovery]) {
      console.log('Testing',row.map(id=>builds.find(b=>b.harness===id).key).join(' '));
      await exercise(win,projectId,gateways,row,plan.recovery.includes(row));
      assert.deepEqual(errors,[]);
    }
    // The same agent and model name must still target two independent
    // providers. Use each published channel once, with a third connection
    // for the coordinator so a misrouted request is immediately visible.
    for (const [id] of plan.assignments) {
      console.log('Testing two providers with identical model IDs',builds.find(b=>b.harness===id).key);
      await exercise(win,projectId,gateways,[id==='codex'?'claude':'codex',id,id+'-second']);
      assert.deepEqual(errors,[]);
    }
  } finally {
    await app?.close().catch(()=>app.process()?.kill('SIGKILL'));
    await Promise.allSettled(Object.values(gateways).map(g=>g.close()));
  }
}

async function verify(libraries) {
  const groups=await inventory(libraries,true);
  const temp=await fs.realpath(process.platform==='darwin'?'/tmp':os.tmpdir());
  const coverage=new Set();
  for (const [slot,plan] of plans.entries()) {
    const builds=groups.map(group=>group.find(row=>row.version===(samples[row.harness][slot] || samples[row.harness][0])));
    for (const [parent] of plan.assignments) coverage.add(builds.find(b=>b.harness===parent).key);
    const dir=await fs.mkdtemp(path.join(temp,'cx-as-'));
    try {await verifyProfile(builds,plan,dir);}
    finally {
      assert.equal(await fs.realpath(dir),dir);
      assert.equal(path.dirname(dir),temp);
      assert.match(path.basename(dir),/^cx-as-[a-zA-Z0-9]{6}$/);
      await fs.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:500});
    }
  }
  assert.deepEqual(coverage,new Set(groups.flat().map(b=>b.key)));
  console.log('Managed assignment and selective retry checks passed on',process.platform,process.arch);
}

if (require.main===module) verify(process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
module.exports={verify};

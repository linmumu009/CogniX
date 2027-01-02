'use strict';

// Use via verify-project-threads.cjs --batch-controls. The only CLI substitute
// is the existing in-process transport fixture. Use an isolated desktop profile.
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {execFile}=require('node:child_process');
const run=require('node:util').promisify(execFile);

module.exports=async function({app,win,expect,source,runLog,stateOf,complete,checked,finish,profile}) {
  const out=path.join(__dirname,'../build/p0-qa');
  await fs.mkdir(out,{recursive:true});
  win.setDefaultTimeout(8500);
  const shot=async name=>win.screenshot({path:path.join(out,name+'.png')});
  const input=win.locator('#prompt');
  const submit=win.locator('.thread-form button[type=submit]');
  const receipt=id=>win.locator('[data-id="'+id+'"] .thread-receipt').last();
  const action=(name,id)=>receipt(id).locator('[data-thread-control="'+name+'-'+id+'"]');
  const pending=()=>app.evaluate(()=>globalThis.threadQA.pending.size);
  const wait=async n=>expect.poll(pending,{timeout:10000}).toBe(n);
  const confirm=()=>win.locator('#modal .dialog-actions button').last().click();
  const approve=async()=>{
    if (await submit.textContent()!=='审阅计划') return;
    const before=(await runLog()).length;
    await submit.click();
    await expect(win.locator('.thread-plan-review')).toBeVisible();
    await expect(submit).toContainText('批准并执行');
    assert.equal((await runLog()).length,before);
  };
  const send=async()=>{
    await expect(submit).toBeEnabled();
    await approve();
    await submit.click();
    try {await expect(win.locator('.thread-form')).toBeHidden({timeout:6000});}
    catch(error) {console.error('Form:',await win.locator('#threadSendHelp').textContent());throw error;}
  };
  const announce=async text=>{await input.fill(text);await input.press('Enter');};
  const assign=async (tasks,include)=>{
    await win.evaluate(intent=>CognixProjectThreadUI.compose(selected(),undefined,intent),
      {count:tasks.length,split:true,placement:'copy',tasks,include,distinct:Boolean(include)});
    await send();
  };
  const control=async (id,kind,extra={})=>app.evaluate((_,{id,kind,extra})=>{
    const run=globalThis.threadQA.pending.get(id);
    if (kind==='emit') run.emit(extra);
    else run.finish(kind,extra.text);
  },{id,kind,extra});
  const size=async(w,h)=>app.evaluate(({BrowserWindow},[w,h])=>BrowserWindow.getAllWindows()[0].setContentSize(w,h),[w,h]);
  const fit=()=>win.evaluate(()=>[...document.querySelectorAll('.thread-form,.thread-fields,.thread-receipt,.thread-card, .thread-commands')].
    filter(n=>n.clientWidth && n.scrollWidth>n.clientWidth+2).map(n=>[n.className,n.scrollWidth,n.clientWidth]));
  await size(1340,960);
  const command='用 Codex 和 Claude Code 新建两个线程，分别让前者写提纲、后者核对数据';
  await source('codex');
  await announce(command);
  await expect(win.locator('#threadPrompt')).toHaveValue('写提纲');
  await expect(win.locator('#threadPrompt1')).toHaveValue('核对数据');
  await expect(win.locator('#threadRoute')).toHaveValue('codex');
  await expect(win.locator('#threadRoute1')).toHaveValue('claude');
  await expect(win.locator('#threadPlacement')).toHaveValue('copy');
  await shot('assignments');
  assert.deepEqual(await fit(),[]);
  await win.locator('#threadRoute1').selectOption('codex');
  await expect(submit).toBeDisabled();
  await win.locator('#threadRoute1').selectOption('claude');
  await expect(submit).toBeDisabled();
  await win.keyboard.press('Escape');
  assert.equal((await runLog()).length,0);
  await expect(input).toHaveValue(command);
  const folders=()=>fs.readdir(path.join(profile,'thread-workspaces')).catch(e=>{
    if (e.code!=='ENOENT') throw e;
    return [];
  });
  const originalFolders=await folders();
  for (const stage of ['probe','workspace']) {
    await announce(command);
    await app.evaluate((_,name)=>{globalThis.threadQA.pauseAt=name;},stage);
    await approve();
    await submit.click();
    try {
      await expect.poll(()=>app.evaluate(()=>Boolean(globalThis.threadQA.continue))).toBe(true);
      await expect(win.locator('#threadSendHelp')).toContainText(stage==='probe'?'正在核对本次参与的智能体':'正在准备工作目录');
      if (stage==='workspace') {
        assert.ok((await folders()).length>originalFolders.length);
        await win.keyboard.press('Escape');
      } else await win.locator('.thread-form').getByRole('button',{name:'取消'}).click();
      await expect(win.locator('.thread-form')).toBeHidden();
    } finally {await app.evaluate(()=>globalThis.threadQA.continue?.());}
    await expect.poll(()=>win.evaluate(()=>reservations.size)).toBe(0);
    await expect.poll(folders).toEqual(originalFolders);
    await expect(input).toHaveValue(command);
    assert.equal((await runLog()).length,0);
  }
  console.log('Cancelling during live checks and after staging copies preserved the draft and started no turns.');
  await announce(command);
  await send();
  const group=await complete();
  assert.deepEqual(await app.evaluate(()=>globalThis.threadQA.lastProbe),['codex','claude']);
  assert.equal(group.linked.length,2);
  const starts=await runLog();
  const codex=starts.find(r=>r.harness==='codex' && !r.parent);
  const claude=starts.find(r=>r.harness==='claude');
  assert.equal(codex.prompt,'写提纲');
  assert.equal(claude.prompt,'核对数据');
  assert.equal(starts.length,3);
  assert.ok(starts[2].parent);
  assert.equal(new Set(starts.map(r=>r.cwd)).size,3);
  assert.ok(starts.every(r=>r.managed==='1' && !r.external));
  await expect(receipt(group.reply.id).locator('.thread-totals')).toContainText('成功 2');
  await expect(receipt(group.reply.id).locator('.thread-usage summary')).toContainText('已上报 80 token · 1 次未上报');
  assert.ok(group.reply.threadRunId && group.reply.threadLaunchedAt);
  await shot('receipt');
  const directory=starts[2].cwd;
  console.log('Reviewed roster, exact per-agent prompts and three independent working directories passed.');

  await source('qwen');
  await announce('新建两个线程，第二个让 Gemini CLI 核对数据，第一个让 Codex 写提纲');
  await expect(win.locator('#threadRoute')).toHaveValue('codex');
  await expect(win.locator('#threadRoute1')).toHaveValue('gemini');
  await expect(win.locator('#threadPrompt')).toHaveValue('写提纲');
  await expect(win.locator('#threadPrompt1')).toHaveValue('核对数据');
  await win.keyboard.press('Escape');
  await announce('新建两个线程，一个负责写提纲，另一个负责查资料');
  await expect(win.locator('#threadPrompt')).toHaveValue('写提纲');
  await expect(win.locator('#threadPrompt1')).toHaveValue('查资料');
  await win.keyboard.press('Escape');
  await announce('用 Codex 和千问新建两个线程，第一个让千问写提纲，第二个让 Codex 写摘要');
  await expect(win.locator('#threadPrompt')).toHaveValue('');
  await expect(submit).toBeDisabled();
  await win.keyboard.press('Escape');
  await announce('用 Codex 和 Claude Code 新建两个线程，分别让前者写提纲、前者核对数据');
  await expect(win.locator('#threadPrompt')).toHaveValue('');
  await expect(submit).toBeDisabled();
  await win.keyboard.press('Escape');
  assert.equal((await runLog()).length,3);

  await source('codex');
  await checked('[hold]',{count:2});
  await wait(2);
  const approval=(await runLog()).at(-1).runId;
  await control(approval,'emit',{type:'request',kind:'approval',requestId:'qa-approval',title:'Requires permission',decisions:['allow','deny']});
  const active=(await stateOf()).reply.id;
  await expect(receipt(active).locator('.thread-totals')).toContainText('待批准或补充 1');
  await expect(receipt(active).locator('.thread-totals')).toContainText('运行中 1');
  await win.evaluate(()=>{
    const run=activeIn(selected().id);
    onEvent({type:'status',runId:run.id,threadWaitTimedOut:true,text:'仍在等待'});
  });
  const waitNote=receipt(active).locator('.thread-wait-note');
  await expect(waitNote).toHaveText('仍在等待');
  await shot('approval');
  await expect(action('wait',active)).toBeEnabled();
  await expect(win.locator('#send')).toHaveAttribute('aria-label','停止等待，独立线程继续执行');
  await win.locator('#send').click();
  await expect.poll(async()=>(await stateOf()).reply.status).toBe('cancelled');
  await expect(waitNote).toHaveText('已停止等待');
  await expect(win.locator('#message-'+active+'-state')).toContainText('原对话已停止');
  await wait(2);
  await shot('stopped-wait');
  await action('all',active).click();
  await win.keyboard.press('Escape');
  await wait(2);
  await action('all',active).click();
  await confirm();
  await wait(0);
  await expect.poll(async()=>(await stateOf()).linked.map(r=>r.status)).toEqual(['cancelled','cancelled']);
  await expect(receipt(active).locator('.thread-totals')).toContainText('已停止 2');
  await expect(waitNote).toHaveCount(0);
  await shot('stopped-all');
  console.log('Wait cancellation left both turns active, exact batch cancellation settled both receipts.');

  const failedParent=await source('qwen');
  await assign([{prompt:'keep the success'},{prompt:'[error]'}],['qwen','codex']);
  const partial=await complete();
  assert.deepEqual(partial.linked.map(r=>r.status),['done','error']);
  const old=partial.reply.id;
  const outcome=win.locator('[data-id="'+old+'"] .thread-incomplete');
  await expect(outcome).toHaveText('部分完成 · 成功 1/2 · #2 Codex 失败');
  assert.ok(await outcome.evaluate(n=>n.nextElementSibling?.matches('.message-content')));
  await expect(receipt(old).locator('.thread-totals')).toContainText('成功 1');
  await expect(receipt(old).locator('.thread-totals')).toContainText('失败 1');
  await expect(action('retry',old)).toBeEnabled();
  await shot('partial-failure');
  await checked('later independent follow-up',{targetChatId:partial.linked[0].id});
  const followup=await complete();
  const beforeRetry=(await runLog()).length;
  // Reproduce a restored task with no portable path. Generic confirmation
  // must not allow a formerly file-based task to run in an empty folder.
  const restored=await win.evaluate(id=>{
    const question=state.chats.find(c=>c.id===id).messages[0];
    const prior=question.threadTask;
    question.threadTask={prompt:question.text,needsFiles:true};
    return prior;
  },partial.linked[1].id);
  await action('retry',old).click();
  await win.locator('.thread-confirm input').check();
  await expect(win.locator('#threadSendHelp')).toContainText('重新选择项目材料');
  await expect(submit).toBeDisabled();
  await win.keyboard.press('Escape');
  await win.evaluate(({id,prior})=>{
    const question=state.chats.find(c=>c.id===id).messages[0];
    if (prior) question.threadTask=prior;
    else delete question.threadTask;
  },{id:partial.linked[1].id,prior:restored});
  assert.equal((await runLog()).length,beforeRetry);
  await action('retry',old).click();
  await expect(win.locator('#threadPrompt')).toHaveValue('[error]');
  await expect(win.locator('#threadRoute')).toHaveValue('codex');
  await expect(submit).toBeDisabled();
  await win.locator('#threadPrompt').fill('recover only the failed task');
  await win.locator('.thread-confirm input').check();
  await send();
  const recovered=await complete();
  assert.equal(recovered.source,failedParent);
  assert.deepEqual(recovered.linked.map(r=>r.status),['done','done']);
  assert.equal(recovered.linked[0].replyId,partial.linked[0].replyId);
  assert.notEqual(recovered.linked[0].replyId,followup.linked[0].replyId);
  assert.notEqual(recovered.linked[1].id,partial.linked[1].id);
  const retry=(await runLog()).slice(beforeRetry);
  assert.equal(retry.length,2);
  assert.equal(retry[0].prompt,'recover only the failed task');
  assert.equal(retry[0].harness,'codex');
  assert.ok(retry[1].parent && retry[1].prompt.includes(partial.linked[0].replyId) &&
    !retry[1].prompt.includes(followup.linked[0].replyId));
  await expect(action('retry',old)).toHaveCount(0);
  await action('summary',recovered.reply.id).click();
  await confirm();
  await expect.poll(async()=>(await runLog()).length).toBe(beforeRetry+3);
  const summary=await complete();
  assert.equal(summary.reply.threadBatch.summaryOf,recovered.reply.id);
  assert.deepEqual(summary.linked,recovered.linked);
  assert.ok((await runLog()).at(-1).parent);
  await shot('recovery');
  console.log('One failed turn retried with consent. No repeat of success or later follow-up. Summary-only launched one parent.');

  await source('codex');
  const beforeSerial=(await runLog()).length;
  await checked('[hold] serial',{placement:'serial',count:2});
  await wait(1);
  assert.equal((await stateOf()).linked.length,2);
  await finish('first');
  await expect.poll(async()=>(await runLog()).length).toBe(beforeSerial+2);
  await finish('second');
  await complete();
  assert.ok((await runLog()).slice(beforeSerial).every(r=>r.cwd===directory));
  const beforeStop=(await runLog()).length;
  await checked('[hold] cancel serial',{placement:'serial',count:3});
  await wait(1);
  await action('all',(await stateOf()).reply.id).click();
  await confirm();
  await expect.poll(async()=>(await stateOf()).linked.map(r=>r.status)).toEqual(['cancelled','cancelled','cancelled']);
  assert.equal((await runLog()).length,beforeStop+1);
  console.log('Sequential launch blocked until durable completion, and cancellation prevented queued launches.');

  // Review two versions, approving only the research owner in the second.
  await source('codex');
  const marker='withheld-private-brief';
  const startPlan=(await runLog()).length;
  await announce(command);
  const options=win.locator('.thread-card .thread-options summary');
  await options.nth(0).click();
  await options.nth(1).click();
  await win.locator('#threadStage').selectOption('write');
  await win.locator('#threadPlannedFiles').fill('proposal.md');
  await win.locator('#threadMaterial').fill(marker);
  await win.locator('#threadStage1').selectOption('research');
  await win.locator('#threadDeliverable1').fill('列出依据');
  await win.locator('#threadMinutes').selectOption('15');
  await approve();
  const planView=win.locator('.thread-plan-review');
  await expect(planView).toContainText('计划 v1');
  await expect(planView).toContainText('proposal.md');
  assert.deepEqual(await fit(),[]);
  await shot('review-plan');
  await win.locator('#threadPlanEdit').click();
  await win.locator('#threadRun').uncheck();
  await win.locator('#threadDeliverable1').fill('列出三条依据');
  await approve();
  await expect(planView).toContainText('计划 v2');
  await expect(planView).toContainText('执行范围');
  await expect(planView).toContainText('#2 验收');
  await expect(planView).toContainText('跳过 #1');
  await expect(planView).not.toContainText(marker);
  await shot('review-selected');
  assert.equal((await runLog()).length,startPlan);
  await submit.click();
  await expect(submit).toBeHidden();
  const selectedPlan=await complete();
  assert.equal(selectedPlan.linked.length,1);
  const approvedRuns=(await runLog()).slice(startPlan);
  assert.equal(approvedRuns.length,2);
  assert.equal(approvedRuns[0].harness,'claude');
  assert.ok(approvedRuns[0].prompt.includes('只做调研') && approvedRuns[0].prompt.includes('列出三条依据'));
  assert.ok(approvedRuns.every(r=>!r.prompt.includes(marker) && !r.prompt.includes('proposal.md') && !r.prompt.includes('写提纲')));
  assert.deepEqual(selectedPlan.reply.threadBatch.approved,{total:2,revision:2,slots:[2],minutes:15,stages:['research']});
  await expect(receipt(selectedPlan.reply.id).locator('.thread-approved')).toContainText('已批准 v2');
  console.log('Revised plan sent only the approved research step. Writing task and its material stayed local.');

  await source('qwen');
  assert.ok(path.relative(profile,directory).split(path.sep)[0]!=='..' && !path.isAbsolute(path.relative(profile,directory)));
  const name='budget.md';
  const file=path.join(directory,name);
  await fs.writeFile(file,'original');
  const beforeChange=(await runLog()).length;
  await win.evaluate(name=>CognixProjectThreadUI.compose(selected(),undefined,{count:2,split:true,
    tasks:[{prompt:'read',files:[name]},{prompt:'prepare'}]}),name);
  await approve();
  await fs.writeFile(file,'overwritten');
  await submit.click();
  await expect(win.locator('#threadSendHelp')).toContainText('材料已变更');
  assert.equal((await runLog()).length,beforeChange);
  await approve();
  await expect(planView).toContainText('#1 材料文件');
  await win.keyboard.press('Escape');
  await fs.writeFile(file,'original');
  console.log('A modified input required a fresh review. No partial dispatch or silent substitution.');
  await assign([
    {prompt:'[hold] write first',role:'A',files:[name],material:'brief A',deliverable:'give a first draft'},
    {prompt:'[hold] write second',role:'B',files:[name],material:'brief B'}]);
  await wait(2);
  const writers=(await runLog()).slice(-2).sort((a,b)=>a.prompt.includes('first') ? -1 : 1);
  for (const [i,w] of writers.entries()) {
    const draft=path.join(w.cwd,name);
    assert.equal(await fs.readFile(draft,'utf8'),'original');
    assert.ok(w.prompt.includes(i ? 'brief B' : 'brief A') && !w.prompt.includes(i ? 'brief A' : 'brief B'));
    await fs.writeFile(draft,'draft-'+i);
    await control(w.runId,'emit',{type:'fileChange',operation:'update',path:draft});
    await control(w.runId,'done',{text:'['+name+'](./'+name+')'});
  }
  const written=await complete();
  assert.equal(await fs.readFile(file,'utf8'),'original');
  const retained=await win.evaluate(async()=>{
    const current=selected();
    const rows=CognixProjectThreads.describe(current,current.messages.at(-1));
    const refs=[];
    for (const {chatId,replyId,reply} of rows) {
      const artifactId=reply.artifacts?.[0]?.id;
      if (!artifactId) throw Error('No artifact '+JSON.stringify(reply));
      const {digest}=await api.artifactPreview(artifactId);
      refs.push(await api.artifactDelivery('keep',{chatId,replyId,artifactId,digest}));
    }
    return refs;
  });
  assert.ok(retained.every(r=>r.retained));
  await fs.writeFile(path.join(writers[0].cwd,name),'newer edit');
  await action('merge',written.reply.id).click();
  await expect(win.locator('.thread-delivery input')).toHaveCount(2);
  for (const checkbox of await win.locator('.thread-delivery input').all()) await checkbox.check();
  await shot('merge-picker');
  await confirm();
  await expect(win.locator('#threadPlacement')).toHaveValue('copy');
  await send();
  await complete();
  const merger=(await runLog()).at(-2);
  assert.ok(!merger.parent && !writers.some(w=>w.cwd===merger.cwd));
  for (let i=0;i<2;i++) {
    const relative='inputs/'+(i+1)+'/'+name;
    assert.ok(merger.prompt.includes(relative));
    assert.equal(await fs.readFile(path.join(merger.cwd,relative),'utf8'),'draft-'+i);
  }
  assert.equal(await fs.readFile(file,'utf8'),'original');
  console.log('Same-name writes, original preservation, verified snapshot merge and separate output passed.');

  await source('codex');
  const git=(...args)=>run('git',['-C',directory,...args]);
  await git('init','-b','main');
  await git('add',name);
  await git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','baseline');
  await fs.writeFile(file,'uncommitted');
  await announce(command);
  await win.locator('#threadPlacement').selectOption('git');
  await expect(win.locator('#threadBase')).toBeVisible();
  await expect(win.locator('.thread-scope')).toContainText('未提交改动');
  await size(850,700);
  await shot('git-dirty');
  assert.deepEqual(await fit(),[]);
  await send();
  const trees=await complete();
  for (const r of (await runLog()).slice(-3,-1)) assert.equal(await fs.readFile(path.join(r.cwd,name),'utf8'),'original');
  assert.equal(await fs.readFile(file,'utf8'),'uncommitted');
  await win.evaluate(id=>openChat(id),trees.linked[0].id);
  await expect(win.locator('#threadWorkspaceShortcut')).toBeVisible();
  await expect(win.locator('#composerProject')).toBeDisabled();
  await win.evaluate(()=>branchFromReply(selected(),selected().headId));
  await expect(win.locator('#modal')).toContainText('原项目');
  await win.keyboard.press('Escape');
  console.log('Git worktrees used clean HEAD and excluded local edits. New branch requires confirmation.');

  const entries=(await runLog()).length;
  await app.evaluate(({dialog})=>{
    globalThis.threadQA.restore=dialog.showMessageBox;
    dialog.showMessageBox=async()=>({response:1});
  });
  try {
    await win.locator('#threadWorkspaceShortcut').click();
    await win.locator('#modal .dialog-actions .danger').click();
    await expect(win.locator('#threadWorkspaceShortcut')).toHaveText('仅保留历史');
    await input.fill('Cannot submit after removal');
    await expect(win.locator('#send')).toBeDisabled();
    assert.equal(await win.evaluate(()=>CognixProjectThreads.available(selected())),false);
    assert.equal((await runLog()).length,entries);
    assert.equal(await fs.readFile(file,'utf8'),'uncommitted');
  } finally {await app.evaluate(({dialog})=>{dialog.showMessageBox=globalThis.threadQA.restore;});}
  console.log('Removed a disposable Git workspace through the desktop. History stayed visible and sending was blocked.');

  // Prepare a stale edit in a second window, then commit it after the first
  // window has saved. This makes the race deterministic on all platforms.
  const sharedId=trees.linked[1].id;
  await win.evaluate(id=>openChat(id),sharedId);
  await win.evaluate(()=>save(true));
  const opening=app.waitForEvent('window');
  await win.evaluate(()=>api.desktop.action({type:'window',chatId:selected().id}));
  const peer=await opening;
  let recoveredId;
  try {
    await expect(peer.locator('#startup')).toBeHidden({timeout:45000});
    const stale=await peer.evaluate(async id=>{
      const before=await api.loadState(),after=structuredClone(before);
      after.chats.find(c=>c.id===id).draft='second window draft';
      return CognixStateSync.diff(before,after);
    },sharedId);
    await input.fill('first window draft');
    await win.evaluate(()=>save(true));
    recoveredId=await peer.evaluate(async patch=>{
      const disk=await api.commitState(patch);
      return disk.chats.find(c=>c.threadWorkspace?.unavailable && c.draft==='first window draft')?.id;
    },stale);
    assert.ok(recoveredId);
  } finally {await peer.close();}
  await win.evaluate(async id=>{await queueSync(true);openChat(id);},recoveredId);
  await expect(input).toHaveValue('first window draft');
  await expect(win.locator('#send')).toBeDisabled();
  await win.locator('#recoverWorkspaceDraft').click();
  await win.keyboard.press('Escape');
  assert.equal(await win.evaluate(()=>selected().id),recoveredId);
  await win.locator('#recoverWorkspaceDraft').click();
  await confirm();
  await expect.poll(()=>win.evaluate(()=>selected().id)).not.toBe(recoveredId);
  await expect(input).toHaveValue('first window draft');
  assert.equal(await win.evaluate(async ({recoveredId,sharedId})=>{
    await save(true);
    const {chats}=await api.loadState();
    const next=chats.find(c=>c.id===selected().id);
    const original=chats.find(c=>c.id===sharedId);
    const preserved=chats.find(c=>c.id===recoveredId);
    return !next.threadWorkspace && !next.messages.length && next.projectId===original.projectId &&
      next.draft===preserved.draft && preserved.threadWorkspace.unavailable && !preserved.threadWorkspace.id &&
      original.draft==='second window draft' && Boolean(original.threadWorkspace.id);
  },{recoveredId,sharedId}),true);
  assert.equal((await runLog()).length,entries);
  console.log('Two desktop windows preserved both drafts. Recovery required consent and sent no turns.');

  for(const channel of ['stable','preview']) {
    await app.evaluate((_,key)=>{globalThis.threadQA.channel=key;},channel);
    await win.evaluate(()=>detect());
    for(const harnesses of [['codex','claude','qwen','gemini'],['zcode','antigravity','deepseek','stepcode']]) {
      const start=(await runLog()).length;
      await source('codex');
      const tasks=harnesses.map(id=>({prompt:'prompt-'+id,role:'role-'+id,
        deliverable:'result-'+id,material:'private-'+id}));
      await assign(tasks,harnesses);
      const status=await complete();
      assert.equal(status.linked.length,4);
      const launches=(await runLog()).slice(start);
      assert.equal(launches.length,5);
      assert.equal(new Set(launches.map(r=>r.cwd)).size,5);
      assert.ok(launches.every(r=>r.managed==='1' && !r.external));
      for(const [i,id] of harnesses.entries()) {
        const row=launches.find(r=>!r.parent && r.harness===id);
        assert.equal(row.prompt,status.linked[i].prompt);
        for(const value of Object.values(tasks[i])) assert.ok(row.prompt.includes(value),value);
        for(const other of tasks.filter(t=>t!==tasks[i]))
          for(const value of Object.values(other)) assert.ok(!row.prompt.includes(value),value);
      }
      assert.ok(launches.at(-1).parent);
      assert.doesNotMatch(launches.at(-1).prompt,/private-/);
      assert.deepEqual(await fit(),[]);
    }

    await source('deepseek');
    await announce('新建两个线程，分别问问你是谁');
    await expect(win.locator('#threadPlacement')).toHaveValue('read-only');
    await send();
    const readOnly=await complete();
    const original=(await runLog()).slice(-3);
    assert.ok(original.every(r=>r.cwd===directory && r.approvalMode==='deepseek-read-only'));
    await checked('Only check the numbers',{targetChatId:readOnly.linked[0].id});
    await complete();
    assert.equal((await runLog()).at(-2).approvalMode,'deepseek-read-only');
    console.log(channel,'split four-way work for eight agents, isolated briefs, read-only group and follow-up passed.');
  }

  await win.evaluate(async()=>CognixPreferences.apply(await api.desktop.update({language:'en',theme:'dark',menuDensity:'comfortable'})));
  await source('codex');
  await size(760,610);
  await announce('Create two threads with Codex and Claude Code, ask the first to write a plan and the second to check numbers');
  await expect(win.locator('#threadPrompt')).toHaveValue('write a plan');
  await expect(win.locator('#threadPrompt1')).toHaveValue('check numbers');
  await expect(submit).toBeInViewport();
  assert.deepEqual(await fit(),[]);
  await shot('narrow-dark');
  await win.keyboard.press('Escape');
  console.log('English dark layout and pinned actions fit within a small desktop window.');
};

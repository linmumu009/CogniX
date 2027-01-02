'use strict';

// Run with verify-project-threads.cjs --rewind. Real desktop, IPC, files and
// DB, with only the model transport and native confirmation dialog stubbed.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');

module.exports=async function({app,win,expect,source,runLog,stateOf,complete,profile}) {
  const out=path.join(__dirname,'../build/p0-qa');
  await fs.mkdir(out,{recursive:true});
  const shot=async name=>win.screenshot({path:path.join(out,name+'.png')});
  const prompt=win.locator('#prompt'),panel=win.locator('.wr-undo:visible');
  const first=panel.locator('button').first(),apply=panel.locator('button').last();
  await app.evaluate(({dialog,BrowserWindow})=>{
    const qa=globalThis.threadQA;
    BrowserWindow.getAllWindows()[0].setContentSize(1340,860);
    dialog.showMessageBox=async(_win,opts)=>{
      qa.confirming={message:opts.message,cancel:opts.cancelId,default:opts.defaultId,detail:opts.detail};
      return new Promise(resolve=>{qa.answer=response=>{delete qa.confirming;resolve({response});};});
    };
  });
  const start=async(harness='codex')=>{
    await source(harness);
    const project=await win.evaluate(()=>selected().projectId);
    const cwd=path.join(profile,'project-workspaces',project);
    assert.match(project,/^[a-f0-9-]{36}$/);
    await fs.mkdir(cwd,{recursive:true});
    const file=path.join(cwd,'报告.md');
    const extra=path.join(cwd,'提纲.md');
    await fs.writeFile(file,'预算 42 万\r\n');
    await fs.writeFile(extra,'第一版');
    await prompt.fill('[hold] 修改报告和提纲');
    await prompt.press('Enter');
    await expect.poll(()=>app.evaluate(()=>globalThis.threadQA.pending.size)).toBe(1);
    const turn=(await runLog()).at(-1);
    assert.equal(turn.cwd,cwd);
    for (const [name,content] of [[file,'预算 41 万\r\n'],[extra,'第二版']]) {
      await fs.writeFile(name,content);
      await app.evaluate((_,{runId,name})=>{
        globalThis.threadQA.pending.get(runId).emit({type:'fileChange',operation:'update',path:name});
      },{runId:turn.runId,name});
    }
    await app.evaluate((_,id)=>globalThis.threadQA.pending.get(id).finish('done','文件已更新。'),turn.runId);
    const done=await complete();
    assert.equal(done.reply.reviewId,turn.runId);
    await win.locator('#messages .message-review-open').last().click();
    await expect(panel).toBeVisible();
    await first.click();
    await expect(panel).toContainText('可整批撤销');
    await expect(panel.locator('.wr-undo-row')).toHaveCount(2);
    return {cwd,file,extra,done};
  };
  const confirm=async()=>{
    await win.bringToFront();
    await apply.click();
    await expect.poll(()=>app.evaluate(()=>globalThis.threadQA.confirming?.message)).toContain('2 个文件');
    const box=await app.evaluate(()=>globalThis.threadQA.confirming);
    assert.equal(box.cancel,0);assert.equal(box.default,0);
    assert.match(box.detail,/报告\.md/);assert.match(box.detail,/提纲\.md/);
  };
  const answer=value=>app.evaluate((_,n)=>globalThis.threadQA.answer(n),value);
  const read=name=>fs.readFile(name,'utf8');
  const a=await start();
  await shot('rewind-preview');
  await confirm();await answer(0);
  await expect(panel).toContainText('已取消');
  assert.equal(await read(a.file),'预算 41 万\r\n');
  await first.click();await confirm();
  await fs.writeFile(a.file,'预算 38 万\r\n');
  await answer(1);
  await expect(panel).toContainText('本轮不会写入任何文件');
  await expect(panel).toContainText('文件已更改');
  await expect(apply).toBeHidden();
  assert.equal(await read(a.extra),'第二版');
  assert.equal(await read(a.file),'预算 38 万\r\n');
  await shot('rewind-conflict');
  await win.evaluate(()=>CognixWorkspace.close());
  console.log('A same-size user save during native confirmation blocked both restores.');
  const b=await start('claude');
  await confirm();await answer(1);
  await expect(panel).toContainText('已撤销文件改动');
  assert.equal(await read(b.file),'预算 42 万\r\n');
  assert.equal(await read(b.extra),'第一版');
  assert.equal((await stateOf()).reply.id,b.done.reply.id);
  assert.ok(!(await fs.readdir(b.cwd)).some(n=>n.startsWith('.cognix-undo-')));
  await shot('rewind-done');
  console.log('Cancel and successful two-file restoration preserved history and bytes.');
};

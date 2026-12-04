'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {promisify} = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');
const {snapshot} = require('./workspace-visual-fixture.cjs');
const root = path.resolve(__dirname,'..');
const { _electron } = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'))('playwright');
const {expect} = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'))('playwright/test');

async function verify() {
  const temp=await fs.realpath(os.tmpdir());
  const run=await fs.mkdtemp(path.join(temp,'cognix-review-'));
  const profile=path.join(run,'profile'),repo=path.join(run,'既有改动'),home=path.join(run,'cli-home');
  const git=async (...args)=>(await exec('git',['-C',repo,...args],{windowsHide:true})).stdout.trim();
  const gateway=await taskProvider(),wait={timeout:35000};
  let app,win,stage='';
  const errors=[];
  async function launch() {
    const exe=process.env.COGNIX_REVIEW_EXE;
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:home}});
    win=await app.firstWindow();win.on('pageerror',e=>errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
  }
  const button=name=>win.getByRole('button',{name,exact:true});
  const latest=id=>win.evaluate(async id=>(await window.cognix.loadState()).chats.find(c=>c.id===id)?.messages.at(-1),id);
  const choose=id=>win.locator('#sessions').getByRole('button',{name:'审阅 '+id,exact:true}).click();
  const send=async id=>{await choose(id);await win.locator('#prompt').fill('TASKCASE_REVIEW'+id);await win.locator('#send').click();};
  const read=(id,runId)=>win.evaluate(({id,cwd,runId})=>window.cognix.workbench.review({chatId:id,cwd},{type:'get',runId}),{id,cwd:repo,runId});
  try {
    await Promise.all([repo,profile,home].map(dir=>fs.mkdir(dir)));
    await git('init','-b','main');await git('config','core.autocrlf','false');
    const original=['staged_seed','unstaged_seed','keep one','keep two','keep three','task_seed','keep four','keep five','independent_seed',''].join('\n');
    const filename=path.join(repo,'shared.txt');
    await fs.writeFile(filename,original);await git('add','--','shared.txt');
    await git('-c','user.name=CogniX QA','-c','user.email=cognix@example.invalid','commit','-m','baseline');
    const staged=original.replace('staged_seed','staged_old');
    const initial=staged.replace('unstaged_seed','unstaged_old');
    await fs.writeFile(filename,staged);await git('add','shared.txt');await fs.writeFile(filename,initial);
    const beforeIndex=await git('rev-parse',':shared.txt');
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:true,notifications:false,language:'zh-CN'}));
    await launch();
    const provider=await win.evaluate(d=>window.cognix.providers.save(d),{id:'review-qa',name:'审阅验收',protocol:'openai-responses',
      baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}]});
    await app.close();app=null;
    const chats=['A','B'].map(id=>({id,title:'审阅 '+id,draft:'草稿',messages:[],harness:'codex',model:gateway.model,
      providerId:provider.id,providerRevision:provider.revision,cwd:repo,updated:Date.now()}));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,chats,selected:'A'}));
    await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([repo]));
    await launch();
    stage='parallel Codex runs';await send('B');
    await expect.poll(()=>gateway.counts.get('REVIEWB'),wait).toBe(1);
    await send('A');
    await expect.poll(async()=>{
      const m=await latest('A');
      return m?.timeline?.some(step=>step.status==='waiting') || ['done','error'].includes(m?.status);
    },wait).toBe(true);
    if ((await latest('A')).status==='pending') {
      await button('运行记录').last().click();
      const modal=win.locator('#taskDialog');
      await expect(modal).toContainText('shared.txt');
      await modal.getByRole('button',{name:'允许本次',exact:true}).click();
      await win.locator('#closeTasks').click();
    }
    await expect.poll(async()=>(await latest('A')).status,wait).toBe('done');
    assert.equal((await fs.readFile(filename,'utf8')).replaceAll('\r\n','\n'),initial.replace('task_seed','task_from_A'));
    // An independent writer changes another hunk while B remains active.
    await fs.writeFile(filename,initial.replace('task_seed','task_from_A').replace('independent_seed','independent_writer'));
    gateway.release('REVIEWB');
    await expect.poll(async()=>(await latest('B')).status,wait).toBe('done');
    const a=await latest('A'),b=await latest('B');
    const recordA=await read('A',a.reviewId),recordB=await read('B',b.reviewId);
    for (const data of [recordA,recordB]) {
      assert.equal(data.overlap,true);assert.equal(data.prior.find(f=>f.path==='shared.txt').xy,'MM');
    }
    const fileA=recordA.files.find(f=>f.path==='shared.txt'),fileB=recordB.files.find(f=>f.path==='shared.txt');
    assert.ok(fileA.reported);
    assert.ok(fileA.sections.some(s=>s.kind!=='observed' && s.patch.includes('+task_from_A')));
    assert.ok(!fileA.sections.filter(s=>s.kind!=='observed').some(s=>s.patch.includes('+staged_old')));
    assert.equal(fileB.reported,false);assert.ok(fileB.sections.every(s=>s.kind==='observed'));
    assert.match(fileB.sections[0].patch,/\+independent_writer/);
    assert.equal(await git('rev-parse',':shared.txt'),beforeIndex);
    stage='inline comment, locate and restart';
    await choose('B');await button('审阅本轮改动').click();
    const panel=win.locator('#workbenchBody');
    await expect(panel).toContainText('来源未确认');
    await panel.locator('.wr-baseline summary').click();
    await expect(panel.locator('.wr-prior')).toContainText('已暂存 M · 未暂存 M');
    const row=panel.locator('.wr-row').filter({hasText:'+independent_writer'});
    const edit=row.getByRole('button',{name:'批注',exact:true});
    await edit.click();
    await panel.getByLabel('行内批注').fill('此草稿将取消');
    await win.keyboard.press('Escape');
    await expect(edit).toBeFocused();
    await expect(panel.getByLabel('行内批注')).toHaveCount(0);
    await edit.click();
    await panel.getByLabel('行内批注').fill('独立改动待核对');await button('保存批注').click();
    await expect(panel.locator('.wr-note')).toHaveText('独立改动待核对');
    await expect(row.getByRole('button',{name:'编辑批注'})).toBeFocused();
    if (process.argv.includes('--visual')) await snapshot(app,win,'inline-review');
    await row.locator('button.wr-location').click();
    await expect(panel.locator('.wb-code-line[aria-current=location]')).toContainText('independent_writer');
    await app.close();app=null;
    await fs.rename(repo,path.join(run,'已移动的仓库'));
    await launch();await choose('B');await button('审阅本轮改动').click();
    await expect(win.locator('.wr-note')).toHaveText('独立改动待核对');
    await expect(win.locator('#workbenchBody button.wr-location')).toHaveCount(0);
    assert.deepEqual(errors,[]);assert.deepEqual(gateway.errors,[]);
    console.log('PASS: bundled Codex applied a native patch over existing MM content, concurrent task with file link kept both observed hunks unattributed, index bytes preserved, inline annotation and exact line navigation survived restart.');
  } catch(error) {
    console.error(stage,gateway.errors, gateway.calls.map(c=>[c.scenario,c.count,c.outputs.at(-1)?.output?.slice?.(0,240)]));
    if (win && !win.isClosed()) console.error((await latest('A').catch(()=>null))?.timeline?.map(s=>[s.title,s.status,s.detail?.slice(0,180)]));
    throw error;
  } finally {
    gateway.release('REVIEWB');if (app) await app.close().catch(()=>{});await gateway.close();
    if (path.dirname(run) === temp && path.basename(run).startsWith('cognix-review-'))
      await fs.rm(run,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

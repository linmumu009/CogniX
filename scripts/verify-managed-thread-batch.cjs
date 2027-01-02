'use strict';

// node scripts/verify-managed-thread-batch.cjs <library> [<library> ...]
// Supply one managed version of each agent below. All four must be eligible.
// With --channels, reuse the full library set for verify-project-thread-pairs
// and explicitly select the same publisher samples regardless of path order.
// Use one loopback model per agent and make sure only three get requests.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {inventory,samples}=require('./verify-project-thread-pairs.cjs');
const {prepareDesktop,readDesktop,expect}=require('./verify-project-thread-desktop.cjs');
const {startProviderFixture}=require('./provider-fixture.cjs');

async function verify(libraries,channels=false) {
  const builds=await inventory(libraries,channels);
  if (!channels) return checkBatch(builds);
  for (const index of [0,1]) {
    // Antigravity has a single sample. Keep it installed and idle in both
    // checks. Never substitute a stable build for another agent's preview.
    const selected=builds.map(rows=>rows.filter(({harness,version})=>
      version===samples[harness][harness==='antigravity'?0:index]));
    await checkBatch(selected);
  }
}

async function checkBatch(builds) {
  const ids=['codex','qwen','claude','antigravity'];
  const agents=ids.map(id=>{
    const group=builds.find(rows=>rows[0]?.harness===id);
    assert.equal(group?.length,1,'Provide one build of '+id);
    return group[0];
  });
  const temp=await fs.realpath(process.platform==='darwin'?'/tmp':os.tmpdir());
  const dir=await fs.mkdtemp(path.join(temp,'cx-batch-'));
  const gateways=new Map();
  let app;
  try {
    const {launch}=await prepareDesktop(dir,agents);
    const channels=[];
    for (const {harness,version,model,protocol} of agents) {
      const gateway=await startProviderFixture(protocol,undefined,undefined,undefined,{id:model});
      gateways.set(harness,gateway);
      channels.push({harness,version,model,protocol,apiKey:gateway.apiKey,baseUrl:gateway.baseUrl});
    }
    app=await launch();
    const win=await app.firstWindow();
    await expect(win.locator('#startup')).toBeHidden({timeout:45000});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1440,900));
    const source=await win.evaluate(async channels=>{
      await detect();
      state.projectCatalog=await api.projectsChange({type:'create',name:'项目线程验证'});
      for (const {harness,model,protocol,apiKey,baseUrl,version} of channels) {
        const row=availability.get(harness);
        if (!row?.cognixInstalled || row.version!==version) throw Error('Unexpected managed version for '+harness);
        await api.providers.save({id:'test-'+harness,name:harness+' 测试',protocol,apiKey,baseUrl,models:[{id:model}]});
      }
      await refreshProviderConnections();
      for (const {harness,model} of channels) {
        const providerId='test-'+harness;
        state.modelDefaults[harness]={harness,providerId,model,providerRevision:chatConnection(providerId).revision};
      }
      const chat=createChat({...state.modelDefaults.codex,projectId:state.projectCatalog.projects[0].id});
      chat.title='协作验证';
      state.chats.unshift(chat);
      openChat(chat.id);
      await save(true);
      return {id:chat.id,project:chat.projectId,eligible:CognixProjectThreads.choices(chat).filter(c=>!c.disabled).map(c=>c.id)};
    },channels);
    assert.deepEqual(source.eligible.sort(),[...ids].sort());
    const input=win.locator('#prompt');
    const prefix=agents[0].version.includes('-') ? '' : '在这个项目下';
    await input.fill(prefix+'新建3个线程，每个的cli都不一样，分别询问你是谁，不要antigravity');
    await input.press('Enter');
    await expect(win.locator('#threadPrompt')).toHaveValue('你是谁');
    await expect(win.locator('#threadDistinct')).toBeChecked();
    await expect(win.locator('#threadRoute option[value=antigravity]')).toHaveCount(0);
    assert([...gateways.values()].every(g=>!g.requests.length));
    await win.locator('.thread-form button[type=submit]').click();
    await expect.poll(async()=>{
      const s=await readDesktop(win);
      return s.linked.length===3 && s.status && s.status!=='pending';
    },{timeout:95000}).toBe(true);
    const s=await readDesktop(win);
    assert.equal(s.id,source.id);
    assert.equal(s.status,'done');
    assert.equal(new Set(s.linked.map(r=>r.id)).size,3);
    assert.deepEqual(s.linked.map(r=>r.harness).sort(),['claude','codex','qwen']);
    assert.deepEqual(ids.map(id=>gateways.get(id).requests.length),[2,1,1,0]);
    const summary=JSON.stringify(gateways.get('codex').requests.at(-1));
    assert(!channels.some(channel=>summary.includes(channel.apiKey)));
    for (const r of s.linked) {
      assert.equal(r.question,'你是谁');
      assert.equal(r.status,'done');
      assert.equal(r.projectId,source.project);
      assert.equal(r.provider,'test-'+r.harness);
      await expect(win.locator('#sidebar [data-chat-id="'+r.id+'"]').first()).toBeVisible();
      const received=JSON.stringify(gateways.get(r.harness).requests[0]);
      assert(received.includes('你是谁') && !received.includes('不要antigravity'));
      assert(summary.includes(r.replyId) && summary.includes(r.answer));
    }
    console.log('Three real managed agents, one parent summary, excluded agent idle',agents.map(a=>a.key));
    const count=()=>ids.map(id=>gateways.get(id).requests.length);
    const ask='用 Codex 和 Claude Code 新建两个线程，分别让前者写提纲、后者核对数据';
    await input.fill(ask);
    await input.press('Enter');
    await expect(win.locator('#threadPrompt')).toHaveValue('写提纲');
    await expect(win.locator('#threadPrompt1')).toHaveValue('核对数据');
    await expect(win.locator('#threadPlacement')).toHaveValue('copy');
    await win.keyboard.press('Escape');
    assert.deepEqual(count(),[2,1,1,0]);
    await input.press('Enter');
    await win.locator('.thread-form button[type=submit]').click();
    await expect(win.locator('.thread-plan-review')).toContainText('写提纲');
    await expect(win.locator('.thread-plan-review')).toContainText('核对数据');
    assert.deepEqual(count(),[2,1,1,0]);
    await win.locator('.thread-form button[type=submit]').click();
    await expect.poll(async()=>{
      const row=await readDesktop(win);
      return row.linked.length===2 && row.status==='done';
    },{timeout:95000}).toBe(true);
    const reviewed=await readDesktop(win);
    assert.deepEqual(reviewed.linked.map(row=>[row.harness,row.question,row.status]),
      [['codex','写提纲','done'],['claude','核对数据','done']]);
    assert.deepEqual(count(),[4,1,2,0]);
    for (const [id,expected,excluded] of [['codex','写提纲','核对数据'],['claude','核对数据','写提纲']]) {
      const received=JSON.stringify(gateways.get(id).requests[id==='codex'?2:1]);
      assert.ok(received.includes(expected) && !received.includes(excluded),id+' got only its own task');
    }
    const markers=await win.evaluate(()=>CognixProjectThreads.describe(selected(),selected().messages.at(-1)).
      map(r=>r.chat.threadWorkspace));
    assert.ok(markers.every(marker=>marker?.mode==='copy'));
    assert.notEqual(markers[0].id,markers[1].id);
    console.log('Two reviewed briefs reached only their assigned CLI and model. Cancel left all gateways untouched.');
    await win.locator('.thread-receipt [data-thread-control^="summary-"]').last().click();
    await win.locator('#modal .dialog-btn.primary').click();
    await expect.poll(async()=>{
      const row=await readDesktop(win);
      return row.count===reviewed.count+2 && row.status==='done';
    },{timeout:95000}).toBe(true);
    assert.deepEqual(count(),[5,1,2,0]);
    assert.deepEqual((await readDesktop(win)).linked,reviewed.linked);
    console.log('Summary only used one Codex request and preserved both prior results.');
  } finally {
    await app?.close().catch(()=>{});
    await Promise.allSettled([...gateways.values()].map(g=>g.close()));
    if (path.dirname(dir)===temp && /^cx-batch-[a-zA-Z0-9]{6}$/.test(path.basename(dir)))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  }
}

if (require.main===module)
  verify(process.argv.slice(2).filter(arg=>arg!=='--channels'),process.argv.includes('--channels'))
    .catch(error=>{console.error(error);process.exitCode=1;});
module.exports={verify};

'use strict';

// Supply one or more managed libraries (at most two builds per agent).
// Each batch starts a real desktop with fresh copies of the CLI executables.
// All requests go to independent loopback fixtures. No live credentials.
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {ids,threadModel}=require('./verify-cli-thread-results.cjs');
const {startProviderFixture}=require('./provider-fixture.cjs');

// Channel samples, independent of the client's preferred install versions.
const samples={
  codex:['0.180.0','0.181.0-alpha.34'],claude:['2.1.352','2.1.358'],
  qwen:['0.36.0','1.0.0-preview.2'],gemini:['0.74.1','0.75.0-preview.1'],
  antigravity:['1.6.7'],deepseek:['0.3.0-rc.2'],stepcode:['0.3.1'],zcode:['0.18.0'],
};

async function inventory(libraries,channels=false) {
  const groups=[];
  for (const harness of ids) {
    const variants=new Map();
    for (const library of libraries) {
      const file=path.resolve(library,harness,'distribution.json');
      const json=await fs.readFile(file,'utf8').catch(e=>{if (e.code!=='ENOENT') throw e;});
      if (!json) continue;
      const {version}=JSON.parse(json);
      if (channels && !samples[harness]?.includes(version)) continue;
      const [model,protocol]=threadModel(harness,version);
      variants.set(version,{library:path.resolve(library),harness,version,model,protocol,key:harness+'@'+version});
    }
    assert.ok(variants.size<=2,'Provide at most two builds of '+harness);
    if (channels) assert.equal(variants.size,samples[harness].length,'Missing channel build for '+harness);
    if (variants.size) groups.push([...variants.values()]);
  }
  assert.ok(groups.length,'No managed CLI found in the supplied libraries');
  return groups;
}

// Only one version of an agent can be active at once. Test all first builds,
// then all second builds. For each pair of agents there is a bit position in
// which their indices differ. That bit and its inverse cover both mixed pairs.
function batches(groups) {
  const dual=groups.filter(g=>g.length===2);
  const plans=[()=>0,()=>1];
  for (let bit=1;bit<dual.length;bit*=2) {
    const which=group=>Number(Boolean(dual.indexOf(group)&bit));
    plans.push(which,group=>1-which(group));
  }
  const seen=new Set(), result=[];
  for (const choose of plans) {
    const rows=groups.map(group=>group[choose(group)] || group[0]);
    const tasks=[];
    for (const from of rows) for (const to of rows) {
      const key=from.key+'>'+to.key;
      if (seen.has(key)) continue;
      seen.add(key);
      tasks.push({key,from:from.harness,to:to.harness});
    }
    if (!tasks.length) continue;
    const needed=new Set(tasks.flatMap(t=>[t.from,t.to]));
    result.push({builds:rows.filter(r=>needed.has(r.harness)),tasks});
  }
  const count=groups.flat().length;
  assert.equal(seen.size,count*count-2*dual.length);
  return result;
}

async function checkBatch({builds,tasks},dir) {
  const {prepareDesktop,readDesktop,reviewAndCancel,expect}=require('./verify-project-thread-desktop.cjs');
  const {launch,paths,profile}=await prepareDesktop(dir,builds);
  const gw={},errors=[];
  let app,win,stage,watchdog;
  function mark(name) {
    stage=name;
    clearTimeout(watchdog);
    watchdog=setTimeout(()=>{
      console.error('Desktop timeout',name);
      process.exitCode=1;
      app?.process()?.kill('SIGKILL');
    },200000);
    watchdog.unref();
  }
  try {
    const routes=[];
    for (const {harness,version,model,protocol} of builds) {
      const g=gw[harness]=await startProviderFixture(protocol,undefined,undefined,undefined,{id:model});
      routes.push({harness,version,model,protocol,baseUrl:g.baseUrl,apiKey:g.apiKey});
    }
    mark('launch');
    app=await launch();
    win=await app.firstWindow({timeout:30000});
    win.on('pageerror',error=>errors.push(error.message));
    await expect(win.locator('#startup')).toBeHidden({timeout:45000});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1420,910));
    mark('detect and prepare');
    const projectId=await win.evaluate(async routes=>{
      await detect();
      state.projectCatalog=await api.projectsChange({type:'create',name:'独立线程协作验证'});
      for (const {harness,version,model,protocol,baseUrl,apiKey} of routes){
        const d=availability.get(harness);
        if(!d?.available || d.version!==version)throw Error(harness+' wanted '+version+' got '+d?.version+' '+d?.detail);
        await api.providers.save({id:'pair-'+harness,name:'Pair '+harness,protocol,apiKey,baseUrl,models:[{id:model}]});
      }
      await refreshProviderConnections();
      for (const {harness,model} of routes) {
        const providerId='pair-'+harness;
        state.modelDefaults[harness]={harness,providerId,model,providerRevision:chatConnection(providerId).revision};
      }
      await save(true);
      return state.projectCatalog.projects[0].id;
    },routes);
    await fs.writeFile(paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH,JSON.stringify({[path.join(profile,'project-workspaces',projectId)]:'TRUST_FOLDER'}));
    for (const {key,from,to} of tasks){
      mark(key);
      const start=Date.now();
      const orig=await win.evaluate(async ({projectId,from})=>{
        const c=createChat({...state.modelDefaults[from],harness:from,projectId});
        c.title='测试 '+from;
        state.chats.unshift(c);openChat(c.id);await save(true);
        return {id:c.id,total:state.chats.length};
      },{projectId,from});
      const prompt='请独立回答 '+randomUUID();
      const base=Object.fromEntries(Object.entries(gw).map(([k,g])=>[k,g.requests.length]));
      await win.locator('#projectThreadShortcut').click({timeout:15000});
      await win.locator('#threadRoute').selectOption(to,{timeout:15000});
      await expect(win.locator('#threadRoute')).toHaveValue(to);
      await expect(win.locator('#threadModel option:checked')).toContainText('Pair '+to);
      await win.locator('#threadPrompt').fill(prompt);
      await win.locator('.thread-form button[type=submit]').click();
      // The managed live probe itself has a 25s deadline. A cold runner may
      // need more than Playwright's default five seconds before dispatch.
      try {await expect(win.locator('.thread-form')).toBeHidden({timeout:30000});}
      catch(error) {
        console.error('Dispatch did not close',await win.locator('#threadSendHelp').textContent({timeout:2000}).catch(()=>''));
        throw error;
      }
      await expect.poll(async()=>{
        const s=await readDesktop(win);
        return s.count===2 && s.status && s.status!=='pending';
      },{timeout:160000,intervals:[160,250,450]}).toBe(true);
      const s=await readDesktop(win);
      assert.equal(s.id,orig.id);
      assert.equal(s.total,orig.total+1);
      assert.equal(s.status,'done',s.note);
      assert.match(s.text,/COGNIX-OK-\d+/);
      assert.equal(s.linked.length,1);
      const r=s.linked[0];
      assert.equal(r.status,'done');
      assert.equal(r.provider,'pair-'+to);
      assert.equal(r.harness,to);
      assert.equal(r.projectId,projectId);
      assert.equal(r.question,prompt);
      assert.notEqual(r.id,orig.id);
      assert.equal(r.count,2);
      assert.ok(r.session && s.session && s.session!==r.session && r.replyId);
      assert.match(r.answer,/COGNIX-OK-\d+/);
      const reports=gw[from].requests.slice(base[from]).map(v=>JSON.stringify(v));
      const targets=gw[to].requests.slice(base[to]).map(v=>JSON.stringify(v));
      const report=reports.find(v=>v.includes(r.replyId)&&v.includes(r.answer));
      assert.ok(report,'Missing receipt in source request');
      const target=targets.findIndex(v=>v.includes(prompt)&&!v.includes(r.replyId));
      assert.ok(target>=0,'No target request');
      assert.equal(r.answer.trim(),'COGNIX-OK-'+(base[to]+target+1));
      for (const [h,g] of Object.entries(gw)) {
        if (h!==from && h!==to) assert.equal(g.requests.length,base[h],'Unrelated provider '+h);
        assert.ok(g.routes.every(item=>item.authorized),'Auth '+h);
        assert.ok(!report.includes(g.apiKey)&&!targets[target].includes(g.apiKey));
      }
      await expect(win.locator('#sidebar [data-chat-id="'+r.id+'"]').first()).toBeVisible();
      await expect(win.locator('.thread-receipt').first()).toContainText(prompt);
      const elapsed=Date.now()-start;
      await reviewAndCancel(win,s,Object.values(gw));
      assert.deepEqual(errors,[]);
      const calls=from===to?reports.length:reports.length+targets.length;
      assert.equal(calls,2,'Expected one task request and one summary request for '+key);
      console.log('Pair verified',process.platform,process.arch,key,elapsed+'ms',calls,'requests');
    }
  } catch (error) {
    console.error('Pair failed at',stage,'request counts',Object.entries(gw).map(([h,g])=>[h,g.requests.length]));
    throw error;
  } finally {
    mark('close');
    await app?.close().catch(()=>app.process()?.kill('SIGKILL'));
    clearTimeout(watchdog);
    for (const gateway of Object.values(gw)) await gateway.close();
  }
}

async function verifyPairs(libraries,channels=false) {
  const groups=await inventory(libraries,channels);
  const plans=batches(groups);
  const count=plans.reduce((n,p)=>n+p.tasks.length,0);
  if (channels) assert.equal(count,136);
  console.log('Testing',count,'ordered pairs with',groups.flat().map(r=>r.key).join(', '));
  const temp=await fs.realpath(process.platform==='darwin'?'/tmp':os.tmpdir());
  for (const plan of plans) {
    const dir=await fs.mkdtemp(path.join(temp,'cx-pair-'));
    try {await checkBatch(plan,dir);}
    finally {
      const actual=await fs.realpath(dir);
      assert.equal(actual,dir);
      assert.equal(path.dirname(actual),temp);
      assert.match(path.basename(actual),/^cx-pair-[a-zA-Z0-9]{6}$/);
      await fs.rm(actual,{recursive:true,force:true,maxRetries:6,retryDelay:500});
    }
  }
  console.log('All',count,'real CLI pairings passed on',process.platform,process.arch);
}

if (require.main===module) verifyPairs(process.argv.slice(2).filter(a=>a!=='--channels'),process.argv.includes('--channels'))
  .catch(error=>{console.error(error);process.exitCode=1;});
module.exports={verifyPairs,inventory,batches,samples};

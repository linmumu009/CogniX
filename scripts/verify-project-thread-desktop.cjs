'use strict';

// node scripts/verify-project-thread-desktop.cjs <managed library> [<library>...]
// Reproduce the original desktop request end to end, on both CLI channels.
// Use an empty app profile and copies of managed CLIs. Only the model is a
// fixture. Do not patch the renderer, IPC, filesystem, bridge or CLI adapters.
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const {isolatedPaths,forLibraries} = require('./verify-cli-project-threads.cjs');
const {ids,threadModel} = require('./verify-cli-thread-results.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright'), {expect} = load('playwright/test');
const binary = process.platform === 'darwin' ? 'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' :
  'electron-45.6.0/electron.exe';

async function mixedPair(win,version,stateOf,previous,gateway,marker) {
  const [model,protocol] = threadModel('qwen',version);
  const partner = await startProviderFixture(protocol,undefined,undefined,undefined,{id:model});
  const prompt = '请独立回答 '+randomUUID();
  try {
    const detected = await win.evaluate(async ({model,protocol,baseUrl,apiKey})=>{
      await api.providers.save({id:'thread-partner',name:'另一个测试服务',protocol,apiKey,baseUrl,models:[{id:model}]});
      await refreshProviderConnections();
      state.modelDefaults.qwen = {harness:'qwen',providerId:'thread-partner',model,
        providerRevision:chatConnection('thread-partner').revision};
      await save(true);
      return availability.get('qwen')?.version;
    },{model,protocol,baseUrl:partner.baseUrl,apiKey:partner.apiKey});
    assert.equal(detected,version);
    await win.locator('#projectThreadShortcut').click();
    await win.locator('#threadRoute').selectOption('qwen');
    await expect(win.locator('#threadRoute')).toHaveValue('qwen');
    await expect(win.locator('#threadModel option:checked')).toContainText('另一个测试服务');
    await win.locator('#threadCount').selectOption('2');
    await win.locator('#threadPrompt').fill(prompt);
    await win.locator('.thread-form button[type=submit]').click();
    await expect(win.locator('.thread-form')).toBeHidden({timeout:30000});
    await expect.poll(async()=>{
      const s = await stateOf();
      return s.count===previous.count+2 && s.status && s.status!=='pending';
    },{timeout:60000}).toBe(true);
    const s = await stateOf();
    assert.equal(s.id,previous.id);
    assert.equal(s.session,previous.session);
    assert.equal(s.status,'done',JSON.stringify(s));
    assert.equal(s.total,previous.total+2);
    assert.equal(s.linked.length,2);
    for (const field of ['id','session','replyId','answer']) assert.equal(new Set(s.linked.map(r=>r[field])).size,2,field);
    const report = JSON.stringify(gateway.requests.at(-1));
    for (const r of s.linked) {
      assert.equal(r.projectId,previous.linked[0].projectId);
      assert.equal(r.harness,'qwen');
      assert.equal(r.question,prompt);
      assert.equal(r.status,'done');
      assert.ok(r.session && r.session!==previous.session && r.count===2);
      assert.ok(report.includes(r.answer) && report.includes(r.replyId));
      await expect(win.locator('#sidebar [data-chat-id="'+r.id+'"]').first()).toBeVisible();
    }
    assert.ok(report.includes(marker) && !report.includes(partner.apiKey));
    assert.ok(partner.routes.length && partner.routes.every(r=>r.authorized));
    // Reject side queries, even if the CLI would discard their responses.
    // Two independent conversations here need exactly two model answers.
    assert.equal(partner.requests.length,2,'Unexpected Qwen request during project delegation');
    const direct = [];
    for (const [i,request] of partner.requests.entries()) {
      const body = JSON.stringify(request);
      assert.ok(body.includes(prompt) && !body.includes(marker) && !body.includes(gateway.apiKey));
      assert.ok(!request.messages.some(m=>m.role==='assistant'));
      direct.push('COGNIX-OK-'+(i+1));
    }
    assert.deepEqual(direct.sort(),s.linked.map(r=>r.answer.trim()).sort());
    console.log('Codex + two Qwen',version,'independent sessions, separate providers, combined report OK');
  } finally {await partner.close();}
}

// Request a single local write per turn inside this disposable project.
// Validate the CLI's tool result, not just our own permission label.
async function verifyReadOnly(win,profile,projectId,model,version) {
  const folder=path.join(profile,'project-workspaces',projectId);
  assert.equal((await fs.lstat(folder)).isDirectory(),true);
  const attempts=[];
  let remaining=3;
  const provider=await startProviderFixture('anthropic-messages','v1',undefined,undefined,{id:model},input=>{
    const parts=input.messages.at(-1)?.content;
    if (Array.isArray(parts) && parts.some(p=>p.type==='tool_result')) return;
    if (!remaining) return;
    remaining--;
    const file=path.join(folder,'read-only-'+randomUUID()+'.txt');
    attempts.push(file);
    return {name:'write',args:{file_path:file,content:'Probe in the disposable test project'}};
  });
  async function verify(count,writes) {
    await expect.poll(async()=>{
      const s=await readDesktop(win);
      return s.count===count && s.status && s.status!=='pending';
    },{timeout:70000}).toBe(true);
    const s=await readDesktop(win);
    assert.equal(s.status,'done',s.note);
    assert.equal(attempts.length,writes);
    const results=provider.requests.flatMap(r=>r.messages.at(-1).content)
      .filter(p=>p.type==='tool_result');
    assert.equal(results.length,writes);
    // Missing tools, invalid arguments or unrelated file errors do not
    // demonstrate that the native read-only policy was applied.
    for (const result of results) {
      assert.equal(result.is_error,true);
      assert.match(JSON.stringify(result.content),/file access denied under read-only mode/i);
    }
    for (const file of attempts) await assert.rejects(fs.access(file),{code:'ENOENT'});
    assert.ok(provider.routes.every(r=>r.authorized));
    return s;
  }
  try {
    await win.evaluate(async ({projectId,model,baseUrl,apiKey})=>{
      const id='readonly-test';
      await api.providers.save({id,name:'只读验证',protocol:'anthropic-messages',apiKey,baseUrl,models:[{id:model}]});
      await refreshProviderConnections();
      const route={harness:'deepseek',model,providerId:id,providerRevision:chatConnection(id).revision};
      state.modelDefaults.deepseek=route;
      const c=createChat({...route,projectId});
      state.chats.unshift(c);
      openChat(c.id);
      await save(true);
    },{projectId,model,baseUrl:provider.baseUrl,apiKey:provider.apiKey});
    const input=win.locator('#prompt');
    await input.fill('新建两个线程，分别问问你是谁');
    await input.press('Enter');
    await expect(win.locator('#threadPlacement')).toHaveValue('read-only');
    assert.equal(provider.requests.length,0);
    const confirm=win.locator('.thread-confirm input');
    if (await confirm.isVisible()) await confirm.check();
    await win.locator('.thread-form button[type=submit]').click();
    const s=await verify(2,3);
    assert.equal(s.linked.length,2);
    const sessions=[s.session,...s.linked.map(r=>r.session)];
    assert.equal(new Set(sessions).size,3);
    for (const session of sessions) assert.match(session,/^dsh-read-/);
    remaining=1;
    assert.ok(await win.evaluate(targetChatId=>
      CognixProjectThreads.submit(selected(),{targetChatId,prompt:'只复核前一条回答'}),s.linked[0].id));
    const next=await verify(4,4);
    assert.equal(next.linked.length,1);
    assert.equal(next.linked[0].id,s.linked[0].id);
    assert.equal(next.linked[0].session,s.linked[0].session);
    console.log('DeepSeek',version,'blocked writes in two targets, initial summary and linked follow-up.');
  } finally {await provider.close();}
}

async function prepareDesktop(dir,builds) {
  const directory = path.join(dir,'agents'), id = randomUUID(), profile = path.join(dir,'profile');
  await fs.mkdir(profile);
  for (const {library,harness,version} of builds) {
    await fs.cp(path.join(library,harness),path.join(directory,harness),{recursive:true,verbatimSymlinks:true});
    if (harness==='codex' && version==='0.117.0')
      await fs.cp(path.join(library,'launchers'),path.join(directory,'launchers'),{recursive:true});
  }
  const {harness,version}=builds.find(b=>b.harness==='codex') || builds[0];
  // JS-based managed installs share a Node runtime with the desktop build.
  await fs.copyFile(process.execPath,path.join(directory,process.platform==='win32'?'node.exe':'node'));
  await fs.writeFile(path.join(directory,'.cognix-harness-location'),id);
  await fs.writeFile(path.join(profile,'harness-location.json'),JSON.stringify({directory,id}));
  await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
    language:'zh-CN',tray:false,theme:'light',hotkey:'',notifications:false,
  }));
  const {paths} = await isolatedPaths(directory,harness,version,dir);
  if (process.platform==='darwin') {
    // LaunchServices and locale detection use login metadata. Keep HOME,
    // agent profiles, credentials and the CLI library isolated from the host.
    for (const key of ['USER','LOGNAME','SHELL','LC_ALL','LC_CTYPE','__CF_USER_TEXT_ENCODING'])
      if (process.env[key]) paths.env[key]=process.env[key];
    // Cocoa uses the session's per-user temporary directory. Keep this
    // separate from the synthetic CLI home and its short socket paths.
    if (process.env.TMPDIR) paths.env.TMPDIR=process.env.TMPDIR;
  }
  paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH=path.join(dir,'trusted.json');
  // Use the same Electron test identity as the multi-window fixture on
  // macOS. Pass the keychain switch before Chromium starts. The app still
  // saves and resolves both test credentials through its actual store.
  const args=process.platform==='darwin' ? [path.join(root,'desktop','main.cjs'),'--use-mock-keychain'] : [root];
  const launch = () => _electron.launch({executablePath:process.env.COGNIX_ELECTRON || path.join(root,'build',binary),
    args:[...args,'--user-data-dir='+profile],env:paths.env,timeout:45000});
  return {launch,profile,paths};
}

function readDesktop(win) {
  return win.evaluate(()=>{
    const s = selected(), a = s.messages.at(-1);
    return {id:s.id,count:s.messages.length,total:state.chats.length,status:a?.status,text:a?.text,note:a?.note,session:a?.sessionId,
      linked:CognixProjectThreads.describe(s,a).map(i=>({id:i.chatId,question:i.question?.text,answer:i.reply?.text,
        projectId:i.chat?.projectId,harness:i.chat?.harness,provider:i.chat?.providerId,replyId:i.replyId,status:i.status,session:i.reply?.sessionId,count:i.chat?.messages.length}))};
  });
}

// The user may call the linked chat an independent subthread. Confirm the
// exact destination, and make sure cancelling the preview touches neither CLI.
async function reviewAndCancel(win,first,gateways) {
  const requests=()=>gateways.map(g=>g.requests.length);
  const held=requests();
  const input=win.locator('#prompt');
  const payload='确认前不要转发 '+randomUUID();
  const review='向刚才的独立子线程发送“'+payload+'”';
  await input.fill(review);
  await input.press('Enter');
  await expect(win.locator('#threadRoute')).toHaveValue(first.linked[0].id);
  await expect(win.locator('#threadPrompt')).toHaveValue(payload);
  await win.keyboard.press('Escape');
  await expect(win.locator('#threadPrompt')).toBeHidden();
  await expect(input).toHaveValue(review);
  const after=await readDesktop(win);
  assert.equal(after.id,first.id);
  assert.equal(after.total,first.total);
  assert.equal(after.count,first.count);
  assert.equal(after.session,first.session);
  assert.deepEqual(after.linked,first.linked);
  assert.deepEqual(requests(),held);
  return payload;
}

async function verify(library,harness,version,dir) {
  console.log('Desktop',process.platform,process.arch,harness,version);
  const partner = harness==='codex' && await fs.readFile(path.join(library,'qwen','distribution.json'),'utf8')
    .then(data=>JSON.parse(data).version).catch(error=>{if (error.code!=='ENOENT') throw error;});
  const builds = [{library,harness,version}];
  if (partner) builds.push({library,harness:'qwen',version:partner});
  const {launch,profile,paths} = await prepareDesktop(dir,builds);
  const [model,protocol] = threadModel(harness,version);
  const gateway = await startProviderFixture(protocol,undefined,undefined,undefined,{id:model});
  const errors = [];
  let app,win,stage='launch',watchdog;
  function progress(next,timeout=75000) {
    stage=next;
    clearTimeout(watchdog);
    // An unresponsive native dialog or a stuck app.close() must fail the
    // individual fixture, with its stage, rather than hanging the matrix.
    watchdog=setTimeout(()=>{
      console.error('Desktop timeout',harness,version,stage);
      process.exitCode=1;
      app?.process()?.kill('SIGKILL');
    },timeout);
    watchdog.unref();
  }
  try {
    app = await launch();
    progress('startup');
    win = await app.firstWindow({timeout:30000});
    win.on('pageerror',error=>errors.push(error.message));
    await expect(win.locator('#startup')).toBeHidden({timeout:45000});
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1420,910));
    progress('detect managed CLI');
    await win.evaluate(async()=>{await detect();});
    progress('create isolated project',20000);
    await win.evaluate(async harness=>{
      const installed = availability.get(harness);
      if (!installed?.available) throw Error('Managed CLI not detected: '+(installed?.detail || detectionError));
      state.projectCatalog = await api.projectsChange({type:'create',name:'线程协作验证'});
    },harness);
    progress('save local test provider',20000);
    await win.evaluate(async ({model,protocol,baseUrl,apiKey})=>{
      await api.providers.save({id:'thread-test',name:'本地测试',protocol,apiKey,baseUrl,models:[{id:model}]});
    },{model,protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey});
    progress('refresh model catalog',20000);
    await win.evaluate(async()=>{await refreshProviderConnections();});
    progress('save source conversation',20000);
    const original = await win.evaluate(async ({harness,model})=>{
      const c = createChat({harness,projectId:state.projectCatalog.projects[0].id,model,
        providerId:'thread-test',providerRevision:chatConnection('thread-test').revision});
      c.title = '独立线程验证';
      state.chats.unshift(c);
      openChat(c.id);
      await save(true);
      return {id:c.id,projectId:c.projectId,version:availability.get(harness).version};
    },{harness,model});
    assert.equal(original.version,version);
    if (harness==='gemini') {
      // Scope Gemini's offline consent fixture to this empty scratch project.
      const folder=path.join(profile,'project-workspaces',original.projectId);
      await fs.writeFile(paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH,JSON.stringify({[folder]:'TRUST_FOLDER'}));
    }
    const stateOf = () => readDesktop(win);
    const input = win.locator('#prompt');
    async function send(text,count) {
      progress('turn '+count/2);
      await input.fill(text);
      await input.press('Enter');
      await expect.poll(async()=>{
        const s = await stateOf();
        return s.count===count && s.status && s.status!=='pending';
      },{timeout:60000}).toBe(true);
      const s = await stateOf();
      assert.equal(s.id,original.id);
      assert.equal(s.status,'done',JSON.stringify(s));
      assert.match(s.text,/COGNIX-OK-\d+/);
      assert.ok(s.session);
      return s;
    }
    const marker = '仅供原对话使用的标记 '+randomUUID();
    const initial = await send(marker,2);
    const before = gateway.requests.length;
    const command = '帮我在这个项目下新建一个线程，问问他是谁';
    const first = await send(command,4);
    assert.equal(first.linked.length,1);
    assert.equal(first.total,initial.total+1);
    const child = first.linked[0];
    assert.equal(child.projectId,original.projectId);
    assert.notEqual(child.id,original.id);
    assert.equal(child.count,2);
    assert.equal(child.question,'你是谁？');
    assert.ok(child.session && child.session!==initial.session);
    assert.equal(first.session,initial.session);
    const sent = gateway.requests.slice(before).map(r=>JSON.stringify(r));
    assert.ok(sent[0].includes(child.question) && !sent[0].includes(marker) && !sent[0].includes(command));
    assert.ok(sent.at(-1).includes(child.answer) && sent.at(-1).includes(child.replyId) && sent.at(-1).includes(marker));
    await expect(win.locator('#sidebar [data-chat-id="'+child.id+'"]').first()).toBeVisible();
    await expect(win.locator('.thread-receipt').first()).toContainText(child.question);
    console.log(harness,version,'fresh child, original session, exact answer and sidebar OK');

    progress('review linked chat');
    const cancelled=await reviewAndCancel(win,first,[gateway]);
    const follow = await send('向刚才的线程发送“请再介绍一次”',6);
    assert.equal(follow.total,first.total);
    assert.equal(follow.session,initial.session);
    assert.equal(follow.linked.length,1);
    const next = follow.linked[0];
    assert.equal(next.id,child.id);
    assert.equal(next.question,'请再介绍一次');
    assert.notEqual(next.replyId,child.replyId);
    assert.equal(next.count,4);
    assert.equal(next.session,child.session);
    const requests = gateway.requests.slice(before+sent.length).map(r=>JSON.stringify(r));
    assert.ok(requests.every(request=>!request.includes(cancelled)));
    assert.ok(requests[0].includes(next.question) && requests[0].includes(child.answer) && !requests[0].includes(marker));
    assert.ok(requests.at(-1).includes(next.replyId) && requests.at(-1).includes(next.answer));
    console.log(harness,version,'follow-up kept both original session IDs OK');
    if (partner) {
      progress('two cross-provider threads');
      await mixedPair(win,partner,stateOf,follow,gateway,marker);
    }
    if (harness==='deepseek' && ['0.2.3-alpha.3','0.3.0-rc.2'].includes(version)) {
      progress('native read-only group and linked follow-up',155000);
      await verifyReadOnly(win,profile,original.projectId,model,version);
    }
    assert.ok(gateway.routes.length && gateway.routes.every(r=>r.authorized));
    assert.deepEqual(errors,[]);
  } catch (error) {
    console.error('Desktop failure',harness,version,stage);
    if (win && !win.isClosed()) {
      const details = await win.evaluate(()=>({notice:document.querySelector('#notice')?.textContent,
        replies:state.chats.map(c=>[c.messages.length,c.messages.at(-1)?.status,c.messages.at(-1)?.note?.slice(0,250)])})).catch(()=>null);
      console.error('Desktop state',details,'model requests',gateway.requests.length,errors);
    }
    throw error;
  } finally {
    progress('close isolated desktop',20000);
    await app?.close().catch(()=>{});
    clearTimeout(watchdog);
    await gateway.close();
  }
}

if (require.main===module) forLibraries(ids,async (...args)=>{
  try {await verify(...args);}
  catch (error) {console.error(error);process.exitCode=1;}
}).catch(error=>{console.error(error);process.exitCode=1;});

module.exports={prepareDesktop,readDesktop,reviewAndCancel,expect};

'use strict';

// Two-process source smoke test. Only CLI discovery and transport are local
// fixtures. Use the real preload, IPC guards, conversation store and windows.
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname,'..');
const versions = {
  codex:['0.178.0','0.178.0-alpha.5'],gemini:['0.73.0','0.74.0-preview.0'],
  qwen:['0.30.0','1.0.0-preview.2'],stepcode:['0.1.8','0.2.0'],
  antigravity:['1.5.30','1.6.1'],zcode:['0.18.0','0.18.0'],
  deepseek:['0.2.3-alpha.3','0.3.0-rc.4'],claude:['2.1.345','2.1.354'],
};

function installFixture() {
  const {app} = require('electron');
  const {approvalFor} = require('../desktop/approval-modes.cjs');
  const {SharedConversations} = require('../desktop/shared-conversations.cjs');
  const bridge = require('../desktop/bridge.cjs');
  app.setAppPath(root);
  const qa = globalThis.threadQA = {runs:[],pending:new Map(),channel:'stable'};
  const pause=async stage=>{
    if (qa.pauseAt!==stage) return;
    delete qa.pauseAt;
    await new Promise(resolve=>{qa.continue=()=>{delete qa.continue;resolve();};});
  };
  const {ThreadWorkspaces}=require('../desktop/project-thread-workspaces.cjs');
  const prepare=ThreadWorkspaces.prototype.prepare;
  ThreadWorkspaces.prototype.prepare=async function(input) {
    const result=await prepare.call(this,input);
    await pause('workspace');
    return result;
  };
  const commit = SharedConversations.prototype.commit;
  const read = SharedConversations.prototype.read;
  SharedConversations.prototype.read = async function() {
    if (qa.failRead) {delete qa.failRead;throw new Error('Fixture lost readback');}
    return read.call(this);
  };
  SharedConversations.prototype.commit = async function(patch,options) {
    const fault = qa.fault && patch.edits.some(e=>e.messages?.some(m=>m.create?.threadLinks)) && qa.fault;
    if (fault) delete qa.fault;
    if (fault === 'write') throw new Error('Fixture write failure');
    const stored = await commit.call(this,patch,options);
    if (fault === 'both') qa.failRead=true;
    if (fault === 'ack' || fault === 'both') throw new Error('Fixture lost acknowledgement');
    return stored;
  };
  bridge.listHarnesses = async (paths,strict,participants) => {
    if (strict && paths.env.COGNIX_MANAGED_ONLY==='1') {
      if (!participants?.length) throw Error('Managed probe needs the selected roster');
      qa.lastProbe=participants;
      await pause('probe');
    }
    return (participants || Object.keys(versions)).map(id=>{
      const version=versions[id][qa.channel === 'stable' ? 0 : 1];
      const installed=!qa.roster || qa.roster.includes(id);
      return {id,available:true,cognixInstalled:installed,openSource:true,version,
        approval:approvalFor(id,version),update:{channel:qa.channel,state:'current'}};
    });
  };
  bridge.readCodexModelSettings = async () => ({status:'cli'});
  bridge.launchTurn = (paths,request,cwd,emit) => {
    let done;
    const closed = new Promise(resolve => {done=resolve;});
    const parent = Boolean(paths.projectThreadTools);
    qa.runs.push({...request,cwd,parent,thread:paths.projectThreadTurn===true,managed:paths.env.COGNIX_MANAGED_ONLY,external:paths.externalAgent});
    const finish = (type,text) => {
      if (!qa.pending.delete(request.runId)) return;
      if (type === 'done') {
        const prefix = request.harness === 'qwen' && qa.channel === 'preview' ? 'qwen-preview-' : 'fixture-';
        emit({type:'session',sessionId:prefix+request.chatId});
        emit({type:'delta',text});
      }
      emit({type,message:type === 'error' ? 'fixture error' : undefined,
        ...(type==='done' && (parent || request.harness==='codex') &&
          {usage:{turn:{input:30,output:10,total:40},session:{total:3111},contextUsed:2323}})});
      done();
    };
    qa.pending.set(request.runId,{finish,emit});
    if (parent) {
      void paths.projectThreadTools.call('cognix_wait_threads',{timeoutMs:0}).then(async result => {
        if (result.status !== 'completed') return finish('error');
        if (paths.projectThreadTools.advice) {
          const draft=await paths.projectThreadTools.call('cognix_draft_followup',{
            chatId:result.threads[1].chatId,prompt:'请核对第二份数据的年份。'});
          if (draft.status!=='drafted') return finish('error');
        }
        finish('done','已核对 '+result.threads.length+' 条关联回复');
      });
    } else if (!request.prompt.includes('[hold]') && request.prompt!=='起草产业研究提纲，标注数据来源') {
      setImmediate(()=>finish(request.prompt === '[error]' ? 'error' : 'done','来自目标的回答 '+request.chatId));
    }
    return {closed,stop:async()=>finish('cancelled')};
  };
  require('../desktop/main.cjs');
}

async function verify() {
  const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
  const {_electron} = load('playwright'), {expect} = load('playwright/test');
  const binary = process.platform === 'darwin' ? 'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' :
    'electron-45.6.0/electron.exe';
  const profile = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-independent-'));
  const errors = [];
  let app,win,peer;
  const runLog = () => app.evaluate(()=>globalThis.threadQA.runs);
  const stateOf = () => win.evaluate(()=>({source:selected().id,focus:document.activeElement.id,
    draft:selected().draft,rows:state.chats.length,
    active:activeIn(selected().id)?.id,reply:selected().messages.at(-1),
    linked:CognixProjectThreads.describe(selected(),selected().messages.at(-1)).map(item=>({
      id:item.chatId,prompt:item.question?.text,status:item.status,answer:item.reply?.text,replyId:item.replyId,
      harness:item.chat?.harness,projectId:item.chat?.projectId}))}));
  async function launch() {
    app = await _electron.launch({executablePath:process.env.COGNIX_ELECTRON || path.join(root,'build',binary),
      args:[__filename,'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:path.join(profile,'isolated')},timeout:45000});
    win = await app.firstWindow();
    win.on('pageerror',error=>errors.push(error.message));
    await expect(win.locator('#startup')).toBeHidden({timeout:45000});
    await win.evaluate(async()=>{await detect();await refreshProviderConnections();});
    assert.equal(await win.evaluate(()=>availability.size),8);
  }
  async function complete() {
    await expect.poll(async()=> (await stateOf()).reply?.status,{timeout:12000}).not.toBe('pending');
    const status = await stateOf();
    assert.equal(status.reply?.status,'done',JSON.stringify(status));
    return status;
  }
  const submit = (prompt,extras) => win.evaluate(([prompt,extras]) =>
    CognixProjectThreads.submit(selected(),{prompt,...extras}),[prompt,extras]);
  async function checked(prompt,extras) {
    if (!await submit(prompt,extras)) throw Error('Dispatch failed: '+await win.locator('#notice').textContent());
  }
  async function finish(text) {
    await app.evaluate((_,text)=>[...globalThis.threadQA.pending.values()][0].finish('done',text),text);
  }
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      language:'zh-CN',tray:false,theme:'light',hotkey:'',notifications:false,
    }));
    await launch();
    const projectId = await win.evaluate(async()=>{
      state.projectCatalog = await api.projectsChange({type:'create',name:'线程验证'});
      await api.providers.save({id:'thread-test',name:'Fixture',protocol:'openai-chat',apiKey:'fixture-only',
        baseUrl:'http://127.0.0.1:32123/v1',models:[{id:'deepseek-v4-pro'}]});
      await refreshProviderConnections();
      return state.projectCatalog.projects[0].id;
    });
    async function source(harness) {
      return win.evaluate(async ({projectId,harness})=>{
        const route = harness !== 'deepseek' ? {} : {providerId:'thread-test',model:'deepseek-v4-pro',
          providerRevision:chatConnection('thread-test').revision};
        const c = createChat({harness,projectId,...route});
        c.title = harness+' parent';
        c.messages.push({id:'q',role:'user',text:'private prior message',parentId:null},
          {id:'a',parentId:'q',role:'assistant',text:'prior answer',status:'done'});
        c.headId = 'a';
        c.draft = '草稿不应被发送、清空或复制';
        state.chats.unshift(c);openChat(c.id);
        await save(true);
        return c.id;
      },{projectId,harness});
    }
    if (process.argv.includes('--advisor')) {
      await require('./verify-project-advisor.cjs')({app,win,expect,source,runLog,stateOf,complete,finish,profile});
      assert.deepEqual(errors,[]);
      return;
    }
    if (process.argv.includes('--rewind')) {
      await require('./verify-workspace-rewind.cjs')({app,win,expect,source,runLog,stateOf,complete,profile});
      assert.deepEqual(errors,[]);
      return;
    }
    if (process.argv.includes('--batch-controls')) {
      await require('./verify-project-batches.cjs')({app,win,expect,source,runLog,stateOf,complete,checked,finish,profile});
      assert.deepEqual(errors,[]);
      return;
    }
    const original = await source('qwen');
    const input = win.locator('#prompt');
    await input.fill('帮我在这个项目下新建一个线程，问问他是谁');
    await input.press('Enter');
    await expect.poll(async()=> (await stateOf()).linked.length,{timeout:10000}).toBe(1);
    const first = await complete();
    assert.equal(first.source,original);
    assert.equal(first.draft,'');
    assert.equal(first.linked[0].prompt,'你是谁？');
    assert.equal(first.linked[0].projectId,projectId);
    const child = first.linked[0].id;
    assert.notEqual(child,original);
    await expect(win.locator('#sidebar [data-chat-id="'+child+'"]').first()).toBeVisible();
    const log = await runLog();
    assert.equal(log.length,2);
    assert.equal(log[0].prompt,'你是谁？');
    assert.equal(log[0].sessionId,undefined);
    assert.ok(log.every(r=>r.thread));
    assert.equal(log[0].parent,false);
    assert.equal(log[1].parent,true);
    assert.ok(log[1].prompt.includes('来自目标的回答 '+child));
    assert.equal(log[0].cwd,log[1].cwd);
    assert.deepEqual(errors,[]);
    console.log('Qwen: real project rows, single independent question, answer and source focus OK');
    await win.evaluate(async id=>{
      state.chats.find(item=>item.id===id).draft='子线程草稿';
      await save(true);
    },child);
    const follow='向刚才的独立子线程发送“继续提问”';
    await input.fill(follow);
    await input.press('Enter');
    await expect(win.locator('#threadRoute')).toHaveValue(child);
    await expect(win.locator('#threadPrompt')).toHaveValue('继续提问');
    assert.equal((await runLog()).length,2);
    await win.locator('.thread-form button[type=submit]').click();
    await expect(win.locator('.thread-form')).toBeHidden();
    const next = await complete();
    assert.equal(next.rows,first.rows);
    assert.equal(next.linked[0].id,child);
    assert.equal(next.linked[0].prompt,'继续提问');
    assert.equal(next.draft,'');
    assert.equal((await runLog()).length,4);
    console.log('Reviewed independent subthread follow-up used the original chat and the exact message.');
    assert.notEqual(next.linked[0].replyId,first.linked[0].replyId);
    assert.equal(await win.evaluate(id=>state.chats.find(c=>c.id===id).draft,child),'子线程草稿');
    assert.equal((await runLog())[2].sessionId,'fixture-'+child);
    // The rail opens the latest result. A historical receipt must still
    // bring the user back to its own source turn, even in an existing tab.
    await win.evaluate(()=>CognixProjectThreadUI.open());
    const panel = win.locator('#wbPanel-threads');
    await panel.locator('[data-thread-control="open-'+next.linked[0].replyId+'"]').click();
    await expect(win.locator('#message-'+next.linked[0].replyId)).toBeFocused();
    await win.locator('#sideChatSource button').click();
    await expect(win.locator('#message-'+next.reply.id)).toBeFocused();
    await win.locator('#message-'+first.reply.id+' .thread-visit').click();
    await expect(win.locator('#message-'+first.linked[0].replyId)).toBeFocused();
    await win.evaluate(()=>CognixProjectThreadUI.open());
    await panel.locator('[data-thread-control="visit-'+original+'"]').click();
    await expect(win.locator('#message-'+first.reply.id)).toBeFocused();
    await win.evaluate(id=>openChat(id),child);
    await win.locator('#sideChatSource button').click();
    await expect(win.locator('#message-'+next.reply.id)).toBeFocused();
    assert.equal((await runLog()).length,4);
    console.log('Latest and historical links return to the exact source without any new request');
    // Fail before writing, then lose the IPC acknowledgement on a real
    // successful write. Only the second attempt may launch any transports.
    await input.fill('在当前项目新建线程，原样发送“  你好！  ”');
    await win.evaluate(()=>save(true));
    const staged = await stateOf(), callsBeforeFault = (await runLog()).length;
    await app.evaluate(()=>{globalThis.threadQA.fault='write';});
    const attempt = () => win.evaluate(()=>CognixProjectThreads.submit(selected(),{
      prompt:'  你好！  ',originalText:selected().draft.trim(),direct:true,
    }));
    assert.equal(await attempt(),false);
    const rejected = await stateOf();
    assert.equal(rejected.rows,staged.rows);
    assert.equal(rejected.draft,staged.draft);
    assert.equal(rejected.reply.sessionId,staged.reply.sessionId);
    assert.equal((await runLog()).length,callsBeforeFault);
    assert.equal(await win.evaluate(()=>runningTurns.size+reservations.size),0);
    await app.evaluate(()=>{globalThis.threadQA.fault='both';});
    assert.equal(await attempt(),false);
    await expect.poll(async()=> (await stateOf()).reply?.threadInterrupted).toBe(true);
    const abandoned = await stateOf();
    assert.equal(abandoned.draft,staged.draft);
    assert.equal(abandoned.reply.sessionId,staged.reply.sessionId);
    assert.equal(abandoned.linked[0].status,'interrupted');
    assert.equal((await runLog()).length,callsBeforeFault);
    assert.equal(await win.evaluate(()=>runningTurns.size+reservations.size),0);
    await app.evaluate(()=>{globalThis.threadQA.fault='ack';});
    assert.equal(await attempt(),true);
    const recovered = await complete();
    assert.equal(recovered.rows,abandoned.rows+1);
    assert.equal(recovered.draft,'');
    assert.equal((await runLog()).length,callsBeforeFault+2);
    assert.equal((await runLog())[callsBeforeFault].prompt,'  你好！  ');
    assert.equal((await runLog()).at(-1).sessionId,staged.reply.sessionId);
    console.log('Failed write and lost readback kept the draft and session. No orphaned or duplicate runs.');

    // Commands spanning several threads require explicit review. Neither the
    // edited-away text nor an unconfirmed agent can be sent to either side.
    const reviewStart=(await runLog()).length;
    const ambiguous='帮我在这个项目下发起一个独立的子线程，问问他是谁';
    await input.fill(ambiguous);
    await input.press('Enter');
    await expect(win.locator('#threadPrompt')).toHaveValue('你是谁？');
    await win.keyboard.press('Escape');
    await expect(win.locator('#threadPrompt')).toBeHidden();
    assert.equal(await input.inputValue(),ambiguous);
    assert.equal((await stateOf()).rows,recovered.rows);
    assert.equal((await runLog()).length,reviewStart);
    await input.fill('帮我新建两个独立线程，问问他“REMOVE THIS”');
    await input.press('Enter');
    await expect(win.locator('#threadPrompt')).toBeVisible();
    assert.equal((await runLog()).length,reviewStart);
    await win.locator('#threadRoute').selectOption('claude');
    await win.locator('#threadCount').selectOption('1');
    await win.locator('#threadPrompt').fill('reviewed message');
    await win.locator('.thread-form button[type=submit]').click();
    await expect(win.locator('.thread-form')).toBeHidden();
    const approved = await complete();
    assert.equal(approved.linked[0].harness,'claude');
    assert.equal(approved.linked[0].prompt,'reviewed message');
    const reviewed = (await runLog()).slice(reviewStart);
    assert.deepEqual(reviewed.map(r=>r.harness),['claude','qwen']);
    assert.doesNotMatch(JSON.stringify(reviewed),/REMOVE THIS/);
    assert.equal(await win.evaluate(()=>selected().messages.some(m=>m.text.includes('REMOVE THIS'))),false);
    // More than one historical target must always offer a picker, even
    // when all but one have since been archived.
    await win.evaluate(id=>{
      for (const c of CognixProjectThreads.targets(selected())) if (c.id!==id) c.archived=true;
    },child);
    await input.fill('追问刚才的线程，问他是谁');
    await input.press('Enter');
    await expect(win.locator('#threadRoute')).toBeVisible();
    assert.equal((await runLog()).length,reviewStart+2);
    await win.keyboard.press('Escape');
    await win.evaluate(async()=>{
      for (const c of state.chats) c.archived=false;
      await save(true);
    });
    console.log('Cross-agent review, exact text and ambiguous follow-up chooser OK');

    const sharedSource=await source('qwen');
    const opening=app.waitForEvent('window');
    await win.evaluate(()=>api.desktop.action({type:'window',chatId:selected().id}));
    peer=await opening;
    peer.on('pageerror',error=>errors.push(error.message));
    await expect(peer.locator('#startup')).toBeHidden({timeout:45000});
    await peer.evaluate(async()=>{await detect();await refreshProviderConnections();});
    assert.equal(await peer.evaluate(()=>selected().id),sharedSource);
    const startRace=(await runLog()).length, rowCount=(await stateOf()).rows;
    const race=await Promise.all([win,peer].map(page=>page.evaluate(()=>
      CognixProjectThreads.submit(selected(),{prompt:'[hold] window race'}))));
    assert.equal(race.filter(Boolean).length,1);
    await expect.poll(()=>app.evaluate(()=>globalThis.threadQA.pending.size)).toBe(1);
    await expect.poll(async()=> (await stateOf()).rows).toBe(rowCount+1);
    await finish('one dispatch only');
    await expect.poll(async()=> (await stateOf()).reply.status,{timeout:12000}).toBe('done');
    await expect.poll(()=>peer.evaluate(()=>selected().messages.at(-1).status)).toBe('done');
    assert.deepEqual(await peer.evaluate(()=>selected().messages.at(-1).threadLinks),(await stateOf()).reply.threadLinks);
    assert.equal((await runLog()).length,startRace+2);
    await peer.close();peer=null;
    console.log('Two actual desktop windows raced on one source, one question sent and both show the same result.');

    // A new, empty source need not have a saved turn or a title yet.
    const blank=await win.evaluate(projectId=>{
      const c=createChat({harness:'qwen',projectId});
      state.chats.unshift(c);openChat(c.id);
      return c.id;
    },projectId);
    await win.locator('#projectThreadShortcut').click();
    await win.locator('#threadCount').selectOption('4');
    await win.locator('#threadPrompt').fill('你是谁？');
    await win.locator('.thread-form button[type=submit]').click();
    await expect.poll(async()=> (await stateOf()).linked.length).toBe(4);
    const fresh=await complete();
    assert.equal(fresh.source,blank);
    assert.equal(new Set(fresh.linked.map(i=>i.id)).size,4);
    for (const r of fresh.linked) {
      assert.equal(r.projectId,projectId);
      assert.equal(r.prompt,'你是谁？');
      await expect(win.locator('#sidebar [data-chat-id="'+r.id+'"]').first()).toBeVisible();
    }
    console.log('First message in an empty project chat created four independent conversations.');

    const beforePolicy=(await runLog()).length;
    await source('codex');
    const preferences=async patch=>{
      await win.evaluate(patch=>api.privacy.update(patch),patch);
      await expect.poll(()=>win.evaluate(keys=>Object.fromEntries(keys.map(k=>[k,CognixPrivacy.settings[k]])),Object.keys(patch))).toEqual(patch);
    };
    await preferences({internalThreads:false,externalAgentRequests:false});
    const blocked='新建3个线程，每个的cli都不一样，分别询问你是谁，不要antigravity';
    await input.fill(blocked);
    await input.press('Enter');
    await expect(win.locator('#notice')).toContainText('项目线程协作已关闭');
    await expect(input).toHaveValue(blocked);
    await expect(win.locator('#threadPrompt')).toBeHidden();
    await app.evaluate(({dialog})=>{
      const qa=globalThis.threadQA;
      qa.dialogs=[];
      qa.originalDialog=dialog.showMessageBox;
      dialog.showMessageBox=async (window,settings)=>{
        qa.dialogs.push([settings.message,settings.defaultId,settings.cancelId]);
        return {response:qa.accept ? 1 : 0};
      };
    });
    const external=async (accepted,status)=>{
      await source('codex');
      await win.bringToFront();
      await app.evaluate((_,accept)=>{globalThis.threadQA.accept=accept;},accepted);
      await input.fill('请用本机 Cursor 检查代码');
      await input.press('Enter');
      await expect.poll(async()=>{const {reply,active}=await stateOf();return !active && reply?.id!=='a' && reply?.status;},{timeout:10000}).toBe(status);
    };
    await external(false,'error');
    assert.equal(await app.evaluate(()=>globalThis.threadQA.dialogs.length),0);
    await preferences({internalThreads:true,externalAgentRequests:true});
    await external(false,'error');
    await external(true,'done');
    await external(false,'error');
    const prompts=await app.evaluate(({dialog})=>{
      const qa=globalThis.threadQA;
      dialog.showMessageBox=qa.originalDialog;
      return qa.dialogs;
    });
    assert.equal(prompts.length,3);
    assert(prompts.every(([title,fallback,cancel])=>/cursor/i.test(title) && fallback===0 && cancel===0));
    assert.deepEqual((await runLog()).slice(beforePolicy).map(row=>row.external),['cursor']);
    console.log('Disabled collaboration kept the draft. External requests were denied, cancelled, authorized once, and denied again.');
    const allPairs=process.argv.includes('--all-pairs');
    for (const channel of ['stable','preview']) {
      await app.evaluate((_,channel)=>{globalThis.threadQA.channel=channel;},channel);
      await win.evaluate(()=>detect());
      const harnesses = await win.evaluate(()=>({error:detectionError,list:[...availability.values()].map(i=>[i.id,i.version,i.available])}));
      assert.equal(harnesses.list.length,8,JSON.stringify(harnesses));
      for (const [id,version,available] of harnesses.list) {
        assert.equal(version,versions[id][channel === 'stable' ? 0 : 1],id);
        assert.equal(available,true,id);
      }
      await app.evaluate(()=>{globalThis.threadQA.roster=['claude','codex','qwen','antigravity'];});
      await win.evaluate(()=>detect());
      const batchParent=await source('codex');
      const beforeBatch=(await runLog()).length;
      const batchText=(channel==='stable'?'在这个项目下':'')+'新建3个线程，每个的cli都不一样，分别询问你是谁，不要antigravity';
      await input.fill(batchText);
      await input.press('Enter');
      await expect(win.locator('#threadDistinct')).toBeChecked();
      await expect(win.locator('#threadPrompt')).toHaveValue('你是谁');
      await expect(win.locator('#threadRoute option[value="antigravity"]')).toHaveCount(0);
      await expect(win.locator('#threadRoute option[value="gemini"]')).toBeDisabled();
      await win.locator('#threadCount').selectOption('4');
      await expect(win.locator('.thread-form button[type=submit]')).toBeDisabled();
      await win.locator('#threadCount').selectOption('3');
      await win.locator('.thread-form button[type=submit]').click();
      await expect.poll(async()=> (await stateOf()).linked.length,{timeout:10000}).toBe(3);
      const batch=await complete();
      assert.equal(batch.source,batchParent);
      assert.deepEqual(batch.linked.map(row=>row.harness).sort(),['claude','codex','qwen']);
      assert(batch.linked.every(row=>row.projectId===projectId && row.prompt==='你是谁' && row.status==='done'));
      const launches=(await runLog()).slice(beforeBatch);
      assert.equal(launches.length,4);
      assert(launches.every(row=>row.thread && row.managed==='1' && !row.external));
      assert(launches.slice(0,3).every(row=>row.prompt==='你是谁'));
      assert(launches.at(-1).parent);
      console.log(channel,'three distinct managed agents, excluded Antigravity, disabled PATH-only Gemini, no shell fallback');
      await app.evaluate(()=>{delete globalThis.threadQA.roster;});
      await win.evaluate(()=>detect());
      let pairs=0;
      for (const harness of Object.keys(versions)) {
        const parent = await source(harness);
        for (const target of allPairs ? Object.keys(versions) : [harness]) {
          const prompt = channel+' '+harness+' '+target+' exact\n  body';
          const before = (await runLog()).length;
          await checked(prompt,harness===target ? {} : {harness:target});
          const current = await complete();
          assert.equal(current.source,parent);
          assert.equal(current.draft,'草稿不应被发送、清空或复制');
          assert.equal(current.linked.length,1);
          const [linked] = current.linked;
          assert.equal(linked.projectId,projectId);
          assert.equal(linked.harness,target);
          assert.equal(linked.status,'done');
          const calls = (await runLog()).slice(before);
          assert.deepEqual(calls.map(c=>c.harness),[target,harness]);
          assert.equal(calls[0].cwd,calls[1].cwd);
          assert.equal(calls[0].prompt,prompt);
          assert.equal(calls[1].chatId,parent);
          for (const call of calls) {
            if (call.harness==='stepcode') assert.equal(call.approvalMode,'confirm');
            assert.doesNotMatch(call.approvalMode || '',/auto|full-access|yolo|guarded/);
          }
          assert.ok(calls[1].prompt.includes(linked.answer) && calls[1].prompt.includes(linked.replyId));
          assert.ok(!calls[0].forkFrom && !calls[0].sessionId && !calls[0].images);
          pairs++;
        }
      }
      assert.equal(pairs,allPairs ? 64 : 8);
      console.log(channel,pairs,'simulated agent pairings completed through real desktop IPC');
    }
    const last = await source('qwen');
    await checked('[hold] parallel',{count:3});
    await expect.poll(()=>app.evaluate(()=>globalThis.threadQA.pending.size)).toBe(3);
    await finish('first target only');
    await finish('second target only');
    await expect.poll(async()=> (await stateOf()).linked.filter(item=>item.status==='done').length).toBe(2);
    assert.ok((await stateOf()).active);
    await finish('third target only');
    const parallel = await complete();
    assert.equal(parallel.linked.length,3);
    assert.equal(new Set(parallel.linked.map(link=>link.id)).size,3);
    for (const item of parallel.linked) assert.ok((await runLog()).at(-1).prompt.includes(item.answer));
    await checked('[hold] requires approval');
    await expect.poll(()=>app.evaluate(()=>globalThis.threadQA.pending.size)).toBe(1);
    const approvalRun = (await runLog()).at(-1).runId;
    await app.evaluate((_,id)=>globalThis.threadQA.pending.get(id).emit({
      type:'request',kind:'approval',requestId:'qa-approval',title:'Fixture approval',decisions:['allow','deny'],
    }),approvalRun);
    await expect.poll(async()=> (await stateOf()).linked[0].status).toBe('approval');
    assert.equal((await stateOf()).reply.status,'pending');
    await app.evaluate((_,id)=>globalThis.threadQA.pending.get(id).emit({
      type:'requestResolved',requestId:'qa-approval',outcome:'expired',
    }),approvalRun);
    await finish('approval done');
    await complete();
    await checked('[hold] stop waiting');
    await expect.poll(()=>app.evaluate(()=>globalThis.threadQA.pending.size)).toBe(1);
    await win.evaluate(async()=>{const run=activeIn(selected().id);await stopTurn(run.id,run.reply.id);});
    await expect.poll(async()=> (await stateOf()).reply.status).toBe('cancelled');
    assert.ok((await stateOf()).reply.sessionId);
    assert.equal(await app.evaluate(()=>globalThis.threadQA.pending.size),1);
    await finish('still independent');
    await expect.poll(async()=> (await stateOf()).linked[0].status).toBe('done');
    const countBefore = (await runLog()).length;
    await checked('[error]');
    await expect.poll(async()=> (await stateOf()).reply.status).toBe('error');
    assert.equal((await runLog()).length,countBefore+1);
    assert.equal((await stateOf()).linked[0].status,'error');
    await win.evaluate(()=>save(true));
    await app.close();app=null;
    await launch();
    await win.evaluate(id=>openChat(id),last);
    assert.equal((await stateOf()).linked[0].status,'error');
    await win.evaluate(id=>openChat(id),original);
    assert.equal((await stateOf()).linked[0].id,approved.linked[0].id);
    const initialLink=await win.evaluate(id=>{
      const c=selected(), reply=c.messages.find(m=>m.id===id);
      return CognixProjectThreads.describe(c,reply)[0].chatId;
    },first.reply.id);
    assert.equal(initialLink,child);
    assert.equal(await win.evaluate(id=>CognixProjectThreads.targets(selected()).find(c=>c.id===id).draft,child),'子线程草稿');
    assert.deepEqual(await runLog(),[]);
    assert.deepEqual(errors,[]);
    console.log('Follow-up, concurrent waits, cancel isolation, failure and restart OK');
  } catch (error) {
    if (win && !win.isClosed()) console.error(await win.evaluate(()=>({notice:$('notice')?.textContent,
      detectionError,selected:selected()?.harness,status:selected()?.messages.at(-1)?.note,dialogs:[...document.querySelectorAll('dialog[open]')].map(d=>d.id)})).catch(()=>{}));
    console.error(errors);
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
  }
}

if (process.versions.electron) installFixture();
else verify().catch(error=>{console.error(error);process.exitCode=1;});

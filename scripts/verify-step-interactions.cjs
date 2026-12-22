'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const readline=require('node:readline');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {createRequire}=require('node:module');
const {setTimeout:wait}=require('node:timers/promises');
const {stepGateway,installTestExtension}=require('./step-interaction-fixture.cjs');
const samples=require('./attachment-fixtures.cjs');

const root=path.resolve(__dirname,'..');
const exe=process.env.COGNIX_REVIEW_EXE;
const resources=exe ? path.join(path.dirname(path.resolve(exe)),'resources') : '';
const appRoot=resources ? path.join(resources,'app') : root;
const {bridgePaths,launchTurn}=require(path.join(appRoot,'desktop/bridge.cjs'));
const {providerEnvironment,providerProfile}=require(path.join(appRoot,'desktop/provider-runtime.cjs'));
const image=(format)=>({type:'image',mimeType:'image/'+format,data:samples[format]});
const dataUrl=format=>'data:image/'+format+';base64,'+samples[format];
async function until(fn,label) {
  const end=Date.now()+35000;
  while (Date.now()<end) {const result=await fn();if (result) return result;await wait(60);}
  throw new Error('Timed out: '+label);
}

async function verifyNative(dir,gateway) {
  const paths=bridgePaths(root,Boolean(exe),resources,dir);
  const {version}=JSON.parse(await fs.readFile(path.join(paths.env.COGNIX_HARNESS_DIR,'stepcode/distribution.json'),'utf8'));
  assert.equal(version,'0.1.8');
  Object.assign(paths.env,{HOME:dir,USERPROFILE:dir,COGNIX_USER_HARNESS_DIR:'',NO_PROXY:'127.0.0.1,localhost',
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
  const provider={id:'step-native',revision:'v1',protocol:'openai-chat',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,modelInfo:{imageInput:true}};
  const env=providerEnvironment(paths,'stepcode',gateway.model,provider);
  const receipts=await installTestExtension(env.STEP_CODING_AGENT_DIR,dir);
  const cp=spawn(paths.executable,['stepcode-rpc','--provider-protocol','openai-chat','--model',gateway.model],
    {cwd:dir,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=once(cp,'close');
  cp.stderr.resume();
  const lines=readline.createInterface({input:cp.stdout,crlfDelay:Infinity});
  const events=[],trace=[];
  const send=obj=>cp.stdin.write(JSON.stringify(obj)+'\n');
  let dialogMode='allow';
  lines.on('line',line=>{
    const e=JSON.parse(line);events.push(e);
    if (e.type==='extension_ui_request') {
      const answer=e.method==='confirm' ? {confirmed:dialogMode==='allow'} :
        e.method==='select' ? {value:'松绿'} : e.method==='input' ? (dialogMode==='cancel' ? {cancelled:true} : {value:'测试文字'}) :
        e.method==='editor' ? {value:'修改后的稿件'} : null;
      if (answer) send({type:'extension_ui_response',id:e.id,...answer});
    }
    if (e.type==='response') trace.push('ack '+e.command);
    if (e.type==='queue_update') trace.push('queue '+e.steering?.length+'/'+e.followUp?.length);
    if (e.type==='message_start' && e.message?.role==='user') {
      const content=typeof e.message.content==='string' ? e.message.content : JSON.stringify(e.message.content);
      trace.push('user '+content.match(/STEPCASE_[A-Z]+/)?.[0]);
    }
    if (e.type==='agent_settled') trace.push(e.type);
  });
  let next=0;
  const command=async(type,payload={},expectedSuccess=true)=>{
    const id='qa-'+(++next);send({id,type,...payload});
    const reply=await until(()=>events.find(e=>e.type==='response' && e.id===id),type+' response');
    assert.equal(reply.command,type);assert.equal(reply.success,expectedSuccess,reply.error || type);
    return expectedSuccess ? reply.data : reply.error;
  };
  const arrived=marker=>until(()=>gateway.requests.find(row=>row.marker===marker),'model received '+marker);
  const settled=n=>until(()=>events.filter(e=>e.type==='agent_settled').length>=n,'settled '+n);
  try {
    const state=await command('get_state');
    const release=gateway.hold('START');
    await command('prompt',{message:'STEPCASE_START',images:[image('png')]});
    await arrived('START');
    for(const operation of ['steer','follow_up']) {
      const error=await command(operation,{message:'/qa-local STEPCASE_REFUSED',images:[image('gif')]},false);
      assert.match(error,/command/i);
    }
    await command('steer',{message:'STEPCASE_GUIDE',images:[image('gif')]});
    await command('follow_up',{message:'STEPCASE_FOLLOW',images:[image('webp')]});release();
    await arrived('FOLLOW');await settled(1);
    for(const [marker,format] of [['START','png'],['GUIDE','gif'],['FOLLOW','webp']]) {
      const call=await arrived(marker);assert.deepEqual(call.users.at(-1).images,[dataUrl(format)]);
    }
    console.log('Native Step ordering:',trace.join(' → '));
    await command('prompt',{message:'STEPCASE_ALLOW'});await settled(2);
    dialogMode='deny';await command('prompt',{message:'STEPCASE_DENY'});await settled(3);
    dialogMode='cancel';await command('prompt',{message:'STEPCASE_DISMISS'});await settled(4);
    const rows=await receipts();
    for(const [marker,operation,value] of [['ALLOW','confirm',true],['DENY','confirm',false],['ALLOW','select','松绿'],
      ['ALLOW','inputText','测试文字'],['ALLOW','editor','修改后的稿件'],['DISMISS','inputText',null]]) {
      assert.ok(rows.some(row=>row.session===state.sessionId && row.marker===marker && row.operation===operation && row.value===value),
        'Missing native extension receipt '+marker+' / '+operation);
    }
    assert.ok(trace.indexOf('user STEPCASE_GUIDE')>trace.indexOf('ack steer'));
    assert.ok(trace.indexOf('user STEPCASE_FOLLOW')>trace.indexOf('ack follow_up'));
    const aborted=gateway.hold('CANCEL');await command('prompt',{message:'STEPCASE_CANCEL'});await arrived('CANCEL');
    await command('follow_up',{message:'STEPCASE_DROP',images:[image('jpeg')]});
    const queue=await command('clear_queue');assert.deepEqual(queue.followUp,['STEPCASE_DROP']);
    await command('abort');aborted();await settled(5);assert.ok(!gateway.requests.some(r=>r.marker==='DROP'));
    assert.ok(!gateway.requests.some(r=>r.marker==='REFUSED'));assert.deepEqual(gateway.errors,[]);
    console.log('PASS: official Step 0.1.8 native steer/follow-up image bytes, extension return values, queue clear and abort.');
  } finally {
    lines.close();cp.stdin.end();
    const deadline=setTimeout(()=>cp.kill(),2000);
    try {await closed;} finally {clearTimeout(deadline);}
  }
}

async function verifyUnverifiedVersion(dir,gateway) {
  const paths=bridgePaths(root,Boolean(exe),resources,dir);
  const managed=path.join(paths.env.COGNIX_USER_HARNESS_DIR,'stepcode');
  await fs.mkdir(managed,{recursive:true});
  const bundled=path.join(paths.env.COGNIX_HARNESS_DIR,'stepcode','stepcode.exe');
  const testProgram=path.join(managed,'stepcode.exe');
  try {await fs.link(bundled,testProgram);}
  catch(error) {if(error.code!=='EXDEV') throw error;await fs.copyFile(bundled,testProgram);}
  await fs.cp(path.join(path.dirname(bundled),'theme'),path.join(managed,'theme'),{recursive:true});
  // Change only the version metadata in this disposable installation. Its
  // real Step executable can service the old text route without emulating a CLI.
  await fs.writeFile(path.join(managed,'distribution.json'),JSON.stringify({id:'stepcode',version:'0.1.8-qa-unverified'}));
  Object.assign(paths.env,{HOME:dir,USERPROFILE:dir,NO_PROXY:'127.0.0.1,localhost',
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
  const events=[];
  const provider={id:'step-fallback',protocol:'openai-chat',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,modelInfo:{imageInput:true}};
  const release=gateway.hold('LEGACY');
  const turn=launchTurn({...paths,interactiveStep:true},{runId:'legacy',harness:'stepcode',model:gateway.model,prompt:'STEPCASE_LEGACY'},
    dir,e=>events.push(e),provider);
  try {
    await until(()=>{
      const error=events.find(e=>e.type==='error');
      if(error) throw new Error('Unverified Step failed: '+error.message);
      return gateway.requests.some(req=>req.marker==='LEGACY');
    },'unverified Step text request');
    await assert.rejects(async()=>turn.control({type:'steer',inputId:'legacy-input',text:'unsupported'}),/不支持交互/);
    release();await until(()=>events.some(e=>e.type==='done' || e.type==='error'),'unverified Step answer');
    assert.equal(events.at(-1).type,'done');
    assert.ok(!events.some(e=>e.type==='capabilities' && (e.steer || e.followUp)));
    assert.equal(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),'LEGACY_REPLY');
    console.log('PASS: isolated unverified Step manifest selects one-shot text with a real reply and no native controls.');
  } finally {release();await turn.stop();}
}

async function verifyDesktop(dir,gateway) {
  const dependencies=createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
  const {_electron}=dependencies('playwright'),{expect}=dependencies('playwright/test');
  const profile=path.join(dir,'desktop');
  await fs.mkdir(profile);
  await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:false,notifications:false,firstConnectionConfigured:true,language:'zh-CN'}));
  const names={a:'并行图像 A',b:'并行图像 B',cancel:'停止前排队',error:'模型返回错误',fallback:'非交互运行'};
  let app,page,stage='setup';
  const pageErrors=[];
  const check=name=>{stage=name;console.log('Checking '+name);};
  async function open() {
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],env:{...process.env,HOME:dir,USERPROFILE:dir,
        NO_PROXY:'127.0.0.1,localhost',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}});
    page=await app.firstWindow();page.on('pageerror',err=>pageErrors.push(err.message));
    await expect(page.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:20000});
  }
  const chats=()=>page.evaluate(async()=>(await window.cognix.loadState()).chats);
  const chat=async id=>(await chats()).find(c=>c.id===id);
  const replies=async id=>(await chat(id)).messages.filter(m=>m.role==='assistant');
  const latest=async id=>(await replies(id)).at(-1);
  const status=(id,value)=>until(async()=>(await latest(id))?.status===value,id+' '+value);
  const choose=id=>page.locator('#sessions').getByRole('button',{name:names[id],exact:true}).click();
  const seen=marker=>until(()=>gateway.requests.find(call=>call.marker===marker),'model '+marker);
  const tasks=()=>page.locator('#turnProgress').click();
  async function draft(marker,format) {
    await page.locator('#prompt').fill('STEPCASE_'+marker);
    if (format) {
      const name=marker+'.'+format;
      await page.locator('#fileInput').setInputFiles({name,mimeType:'image/'+format,buffer:Buffer.from(samples[format],'base64')});
      await expect(page.locator('#attachments')).toContainText(name);
    }
  }
  const waiting=(id,method)=>until(async()=>(await latest(id))?.timeline?.some(e=>e.status==='waiting' && e.extensionMethod===method),id+' '+method);
  async function respond(method,decision,value) {
    const step=page.locator('#taskDialog .task-step[data-method="'+method+'"][data-state=waiting]');
    await expect(step).toBeVisible({timeout:18000});
    if (value!==undefined) {
      const field=step.locator('.task-response').locator('input,select,textarea');
      if (method==='select') await field.selectOption(value);
      else {
        if(method==='editor') await expect(field).toHaveValue('初稿');
        await field.fill(value);
      }
    }
    await step.locator('[data-decision="'+decision+'"]').click();
  }
  async function imageStored(file,format) {
    const bytes=await page.evaluate(async f=>(await window.cognix.loadImage(f)).dataUrl,file);
    assert.equal(bytes,dataUrl(format));
  }
  try {
    await open();
    const draftProvider={id:'interactive-step',name:'本地验收',baseUrl:gateway.baseUrl,protocol:'openai-chat',apiKey:gateway.apiKey,
      models:[{id:gateway.model,name:gateway.model,imageInput:true}]};
    const saved=await page.evaluate(d=>window.cognix.providers.save(d),draftProvider);
    await app.close();app=null;
    const rows=Object.entries(names).map(([id,title])=>({id,title,harness:id==='fallback'?'qwen':'stepcode',
      model:gateway.model,providerId:saved.id,providerRevision:saved.revision,cwd:'',messages:[],headId:null,draft:''}));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'a',chats:rows}));
    const paths=bridgePaths(root,Boolean(exe),resources,profile);
    const stepProfile=providerProfile(paths,'stepcode',gateway.model,{...draftProvider,revision:saved.revision});
    const receipts=await installTestExtension(stepProfile.home.STEP_CODING_AGENT_DIR,profile);
    await open();check('two native extension requests in parallel');
    const unblock=gateway.hold('ALLOW');
    await choose('a');await draft('ALLOW','png');await page.locator('#send').click();await waiting('a','confirm');
    await choose('b');await draft('DENY');await page.locator('#send').click();await waiting('b','confirm');
    await tasks();await respond('confirm','deny');await page.locator('#closeTasks').click();await status('b','done');
    await waiting('a','confirm');await choose('a');await tasks();
    await respond('confirm','allow');await respond('select','answer','松绿');await respond('input','answer','桌面测试文字');
    await respond('editor','answer','桌面编辑稿');await page.locator('#closeTasks').click();await seen('ALLOW');
    check('rejected slash command retains only the original draft');
    await draft('GUIDE','gif');
    const rejected='/qa-local STEPCASE_REFUSED';
    await page.locator('#prompt').fill(rejected);
    for (const selector of ['#steerTurn','#queueFollowup']) {
      await expect(page.locator('#notice')).toBeHidden({timeout:16000});
      await page.locator(selector).click();
      await expect(page.locator('#notice')).toBeVisible();
      await expect(page.locator('#notice')).toContainText(/command|命令/i);
      await until(async()=>{
        const run=await latest('a');
        return !run.queuedSteer && !run.queuedFollowup;
      },'rejected slash cleared from '+selector);
      await expect(page.locator('#prompt')).toHaveValue(rejected);
      await expect(page.locator('#attachments')).toContainText('GUIDE.gif');
    }
    assert.ok(!gateway.requests.some(row=>row.marker==='REFUSED'));
    check('native image steer and follow-up');
    await page.locator('#prompt').fill('STEPCASE_GUIDE');await page.locator('#steerTurn').click();await expect(page.locator('#prompt')).toHaveValue('');
    await draft('FOLLOW','webp');await expect(page.locator('#queueFollowup')).toHaveAttribute('data-native','true');
    await page.locator('#queueFollowup').click();await expect(page.locator('#prompt')).toHaveValue('');
    const queue=page.locator('#composerQueue');
    await expect(queue.locator('[data-delivery=native] .queue-remove')).toHaveCount(0);
    await expect(queue.locator('.material-thumbnail').last()).toBeVisible();
    await expect(page.locator('#queueFollowup')).toHaveAttribute('data-native','false');
    await draft('TAIL');await page.locator('#prompt').press('Enter');
    await expect(queue.locator('[data-delivery=desktop] .queue-summary')).toHaveText('STEPCASE_TAIL');
    unblock();await seen('FOLLOW');
    await seen('TAIL');
    await until(async()=> (await replies('a')).length===3 && (await latest('a')).status==='done','native and desktop queue deliveries');
    const [first,follow,tail]=await replies('a');
    const stateA=await chat('a'),stateB=await chat('b');
    assert.equal(tail.text.trim(),'TAIL_REPLY');
    assert.ok(stateA.messages.find(m=>m.id===tail.parentId).queuedFrom);
    assert.equal(gateway.requests.filter(row=>row.marker==='TAIL').length,1);
    await expect(queue).toBeHidden();
    const q=stateA.messages.find(m=>m.id===follow.parentId);
    assert.ok(q.queuedFrom);assert.match(q.text,/STEPCASE_FOLLOW/);
    assert.match(first.text,/ALLOW_REPLY/);assert.match(first.text,/GUIDE_REPLY/);assert.doesNotMatch(first.text,/FOLLOW_REPLY|DENY_REPLY/);
    assert.equal(follow.text.trim(),'FOLLOW_REPLY');assert.equal(stateB.messages.at(-1).text.trim(),'DENY_REPLY');
    const session=tail.sessionId;
    assert.ok(session);assert.notEqual(stateB.messages.at(-1).sessionId,session);
    for(const [marker,format] of [['ALLOW','png'],['GUIDE','gif'],['FOLLOW','webp']]) {
      const req=await seen(marker);assert.deepEqual(req.users.at(-1).images,[dataUrl(format)]);
      assert.ok(!req.users.some(u=>u.marker==='DENY'));
    }
    await imageStored(q.attachments[0],'webp');
    const guide=first.timeline.find(entry=>entry.kind==='steer' && entry.title.includes('STEPCASE_GUIDE'));
    await imageStored(guide.attachments[0],'gif');
    await draft('RESUME');await page.locator('#send').click();await seen('RESUME');
    await until(async()=>(await latest('a')).text==='RESUME_REPLY' && (await latest('a')).status==='done','resumed answer');
    assert.equal((await latest('a')).sessionId,session);
    assert.ok((await seen('RESUME')).users.some(row=>row.marker==='FOLLOW'));
    await choose('b');await draft('DISMISS');await page.locator('#send').click();await waiting('b','input');
    await tasks();await respond('input','cancel');await page.locator('#closeTasks').click();await status('b','done');
    check('editor prefill visible only to its owner and cancellable from the peer');
    await draft('PRIVATE');await page.locator('#send').click();await waiting('b','editor');
    const opening=app.waitForEvent('window');await page.keyboard.press('Control+Shift+n');
    const peer=await opening;
    peer.on('pageerror',error=>pageErrors.push(error.message));
    await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window');
    await tasks();
    const ownerEditor=page.locator('.task-step[data-method=editor][data-state=waiting]');
    await expect(ownerEditor.locator('textarea')).toHaveValue('仅发起窗口可见的稿件');
    await peer.locator('#turnProgress').click();
    const peerEditor=peer.locator('.task-step[data-method=editor][data-state=waiting]');
    await expect(peerEditor).toBeVisible();
    await expect(peerEditor.locator('textarea,[data-decision=answer]')).toHaveCount(0);
    await expect(peer.locator('body')).not.toContainText('仅发起窗口可见的稿件');
    await peerEditor.locator('[data-decision=cancel]').click();
    await status('b','done');await expect(ownerEditor).toHaveCount(0);
    await page.locator('#closeTasks').click();
    await (await app.browserWindow(peer)).evaluate(w=>w.close());
    const log=await receipts();
    for(const [m,operation,value,sid] of [['ALLOW','confirm',true,session],['DENY','confirm',false,stateB.messages.at(-1).sessionId],
      ['ALLOW','select','松绿',session],['ALLOW','inputText','桌面测试文字',session],['ALLOW','editor','桌面编辑稿',session],
      ['DISMISS','inputText',null,stateB.messages.at(-1).sessionId],['PRIVATE','editor',null,stateB.messages.at(-1).sessionId]]) {
      assert.ok(log.some(row=>row.marker===m && row.operation===operation && row.value===value && row.session===sid),'missing '+m+'/'+operation);
    }
    check('abort and restore undelivered image draft');
    const release=gateway.hold('CANCEL');await choose('cancel');await draft('CANCEL','png');await page.locator('#send').click();await seen('CANCEL');
    await draft('DROP','jpeg');await page.locator('#queueFollowup').click();await expect(page.locator('#prompt')).toHaveValue('');
    await draft('DEFERRED');await page.locator('#prompt').press('Enter');
    await expect(queue.locator('.queue-row')).toHaveCount(2);
    await page.locator('#send').click();await status('cancel','cancelled');release();
    await expect(queue.locator('#composerQueueState button')).toHaveCount(0);
    assert.ok(!gateway.requests.some(row=>row.marker==='DEFERRED'));
    assert.ok(!gateway.requests.some(row=>row.marker==='DROP'));assert.equal((await replies('cancel')).length,1);
    check('error and one-shot controls');
    await choose('error');await draft('ERROR');await page.locator('#send').click();await status('error','error');
    const releaseFallback=gateway.hold('FALLBACK');await choose('fallback');await draft('FALLBACK');await page.locator('#send').click();await seen('FALLBACK');
    await expect(page.locator('#steerTurn')).toBeHidden();assert.notEqual(await page.locator('#queueFollowup').getAttribute('data-native'),'true');
    await page.locator('#send').click();await status('fallback','cancelled');releaseFallback();
    check('restart and history');
    await app.close();app=null;await open();await choose('cancel');await tasks();
    const dropped=page.locator('.task-native-input[data-mode=follow_up]');
    await dropped.getByRole('button',{name:'取回草稿'}).click();
    await until(async()=> (await chat('cancel')).draft.includes('STEPCASE_DROP'),'restored unsent text');
    await imageStored((await chat('cancel')).draftFiles[0],'jpeg');
    const restoredQueue=page.locator('#composerQueue');
    await expect(restoredQueue.locator('.queue-summary')).toHaveText('STEPCASE_DEFERRED');
    await expect(restoredQueue.locator('#composerQueueState button')).toHaveCount(1);
    await restoredQueue.locator('.queue-remove').click();
    await expect(restoredQueue).toBeHidden();
    if(await page.locator('#taskDialog').evaluate(d=>d.open)) await page.locator('#closeTasks').click();
    await choose('a');assert.equal((await latest('a')).sessionId,session);
    const firstRun=page.locator('.run-activity:not([hidden])').first();
    if (await firstRun.locator('.run-fold').getAttribute('open')===null)
      await firstRun.locator('.run-fold-toggle').press('Enter');
    await firstRun.getByRole('button',{name:'运行记录',exact:true}).click();
    await expect(page.locator('#taskDialog')).toContainText('QA 确认');
    const history=JSON.stringify(await chats());
    for(const raw of ['桌面测试文字','桌面编辑稿','初稿','仅发起窗口可见的稿件'])
      assert.ok(!history.includes(raw),'extension input leaked into desktop history');
    assert.ok(!gateway.requests.some(r=>r.marker==='DROP'));
    assert.deepEqual(pageErrors,[]);assert.deepEqual(gateway.errors,[]);
    console.log('PASS: Step desktop image controls, parallel extension dialogs, native child answers, session continuation, stop/recover, errors and restart history.');
  } catch(err) {
    console.error('Stage:',stage,'traffic:',gateway.requests.map(r=>r.marker),'gateway errors:',gateway.errors,'page errors:',pageErrors);
    if(page && !page.isClosed()) {
      console.error('Test feedback:',await page.locator('#notice').textContent().catch(()=>''));
      console.error('Test replies:',JSON.stringify((await chats().catch(()=>[])).map(c=>[c.id,c.messages.filter(m=>m.role==='assistant').map(m=>({
        status:m.status,text:m.text.slice(0,100),note:m.note?.slice(0,170),events:m.timeline?.map(e=>[e.kind,e.extensionMethod,e.status])}))])));
    }
    throw err;
  } finally {if(app) await app.close().catch(()=>{});}
}

async function verify() {
  const temp=await fs.realpath(os.tmpdir()),dir=await fs.mkdtemp(path.join(temp,'cognix-step-run-'));
  const gateway=await stepGateway();
  try {
    await verifyNative(dir,gateway);
    await verifyUnverifiedVersion(dir,gateway);
    if(process.argv.includes('--desktop')) {
      const model=await stepGateway();
      try {await verifyDesktop(dir,model);} finally {await model.close();}
    }
  }
  finally {
    await gateway.close();
    if(path.dirname(dir)===temp && path.basename(dir).startsWith('cognix-step-run-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:120});
  }
}
verify().catch(e=>{console.error(e);process.exitCode=1;});

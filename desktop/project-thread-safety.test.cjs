'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {parse,plan}=require('../renderer/project-thread-intent.js');
const {agentEnvironment,checkRoster,protectInherited,turnGuard,externalIntent,commandAgent}=require('./agent-boundary.cjs');
const {createTurnPrivacy}=require('./turn-privacy.cjs');
const {beginTurn}=require('./harness-turn.cjs');
const {codexItem}=require('./codex-steps.cjs');

test('reserving a batch checks each managed participant once and never starts the excluded CLI',async t=>{
  const fs=require('node:fs/promises'), path=require('node:path'), os=require('node:os');
  const {bridgePaths,listHarnesses}=require('./bridge.cjs');
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cx-scope-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:4}));
  const managed=path.join(dir,'managed'), log=path.join(dir,'checks.txt');
  const paths=bridgePaths(path.join(__dirname,'..'),false,'',dir);
  paths.env={...paths.env,PATH:'',COGNIX_MANAGED_ONLY:'1',COGNIX_HARNESS_DIR:path.join(dir,'unused'),
    COGNIX_USER_HARNESS_DIR:managed,COGNIX_CHECK_LOG:log};
  for (const id of ['codex','qwen']) {
    const folder=path.join(managed,id);
    await fs.mkdir(folder,{recursive:true});
    const version=id==='codex'?'0.180.0':'0.36.0';
    await fs.writeFile(path.join(folder,'distribution.json'),JSON.stringify({id,version}));
    await fs.writeFile(path.join(folder,'launch.cjs'),
      "require('node:fs').appendFileSync(process.env.COGNIX_CHECK_LOG,'"+id+"\\n'); console.log('"+version+"');");
  }
  await fs.copyFile(process.execPath,path.join(managed,process.platform==='win32'?'node.exe':'node'));
  const only=ids=>listHarnesses(paths,true,ids);
  const first=await only(['codex','codex']);
  assert.deepEqual(first.map(r=>[r.id,r.available,r.cognixInstalled]),[['codex',true,true]]);
  assert.equal(await fs.readFile(log,'utf8'),'codex\n');
  await assert.rejects(only([]));
  await assert.rejects(only(['codex','cursor']));
  await assert.rejects(listHarnesses({...paths,env:{...paths.env,COGNIX_MANAGED_ONLY:'0'}},true,['codex']));
  assert.equal(await fs.readFile(log,'utf8'),'codex\n');
  // A successful first probe must not act as an installation cache.
  await fs.writeFile(path.join(managed,'codex','launch.cjs'),'process.exit(1)');
  const second=await only(['qwen','codex']);
  assert.deepEqual(second.map(r=>[r.id,r.available]),[['qwen',true],['codex',false]]);
  assert.equal(await fs.readFile(log,'utf8'),'codex\nqwen\n');
});

const choices=['codex','gemini','claude','antigravity','qwen'].map(id=>({id,disabled:id==='gemini'}));
test('multi-agent routing keeps only the intended message and never fills a slot from PATH',()=>{
  for (const text of [
    '新建3个线程，每个的cli都不一样，分别询问你是谁，不要antigravity',
    '在这个项目下新建3个线程，每个的cli都不一样，分别询问你是谁，不要antigravity',
    '请在当前项目下创建三个对话，分别用不同的智能体，排除 Antigravity，分别问“你是谁”',
    'Create three threads in this project, each with a different CLI, ask each "你是谁", excluding Antigravity',
  ]) {
    const req=parse(text);
    assert.equal(req.prompt,'你是谁',text);
    assert.equal(req.confirm,true);
    assert.deepEqual(req.exclude,['antigravity']);
    assert.deepEqual(plan(req,choices),{ids:['codex','claude','qwen'],available:3,valid:true});
    const shortage=plan(req,choices.slice(0,-1));
    assert.equal(shortage.valid,false);
    assert.equal(shortage.available,2);
  }
  const named=parse('新建三个线程，分别使用 Qwen Code、Claude Code 和 Codex，分别询问“你是谁，不要antigravity”');
  assert.deepEqual(plan(named,choices).ids,['qwen','claude','codex']);
  assert.equal(named.prompt,'你是谁，不要antigravity');
  for(const text of ['分别用 Codex 和 Qwen Code 在本项目下新建两个线程，询问“他是谁”',
    '新建两个线程，使用 Codex 和 Qwen Code，问“他是谁”']) {
    const req=parse(text);
    assert.deepEqual(plan(req,choices).ids,['codex','qwen']);
    assert.equal(req.prompt,'他是谁');
  }
  assert.equal(parse('新建两个线程，不同的 CLI，分别问怎么改，不要修改文件').prompt,'怎么改，不要修改文件');
  assert.equal(parse('新建两个线程，分别用 Codex、Claude、Qwen，问你是谁').unresolved,true);
  assert.equal(plan(parse('新建三个线程，分别用 Codex、Qwen、Cursor，问你是谁'),choices).valid,false);
  assert.equal(parse('新建3个线程，每个的CLI都不一样，问你是谁，先别发'),null);
  assert.equal(parse('新建一个线程，问“不要使用 Antigravity”').prompt,'不要使用 Antigravity');
});
test('only a managed and ready UI selection can reserve a distinct group',()=>{
  const group={sourceHarness:'codex',distinct:true,targets:[{harness:'codex'},{harness:'qwen'}]};
  const items=choices.map(c=>({id:c.id,available:true,cognixInstalled:!c.disabled}));
  checkRoster(group,items,true);
  assert.throws(()=>checkRoster(group,items,false),/关闭/);
  for (const harness of ['gemini','cursor','codex',undefined])
    assert.throws(()=>checkRoster({...group,targets:[group.targets[0],{harness}]},items,true));
  assert.throws(()=>checkRoster(group,items.slice(1),true));
});
test('the inherited environment cannot supply a different provider key or log it across chunks',()=>{
  const secret='example-credential-for-unit-testing';
  const env={PaTh:'tools',HOME:'work',DEEPSEEK_API_KEY:secret,Anthropic_Auth_Token:'other-key',AWS_SECRET_ACCESS_KEY:'cloud-key',COGNIX_MODEL_API_KEY:'old',GH_TOKEN:'sensitive'};
  assert.deepEqual(agentEnvironment(env),{PaTh:'tools',HOME:'work'});
  const log=[];
  const privacy=createTurnPrivacy(event=>log.push(event),'selected-key');
  protectInherited(privacy,env);
  privacy.emit(codexItem({type:'commandExecution',id:'cli',exitCode:0,aggregatedOutput:secret+' selected-key'},true));
  privacy.emit({type:'delta',text:secret.slice(0,6)});
  privacy.emit({type:'delta',text:secret.slice(6)+' end'});
  privacy.emit({type:'done'});
  assert(!JSON.stringify(log).includes(secret));
  assert(!log[0].detail.includes('selected-key'));
  assert.equal(log.filter(e=>e.type==='delta').map(e=>e.text).join(''),'[已隐藏] end');
  const generic=createTurnPrivacy(e=>log.push(e));
  generic.emit({type:'step',detail:'API_KEY=some-unrelated-secret'});
  assert(!log.at(-1).detail.includes('some-unrelated-secret'));
});
test('external intent is separate from normal development, scoped to the requested program and never delegated',()=>{
  assert.equal(externalIntent('请用本机 Codex 检查代码'),'codex');
  assert.equal(externalIntent('ask Cursor to review'),'cursor');
  assert.equal(externalIntent('用 Codex 新建一个对话'),undefined);
  assert.equal(externalIntent('这段文字提到了 Cursor'),undefined);
  assert.deepEqual(commandAgent('git status && npm test'),[]);
  assert.deepEqual(commandAgent('node scripts/codex.js'),[]);
  assert.deepEqual(commandAgent('git show codex; echo "codex"'),[]);
  assert.deepEqual(commandAgent('powershell.exe -Command "Get-Command -Name claude;codex --version"'),['claude','codex']);
  assert.deepEqual(commandAgent('bash -lc "which cursor-agent"'),['cursor']);
  assert.deepEqual(commandAgent('& "C:\\Program Files\\Vendor\\opencode.exe" run'),['opencode']);
  for (const command of ['opencode run','Get-Command opencode','where.exe opencode','/usr/bin/opencode run','C:\\bin\\opencode.exe run']) {
    const event={type:'request',kind:'approval',approval:{fields:[{kind:'command',text:command}]}};
    assert(turnGuard({},()=>{})(event),command);
    assert(turnGuard({projectThreadTurn:true,externalAgent:'opencode'},()=>{})(event));
    assert(!turnGuard({externalAgent:'opencode'},()=>{})(event));
  }
});
test('the third distinct access failure stops a running transport once, without treating a retry as success',async()=>{
  const events=[];
  let stopped=0;
  const turn=beginTurn({paths:{env:{},executable:'fixture'},request:{harness:'codex',prompt:'test'},
    emit:event=>events.push(event),adapter:{start({emit}) {
      const {promise,resolve}=Promise.withResolvers();
      for(let i=0;i<4;i++) {
        const item={type:'commandExecution',id:'run'+i,command:'something '+i,exitCode:-1,aggregatedOutput:'CreateProcessAsUserW failed: 5'};
        emit(codexItem(item,true));
        emit(codexItem(item,true));
      }
      return {closed:promise,stop(){stopped++;emit({type:'cancelled'});resolve();}};
    }}});
  await turn.closed;
  assert.equal(stopped,1);
  assert.equal(events.filter(e=>e.type==='error').length,1);
  assert.match(events.at(-1).message,/权限/);
  assert(!events.some(e=>e.type==='cancelled'));
});
test('anonymous tool failures must be consecutive and unique to trigger the guard',()=>{
  let stopped=0;
  const guard=turnGuard({},()=>stopped++);
  const event=(id,status='error')=>guard({id,type:'step',kind:'tool',status,title:'shell'});
  event('1');event('2');event('2');event('3','done');
  event('4');event('5');
  assert.equal(stopped,0);
  event('6');
  assert.equal(stopped,1);
});
test('successful commands and repeated status events do not trip the failure guard',()=>{
  const guard=turnGuard({},()=>assert.fail());
  for(let i=0;i<30;i++) {
    guard({id:'same',type:'step',kind:'tool',status:'error',detail:'retry'});
    guard({id:String(i),type:'step',kind:'tool',status:'done',detail:'ok'});
  }
});

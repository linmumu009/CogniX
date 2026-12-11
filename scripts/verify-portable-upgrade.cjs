'use strict';

// Exercise the manual update path with two distinct unpacked Windows releases.
// Optional older clients can seed the real legacy settings and SQLite formats.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const wait = {timeout:45000};
const material = {kind:'text',format:'txt',name:'便携升级.txt',text:'此资料应保留原文及收藏状态。'};
const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');

async function verify() {
  const [oldFile,installedRoot] = process.argv.slice(2);
  const newFile = process.env.COGNIX_REVIEW_EXE;
  assert.ok(oldFile && installedRoot && newFile,'Pass the previous CogniX.exe and an installed harnesses directory. Set COGNIX_REVIEW_EXE to the new CogniX.exe.');
  const [oldExe,newExe] = await Promise.all([oldFile,newFile].map(file=>fs.realpath(file)));
  assert.notEqual(oldExe.toLowerCase(),newExe.toLowerCase(),'Use releases from different directories.');
  const output = path.join(root,'build','qa-portable-upgrade');
  await fs.mkdir(output,{recursive:true});
  const base = await fs.mkdtemp(path.join(output,'case-'));
  const profile = path.join(base,'user-data'), systemHome = path.join(base,'system-home'), systemBin = path.join(base,'system-bin');
  const managed = path.join(profile,'harnesses'), workspace = path.join(base,'workspace');
  const systemConfig = path.join(systemHome,'.stepcode','agent','settings.json');
  const systemStep = path.join(systemBin,'step.exe');
  const env = {...process.env,HOME:systemHome,USERPROFILE:systemHome,APPDATA:path.join(systemHome,'Roaming'),
    LOCALAPPDATA:path.join(systemHome,'Local'),CODEX_HOME:path.join(systemHome,'.codex'),NO_PROXY:'localhost,127.0.0.1,::1'};
  // Windows environment keys are case-insensitive. Do not pass both PATH and Path.
  const pathKey = Object.keys(env).find(key=>key.toUpperCase()==='PATH') || 'Path';
  env[pathKey] = systemBin+path.delimiter+(env[pathKey] || '');
  const errors = [], prompts = [];
  const gateway = http.createServer(async (req,res)=>{
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    prompts.push(JSON.parse(Buffer.concat(chunks)).messages);
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({id:'local',object:'chat.completion.chunk',model:'local-model',
      choices:[{index:0,delta:{role:'assistant',content:'portable-ok'},finish_reason:null}]})+'\n\n');
    res.end('data: '+JSON.stringify({id:'local',choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  let app,page;
  async function launch(executablePath) {
    app = await _electron.launch({executablePath,env,cwd:workspace,args:['--headless','--user-data-dir='+profile],timeout:45000});
    const identity = await app.evaluate(({app})=>({packaged:app.isPackaged,profile:app.getPath('userData'),name:app.name}));
    assert.deepEqual(identity,{packaged:true,profile,name:'CogniX'});
    page = await app.firstWindow();
    page.on('pageerror',error=>errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
  }
  async function quit() {await app.close();app = null;}
  async function zcodeTurn(exe,previous) {
    const resources = path.join(path.dirname(exe),'resources');
    const pkg = path.join(resources,'app');
    const {bridgePaths,launchTurn} = require(path.join(pkg,'desktop','bridge.cjs'));
    const paths = bridgePaths(pkg,true,resources,profile);
    paths.env = {...env,COGNIX_USER_HARNESS_DIR:managed,COGNIX_HARNESS_DIR:path.join(resources,'harnesses')};
    const events = [];
    const run = launchTurn(paths,{runId:previous?'after':'before',prompt:previous?'after-upgrade':'before-upgrade',
      harness:'zcode',model:'local/local-model$disabled',approvalMode:'ask',sessionId:previous},workspace,event=>events.push(event));
    const timer = setTimeout(()=>void run.stop(),45000);
    try {await run.closed;} finally {clearTimeout(timer);}
    assert.equal(events.at(-1)?.type,'done',JSON.stringify(events));
    assert.ok(events.some(e=>e.type==='delta' && e.text.includes('portable-ok')));
    return events.find(e=>e.type==='session').sessionId;
  }
  try {
    await Promise.all([profile,systemBin,workspace,path.dirname(systemConfig),env.APPDATA,env.LOCALAPPDATA].map(dir=>fs.mkdir(dir,{recursive:true})));
    await fs.cp(path.join(path.dirname(oldExe),'resources','harnesses','stepcode','step.exe'),systemStep);
    await fs.writeFile(systemConfig,JSON.stringify({fixture:'independent-system-account'}));
    const systemBefore = [await hash(systemStep),await hash(systemConfig),execFileSync(systemStep,['--version'],{env,encoding:'utf8'}).trim()];
    // Copy only the program distributions, never an existing account or session.
    for (const id of ['antigravity','zcode']) await fs.cp(path.join(installedRoot,id),path.join(managed,id),{recursive:true});
    const legacy = process.env.COGNIX_LEGACY_EXE;
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:1,selected:'archive',chats:[
      {id:'archive',title:'历史会话',updated:100,sessionId:'archived-session',messages:[
        {id:'history-q',role:'user',text:'升级前的问题'},{id:'history-a',role:'assistant',text:'升级前的回答'}]}]}));
    await launch(legacy || oldExe);
    const saved = await page.evaluate(async ({material,legacy})=>{
      const api = window.cognix;
      await api.desktop.update({theme:'dark',sendKey:'ctrl-enter',tray:false,hotkey:'',fontSize:legacy?'large':12});
      const item = await api.librarySave(material);
      await api.libraryChange({type:'favorite',id:item.id,value:true});
      const {projects} = await api.projectsChange({type:'create',name:'升级前的项目',memory:'跨目录保存的项目记忆'});
      return {material:item.id,project:projects.find(p=>p.name==='升级前的项目').id};
    },{material,legacy:Boolean(legacy)});
    if (legacy) {await quit();await launch(oldExe);}
    await page.evaluate(()=>window.cognix.desktop.update({approvalDefaults:{zcode:'ask',antigravity:'auto'}}));
    const getManaged = () => page.evaluate(async ()=>(await window.cognix.listHarnesses())
      .filter(r=>['zcode','antigravity'].includes(r.id)).map(({id,source,version,available})=>({id,source,version,available})));
    const managedBefore = await getManaged();
    assert.equal(managedBefore.length,2);
    assert.ok(managedBefore.every(r=>r.available && r.source==='已安装到 CogniX' && r.version));
    await new Promise(resolve=>gateway.listen(0,'127.0.0.1',resolve));
    const zhome = path.join(managed,'.profiles','zcode','.zcode','v2');
    await fs.mkdir(zhome,{recursive:true});
    const zconfig = path.join(zhome,'provider_config.json');
    await fs.writeFile(zconfig,JSON.stringify({schemaVersion:1,config:{
      providerConfigRules:{providerRules:[{providerId:'local',providerName:'Loopback',config:{group:'standard-personal',
        access:{type:'api-key',apiKey:'fixture-only'},api:{type:'openai-chat-completions',baseUrl:'http://127.0.0.1:'+gateway.address().port+'/v1'},
        personalModelIds:['local-model']}}]},modelConfigRules:{providerModelRules:[],manualProviderModelRules:[]},
      defaultModelSelection:{providerId:'local',modelId:'local-model',options:{reasoningLevel:'disabled'}}}}));
    const session = await zcodeTurn(oldExe);
    const configBefore = await hash(zconfig);
    await quit();await launch(newExe);
    const restored = await page.evaluate(async ids=>{
      const api = window.cognix;
      return {prefs:(await api.desktop.info()).settings,material:await api.libraryGet(ids.material),
        favorite:(await api.libraryList()).items.find(r=>r.id===ids.material).favorite,
        history:(await api.loadState()).chats.find(c=>c.id==='archive'),
        project:(await api.projectsList()).projects.find(p=>p.id===ids.project)};
    },saved);
    assert.equal(restored.prefs.theme,'dark');assert.equal(restored.prefs.sendKey,'ctrl-enter');
    assert.equal(restored.prefs.fontSize,12);assert.equal(restored.prefs.approvalDefaults.zcode,'ask');
    assert.equal(restored.prefs.approvalDefaults.antigravity,'auto');
    assert.equal(restored.material.text,material.text);assert.equal(restored.favorite,true);
    assert.deepEqual(restored.history.messages.map(m=>m.text),['升级前的问题','升级前的回答']);
    assert.equal(restored.project.memory,'跨目录保存的项目记忆');
    assert.deepEqual(await getManaged(),managedBefore);
    assert.equal(await zcodeTurn(newExe,session),session);
    assert.ok(prompts.some(messages=>['before-upgrade','after-upgrade'].every(p=>JSON.stringify(messages).includes(p))));
    assert.equal(await hash(zconfig),configBefore);
    assert.deepEqual([await hash(systemStep),await hash(systemConfig),execFileSync(systemStep,['--version'],{env,encoding:'utf8'}).trim()],systemBefore);
    const dist = JSON.parse(await fs.readFile(path.join(path.dirname(newExe),'distribution.json')));
    if (!dist.harnesses.some(item=>(item.id || item)==='stepcode')) {
      const step = await page.evaluate(async ()=>(await window.cognix.listHarnesses()).find(row=>row.id==='stepcode'));
      assert.equal(step.source,'系统 PATH');assert.equal(step.version,systemBefore[2].split(/\s+/).at(-1));
    }
    assert.deepEqual(errors,[]);
    console.log('PASS cross-directory portable upgrade: preferences, legacy font size, favorite material, project memory, both managed CLI versions, resumed ZCode session and independent system CLI.');
  } finally {
    await app?.close();
    gateway.closeAllConnections();if (gateway.listening) await new Promise(resolve=>gateway.close(resolve));
    const target = await fs.realpath(base);
    if (path.dirname(target)===await fs.realpath(output) && path.basename(target).startsWith('case-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

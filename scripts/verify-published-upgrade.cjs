'use strict';

// A disposable runner installs the previous release. Before publication only
// fetch URLs are remapped. With --live the client uses its own GitHub feed.
// No manual update check, download, restart helper or boot event is simulated.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {install,processes,digest} = require('./rehearse-client-release.cjs');
const {repository,releaseAPI} = require('../desktop/maintenance.cjs');
const {downloadAsset,suffixes} = require('../desktop/client-release.cjs');
const {version} = require('../package.json');
const previous = '0.50.0';
const kind = process.argv[2];
const live = process.argv.includes('--live');
const mac = process.platform === 'darwin';
const pinned = {
  installer:[183319755,'58320ebee522bd510550e59ad1df604883b5f704ddb894b1f8b4edb29ecd1b76'],
  portable:[206496331,'b592a1f630959cf47c7865c022f849d38e3ab5c5cb357370af8f429503b1ef05'],
  arm64:[200625494,'e04023ca10288f243332190aa894454f67e0134e374832a0e95cc42de28ab690'],
  x64:[210153735,'3b1915a3f398ab4aa2122ddeaa813633d95b123e12f8713f1cabdd5b81187ed6'],
};
const filename = v => 'CogniX-'+v+'-'+suffixes[kind];
const url = v => repository+'/releases/download/v'+v+'/'+filename(v);
const json = async file => JSON.parse(await fs.readFile(file,'utf8'));

async function verify() {
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(process.env.GITHUB_REPOSITORY,'linmumu009/CogniX');
  assert(mac ? ['arm64','x64'].includes(kind) && kind === process.arch :
    process.platform === 'win32' && ['portable','installer'].includes(kind));
  const {_electron} = require('../build/upgrade-qa/node_modules/playwright');
  const temp = await fs.realpath(await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,'CogniX upgrade ')));
  const program = path.join(temp,mac?'CogniX.app':'CogniX');
  const exe = path.join(program,mac?'Contents/MacOS/CogniX':'CogniX.exe');
  const profile = path.join(temp,'profile');
  const cache = path.join(profile,'client-updates');
  const candidate = path.resolve('build/verified',filename(version));
  const sha = await digest(candidate);
  const bytes = (await fs.stat(candidate)).size;
  const [size,sha256] = pinned[kind];
  const file = await downloadAsset({fetchImpl:fetch,directory:path.join(temp,'baseline'),
    signal:new AbortController().signal,target:{name:filename(previous),url:url(previous),size,sha256},
    progress:()=>{},verifying:()=>console.log('Checking published package',filename(previous),sha256)});
  await install({file,v:previous},temp,program);
  const metadata = path.join(program,mac?'Contents/Resources':'','distribution.json');
  assert.equal((await json(metadata)).version,previous);
  await fs.mkdir(cache,{recursive:true});
  await fs.writeFile(path.join(cache,'settings.json'),JSON.stringify({autoDownload:true}));
  await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
    hotkey:'',theme:'dark',tray:false,language:'zh-CN',notifications:false}));
  const history = path.join(profile,'conversations.json');
  await fs.writeFile(history,JSON.stringify({version:2,selected:'saved',chats:[{
    id:'saved',title:'Previous chat',harness:'codex',draft:'Preserve draft',headId:'a',updated:1,
    messages:[{id:'q',role:'user',parentId:null,text:'Question'},{id:'a',parentId:'q',role:'assistant',status:'done',text:'Answer'}],
  }]}));
  let checks=0,downloads=0;
  const server = live ? null : http.createServer((req,res)=>{
    if (req.url==='/latest') {
      checks++;
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({tag_name:'v'+version,draft:false,prerelease:false,body:'## 更新内容\nCogniX '+version,
        assets:[{name:filename(version),browser_download_url:url(version),state:'uploaded',size:bytes,digest:'sha256:'+sha}]}));
    } else if (req.url==='/asset') {
      downloads++;
      res.setHeader('Content-Length',bytes);
      createReadStream(candidate).on('error',()=>res.destroy()).pipe(res);
    } else res.writeHead(404).end();
  });
  if (server) {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
  } else console.log('Verifying unmodified public update feed',releaseAPI);
  let app,child;
  try {
    app = await _electron.launch({executablePath:exe,args:['--user-data-dir='+profile],cwd:temp,timeout:60000});
    child = app.process();
    const source = live ? await app.evaluate(({app})=>({packaged:app.isPackaged,version:app.getVersion()}))
      : await app.evaluate(({app},{endpoint,asset,base})=>{
      const load = process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');
      const {ClientUpdates} = load('./desktop/client-updates.cjs');
      const latest = ClientUpdates.prototype.latest;
      ClientUpdates.prototype.latest=function() {
        this.fetchImpl=(url,options)=>{
          if (url===endpoint) return fetch(base+'/latest',options);
          if (url===asset) return fetch(base+'/asset',options);
          throw Error('Unexpected release URL');
        };
        return latest.call(this);
      };
      return {packaged:app.isPackaged,version:app.getVersion()};
    },{endpoint:releaseAPI,asset:url(version),base:'http://127.0.0.1:'+server.address().port});
    assert.deepEqual(source,{packaged:true,version:previous});
    const page=await app.firstWindow();
    const status=()=>page.evaluate(()=>window.cognix.maintenance.update('status'));
    await page.waitForFunction(()=>document.querySelector('#startup')?.hidden);
    const initial=await status();
    assert.equal(initial.kind,kind);
    assert.equal(initial.currentVersion,previous);
    assert.equal(initial.autoDownload,true);
    console.log('Waiting for automatic discovery',initial);
    // Await IPC in the driver. A pending Promise in a page predicate can
    // otherwise satisfy the wait while the app is still idle.
    const deadline=Date.now()+(live ? 300000 : 125000);
    let ready=initial;
    while (Date.now()<deadline && !['ready','error'].includes(ready.phase)) {
      await delay(500);
      const next=await status();
      if (next.phase!==ready.phase) console.log('Update phase:',next.phase,next.version);
      ready=next;
    }
    assert.equal(ready.phase,'ready',JSON.stringify(ready));
    assert.equal(ready.version,version);
    if (live) {
      assert.match(ready.notes,/推理强度|Reasoning effort/i);
      assert.match(ready.notes,/断点续传|resume after interruptions/i);
      assert.doesNotMatch(ready.notes,/https?:\/\/|SHA-256/i);
    } else assert.equal(downloads,1);
    assert.equal(await digest(path.join(cache,'packages',filename(version))),sha);
    console.log('Automatically detected and verified',filename(version),sha);
    await page.locator('#clientUpdateButton').click();
    await page.locator('#clientUpdateDialog [data-action="install"]').click();
    const marker=path.join(cache,'boot-'+version+'.ok');
    for (let i=0;i<210;i++) {
      await delay(1000);
      if (await fs.readFile(marker,'utf8').catch(()=>'')===version) break;
      if (i%15===14 && !page.isClosed()) console.log('Installer status',await status().catch(()=>null));
    }
    assert.equal(await fs.readFile(marker,'utf8'),version);
    if (!live) assert.ok(checks>=2,'The release must be re-checked before restart');
    assert.ok(child.exitCode!==null || child.signalCode,'The previous process did not exit');
    assert.equal((await json(metadata)).version,version);
    const ids=await processes(exe,profile);
    assert.equal(ids.length,1);
    assert.notEqual(ids[0],child.pid);
    await delay(3500);
    assert.deepEqual(await processes(exe,profile),ids);
    if (mac) await exec('/usr/bin/codesign',['--verify','--strict','--deep',program]);
    else {
      const worker=require('../desktop/client-update-windows-worker.cjs');
      await worker.validateRoot(program,version);
      assert.equal(await worker.detectWindowsInstall({exePath:exe}),kind);
    }
    const chat=(await json(history)).chats.find(c=>c.id==='saved');
    assert.equal(chat.draft,'Preserve draft');
    assert.equal(chat.messages[1].text,'Answer');
    assert.equal((await json(path.join(profile,'desktop-navigation.json'))).theme,'dark');
    assert.equal((await json(path.join(cache,'settings.json'))).autoDownload,true);
    if (!mac) {
      // The restarted app is detached from Playwright. Close only the main
      // window we just verified in this runner's disposable installation.
      await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command',
        '$p=Get-Process -Id $env:QA_PID -ErrorAction Stop; '+
        'if ($p.Path -ne $env:QA_EXE -or !$p.CloseMainWindow()) {throw "Unexpected window"}; '+
        'if (!$p.WaitForExit(30000)) {throw "App did not close"}'],
        {env:{...process.env,QA_EXE:exe,QA_PID:String(ids[0])}});
    }
    const saved=(await json(history)).chats.find(chat=>chat.id==='saved');
    assert.equal(saved.draft,'Preserve draft');
    assert.equal(saved.messages[1].text,'Answer');
    assert.equal((await json(path.join(profile,'desktop-navigation.json'))).theme,'dark');
    assert.equal((await json(path.join(cache,'settings.json'))).autoDownload,true);
    console.log('PASS preserved history, draft, theme and automatic download preference',kind);
    console.log('PASS published auto-upgrade',kind,previous,'->',version,child.pid,'->',ids[0],sha);
    if (!live && process.argv.includes('--delta')) {
      const {verifyIncremental}=require('./verify-incremental-update.cjs');
      await verifyIncremental({base:file,candidate,kind,previous,current:version,directory:path.dirname(candidate)});
    }
  } finally {
    server?.close();
    server?.closeAllConnections();
    if (app && child?.exitCode===null && !child.signalCode) await app.close().catch(()=>{});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

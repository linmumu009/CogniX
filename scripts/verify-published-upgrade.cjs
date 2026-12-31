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
const {repository,releaseAPI,compare} = require('../desktop/maintenance.cjs');
const {downloadAsset,suffixes,macZipSuffixes} = require('../desktop/client-release.cjs');
const {verifyIncremental,oldMacZip} = require('./verify-incremental-update.cjs');
const {version} = require('../package.json');
const previous = '0.52.0';
const kind = process.argv[2];
const live = process.argv.includes('--live');
const incremental = live || process.argv.includes('--delta');
const mac = process.platform === 'darwin';
const pinned = {
  installer:[183377578,'4c888493629fa13f814b894cb962c83c71bddd96f7d9bfb13f2b16234a6701d0'],
  portable:[206571178,'a3fb6f30863426e5204c7b312cd46d4f8683ca51ba1c399323bdc71b75430860'],
  arm64:[199630652,'5b3320e33de09ce66ca668b56a0d5a792cd6675ddac2a945e22fe29d1ab249b4'],
  x64:[210242339,'489af8c35dd2d8c4033b76e150ca6609723219c309194b27cf2302a69206923e'],
};
const filename = v => 'CogniX-'+v+'-'+suffixes[kind];
const url = v => repository+'/releases/download/v'+v+'/'+filename(v);
const json = async file => JSON.parse(await fs.readFile(file,'utf8'));

// 0.52.0 only accepts a DMG. Exercise both transfers in separate profiles so
// downloading a partial or a full DMG cannot falsely satisfy the ZIP check.
async function checkMacZip({directory,temp,file,sha256,assets,suffix}) {
  const name='CogniX-'+version+'-'+macZipSuffixes[kind];
  const candidate=path.join(directory,name);
  const size=(await fs.stat(candidate)).size;
  const sha=await digest(candidate);
  const zipUrl=repository+'/releases/download/v'+version+'/'+name;
  if (live) {
    // Exercise the new downloader on the public feed as well as the original
    // unmodified 0.52.0 application below. Only the old DMG is in this cache.
    const {ClientUpdates}=require('../desktop/client-updates.cjs');
    const userData=path.join(temp,'public-zip');
    const cache=path.join(userData,'client-updates','packages');
    await fs.mkdir(cache,{recursive:true});
    await fs.copyFile(file,path.join(cache,filename(previous)),fs.constants.COPYFILE_EXCL);
    await fs.writeFile(path.join(userData,'client-updates','settings.json'),JSON.stringify({
      autoDownload:true,lastTransfer:{sha256,transferMode:'full',downloadedBytes:pinned[kind][0],resumedBytes:0}
    }));
    const client=new ClientUpdates({packaged:true,userData,currentVersion:previous});
    try {
      await client.initial;
      await client.check(false);
      await client.pendingDownload;
      const state=client.snapshot();
      assert.equal(state.phase,'ready',JSON.stringify(state));
      assert.equal(state.version,version);
      assert.equal(state.transferMode,'delta');
      assert.equal(state.downloadedBytes,(await fs.stat(candidate+suffix)).size);
      assert.equal(state.resumedBytes,0);
      assert.equal(client.target?.delta?.sha256,await digest(candidate+suffix));
      assert.equal(await digest(path.join(cache,name)),sha);
      console.log('PASS public ZIP',JSON.stringify({kind,previous,version,full:size,downloaded:state.downloadedBytes,
        saved:size-state.downloadedBytes,sha256:sha}));
    } finally {await client.close();}
    return;
  }
  if (incremental) {
    const base=await oldMacZip({file,sha256,kind,previous,directory:temp});
    const result=await verifyIncremental({base,candidate,kind,previous,current:version,directory,
      legacyBase:{file,sha256},legacyAssets:assets});
    assert.ok(result,'No smaller ZIP delta produced');
    assert.equal(result.patch,candidate+suffix);
    assert.equal(result.sha256,sha);
    assets.push({name:name+suffix,browser_download_url:zipUrl+suffix,state:'uploaded',
      size:result.delta.size,digest:'sha256:'+result.delta.sha256});
  }
  assets.push({name,browser_download_url:zipUrl,state:'uploaded',size,digest:'sha256:'+sha});
}

function guardRunner() {
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(process.env.GITHUB_REPOSITORY,'linmumu009/CogniX');
  assert(mac ? ['arm64','x64'].includes(kind) && kind === process.arch :
    process.platform === 'win32' && ['portable','installer'].includes(kind));
}

async function verify() {
  guardRunner();
  assert.equal(compare(version,previous),'newer','Set the release version above the pinned baseline before packaging');
  const temp = await fs.realpath(await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,'CogniX upgrade ')));
  const candidate = path.resolve('build/verified',filename(version));
  const sha = await digest(candidate);
  const bytes = (await fs.stat(candidate)).size;
  const [size,sha256] = pinned[kind];
  const file = await downloadAsset({fetchImpl:fetch,directory:path.join(temp,'baseline'),
    signal:new AbortController().signal,target:{name:filename(previous),url:url(previous),size,sha256},
    progress:()=>{},verifying:()=>console.log('Checking published package',filename(previous),sha256)});
  const assets=[{name:filename(version),browser_download_url:url(version),state:'uploaded',size:bytes,digest:'sha256:'+sha}];
  const suffix='.from-'+previous+'.delta';
  const patch=candidate+suffix;
  let patchBytes;
  if (incremental) {
    if (!live) {
      const result=await verifyIncremental({base:file,candidate,kind,previous,current:version,directory:path.dirname(candidate)});
      assert.ok(result,'No smaller delta produced');
      assert.equal(result.patch,patch);
      assets.push({name:path.basename(patch),browser_download_url:url(version)+suffix,state:'uploaded',
        size:result.delta.size,digest:'sha256:'+result.delta.sha256});
    }
    // In live mode the retained CI patch is a size reference only. The
    // installed client must get the data from its own public release feed.
    patchBytes=(await fs.stat(patch)).size;
    assert.ok(patchBytes>0 && patchBytes<bytes);
  }
  if (mac) await checkMacZip({directory:path.dirname(candidate),temp,file,sha256,assets,suffix});
  await exerciseUpgrade({temp,file,version,previous,candidate,sha,bytes,assets,patch,patchBytes,incremental,live});
}

// Ordinary release verification uses the previous app's own updater. The
// opt-in replay loads the development updater into a disposable old process
// to test changed code without rebuilding either signed release.
async function exerciseUpgrade({temp,file,version,previous,candidate,sha,bytes,assets,patch,patchBytes,
  incremental,live=false,replay=false}) {
  guardRunner();
  assert(!replay || !live);
  const {_electron}=require('../build/upgrade-qa/node_modules/playwright');
  const program=path.join(temp,mac?'CogniX.app':'CogniX');
  const exe=path.join(program,mac?'Contents/MacOS/CogniX':'CogniX.exe');
  const profile=path.join(temp,'profile');
  const cache=path.join(profile,'client-updates');
  const packages=path.join(cache,'packages');
  const name=path.basename(candidate);
  const asset=repository+'/releases/download/v'+version+'/'+name;
  if (incremental) {
    await fs.mkdir(packages,{recursive:true});
    await fs.copyFile(file,path.join(packages,path.basename(file)),fs.constants.COPYFILE_EXCL);
  }
  await install({file,v:previous},temp,program);
  const metadata = path.join(program,mac?'Contents/Resources':'','distribution.json');
  assert.equal((await json(metadata)).version,previous);
  await fs.mkdir(cache,{recursive:true});
  const lastTransfer=replay ? {sha256:await digest(file),transferMode:'full',downloadedBytes:(await fs.stat(file)).size,resumedBytes:0} : undefined;
  await fs.writeFile(path.join(cache,'settings.json'),JSON.stringify({autoDownload:true,lastTransfer}));
  await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
    hotkey:'',theme:'dark',tray:false,language:'zh-CN',notifications:false}));
  const history = path.join(profile,'conversations.json');
  await fs.writeFile(history,JSON.stringify({version:2,selected:'saved',chats:[{
    id:'saved',title:'Previous chat',harness:'codex',draft:'Preserve draft',headId:'a',updated:1,
    messages:[{id:'q',role:'user',parentId:null,text:'Question'},{id:'a',parentId:'q',role:'assistant',status:'done',text:'Answer'}],
  }]}));
  let checks=0,downloads=0,patches=0;
  const server = live ? null : http.createServer((req,res)=>{
    if (req.url==='/latest') {
      checks++;
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({tag_name:'v'+version,draft:false,prerelease:false,body:'## 更新内容\nCogniX '+version,
        assets}));
    } else if (req.url==='/patch' && incremental) {
      patches++;
      res.setHeader('Content-Length',patchBytes);
      createReadStream(patch).on('error',()=>res.destroy()).pipe(res);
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
      : await app.evaluate(({app},{endpoint,asset,delta,base,checkout})=>{
      const load = process.getBuiltinModule('module').createRequire(app.getAppPath()+'/package.json');
      const {ClientUpdates} = load('./desktop/client-updates.cjs');
      const latest = ClientUpdates.prototype.latest;
      ClientUpdates.prototype.latest=function() {
        this.fetchImpl=(url,options)=>{
          if (url===endpoint) return fetch(base+'/latest',options);
          if (url===asset) return fetch(base+'/asset',options);
          if (url===delta) return fetch(base+'/patch',options);
          throw Error('Unexpected release URL');
        };
        if (checkout) {
          const dev=process.getBuiltinModule('module').createRequire(checkout);
          Object.setPrototypeOf(this,dev('./desktop/client-updates.cjs').ClientUpdates.prototype);
          this.prepare=process.platform==='darwin' ? dev('./desktop/client-update-macos.cjs').prepareMacUpdate :
            dev('./desktop/client-update-windows.cjs').prepareWindowsUpdate;
          return this.latest();
        }
        return latest.call(this);
      };
      return {packaged:app.isPackaged,version:app.getVersion()};
    },{endpoint:releaseAPI,asset,delta:asset+'.from-'+previous+'.delta',base:'http://127.0.0.1:'+server.address().port,
      checkout:replay ? path.resolve(__dirname,'../package.json') : null});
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
    const deadline=Date.now()+(live || replay ? 420000 : 125000);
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
      assert.ok(ready.notes?.trim(),'Expected public release notes');
      assert.doesNotMatch(ready.notes,/https?:\/\/|SHA-256/i);
    } else {
      assert.equal(downloads,incremental ? 0 : 1);
      assert.equal(patches,incremental ? 1 : 0);
    }
    assert.equal(ready.transferMode,incremental ? 'delta' : 'full',JSON.stringify(ready));
    assert.equal(ready.downloadedBytes,incremental ? patchBytes : bytes);
    assert.equal(ready.resumedBytes,0);
    assert.equal(ready.size,bytes);
    assert.equal(await digest(path.join(packages,name)),sha);
    if (mac && replay) {
      const migrated=path.join(packages,'CogniX-'+previous+'-'+macZipSuffixes[kind]);
      assert.equal(await digest(migrated),await digest(path.join(path.dirname(candidate),path.basename(migrated))));
      console.log('PASS cached DMG migrated to verified ZIP',kind);
    }
    console.log('PASS packaged transfer',JSON.stringify({kind,live,previous,version,mode:ready.transferMode,
      downloaded:ready.downloadedBytes,full:bytes,saved:bytes-ready.downloadedBytes,sha256:sha}));
    console.log('Automatically detected and verified',name,sha);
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
    console.log(replay?'PASS development updater replay':'PASS published auto-upgrade',kind,previous,'->',version,child.pid,'->',ids[0],sha);
  } finally {
    server?.close();
    server?.closeAllConnections();
    if (app && child?.exitCode===null && !child.signalCode) await app.close().catch(()=>{});
  }
}
module.exports={exerciseUpgrade,guardRunner};
if (require.main===module) verify().catch(error=>{console.error(error);process.exitCode=1;});

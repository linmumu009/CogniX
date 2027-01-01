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
const {install,processes,digest,desktopShortcut} = require('./rehearse-client-release.cjs');
const {repository,releaseAPI,compare} = require('../desktop/maintenance.cjs');
const {downloadAsset,suffixes,macZipSuffixes} = require('../desktop/client-release.cjs');
const {verifyIncremental} = require('./verify-incremental-update.cjs');
const {version} = require('../package.json');
const previous = '0.56.0';
const kind = process.argv[2];
const live = process.argv.includes('--live');
const incremental = live || process.argv.includes('--delta');
const mac = process.platform === 'darwin';
const pinned = {
  installer:[183896482,'05c039c371f27613094da1a658e4a030887d7c9b137d2bcd27f890a2f8654a03'],
  portable:[207121473,'65c89f993533c884f2b53904e232b580dc89ce4895de65246fe4bf7a88e85ce2'],
  arm64:[201610681,'55d639c558c0284e3d5b8d4bd622060685618cefa821c60d441de8f5ccc2446c'],
  x64:[211513303,'7da6ea476b94e267a6c0a70b5c546baecc357d8111fcab6d81772b1f83de52db'],
};
const pinnedZip = {
  arm64:[170396149,'8d2922d355a13f6f398f40d46a054ff3b34ee2920a83ee947ad66c95158fe8f5'],
  x64:[179967213,'f676e10db755fd2d27d150498309452e8655422544b55b7f7c68cd1f3d23d32c'],
};
const filename = v => 'CogniX-'+v+'-'+suffixes[kind];
const url = v => repository+'/releases/download/v'+v+'/'+filename(v);
const json = async file => JSON.parse(await fs.readFile(file,'utf8'));

// Build the ZIP patch from the actual previous GitHub ZIP. Test the patch
// with both cache formats, then let the installed client migrate a DMG on its own.
async function checkMacZip({directory,temp,file,sha256,assets,suffix}) {
  const name='CogniX-'+version+'-'+macZipSuffixes[kind];
  const candidate=path.join(directory,name);
  const bytes=(await fs.stat(candidate)).size;
  const sha=await digest(candidate);
  const zipUrl=repository+'/releases/download/v'+version+'/'+name;
  const patch=candidate+suffix;
  if (incremental && !live) {
    const old='CogniX-'+previous+'-'+macZipSuffixes[kind];
    const [size,hash]=pinnedZip[kind];
    const base=await downloadAsset({fetchImpl:fetch,directory:path.join(temp,'baseline'),
      signal:new AbortController().signal,target:{name:old,url:repository+'/releases/download/v'+previous+'/'+old,size,sha256:hash},
      progress:()=>{},verifying:()=>console.log('Checking published ZIP',old,hash)});
    const result=await verifyIncremental({base,candidate,kind,previous,current:version,directory,
      legacyBase:{file,sha256},legacyAssets:assets});
    assert.ok(result,'No smaller ZIP delta produced');
    assert.equal(result.patch,patch);
    assert.equal(result.sha256,sha);
    assets.push({name:name+suffix,browser_download_url:zipUrl+suffix,state:'uploaded',
      size:result.delta.size,digest:'sha256:'+result.delta.sha256});
  }
  assets.push({name,browser_download_url:zipUrl,state:'uploaded',size:bytes,digest:'sha256:'+sha});
  const patchBytes=incremental ? (await fs.stat(patch)).size : undefined;
  if (incremental) assert.ok(patchBytes>0 && patchBytes<bytes);
  return {candidate,sha,bytes,patch,patchBytes};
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
  const target=mac ? await checkMacZip({directory:path.dirname(candidate),temp,file,sha256,assets,suffix})
    : {candidate,sha,bytes,patch,patchBytes};
  await exerciseUpgrade({temp,file,version,previous,assets,...target,incremental,live});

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
  const hadShortcut = kind==='installer' && await desktopShortcut(program);
  const metadata = path.join(program,mac?'Contents/Resources':'','distribution.json');
  assert.equal((await json(metadata)).version,previous);
  await fs.mkdir(cache,{recursive:true});
  const lastTransfer=mac && incremental ? {sha256:await digest(file),transferMode:'full',downloadedBytes:(await fs.stat(file)).size,resumedBytes:0} : undefined;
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
        // This loopback simulation receives one unsigned candidate before
        // cross-platform checks can finish. Live checks use bundled keys.
        this.updateKeys=[];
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
      // The rate-limited legacy path reads only GitHub's asset table,
      // deliberately leaving the release page HTML out of the renderer.
      if (ready.releaseSource==='github-web' && ready.releaseSigned===false) assert.equal(ready.notes,'');
      else assert.ok(ready.notes?.trim(),'Expected public release notes');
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
    if (mac && incremental) {
      const migrated=path.join(packages,'CogniX-'+previous+'-'+macZipSuffixes[kind]);
      const expected=replay ? await digest(path.join(path.dirname(candidate),path.basename(migrated))) : pinnedZip[kind][1];
      assert.equal(await digest(migrated),expected);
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
      if (kind==='installer') {
        assert.equal(await desktopShortcut(program),hadShortcut);
        console.log('PASS desktop shortcut preserved, present:',hadShortcut);
      }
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

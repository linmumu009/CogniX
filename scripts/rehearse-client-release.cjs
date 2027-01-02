'use strict';

// Run only on disposable GitHub-hosted machines. This installs an Inno
// application for the runner account. Never install over an existing copy.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const http = require('node:http');
const {createHash} = require('node:crypto');
const path = require('node:path');
const {once} = require('node:events');
const {promisify} = require('node:util');
const {execFile,spawn} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const exec = promisify(execFile);
const {repository,releaseAPI}=require('../desktop/maintenance.cjs');
const {suffixes,macZipSuffixes}=require('../desktop/client-release.cjs');
const version=require('../package.json').version;
const kind=process.argv[2];
const mac=process.platform==='darwin';
const installer=kind==='installer';
const root=path.resolve(__dirname,'..');
const name=v=>'CogniX-'+v+'-'+suffixes[kind];
const archiveName=v=>'CogniX-'+v+'-'+macZipSuffixes[kind];
const key='HKCU:/Software/Microsoft/Windows/CurrentVersion/Uninstall/CogniX.Workspace.WindowsInstaller_is1';
const win=require('../desktop/client-update-windows-worker.cjs');

async function digest(file) {
  const h=createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

async function build(v) {
  const command=mac?'scripts/macos.mjs':'scripts/windows.mjs';
  const args=[command,'package',...(installer?['--installer']:[])];
  const child=spawn(process.execPath,args,{cwd:root,stdio:'inherit'});
  assert.equal((await once(child,'exit'))[0],0,'Build failed for '+v);
  async function inspect(filename) {
    const file=path.join(root,'dist',filename);
    const sha=await digest(file);
    console.log('Built',filename,sha);
    return {file,v,sha,size:(await fs.stat(file)).size};
  }
  const built=await inspect(name(v));
  if (mac) built.zip=await inspect(archiveName(v));
  return built;
}

// This function is serialized into the starting build only. The renderer
// drives real controls. No install, verification, process or boot callbacks
// are replaced. The release under test contains none of the test bootstrap.
async function drive(expected,kind,recovered) {
  const api=window.cognix.maintenance;
  const query=s=>document.querySelector(s);
  const until=async fn=>{
    for(let i=0;i<600;i++) {
      if(await fn()) return;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error('Timed out: '+String(fn));
  };
  await until(()=>query('#startup')?.hidden || !query('#startup') || !query('#startup').getClientRects().length);
  await until(()=>query('#pageTitle')?.textContent.includes('Rehearsal chat'));
  const initial=await api.update('status');
  if (initial.kind!==kind || initial.currentVersion!==expected) throw Error(JSON.stringify(initial));
  if (recovered && initial.reason!=='install') throw Error('No recovery notification: '+JSON.stringify(initial));
  const click=async s=>{
    await until(()=>query(s)?.getClientRects().length && !query(s).disabled);
    query(s).click();
  };
  const action=a=>'#clientUpdateDialog [data-action="'+a+'"]';
  if (recovered) {
    await click('#clientUpdateButton');
    await click(action('retry'));
  } else {
    await click('#desktopSettings');
    await click('#preference-category-support');
    await click('#checkClientUpdate');
  }
  await click(action('download'));
  await click(action('install'));
  // Return before the window is closed. The outer process must observe
  // will-quit, a new PID and the version-specific boot marker itself.
}

function testBoot(old,kind,api,repo,driveUI) {
  const {app}=require('electron');
  const fs=require('node:fs');
  const path=require('node:path');
  // Only this disposable starting build consumes the one-package loopback
  // fixture. The release candidate keeps its own bundled trust policy.
  const updater=require('./client-updates.cjs');
  updater.ClientUpdates=class extends updater.ClientUpdates {
    constructor(options) {super({...options,updateKeys:[]});}
  };
  const log=record=>fs.appendFileSync(process.env.COGNIX_TEST_LOG,JSON.stringify({...record,pid:process.pid})+'\n');
  const recovered=fs.existsSync(path.join(app.getPath('userData'),'client-updates','recovery.json'));
  const original=globalThis.fetch;
  globalThis.fetch=(url,opts)=>{
    if (url===api || String(url).startsWith(repo+'/releases/download/'))
      return original(process.env.COGNIX_TEST_FEED+(url===api?'/latest':
        String(url).endsWith('-macos-'+kind+'.zip')?'/archive':'/package'),opts);
    if (String(url).startsWith('https://cognixdesk.com/') || String(url).startsWith(repo+'/releases/'))
      throw Error('Unexpected external update source during rehearsal');
    return original(url,opts);
  };
  log({event:'start',recovered,version:app.getVersion()});
  app.on('will-quit',()=>log({event:'quit',recovered}));
  let started=false,exiting=false;
  app.on('before-quit',()=>{exiting=true;});
  app.on('browser-window-created',(_,win)=>{
    const wc=win.webContents;
    wc.on('did-finish-load',()=>{
      if(started || wc.getURL()!=='app://cognix/index.html') return;
      started=true;
      log({event:'window',recovered});
      wc.executeJavaScript('('+driveUI+')(...'+JSON.stringify([old,kind,recovered])+')')
        .catch(err=>{if(!exiting) log({event:'error',message:err.message});});
      const poll=setInterval(async()=>{
        if (exiting || wc.isDestroyed()) {clearInterval(poll);return;}
        const state=await wc.executeJavaScript('window.cognix.maintenance.update("status")').catch(()=>null);
        if (state?.phase==='error' && !(recovered && state.retry==='check' && state.reason==='install')) {
          clearInterval(poll);
          log({event:'error',message:JSON.stringify(state)});
        }
      },1500);
      poll.unref();
    });
  });
}

function failEarly() {
  const {app}=require('electron');
  app.whenReady().then(()=>{
    require('node:fs').appendFileSync(process.env.COGNIX_TEST_LOG,JSON.stringify({
      event:'fault',pid:process.pid,version:app.getVersion(),
    })+'\n');
    app.exit(42);
  });
}

async function fixtures(old,bad) {
  const pkg=path.join(root,'package.json');
  const entry=path.join(root,'desktop/main.cjs');
  const raw=await fs.readFile(pkg,'utf8');
  const source=await fs.readFile(entry,'utf8');
  const args=[old,kind,releaseAPI,repository,drive.toString()];
  try {
    await fs.writeFile(pkg,JSON.stringify({...JSON.parse(raw),version:old}));
    await fs.writeFile(entry,"'use strict';\n("+testBoot.toString()+')(...'+JSON.stringify(args)+');\n'+source);
    const from=await build(old);
    await fs.writeFile(pkg,JSON.stringify({...JSON.parse(raw),version:bad}));
    await fs.writeFile(entry,"'use strict';\n("+failEarly.toString()+')();\n');
    return {from,fault:await build(bad)};
  } finally {
    await fs.writeFile(pkg,raw);
    await fs.writeFile(entry,source);
  }
}

async function install(from,folder,program) {
  if (mac) {
    const mount=path.join(folder,'volume');
    await fs.mkdir(mount);
    await exec('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-noautoopen','-mountpoint',mount,from.file]);
    try {await exec('/usr/bin/ditto',[path.join(mount,'CogniX.app'),program]);}
    finally {await exec('/usr/bin/hdiutil',['detach',mount]);}
  } else if (installer) {
    assert.equal(await win.powershell("Test-Path -LiteralPath '"+key+"'"),'False');
    await exec(from.file,['/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/DIR='+program]);
  } else {
    await require('../desktop/client-update-windows.cjs').extractPortable(from.file,from.v,program);
  }
}

async function desktopShortcut(program) {
  const link = path.join(await win.powershell("[Environment]::GetFolderPath('DesktopDirectory')"),'CogniX.lnk');
  try { await fs.access(link); } catch (error) {
    if (error.code==='ENOENT') return false;
    throw error;
  }
  const shortcut = JSON.parse(await win.powershell(
    '(New-Object -ComObject WScript.Shell).CreateShortcut($env:COGNIX_TEST_LINK) | Select-Object TargetPath,Arguments | ConvertTo-Json -Compress',
    {COGNIX_TEST_LINK:link}));
  assert.equal(shortcut.TargetPath.toLowerCase(),path.join(program,'CogniX.exe').toLowerCase());
  assert.equal(shortcut.Arguments,'--cognix-start');
  return true;
}

async function processes(exe,profile) {
  if (mac) {
    const {stdout}=await exec('/bin/ps',['-axww','-o','pid=,command='],{maxBuffer:8*1024*1024});
    return stdout.trim().split('\n').filter(s=>s.includes(exe+' --user-data-dir='+profile) && !s.includes('--type='))
      .map(s=>parseInt(s.trim(),10));
  }
  const ids=await win.powershell("Get-CimInstance Win32_Process -Filter \"Name='CogniX.exe'\" | "+
    'Where-Object { $_.ExecutablePath -eq $env:QA_EXE -and $_.CommandLine.Contains($env:QA_PROFILE) -and $_.CommandLine -notmatch "--type=" } | '+
    'Select-Object -ExpandProperty ProcessId',{QA_EXE:exe,QA_PROFILE:profile});
  return ids?ids.split(/\s+/).map(Number):[];
}

async function main() {
  assert.equal(process.env.GITHUB_ACTIONS,'true');
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
  assert.equal(process.env.GITHUB_REPOSITORY,'linmumu009/CogniX');
  assert(mac ? ['arm64','x64'].includes(kind) && kind===process.arch :
    process.platform==='win32' && ['installer','portable'].includes(kind));
  const [major,minor,patch]=version.split('.').map(Number);
  // Leave two earlier version numbers for private test builds.
  const older=n=>patch>=2 ? [major,minor,patch-2+n].join('.') :
    minor ? [major,minor-1,n+1].join('.') : [major-1,99,n+1].join('.');
  const candidate=await build(version);
  const {from,fault}=await fixtures(older(0),older(1));
  const temp=await fs.realpath(await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,'CogniX rehearsal ')));
  const program=path.join(temp,mac?'CogniX.app':'CogniX');
  const exe=path.join(program,mac?'Contents/MacOS/CogniX':'CogniX.exe');
  const profile=path.join(temp,'profile');
  const cache=path.join(profile,'client-updates');
  const history=path.join(profile,'conversations.json');
  const settings=path.join(profile,'desktop-navigation.json');
  const log=path.join(temp,'instances.jsonl');
  const json=async f=>JSON.parse(await fs.readFile(f,'utf8'));
  const exists=async f=>fs.access(f).then(()=>true,()=>false);
  await install(from,temp,program);
  if (installer) assert.ok(await desktopShortcut(program));
  await fs.mkdir(profile);
  await fs.writeFile(log,'');
  await fs.writeFile(settings,JSON.stringify({tray:false,theme:'dark',language:'zh-CN',hotkey:'',notifications:false}));
  await fs.writeFile(history,JSON.stringify({version:2,selected:'existing',chats:[{
    id:'existing',title:'Rehearsal chat',harness:'codex',draft:'Keep my draft',headId:'a1',updated:100,messages:[
      {id:'q1',parentId:null,role:'user',text:'Keep this question'},
      {id:'a1',parentId:'q1',role:'assistant',status:'done',text:'Keep this answer'},
    ],
  }]}));
  const events=async()=>(await fs.readFile(log,'utf8')).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
  const downloads=[];
  const server=http.createServer(async(req,res)=>{
    try {
      const asset=(await events()).some(row=>row.event==='fault')?candidate:fault;
      const v=asset.v;
      if(req.url==='/latest') {
        res.setHeader('Content-Type','application/json');
        const assets=(mac?[asset,asset.zip]:[asset]).map(item=>({
          name:path.basename(item.file),state:'uploaded',size:item.size,digest:'sha256:'+item.sha,
          browser_download_url:repository+'/releases/download/v'+v+'/'+path.basename(item.file)}));
        res.end(JSON.stringify({tag_name:'v'+v,draft:false,prerelease:false,body:'## 更新内容\nRelease rehearsal',assets}));
      } else if (req.url==='/package' || (mac && req.url==='/archive')) {
        const served=req.url==='/archive'?asset.zip:asset;
        console.log('Serving',path.basename(served.file));
        downloads.push(path.basename(served.file));
        res.setHeader('Content-Length',served.size);
        createReadStream(served.file).on('error',()=>res.destroy()).pipe(res);
      } else res.writeHead(404).end();
    } catch(error) {res.destroy(error);}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const child=spawn(exe,['--user-data-dir='+profile,'--enable-logging=stderr'],{
    cwd:temp,stdio:['ignore','ignore','ignore'],env:{...process.env,COGNIX_TEST_LOG:log,
      COGNIX_TEST_FEED:'http://127.0.0.1:'+server.address().port},
  });
  child.unref();
  try {
    const limit=Date.now()+360000;
    let count=0,finished=false,heartbeat=Date.now();
    const marker=path.join(cache,'boot-'+version+'.ok');
    while(Date.now()<limit) {
      await delay(1000);
      const entries=await events();
      for(const row of entries.slice(count)) {
        console.log(row);
        if (row.event==='error') throw Error(row.message);
      }
      count=entries.length;
      if (Date.now()-heartbeat>30000) {
        heartbeat=Date.now();
        console.log('Waiting for boot',await fs.readdir(cache).catch(()=>[]),await processes(exe,profile));
      }
      if (await exists(marker)) {
        const stages=(await fs.readdir(mac?temp:program)).filter(n=>n.startsWith('.cognix-update-'));
        if(!stages.length){finished=true;break;}
      }
    }
    const rows=await events();
    assert(finished,'No clean, confirmed launch of the release');
    // The new client must choose the ZIP even with the legacy DMG listed
    // first. Exercise startup failure and rollback on this exact path.
    assert.deepEqual(downloads,[fault.v,version].map(mac?archiveName:name));
    assert.deepEqual(rows.map(e=>e.event),['start','window','quit','fault','start','window','quit']);
    assert.equal(rows[3].version,fault.v);
    assert.equal(rows[4].version,from.v);
    assert.equal(rows[4].recovered,true);
    assert.equal(rows[0].pid,child.pid);
    assert.equal(await fs.readFile(marker,'utf8'),version);
    const ids=await processes(exe,profile);
    assert.equal(ids.length,1);
    assert.equal(new Set([child.pid,rows[3].pid,rows[4].pid,ids[0]]).size,4);
    await delay(3500);
    assert.deepEqual(await processes(exe,profile),ids);
    assert.equal((await json(path.join(program,mac?'Contents/Resources':'','distribution.json'))).version,version);
    if(mac) await exec('/usr/bin/codesign',['--verify','--strict','--deep',program]);
    else {
      assert.equal(await win.detectWindowsInstall({exePath:exe}),kind);
      if(installer) assert.equal(await win.powershell("(Get-ItemProperty -LiteralPath '"+key+"').DisplayVersion"),version);
      await win.validateRoot(program,version);
      if (installer) {
        assert.ok(await desktopShortcut(program));
        console.log('PASS desktop shortcut on fresh install and after rollback and retry');
      }
    }
    const chat=(await json(history)).chats.find(c=>c.id==='existing');
    assert.equal(chat.draft,'Keep my draft');
    assert.equal(chat.messages[1].text,'Keep this answer');
    assert.equal((await json(settings)).theme,'dark');
    await fs.mkdir(path.join(root,'build/verified'),{recursive:true});
    for (const asset of mac?[candidate,candidate.zip]:[candidate]) {
      assert.equal(await digest(asset.file),asset.sha);
      await fs.rename(asset.file,path.join(root,'build/verified',path.basename(asset.file)));
      console.log('Verified release asset',path.basename(asset.file),asset.size,asset.sha);
    }
    console.log('PASS: real exit, early failure, automatic rollback, retry, restart, draft and history.',kind,ids[0],candidate.sha);
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
module.exports={install,processes,digest,desktopShortcut};
if (require.main===module) main().catch(error=>{console.error(error);process.exitCode=1;});

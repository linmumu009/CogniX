'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {execFile} = require('node:child_process');
const exec = require('node:util').promisify(execFile);
const {describeUpdate,maintain,relocateHarnesses,withHarnessInUse,sameExternal,maintenanceState,parseInstallerProgress} = require('./harness-updates.cjs');
const {bridgePaths,listHarnesses,checkHarnessUpdate,installHarness} = require('./bridge.cjs');
const {catalogUrl,contract,assetUrl} = require('./harness-publishers.cjs');
const repo = path.resolve(__dirname,'..');

test('maintenance distinguishes an upgrade from an already newer CLI',async () => {
  const info = version => describeUpdate({id:'codex',available:true,version},{});
  assert.equal((await info('0.117.0')).state,'update');
  assert.equal((await info('0.173.0')).state,'current');
  assert.equal((await info('0.173.1')).state,'newer');
  assert.equal((await info('0.173.0-rc.1')).state,'update');
  assert.equal((await info('')).state,'unknown');
});

test('installer progress distinguishes measured downloads, unknown lengths and malformed output', () => {
  assert.deepEqual(parseInstallerProgress('COGNIX_PROGRESS download 128 256'),{phase:'download',received:128,total:256});
  assert.deepEqual(parseInstallerProgress('COGNIX_PROGRESS download 128 0'),{phase:'download',received:128,total:0});
  for (const phase of ['verifying','installing','starting'])
    assert.deepEqual(parseInstallerProgress('COGNIX_PROGRESS '+phase),{phase});
  assert.equal(parseInstallerProgress('COGNIX_PROGRESS download 257 256'),undefined);
  assert.equal(parseInstallerProgress('unrelated CLI output'),undefined);
});

test('updates lock only the affected harness and release the reservation on errors',async () => {
  let done;
  const running = withHarnessInUse('codex',() => new Promise(resolve => {done = resolve;}));
  assert.throws(() => maintain('codex','update',async () => {}),/正在运行/);
  await maintain('qwen','update',async () => {});
  done(); await running;
  const failure = maintain('codex','update',() => {throw Error('unavailable');});
  await assert.rejects(withHarnessInUse('codex',async () => {}),/正在安装或恢复/);
  await assert.rejects(failure,/unavailable/);
  await withHarnessInUse('codex',async () => {});
});

test('maintenance reserves per agent, including independent failures, but moving storage is exclusive', async () => {
  const first=Promise.withResolvers(), second=Promise.withResolvers();
  const a=maintain('codex','install',report=>{report({phase:'download',received:2,total:5});return first.promise;});
  const b=maintain('claude','install',report=>{report({phase:'download',received:3,total:7});return second.promise;});
  await Promise.resolve();
  assert.deepEqual(maintenanceState().activeIds,['codex','claude']);
  assert.equal(maintain('codex','install',()=>assert.fail()),a);
  assert.throws(()=>maintain('claude','rollback',()=>assert.fail()),/正在安装/);
  assert.throws(()=>relocateHarnesses(()=>assert.fail()),/正在使用或更新/);
  first.reject(Error('offline'));
  await assert.rejects(a,/offline/);
  assert.deepEqual(maintenanceState().activeIds,['claude']);
  assert.equal(maintenanceState().operations.find(row=>row.id==='claude').received,3);
  await withHarnessInUse('codex',async()=>{});
  assert.throws(()=>relocateHarnesses(()=>assert.fail()),/正在使用或更新/);
  second.resolve();
  await b;
  assert.deepEqual(maintenanceState().activeIds,[]);
});

test('official update checks fail closed when no local probe can run', async () => {
  await assert.rejects(checkHarnessUpdate({executable:'missing-cognix-bridge'},'codex'),/ENOENT/);
});

test('a publisher-verified catalog change upgrades beyond the client pin, probes in isolation and restores a usable previous copy',
  {skip:process.platform !== 'win32',timeout:120000}, async t => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-online-cli-'));
    t.after(async () => {
      if (path.dirname(temp)===path.resolve(os.tmpdir()) && path.basename(temp).startsWith('cognix-online-cli-'))
        await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    });
    const scripts = path.join(temp,'scripts'), desktop = path.join(temp,'desktop'), fixture = path.join(temp,'fixture');
    const user = path.join(temp,'managed'), bundled = path.join(temp,'bundled'), active = path.join(user,'gemini'), backup = path.join(user,'.previous-gemini');
    await Promise.all([scripts,desktop,fixture,active,bundled].map(dir => fs.mkdir(dir,{recursive:true})));
    await fs.copyFile(process.execPath,path.join(bundled,'node.exe'));
    await fs.copyFile(path.join(repo,'desktop','harness-releases.json'),path.join(desktop,'harness-releases.json'));
    const installer = path.join(scripts,'provision-harness.ps1');
    const source = await fs.readFile(path.join(repo,'scripts','provision-harness.ps1'),'utf8');
    await fs.writeFile(installer,source.replace('$response = Open-PublisherDownload $Url',`
      if ($Url -cne $env:FIXTURE_ASSET_URL) {throw 'unexpected asset URL'}
      $response = [PSCustomObject]@{ContentLength=(Get-Item -LiteralPath $env:FIXTURE_ARCHIVE).Length}
      $response | Add-Member -MemberType ScriptMethod -Name GetResponseStream -Value { [IO.File]::OpenRead($env:FIXTURE_ARCHIVE) }
      $response | Add-Member -MemberType ScriptMethod -Name Dispose -Value {}
    `));
    const next = '0.72.0', url = assetUrl('gemini',next);
    const fake = (v,probe = '') => probe+"console.log(process.argv.includes('--version') ? '"+v+"' : 'stream-json --resume')";
    const seed = async (dir,v) => {
      await fs.mkdir(dir,{recursive:true});
      await fs.writeFile(path.join(dir,'distribution.json'),JSON.stringify({id:'gemini',version:v}));
      await fs.writeFile(path.join(dir,'launch.cjs'),fake(v));
    };
    await seed(active,'0.71.1');
    await fs.writeFile(path.join(fixture,'gemini.js'),fake(next,`
      const fs = require('node:fs');
      // Installer probes alone set GEMINI_CLI_HOME to a temporary directory.
      if (process.env.GEMINI_CLI_HOME?.includes('.download-')) {
        for (const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_CACHE_HOME'])
          if (process.env[key] !== process.env.GEMINI_CLI_HOME) process.exit(8);
        fs.writeFileSync(require('node:path').join(process.env.HOME,'cli-probe-marker'),'staging only');
      }
    `));
    await fs.writeFile(path.join(fixture,'LICENSE'),'test license');
    const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    await exec(ps,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',"Compress-Archive -Path 'fixture\\*' -DestinationPath 'fixture.zip'"],{cwd:temp,windowsHide:true});
    const archive = path.join(temp,'fixture.zip'), digest = require('node:crypto').createHash('sha256').update(await fs.readFile(archive)).digest('hex');
    const pin = {adapterContract:contract,version:next,url,algorithm:'SHA256',digest};
    const records = {[catalogUrl]:{gemini:pin},'https://registry.npmjs.org/@google/gemini-cli/latest':{name:'@google/gemini-cli',version:next},
      ['https://api.github.com/repos/google-gemini/gemini-cli/releases/tags/v'+next]:{tag_name:'v'+next,draft:false,prerelease:false,
        assets:[{state:'uploaded',browser_download_url:url,digest:'sha256:'+digest}]}};
    const oldPin = require('./harness-releases.json').gemini;
    records['https://api.github.com/repos/google-gemini/gemini-cli/releases/tags/v'+oldPin.version] = {
      tag_name:'v'+oldPin.version,draft:false,prerelease:false,assets:[{state:'uploaded',browser_download_url:oldPin.url,digest:'sha256:'+oldPin.digest}]};
    t.mock.method(globalThis,'fetch',async address => {
      assert.ok(records[address],address);
      return new Response(JSON.stringify(records[address]));
    });
    const paths = bridgePaths(repo,false,'',temp);
    Object.assign(paths,{installer,env:{...paths.env,PATH:'',HOME:temp,USERPROFILE:temp,COGNIX_USER_HARNESS_DIR:user,
      COGNIX_HARNESS_DIR:bundled,FIXTURE_ARCHIVE:archive,FIXTURE_ASSET_URL:url}});
    const versions = dir => fs.readFile(path.join(dir,'distribution.json'),'utf8').then(JSON.parse);
    const offer=await checkHarnessUpdate(paths,'gemini');
    assert.equal(offer.targetVersion,next);
    const choice={version:next,channel:'stable',token:offer.token};
    // Change the catalog between confirmation and installation. The old
    // confirmation cannot authorize a different or withdrawn release.
    pin.adapterContract='windows-x64-v2';
    await assert.rejects(installHarness(paths,'gemini','official-update',choice),/已变化/);
    assert.equal((await versions(active)).version,'0.71.1');
    pin.adapterContract=contract;
    await installHarness(paths,'gemini','official-update',choice);
    assert.deepEqual(await versions(active),{id:'gemini',version:next,source:url,sha256:digest,channel:'stable',releaseVersion:next});
    assert.equal((await versions(backup)).version,'0.71.1');
    await installHarness(paths,'gemini','rollback');
    assert.equal((await versions(active)).version,'0.71.1');
    await seed(backup,'0.68.0');
    await fs.writeFile(path.join(active,'launch.cjs'),'process.exit(2)');
    choice.token=(await checkHarnessUpdate(paths,'gemini')).token;
    await installHarness(paths,'gemini','official-update',choice);
    assert.equal((await versions(backup)).version,'0.68.0');
    await installHarness(paths,'gemini','rollback');
    assert.equal((await versions(active)).version,'0.68.0');
    await assert.rejects(fs.access(path.join(temp,'cli-probe-marker')),/ENOENT/);
  });

test('installer verifies staging and live startup, preserves the prior version, and recovers an interrupted swap',
  {skip:process.platform !== 'win32',timeout:180000}, async t => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-upgrade-'));
    t.after(async () => {
      if (path.dirname(temp) === path.resolve(os.tmpdir()) && path.basename(temp).startsWith('cognix-upgrade-'))
        await fs.rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    });
    const bundled = path.join(temp,'bundled'), user = path.join(temp,'user');
    const target = path.join(user,'gemini'), previous = path.join(user,'.previous-gemini'), repair = path.join(user,'.repair-gemini');
    const scriptDir = path.join(temp,'scripts'), assets = path.join(temp,'fixture'), desktop = path.join(temp,'desktop');
    await Promise.all([bundled,target,scriptDir,assets,desktop].map(p => fs.mkdir(p,{recursive:true})));
    await fs.copyFile(process.execPath,path.join(bundled,'node.exe'));
    const installer = await fs.readFile(path.join(repo,'scripts','provision-harness.ps1'),'utf8');
    await fs.writeFile(path.join(scriptDir,'provision-harness.ps1'),installer.replace(
      '$response = Open-PublisherDownload $Url','$response = Open-FixtureDownload'));
    await fs.writeFile(path.join(target,'launch.cjs'),"console.log(process.argv.includes('--version') ? '0.68.0' : 'stream-json --resume')");
    await fs.writeFile(path.join(target,'distribution.json'),JSON.stringify({id:'gemini',version:'0.68.0'}));
    await fs.writeFile(path.join(temp,'account-sentinel'),'keep this');
    await fs.writeFile(path.join(assets,'LICENSE'),'fixture');
    await fs.writeFile(path.join(assets,'gemini.js'),`
      if (process.env.FAIL_LIVE && !__dirname.includes('.download-')) process.exit(3);
      if (process.argv.includes('--version')) console.log('0.71.1');
      else if (process.argv.includes('--help')) console.log('stream-json --resume');
      else process.exit(4);
    `);
    const ps = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const options = {cwd:temp,env:{...process.env},windowsHide:true,timeout:30000};
    const args = ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass'];
    await exec(ps,[...args,'-Command',"Compress-Archive -Path 'fixture\\*' -DestinationPath 'fixture.zip'"],options);
    const zip = path.join(temp,'fixture.zip');
    const digest = require('node:crypto').createHash('sha256').update(await fs.readFile(zip)).digest('hex');
    const catalog = d => fs.writeFile(path.join(desktop,'harness-releases.json'),JSON.stringify({gemini:{
      version:'0.71.1',url:'https://github.com/google-gemini/gemini-cli/releases/download/v0.71.1/gemini-cli-bundle.zip',
      algorithm:'SHA256',digest:d,
    }}));
    const run = async (action,env = {}) => exec(ps,[...args,'-Command',`
      function Open-FixtureDownload {
        $response = [PSCustomObject]@{ContentLength=(Get-Item -LiteralPath 'fixture.zip').Length}
        $response | Add-Member -MemberType ScriptMethod -Name GetResponseStream -Value { [IO.File]::OpenRead((Resolve-Path 'fixture.zip').Path) }
        $response | Add-Member -MemberType ScriptMethod -Name Dispose -Value {}
        $response
      }
      $external = [bool]$env:COGNIX_VERIFIED_FALLBACK
      & ./scripts/provision-harness.ps1 -Harness gemini -Destination (Resolve-Path user) -BundledRoot (Resolve-Path bundled) -Action ${action} -ExternalFallback:$external
      exit $LASTEXITCODE
    `],{...options,env:{...options.env,...env}});
    const version = async dir => JSON.parse(await fs.readFile(path.join(dir,'distribution.json'),'utf8')).version;
    await catalog('bad-checksum');
    await assert.rejects(run('update'),error => {
      assert.match(error.stderr,/checksum mismatch/);
      assert.match(error.stdout,/COGNIX_PROGRESS verifying/);
      assert.doesNotMatch(error.stdout,/COGNIX_PROGRESS (installing|starting)/);
      return true;
    });
    assert.equal(await version(target),'0.68.0');
    await catalog(digest);
    await assert.rejects(run('update',{FAIL_LIVE:'1'}),error => {
      assert.match(error.stderr,/failed the exact version check/);
      assert.match(error.stdout,/COGNIX_PROGRESS starting/);
      return true;
    });
    assert.equal(await version(target),'0.68.0');
    const {stdout} = await run('update');
    const bytes = (await fs.stat(zip)).size;
    const reported=stdout.trim().split(/\r?\n/).map(parseInstallerProgress).filter(Boolean);
    assert.deepEqual([...reported.slice(0,2),...reported.slice(-4)],[
      {phase:'download',received:0,total:0},
      {phase:'download',received:0,total:bytes},
      {phase:'download',received:bytes,total:bytes},
      {phase:'verifying'},
      {phase:'installing'},
      {phase:'starting'},
    ]);
    assert.equal(maintenanceState().activeId,undefined);
    assert.equal(await version(target),'0.71.1');
    assert.equal(await version(previous),'0.68.0');
    // Reinstalling the pinned version must retain the previous distinct version.
    const original = await fs.readFile(path.join(previous,'distribution.json'),'utf8');
    await run('install');
    assert.equal(await fs.readFile(path.join(previous,'distribution.json'),'utf8'),original);
    await assert.rejects(run('install',{FAIL_LIVE:'1'}),/failed the exact version check/);
    assert.equal(await version(target),'0.71.1');
    assert.equal(await fs.readFile(path.join(previous,'distribution.json'),'utf8'),original);
    await assert.rejects(fs.access(repair),/ENOENT/);
    const oldLauncher = path.join(previous,'launch.cjs');
    const contents = await fs.readFile(oldLauncher);
    await fs.writeFile(oldLauncher,'process.exit(4)');
    await assert.rejects(run('rollback'),/failed the exact version check/);
    assert.equal(await version(target),'0.71.1');
    await fs.writeFile(oldLauncher,contents);
    await run('rollback');
    assert.equal(await version(target),'0.68.0');
    await fs.rename(target,previous);
    const paths = bridgePaths(repo,false,'',temp);
    const rows = await listHarnesses({...paths,env:{...paths.env,PATH:'',COGNIX_HARNESS_DIR:bundled,COGNIX_USER_HARNESS_DIR:user}});
    const recovery = rows.find(row => row.id === 'gemini');
    assert.equal(recovery.source,'上一个受管版本');
    assert.equal(recovery.cognixInstalled,true);
    assert.equal(recovery.version,'0.68.0');
    await run('update');
    assert.equal(await version(target),'0.71.1');
    assert.equal(await version(previous),'0.68.0');
    // Simulate a crash after the swap but before the live verification commits.
    await fs.writeFile(path.join(target,'.cognix-pending'),'awaiting verification');
    const interrupted = (await listHarnesses({...paths,env:{...paths.env,PATH:'',COGNIX_HARNESS_DIR:bundled,COGNIX_USER_HARNESS_DIR:user}}))
      .find(item => item.id === 'gemini');
    assert.equal(interrupted.version,'0.68.0');
    assert.equal(interrupted.update.canRollback,true);
    await run('rollback');
    assert.equal(await version(target),'0.68.0');
    // Interrupt a same-version repair while both the prior active and older rollback are present.
    await run('update');
    await fs.rename(target,repair);
    await fs.mkdir(target);
    await fs.writeFile(path.join(target,'.cognix-pending'),'unverified');
    const interruptedRepair = (await listHarnesses({...paths,env:{...paths.env,PATH:'',COGNIX_HARNESS_DIR:bundled,COGNIX_USER_HARNESS_DIR:user}}))
      .find(item => item.id === 'gemini');
    assert.equal(interruptedRepair.source,'重装前的受管版本');
    assert.equal(interruptedRepair.cognixInstalled,true);
    assert.equal(interruptedRepair.version,'0.71.1');
    assert.equal(interruptedRepair.update.previousVersion,'0.68.0');
    await run('rollback');
    assert.equal(await version(target),'0.68.0');
    await assert.rejects(fs.access(repair),/ENOENT/);
    // First installation over an external CLI. Reinstall must retain the exact original identity.
    await fs.rename(target,path.join(temp,'old-managed'));
    const external = {kind:'bundle',version:'0.68.0',location:path.join(bundled,'gemini','distribution.json')};
    const known = {COGNIX_VERIFIED_FALLBACK:JSON.stringify(external)};
    await run('install',known);
    await run('install');
    await assert.rejects(run('install',{FAIL_LIVE:'1'}),/failed the exact version check/);
    const recorded = () => describeUpdate({id:'gemini',available:true,version:'0.71.1',source:'已安装到 CogniX'},{COGNIX_USER_HARNESS_DIR:user});
    assert.deepEqual((await recorded()).external,external);
    for (const changed of [{kind:'path'},{version:'0.69.0'},{location:path.join(temp,'other','distribution.json')}]) {
      const different = {...external,...changed};
      assert.equal(sameExternal(external,different),false);
      await assert.rejects(run('rollback',{COGNIX_VERIFIED_FALLBACK:JSON.stringify(different)}),/could not be verified/);
      assert.equal(await version(target),'0.71.1');
    }
    const activeFile = path.join(target,'distribution.json'), activeText = await fs.readFile(activeFile,'utf8');
    await fs.writeFile(activeFile,JSON.stringify({...JSON.parse(activeText),externalFallback:true}));
    assert.equal((await recorded()).canRollback,false);
    assert.equal((await recorded()).unconfirmedExternal,true);
    await assert.rejects(run('rollback',known),/could not be verified/);
    await fs.writeFile(activeFile,activeText);
    await run('rollback',known);
    await assert.rejects(fs.access(target),/ENOENT/);
    assert.equal(await fs.readFile(path.join(temp,'account-sentinel'),'utf8'),'keep this');
  });

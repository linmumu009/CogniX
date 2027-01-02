'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {ClientUpdates,packageKind} = require('./client-updates.cjs');
const {selectRelease,latestRelease,downloadAsset,suffixes,failure} = require('./client-release.cjs');
const {releaseAPI,repository} = require('./maintenance.cjs');

const bytes = Buffer.from('CogniX mock update');
const hash = createHash('sha256').update(bytes).digest('hex');
const currentVersion = '0.45.0', v = '0.46.0';
function manifest(latest=v) {
  return {tag_name:'v'+latest,prerelease:false,draft:false,
    body:'## CogniX 下载\n| 平台 | 下载 |\n## 更新内容\n- **新版** [详情](https://example.com) <img>\n## What’s new\n- Better\n## SHA-256\n'+hash,
    assets:Object.values(suffixes).map(suffix=>{
      const name='CogniX-'+latest+'-'+suffix;
      return {name,state:'uploaded',size:bytes.length,digest:'sha256:'+hash,
        browser_download_url:repository+'/releases/download/v'+latest+'/'+name};
    })};
}

async function fixture(t,options={}) {
  const userData=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-update-'));
  const f={userData,release:manifest(),changes:[],checks:0,downloads:0,installs:0,disposed:0,
    async fetchImpl(url,init) {
      assert.equal(init.credentials,'omit');
      assert.equal(init.headers.Authorization,undefined);
      if (url===releaseAPI) {
        f.checks++;
        return f.check ? f.check() : Response.json(f.release);
      }
      assert.equal(url,manifest().assets[1].browser_download_url);
      f.downloads++;
      return f.respond ? f.respond(init.signal) : new Response(bytes);
    }};
  f.make=()=>new ClientUpdates({currentVersion,userData,updateKeys:[],packaged:true,detect:async()=>'portable',
    notify:s=>f.changes.push(s),fetchImpl:f.fetchImpl,prepare:async args=>{
      f.args=args;
      return {launch:async()=>{f.installs++;},dispose:async()=>{f.disposed++;}};
    },restart:async prepared=>{await prepared.launch();return true;},...options});
  f.client=f.make();
  t.after(async()=>{await f.client.close();await fs.rm(userData,{recursive:true,force:true});});
  f.command=(action,selected=v)=>f.client.command(action,selected);
  f.start=async()=>{
    await f.command('check');
    await f.command('download');
    await f.client.pendingDownload;
    return f.command('status');
  };
  return f;
}

test('only exact, published packages for the running installation may be selected',async()=>{
  for (const kind of ['installer','portable','arm64','x64']) {
    const data=manifest(), target=selectRelease(data,currentVersion,kind);
    assert.equal(target.name,'CogniX-'+v+'-'+suffixes[kind]);
    assert.equal(target.sha256,hash);
    assert.equal(target.notes,'- 新版 详情');
    assert.equal(selectRelease(data,currentVersion,kind,true).notes,'- Better');
    data.assets=data.assets.filter(a=>a.name!==target.name);
    assert.throws(()=>selectRelease(data,currentVersion,kind),{code:'missing-asset'});
  }
  for (const bad of [{prerelease:true},{draft:true},{tag_name:'v0.46.0-beta'},{assets:null}])
    assert.throws(()=>selectRelease({...manifest(),...bad},currentVersion,'installer'),{code:'invalid'});
  for (const bad of [{size:0},{size:2**32},{digest:'sha256:no'},{digest:undefined},
    {browser_download_url:'https://example.org/test.exe'}]) {
    const data=manifest();
    Object.assign(data.assets[0],bad);
    assert.throws(()=>selectRelease(data,currentVersion,'installer'),{code:'invalid'});
  }
  assert.equal(selectRelease(manifest(),v,'installer'),null);
  assert.equal(selectRelease(manifest(),'1.0.0','installer'),null);
  assert.equal(await packageKind({packaged:true,platform:'darwin',arch:'arm64'}),'arm64');
  assert.equal(await packageKind({packaged:true,platform:'darwin',arch:'x64'}),'x64');
  assert.equal(await packageKind({packaged:true,platform:'linux',arch:'x64'}),'unsupported');
});

test('development does not poll or run the installer; shared checks do not request main',async t=>{
  const f=await fixture(t,{detect:packageKind,packaged:false});
  await f.client.windowReady();
  assert.equal((await f.command('check')).kind,'development');
  assert.equal(f.checks,0);
  const g=await fixture(t);
  await g.client.windowReady();
  await Promise.all([g.command('check'),g.command('check')]);
  assert.equal(g.checks,1);
  assert.equal(g.downloads,0);
  assert.equal((await g.command('status')).phase,'available');
  g.client.wake();
  assert.equal(g.checks,1);
  assert.equal(await fs.readFile(g.client.marker(currentVersion),'utf8'),currentVersion);
  assert(!JSON.stringify(g.changes).includes('github.com'));
});

test('auto download is opt-in, skip persists across restarts, manual check resurfaces skipped version',async t=>{
  const f=await fixture(t);
  await f.command('check');
  await f.command('skip','0.47.0');
  assert.equal((await f.command('status')).skipped,false);
  assert.equal((await f.command('skip')).skipped,true);
  await f.command('enable-auto');
  await f.client.close();
  f.client=f.make();
  await f.client.initial;
  const hidden=await f.client.check(false);
  assert.equal(hidden.skipped,true);
  assert.equal(hidden.autoDownload,true);
  assert.equal(f.downloads,0);
  await f.command('check');
  await f.client.pendingDownload;
  assert.equal((await f.command('status')).phase,'ready');
  assert.equal(f.installs,0);
  await f.client.close();
  f.client=f.make();
  assert.equal((await f.command('check')).phase,'ready');
  assert.equal(f.downloads,1);
  assert.equal(f.installs,0);
});

test('download once, broadcast progress and verification, bind restart to the checked version',async t=>{
  const f=await fixture(t);
  await f.command('check');
  await f.command('download','0.44.0');
  assert.equal(f.downloads,0);
  await Promise.all([f.command('download'),f.command('download')]);
  await f.client.pendingDownload;
  assert.equal(f.downloads,1);
  assert.deepEqual(f.changes.slice(-3).map(s=>s.phase),['downloading','verifying','ready']);
  assert.equal(f.changes.at(-1).received,bytes.length);
  await f.command('install','0.44.0');
  assert.equal(f.installs,0);
  await Promise.all([f.command('install'),f.command('install')]);
  assert.equal(f.installs,1);
  assert.equal(f.checks,2);
  assert.equal(f.args.sha256,hash);
  assert.equal(f.args.kind,'portable');
  assert.deepEqual(await fs.readFile(f.args.file),bytes);
});

test('cancelling an automatic transfer removes incomplete files and prevents automatic retries',async t=>{
  const f=await fixture(t);
  const started=Promise.withResolvers();
  f.respond=signal=>new Promise((_,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    started.resolve();
  });
  await f.command('enable-auto');
  await f.command('check');
  await started.promise;
  await f.command('cancel');
  await f.client.pendingDownload;
  await f.client.check(false);
  assert.equal(f.downloads,1);
  assert.equal((await f.command('status')).phase,'available');
  assert.deepEqual(await fs.readdir(f.client.directory),[]);
  f.respond=null;
  await f.command('download');
  await f.client.pendingDownload;
  assert.equal((await f.command('status')).phase,'ready');
});

test('reject truncation, wrong hash, oversized responses and redirects to unrelated hosts',async t=>{
  const f=await fixture(t);
  for (const body of [bytes.subarray(1),Buffer.alloc(bytes.length),Buffer.alloc(bytes.length+1)]) {
    f.respond=()=>new Response(body);
    const rejected=await f.start();
    assert.equal(rejected.reason,'integrity');
    assert.deepEqual(await fs.readdir(f.client.directory),[]);
  }
  f.respond=()=>Response.redirect('https://attacker.invalid/');
  assert.equal((await f.start()).reason,'invalid');
  f.respond=null;
  await f.command('retry');
  await f.client.pendingDownload;
  assert.equal((await f.command('status')).phase,'ready');
  const target=selectRelease(manifest(),currentVersion,'installer');
  const urls=[];
  await downloadAsset({target,directory:f.client.directory,signal:new AbortController().signal,progress:()=>{},verifying:()=>{},
    fetchImpl:async(url,init)=>{
      assert.equal(init.redirect,'manual');
      urls.push(url);
      return urls.length===1 ? Response.redirect('https://release-assets.githubusercontent.com/demo') : new Response(bytes);
    }});
  assert.equal(urls.length,2);
});

test('a superseded or modified package cannot start a helper; declining restart disposes preparation',async t=>{
  const f=await fixture(t,{restart:async()=>false});
  await f.start();
  await f.command('install');
  assert.equal((await f.command('status')).phase,'ready');
  assert.equal(f.disposed,1);
  await fs.writeFile(f.args.file,Buffer.alloc(bytes.length));
  assert.equal((await f.command('install')).reason,'integrity');
  await f.start();
  f.release=manifest('0.47.0');
  assert.equal((await f.command('install')).retry,'check');
  assert.equal(f.disposed,1);
  assert.equal(f.installs,0);
});

test('temporary metadata failures do not discard a ready package; explicit checks describe failures',async t=>{
  const f=await fixture(t);
  await f.start();
  f.check=()=>new Response(null,{status:429});
  assert.equal((await f.client.check(false)).phase,'ready');
  assert.equal(f.client.failures,1);
  assert.equal((await f.command('check')).reason,'limited');
  f.check=null;
  assert.equal((await f.command('retry')).phase,'ready');
  assert.equal(f.client.failures,0);
  await assert.rejects(latestRelease(()=>{throw new Error('private diagnostic');},currentVersion,'portable',false,{keys:[]}),{code:'offline'});
});

test('an ambiguous Windows registration offers manual installation and never downloads',async t=>{
  const f=await fixture(t,{detect:async()=>{throw failure('MANUAL_UPDATE');}});
  await f.client.windowReady();
  const blocked=await f.command('check');
  assert.equal(blocked.phase,'unsupported');
  assert.equal(blocked.reason,'manual');
  assert.equal(f.checks,0);
});

test('a redirected package cache cannot clean or install files in another directory',async t=>{
  const f=await fixture(t);
  await f.client.initial;
  const other=path.join(f.userData,'my-downloads');
  await fs.mkdir(other);
  const own=path.join(other,'CogniX-0.43.0-win-x64.zip');
  await fs.writeFile(own,'private');
  await fs.rmdir(f.client.directory);
  await fs.symlink(other,f.client.directory,process.platform==='win32'?'junction':'dir');
  assert.equal((await f.command('check')).reason,'manual');
  assert.equal(await fs.readFile(own,'utf8'),'private');
  assert.equal(f.downloads,0);
});

test('a failed upgrade stays paused even across a second launch with auto-download on',async t=>{
  const f=await fixture(t);
  await f.command('enable-auto');
  await f.client.close();
  await fs.writeFile(path.join(f.client.root,'recovery.json'),JSON.stringify({reason:'install',version:v}));
  f.client=f.make();
  await f.client.windowReady();
  assert.equal((await f.command('status')).reason,'install');
  f.client.wake();
  assert.equal(f.checks,0);
  await f.client.close();
  f.client=f.make();
  await f.client.initial;
  assert.equal((await f.client.check(false)).phase,'available');
  assert.equal(f.downloads,0);
});

test('an action during a background poll waits for the result and cannot target a replacement',async t=>{
  const f=await fixture(t);
  await f.command('check');
  for (const next of [v,'0.47.0']) {
    const slow=Promise.withResolvers();
    f.check=()=>slow.promise;
    const checking=f.client.check(false);
    const command=f.command(next===v?'download':'install');
    await new Promise(resolve=>setImmediate(resolve));
    slow.resolve(Response.json(manifest(next)));
    await checking;
    await command;
    await f.client.pendingDownload;
    assert.equal(f.downloads,1);
    assert.equal(f.installs,0);
  }
  assert.equal((await f.command('status')).version,'0.47.0');
});

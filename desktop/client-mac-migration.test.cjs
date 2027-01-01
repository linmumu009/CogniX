'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {ClientUpdates}=require('./client-updates.cjs');
const {selectRelease,suffixes,macZipSuffixes}=require('./client-release.cjs');
const {releaseAPI,repository}=require('./maintenance.cjs');
const {makeDelta}=require('../scripts/update-delta.cjs');

const sha=buffer=>createHash('sha256').update(buffer).digest('hex');
const current='0.51.0',version='0.52.0';
const image=Buffer.from('old DMG');
const original=Buffer.from('same compressed data '.repeat(1000));
const changed=Buffer.concat([original,Buffer.from('changed')]);
const delta=makeDelta(original,changed);
function asset(v,suffix,data) {
  const name='CogniX-'+v+'-'+suffix;
  return {name,size:data.length,state:'uploaded',digest:'sha256:'+sha(data),
    browser_download_url:repository+'/releases/download/v'+v+'/'+name};
}
function metadata(v,...assets) {
  return {tag_name:'v'+v,assets,draft:false,prerelease:false};
}

for (const kind of ['arm64','x64']) {
  test(kind+' selects only its own ZIP, keeps signed DMG metadata independent, and ignores ambiguous assets',()=>{
    const zip=asset(version,macZipSuffixes[kind],changed);
    const dmg=asset(version,suffixes[kind],image);
    const other=asset(version,macZipSuffixes[kind==='arm64'?'x64':'arm64'],changed);
    const patch=asset(version,suffixes[kind]+'.from-'+current+'.delta',delta);
    const select=(...assets)=>selectRelease(metadata(version,dmg,other,...assets),current,kind);
    assert.equal(select().name,dmg.name);
    assert.equal(select(zip).name,zip.name);
    assert.equal(select(zip,patch).delta,undefined);
    assert.equal(select(zip,zip).name,dmg.name);
    for(const entry of [{size:0},{digest:'sha256:bad'},{state:'new'},
      {browser_download_url:other.browser_download_url},{browser_download_url:zip.browser_download_url+'?test'}])
      assert.equal(select({...zip,...entry}).name,dmg.name);
    for(const win of ['portable','installer']) {
      const exe=asset(version,suffixes[win],changed);
      assert.equal(selectRelease(metadata(version,zip,dmg,other,exe),current,win).name,exe.name);
    }
  });
}

async function setup(t,{kind='arm64',receipt=true,oldImage=image,zip}={}) {
  const userData=await fs.mkdtemp(path.join(os.tmpdir(),'CogniX-cache-'));
  const root=path.join(userData,'client-updates');
  const directory=path.join(userData,'自定义缓存');
  await fs.mkdir(root);
  await fs.mkdir(directory);
  const oldDMG=asset(current,suffixes[kind],image);
  const oldZip=asset(current,macZipSuffixes[kind],original);
  const full=asset(version,macZipSuffixes[kind],changed);
  const patch=asset(version,macZipSuffixes[kind]+'.from-'+current+'.delta',delta);
  const f={userData,directory,kind,requests:[],events:[],calls:0,full,patch,oldDMG,oldZip,
    release:metadata(version,asset(version,suffixes[kind],image),full,patch),
    file:entry=>path.join(directory,entry.name)};
  if (oldImage) await fs.writeFile(f.file(oldDMG),oldImage);
  if (zip) await fs.writeFile(f.file(oldZip),zip);
  if (receipt) await fs.writeFile(path.join(root,'settings.json'),JSON.stringify({
    lastTransfer:{sha256:sha(image),transferMode:'full',downloadedBytes:image.length,resumedBytes:0}
  }));
  f.open=(v=current)=>new ClientUpdates({currentVersion:v,userData,updateKeys:[],packageDirectory:directory,packaged:true,
    arch:kind,platform:'darwin',notify:state=>f.events.push(state),
    validateCache:async()=>{if(f.changed)throw Object.assign(Error('changed'),{code:'manual'});},
    fetchImpl:async(url,init)=>{
      assert.equal(init.credentials,'omit');
      if (url===releaseAPI) return Response.json(f.release);
      if (url===releaseAPI.replace(/latest$/,'tags/v'+current)) {
        f.requests.push('metadata');
        return Response.json(f.oldRelease || metadata(current,oldDMG));
      }
      if (url===patch.browser_download_url) {
        f.requests.push('delta');
        return new Response(delta);
      }
      assert.equal(url,full.browser_download_url);
      f.requests.push('full');
      return new Response(changed);
    },
    migrateMacBase:async opts=>{
      f.calls++;
      assert.equal(opts.dmg,f.file(oldDMG));
      assert.equal(opts.arch,kind);
      assert.equal(opts.version,current);
      assert.equal(opts.dmgSha256,sha(image));
      if (f.convert) return f.convert(opts);
      await fs.writeFile(opts.output,original,{flag:'wx'});
    },
    prepare:async options=>{
      f.installed=options;
      return {dispose:assert.fail};
    },restart:async()=>true});
  f.client=f.open();
  f.download=async()=>{
    await f.client.command('check');
    await f.client.command('download',version);
    await f.client.pendingDownload;
    return f.client.snapshot();
  };
  t.after(async()=>{await f.client.close();await fs.rm(userData,{recursive:true,force:true});});
  return f;
}

for(const kind of ['arm64','x64']) {
  test(kind+' upgrades a DMG-only cache, retains validated ZIP across restart and rotates both old bases',async t=>{
    const f=await setup(t,{kind,receipt:kind==='arm64'});
    const snapshot=await f.download();
    assert.equal(snapshot.phase,'ready');
    assert.equal(snapshot.downloadedBytes,delta.length);
    assert.equal(f.calls,1);
    assert.deepEqual(f.requests,kind==='arm64'?['delta']:['delta','metadata']);
    assert.deepEqual(await fs.readFile(f.file(f.oldZip)),original);
    assert.deepEqual(await fs.readFile(f.file(f.full)),changed);
    assert.equal(f.events.filter(s=>s.phase==='migrating').length,1);
    assert(!JSON.stringify(f.events).includes('github.com'));
    await f.client.close();
    f.client=f.open();
    assert.equal((await f.client.command('check')).phase,'ready');
    await f.client.command('install',version);
    assert.equal(f.installed.file,f.file(f.full));
    assert.equal(f.installed.arch,kind);
    await f.client.close();
    f.client=f.open(version);
    await f.client.initial;
    assert.deepEqual(await fs.readdir(f.directory),[f.full.name]);
  });
}

test('the old ZIP takes precedence, and a broken ZIP can be repaired from the image',async t=>{
  for(const zip of [original,Buffer.from('bad')]) {
    const f=await setup(t,{zip});
    assert.equal((await f.download()).transferMode,'delta');
    assert.equal(f.calls,zip===original?0:1);
    assert.deepEqual(f.requests,['delta']);
    assert.deepEqual(await fs.readFile(f.file(f.oldZip)),original);
  }
});

test('no matching base skips the patch, while a mismatched conversion falls back once and leaves no untrusted ZIP',async t=>{
  const empty=await setup(t,{oldImage:null});
  assert.equal((await empty.download()).transferMode,'full');
  assert.deepEqual(empty.requests,['full']);
  for(const receipt of [false,true]) {
    const f=await setup(t,{receipt});
    f.oldRelease=metadata(version,f.oldDMG);
    f.convert=async({output})=>fs.writeFile(output,Buffer.alloc(original.length));
    const ready=await f.download();
    assert.equal(ready.transferMode,'fallback');
    assert.equal(ready.downloadedBytes,changed.length+delta.length);
    assert.equal(f.calls,receipt?1:0);
    assert.deepEqual(f.requests,receipt?['delta','full']:['delta','metadata','full']);
    assert.deepEqual((await fs.readdir(f.directory)).sort(),[f.oldDMG.name,f.full.name].sort());
  }
});

test('cancellation keeps a checked delta for retry and never commits an unfinished conversion',async t=>{
  const f=await setup(t);
  f.convert=async({output})=>{
    await fs.writeFile(output,original);
    await f.client.command('cancel',version);
  };
  assert.equal((await f.download()).phase,'available');
  assert.deepEqual(f.requests,['delta']);
  await assert.rejects(fs.stat(f.file(f.oldZip)),{code:'ENOENT'});
  f.convert=null;
  const ready=await f.download();
  assert.equal(ready.phase,'ready');
  assert.equal(ready.resumedBytes,delta.length);
  assert.equal(ready.downloadedBytes,0);
  assert.deepEqual(f.requests,['delta']);
});

test('storage change and disk errors during conversion do not trigger a full download',async t=>{
  for(const code of ['manual','ENOSPC']) {
    const f=await setup(t);
    f.convert=async({validateCache})=>{
      if (code==='manual') f.changed=true;
      await validateCache();
      throw Object.assign(Error('no room'),{code});
    };
    const state=await f.download();
    assert.equal(state.reason,code==='manual'?'manual':'disk');
    assert.deepEqual(f.requests,['delta']);
    f.changed=false;
  }
});

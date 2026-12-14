'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {officialRelease,catalogUrl,contract,assetUrl} = require('./harness-publishers.cjs');
const pins = require('./harness-releases.json');
const current = version => ({version,available:true,source:'已安装到 CogniX'});
const fresh = {version:'',source:'',available:false};

function codex(latest,pin,modify = doc => doc) {
  const reads = [];
  return {reads,get:async url => {
    reads.push(url);
    if (url === catalogUrl) return {codex:pin};
    if (url.endsWith('/latest')) return {name:'@openai/codex',version:latest};
    const v = url.split('/').at(-1).replace(/-win32-x64$/,'');
    const source = pin.version===v ? pin : pins.codex;
    return modify({name:'@openai/codex',version:v+'-win32-x64',
      dist:{tarball:assetUrl('codex',v),integrity:'sha512-'+Buffer.from(source.digest,'hex').toString('base64')}});
  }};
}

test('official updates follow the selected channel even without a compatibility entry',async () => {
  const source = codex('0.177.0',pins.codex);
  for (const row of [current('0.117.0'),current('0.173.0'),current('0.178.0-alpha.1'),current(''),fresh]) {
    const {info}=await officialRelease('codex',row,source.get);
    assert.deepEqual([info.state,info.latestVersion,info.targetVersion],['unverified','0.177.0','0.177.0']);
    assert.match(info.token,/^[0-9a-f]{64}$/);
  }
  const get=url=>{if (url===catalogUrl) throw Error('offline');return source.get(url);};
  assert.equal((await officialRelease('codex',fresh,get)).info.targetVersion,'0.177.0');
  assert.equal((await officialRelease('codex',current('0.177.0'),get)).info.state,'current');
});

test('an independent compatibility catalog can mark a new stable release only for this adapter and publisher',async () => {
  const version = '0.174.0', next = {...pins.codex,version,url:assetUrl('codex',version),digest:'ef'.repeat(64)};
  const source = codex(version,next);
  const checked = (await officialRelease('codex',current(pins.codex.version),source.get)).info;
  assert.deepEqual([checked.state,checked.targetVersion],['available',version]);
  assert.ok(source.reads.some(url => url.endsWith('/'+version+'-win32-x64')));
  assert.equal((await officialRelease('codex',current('0.117.0'),codex(version,{...next,adapterContract:'windows-x64-v2'}).get)).info.state,'unverified');
  assert.equal((await officialRelease('codex',fresh,codex('0.173.0',next).get)).info.targetVersion,'0.173.0');
  for (const transform of [doc => ({...doc,version}),doc => ({...doc,dist:{...doc.dist,integrity:'wrong'}}),
    doc => ({...doc,dist:{...doc.dist,tarball:'https://example.com/file'}})]) {
    await assert.rejects(officialRelease('codex',fresh,codex(version,next,transform).get),/发行记录/);
  }
  await assert.rejects(officialRelease('codex',fresh,codex(version,{...next,url:'https://other.example/cli'}).get),/发行记录/);
  await assert.rejects(officialRelease('codex',fresh,async () => {throw Error('offline');}),/offline/);
  await assert.rejects(officialRelease('__proto__',fresh,source.get),/未知/);
});

test('GitHub assets must match the CLI package, stable tag, exact publisher URL and digest',async () => {
  for (const [id,repo,name] of [['gemini','google-gemini/gemini-cli','@google/gemini-cli'],['qwen','QwenLM/qwen-code','@qwen-code/qwen-code'],
    ['antigravity','google-antigravity/antigravity-cli'],['zcode','zai-org/ZCode']]) {
    const pin = pins[id], releaseVersion = pin.releaseVersion || pin.version;
    const tag = (id === 'antigravity'?'':'v')+releaseVersion;
    const data = {tag_name:tag,draft:false,prerelease:false,assets:[{state:'uploaded',browser_download_url:pin.url,digest:'sha256:'+pin.digest}]};
    const records = {[catalogUrl]:{[id]:pin},['https://api.github.com/repos/'+repo+'/releases/tags/'+tag]:data};
    if (name) records['https://registry.npmjs.org/'+name+'/latest'] = {name,version:pin.version};
    else records['https://api.github.com/repos/'+repo+'/releases/latest'] = data;
    if (id==='zcode') records['https://raw.githubusercontent.com/zai-org/ZCode/'+tag+'/apps/zcode-cli/package.json'] = {name:'zcode-cli',version:pin.version};
    const get = url => {assert.ok(records[url],url);return records[url];};
    const {info} = await officialRelease(id,fresh,get);
    assert.deepEqual([info.releaseVersion,info.latestVersion,info.targetVersion],[releaseVersion,pin.version,pin.version]);
    data.prerelease = true;
    await assert.rejects(officialRelease(id,fresh,get),/发行记录/);
    data.prerelease = false;
    data.assets.push(data.assets[0]);
    await assert.rejects(officialRelease(id,fresh,get),/发行记录/);
  }
});

test('StepFun versions and Windows x64 checksums come from its own versioned and latest manifests',async () => {
  const pin = pins.stepcode, version='0.1.9', newer = {adapterContract:contract,version,url:assetUrl('stepcode',version),algorithm:'SHA256',digest:'ab'.repeat(32)};
  const latest = {version,packages:{'windows-x64':newer.url},checksums:{'windows-x64':newer.digest}};
  const get = url => url===catalogUrl ? {stepcode:newer} : latest;
  assert.equal((await officialRelease('stepcode',current(pin.version),get)).info.targetVersion,version);
  latest.checksums['windows-x64'] = 'wrong';
  await assert.rejects(officialRelease('stepcode',current(pin.version),get),/发行记录/);
});

for (const target of ['windows-x64','darwin-arm64','darwin-x64']) {
  test(target+' discovers both Qwen lines independently, keeps a newer preview selectable and rejects unrelated artifacts',async()=>{
    const stable='0.30.0', version='1.0.0-preview.10';
    const records={
      [catalogUrl]:pins,
      'https://registry.npmjs.org/@qwen-code/qwen-code/latest':{name:'@qwen-code/qwen-code',version:stable},
      'https://api.github.com/repos/QwenLM/qwen-code/git/matching-refs/tags/v1.':
        [version,'1.0.0-preview.2','1.0.0-nightly.55','1.0.0-preview.11/evil'].map(v=>({ref:'refs/tags/v'+v})),
    };
    for (const v of [stable,version]) {
      records['https://api.github.com/repos/QwenLM/qwen-code/releases/tags/v'+v]={
        draft:false,prerelease:v===version,tag_name:'v'+v,
        assets:[{browser_download_url:assetUrl('qwen',v,target),digest:'sha256:'+'aa'.repeat(32),state:'uploaded'}],
      };
    }
    const get=url=>{assert.ok(records[url],url);return records[url];};
    const result=await officialRelease('qwen',fresh,get,target,'preview');
    assert.equal(result.info.targetVersion,version);
    assert.ok(result.asset.url.endsWith('/qwen-'+target+(target==='windows-x64'?'.zip':'.tar.gz')));
    const back=await officialRelease('qwen',current(version),get,target,'stable');
    assert.equal(back.info.targetVersion,stable);
    assert.notEqual(back.info.token,result.info.token);
    const release=records['https://api.github.com/repos/QwenLM/qwen-code/releases/tags/v'+version];
    release.assets[0].browser_download_url='https://example.org/file';
    await assert.rejects(officialRelease('qwen',fresh,get,target,'preview'),/发行记录/);
  });
}

test('preview lookups use official npm tags and reject tags from unrelated channels',async()=>{
  for (const [id,tag,name] of [['codex','alpha','@openai/codex'],['gemini','preview','@google/gemini-cli']]) {
    const version='0.175.0-'+tag+'.4',url=assetUrl(id,version);
    const get=address=>{
      if (address.endsWith('/'+tag)) return {name,version};
      if (id==='codex') return {name,version:version+'-win32-x64',dist:{tarball:url,integrity:'sha512-'+Buffer.alloc(64).toString('base64')}};
      return {tag_name:'v'+version,prerelease:true,draft:false,assets:[{state:'uploaded',browser_download_url:url,digest:'sha256:'+'cd'.repeat(32)}]};
    };
    assert.equal((await officialRelease(id,fresh,get,'windows-x64','preview')).info.targetVersion,version);
    await assert.rejects(officialRelease(id,fresh,()=>({name,version:'0.174.0'}),'windows-x64','preview'),/发行记录/);
  }
});
test('no preview never silently selects a stable release, and new vendor previews can appear independently',async()=>{
  for (const id of ['antigravity','zcode','stepcode']) {
    const version='2.0.0-beta.3',target='darwin-arm64',url=assetUrl(id,version,target);
    const release={tag_name:(id==='antigravity'?'':'v')+version,draft:false,prerelease:true,
      assets:[{state:'uploaded',browser_download_url:url,digest:'sha256:'+'fe'.repeat(32)}]};
    const empty=await officialRelease(id,fresh,()=>[],target,'preview');
    assert.equal(empty.info.state,'unavailable');
    assert.equal(empty.asset,undefined);
    const get=address=>{
      if (address.includes('per_page')) return [release];
      if (address.endsWith('/package.json')) return {name:'zcode-cli',version:'0.91.0'};
      if (address.endsWith('/manifest.json')) return {version,checksums:{[target]:'da'.repeat(32)},packages:{[target]:url}};
      return release;
    };
    const result=await officialRelease(id,fresh,get,target,'preview');
    assert.equal(result.asset.releaseVersion,version);
    assert.equal(result.info.targetVersion,id==='zcode'?'0.91.0':version);
    await assert.rejects(officialRelease(id,fresh,get,target,'nightly'),/发行渠道/);
  }
});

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

test('separates the newest upstream CLI from the compatible release, installed version and unknown local state',async () => {
  const source = codex('0.177.0',pins.codex);
  let result = (await officialRelease('codex',current('0.117.0'),source.get)).info;
  assert.deepEqual([result.state,result.latestVersion,result.targetVersion],['unverified','0.177.0','0.173.0']);
  for (const [row,state] of [[current('0.173.0'),'unverified'],[current('0.177.0'),'unverified'],
    [current('0.180.0'),'newer'],[current(''),'unknown']]) {
    result = (await officialRelease('codex',row,source.get)).info;
    assert.deepEqual([result.state,result.targetVersion],[state,'']);
  }
  const same = codex(pins.codex.version,pins.codex);
  assert.equal((await officialRelease('codex',current('0.173.0'),same.get)).info.state,'current');
  assert.equal((await officialRelease('codex',{...current('0.173.0'),available:false},same.get)).info.state,'unknown');
  assert.equal((await officialRelease('codex',fresh,same.get)).info.targetVersion,'0.173.0');
});

test('an independent compatibility catalog can authorize a new stable release only for this adapter and publisher',async () => {
  const version = '0.174.0', next = {...pins.codex,version,url:assetUrl('codex',version),digest:'ef'.repeat(64)};
  const source = codex(version,next);
  const checked = (await officialRelease('codex',current(pins.codex.version),source.get)).info;
  assert.deepEqual([checked.state,checked.targetVersion],['available',version]);
  assert.ok(source.reads.some(url => url.endsWith('/'+version+'-win32-x64')));
  assert.equal((await officialRelease('codex',current('0.117.0'),codex(version,{...next,adapterContract:'windows-x64-v2'}).get)).info.targetVersion,pins.codex.version);
  assert.equal((await officialRelease('codex',fresh,codex('0.173.0',next).get)).info.targetVersion,'');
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

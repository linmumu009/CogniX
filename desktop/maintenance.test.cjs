'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {ClientMaintenance} = require('./maintenance.cjs');

const repo = 'https://github.com/linmumu009/CogniX';
const source = version => Response.json({name:'cognix',version});
function release(version,asset = true) {
  const name='CogniX-'+version+'-win-x64-partial.zip';
  return {tag_name:'v'+version,draft:false,prerelease:false,assets:asset ? [{
    state:'uploaded',size:123,name,browser_download_url:repo+'/releases/download/v'+version+'/'+name,
  }] : []};
}
const service = options => new ClientMaintenance({version:'0.9.0',packaged:true,platform:'win32',arch:'x64',bridgePresent:()=>true,
  harnesses:async()=>[],providers:async()=>[],accounts:async()=>({accounts:[]}),...options});

test('distinguishes source on main from a versioned, packaged, same-repository Windows release',async () => {
  let current = release('0.10.0');
  const urls=[];
  const svc=service({fetchImpl:async (url,options) => {
    urls.push(url);assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');
    assert.ok(!Object.hasOwn(options.headers,'Authorization'));
    return url.startsWith('https://api.github.com/') ? Response.json(current) : source('0.11.0');
  }});
  const [a,b]=await Promise.all([svc.check(),svc.check()]);
  assert.deepEqual(a,b);assert.equal(urls.length,2);
  assert.deepEqual(a,{release:{state:'newer',version:'0.10.0'},source:{state:'newer',version:'0.11.0'}});
  current=release('0.10.0',false);
  assert.equal((await svc.check()).release.state,'source-only');
  current=release('0.10.0');current.assets[0].browser_download_url='https://example.org/arbitrary.zip';
  assert.equal((await svc.check()).release.state,'source-only');
  current=release('0.10.0');
  current.assets[0].name='CogniX-0.10.0-win-x64-2-setup.exe';
  current.assets[0].browser_download_url=repo+'/releases/download/v0.10.0/'+current.assets[0].name;
  assert.deepEqual((await svc.check()).release,{state:'newer',version:'0.10.0'});
  current.assets[0].browser_download_url='https://example.org/'+current.assets[0].name;
  assert.equal((await svc.check()).release.state,'source-only');
  current=release('0.8.0');
  assert.equal((await svc.check()).release.state,'older');
  current=release('0.9.0');
  assert.equal((await svc.check()).release.state,'current');
  current.prerelease=true;
  assert.equal((await svc.check()).release.state,'invalid');
});

test('macOS ignores the Windows and other Mac architecture assets',async () => {
  let current = release('0.10.0');
  const svc = service({platform:'darwin',arch:'arm64',
    fetchImpl:async url=>url.startsWith('https://api.github.com/') ? Response.json(current) : source('0.10.0')});
  assert.equal((await svc.check()).release.state,'source-only');
  current = release('0.10.0');
  const asset = current.assets[0];
  asset.name = 'CogniX-0.10.0-macos-x64.dmg';
  asset.browser_download_url=repo+'/releases/download/v0.10.0/'+asset.name;
  assert.equal((await svc.check()).release.state,'source-only');
  asset.name = 'CogniX-0.10.0-macos-arm64.dmg';
  asset.browser_download_url=repo+'/releases/download/v0.10.0/'+asset.name;
  assert.equal((await svc.check()).release.state,'newer');
});

test('separates offline, rate-limited, unpublished, incompatible and recovered update checks',async () => {
  let mode='offline';
  const svc=service({fetchImpl:async url=>{
    if (mode==='offline') throw new Error('sensitive network detail');
    if (url.endsWith('package.json')) return source(mode==='invalid' ? 'token' : '0.9.0');
    if (url.endsWith('.atom')) return new Response(mode==='empty' ?
      '<feed xmlns="http://www.w3.org/2005/Atom"><link href="'+repo+'/releases"/></feed>' :
      '<feed xmlns="http://www.w3.org/2005/Atom"><entry/></feed>');
    return mode==='invalid' ? Response.json({message:'bad data'}) :
      new Response('',{status:403,headers:{'x-ratelimit-remaining':'0'}});
  }});
  assert.deepEqual(await svc.check(),{release:{state:'offline'},source:{state:'offline'}});
  mode='limited';assert.deepEqual((await svc.check()).release,{state:'limited',status:403});
  mode='empty';assert.deepEqual(await svc.check(),{release:{state:'empty'},source:{state:'current',version:'0.9.0'}});
  mode='invalid';assert.deepEqual(await svc.check(),{release:{state:'invalid'},source:{state:'invalid'}});
});

test('diagnostics retain only allowlisted metadata and outcomes from real operations',async () => {
  const secret='PRIVATE_SECRET';const path='C:/Users/private/secret.txt';
  const svc=service({harnesses:async()=>[
    {id:'codex',version:'0.117.0',available:true,detail:path,imageModels:{[secret]:true}},
    {id:'gemini',version:secret,available:false,detail:'未找到 gemini '+path}],
  providers:async()=>[{id:'private-provider',protocol:'openai-chat',baseUrl:path,models:[{id:secret}]}],
  accounts:async()=>({accounts:[{email:'private@example.org',connected:true,secret}]})});
  assert.equal(await svc.track('model',{harness:'codex',providerId:'private-provider'},async()=>42),42);
  const err=new Error('HTTP 401 '+secret+' '+path);
  await assert.rejects(svc.track('catalog',{protocol:'openai-chat',providerId:secret},async()=>{throw err;}),e=>e===err);
  svc.note('turn',{harness:'codex',providerId:'chatgpt:'+secret},new Error('ETIMEDOUT '+secret));
  const report=await svc.report();
  assert.deepEqual(report.recent.map(e=>e.result),['timeout','auth','ok']);
  assert.equal(report.harnesses[1].result,'missing-cli');
  assert.equal(report.connections[0].models,1);
  assert.deepEqual(report.accounts,{registered:1,connected:1});
  for (const raw of [secret,path,'private-provider','@example','ETIMEDOUT','HTTP 401']) assert.ok(!JSON.stringify(report).includes(raw));
  for (let n=0;n<18;n++) svc.note('turn',{},null);
  assert.equal((await svc.report()).recent.length,12);
});

test('one unreadable catalog still yields the remaining independent local checks',async () => {
  const fail=async()=>{throw new Error('private malformed path');};
  const svc=service({harnesses:fail,providers:fail,bridgePresent:()=>false});
  const report=await svc.report();
  assert.equal(report.desktop.bridge,false);assert.equal(report.connections,null);
  assert.equal(report.accounts.connected,0);assert.ok(report.harnesses.every(item=>item.result==='probe'));
  assert.ok(!JSON.stringify(report).includes('private'));
});

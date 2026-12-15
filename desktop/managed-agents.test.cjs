'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {pinnedAsset,officialRelease}=require('./harness-publishers.cjs');
const {approvalFor}=require('./approval-modes.cjs');
const {describeUpdate,releases}=require('./harness-updates.cjs');
const {providerEnvironment}=require('./provider-runtime.cjs');
const {imageDelivery}=require('../renderer/conversation.js');

for (const target of ['windows-x64','darwin-arm64','darwin-x64']) {
  test(target+' verifies the official dsh runtime wheel and does not substitute preview for stable',async()=>{
    const asset=pinnedAsset('deepseek',false,target);
    const filename=asset.url.split('/').at(-1);
    const file={filename,packagetype:'bdist_wheel',yanked:false,url:asset.url,digests:{sha256:asset.digest}};
    const doc={info:{name:'deepseek-harness-runtime-bin'},releases:{'0.2.3a3':[file]}};
    const get=async url=>{
      assert.equal(url,'https://pypi.org/pypi/deepseek-harness-runtime-bin/json');
      return doc;
    };
    const check=channel=>officialRelease('deepseek',{},get,target,channel);
    assert.equal((await check('stable')).info.state,'unavailable');
    const release=await check('preview');
    assert.equal(release.info.state,'available');
    assert.equal(release.asset.url,asset.url);
    assert.equal(release.info.targetVersion,'0.2.3-alpha.3');
    file.yanked=true;
    assert.equal((await check('preview')).info.state,'unavailable');
    file.yanked=false;
    file.url=asset.url.replace('files.pythonhosted.org','example.org');
    await assert.rejects(check('preview'),/官方发行/);
    file.url=asset.url;
    file.digests.sha256='00'.repeat(32);
    await assert.rejects(check('preview'),/官方发行/);
  });

  test(target+' resolves Claude stable and latest from the versioned Anthropic manifest',async()=>{
    const pin=pinnedAsset('claude',false,target);
    const platform=target==='windows-x64'?'win32-x64':target;
    const root='https://downloads.claude.ai/claude-code-releases/';
    const file={binary:pin.url.split('/').at(-1),checksum:pin.digest};
    const get=async url=>{
      if (url===root+'stable') return pin.version;
      if (url===root+'latest') return '2.1.347';
      const version=url.split('/').at(-2);
      assert.equal(url,root+version+'/manifest.json');
      return {version,platforms:{[platform]:file}};
    };
    const check=channel=>officialRelease('claude',{},get,target,channel);
    const stable=await check('stable');
    assert.equal(stable.asset.url,pin.url);
    assert.equal(stable.info.state,'available');
    const latest=await check('preview');
    assert.equal(latest.info.state,'unverified');
    assert.equal(latest.info.targetVersion,'2.1.347');
    assert.notEqual(stable.info.token,latest.info.token);
    file.checksum='00'.repeat(32);
    await assert.rejects(check('stable'),/官方发行/);
    file.binary='unexpected';
    await assert.rejects(check('preview'),/官方发行/);
  });
}

test('managed profiles, approval modes and inputs are scoped to the chosen CLI',async t=>{
  const providerDirectory=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-routing-'));
  t.after(()=>fs.rm(providerDirectory,{recursive:true,force:true,maxRetries:3}));
  const paths={providerDirectory,env:{}};
  const input={id:'test',protocol:'anthropic-messages',baseUrl:'https://api.deepseek.com/anthropic/v1',apiKey:'test-secret'};
  const route=(id,model)=>providerEnvironment(paths,id,model,input);
  const ds=route('deepseek','deepseek-v4-flash');
  const claude=route('claude','deepseek-v4-flash');
  assert.notEqual(ds.COGNIX_PROVIDER_PROFILE,claude.COGNIX_PROVIDER_PROFILE);
  assert.notEqual(ds.COGNIX_PROVIDER_PROFILE,route('deepseek','deepseek-v4-pro').COGNIX_PROVIDER_PROFILE);
  assert.equal(ds.COGNIX_PROVIDER_BASE_URL,'https://api.deepseek.com/anthropic');
  const yaml=await fs.readFile(path.join(ds.COGNIX_PROVIDER_PROFILE,'cognix.yml'),'utf8');
  assert.ok(!yaml.includes(input.apiKey) && yaml.includes('deepseek-v4-flash') && yaml.includes('workspace-write'));
  for (const id of ['deepseek','claude']) {
    assert.equal(releases[id].offlineBundle,false);
    assert.equal(releases[id].openSource,id==='deepseek');
    assert.equal((await describeUpdate({id,available:false})).channel,id==='claude'?'stable':'preview');
    assert.deepEqual(approvalFor(id,'9.0.0').modes.text,['ask']);
    assert.deepEqual(approvalFor(id,releases[id].version).modes.text,id==='claude'?['ask','auto-edit','plan']:['ask']);
    assert.equal(imageDelivery(id,true,[{kind:'image'}]).allowed,id==='claude');
    assert.throws(()=>providerEnvironment(paths,id,'model',{...input,protocol:'openai-chat'}),/协议/);
  }
});

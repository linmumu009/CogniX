'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createHash}=require('node:crypto');
const {catalogUrl,pinnedAsset,officialRelease}=require('./harness-publishers.cjs');
const pins=require('./harness-releases.json');
const {transact,download}=require('./harness-macos.cjs');

async function temp(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-darwin-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}

for (const arch of ['arm64','x64']) {
  const target='darwin-'+arch;
  test(target+' resolves npm, GitHub and StepFun assets and checks the architecture on each update',async ()=>{
    const fresh={available:false};
    assert.equal(pinnedAsset('codex',true,target).version,'0.117.0');
    for (const id of ['codex','gemini','qwen','stepcode','antigravity','zcode']) {
      const asset=pinnedAsset(id,false,target);
      if (id!=='gemini') {
        assert.ok(asset.url.includes(arch));
        assert.notEqual(asset.digest,pins[id].digest);
      }
      const {url,version,releaseVersion,digest}=asset;
      const tag=(id==='antigravity'?'':'v')+releaseVersion;
      const github={tag_name:tag,draft:false,prerelease:false,assets:[{browser_download_url:url,state:'uploaded',digest:'sha256:'+digest}]};
      const get=async address=>{
        if (address===catalogUrl) return pins;
        if (id==='stepcode') return {version,packages:{[target]:url},checksums:{[target]:digest}};
        if (address.includes('registry.npmjs.org')) {
          if (address.endsWith('/latest')) return {name:{codex:'@openai/codex',qwen:'@qwen-code/qwen-code',gemini:'@google/gemini-cli'}[id],version};
          assert.ok(address.endsWith(version+'-'+target));
          return {name:'@openai/codex',version:version+'-'+target,dist:{tarball:url,integrity:'sha512-'+Buffer.from(digest,'hex').toString('base64')}};
        }
        if (address.endsWith('package.json')) return {name:'zcode-cli',version};
        return github;
      };
      assert.equal((await officialRelease(id,fresh,get,target)).info.targetVersion,version);
      const wrong=async address=>{
        const doc=await get(address);
        if (address===catalogUrl) return doc;
        if (doc.dist) doc.dist.integrity='sha512-'+Buffer.alloc(64).toString('base64');
        if (doc.assets) doc.assets[0].digest='sha256:'+'00'.repeat(32);
        if (doc.checksums) doc.checksums[target]='00'.repeat(32);
        return doc;
      };
      await assert.rejects(officialRelease(id,fresh,wrong,target),/发行记录/);
    }
  });
}

test('Mac catalog upgrades can be published independently of the Windows pin and of desktop builds',async ()=>{
  const version='0.1.9',target='darwin-arm64',digest='ab'.repeat(32);
  const future={stepcode:{macos:{version,adapterContract:'darwin-v1',arm64:digest}}};
  const get=url=>url===catalogUrl?future:{version,packages:{[target]:'https://static-openapi.stepfun.com/stepcode/0.1.9/step-0.1.9-darwin-arm64.tar.gz'},checksums:{[target]:digest}};
  const result=await officialRelease('stepcode',{available:true,version:'0.1.8'},get,target);
  assert.equal(result.info.targetVersion,version);
  assert.equal(result.asset.digest,digest);
  await assert.rejects(officialRelease('stepcode',{available:true,version:'0.1.8'},get,'darwin-x64'),/发行记录/);
});

test('Mac downloads verify the bytes before extraction and reject truncation or changed content',async t=>{
  const root=await temp(t);
  const asset={algorithm:'SHA256',digest:createHash('sha256').update('abc').digest('hex')};
  const phases=[];
  let total=3;
  t.mock.method(globalThis,'fetch',async ()=>new Response('abc',{headers:{'content-length':String(total)}}));
  await download(asset,path.join(root,'good'),row=>phases.push(row.phase));
  assert.equal(phases.at(-1),'verifying');
  total=4;
  await assert.rejects(download(asset,path.join(root,'short'),()=>{}),/校验失败/);
  total=3;
  await assert.rejects(download({...asset,digest:'bad'},path.join(root,'wrong'),()=>{}),/校验失败/);
});

test('Mac upgrades verify both slots, preserve rollback during repairs, and recover interrupted updates',async t=>{
  const root=await temp(t), active=path.join(root,'codex'), backup=path.join(root,'.previous-codex');
  const contents=dir=>fs.readFile(path.join(dir,'test-version'),'utf8');
  const apply=(version,action='install',fail=false)=>transact(root,'codex',action,{version,algorithm:'SHA512'},null,()=>{},
    dir=>fs.writeFile(path.join(dir,'test-version'),version),async(dir,expected)=>{
      assert.equal(await contents(dir),expected);
      if (fail && dir===active) throw Error('live check failed');
    });
  await apply('1.0.0');
  await apply('1.1.0','official-update');
  await apply('1.1.0');
  assert.equal(await contents(backup),'1.0.0');
  await assert.rejects(apply('1.2.0','official-update',true),/live check/);
  assert.equal(await contents(active),'1.1.0');
  assert.equal(await contents(backup),'1.0.0');
  await assert.rejects(apply('1.0.0','official-update'),/版本已变化/);
  await apply('','rollback');
  assert.equal(await contents(active),'1.0.0');
  await fs.rename(active,backup);
  await fs.mkdir(active);
  await fs.writeFile(path.join(active,'.cognix-pending'),'');
  await apply('','rollback');
  assert.equal(await contents(active),'1.0.0');
  assert.deepEqual(await fs.readdir(root),['codex']);
});

test('Mac switches from preview to a lower stable version only when the active slot still matches',async t=>{
  const root=await temp(t);
  const change=(version,channel,expectedActive)=>transact(root,'qwen','official-update',
    {version,releaseVersion:version,algorithm:'SHA256',channel,expectedActive},null,()=>{},
    dir=>fs.writeFile(path.join(dir,'test-version'),version),async(dir,expected)=>{
      assert.equal(await fs.readFile(path.join(dir,'test-version'),'utf8'),expected);
    });
  const v='1.0.0-preview.2';
  await change(v,'preview','');
  await assert.rejects(change('0.30.0','stable','0.28.6'),/版本已变化/);
  await change('0.30.0','stable',v);
  const metadata=async name=>JSON.parse(await fs.readFile(path.join(root,name,'distribution.json'),'utf8'));
  assert.equal((await metadata('qwen')).channel,'stable');
  assert.equal((await metadata('.previous-qwen')).version,v);
});

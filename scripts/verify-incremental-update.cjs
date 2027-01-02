'use strict';

// Test the actual downloader against a measured loopback release. Use a
// disposable profile and the released artifacts, never an installed app.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {createReadStream}=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {once}=require('node:events');
const {generateDelta}=require('./update-delta.cjs');
const {ClientUpdates}=require('../desktop/client-updates.cjs');
const {selectRelease,downloadAsset,verifyFile,suffixes,macZipSuffixes}=require('../desktop/client-release.cjs');
const {repository,releaseAPI,version}=require('../desktop/maintenance.cjs');

async function verifyIncremental({base,candidate,kind,previous,current,directory,legacyBase,legacyAssets=[]}) {
  const result=await generateDelta({base,candidate,kind,previous,current,directory});
  if (!result) {
    console.log('No advantage over the full package',kind);
    return null;
  }
  const {patch,delta}=result;
  const origin=repository+'/releases/download/v'+current+'/';
  const asset=(file,meta)=>({name:path.basename(file),state:'uploaded',digest:'sha256:'+meta.sha256,
    size:meta.size,browser_download_url:origin+path.basename(file)});
  const release={tag_name:'v'+current,prerelease:false,draft:false,
    assets:[...legacyAssets,asset(candidate,result),asset(patch,delta)]};
  await verifyTransfer({base,candidate,kind,previous,current,result,release});
  if (legacyBase) {
    assert.equal(path.basename(legacyBase.file),'CogniX-'+previous+'-'+suffixes[kind]);
    assert.equal(path.basename(candidate),'CogniX-'+current+'-'+macZipSuffixes[kind]);
    // Also exercise the production migration from the original cached DMG.
    // This second client sees no precomputed ZIP in its cache.
    await verifyTransfer({base:legacyBase.file,candidate,kind,previous,current,result,release,
      previousDigest:legacyBase.sha256});
  }
  return result;
}

async function verifyTransfer({base,candidate,kind,previous,current,result,release,previousDigest}) {
  const {patch,delta}=result;
  const patchUrl=release.assets.find(item=>item.name===path.basename(patch)).browser_download_url;
  let requests=0,bytes=0,cancel;
  const server=http.createServer((req,res)=>{
    if (req.url==='/latest') return res.end(JSON.stringify(release));
    if (req.url!=='/patch') return res.writeHead(404).end();
    requests++;
    res.setHeader('Content-Length',delta.size);
    const stream=createReadStream(patch);
    stream.on('data',chunk=>{bytes+=chunk.length;});
    stream.on('error',()=>res.destroy()).pipe(res);
  });
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'CogniX delta '));
  let client;
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const host='http://127.0.0.1:'+server.address().port;
    const cache=path.join(profile,'client-updates','packages');
    await fs.mkdir(cache,{recursive:true});
    await fs.copyFile(base,path.join(cache,path.basename(base)));
    if (previousDigest) {
      const downloadedBytes=(await fs.stat(base)).size;
      await fs.writeFile(path.join(profile,'client-updates','settings.json'),JSON.stringify({
        lastTransfer:{sha256:previousDigest,transferMode:'full',downloadedBytes,resumedBytes:0}
      }));
    }
    client=new ClientUpdates({packaged:true,userData:profile,updateKeys:[],currentVersion:previous,detect:async()=>kind,
      notify:state=>{
        // Stop the DMG conversion once the patch is authenticated, then
        // exercise the same retry the user can request from the dialog.
        if (previousDigest && state.phase==='migrating' && !cancel) cancel=client.command('cancel',current);
      },
      fetchImpl:(url,opts)=>{
        if (url===releaseAPI) return fetch(host+'/latest',opts);
        assert.equal(url,patchUrl);
        return fetch(host+'/patch',opts);
      }});
    await client.command('enable-auto');
    await client.check(false);
    await client.pendingDownload;
    if (previousDigest) {
      assert.ok(cancel,'Expected local cache conversion');
      await cancel;
      assert.equal(client.snapshot().phase,'available');
      assert.equal(requests,1);
      assert.equal(bytes,delta.size);
      await client.command('download',current);
      await client.pendingDownload;
    }
    const state=client.snapshot();
    assert.equal(state.phase,'ready',JSON.stringify(state));
    assert.equal(state.transferMode,'delta');
    assert.equal(requests,1);
    assert.equal(bytes,delta.size);
    assert.equal(state.downloadedBytes,previousDigest?0:bytes);
    assert.equal(state.resumedBytes,previousDigest?delta.size:0);
    await verifyFile(path.join(cache,path.basename(candidate)),result);
    if (previousDigest) console.log('PASS cancelled migration resumed without a second request',kind,state.resumedBytes);
    const saved=result.size-bytes;
    console.log('PASS',JSON.stringify({kind,previous,current,source:path.basename(base),package:path.basename(candidate),
      full:result.size,downloaded:bytes,
      saved,savedPercent:+(100*saved/result.size).toFixed(2),sha256:result.sha256,deltaSha256:delta.sha256}));
  } finally {
    await client?.close();
    server.close();
    server.closeAllConnections();
    await fs.rm(profile,{force:true,recursive:true});
  }
}

// The source release may predate ZIP distribution. Derive a baseline only
// from its authenticated DMG and use this exact encoder on both sides.
async function oldMacZip({file,sha256,kind,previous,directory}) {
  assert(Object.hasOwn(macZipSuffixes,kind));
  assert.equal(path.basename(file),'CogniX-'+previous+'-'+suffixes[kind]);
  const output=path.join(directory,'CogniX-'+previous+'-'+macZipSuffixes[kind]);
  const {migrateMacBase}=require('../desktop/client-mac-archive.cjs');
  await migrateMacBase({dmg:file,dmgSha256:sha256,output,arch:kind,version:previous});
  return output;
}

async function main() {
  const [kind,previous,current,localBase,localNext]=process.argv.slice(2);
  assert(Object.hasOwn(suffixes,kind) && version(previous) && version(current));
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'CogniX comparison '));
  async function original(v,file) {
    // Shared runner IPs can exhaust the anonymous quota. Authorize only
    // this GitHub API request, never the release asset or a redirect.
    const headers={'User-Agent':'CogniX-Desktop'};
    if (process.env.GITHUB_ACTIONS==='true' && process.env.GH_TOKEN)
      headers.Authorization='Bearer '+process.env.GH_TOKEN;
    const response=await fetch(releaseAPI.replace(/latest$/,'tags/v'+v),{
      headers,redirect:'error',signal:AbortSignal.timeout(30000)});
    assert.equal(response.status,200,'Release v'+v+' metadata returned HTTP '+response.status);
    const data=await response.json();
    if (file) data.assets=data.assets.filter(a=>a.name===path.basename(file));
    const target=selectRelease(data,'0.0.0',kind);
    assert.equal(target.version,v);
    if (file) {
      await verifyFile(file,target);
      return {file:path.resolve(file),sha256:target.sha256};
    }
    return {file:await downloadAsset({fetchImpl:fetch,target,directory,signal:AbortSignal.timeout(600000)}),
      sha256:target.sha256};
  }
  try {
    const source=await original(previous,localBase);
    const {file:candidate}=await original(current,localNext);
    const migrate=Object.hasOwn(macZipSuffixes,kind) && source.file.endsWith('.dmg') && candidate.endsWith('.zip');
    const base=migrate?await oldMacZip({...source,kind,previous,directory}):source.file;
    assert(await verifyIncremental({base,candidate,previous,current,kind,directory,legacyBase:migrate?source:null}));
  } finally {await fs.rm(directory,{force:true,recursive:true});}
}

module.exports={verifyIncremental,oldMacZip};
if (require.main===module) main().catch(error=>{console.error(error);process.exitCode=1;});

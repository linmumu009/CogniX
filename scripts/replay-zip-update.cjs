'use strict';

// Only on disposable VMs. Both applications and all platform runtimes come
// from previously published releases. No source rebuild or release upload.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {exerciseUpgrade,guardRunner}=require('./verify-published-upgrade.cjs');
const {install,digest}=require('./rehearse-client-release.cjs');
const {oldMacZip,verifyIncremental}=require('./verify-incremental-update.cjs');
const {repository}=require('../desktop/maintenance.cjs');
const {downloadAsset,suffixes}=require('../desktop/client-release.cjs');
const previous='0.51.0',version='0.52.0',kind=process.argv[2];
const samples={
  installer:[[183329138,'52cc3871786422861bea3c32907e10b8ade58b97226a47d45bbe5c16ae6f5a59'],
    [183377578,'4c888493629fa13f814b894cb962c83c71bddd96f7d9bfb13f2b16234a6701d0'],41392403],
  portable:[[206508399,'a4cbb6adb17d6daad47b26e5bd996a6577c8ce7cad8900d083c5cbbbf722e74c'],
    [206571178,'a3fb6f30863426e5204c7b312cd46d4f8683ca51ba1c399323bdc71b75430860'],1153516],
  arm64:[[199383965,'718bcb4dbdef29d5ca738fb0ac33805ada836d688eae604b9b18fb2849e0e139'],
    [199630652,'5b3320e33de09ce66ca668b56a0d5a792cd6675ddac2a945e22fe29d1ab249b4'],1756427,
    '3a98b8323b5295e0ffa958c75a843e189bac8a4171fc1f4cd33883783061fcfb'],
  x64:[[207058036,'f828a1b0f9514b58012a0e39cfc3cef32b23f2f0cc902660320a43c45cb6655d'],
    [210242339,'489af8c35dd2d8c4033b76e150ca6609723219c309194b27cf2302a69206923e'],1776740,
    '31cbfca4705c53a88f01fb7a6ffae7a356dd2cd67ed41b241188a1320e9ca022'],
};

async function fixture(directory,v,[size,sha256]) {
  const name='CogniX-'+v+'-'+suffixes[kind];
  const url=repository+'/releases/download/v'+v+'/'+name;
  return downloadAsset({directory,fetchImpl:fetch,signal:AbortSignal.timeout(420000),
    target:{name,url,size,sha256},verifying:()=>console.log('Checking fixture',name)});
}

async function verifyRollback(temp,source,file,sha256) {
  const {prepareMacUpdate,applyMacUpdate}=require('../desktop/client-update-macos.cjs');
  const folder=await fs.mkdtemp(path.join(temp,'rollback-'));
  const program=path.join(folder,'CogniX.app');
  await install({file:source,v:previous},folder,program);
  const exePath=path.join(program,'Contents/MacOS/CogniX');
  const userData=path.join(folder,'data'),root=path.join(userData,'client-updates');
  await fs.mkdir(root,{recursive:true});
  const readyFile=path.join(root,'boot-'+version+'.ok');
  const metadata=path.join(program,'Contents/Resources/distribution.json');
  const readVersion=async()=>JSON.parse(await fs.readFile(metadata,'utf8')).version;
  let plan;
  const prepared=await prepareMacUpdate({version,currentVersion:previous,exePath,userData,readyFile,
    arch:kind,file,sha256},{launchHelper:async state=>{plan=state;}});
  await prepared.launch();
  const attempts=[];
  // Use actual signed bundles and the production swap, simulating an early
  // exit before confirmation. The successful upgrade below uses real PIDs.
  await applyMacUpdate(plan,{waitForExit:async()=>true,startApp:async()=>{
    attempts.push(await readVersion());
    return 'exited';
  }});
  assert.deepEqual(attempts,[version,previous]);
  assert.equal(await readVersion(),previous);
  assert.equal(JSON.parse(await fs.readFile(path.join(root,'recovery.json'))).reason,'install');
  console.log('PASS rollback with real ZIP and simulated early exit',kind);
}

async function replay() {
  guardRunner();
  const temp=await fs.realpath(await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,'CogniX replay ')));
  const [old,next,expected,zipHash]=samples[kind];
  const image=await fixture(temp,previous,old);
  const full=await fixture(temp,version,next);
  const assets=[];
  function offer(file,size,sha256) {
    const name=path.basename(file);
    assets.push({name,browser_download_url:repository+'/releases/download/v'+version+'/'+name,
      size,state:'uploaded',digest:'sha256:'+sha256});
  }
  let base=image,candidate=full;
  if (zipHash) {
    offer(full,...next);
    base=await oldMacZip({file:image,sha256:old[1],kind,previous,directory:temp});
    candidate=await oldMacZip({file:full,sha256:next[1],kind,previous:version,directory:temp});
    assert.equal(await digest(candidate),zipHash);
  }
  const result=await verifyIncremental({base,candidate,kind,previous,current:version,directory:temp,
    legacyAssets:assets,legacyBase:zipHash?{file:image,sha256:old[1]}:undefined});
  assert.equal(result.delta.size,expected);
  offer(candidate,result.size,result.sha256);
  offer(result.patch,result.delta.size,result.delta.sha256);
  if (zipHash) await verifyRollback(temp,image,candidate,zipHash);
  await exerciseUpgrade({temp,file:image,version,previous,candidate,sha:result.sha256,bytes:result.size,
    assets,patch:result.patch,patchBytes:result.delta.size,incremental:true,replay:true});
}
replay().catch(error=>{console.error(error);process.exitCode=1;});

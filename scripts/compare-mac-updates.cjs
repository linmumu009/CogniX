'use strict';

// Offline comparison after two pinned downloads. Never launch the apps, change
// an installed copy, or publish test archives as release assets.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {createHash} = require('node:crypto');
const {createServer} = require('node:http');
const {once} = require('node:events');
const {execFileSync} = require('node:child_process');
const {repository} = require('../desktop/maintenance.cjs');
const {downloadAsset} = require('../desktop/client-release.cjs');
const {reconstruct} = require('../desktop/client-delta.cjs');
const {makeDelta} = require('./update-delta.cjs');

const samples = {
  arm64: {
    old:[199383965,'718bcb4dbdef29d5ca738fb0ac33805ada836d688eae604b9b18fb2849e0e139'],
    next:[199630652,'5b3320e33de09ce66ca668b56a0d5a792cd6675ddac2a945e22fe29d1ab249b4'],
    patch:'a4cdf2445710019e67199ea4e4651fc2e9eae8869413ceb72a1a3638d4c29a16',
    zip:'3a98b8323b5295e0ffa958c75a843e189bac8a4171fc1f4cd33883783061fcfb',
  },
  x64: {
    old:[207058036,'f828a1b0f9514b58012a0e39cfc3cef32b23f2f0cc902660320a43c45cb6655d'],
    next:[210242339,'489af8c35dd2d8c4033b76e150ca6609723219c309194b27cf2302a69206923e'],
    patch:'084ba1b5388d208423358c4c45c59d59be3dfe8aa4da03d2c3e5e12054ca7b91',
    zip:'31cbfca4705c53a88f01fb7a6ffae7a356dd2cd67ed41b241188a1320e9ca022',
  },
};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const run = (tool,args,options={}) => execFileSync('/usr/bin/'+tool,args,{timeout:240000,...options});
const app = 'CogniX.app';
const check = dir => run('codesign',['--verify','--deep','--strict',path.join(dir,app)]);

async function download(directory,version,[size,sha256]) {
  const name='CogniX-'+version+'-macos-'+process.arch+'.dmg';
  const url=repository+'/releases/download/v'+version+'/'+name;
  return downloadAsset({directory,target:{name,size,sha256,url},fetchImpl:fetch,
    signal:AbortSignal.timeout(420000),progress:()=>{}});
}

async function mounted(dmg,fn) {
  // Keep a failed detach outside the recursively cleaned scratch directory.
  const dir=await fs.mkdtemp(path.join(tmpdir(),'CogniX mount '));
  try {
    run('hdiutil',['attach','-readonly','-nobrowse','-noautoopen','-mountpoint',dir,dmg]);
    try {
      check(dir);
      return await fn(dir);
    } finally {run('hdiutil',['detach',dir]);}
  } finally {await fs.rmdir(dir).catch(()=>{});}
}

// Compare file bytes, permissions, directories and symlink destinations. Never
// follow framework links. Directory timestamps are intentionally excluded.
async function inventory(dir) {
  const files=new Map();
  async function visit(name) {
    const file=path.join(dir,name);
    const stat=await fs.lstat(file);
    assert(!/[\r\n]/.test(name));
    if (stat.isSymbolicLink()) files.set(name,['link',await fs.readlink(file)]);
    else if (stat.isDirectory()) {
      files.set(name,['dir',stat.mode&0o777]);
      for(const entry of (await fs.readdir(file)).sort()) await visit(name+'/'+entry);
    } else {
      assert(stat.isFile());
      files.set(name,['file',stat.mode&0o777,stat.size,hash(await fs.readFile(file))]);
    }
  }
  await visit(app);
  return files;
}

function archive(dir,files,zip) {
  // ZIP stores DOS local time even with extra fields disabled.
  run('zip',['-q','-X','-y','-6',zip,'-@'],{cwd:dir,input:[...files.keys()].join('\n')+'\n',
    env:{PATH:'/usr/bin:/bin',TZ:'UTC',LC_ALL:'C'}});
}

async function formats(directory,version,pin) {
  const dmg=await download(directory,version,pin);
  const prefix=path.join(directory,version);
  return mounted(dmg,async dir=>{
    const files=await inventory(dir);
    const zip=prefix+'.zip';
    // Fixed order, no platform-specific extra fields. Store symlinks as links.
    archive(dir,files,zip);
    if (process.argv.includes('--zip-only')) return {dmg,zip,files};
    const stage=prefix+'-stage';
    await fs.mkdir(stage);
    run('ditto',[path.join(dir,app),path.join(stage,app)]);
    await fs.symlink('/Applications',path.join(stage,'Applications'));
    const hfs=prefix+'-hfs.dmg';
    run('hdiutil',['create','-volname','CogniX','-srcfolder',stage,'-fs','HFS+','-format','UDZO',hfs]);
    return {dmg,hfs,zip,files};
  });
}

// Independently rebuild the old ZIP from a second mount, as a migrating
// client could. Only the delta is available on the local test server.
async function fromCachedImage(directory,old,delta,target) {
  const cache=await fs.mkdtemp(path.join(directory,'cache-'));
  const baseName=path.basename(old.zip);
  const start=Date.now();
  await mounted(old.dmg,async dir=>archive(dir,await inventory(dir),path.join(cache,baseName)));
  const elapsed=Date.now()-start;
  const sha256=hash(await fs.readFile(path.join(cache,baseName)));
  assert.equal(sha256,delta.toString('hex',8,40));
  const name='0.52.0.zip';
  const url=repository+'/releases/download/v0.52.0/'+name;
  const patchName=name+'.from-0.51.0.delta';
  const patchURL=url+'.from-0.51.0.delta';
  let requests=0,stats;
  const server=createServer((req,res)=>{
    if (req.url!=='/patch') return res.writeHead(404).end();
    requests++;
    res.setHeader('Content-Length',delta.length);
    res.end(delta);
  });
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const file=await downloadAsset({directory:cache,signal:AbortSignal.timeout(120000),
      target:{...target,name,url,delta:{...target.delta,name:patchName,url:patchURL,baseName}},
      fetchImpl:(address,opts)=>{
        assert.equal(address,patchURL);
        return fetch('http://127.0.0.1:'+server.address().port+'/patch',opts);
      },progress:(_,state)=>{stats=state;}});
    assert.equal(requests,1);
    assert.equal(stats.transferMode,'delta');
    assert.equal(stats.downloadedBytes,delta.length);
    assert.equal(hash(await fs.readFile(file)),target.sha256);
    console.log('Cache migration',JSON.stringify({sha256,elapsedMs:elapsed,requests,bytes:stats.downloadedBytes}));
    return file;
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function compare(directory,format,old,next) {
  const base=old[format];
  const bytes=await fs.readFile(next[format]);
  const delta=makeDelta(await fs.readFile(base),bytes);
  assert(delta,'No useful delta for '+format);
  const target={size:bytes.length,sha256:hash(bytes),delta:{size:delta.length,sha256:hash(delta)}};
  if(format==='dmg') assert.equal(target.delta.sha256,samples[process.arch].patch);
  const verify=async root=>{
    const restored=await inventory(root);
    assert.equal(restored.size,next.files.size);
    for (const [name,info] of next.files) assert.deepEqual(restored.get(name),info,name);
  };
  if (format==='zip') {
    // The reference ZIP digest was measured independently in run 52920499366.
    assert.equal(target.sha256,samples[process.arch].zip);
    const output=await fromCachedImage(directory,old,delta,target);
    const dir=path.join(directory,'zip-verify');
    run('ditto',['-x','-k',output,dir]);
    check(dir);
    await verify(dir);
  } else {
    const patch=path.join(directory,format+'.delta');
    const output=path.join(directory,'restored-'+format+'.dmg');
    await fs.writeFile(patch,delta,{flag:'wx'});
    await reconstruct({base,patch,output,target});
    await mounted(output,verify);
  }
  console.log('Verified',JSON.stringify({arch:process.arch,format,full:target.size,delta:target.delta.size,
    savedPercent:+(100*(1-delta.length/target.size)).toFixed(2),sha256:target.sha256,entries:next.files.size}));
}

async function main() {
  assert(process.platform==='darwin' && Object.hasOwn(samples,process.arch));
  const directory=await fs.mkdtemp(path.join(tmpdir(),'CogniX Mac delta '));
  try {
    const pins=samples[process.arch];
    const old=await formats(directory,'0.51.0',pins.old);
    const next=await formats(directory,'0.52.0',pins.next);
    let total=0,unchanged=0;
    for (const [name,[type,,size,digest]] of next.files) {
      if (type!=='file') continue;
      total+=size;
      if(old.files.get(name)?.[3]===digest) unchanged+=size;
    }
    console.log('File bytes',JSON.stringify({arch:process.arch,total,unchanged,changedOrAdded:total-unchanged}));
    for (const format of process.argv.includes('--zip-only') ? ['zip'] : ['dmg','zip','hfs'])
      await compare(directory,format,old,next);
  } finally {await fs.rm(directory,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

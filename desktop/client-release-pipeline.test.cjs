'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {parse}=require('yaml');
const {repository}=require('./maintenance.cjs');
const {suffixes,macZipSuffixes}=require('./client-release.cjs');
const {generateDelta}=require('../scripts/update-delta.cjs');
const {verifyIncremental}=require('../scripts/verify-incremental-update.cjs');

const previous='0.51.0',current='0.52.0';
const filename=(v,suffix)=>'CogniX-'+v+'-'+suffix;
const deltaName=name=>name+'.from-'+previous+'.delta';
const sha=data=>createHash('sha256').update(data).digest('hex');
const asset=(name,bytes)=>({name,digest:'sha256:'+sha(bytes),size:bytes.length,state:'uploaded',
  browser_download_url:repository+'/releases/download/v'+current+'/'+name});

// These byte fixtures exercise the real diff and HTTP transfer without
// rebuilding applications. Archive extraction is covered by the Mac tests.
for (const [kind,suffix] of Object.entries(suffixes)) {
  test(kind+' keeps the original installer and any Mac update ZIP independently patchable',async t=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),'CogniX release delta '));
    t.after(()=>fs.rm(directory,{recursive:true,force:true}));
    const legacyAssets=[];
    for (const format of [suffix,macZipSuffixes[kind]].filter(Boolean)) {
      const base=path.join(directory,filename(previous,format));
      const candidate=path.join(directory,filename(current,format));
      const old=Buffer.concat(Array.from({length:192},(_,i)=>Buffer.from(sha(format+i),'hex')));
      const next=Buffer.concat([Buffer.from(format),old,Buffer.from('new')]);
      await fs.writeFile(base,old);
      await fs.writeFile(candidate,next);
      const result=await verifyIncremental({base,candidate,kind,previous,current,directory,legacyAssets});
      assert.equal(result.patch,deltaName(candidate));
      assert.equal(result.sha256,sha(next));
      assert.ok(result.delta.size<next.length);
      const patch=await fs.readFile(result.patch);
      assert.equal(patch.toString('hex',8,40),sha(old));
      assert.equal(result.delta.sha256,sha(patch));
      legacyAssets.push(asset(path.basename(candidate),next),asset(path.basename(result.patch),patch));
    }
  });
}

test('delta generation rejects mismatched architectures, archive formats and versions before opening files',async()=>{
  for (const [kind,from,to] of [
    ['arm64',suffixes.arm64,macZipSuffixes.arm64],
    ['x64',macZipSuffixes.x64,suffixes.x64],
    ['x64',macZipSuffixes.arm64,macZipSuffixes.x64],
    ['arm64',macZipSuffixes.x64,macZipSuffixes.x64],
    ['portable',macZipSuffixes.x64,macZipSuffixes.x64],
    ['installer',suffixes.portable,suffixes.installer],
    ['x64',macZipSuffixes.x64,'macos-x64-offline.zip'],
  ]) {
    await assert.rejects(generateDelta({kind,previous,current,base:filename(previous,from),
      candidate:filename(current,to)}),/Expected matching/);
  }
  await assert.rejects(generateDelta({kind:'arm64',previous,current,base:filename('0.50.0',macZipSuffixes.arm64),
    candidate:filename(current,macZipSuffixes.arm64)}),/Expected matching/);
});

test('each complete package and patch matches one release upload and one retained-client download',async()=>{
  const workflow=async file=>parse(await fs.readFile(path.join(__dirname,'../.github/workflows',file+'.yml'),'utf8'));
  const {verify,upgrade}=(await workflow('desktop-release')).jobs;
  const checks=(await workflow('update-checks')).jobs.upgrade;
  const files=[...Object.values(suffixes),...Object.values(macZipSuffixes)]
    .flatMap(suffix=>[filename(current,suffix),deltaName(filename(current,suffix))])
    .map(name=>'build/verified/'+name);
  const retained=new Map();
  const downloads=[];
  for (const matrix of verify.strategy.matrix.include) {
    const expand=value=>value.replaceAll('${{ matrix.kind }}',matrix.kind).replaceAll('${{ matrix.suffix }}',matrix.suffix);
    const enabled=step=>!step.if?.includes('macOS') || matrix.runner.startsWith('macos');
    for (const step of [...verify.steps,...upgrade.steps].filter(enabled)) {
      if (!step.uses?.startsWith('actions/upload-artifact@')) continue;
      const matches=files.filter(file=>path.posix.matchesGlob(file,expand(step.with.path)));
      assert.equal(matches.length,1,step.with.path);
      const name=expand(step.with.name);
      assert(!retained.has(name),name);
      retained.set(name,matches[0]);
    }
    for (const step of checks.steps.filter(enabled)) {
      if (step.uses?.startsWith('actions/download-artifact@')) downloads.push(expand(step.with.name));
    }
  }
  assert.deepEqual([...retained.values()].sort(),files.sort());
  assert.deepEqual(downloads.sort(),[...retained.keys()].sort());
});

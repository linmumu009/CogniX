'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {createMacZip,migrateMacBase}=require('./client-mac-archive.cjs');

const version='0.52.0';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const integrity={code:'integrity'};

async function rootFor(t) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'CogniX archive test ')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return root;
}

test('release ZIP fixes order, timezone and symlink handling and cannot overwrite an existing output',async t=>{
  const root=await rootFor(t);
  const app=path.join(root,'CogniX.app');
  const output=path.join(root,'new file.zip');
  await fs.mkdir(path.join(app,'Z'),{recursive:true});
  await fs.writeFile(path.join(app,'Z','data'),'abc');
  await fs.writeFile(path.join(app,'a file'),'a');
  const names=['CogniX.app','CogniX.app/Z','CogniX.app/Z/data','CogniX.app/a file'];
  if (process.platform!=='win32') {
    await fs.symlink('Z/data',path.join(app,'link'));
    names.push('CogniX.app/link');
  }
  const system={platform:'darwin',async run(tool,args,{input,cwd,env}) {
    assert.equal(tool,'/usr/bin/zip');
    assert.equal(cwd,root);
    assert.equal(input,names.join('\n')+'\n');
    assert.deepEqual(env,{PATH:'/usr/bin:/bin',TZ:'UTC',LC_ALL:'C'});
    assert.deepEqual(args,['-q','-X','-y','-6',args[4],'-@']);
    assert.notEqual(args[4],output);
    await fs.writeFile(args[4],'archive');
  }};
  assert.equal(await createMacZip({app,output},system),output);
  assert.equal(await fs.readFile(output,'utf8'),'archive');
  await fs.writeFile(output,'kept');
  await assert.rejects(createMacZip({app,output},system),{code:'EEXIST'});
  assert.equal(await fs.readFile(output,'utf8'),'kept');
});

test('an external directory link never reaches zip',async t=>{
  const root=await rootFor(t);
  const app=path.join(root,'CogniX.app');
  await fs.mkdir(app);
  await fs.symlink(root,path.join(app,'escape'),process.platform==='win32' ? 'junction' : 'dir');
  let invoked=false;
  await assert.rejects(createMacZip({app,output:path.join(root,'base.zip')},
    {platform:'darwin',run:async()=>{invoked=true;}}),integrity);
  assert.equal(invoked,false);
});

// Real files, checksums, cache identity and bundle metadata. Only calls to
// the four system tools are substituted to exercise both CPUs on Windows.
async function fixture(t,arch='arm64') {
  const root=await rootFor(t);
  const cache=path.join(root,'cache');
  await fs.mkdir(cache);
  const dmg=path.join(cache,'old.dmg'),output=path.join(cache,'candidate.zip.tmp.part');
  const source='published dmg';
  await fs.writeFile(dmg,source);
  const controller=new AbortController();
  const options={arch,version,output,dmg,dmgSha256:digest(source),signal:controller.signal};
  const commands=[];
  const system={platform:'darwin',async run(tool,args,config) {
    commands.push(args[0]);
    if (tool==='/usr/bin/hdiutil' && args[0]==='attach') {
      system.volume=args.at(-2);
      system.image=args.at(-1);
      assert.notEqual(system.image,dmg);
      assert.equal(await fs.readFile(system.image,'utf8'),source);
      assert.deepEqual(args.slice(1,5),['-readonly','-nobrowse','-noautoopen','-mountpoint']);
      const dir=path.join(system.volume,'CogniX.app','Contents');
      const resources=path.join(dir,'Resources');
      const head=Buffer.alloc(8);
      head.writeUInt32LE(0xfeedfacf);
      head.writeUInt32LE(arch==='arm64' ? 0x0100000c : 0x01000007,4);
      await fs.mkdir(path.join(dir,'MacOS'),{recursive:true});
      await fs.writeFile(path.join(dir,'MacOS','CogniX'),head);
      for (const name of ['app/desktop/main.cjs','bin/cognix-bridge','harnesses/node']) {
        const file=path.join(resources,name);
        await fs.mkdir(path.dirname(file),{recursive:true});
        await fs.writeFile(file,'data');
      }
      await fs.writeFile(path.join(resources,'distribution.json'),JSON.stringify({product:'CogniX',
        platform:'darwin-'+arch,version}));
      await fs.writeFile(path.join(resources,'app','package.json'),JSON.stringify({name:'cognix',
        productName:'CogniX',version,main:'desktop/main.cjs'}));
      if (system.cancelOnMount) controller.abort();
    } else if (tool==='/usr/bin/hdiutil' && args[0]==='detach') {
      assert.equal(args[1],system.volume);
      assert.equal(config?.signal,undefined);
      await fs.rm(path.join(system.volume,'CogniX.app'),{recursive:true});
    } else if (tool==='/usr/bin/plutil') {
      return {stdout:JSON.stringify({CFBundleIdentifier:'com.cognix.workspace',CFBundleExecutable:'CogniX',
        CFBundleVersion:version,CFBundleShortVersionString:version})};
    } else if (tool==='/usr/bin/codesign') {
      if (system.invalid) throw Error('bad signature');
      return {stderr:'Signature=adhoc\nTeamIdentifier=not set\nCDHash='+'a'.repeat(40)};
    } else if (tool==='/usr/bin/zip') {
      if (system.diskFull) throw Object.assign(Error('No space'),{code:'ENOSPC'});
      await fs.writeFile(args[4],'reconstructed ZIP');
      if (system.cancelDuringZip) controller.abort();
    } else assert.fail(tool);
  }};
  const migrate=override=>migrateMacBase({...options,...override},system);
  return {cache,migrate,output,dmg,commands,system};
}

for (const arch of ['arm64','x64']) test('Mac '+arch+' authenticates a private DMG and publishes only after detach',async t=>{
  const f=await fixture(t,arch);
  let checks=0;
  const validateCache=async()=>{checks++;};
  assert.equal(await f.migrate({validateCache}),f.output);
  assert.equal(checks,2);
  assert.equal(await fs.readFile(f.output,'utf8'),'reconstructed ZIP');
  assert.equal(await fs.readFile(f.dmg,'utf8'),'published dmg');
  assert.deepEqual(f.commands,['attach','-convert','--verify','--display','-q','detach']);
  await assert.rejects(fs.stat(f.system.volume),{code:'ENOENT'});
  await assert.rejects(fs.stat(f.system.image),{code:'ENOENT'});
});

test('missing provenance, altered DMGs and linked inputs never reach hdiutil',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.migrate({dmgSha256:undefined}),integrity);
  await assert.rejects(f.migrate({dmgSha256:digest('wrong')}),integrity);
  await fs.link(f.dmg,path.join(f.cache,'second'));
  await assert.rejects(f.migrate(),{code:'manual'});
  assert.equal(f.commands.length,0);
});

test('wrong architecture, version or signature permits full fallback but disk failure does not',async t=>{
  const f=await fixture(t);
  await assert.rejects(f.migrate({arch:'x64'}),integrity);
  await assert.rejects(f.migrate({version:'0.51.0'}),integrity);
  f.system.invalid=true;
  await assert.rejects(f.migrate(),integrity);
  f.system.invalid=false;
  assert(!f.commands.includes('-q'));
  f.system.diskFull=true;
  await assert.rejects(f.migrate(),{code:'ENOSPC'});
  assert.equal(f.commands.filter(c=>c==='detach').length,4);
  await assert.rejects(fs.stat(f.output),{code:'ENOENT'});
});

for(const point of ['cancelOnMount','cancelDuringZip']) test('migration cancellation always detaches and removes staging at '+point,async t=>{
  const f=await fixture(t);
  f.system[point]=true;
  await assert.rejects(f.migrate(),{name:'AbortError'});
  assert.equal(f.commands.at(-1),'detach');
  await assert.rejects(fs.stat(f.output),{code:'ENOENT'});
  await assert.rejects(fs.stat(f.system.image),{code:'ENOENT'});
  await assert.rejects(fs.stat(f.system.volume),{code:'ENOENT'});
});

test('a cache changed during conversion is revalidated and cannot receive the file',async t=>{
  const f=await fixture(t);
  let checks=0;
  await assert.rejects(f.migrate({validateCache:async()=>{
    if (++checks===2) {
      await fs.rename(f.cache,f.cache+'-moved');
      await fs.mkdir(f.cache);
    }
  }}),{code:'manual'});
  assert.equal(f.commands.at(-1),'detach');
  await assert.rejects(fs.stat(f.output),{code:'ENOENT'});
});

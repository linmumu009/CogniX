'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
async function temporary(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-win-runtime-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}

test('only Electron distribution files can cross from a reused cache to a new portable app',async t=>{
  const {electronFiles,copyElectronRuntime} = await import('../scripts/windows-runtime.mjs');
  const root = await temporary(t),cache = path.join(root,'cache'),release = path.join(root,'release');
  const extras = ['CogniX-dev-any.exe','desktop-navigation.json','resources/app/library/materials.sqlite',
    'resources/harnesses/.profiles/zcode/account.json','locales/notes.txt'];
  for (const name of [...electronFiles,...extras]) {
    await fs.mkdir(path.dirname(path.join(cache,name)),{recursive:true});
    await fs.writeFile(path.join(cache,name),name);
  }
  await copyElectronRuntime(cache,release);
  for (const name of extras) await assert.rejects(fs.access(path.join(release,name)),{code:'ENOENT'});
  for (const name of ['LICENSE','electron.exe','locales/zh-CN.pak','locales/en-US.pak'])
    assert.equal(await fs.readFile(path.join(release,name),'utf8'),path.normalize(name));
});

test('an edition with no prepared CLIs still ships an independent Node and its matching license',async t=>{
  const {copyHarnessNode} = await import('../scripts/windows-runtime.mjs');
  const root = await temporary(t),noCache = path.join(root,'absent'),out = path.join(root,'output');
  const builder = path.join(root,'node.exe'),license = path.join(root,'LICENSE');
  await fs.writeFile(builder,'test build runtime');
  await fs.writeFile(license,'test build license');
  await copyHarnessNode(noCache,out,{builder,fetchImpl:()=>assert.fail('unexpected download')});
  assert.deepEqual((await fs.readdir(out)).sort(),['NODE-LICENSE.txt','node.exe']);
  assert.equal(await fs.readFile(path.join(out,'node.exe'),'utf8'),'test build runtime');
  assert.equal(await fs.readFile(path.join(out,'NODE-LICENSE.txt'),'utf8'),'test build license');

  await fs.unlink(license);
  await copyHarnessNode(noCache,out,{builder,version:'v24.19.0',fetchImpl:async url=>{
    assert.equal(url,'https://raw.githubusercontent.com/nodejs/node/v24.19.0/LICENSE');
    return new Response('Node.js is licensed for use as follows:\nTest license');
  }});
  assert.match(await fs.readFile(path.join(out,'NODE-LICENSE.txt'),'utf8'),/Test license/);
});

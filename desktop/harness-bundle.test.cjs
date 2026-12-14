'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

test('default Windows and Mac packages need no CLI cache, even when an offline package was built first', async t => {
  const {distributionHarnesses}=await import('../scripts/harness-bundle.mjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-clean-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  assert.deepEqual(await distributionHarnesses(root,[]),[]);
  await fs.mkdir(path.join(root,'qwen'));
  await fs.writeFile(path.join(root,'qwen','distribution.json'),JSON.stringify({id:'qwen',version:'0.28.6'}));
  assert.deepEqual(await distributionHarnesses(root,['--installer']),[]);
  assert.deepEqual((await distributionHarnesses(root,['--qwen-preview'])).map(row=>row.id),['qwen']);
  await assert.rejects(distributionHarnesses(root,['--offline']),/Missing bundled CLI/);
});

test('a reused build directory only contributes eligible runtimes, their launchers and the shared Node runtime', async t => {
  const {preparedHarnesses,copyPreparedHarnesses,bundledHarnessIds} = await import('../scripts/harness-bundle.mjs');
  const {copyHarnessNode} = await import('../scripts/windows-runtime.mjs');
  assert.deepEqual(bundledHarnessIds,['codex','gemini','qwen','stepcode']);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-bundle-'));
  t.after(() => fs.rm(temp,{recursive:true,force:true,maxRetries:3}));
  const source = path.join(temp,'prepared'), dest = path.join(temp,'output');
  await fs.mkdir(path.join(source,'launchers'),{recursive:true});
  for (const id of ['codex','antigravity','zcode','.profiles','.previous-antigravity']) {
    await fs.mkdir(path.join(source,id));
    await fs.writeFile(path.join(source,id,'distribution.json'),JSON.stringify({id,version:'1.0.0'}));
    await fs.writeFile(path.join(source,'launchers',id+'.cjs'),'fixture');
  }
  for (const file of ['node.exe','NODE-LICENSE.txt','unrelated.exe']) await fs.writeFile(path.join(source,file),'fixture');
  await assert.rejects(preparedHarnesses(source,false),/Missing bundled CLI: gemini/);
  const items = await preparedHarnesses(source,true);
  assert.deepEqual(items,[{id:'codex',version:'1.0.0'}]);
  await copyPreparedHarnesses(source,dest,items);
  await copyHarnessNode(source,dest);
  assert.deepEqual((await fs.readdir(dest)).sort(), ['NODE-LICENSE.txt','codex','launchers','node.exe']);
  assert.deepEqual(await fs.readdir(path.join(dest,'launchers')), ['codex.cjs']);
  assert.deepEqual(await fs.readdir(path.join(dest,'codex')), ['distribution.json']);
  for (const id of ['antigravity','zcode']) await assert.rejects(copyPreparedHarnesses(source,dest,[{id}]),/not eligible/);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {runFileAction} = require('./workspace-files.cjs');

async function workspace(t) {
  const parent = await fs.realpath(os.tmpdir());
  const temp = await fs.mkdtemp(path.join(parent,'cognix-files-'));
  const root = path.join(temp,'普通 目录');
  await fs.mkdir(root);
  t.after(async () => {
    const resolved = await fs.realpath(temp);
    if (path.dirname(resolved) === parent && path.basename(resolved).startsWith('cognix-files-'))
      await fs.rm(resolved,{recursive:true,force:true,maxRetries:4});
  });
  return {temp,root,call:op => runFileAction(root,op)};
}

test('ordinary directories support tree, UTF-8/UTF-16 search, and exact paged line location',async t => {
  const {root,call} = await workspace(t);
  await fs.mkdir(path.join(root,'src'));
  const relative='src/示例 文件.ts';
  const lines=Array.from({length:310},(_,n) => 'value = '+n);
  lines[284]='const result = "查找这里";';
  await fs.writeFile(path.join(root,relative),lines.join('\r\n'));
  await fs.writeFile(path.join(root,'example.ps1'),Buffer.from('\uFEFFecho "查找这里"','utf16le'));
  await fs.mkdir(path.join(root,'node_modules'));
  await fs.writeFile(path.join(root,'node_modules','copy.js'),'查找这里');
  assert.equal((await call({type:'info'})).cwd,root);
  const entries=(await call({type:'list'})).entries;
  assert.deepEqual(entries.map(e => e.kind),['directory','directory','file']);
  assert.deepEqual((await call({type:'list',path:'src'})).entries,[{path:relative,name:'示例 文件.ts',kind:'file'}]);
  assert.deepEqual((await call({type:'search',mode:'name',query:'文件.TS'})).results,[{path:relative,line:1}]);
  const found=await call({type:'search',mode:'content',query:'查找这里'});
  assert.deepEqual(found.results.map(hit => [hit.path,hit.line]),[['example.ps1',1],[relative,285]]);
  const preview=await call({type:'read',path:relative,line:285});
  assert.equal(preview.total,310);assert.equal(preview.line,285);
  assert.equal(preview.lines[preview.line-preview.first],lines[284]);
  assert.equal((await call({type:'read',path:relative,line:9999})).line,310);
});

test('tree and reader skip redirected entries, reject traversal, Git metadata and hardlinks',async t => {
  const {temp,root,call}=await workspace(t);
  const outside=path.join(temp,'outside');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,'private.txt'),'external');
  await fs.symlink(outside,path.join(root,'redirect'),process.platform === 'win32' ? 'junction' : 'dir');
  await fs.link(path.join(outside,'private.txt'),path.join(root,'hard.txt'));
  await fs.mkdir(path.join(root,'.git'));
  await fs.writeFile(path.join(root,'.git','config'),'external');
  assert.deepEqual((await call({type:'list'})).entries.map(x=>x.name),['hard.txt']);
  for (const relative of ['../outside/private.txt','redirect/private.txt','hard.txt','.git/config','aux.txt','f:stream',outside]) {
    await assert.rejects(call({type:'read',path:relative}));
  }
  await assert.rejects(call({type:'editor',path:'redirect/private.txt',editor:'notepad'}));
  assert.deepEqual((await call({type:'search',mode:'content',query:'external'})).results,[]);
});

test('oversized and binary files stay out of text previews, and valid files stay searchable',async t => {
  const {root,call}=await workspace(t);
  await fs.writeFile(path.join(root,'big.txt'),Buffer.alloc(2*1024*1024+1,65));
  await fs.writeFile(path.join(root,'binary.bin'),Buffer.from([65,0,66]));
  await fs.writeFile(path.join(root,'small.txt'),'Findme');
  await assert.rejects(call({type:'read',path:'big.txt'}),/2 MiB/);
  await assert.rejects(call({type:'read',path:'binary.bin'}),/二进制/);
  const found=await call({type:'search',mode:'content',query:'Findme'});
  assert.equal(found.skipped,2);assert.deepEqual(found.results,[{path:'small.txt',line:1,text:'Findme'}]);
  await assert.rejects(call({type:'editor',path:'small.txt',editor:'arbitrary.exe'}),/未安装/);
});

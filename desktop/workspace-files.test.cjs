'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {runFileAction} = require('./workspace-files.cjs');
const {maxFileBytes,maxTextBytes} = require('./files.cjs');
const {pdf,zip} = require('../scripts/office-fixtures.cjs');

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
  assert.deepEqual(await call({type:'preview',path:relative,line:285}),{kind:'text',format:'ts',...preview});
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
    await assert.rejects(call({type:'preview',path:relative}));
  }
  await fs.link(path.join(outside,'private.txt'),path.join(root,'linked.png'));
  for (const relative of ['redirect','.git','linked.png','..\\outside','redirect\\private.txt'])
    await assert.rejects(call({type:'preview',path:relative}),/工作目录/);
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
  await assert.rejects(call({type:'preview',path:'big.txt'}),/2 MiB/);
  await assert.rejects(call({type:'preview',path:'binary.bin'}),/二进制/);
  const found=await call({type:'search',mode:'content',query:'Findme'});
  assert.equal(found.skipped,2);assert.deepEqual(found.results,[{path:'small.txt',line:1,text:'Findme'}]);
  await assert.rejects(call({type:'editor',path:'small.txt',editor:'arbitrary.exe'}),/未安装/);
});

test('workspace preview distinguishes directories and pages large markup without truncating rendered content',async t => {
  const {root,call}=await workspace(t);
  await fs.mkdir(path.join(root,'目录.md'));
  for (const relative of ['','目录.md']) {
    assert.deepEqual(await call({type:'preview',path:relative}),{kind:'directory',path:relative});
    await assert.rejects(call({type:'read',path:relative}),/工作目录/);
  }
  const source='# 说明\r\n\r\n示例';
  await fs.writeFile(path.join(root,'说明.MD'),Buffer.from('\uFEFF'+source,'utf16le'));
  const result=await call({type:'preview',path:'说明.MD',line:2});
  assert.equal(result.text,source);
  assert.equal(result.format,'md');
  assert.deepEqual(result.lines,['# 说明','','示例']);
  await fs.writeFile(path.join(root,'page.html'),'<p>测试</p>');
  assert.equal((await call({type:'preview',path:'page.html'})).text,'<p>测试</p>');
  await fs.writeFile(path.join(root,'long.md'),'测'.repeat(Math.ceil(maxTextBytes/3)));
  const long=await call({type:'preview',path:'long.md'});
  assert.equal(long.text,undefined);
  assert.equal(long.lines[0].length,4001);
  await assert.rejects(call({type:'preview',path:'说明.MD',line:0}),/行号/);
});

test('workspace image previews validate format, dimensions and byte limits before returning a data URL',async t => {
  const {root,call}=await workspace(t);
  const base64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQ1sAAAAASUVORK5CYII=';
  const png=Buffer.from(base64,'base64');
  for (const name of ['图.PNG','fake.jpg']) await fs.writeFile(path.join(root,name),png);
  assert.deepEqual(await call({type:'preview',path:'图.PNG'}),{
    kind:'image',path:'图.PNG',name:'图.PNG',format:'png',mime:'image/png',dataUrl:'data:image/png;base64,'+base64,
  });
  await assert.rejects(call({type:'read',path:'图.PNG'}));
  await assert.rejects(call({type:'preview',path:'fake.jpg'}),/格式/);
  png.writeUInt32BE(10000,16);
  png.writeUInt32BE(4001,20);
  await fs.writeFile(path.join(root,'huge.png'),png);
  await assert.rejects(call({type:'preview',path:'huge.png'}),/4000 万像素/);
  for (const name of ['big.png','big.docx','big.pdf']) {
    await fs.writeFile(path.join(root,name),'');
    await fs.truncate(path.join(root,name),maxFileBytes+1);
    await assert.rejects(call({type:'preview',path:name}),/8 MiB/);
  }
});

test('workspace opens Office and PDF previews from checked bytes while keeping read and search text-only',async t => {
  const {root,call}=await workspace(t);
  const data=pdf('BT /F1 12 Tf 10 100 Td (Budget 42) Tj ET');
  await fs.writeFile(path.join(root,'预算.PDF'),data);
  const result=await call({type:'preview',path:'预算.PDF'});
  assert.equal(result.kind,'office');
  assert.equal(result.format,'pdf');
  assert.equal(result.office.dataUrl,'data:application/pdf;base64,'+data.toString('base64'));
  await fs.writeFile(path.join(root,'文档.docx'),zip({
    'word/document.xml':'<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>财务数据</w:t></w:r></w:p></w:body></w:document>',
  }));
  const doc=await call({type:'preview',path:'文档.docx'});
  assert.equal(doc.kind,'office');
  assert.equal(doc.office.format,'docx');
  assert.match(doc.office.text,/财务数据/);
  await assert.rejects(call({type:'read',path:'文档.docx'}));
  assert.deepEqual((await call({type:'search',mode:'content',query:'财务数据'})).results,[]);
});

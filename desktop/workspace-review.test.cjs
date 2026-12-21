'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {WorkspaceReviews} = require('./workspace-review.cjs');
const {LibraryStore} = require('./library.cjs');

test('mixed index and worktree, overlapping directory scopes, independent notes and interrupted runs',async t=>{
  const temp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-review-store-')));
  const root=path.join(temp,'git'),sub=path.join(root,'sub'),file=path.join(sub,'f.txt');
  await fs.mkdir(sub,{recursive:true});
  const library=new LibraryStore(path.join(temp,'profile'));
  t.after(async()=>{library.close();await fs.rm(temp,{recursive:true,force:true,maxRetries:4});});
  const git=(...args)=>exec('git',['-C',root,...args],{windowsHide:true});
  await git('init');await git('config','core.autocrlf','false');
  await fs.writeFile(file,'first\nsecond\nthird\n');await git('add','.');
  await git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','initial');
  await fs.writeFile(file,'A\nsecond\nthird\n');await git('add','.');
  await fs.writeFile(file,'A\nB\nthird\n');
  const store=new WorkspaceReviews(library);
  const start=(id,cwd)=>store.begin(cwd,{runId:id,chatId:id,harness:'codex'});
  const a=await start('A',sub),b=await start('B',root);
  await fs.writeFile(file,'A\nB\nC\n');
  store.report(a,{path:file,operation:'update',patch:'@@ -3 +3 @@\n-third\n+C'});
  await Promise.all([store.finish(a,['f.txt'],'done'),store.finish(b,['sub/f.txt'],'cancelled')]);
  const read=(id,cwd)=>store.action(cwd,id,{type:'get',runId:id});
  const result=read('A',sub);
  assert.deepEqual(result.prior,[{path:'f.txt',xy:'MM'}],JSON.stringify({note:result.note,root:a.before.root,prefix:a.before.prefix}));
  assert.equal(result.overlap,true);
  assert.ok(result.files[0].sections.find(s=>s.kind==='observed').patch.includes('-third\n+C'));
  assert.equal(read('B',root).files[0].reported,false);
  assert.throws(()=>store.action(root,'B',{type:'get',runId:'A'}));
  assert.deepEqual(store.action(sub,'A',{type:'summary',runId:'A'}),{
    files:[{path:'f.txt',reported:true,linked:true}],limited:result.limited
  });
  assert.throws(()=>store.action(root,'B',{type:'summary',runId:'A'}));
  const note={type:'note',runId:'A',path:'f.txt',section:0,position:2,previous:'',text:'行内'};
  store.action(sub,'A',note);
  assert.throws(()=>store.action(sub,'A',{...note,text:'并行编辑'}),/更新/);
  assert.equal(read('A',sub).notes[0].text,'行内');
  await start('C',sub);
  const restored=new WorkspaceReviews(library);
  assert.equal(restored.action(sub,'C',{type:'list'})[0].outcome,'interrupted');
  restored.dropChat('A');
  assert.equal(restored.action(sub,'A',{type:'list'}).length,0);
  assert.equal(library.database().prepare('SELECT COUNT(*) AS n FROM workspace_review_notes').get().n,0);
});

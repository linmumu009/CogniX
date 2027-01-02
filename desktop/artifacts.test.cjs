'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {LibraryStore} = require('./library.cjs');
const {ArtifactStore, TurnOutputs, sourceURL, turnResult} = require('./artifacts.cjs');
const {statusOf} = require('../renderer/project-thread-state.js');

test('an observed change or a reference alone cannot rescue an empty response',()=>{
  const empty={type:'error',reason:'emptyReply'};
  for (const [evidence,expected] of [['reported','done'],['output','done'],['observed','error'],
    ['reference','error'],['unsupported','error'],[undefined,'done']]) {
    const artifacts=[{id:'item',evidence}];
    assert.equal(turnResult(empty,{artifacts}).type,expected);
    assert.equal(statusOf({status:'done',text:' ',artifacts}),expected);
    assert.equal(statusOf({status:'done',text:'OK',artifacts}),'done');
  }
});
const {launchTurn} = require('./bridge.cjs');
const {pdf} = require('../scripts/office-fixtures.cjs');

async function fixture(t) {
  const temporary = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(temporary,'cognix-artifacts-'));
  const cwd = path.join(dir,'workspace');
  await fs.mkdir(cwd);
  const library = new LibraryStore(path.join(dir,'library'));
  t.after(async () => {
    library.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  return {dir,cwd,library,store:new ArtifactStore(library),turn:new TurnOutputs(cwd)};
}

test('rich PDF bytes stay in checked viewer results and out of turn metadata and sharing',async t => {
  const {store,turn,cwd}=await fixture(t);
  const name='报告.PDF',filename=path.join(cwd,name);
  const bytes=pdf('BT /F1 12 Tf 10 100 Td (Budget 42) Tj ET');
  await fs.writeFile(filename,bytes);
  turn.add(name);
  const {artifacts}=await store.finish(turn);
  const {id}=artifacts[0];
  const view=await store.preview(id);
  assert.equal(view.status,'available');
  assert.equal(view.office.format,'pdf');
  assert.equal(view.office.dataUrl,'data:application/pdf;base64,'+bytes.toString('base64'));
  assert.equal(view.preview.kind,'text');
  assert.match(view.preview.text,/Budget 42/);
  const share=await store.preview(id,{rich:false});
  assert.equal(share.office,undefined);
  assert.deepEqual(share.preview,view.preview);
  assert.deepEqual(artifacts,[{id,name,path:name}]);
  assert.equal(store.lookup(id).office,undefined);
  await fs.rename(filename,path.join(cwd,'old.pdf'));
  await fs.writeFile(filename,bytes);
  const replaced=await store.preview(id);
  assert.equal(replaced.status,'unavailable');
  assert.equal(replaced.office,undefined);
});

test('removing a chat retires only committed artifact metadata, keeping physical output and in-flight results', async t => {
  const {store,turn,cwd} = await fixture(t);
  const saved = ids => ({chats:[{messages:[{artifacts:ids.map(id=>({id}))}]}]});
  store.retainConversationFiles(null,true);
  const output = path.join(cwd,'site.html');
  await fs.writeFile(output,'hello');
  turn.add(output);
  const prior = (await store.finish(turn)).artifacts[0];
  store.siteAddress(prior.id,'https://example.org');
  store.retainConversationFiles(saved([prior.id]));
  const later = (await store.finish(turn)).artifacts[0];
  store.retainConversationFiles(saved([]));
  assert.throws(()=>store.lookup(prior.id),/找不到/);
  assert.equal(store.lookup(later.id).name,'site.html');
  assert.equal(await fs.readFile(output,'utf8'),'hello');
  new ArtifactStore(store.library).retainConversationFiles(saved([]),true);
  assert.throws(()=>store.lookup(later.id),/找不到/);
});

test('each turn records only reported workspace files and its own optional delivery folder', async t => {
  const {cwd,dir,turn,store,library} = await fixture(t);
  const other = new TurnOutputs(cwd);
  await fs.writeFile(path.join(cwd,'source.txt'),'unrelated');
  await fs.writeFile(path.join(cwd,'报告.md'),'# 结果');
  await fs.writeFile(path.join(dir,'outside.txt'),'private');
  await fs.mkdir(turn.outputDirectory,{recursive:true});
  await fs.mkdir(other.outputDirectory,{recursive:true});
  await fs.writeFile(path.join(turn.outputDirectory,'result.csv'),'a,b');
  await fs.writeFile(path.join(other.outputDirectory,'other.csv'),'other turn');
  turn.add(path.join(cwd,'报告.md'));
  turn.add('报告.md');
  turn.add('../outside.txt');
  turn.add('https://example.org/file');
  turn.add('report.txt:stream');
  turn.add('missing.txt');
  const {artifacts,artifactNote} = await store.finish(turn);
  assert.equal(artifactNote,'');
  assert.deepEqual(artifacts.map(f=>f.name),['报告.md','result.csv']);
  library.close();
  const reopened = new ArtifactStore(library);
  const preview = await reopened.preview(artifacts[0].id);
  assert.equal(preview.path,path.join(cwd,'报告.md'));
  assert.equal(preview.canOpen,true);
  assert.equal(preview.preview.text,'# 结果');
  await assert.rejects(reopened.preview(path.join(cwd,'source.txt')),/记录/);
  await fs.rename(preview.path,path.join(cwd,'改名.md'));
  assert.equal((await reopened.preview(artifacts[0].id)).status,'missing');
  await fs.writeFile(preview.path,'different file');
  assert.equal((await reopened.preview(artifacts[0].id)).status,'unavailable');
  await assert.rejects(reopened.act(artifacts[0].id,'open',{}),/替换/);
});

test('published URLs are user records scoped to a registered HTML artifact', async t => {
  const {cwd,turn,store,library} = await fixture(t);
  for (const name of ['first.html','second.htm','notes.txt']) {
    await fs.writeFile(path.join(cwd,name),'contents');
    turn.add(name);
  }
  const {artifacts:[first,second,notes]} = await store.finish(turn);
  assert.equal(store.siteAddress(first.id),'');
  assert.throws(() => store.siteAddress('unknown','https://example.org'),/记录/);
  assert.throws(() => store.siteAddress(notes.id,'https://example.org'),/HTML/);
  for (const forbidden of ['file:///example','//example.org','https://name:pass@example.org']) {
    assert.throws(() => store.siteAddress(first.id,forbidden));
  }
  assert.equal(store.siteAddress(first.id,'https://EXAMPLE.org'),'https://example.org/');
  assert.equal(store.siteAddress(second.id),'');
  library.close();
  await fs.unlink(path.join(cwd,'first.html'));
  assert.equal(store.siteAddress(first.id),'https://example.org/');
  assert.equal(store.siteAddress(first.id,''),'');
  assert.equal(store.siteAddress(first.id),'');
});

test('artifact checks reject directory redirection and hard links even after registration', async t => {
  const {cwd,dir,turn,store} = await fixture(t);
  const nested = path.join(cwd,'reports');
  const external = path.join(dir,'external');
  await fs.mkdir(nested);
  await fs.mkdir(external);
  await fs.writeFile(path.join(nested,'report.txt'),'mine');
  await fs.writeFile(path.join(external,'report.txt'),'other');
  await fs.link(path.join(external,'report.txt'), path.join(cwd,'hard.txt'));
  turn.add('hard.txt');
  turn.add(path.join(nested,'report.txt'));
  const {artifacts} = await store.finish(turn);
  assert.equal(artifacts.length,1);
  await fs.rename(nested,nested + '-old');
  await fs.symlink(external,nested,process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await store.preview(artifacts[0].id)).status,'unavailable');
  await assert.rejects(store.act(artifacts[0].id,'saveAs',{}),/替换/);
  await fs.unlink(nested);
});

test('Save As copies original bytes and unsupported file types cannot be launched', async t => {
  const {cwd,dir,turn,store} = await fixture(t);
  const original = path.join(cwd,'result.cmd');
  const data = Buffer.from([0x00,0x01,0xf0,0xff]);
  await fs.writeFile(original,data);
  turn.add('result.cmd');
  const {artifacts:[{id}]} = await store.finish(turn);
  const preview = await store.preview(id);
  assert.equal(preview.status,'available');
  assert.equal(preview.canOpen,false);
  assert.equal(preview.preview,undefined);
  await assert.rejects(store.act(id,'open',{}),/资源管理器/);
  let shown;
  assert.equal(await store.act(id,'reveal',{reveal:p=>{shown=p;}}),true);
  assert.equal(shown,original);
  assert.equal(await store.act(id,'saveAs',{chooseDestination:async()=>null}),false);
  const destination = path.join(dir,'chosen.bin');
  await fs.writeFile(destination,'previous');
  assert.equal(await store.act(id,'saveAs',{chooseDestination:async name=>{
    assert.equal(name,'result.cmd'); return destination;
  }}),true);
  assert.deepEqual(await fs.readFile(destination),data);
  await fs.unlink(original);
  await assert.rejects(store.act(id,'reveal',{}),/移动或删除/);
});

test('web sources accept only browser URLs without credentials', () => {
  assert.equal(sourceURL('https://example.org/a?q=1#section'),'https://example.org/a?q=1#section');
  for (const url of ['file:///tmp/report.txt','javascript:alert(1)','https://user:p@example.org','\\\\server\\file','mailto:somebody@example.org']) {
    assert.throws(()=>sourceURL(url));
  }
});

test('a coalesced notification cannot register a linked file older than the turn', async t => {
  const {cwd,turn} = await fixture(t);
  const name = 'unchanged.txt';
  const file = path.join(cwd,name);
  await fs.writeFile(file,'old reference');
  const {mtimeNs,birthtimeNs} = await fs.stat(file,{bigint:true});
  turn.startedNs = (mtimeNs > birthtimeNs ? mtimeNs : birthtimeNs) + 1n;
  turn.observed.set(name,name);
  turn.append('[资料](unchanged.txt)');
  await turn.collectLinks();
  assert.equal(turn.paths.size,0);
});

test('shell outputs require both an observed change and a local Markdown link in the answer', async t => {
  const {cwd,dir,turn,store} = await fixture(t);
  const report = path.join(cwd,'weekly report.md');
  const existing = path.join(cwd,'existing.txt');
  await fs.writeFile(existing,'before');
  await fs.writeFile(path.join(cwd,'unchanged.txt'),'old reference');
  await fs.writeFile(path.join(dir,'outside.txt'),'outside');
  // Separate the real writes across filesystem ticks. APFS can batch older
  // events and NTFS timestamps can lag behind the JS clock on immediate writes.
  await new Promise(resolve=>setTimeout(resolve,25));
  turn.watch();
  t.after(()=>turn.stopWatching());
  await new Promise(resolve=>setTimeout(resolve,25));
  await fs.writeFile(report,'delivered');
  await fs.writeFile(existing,'updated');
  await fs.writeFile(path.join(cwd,'background.log'),'noise');
  await fs.writeFile(path.join(cwd,'example.txt'),'not linked');
  turn.append(process.platform === 'win32' ? '[周报](WEEKLY%20' : '[周报](weekly%20');
  turn.append('report.md) [新版](<' + existing + '>) [资料](unchanged.txt) [越界](../outside.txt)\n');
  turn.append('`[示例](example.txt)`\n```markdown\n[示例](example.txt)\n```\n\\[示例](example.txt)');
  const {artifacts} = await store.finish(turn);
  assert.deepEqual(artifacts.map(f=>f.name),['weekly report.md','existing.txt']);
  assert.deepEqual(artifacts[0].links,[process.platform === 'win32' ? 'WEEKLY%20report.md' : 'weekly%20report.md']);
  assert.deepEqual(artifacts[1].links,[existing]);
  assert.equal((await store.preview(artifacts[0].id)).preview.text,'delivered');
});

test('only verified files can complete a zero-exit turn with no assistant text', async t => {
  const {cwd,store} = await fixture(t);
  await fs.writeFile(path.join(cwd,'run'), [
    "const fs = require('node:fs');",
    "if (process.env.FILE === 'yes') fs.writeFileSync('delivered.txt','ok');",
    "if (process.env.FILE === 'yes') console.log(JSON.stringify({type:'record',line:JSON.stringify({type:'item.completed',item:{type:'file_change',status:'completed',changes:[{kind:'add',path:'delivered.txt'}]}})}));",
    "console.log(JSON.stringify({type:'done'}));",
    "process.exitCode = Number(process.env.CODE);",
  ].join('\n'));
  for (const [file,code,expected] of [['yes','0','done'],['no','0','error'],['yes','1','error']]) {
    const outputs = new TurnOutputs(cwd);
    let terminal;
    const turn = launchTurn({executable:process.execPath,env:{...process.env,FILE:file,CODE:code}},
      {runId:'files',prompt:'save report',harness:'codex'},cwd,event=>{
        if (event.type === 'fileChange') outputs.add(event.path);
        else terminal = event;
      });
    await turn.closed;
    const files = await store.finish(outputs);
    assert.equal(turnResult(terminal,files).type,expected);
    assert.equal(files.artifacts.length,file === 'yes' ? 1 : 0);
    assert.equal(turnResult({type:'cancelled'},files).type,'cancelled');
  }
});

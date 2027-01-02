'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {TurnOutputs,turnResult} = require('./artifacts.cjs');
const {deliveryAction,listDeliveries,readDelivery,digest} = require('./artifact-delivery.cjs');
const {profile} = require('../scripts/backup-fixture.cjs');
const {ChatVault} = require('./chat-vault.cjs');
const {PrivacyData} = require('./privacy.cjs');
const {ThreadWorkspaces} = require('./project-thread-workspaces.cjs');
const {resolveTurnFile} = require('./turn-file-actions.cjs');
const {privateFile} = require('./project-private-files.cjs');

async function fixture(t) {
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent,'cognix-delivery-'));
  const cwd = path.join(root,'项目 files');
  await fs.mkdir(cwd);
  const c = await profile(path.join(root,'profile'));
  t.after(async()=>{
    c.library.close();
    if (path.dirname(root)===parent && path.basename(root).startsWith('cognix-delivery-'))
      await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  c.projects.approvedDirectories.add(cwd);
  c.privacy = {prefs:{historyEnabled:true}};
  const initial = {chatId:'A',replyId:'a1',harness:'codex',runId:'r1'};
  function turn(source={}) {return new TurnOutputs(cwd,{...initial,...source});}
  async function save(job,hint) {
    const {chatId,replyId,harness} = job.source;
    const result = await c.artifacts.finish(job);
    const chat = {id:chatId,title:'工作 '+chatId,cwd,harness,headId:replyId,draft:'',messages:[
      {id:'u',role:'user',parentId:null,text:'核对数据'},
      {id:replyId,role:'assistant',parentId:'u',status:'done',harness,text:'报告',...result}]};
    if (hint) chat.messages[1].artifacts.push(hint);
    await c.shared.commit({edits:[{id:chatId,create:chat}]});
    return result.artifacts.map(f=>({chatId,replyId,artifactId:f.id}));
  }
  const name = '评审记录.md', file = path.join(cwd,name);
  const ask = (action,input)=>deliveryAction(c,action,input);
  async function record(text='预算 42 万') {
    await fs.writeFile(file,text);
    const job = turn(); job.add(name);
    const [ref] = await save(job);
    const {digest} = await c.artifacts.preview(ref.artifactId);
    return {...ref,digest};
  }
  return {c,root,cwd,turn,save,record,name,file,ask};
}

test('one writer, another observer and a pre-existing link never share evidence or an author',async t => {
  const {c,turn,save,file,name,cwd,ask} = await fixture(t);
  const writer = turn(), observer = turn({chatId:'B',replyId:'b1',runId:'r2',harness:'claude'});
  const reference = '旧记录.md';
  await fs.writeFile(path.join(cwd,reference),'untouched');
  await new Promise(resolve=>setTimeout(resolve,35));
  writer.watch();observer.watch();
  t.after(()=>{writer.stopWatching();observer.stopWatching();});
  await new Promise(resolve=>setTimeout(resolve,35));
  await fs.writeFile(file,'初稿');
  writer.add(name);
  observer.append('[引用]('+name+') [旧版]('+reference+')');
  const [a] = await save(writer);
  const b = await save(observer);
  assert.equal(b.length,1);
  const items = await ask('inspect',[a,b[0]]);
  assert.deepEqual(items.map(d=>[d.kind,d.chatId,d.harness,d.deliveredAt]),[
    ['reported','A','codex',null],['reference','B','claude',null]]);
  assert.deepEqual(await listDeliveries(c,a),[]);
  assert.deepEqual(await listDeliveries(c,b[0]),[]);
  const delivered = await ask('keep',{...a,digest:digest('初稿')});
  assert.equal(delivered.retained,true);
  assert.deepEqual(await listDeliveries(c,b[0]),[]);
  assert.equal((await ask('inspect',[b[0]]))[0].retained,false);
  assert.equal((await ask('inspect',[{...b[0],artifactId:a.artifactId}]))[0],null);
});

for (const late of [false,true]) test('a '+(late?'late':'missing')+' directory event still permits only a verified reference',async t=>{
  const {c,turn,file,name,cwd}=await fixture(t);
  const reader=turn({chatId:'B',replyId:'b1',runId:'r2',harness:'claude'});
  reader.watch();
  reader.stopWatching();
  // A live watcher may also have delivered nothing at all by the time it closes.
  if (late) reader.watcher={close(){}};
  await new Promise(resolve=>setTimeout(resolve,50));
  await fs.writeFile(file,'初稿');
  await fs.writeFile(path.join(cwd,'private.key'),'no');
  await fs.writeFile(path.join(cwd,'other.txt'),'not mentioned');
  const external=path.join(cwd,'..','external');
  await fs.mkdir(external);
  await fs.writeFile(path.join(external,'copy.md'),'outside');
  await fs.symlink(external,path.join(cwd,'redirect'),process.platform==='win32'?'junction':'dir');
  await fs.writeFile(path.join(cwd,'..','outside.txt'),'outside');
  await fs.link(path.join(cwd,'other.txt'),path.join(cwd,'hard.md'));
  reader.append('[核对]('+name+') [私有](private.key) [外部](../outside.txt) [硬链接](hard.md) [跳转](redirect/copy.md)');
  const result=await c.artifacts.finish(reader);
  assert.deepEqual(result.artifacts.map(f=>[f.name,f.evidence,f.links]),[[name,'reference',[name]]]);
  assert.equal(reader.observed.size,0);
  assert.equal(reader.reports.size,0);
  assert.equal(turnResult({type:'error',reason:'emptyReply'},result).type,'error');
  assert.equal((await c.artifacts.preview(result.artifacts[0].id)).preview.text,'初稿');
});

test('a closed file just ahead of the wall clock can be referenced but never across a recorded turn boundary',async t=>{
  const {c,turn,file,name}=await fixture(t);
  await fs.writeFile(file,'已关闭');
  const {birthtimeNs,mtimeNs,ctimeNs}=await fs.stat(file,{bigint:true});
  const first=[birthtimeNs,mtimeNs,ctimeNs].reduce((a,b)=>a<b?a:b);
  const last=[birthtimeNs,mtimeNs,ctimeNs].reduce((a,b)=>a>b?a:b);
  const reader=turn(),earlier=turn();
  for (const job of [reader,earlier]) {
    job.startedNs=first-1n;
    job.append('[引用]('+name+')');
  }
  earlier.directoryUntil=last;
  t.mock.method(Date,'now',()=>Number(last/1000000n)-(process.platform==='win32'?15:1));
  assert.deepEqual((await c.artifacts.finish(reader)).artifacts.map(f=>f.evidence),['reference']);
  assert.deepEqual((await c.artifacts.finish(earlier)).artifacts,[]);
});

test('a link cannot substitute a later file, future mtime, prior file or a write after a turn boundary',async t=>{
  const {c,turn,file,name,cwd}=await fixture(t);
  await fs.writeFile(path.join(cwd,'old.md'),'older');
  await fs.writeFile(path.join(cwd,'future.md'),'older');
  await new Promise(resolve=>setTimeout(resolve,50));
  const reader=turn(),earlier=turn(),replacement=turn();
  for (const job of [reader,earlier,replacement]) {
    job.watch();job.stopWatching();
    job.append('[新稿]('+name+') [旧](old.md) [时间](future.md)');
  }
  earlier.directoryUntil=earlier.startedNs+1n;
  await new Promise(resolve=>setTimeout(resolve,50));
  await fs.writeFile(file,'初稿');
  const future=new Date(Date.now()+86400000);
  await fs.utimes(path.join(cwd,'future.md'),future,future);
  assert.deepEqual((await c.artifacts.finish(earlier)).artifacts,[]);
  assert.deepEqual((await c.artifacts.finish(reader)).artifacts.map(f=>f.name),[name]);
  const collect=replacement.collectDirectory.bind(replacement);
  replacement.collectDirectory=async()=>{
    await fs.rename(file,file+'.previous');
    await fs.writeFile(file,'同名替换');
    return collect();
  };
  assert.deepEqual((await c.artifacts.finish(replacement)).artifacts,[]);
});

test('every harness uses the same run-scoped evidence without inferring delivery from the output folder',async t=>{
  const {turn,save,ask} = await fixture(t);
  const ids = ['codex','claude','qwen','gemini','stepcode','antigravity','deepseek','zcode'];
  for (const harness of ids) for (const channel of ['stable','preview']) {
    const chatId = harness+'-'+channel;
    const out = turn({chatId,harness,runId:'run-'+chatId});
    await fs.mkdir(out.outputDirectory,{recursive:true});
    await fs.writeFile(path.join(out.outputDirectory,'报告.txt'),chatId);
    const [ref] = await save(out);
    const [evidence] = await ask('inspect',[ref]);
    assert.equal(evidence.kind,'output');
    assert.equal(evidence.harness,harness);
    assert.equal(evidence.deliveredAt,null);
    assert.equal((await ask('mark',{...ref,digest:digest(chatId)})).retained,false);
  }
});

test('an explicit local copy survives restart, edits, movement and replacement; current and retained versions never substitute',async t => {
  const {c,record,file,ask,cwd,root} = await fixture(t);
  const ref = await record();
  const marked = await ask('mark',ref);
  assert.equal(marked.digest,digest('预算 42 万'));
  assert.equal(marked.retained,false);
  await assert.rejects(ask('preview',ref));
  const saved = await ask('keep',ref);
  assert.equal(saved.deliveredAt,marked.deliveredAt);
  assert.equal(saved.size,Buffer.byteLength('预算 42 万'));
  c.library.close();
  assert.equal((await ask('preview',ref)).preview.text,'预算 42 万');
  await fs.writeFile(file,'预算 38 万');
  assert.equal((await c.artifacts.preview(ref.artifactId)).preview.text,'预算 38 万');
  assert.equal((await ask('preview',ref)).preview.text,'预算 42 万');
  const [delivery] = await listDeliveries(c,ref);
  assert.equal(delivery.retained,true);
  assert.equal(delivery.current,false);
  await assert.rejects(readDelivery(c,{...ref,version:'current'}));
  await assert.rejects(readDelivery(c,{...ref,version:'other'}));
  assert.equal((await readDelivery(c,{...ref,version:'snapshot'})).toString(),'预算 42 万');
  await fs.rename(file,path.join(cwd,'old.md'));
  await fs.writeFile(file,'预算 42 万');
  await assert.rejects(readDelivery(c,{...ref,version:'current'}));
  assert.equal((await ask('preview',ref)).preview.text,'预算 42 万');
  c.chooseDestination = async()=>file;
  await assert.rejects(ask('save',ref));
  const destination = path.join(root,'保留副本.md');
  c.chooseDestination = async()=>destination;
  assert.equal(await ask('save',ref),true);
  assert.equal(await fs.readFile(destination,'utf8'),'预算 42 万');
  await assert.rejects(ask('save',ref),/已存在/);
  c.projects.approvedDirectories.clear();
  assert.equal((await ask('preview',ref)).preview.text,'预算 42 万');
  await assert.rejects(ask('forget',ref));
  assert.equal((await ask('forget',saved)).retained,false);
  await assert.rejects(ask('preview',ref));
  assert.deepEqual(await listDeliveries(c,ref),[]);
  assert.equal((await ask('manage')).usage.bytes,0);
});

test('source, history, preview digest, file identity and quota are checked again before saving',async t=>{
  const {c,cwd,record,file,ask} = await fixture(t);
  const ref = await record();
  const chat = c.shared.current.chats[0];
  for (const bad of [{chatId:'B'},{replyId:'a2'},{artifactId:'a2'},{digest:'x'},{digest:'a'.repeat(64)}])
    await assert.rejects(ask('keep',{...ref,...bad}));
  for (const flag of ['temporary','sealed']) {
    chat[flag]=true;await assert.rejects(ask('mark',ref));delete chat[flag];
  }
  c.privacy.prefs.historyEnabled=false;
  await assert.rejects(ask('keep',ref));
  c.privacy.prefs.historyEnabled=true;
  c.projects.approvedDirectories.clear();
  await assert.rejects(ask('mark',ref));
  c.projects.approvedDirectories.add(cwd);
  const second=path.join(cwd,'alias.md');
  await fs.link(file,second);
  await assert.rejects(ask('mark',ref));
  await fs.unlink(second);
  const original=c.artifacts.openHandle.bind(c.artifacts);
  c.artifacts.openHandle=async row=>{const handle=await original(row);c.privacy.prefs.historyEnabled=false;return handle;};
  await assert.rejects(ask('keep',ref));
  c.artifacts.openHandle=original;
  c.privacy.prefs.historyEnabled=true;
  const [first,other]=await Promise.allSettled([ask('keep',ref),ask('keep',ref)]);
  assert.deepEqual([first.status,other.status].sort(),['fulfilled','rejected']);
  assert.equal((await ask('manage')).usage.count,1);
  const db=c.artifacts.database();
  db.prepare('UPDATE turn_file_evidence SET snapshot=? WHERE artifactId=?').run(Buffer.from('tampered'),ref.artifactId);
  await assert.rejects(ask('preview',ref));
  assert.equal((await listDeliveries(c,ref))[0].retained,false);
  c.privacy.prefs.historyEnabled=false;
  await assert.rejects(readDelivery(c,{...ref,version:'current'}));
  await assert.rejects(listDeliveries(c,ref));
  await ask('forget',(await ask('manage')).copies[0]);
  assert.equal((await ask('manage')).usage.count,0);
});

test('private files never get a delivery record; registration and retention remain bounded',async t=>{
  const {c,cwd,turn,save,ask} = await fixture(t);
  const job=turn();
  for (const name of ['.env.local','server.key','test.PEM','id_rsa','.netrc','.npmrc','private.jks',
      'credentials.json','service_account.json','快捷方式.lnk','Jump.Webloc','.env.example']) {
    await fs.writeFile(path.join(cwd,name),'private');
    job.add(name);
  }
  const length = 8*1024*1024;
  const blob = Buffer.alloc(length,64);
  for (const name of ['a','b','c','d','too-large']) {
    await fs.writeFile(path.join(cwd,name),name==='too-large' ? Buffer.alloc(length+1) : blob);
    job.add(name);
  }
  const files=await save(job);
  assert.equal(files.length,5);
  const refs=files.map(file=>({...file,digest:digest(blob)}));
  for (const ref of refs.slice(0,3)) await ask('keep',ref);
  await assert.rejects(ask('keep',refs[3]),/容量/);
  await assert.rejects(ask('keep',refs[4]),/8 MiB/);
  assert.equal((await ask('manage')).usage.bytes,3*length);
  const saved=await c.shared.read();
  c.artifacts.retainConversationFiles(saved,true);
  c.artifacts.retainConversationFiles({chats:[]});
  assert.equal((await ask('manage')).usage.count,0);
  assert.equal((await fs.stat(path.join(cwd,'a'))).size,length);
});

test('private paths are screened consistently across platform separators and isolated Git templates',()=>{
  for (const p of ['conf\\.aws\\credentials','conf/.docker/config.json','a/.kube/config','a/.Git/config',
      'a/.git-credentials','a/secret.txt','a/id_ed25519','a/.env.production','b/app.app/doc.txt']) {
    assert.equal(privateFile(p),true);
    assert.equal(privateFile(p,{allowEnvTemplates:true}),true);
  }
  for (const p of ['.github/policy.md','.gitignore','.gitmodules','.cognix-output/abc/document.pdf'])
    assert.equal(privateFile(p),false);
  for (const p of ['a/.env.example','.env.template','.ENV.SAMPLE']) {
    assert.equal(privateFile(p),true);
    assert.equal(privateFile(p,{allowEnvTemplates:true}),false);
  }
});

test('isolated delivery uses the thread directory, never the same name in the logical project, including after removal',async t=>{
  const {c,cwd,file,name,ask}=await fixture(t);
  const projectId=(await c.projects.change({type:'create',name:'隔离项目',directory:cwd})).projects[0].id;
  const host=new ThreadWorkspaces({data:c.dataDirectory});
  c.projects.threadWorkspaces=host;
  await fs.writeFile(file,'父项目原件');
  const [copy]=await host.prepare({directory:cwd,projectId,mode:'copy',targets:[{chatId:'A',files:[name]}]});
  host.commit([copy.id]);
  const physical=path.join(copy.directory,name);
  await fs.writeFile(physical,'子线程 42 万');
  const ref={chatId:'A',replyId:'a1',harness:'qwen',runId:'isolated-A'};
  const turn=new TurnOutputs(copy.directory,ref);
  turn.add(file);turn.add(name);
  const result=await c.artifacts.finish(turn);
  assert.equal(result.artifacts.length,1);
  const chat={id:ref.chatId,projectId,cwd,title:'隔离线程',harness:'qwen',draft:'',headId:ref.replyId,
    threadWorkspace:{id:copy.id,mode:'copy'},messages:[{role:'user',id:'q',parentId:null,text:'核对'},
      {role:'assistant',id:ref.replyId,parentId:'q',status:'done',text:'完成',...result}]};
  await c.shared.file.write({version:2,chats:[chat],selected:chat.id});
  c.shared.current=await c.shared.file.read();
  const req={chatId:ref.chatId,replyId:ref.replyId,artifactId:result.artifacts[0].id,cwd,projectId};
  const resolve=()=>resolveTurnFile(req,{...c,t:zh=>zh});
  assert.equal((await resolve()).filename,physical);
  await assert.rejects(ask('keep',{...req,digest:digest('父项目原件')}));
  const saved=await ask('keep',{...req,digest:digest('子线程 42 万')});
  assert.equal((await readDelivery(c,{...saved,version:'current'})).toString(),'子线程 42 万');
  await fs.writeFile(physical,'子线程 38 万');
  assert.equal((await c.artifacts.previewFile(await resolve())).preview.text,'子线程 38 万');
  assert.equal(await fs.readFile(file,'utf8'),'父项目原件');
  await host.remove({chat,confirm:true});
  // Matching content in the parent would make a digest-only fallback unsafe.
  await fs.writeFile(file,'子线程 42 万');
  await assert.rejects(resolve());
  await assert.rejects(readDelivery(c,{...saved,version:'current'}));
  const [remaining]=await listDeliveries(c,req);
  assert.equal(remaining.current,false);
  assert.equal(remaining.retained,true);
  assert.equal((await readDelivery(c,{...saved,version:'snapshot'})).toString(),'子线程 42 万');
  assert.equal((await ask('preview',saved)).preview.text,'子线程 42 万');
  await ask('forget',saved);
  assert.deepEqual(await listDeliveries(c,req),[]);
});

test('a second branch retaining a card cannot inherit the copy, even across a failed unlock and source removal',async t=>{
  const {c,record,ask}=await fixture(t);
  const ref=await record('只有原对话可见');
  await ask('keep',ref);
  const branch={...structuredClone(c.shared.current.chats[0]),id:'branch'};
  await c.shared.commit({edits:[{id:branch.id,create:branch}]});
  const other={...ref,chatId:branch.id};
  assert.deepEqual(await ask('inspect',[other]),[null]);
  await assert.rejects(ask('preview',other));
  c.vault=new ChatVault(c);
  const key='branch-phrase';
  await c.vault.lock(ref.chatId,key);
  assert.equal(c.artifacts.lookup(ref.artifactId).name,'评审记录.md');
  assert.equal((await ask('manage')).usage.count,0);
  const file=c.shared.file,write=file.write.bind(file);
  file.write=async()=>{throw new Error('storage offline');};
  await assert.rejects(c.vault.unlock(ref.chatId,key),/storage offline/);
  file.write=write;
  assert.equal(await c.vault.recover(),true);
  assert.equal((await ask('manage')).usage.count,0);
  await c.vault.unlock(ref.chatId,key);
  assert.equal((await ask('preview',ref)).preview.text,'只有原对话可见');
  c.artifacts.retainConversationFiles(c.shared.current,true);
  await c.shared.commit({edits:[{id:ref.chatId,remove:true}]});
  c.artifacts.retainConversationFiles(c.shared.current);
  assert.equal(c.artifacts.lookup(ref.artifactId).name,'评审记录.md');
  assert.equal((await ask('manage')).usage.count,0);
  await assert.rejects(ask('preview',other));
});

test('chat protection encrypts local copies, excludes portable bytes and clears them with history',async t=>{
  const {c,record,ask,root} = await fixture(t);
  const secret='原件密文测试-42';
  const ref=await record(secret);
  await ask('keep',ref);
  c.vault=new ChatVault(c);
  const backup=path.join(root,'portable.json');
  await c.backup.exportFile(backup,{chatId:ref.chatId});
  const json=await fs.readFile(backup,'utf8');
  assert.ok(!json.includes(secret) && !json.includes(Buffer.from(secret).toString('base64')));
  const key='private-phrase';
  await c.vault.lock(ref.chatId,key);
  assert.equal((await ask('manage')).usage.count,0);
  await assert.rejects(ask('preview',ref));
  const database=await fs.readFile(path.join(c.library.directory,'materials.sqlite'));
  assert.equal(database.includes(Buffer.from(secret)),false);
  await c.vault.unlock(ref.chatId,key);
  assert.equal((await ask('preview',ref)).preview.text,secret);
  const privacy=new PrivacyData(c,{resetViews:async()=>{}});
  await privacy.erase('history');
  assert.equal((await ask('manage')).usage.count,0);
  await assert.rejects(ask('preview',ref));
});

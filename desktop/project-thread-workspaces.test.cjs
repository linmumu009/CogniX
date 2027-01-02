'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const exec = require('node:util').promisify(require('node:child_process').execFile);
const {randomUUID} = require('node:crypto');
const {ProjectStore} = require('./projects.cjs');
const {LibraryStore} = require('./library.cjs');
const {ThreadWorkspaces,deliveryPath} = require('./project-thread-workspaces.cjs');

const exists = file=>fs.lstat(file).then(()=>true,error=>{if (error.code !== 'ENOENT') throw error;return false;});
const read = file=>fs.readFile(file,'utf8');
const projectId = randomUUID();
const pair = [{chatId:'chat-A'},{chatId:'chat-B'}];

async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'cognix-threads-')));
  const data = path.join(root,'应用数据');
  const directory = path.join(root,'项目 文件夹');
  const workspace = path.join(data,'workspace');
  await fs.mkdir(workspace,{recursive:true});
  await fs.mkdir(directory);
  const open = ()=>new ThreadWorkspaces({data,workspace});
  const store = open();
  const library = new LibraryStore(data);
  const prepare = (opts={})=>store.prepare({directory,projectId,targets:pair,mode:'copy',...opts});
  const chat = (row,id='chat-A')=>({id,projectId,cwd:directory,threadWorkspace:{
    id:row.id,mode:row.mode,...(row.base && {base:row.base})}});
  const git = async (...args)=>(await exec('git',args,{cwd:directory,windowsHide:true})).stdout.trimEnd();
  const initGit = async ()=>{
    await git('init','-b','main');
    await git('config','user.name','Test');
    await git('config','user.email','test@example.invalid');
    await git('config','core.autocrlf','false');
    await fs.writeFile(path.join(directory,'report.md'),'v1');
    await git('add','report.md');
    await git('commit','-m','initial');
    return git('rev-parse','HEAD');
  };
  t.after(async ()=>{
    library.close();
    if (!path.basename(root).startsWith('cognix-threads-') || await fs.realpath(root) !== root)
      throw new Error('unexpected fixture path');
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  });
  return {root,data,directory,workspace,store,open,prepare,chat,git,initGit,library};
}

test('work copies preserve the project, support independent same-name writes and survive a restart',async t=>{
  const {directory,store,prepare,open,chat} = await fixture(t);
  const name = '文档/预算表.xlsx';
  await fs.mkdir(path.join(directory,'文档'));
  const original = path.join(directory,name);
  await fs.writeFile(original,'42');
  await fs.writeFile(path.join(directory,'private.txt'),'excluded');
  const rows = await prepare({targets:pair.map((row,i)=>({...row,files:[i ? name.replace('/','\\') : name]}))});
  const [left,right] = rows.map(row=>path.join(row.directory,name));
  assert.notEqual(left,right);
  assert.equal(await read(left),'42');
  assert.equal(await read(right),'42');
  assert.deepEqual(rows.map(row=>row.files),[[name],[name]]);
  assert.deepEqual(rows.map(row=>row.bytes),[2,2]);
  assert.equal(await exists(path.join(rows[0].directory,'private.txt')),false);
  await Promise.all([fs.writeFile(left,'38'),fs.writeFile(right,'39')]);
  assert.equal(await read(original),'42');
  assert.equal(await read(left),'38');
  assert.equal(await read(right),'39');
  for (const row of rows) assert.ok((await fs.lstat(path.join(row.directory,'.cognix-output'))).isDirectory());
  const ids = rows.map(r=>r.id);
  store.commit(ids);
  await store.discard(ids);
  const fresh = open();
  await fresh.discard(ids);
  const a = chat(rows[0]);
  assert.equal(await fresh.resolve(a,directory),rows[0].directory);
  await assert.rejects(fresh.resolve({...a,id:'chat-B'},directory));
  await assert.rejects(fresh.resolve({...a,projectId:randomUUID()},directory));
  await assert.rejects(fresh.resolve({...a,threadWorkspace:{...a.threadWorkspace,mode:'git'}},directory));
  await assert.rejects(fresh.resolve({...a,threadWorkspace:{...a.threadWorkspace,unavailable:true}},directory));
  await assert.rejects(fresh.resolve({...a,sealed:true},directory));
  await assert.rejects(fresh.remove({chat:a,confirm:false}));
  await fresh.remove({chat:a,confirm:true});
  assert.equal(await exists(left),false);
  await assert.rejects(fresh.resolve(a,directory),/不会切换/);
  assert.equal(await read(right),'39');
  assert.equal(await read(original),'42');
});

test('copy inputs are explicit and empty by default, with per-target source restrictions',async t=>{
  const {directory,prepare,store} = await fixture(t);
  await fs.writeFile(path.join(directory,'one.md'),'only A');
  const rows = await prepare({targets:[{chatId:'chat-A',files:['one.md']},pair[1]]});
  assert.equal(await read(path.join(rows[0].directory,'one.md')),'only A');
  assert.deepEqual(await fs.readdir(rows[1].directory),['.cognix-output']);
  await store.discard(rows.map(r=>r.id));
  assert.deepEqual(await fs.readdir(store.root),[]);
  assert.deepEqual(await store.inspect({directory}),{git:false,head:'',dirty:false,branches:[]});
  await assert.rejects(prepare({targets:[]}));
  await assert.rejects(prepare({targets:[pair[0],pair[0]]}));
  await assert.rejects(prepare({targets:[...pair,...pair,pair[0]]}));
});

test('same-named deliveries stay in order without accepting folders, mixed inputs, large or extra materials',async t=>{
  const {prepare} = await fixture(t);
  const same = (value)=>({name:'评审.md',data:Buffer.from(value)});
  const merge = (deliveries,files)=>prepare({targets:[{chatId:'merge',deliveries,files}]});
  const [row] = await merge([same('42'),same('38')]);
  assert.equal(row.bytes,4);
  assert.deepEqual(row.files,['inputs/1/评审.md','inputs/2/评审.md']);
  assert.equal(await read(path.join(row.directory,deliveryPath('评审.md',0))),'42');
  assert.equal(await read(path.join(row.directory,deliveryPath('评审.md',1))),'38');
  for (const name of ['../escape.md','C:\\doc.md','x/hidden','id_rsa','hidden.key','.env','a.url'])
    await assert.rejects(merge([{name,data:Buffer.from('x')}]));
  await assert.rejects(merge([same('x')],['x.md']));
  await assert.rejects(merge(Array(9).fill(same('x'))));
  await assert.rejects(merge([{name:'x',data:Buffer.alloc(8*1024**2+1)}]));
  await assert.rejects(merge([{name:'x',data:'text'}]));
});

test('invalid inputs, links, hard links, omitted paths and out-of-bounds selections fail before creating workspaces',async t=>{
  const {root,directory,prepare,store} = await fixture(t);
  const outside = path.join(root,'private.txt');
  await fs.writeFile(outside,'private');
  await fs.link(outside,path.join(directory,'hard'));
  await fs.symlink(root,path.join(directory,'jump'),process.platform === 'win32' ? 'junction' : 'dir');
  await fs.writeFile(path.join(directory,'ok'),'ok');
  const huge = await fs.open(path.join(directory,'huge'),'w');
  await huge.truncate(64*1024**2+1);
  await huge.close();
  const tryFiles = files=>prepare({targets:[{chatId:'chat-A',files:['ok']},{chatId:'chat-B',files}]});
  for (const file of ['hard','jump/private.txt','jump','../private.txt','..\\private.txt',outside,
    '\\\\host\\share','C:\\escape','x:stream','no-file','ok/.','ok/../ok','folder/.env','.ssh/id_rsa',
    'server.pfx','api.key','credentials.json','a.lnk','aux.txt','new.','x\0y','huge','']) {
    await assert.rejects(tryFiles([file]));
  }
  await assert.rejects(tryFiles(['ok','OK']));
  await assert.rejects(tryFiles(Array(65).fill('ok')));
  await assert.rejects(prepare({directory:root}));
  assert.equal(await exists(store.root),false);
  assert.equal(await read(outside),'private');
});

test('missing, moved or substituted registrations do not authorize fallback or deletion',async t=>{
  const {directory,root,store,prepare,chat} = await fixture(t);
  const [a,b] = await prepare();
  store.commit([a.id,b.id]);
  await assert.rejects(store.resolve(chat({...a,id:'../../outside'}),directory));
  await fs.writeFile(path.join(root,'private.txt'),'private');
  await fs.rename(a.directory,a.directory+'-stash');
  await fs.symlink(root,a.directory,process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(store.resolve(chat(a),directory));
  await assert.rejects(store.remove({chat:chat(a),confirm:true}));
  assert.equal(await read(path.join(root,'private.txt')),'private');
  await fs.writeFile(b.directory+'.json',await read(a.directory+'.json'));
  await assert.rejects(store.resolve(chat(b,'chat-B'),directory));
  await assert.rejects(store.remove({chat:chat(b,'chat-B'),confirm:true}));
  assert.equal(await exists(b.directory),true);
});

test('cancelling a pending group preserves a replaced registration and still clears the other workspace',async t=>{
  const {store,prepare} = await fixture(t);
  const [a,b] = await prepare();
  await fs.rename(a.directory+'.json',a.directory+'.original');
  await fs.writeFile(a.directory+'.json','other data');
  await assert.rejects(store.discard([a.id,b.id]),/无法安全清理/);
  assert.equal(await read(a.directory+'.json'),'other data');
  assert.equal(await exists(a.directory),true);
  assert.equal(await exists(b.directory),false);
  assert.equal(await exists(b.directory+'.json'),false);
});

test('ProjectStore resolves managed copies on every access and never turns a deleted copy into a new directory',async t=>{
  const {library,workspace,store} = await fixture(t);
  const projects = new ProjectStore(library,{approvedDirectories:new Set(),threadWorkspaces:store});
  const project = (await projects.change({type:'create',name:'test'})).projects[0];
  const source = {id:'source',projectId:project.id,cwd:''};
  const directory = await projects.runDirectory(source,workspace);
  const [row] = await store.prepare({directory,projectId:project.id,mode:'copy',targets:[pair[0]]});
  store.commit([row.id]);
  const child = {...source,id:'chat-A',threadWorkspace:{id:row.id,mode:'copy'}};
  assert.equal(await projects.runDirectory(child,workspace),row.directory);
  await store.remove({chat:child,confirm:true});
  await assert.rejects(projects.runDirectory(child,workspace));
  assert.equal(await exists(row.directory),false);
  assert.equal(await projects.runDirectory(source,workspace),directory);
});

test('Git baseline selection excludes staged, unstaged, ignored and untracked files, stays detached and preserves source index',async t=>{
  const {directory,store,open,prepare,git,initGit,chat} = await fixture(t);
  const base = await initGit();
  await git('branch','before');
  const file = path.join(directory,'report.md');
  await fs.writeFile(file,'v2');
  await fs.writeFile(path.join(directory,'.gitignore'),'*.ignored\n');
  await git('add','.gitignore','report.md');
  await git('commit','-m','next');
  const head = await git('rev-parse','HEAD');
  await fs.writeFile(file,'staged');
  await git('add','report.md');
  await fs.writeFile(file,'unstaged');
  await fs.writeFile(path.join(directory,'untracked.md'),'untracked');
  await fs.writeFile(path.join(directory,'private.ignored'),'ignored');
  const info = await store.inspect({directory});
  assert.equal(info.head,head);
  assert.equal(info.dirty,true);
  assert.ok(info.branches.some(row=>row.name === 'before' && row.base === base));
  const rows = await prepare({mode:'git',base});
  const [a,b] = rows;
  assert.equal(await read(path.join(a.directory,'report.md')),'v1');
  assert.equal(await read(path.join(b.directory,'report.md')),'v1');
  assert.equal(await exists(path.join(a.directory,'untracked.md')),false);
  assert.equal(await exists(path.join(a.directory,'private.ignored')),false);
  await Promise.all([fs.writeFile(path.join(a.directory,'report.md'),'A'),fs.writeFile(path.join(b.directory,'report.md'),'B')]);
  assert.equal(await read(file),'unstaged');
  assert.equal(await git('show',':report.md'),'staged');
  assert.equal(await git('rev-parse','HEAD'),head);
  assert.equal(await git('-C',a.directory,'rev-parse','--abbrev-ref','HEAD'),'HEAD');
  assert.equal(await git('-C',a.directory,'rev-parse','HEAD'),base);
  store.commit([a.id,b.id]);
  const restarted = open();
  assert.equal(await restarted.resolve(chat(a),directory),a.directory);
  await restarted.remove({chat:chat(a),confirm:true});
  assert.equal(await read(path.join(b.directory,'report.md')),'B');
  await restarted.remove({chat:chat(b,'chat-B'),confirm:true});
  assert.equal((await git('worktree','list','--porcelain')).split(/^worktree /m).length,2);
  assert.equal(await read(file),'unstaged');
});

test('Git rejects stale or synthetic refs, tracked credentials and tampered worktree pointers',async t=>{
  const {directory,store,prepare,git,initGit,chat} = await fixture(t);
  const base = await initGit();
  const asGit = (base,opts)=>prepare({mode:'git',base,...opts});
  for (const ref of ['main','HEAD','--orphan','0'.repeat(40),base.slice(0,7)]) await assert.rejects(asGit(ref));
  await assert.rejects(asGit(base,{targets:[{...pair[0],files:['report.md']}]}));
  const [row] = await asGit(base,{targets:[pair[0]]});
  store.commit([row.id]);
  // Git for Windows marks the pointer hidden. Open in place, without O_CREAT.
  const pointer = await fs.open(path.join(row.directory,'.git'),'r+');
  try {
    await pointer.truncate(0);
    await pointer.writeFile('gitdir: '+path.join(directory,'.git')+'\n');
  } finally {await pointer.close();}
  await assert.rejects(store.resolve(chat(row),directory));
  await assert.rejects(store.remove({chat:chat(row),confirm:true}));
  await fs.writeFile(path.join(directory,'.env'),'private');
  await git('add','-f','.env');
  await git('commit','-m','private');
  await assert.rejects(asGit(base),/基线/);
  await assert.rejects(asGit(await git('rev-parse','HEAD')),/受保护/);
});

test('Git setup skips local filter programs and post-checkout hooks, and discards uncommitted preparations',async t=>{
  const {directory,root,store,prepare,git,initGit} = await fixture(t);
  await initGit();
  await fs.writeFile(path.join(directory,'.gitattributes'),'report.md filter=verify\nsecond.md filter=conditional\n');
  await fs.writeFile(path.join(directory,'second.md'),'second');
  await git('add','.gitattributes','second.md');
  await git('commit','-m','attributes');
  const hooks = path.join(directory,'.git','hooks');
  await git('config','core.hooksPath',hooks);
  const marker = path.join(root,'ran').replaceAll('\\','/');
  const markerScript = 'echo touched > "'+marker+'"';
  await fs.writeFile(path.join(hooks,'post-checkout'),'#!/bin/sh\n'+markerScript+'\nexit 1\n',{mode:0o755});
  await git('config','filter.verify.smudge',markerScript+'; cat');
  await git('config','filter.verify.clean',markerScript+'; cat');
  await git('config','filter.verify.required','true');
  // Includes conditional on the new Git directory need not be visible in
  // the original one. The private checkout must consult its own settings.
  const extra=path.join(root,'conditional.config');
  await git('config','--file',extra,'filter.conditional.smudge',markerScript+'; cat');
  await git('config','includeIf.gitdir:**/.git/worktrees/**.path',extra.replaceAll('\\','/'));
  await fs.writeFile(path.join(directory,'report.md'),'changed');
  const info = await store.inspect({directory});
  assert.ok(info.git);
  const rows = await prepare({mode:'git',base:info.head});
  assert.ok(await git('-C',rows[0].directory,'config','filter.conditional.smudge'));
  assert.equal(await read(path.join(rows[0].directory,'second.md')),'second');
  await store.discard(rows.map(row=>row.id));
  await fs.appendFile(extra,'\n[filter "unhandled name"]\n smudge = cat\n');
  await assert.rejects(prepare({mode:'git',base:info.head,targets:[pair[0]]}),/无法安全读取/);
  assert.deepEqual(await fs.readdir(store.root),[]);
  assert.equal(await exists(path.join(root,'ran')),false);
  assert.equal((await git('worktree','list','--porcelain')).split(/^worktree /m).length,2);
});

test('a partial second registration rolls both Git worktrees back and leaves unrelated worktrees intact',async t=>{
  const {store,root,prepare,git,initGit} = await fixture(t);
  const base = await initGit();
  const sibling = path.join(root,'用户工作树');
  await git('worktree','add','--detach','--',sibling,base);
  const before = await git('worktree','list','--porcelain');
  const original = fs.open;
  let writes = 0;
  t.mock.method(fs,'open',async (file,flags,mode)=>{
    const handle = await original(file,flags,mode);
    if (flags === 'wx' && path.dirname(file) === store.root && file.endsWith('.json') && ++writes === 2) {
      handle.writeFile = async ()=>{
        await handle.write('{');
        throw new Error('simulated ENOSPC');
      };
    }
    return handle;
  });
  await assert.rejects(prepare({mode:'git',base}),/simulated ENOSPC/);
  assert.equal(writes,2);
  assert.deepEqual(await fs.readdir(store.root),[]);
  assert.equal(await git('worktree','list','--porcelain'),before);
  assert.equal(await read(path.join(sibling,'report.md')),'v1');
});

test('two pending batches share a single Git worktree cleanup queue even across stores',async t=>{
  const {directory,store,prepare,git,initGit,open} = await fixture(t);
  const base = await initGit();
  const second=open();
  const left=await prepare({mode:'git',base});
  const right=await second.prepare({directory,projectId,mode:'git',base,
    targets:[{chatId:'chat-C'},{chatId:'chat-D'}]});
  const entries=new Set([...left,...right].map(r=>path.join(r.directory,'.git')));
  const seen=new Set(),read=fs.readFile;
  let active=0,peak=0;
  // Hold a read of the worktree pointer open long enough for another
  // queued operation to get here if it is not actually serialized.
  t.mock.method(fs,'readFile',async(file,...rest)=>{
    if (!entries.has(file) || seen.has(file)) return read(file,...rest);
    seen.add(file);peak=Math.max(peak,++active);
    try {
      await new Promise(resolve=>setTimeout(resolve,100));
      return await read(file,...rest);
    } finally {active--;}
  });
  await Promise.all([store.discard(left.map(r=>r.id)),second.discard(right.map(r=>r.id))]);
  assert.equal(seen.size,4);
  assert.equal(peak,1);
  assert.deepEqual(await fs.readdir(store.root),[]);
  assert.equal((await git('worktree','list','--porcelain')).split(/^worktree /m).length,2);
});

test('cancelling a prepared Git batch keeps later edits and ignored files, but releases clean siblings',async t=>{
  const {directory,store,prepare,git,initGit} = await fixture(t);
  await initGit();
  await fs.writeFile(path.join(directory,'.gitignore'),'*.ignored\n');
  await git('add','.gitignore');
  await git('commit','-m','ignored notes');
  const base=await git('rev-parse','HEAD');
  const rows=await prepare({mode:'git',base,targets:[...pair,{chatId:'C'},{chatId:'D'}]});
  const files=['report.md','notes.ignored','new.md'].map((name,i)=>path.join(rows[i].directory,name));
  for (const file of files) await fs.writeFile(file,'v2');
  await assert.rejects(store.discard(rows.map(r=>r.id)),/无法安全清理/);
  for (const file of files) assert.equal(await read(file),'v2');
  assert.equal(await exists(rows[3].directory),false);
  assert.equal(await read(path.join(directory,'report.md')),'v1');
  assert.equal((await git('worktree','list','--porcelain')).split(/^worktree /m).length,5);
});

test('cancelling prepared document copies never erases edits or unexpected files',async t=>{
  const {directory,store,prepare}=await fixture(t);
  await fs.mkdir(path.join(directory,'资料'));
  const name='资料/预算.md';
  await fs.writeFile(path.join(directory,name),'42');
  const rows=await prepare({targets:[...pair,{chatId:'C'}].map(r=>({...r,files:[name]}))});
  const edited=path.join(rows[0].directory,name),added=path.join(rows[1].directory,'.cognix-output','note.txt');
  await fs.writeFile(edited,'38');
  await fs.writeFile(added,'新文档');
  await assert.rejects(store.discard(rows.map(r=>r.id)),error=>{
    assert.match(error.message,/无法安全清理/);
    for (const row of rows.slice(0,2)) assert.ok(error.message.includes('thread-workspaces/'+row.id));
    assert.ok(!error.message.includes(rows[2].id) && !error.message.includes(directory));
    return true;
  });
  assert.equal(await read(edited),'38');
  assert.equal(await read(added),'新文档');
  assert.equal(await exists(rows[2].directory),false);
  assert.equal(await read(path.join(directory,name)),'42');
});

test('an edit and a replaced registration while queued cannot pass the later Git removal check',async t=>{
  const {store,prepare,initGit}=await fixture(t);
  const rows=await prepare({mode:'git',base:await initGit(),targets:[...pair,{chatId:'C'}]});
  const original=fs.readFile;
  let edited,changed,clean;
  t.mock.method(fs,'readFile',async(file,...args)=>{
    const current=rows.find(r=>file===path.join(r.directory,'.git'));
    if (current && !clean) {
      clean=current;
      const [second,third]=rows.filter(r=>r!==current);
      edited=path.join(second.directory,'report.md');
      changed=third.directory+'.json';
      await fs.writeFile(edited,'保留排队时的修改');
      await fs.writeFile(changed,'另一份记录');
    }
    return original(file,...args);
  });
  await assert.rejects(store.discard(rows.map(r=>r.id)),/无法安全清理/);
  assert.equal(await exists(clean.directory),false);
  assert.equal(await read(edited),'保留排队时的修改');
  assert.equal(await read(changed),'另一份记录');
  assert.equal(await exists(changed.slice(0,-5)),true);
});

test('a document created after preflight survives cancellation cleanup',async t=>{
  const {store,prepare,directory}=await fixture(t);
  await fs.writeFile(path.join(directory,'input.md'),'input');
  const [row]=await prepare({targets:[{chatId:'A',files:['input.md']}]});
  const original=fs.unlink;
  const addition=path.join(row.directory,'added.md');
  t.mock.method(fs,'unlink',async file=>{
    if (file===path.join(row.directory,'input.md')) await fs.writeFile(addition,'late note');
    return original(file);
  });
  await assert.rejects(store.discard([row.id]),/无法安全清理/);
  assert.equal(await read(addition),'late note');
  assert.equal(await read(path.join(directory,'input.md')),'input');
});

test('explicit cleanup refuses a locked Git workspace or new detached user commits',async t=>{
  const {directory,store,chat,prepare,git,initGit} = await fixture(t);
  const base = await initGit();
  const [row] = await prepare({mode:'git',base,targets:[pair[0]]});
  store.commit([row.id]);
  const remove = ()=>store.remove({chat:chat(row),confirm:true});
  await git('worktree','lock','--reason','in use',row.directory);
  await assert.rejects(remove(),/工作树/);
  await git('worktree','unlock',row.directory);
  await git('-C',row.directory,'commit','--allow-empty','-m','user checkpoint');
  const commit = await git('-C',row.directory,'rev-parse','HEAD');
  assert.notEqual(commit,base);
  await assert.rejects(remove(),/工作树/);
  assert.equal(await store.resolve(chat(row),directory),row.directory);
  assert.equal(await git('-C',row.directory,'rev-parse','HEAD'),commit);
  assert.equal(await git('rev-parse','HEAD'),base);
});

test('redirected output and source roots never grant access to a replacement folder',async t=>{
  const {root,directory,store,chat,prepare} = await fixture(t);
  const [a,b] = await prepare();
  store.commit([a.id,b.id]);
  const output = path.join(a.directory,'.cognix-output');
  const outside = path.join(root,'别处');
  await fs.mkdir(outside);
  await fs.rmdir(output);
  await fs.symlink(outside,output,process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(store.resolve(chat(a),directory));
  assert.deepEqual(await fs.readdir(outside),[]);
  await fs.rename(directory,directory+'暂存');
  await fs.mkdir(directory);
  await assert.rejects(store.resolve(chat(b,'chat-B'),directory));
  assert.deepEqual(await fs.readdir(directory),[]);
});

test('each of eight harnesses and both channels resolves to its own copy through ProjectStore',async t=>{
  const {workspace,library,store,directory} = await fixture(t);
  const projects = new ProjectStore(library,{approvedDirectories:new Set([directory]),threadWorkspaces:store});
  const {id} = (await projects.change({type:'create',name:'演示',directory})).projects[0];
  const harnesses = ['codex','claude','gemini','qwen','stepcode','zcode','deepseek','antigravity'];
  await fs.writeFile(path.join(directory,'报告.txt'),'original');
  const seen = new Set();
  for (const channel of ['stable','preview']) {
    for (const offset of [0,4]) {
      const chats = harnesses.slice(offset,offset+4).map(harness=>({
        id:channel+'-'+harness,projectId:id,cwd:directory,harness,channel,
      }));
      const rows = await store.prepare({directory,projectId:id,mode:'copy',
        targets:chats.map(c=>({chatId:c.id,files:['报告.txt']}))});
      store.commit(rows.map(row=>row.id));
      await Promise.all(chats.map(async (chat,i)=>{
        chat.threadWorkspace = {id:rows[i].id,mode:'copy'};
        const cwd = await projects.runDirectory(chat,workspace);
        seen.add(cwd);
        const file = path.join(cwd,'报告.txt');
        assert.equal(await read(file),'original');
        await fs.writeFile(file,chat.id);
      }));
      for (const chat of chats) {
        const cwd = await projects.runDirectory(chat,workspace);
        assert.equal(await read(path.join(cwd,'报告.txt')),chat.id);
      }
    }
  }
  assert.equal(seen.size,16);
  assert.equal(await read(path.join(directory,'报告.txt')),'original');
});

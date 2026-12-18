'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {randomUUID} = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const {SharedConversations} = require('./shared-conversations.cjs');
const {NativeCleanup} = require('./native-cleanup.cjs');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-native-cleanup-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true,maxRetries:5}));
  const root = path.join(directory,'provider-sessions');
  const profile = path.join(root,'a'.repeat(64));
  const profiles = path.join(directory,'harnesses','.profiles');
  const paths = {providerDirectory:root,env:{COGNIX_HARNESS_PROFILE_DIR:profiles}};
  const shared = new SharedConversations({read:async()=>({chats:[]})});
  const {chats} = await shared.read();
  let busy = false;
  const create = () => new NativeCleanup({paths:()=>paths,shared,busy:()=>busy});
  async function write(file,header) {
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,JSON.stringify(header)+'\n');
    return file;
  }
  function transcript(sessionId=randomUUID(),folder=profile) {
    return write(path.join(folder,'projects','workspace',sessionId+'.jsonl'),
      {type:'user',sessionId,isSidechain:false,message:{role:'user',content:'Title api_key=private'}});
  }
  return {directory,root,profile,profiles,paths,shared,chats,create,cleanup:create(),
    setBusy:value=>{busy=value;},write,transcript};
}

test('quarantine and restore only a verified transcript, including after restarting',async t=>{
  const {profile,profiles,chats,create,cleanup,write,transcript} = await fixture(t);
  const sessionId = randomUUID();
  const file = await transcript(sessionId,path.join(profiles,'claude'));
  const original = await fs.readFile(file);
  const account = await write(path.join(profile,'auth.json'),{sessionId});
  const local = {messages:[{text:'keep this chat',sessionId:randomUUID()}]};
  chats.push(local);
  const {files:[row],protectedCount,truncated} = await cleanup.list();
  assert.equal(protectedCount,0);
  assert.equal(truncated,false);
  assert.match(row.token,/^[a-f0-9]{64}$/);
  assert.deepEqual(row,{sessionId,harness:'claude',title:'Title [已隐藏]',size:original.length,updated:row.updated,
    trashed:false,token:row.token});
  await assert.rejects(cleanup.apply({token:row.token,restore:true}),/变化/);
  await assert.rejects(cleanup.apply({token:file,restore:false}),/变化/);
  await assert.rejects(create().apply({token:row.token,restore:false}),/变化/);
  assert.equal(await cleanup.apply({token:row.token,restore:false}),true);
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  assert.deepEqual(await fs.readFile(file+'.cognix-trashed'),original);
  await assert.rejects(cleanup.apply({token:row.token,restore:false}),/变化/);
  const restarted = create();
  const {files:[trash]} = await restarted.list();
  assert.equal(trash.trashed,true);
  assert.equal(trash.sessionId,sessionId);
  assert.equal(await restarted.apply({token:trash.token,restore:true}),true);
  assert.deepEqual(await fs.readFile(file),original);
  await assert.rejects(fs.stat(file+'.cognix-trashed'),{code:'ENOENT'});
  assert.deepEqual(JSON.parse(await fs.readFile(account,'utf8')),{sessionId});
  assert.deepEqual(chats,[local]);
});

test('protect archived, forked, inherited, goal and Qwen preview references and duplicate IDs',async t=>{
  const {root,profile,chats,cleanup,transcript,write} = await fixture(t);
  const [a,b,c,d,e,f,g,h] = Array.from({length:8},()=>randomUUID());
  for (const id of [a,b,c,d,g]) await transcript(id);
  await transcript(g,path.join(root,'b'.repeat(64)));
  for (const id of [e,f]) await write(path.join(profile,'preview',randomUUID(),'projects','ws',id+'.jsonl'),
    {type:'active-leaf',sessionId:id});
  const file = await transcript(h);
  chats.push({archived:true,sessionId:a.toUpperCase(),goalSessionId:d,messages:[
    {sessionId:b,inherited:true},{forkSessionId:c},{sessionId:'qwen-preview-'+randomUUID()+'_'+e},
    {forkSessionId:'qwen-preview-'+f}]});
  const {files,protectedCount} = await cleanup.list();
  assert.equal(protectedCount,8);
  assert.deepEqual(files.map(item=>item.sessionId),[h]);
  chats.push({messages:[],forkSessionId:h});
  await assert.rejects(cleanup.apply({token:files[0].token,restore:false}),/变化/);
  assert.equal((await fs.stat(file)).nlink,1);
});

test('fail closed while chats are locked, running, or unverified',async t=>{
  const {chats,shared,cleanup,setBusy,transcript} = await fixture(t);
  const file = await transcript();
  const {files:[row]} = await cleanup.list();
  const move = () => cleanup.apply({token:row.token,restore:false});
  for (const chat of [{sealed:true,messages:[]},{messages:null},{messages:[{status:'pending'}]}]) {
    chats.push(chat);
    await assert.rejects(move(),/锁定聊天|正在运行/);
    chats.pop();
  }
  for (const active of [shared.leases,shared.handoffs]) {
    active.set('chat',1);
    await assert.rejects(move(),/使用中/);
    active.clear();
  }
  setBusy(true);
  await assert.rejects(move(),/使用中/);
  assert.equal((await fs.stat(file)).nlink,1);
});

test('refuse stale records and destination collisions in either direction',async t=>{
  const {cleanup,transcript} = await fixture(t);
  const file = await transcript(), trash = file+'.cognix-trashed';
  const {files:[first]} = await cleanup.list();
  await fs.appendFile(file,'{}\n');
  await assert.rejects(cleanup.apply({token:first.token,restore:false}),/变化/);
  const {files:[second]} = await cleanup.list();
  await fs.writeFile(trash,'existing');
  await assert.rejects(cleanup.apply({token:second.token,restore:false}),/安全移动/);
  assert.equal(await fs.readFile(trash,'utf8'),'existing');
  await fs.unlink(trash);
  const attempts = await Promise.allSettled([1,2].map(()=>cleanup.apply({token:second.token,restore:false})));
  assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);
  const {files:[third]} = await cleanup.list();
  await fs.writeFile(file,'new transcript');
  await assert.rejects(cleanup.apply({token:third.token,restore:true}),/安全移动/);
  assert.equal(await fs.readFile(file,'utf8'),'new transcript');
  assert.equal((await fs.stat(trash)).nlink,1);
});

test('ignore redirected roots, linked files, unknown layouts and mismatched IDs',async t=>{
  const {directory,root,profile,paths,cleanup,transcript,write} = await fixture(t);
  const external = path.join(directory,'external');
  const outside = await transcript(randomUUID(),path.join(external,'claude'));
  paths.env.COGNIX_HARNESS_PROFILE_DIR = external;
  const linked = await transcript();
  await fs.link(linked,path.join(directory,'hardlink'));
  await fs.symlink(path.join(external,'claude'),path.join(root,'c'.repeat(64)),'junction');
  await write(path.join(profile,'projects','ws',randomUUID()+'.jsonl'),{type:'user',sessionId:randomUUID()});
  await transcript(randomUUID(),path.join(root,'other'));
  assert.deepEqual((await cleanup.list()).files,[]);
  paths.providerDirectory = external;
  await assert.rejects(cleanup.list(),/变化/);
  assert.equal((await fs.stat(outside)).nlink,1);
});

test('never follow a managed directory replaced with an external junction after preview',async t=>{
  const {directory,profile,cleanup,transcript} = await fixture(t);
  const sessionId = randomUUID();
  const original = await transcript(sessionId);
  const {files:[row]} = await cleanup.list();
  const outside = path.join(directory,'moved');
  await fs.rename(profile,outside);
  await fs.symlink(outside,profile,'junction');
  await assert.rejects(cleanup.apply({token:row.token,restore:false}),/变化/);
  assert.equal((await fs.stat(original)).nlink,1);
  await assert.rejects(fs.stat(original+'.cognix-trashed'),{code:'ENOENT'});
});

test('recognized JSONL layouts from managed profiles round-trip without altering bytes',async t=>{
  const {profile,profiles,cleanup,write} = await fixture(t);
  const [codex,step,qwen,preview,gemini] = Array.from({length:5},()=>randomUUID());
  const originals = [
    await write(path.join(profile,'sessions','2026','12','18','rollout-2026-12-18T12-34-56-'+codex+'.jsonl'),
      {type:'session_meta',payload:{id:codex}}),
    await write(path.join(profile,'sessions','2026-12-18T12-34-56-111Z_'+step+'.jsonl'),{type:'session',version:3,id:step}),
    await write(path.join(profile,'projects','ws','chats',qwen+'.jsonl'),
      {type:'user',sessionId:qwen,provenance:'real_user',message:{role:'user',parts:[{text:'Hi'}]}}),
    await write(path.join(profiles,'qwen-native','projects','ws',preview+'.jsonl'),{type:'active-leaf',sessionId:preview}),
    await write(path.join(profile,'.gemini','tmp','ws','chats','session-2026-12-18T12-34-'+gemini.slice(0,8)+'.jsonl'),
      {sessionId:gemini,kind:'main'}),
  ];
  const contents = await Promise.all(originals.map(file=>fs.readFile(file)));
  for (const restore of [false,true]) {
    const {files} = await cleanup.list();
    assert.deepEqual(files.map(item=>item.harness).sort(),['codex','gemini','qwen','qwen','stepcode']);
    for (const file of files) assert.equal(await cleanup.apply({token:file.token,restore}),true);
  }
  assert.deepEqual(await Promise.all(originals.map(file=>fs.readFile(file))),contents);
});

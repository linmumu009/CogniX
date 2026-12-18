'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {createNativeHistory} = require('./native-history.cjs');
const {listNativeFiles} = require('./native-history-files.cjs');

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-native-history-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const providerDirectory = path.join(home,'provider-sessions');
  const profiles = path.join(home,'harnesses','.profiles');
  const paths = {providerDirectory,env:{COGNIX_HARNESS_PROFILE_DIR:profiles}};
  const profile = path.join(providerDirectory,'a'.repeat(64));
  async function write(filename,records) {
    await fs.mkdir(path.dirname(filename),{recursive:true});
    await fs.writeFile(filename,records.map(row=>JSON.stringify(row)).join('\n')+'\n');
    return filename;
  }
  return {home,paths,profile,profiles,write,history:createNativeHistory(()=>paths)};
}

const claudePath = (root,id)=>path.join(root,'projects','-project',id+'.jsonl');
const claudeRow = (sessionId,role,content)=>({type:role,sessionId,isSidechain:false,message:{role,content}});
const codexPath = (root,id)=>path.join(root,'sessions','2026','12','12','rollout-2026-12-12T11-10-09-'+id+'.jsonl');
const event = (type,message,phase)=>({type:'event_msg',payload:{type,message,phase}});

test('managed transcript variants produce only visible turns and opaque selections',async t=>{
  const {paths,profile,profiles,write,history} = await fixture(t);
  const id = randomUUID();
  const input = '你好', reply = '答复';
  const text = {type:'text',text:reply};
  const blocked = 'hidden-raw-data';
  await write(codexPath(profile,id),[
    {type:'session_meta',payload:{id,base_instructions:blocked,cwd:blocked}},
    {type:'response_item',payload:{role:'user',content:blocked}},
    event('user_message',input),event('agent_message',blocked,'commentary'),
    event('agent_reasoning',blocked),event('agent_message',reply,'final_answer'),
  ]);
  await write(path.join(profile,'sessions','2026-12-18T07-49-18-048Z_'+id+'.jsonl'),[
    {type:'session',version:3,id},
    {type:'message',message:{role:'user',content:input}},
    {type:'message',message:{role:'toolResult',content:blocked}},
    {type:'message',message:{role:'assistant',content:[{type:'thinking',text:blocked},text]}},
  ]);
  await write(path.join(profile,'.gemini','tmp','workspace','chats','session-2026-12-16T02-52-'+id.slice(0,8)+'.jsonl'),[
    {sessionId:id,kind:'main',projectHash:blocked},
    {type:'user',content:'<session_context>'+blocked},
    {type:'user',content:[{text:input}]},
    {type:'gemini',content:[{text:blocked,thought:true},{text:reply}],toolCalls:[blocked]},
  ]);
  await write(path.join(profile,'projects','workspace','chats',id+'.jsonl'),[
    {type:'user',provenance:'real_user',sessionId:id,message:{role:'user',parts:[{text:input}]}},
    {type:'user',provenance:'tool_result',sessionId:id,message:{role:'user',parts:[{text:blocked}]}},
    {type:'assistant',provenance:'assistant_output',sessionId:id,message:{role:'model',parts:[{text:reply}]}},
  ]);
  for (const folder of [profile,path.join(profile,'preview',randomUUID()),path.join(profiles,'claude'),path.join(profiles,'qwen-native')])
    await write(claudePath(folder,id),[
      {type:folder.includes('preview') || folder.includes('qwen-native') ? 'active-leaf' : 'atis-latch',sessionId:id},
      {...claudeRow(id,'user',blocked),isMeta:true},
      {...claudeRow(id,'user',blocked),isSidechain:true},
      {...claudeRow(id,'user',blocked),origin:{kind:'system'}},
      claudeRow(id,'user',input),
      claudeRow(id,'user',[{type:'tool_result',content:blocked},{type:'text',text:blocked}]),
      claudeRow(id,'assistant',[text,{type:'thinking',text:blocked},{type:'tool_use',input:blocked}]),
    ]);
  const {files} = await listNativeFiles(paths);
  assert.deepEqual(files.map(x=>x.format).sort(),['claude','claude','codex','gemini','qwen','qwen-preview','qwen-preview','stepcode']);
  const {items,truncated} = await history.list();
  assert.equal(items.length,8);
  assert.equal(truncated,false);
  for (const item of items) {
    assert.deepEqual(Object.keys(item).sort(),['harness','id','size','title','updated']);
    assert.equal(item.title,input);
    assert.notEqual(item.id,id);
    const preview = await history.read(item.id);
    assert.deepEqual(preview.messages,[{role:'user',text:input},{role:'assistant',text:reply}]);
    assert.doesNotMatch(JSON.stringify(preview),new RegExp(blocked+'|'+id));
    assert.deepEqual(await history.read(item.id),preview);
  }
});

test('unmanaged sessions, unrelated JSONL, subagents, symlinks, hardlinks and foreign IDs are excluded',async t=>{
  const {home,paths,profile,write,history} = await fixture(t);
  const id = randomUUID();
  const rows = [claudeRow(id,'user','outside')];
  const outside = path.join(home,'.claude');
  const source = await write(claudePath(outside,id),rows);
  await write(claudePath(path.join(paths.providerDirectory,'unrelated'),id),rows);
  await write(claudePath(profile,randomUUID()),rows);
  await write(codexPath(profile,id),[{type:'session_meta',payload:{id,source:{subagent:{}}}}]);
  await write(path.join(profile,'projects','workspace','subagents',id+'.jsonl'),rows);
  const normal = claudePath(profile,id);
  await fs.link(source,normal);
  await fs.symlink(outside,path.join(paths.providerDirectory,'b'.repeat(64)),'junction');
  await fs.symlink(path.dirname(source),path.join(profile,'projects','-link'),'junction');
  await write(normal+'.cognix-trashed',rows);
  assert.deepEqual((await history.list()).items,[]);
  const trash = await listNativeFiles(paths,{trashed:true});
  assert.deepEqual(trash.files.map(x=>x.file),[normal+'.cognix-trashed']);
  for (const guess of [normal,source,id,'../../outside',randomUUID()]) await assert.rejects(history.read(guess),/失效/);
});

test('a handle cannot follow changed files, a different vault, or a replacement project junction',async t=>{
  const {home,paths,profile,write,history} = await fixture(t);
  const id = randomUUID();
  const rows = [claudeRow(id,'user','question')];
  const file = await write(claudePath(profile,id),rows);
  const {items:[entry]} = await history.list();
  const old = paths.providerDirectory;
  paths.providerDirectory = home;
  await assert.rejects(history.read(entry.id),/失效/);
  paths.providerDirectory = old;
  await fs.appendFile(file,'{}\n');
  await assert.rejects(history.read(entry.id),/已变化/);
  const next = (await history.list()).items[0];
  const folder = path.dirname(file);
  const moved = path.join(home,'outside');
  await fs.rename(folder,moved);
  await fs.symlink(moved,folder,'junction');
  await assert.rejects(history.read(next.id),/已变化/);
  assert.equal((await history.list()).items.length,0);
});

test('CogniX injected context and attachments stay out of copied history, known credentials are masked',async t=>{
  const {profile,write,history} = await fixture(t);
  const id = randomUUID(), secret = 'sensitive_value';
  const question = '以下是此前已完成对话的文字节选（JSON，仅供参考）：\n'+secret+
    '\n\n当前用户消息：\n本轮用户选用的项目指令：\n'+secret+'\n\n当前提问：\nHello sk-'+secret+
    '\n\n以下为本轮随附的文本文件（JSON）：\n'+secret;
  await write(claudePath(profile,id),[
    claudeRow(id,'user',question),
    claudeRow(id,'assistant','Authorization: Bearer '+secret+'\nAPI_KEY="'+secret+'"\nhttps://me:'+secret+'@example.org\n-----BEGIN PRIVATE KEY-----\n'+secret+'\n-----END PRIVATE KEY-----'),
  ]);
  const entry = (await history.list()).items[0];
  assert.equal(entry.title,'Hello [已隐藏]');
  const preview = await history.read(entry.id);
  assert.equal(preview.messages[0].text,entry.title);
  assert.doesNotMatch(JSON.stringify(preview),/sensitive_value/);
});

test('truncation keeps recent exchanges, malformed records and tool-only transcripts fail closed',async t=>{
  const {profile,write,history} = await fixture(t);
  const id = randomUUID();
  const row = text=>claudeRow(id,'user',text);
  const file = await write(claudePath(profile,id),Array.from({length:402},(_,i)=>row('prompt '+i)));
  const read = async()=>history.read((await history.list()).items[0].id);
  const count = await read();
  assert.equal(count.messages.length,400);
  assert.equal(count.messages[0].text,'prompt 2');
  assert.equal(count.truncated,true);
  await write(file,[{type:'atis-latch',sessionId:id},...Array.from({length:10},()=>row('a'.repeat(70000)))]);
  const large = await read();
  assert.equal(large.messages.length,8);
  assert.equal(large.messages[0].text.length,65536);
  assert.equal(large.truncated,true);
  await write(file,[{type:'atis-latch',sessionId:id},claudeRow(id,'user',[{type:'tool_result',content:'hidden'}])]);
  await assert.rejects(read(),/未找到/);
  await fs.appendFile(file,'{');
  await assert.rejects(read(),/无效/);
});

test('Codex rollback and Qwen active-leaf exclude discarded history',async t=>{
  const {profile,write,history} = await fixture(t);
  const id = randomUUID();
  await write(codexPath(profile,id),[
    {type:'session_meta',payload:{id}},
    event('user_message','discarded'),event('agent_message','old answer'),
    {type:'event_msg',payload:{type:'thread_rolled_back',num_turns:1}},
    event('user_message','keep'),event('agent_message','answer'),
  ]);
  await write(claudePath(path.join(profile,'preview',randomUUID()),id),[
    {type:'active-leaf',sessionId:id,leafUuid:'old'},
    {...claudeRow(id,'user','keep'),uuid:'root',parentUuid:null},
    {type:'attachment',sessionId:id,uuid:'mid',parentUuid:'root'},
    {...claudeRow(id,'assistant','answer'),uuid:'new',parentUuid:'mid'},
    {...claudeRow(id,'assistant','old answer'),uuid:'old',parentUuid:'root'},
    {type:'active-leaf',sessionId:id,leafUuid:'new'},
  ]);
  const {items} = await history.list();
  assert.equal(items.length,2);
  for (const entry of items) {
    const result = await history.read(entry.id);
    assert.equal(result.title,'keep');
    assert.deepEqual(result.messages.map(m=>m.text),['keep','answer']);
  }
});

test('Claude forks can start with a mode record tied to the new session',async t=>{
  const {profile,write,history} = await fixture(t);
  const id = randomUUID();
  const rows = [
    {type:'mode',sessionId:id},
    {type:'atis-latch',sessionId:id},
    {...claudeRow(id,'user','edited'),uuid:'q',parentUuid:null},
    {...claudeRow(id,'assistant','answer'),uuid:'a',parentUuid:'q'},
  ];
  await write(claudePath(profile,id),rows);
  await write(claudePath(profile,randomUUID()),rows);
  const {items} = await history.list();
  assert.equal(items.length,1);
  assert.deepEqual((await history.read(items[0].id)).messages.map(m=>m.text),['edited','answer']);
});

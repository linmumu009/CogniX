'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {parse} = require('jsonc-parser');
const {TaskPresets} = require('./task-presets.cjs');
const {ExtensionCenter,managementPaths,profileKey,workspaceKey} = require('./extension-center.cjs');
const {providerEnvironment,providerProfile} = require('./provider-runtime.cjs');
const {nativeAssistants} = require('./native-assistants.cjs');

async function directory(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-extension-test-'));
  t.after(() => fs.rm(dir,{recursive:true,force:true,maxRetries:3}));
  return dir;
}

test('custom presets survive restart and overlapping edits require the current revision',async t => {
  const file = path.join(await directory(t),'presets.json');
  const presets = new TaskPresets(file);
  const [a,b] = await Promise.all(['A','B'].map(name => presets.save({name,harness:'codex',prompt:name})));
  const first = a.at(-1);
  assert.deepEqual(b.slice(-2).map(row => row.name),['A','B']);
  await presets.save({...first,prompt:'new'});
  await assert.rejects(presets.remove(first),/已变化/);
  await assert.rejects(presets.remove(a[0]),/已变化/);
  const fresh = (await new TaskPresets(file).list()).find(row => row.id === first.id);
  assert.equal(fresh.prompt,'new');
  await presets.remove(fresh);
  assert.equal((await presets.list()).some(row => row.id === first.id),false);
});

test('native assistant previews use the current CLI home and workspace, including declared tool restrictions',async t => {
  const root = await directory(t);
  for (const h of ['gemini','qwen']) {
    const cwd = path.join(root,'project'), base = path.join(cwd,'.'+h);
    const env = {GEMINI_CLI_HOME:path.join(root,'account'), QWEN_HOME:path.join(root,'account','.qwen')};
    await fs.mkdir(path.join(base,'agents'),{recursive:true});
    await fs.writeFile(path.join(base,'agents','review.md'),'---\nname: file-review\ndescription: >\n  Review a supplied file\ntools: [read_file]\ndisallowedTools: [write_file]\n---\nStudy the document.');
    await fs.writeFile(path.join(base,'agents','broken.md'),'no header');
    if (h === 'gemini') await fs.writeFile(path.join(base,'settings.json'),'{"agents":{"overrides":{"file-review":{"enabled":false}}}}');
    const {items,notices} = await nativeAssistants(h,env,cwd);
    assert.equal(items.length,1);assert.equal(notices.length,1);
    assert.equal(items[0].promptPreview,'Study the document.');
    assert.ok(items[0].permissions.join('').includes('read_file'));
    assert.equal(items[0].enabled,h === 'gemini' ? false : null);
  }
});

test('extension inspection selects the same provider home without handing model credentials to the manager',async t => {
  const dir = await directory(t);
  const paths = {providerDirectory:dir,env:{GEMINI_API_KEY:'secret',ACCESS_TOKEN:'secret',USERPROFILE:dir,
    COGNIX_HARNESS_DIR:'valid',CODEX_HOME:'default'}};
  const connection = {id:'sample',name:'sample',baseUrl:'https://example.com/v1',revision:'2',protocol:'openai-responses'};
  const {home} = providerProfile(paths,'codex','model',connection);
  const management = managementPaths(paths,home).env;
  assert.deepEqual(management,{USERPROFILE:dir,COGNIX_HARNESS_DIR:'valid',CODEX_HOME:home.CODEX_HOME});
  assert.equal(providerEnvironment(paths,'codex','model',{...connection,apiKey:'run-secret'}).CODEX_HOME,management.CODEX_HOME);
  assert.notEqual(providerProfile(paths,'codex','second',connection).home.CODEX_HOME,management.CODEX_HOME);

  const chat = {id:'chat',harness:'codex',providerId:'sample',providerRevision:'2',model:'model'};
  const center = new ExtensionCenter({bridge:() => paths,read:() => ({chats:[chat]}),runDirectory:() => dir,
    installed:() => [{id:'codex',available:true,version:'0.117.0',versionVerified:true}],
    providerList:() => [{...connection,models:[{id:'model'}]}],isRunning:profile => profile === profileKey(chat)});
  await assert.rejects(center.change({chatId:'chat',harness:'codex'},{type:'remove',id:'mcp:x',scopeKey:'stale'}),/范围已变化/);
  chat.providerRevision='old';
  await assert.rejects(center.list({chatId:'chat',harness:'codex'}),/模型连接已变化/);
});

test('workspace assistant mutations use the approved chat directory across provider connections',async t => {
  const base = await directory(t), cwd = path.join(base,'one'), peer = path.join(base,'two');
  await Promise.all([cwd,peer].map(dir => fs.mkdir(dir)));
  const chat = {id:'a',harness:'gemini',model:'first',providerId:'custom',providerRevision:'1'};
  const sibling = {...chat,id:'b',model:'second'};
  const context = {chatId:'a',harness:'gemini'};
  let running = true;
  const center = new ExtensionCenter({bridge:()=>({providerDirectory:path.join(base,'profiles'),env:{HOME:base,USERPROFILE:base}}),
    read:()=>({chats:[chat,sibling]}),runDirectory:record=>record.id === 'a' ? cwd : peer,
    installed:()=>[{id:'gemini',available:true,versionVerified:true}],
    providerList:()=>[{id:'custom',name:'Test',revision:'1',baseUrl:'https://example.test/v1beta',protocol:'gemini',models:[{id:'first'},{id:'second'}]}],
    isRunning:()=>false,isWorkspaceRunning:key=>running && key===workspaceKey('gemini',cwd)});
  const record = await center.list(context);
  assert.equal(record.workspace,cwd);
  assert.ok(record.addKinds.includes('agent'));
  const add = {type:'add',kind:'agent',name:'local_reader',description:'Read locally',prompt:'Read.',tools:['read_file'],scopeKey:record.scopeKey};
  await assert.rejects(center.change(context,add),/本工作区/);
  running=false;
  const saved = await center.change(context,add);
  assert.equal(saved.items.find(row=>row.name===add.name).scope,'workspace');
  const peerContext = {...context,chatId:'b'};
  assert.equal((await center.list(peerContext)).items.some(row=>row.name===add.name),false);
  await assert.rejects(center.change(peerContext,add),/范围已变化/);
  // Switching the original turn's provider profile keeps the workspace file.
  chat.model='second';
  const switched=await center.list(context);
  assert.notEqual(switched.scopeKey,record.scopeKey);
  assert.ok(switched.items.some(row=>row.name===add.name));
});

test('restarting routed Gemini and Qwen preserves native extension config and comments without copying across profiles',async t => {
  const root = await directory(t);
  const paths = {providerDirectory:root,env:{}};
  for (const harness of ['gemini','qwen']) {
    const gemini = harness === 'gemini';
    const connection = {id:'a',revision:'1',protocol:gemini ? 'gemini' : 'openai-chat',
      baseUrl:gemini ? 'https://example.com/v1beta' : 'https://example.com/v1',apiKey:'secret'};
    const filename = conn => path.join(providerProfile(paths,harness,'model',conn).directory,gemini ? '.gemini' : '','settings.json');
    providerEnvironment(paths,harness,'model',connection);
    const file = filename(connection);
    const text = '{\n// local tool settings\n"mcpServers":{"local":{"command":"example"}},\n"mcp":{"excluded":["disabled"]},\n}';
    await fs.writeFile(file,text);
    providerEnvironment(paths,harness,'model',connection);
    const result = await fs.readFile(file,'utf8');
    assert.ok(result.includes('// local tool settings'));
    assert.equal(parse(result,[],{allowTrailingComma:true}).mcpServers.local.command,'example');
    assert.ok(!result.includes('secret'));
    providerEnvironment(paths,harness,'model',connection);
    assert.equal(await fs.readFile(file,'utf8'),result);
    const another = {...connection,id:'b'};
    providerEnvironment(paths,harness,'model',another);
    assert.ok(!((await fs.readFile(filename(another),'utf8')).includes('mcpServers')));
    await fs.writeFile(file,'invalid config');
    assert.throws(() => providerEnvironment(paths,harness,'model',connection),/格式无效/);
    assert.equal(await fs.readFile(file,'utf8'),'invalid config');
  }
});

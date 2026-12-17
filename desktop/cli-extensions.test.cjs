'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {parse} = require('jsonc-parser');
const {cliExtensions} = require('./cli-extensions.cjs');

async function fixture(t,h) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-cli-extensions-'));
  t.after(() => fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const cwd = path.join(root,'project'), user = path.join(root,'home','.'+h), env = {
    HOME:path.join(root,'home'),USERPROFILE:path.join(root,'home'),GEMINI_CLI_HOME:path.join(root,'home'),
    QWEN_HOME:user,STEP_CODING_AGENT_DIR:path.join(user,'agent'),
  };
  await fs.mkdir(cwd);await fs.mkdir(user,{recursive:true});
  // Any accidental CLI execution in a passive inventory or JSON setting edit fails.
  return {user,cwd,do:op=>cliExtensions(h,{executable:path.join(root,'never-run'),env},cwd,op)};
}
test('native configuration mutations preserve JSONC, route secrets and independent concurrent MCP entries',async t=>{
  const f = await fixture(t,'qwen'), filename = path.join(f.user,'settings.json');
  await fs.writeFile(filename,'\uFEFF{\n // existing user settings\n "security":{"auth":{"token":"sensitive-value"}},\n}\n');
  const add = name => f.do({type:'add',kind:'mcp',name,transport:'stdio',command:'node',args:['--version']});
  await Promise.all([add('alpha'),add('beta')]);
  const catalog = await f.do({type:'list'}), item = catalog.items.find(r=>r.name==='alpha');
  const persisted = await fs.readFile(filename,'utf8');
  assert.match(persisted,/^\uFEFF/);assert.match(persisted,/existing user settings/);
  assert.ok(parse(persisted.slice(1)).mcpServers.beta); assert.doesNotMatch(JSON.stringify(catalog),/sensitive-value|--version/);
  await assert.rejects(add('alpha'),/同名/);
  assert.equal((await f.do({type:'disable',id:item.id})).items.find(r=>r.id===item.id).enabled,false);
  assert.equal((await f.do({type:'enable',id:item.id})).items.find(r=>r.id===item.id).enabled,true);
  assert.equal((await f.do({type:'remove',id:item.id})).items.some(r=>r.id===item.id),false);
  assert.match(await fs.readFile(filename,'utf8'),/sensitive-value/);
});
test('invalid native configuration and malformed endpoints cannot change the prior settings',async t=>{
  const f = await fixture(t,'gemini'), settings = path.join(f.user,'settings.json');
  for (const url of ['file:///data','https://user:secret@host','https://example.invalid/?token=private']) {
    await assert.rejects(f.do({type:'add',kind:'mcp',name:'server',transport:'http',url}),/HTTP/);
  }
  await fs.writeFile(settings,'{invalid user edits');
  await assert.rejects(f.do({type:'add',kind:'mcp',name:'valid',transport:'stdio',command:'node',args:[]}),/修复/);
  assert.equal(await fs.readFile(settings,'utf8'),'{invalid user edits');
});
test('workspace override, MCP filters, installed extension trust and hook commands stay separate in the inventory',async t=>{
  const f = await fixture(t,'gemini'), global = path.join(f.user,'settings.json');
  await fs.writeFile(global,JSON.stringify({mcpServers:{duplicate:{command:'test'},filtered:{httpUrl:'https://example.invalid',headers:{private:'sensitive-value'}}},
    hooks:{BeforeAgent:[{hooks:[{command:'sensitive-command'}]}]},mcp:{excluded:['filtered']}}));
  const ws = path.join(f.cwd,'.gemini');await fs.mkdir(ws);
  await fs.writeFile(path.join(ws,'settings.json'),JSON.stringify({mcpServers:{duplicate:{command:'workspace'}}}));
  const extDir = path.join(f.user,'extensions','managed');await fs.mkdir(extDir,{recursive:true});
  await fs.writeFile(path.join(extDir,'gemini-extension.json'),JSON.stringify({name:'managed',version:'3.4',mcpServers:{inside:{command:'private-executable'}}}));
  await fs.writeFile(path.join(extDir,'..','extension-enablement.json'),JSON.stringify({managed:{overrides:['!/*']}}));
  const {items} = await f.do({type:'list'});
  assert.equal(items.filter(i=>i.name==='duplicate').length,2);
  assert.equal(items.find(i=>i.name==='duplicate' && i.source===global).enabled,false);
  assert.equal(items.find(i=>i.name==='filtered').enabled,false);
  assert.equal(items.find(i=>i.name==='managed').enabled,false);
  assert.equal(items.find(i=>i.name==='inside').enabled,false);
  assert.equal(items.find(i=>i.kind==='hook').name,'BeforeAgent');
  assert.doesNotMatch(JSON.stringify(items),/private-executable|sensitive-command|sensitive-value/);
});
test('Step MCP and package inventory reads native TOML with no execution or secret exposure',async t=>{
  const f = await fixture(t,'stepcode');
  await fs.writeFile(path.join(f.user,'config.toml'),'packages=["../local-package"]\n[mcp_servers.fixture]\ncommand="private.exe"\nargs=["token"]\n[mcp_servers.fixture.env]\nSECRET="sensitive-value"\n');
  const project = path.join(f.cwd,'.stepcode');await fs.mkdir(project);
  await fs.writeFile(path.join(project,'config.toml'),'[mcp_servers.project]\nurl="https://host.invalid/api?token=private"\n');
  const {items} = await f.do({type:'list'});
  assert.ok(items.find(i=>i.name==='fixture').actions.includes('remove'));
  assert.deepEqual(items.find(i=>i.name==='project').actions,[]);
  assert.ok(items.find(i=>i.name==='local-package'));
  assert.doesNotMatch(JSON.stringify(items),/private.exe|host.invalid|sensitive-value/);
});

const {ExtensionCenter} = require('./extension-center.cjs');
const {providerProfile} = require('./provider-runtime.cjs');

async function inventory(t,harness,version) {
  const {user,cwd} = await fixture(t,harness);
  const home = path.dirname(user);
  const paths = {providerDirectory:path.join(home,'profiles'),executable:path.join(home,'never-run'),env:{
    HOME:home,USERPROFILE:home,QWEN_HOME:user,GEMINI_CLI_HOME:home,CODEX_HOME:user,
    STEP_CODING_AGENT_DIR:path.join(user,'agent'),
  }};
  const info = {id:harness,available:true,version,versionVerified:false};
  const context = {chatId:'test',harness};
  const chat = {id:'test',harness};
  const provider = {id:'provider',name:'Fixture',revision:'1',baseUrl:'https://example.com/v1',
    protocol:'openai-responses',models:[{id:'test'}]};
  const center = new ExtensionCenter({bridge:()=>paths,read:()=>({chats:[chat]}),runDirectory:()=>cwd,
    installed:()=>[info],providerList:()=>[provider],isRunning:()=>false});
  const save = async (file,contents)=>{
    await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,contents);
  };
  return {user,cwd,paths,chat,provider,info,save,list:()=>center.list(context),change:op=>center.change(context,op)};
}

for (const [h,versions] of Object.entries({
  codex:['0.178.0','0.180.0-alpha.2'],gemini:['0.74.0','0.75.0-preview.0'],
  qwen:['0.30.0','0.30.3'],stepcode:['0.2.0'],
})) test(h+' extension declarations stay read-only on newer releases and previews',async t=>{
  const {info,user,cwd,list,change,save}=await inventory(t,h,versions[0]);
  const workspace=path.join(cwd,'.'+h);
  const native=h==='codex' || h==='stepcode';
  const config=path.join(user,native?'config.toml':'settings.json');
  const source=native ? '[mcp_servers.example]\ncommand="private-exe"\nargs=["secret-token"]\n' :
    '{"mcpServers":{"example":{"command":"private-exe","args":["secret-token"]}}}';
  await save(config,source);
  await save(path.join(workspace,'skills','review','SKILL.md'),'---\nname: review\ndescription: Local skill\n---\nprivate instruction');
  const expected=['mcp','skill'];
  if (h==='codex') {
    await save(path.join(workspace,'config.toml'),'[plugins."sample@local"]\nenabled=true\n[agents.helper]\nconfig_file="no-read.toml"');
    await save(path.join(workspace,'hooks.json'),'{"hooks":{"PreToolUse":[{"hooks":[{"command":"private-exe"}]}]}}');
    await save(path.join(user,'agents','fixture.toml'),'name="fixture"\ndescription="Local agent"\ndeveloper_instructions="private instruction"');
    expected.push('agent','agent','plugin','hook');
  } else if (h==='stepcode') {
    await save(path.join(workspace,'extensions','noop.js'),'throw Error("private-exe")');
    expected.push('extension');
  } else {
    await save(path.join(workspace,'agents','reviewer.md'),'---\nname: reviewer\ndescription: Reviewer\n---\nprivate instruction');
    await save(path.join(user,'extensions','test',h+'-extension.json'),'{"name":"test","version":"1.0"}');
    expected.push('agent','extension');
  }
  for (const version of versions) {
    info.version=version;
    const catalog=await list();
    assert.equal(catalog.version,version);
    assert.equal(catalog.manageable,false);
    assert.equal(catalog.readOnly,true);
    assert.deepEqual(catalog.addKinds,[]);
    assert.deepEqual(catalog.items.map(item=>item.kind).sort(),expected.sort());
    assert.ok(catalog.items.every(item=>item.discovery==='local' && !item.actions.length && item.enabled===null));
    assert.doesNotMatch(JSON.stringify(catalog),/private-exe|secret-token|private instruction|insertText|definition|promptPreview|qwenSettings/);
    for (const type of ['add','edit','remove','install','reconnect','enable','authorize','acknowledge']) {
      await assert.rejects(change({type,kind:['edit','acknowledge'].includes(type)?'agent':'mcp',name:'new',
        id:catalog.items[0].id,scopeKey:catalog.scopeKey}),/扩展适配|工作区助手/);
    }
    assert.equal(await fs.readFile(config,'utf8'),source);
  }
});

test('new Codex discovery follows the selected model profile without creating or combining profiles',async t=>{
  const {paths,provider,chat,user,list,save}=await inventory(t,'codex','0.178.0');
  await save(path.join(user,'config.toml'),'[mcp_servers.personal]\ncommand="private"');
  Object.assign(chat,{providerId:provider.id,model:'test'});
  const {directory}=providerProfile(paths,'codex',chat.model,provider);
  assert.deepEqual((await list()).items,[]);
  await assert.rejects(fs.stat(directory),{code:'ENOENT'});
  await save(path.join(directory,'config.toml'),'[mcp_servers.routed]\ncommand="private"');
  assert.deepEqual((await list()).items.map(item=>item.name),['routed']);
});

test('native Qwen 1.x, invalid versions and absent installations never read the Qwen 0.x profile',async t=>{
  const {info,user,list,save}=await inventory(t,'qwen','1.0.0-preview.2');
  await save(path.join(user,'settings.json'),'{"mcpServers":{"old":{"command":"private"}}}');
  for (const version of ['1.0.0-preview.2','','0.30.0 invalid']) {
    info.version=version;
    assert.deepEqual((await list()).items,[]);
  }
  info.version='0.30.3';info.available=false;
  assert.deepEqual((await list()).items,[]);
  info.available=true;info.version='0.28.6';info.versionVerified=true;
  const catalog=await list();
  assert.ok(catalog.manageable && catalog.addKinds.includes('mcp'));
  assert.ok(catalog.items[0].actions.includes('remove'));
});

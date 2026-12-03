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

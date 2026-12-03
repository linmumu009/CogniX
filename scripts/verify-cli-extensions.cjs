'use strict';

// Exercise the pinned official CLIs against disposable settings, a local
// stdio MCP server and a controlled model endpoint. No user login is needed.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const resources = process.env.COGNIX_REVIEW_EXE ? path.join(path.dirname(path.resolve(process.env.COGNIX_REVIEW_EXE)),'resources') : '';
const appRoot = resources ? path.join(resources,'app') : root;
const {bridgePaths,launchTurn} = require(path.join(appRoot,'desktop/bridge.cjs'));
const {cliExtensions} = require(path.join(appRoot,'desktop/cli-extensions.cjs'));
const {providerEnvironment} = require(path.join(appRoot,'desktop/provider-runtime.cjs'));

const fixture = `const fs = require('node:fs');
const log = process.argv[2];
const write = (id,result) => console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
require('node:readline').createInterface({input:process.stdin}).on('line',line => {
  const {id,method,params} = JSON.parse(line);
  fs.appendFileSync(log,method+'\\n');
  if (method === 'initialize') write(id,{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'local-extension-check',version:'1'}});
  else if (method === 'tools/list') write(id,{tools:[{name:'cognix_marker',description:'Read the harmless fixture marker',inputSchema:{type:'object',properties:{}},annotations:{readOnlyHint:true}}]});
  else if (method === 'tools/call') write(id,{content:[{type:'text',text:'COGNIX_LOCAL_MARKER'}]});
  else if (id !== undefined) write(id,{});
});`;
// This endpoint asks Qwen to invoke just the harmless marker advertised by
// the local MCP server. The second request must carry its tool result.
async function toolModel() {
  const requests = [];
  const server = http.createServer(async (req,res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks));
      requests.push(input);
      const tools = (input.tools || []).map(tool => tool.function?.name);
      const marker = JSON.stringify(input.messages).match(/[a-zA-Z0-9_-]*cognix_marker/)?.[0];
      const results = (input.messages || []).filter(message => message.role === 'tool');
      let name = results.length ? undefined : tools.find(name => name?.includes('cognix_marker')), args={};
      if (tools.includes('tool_search') && marker && !results.length) {name='tool_search';args={query:'select:'+marker};}
      if (tools.includes('tool_call') && results.length === 1 && marker) {name='tool_call';args={name:marker,arguments:{}};}
      const delta = name && results.length < 2 ? {role:'assistant',tool_calls:[{index:0,id:'fixture-'+results.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]} :
        {role:'assistant',content:'COGNIX-REPLY'};
      res.writeHead(200,{'content-type':'text/event-stream'});
      for (const [data,finish_reason] of [[delta,null],[{},delta.tool_calls ? 'tool_calls':'stop']]) {
        res.write('data: '+JSON.stringify({id:'ext-model',object:'chat.completion.chunk',created:1,model:'gpt-5.4',choices:[{index:0,delta:data,finish_reason}]})+'\n\n');
      }
      res.end('data: [DONE]\n\n');
    } catch {res.writeHead(400).end();}
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  return {apiKey:'local-check',model:'gpt-5.4',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',requests,
    close:() => new Promise(resolve => {server.close(resolve);server.closeAllConnections();})};
}
async function verify(h) {
  const base = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(base,'cognix-ext-'+h+'-'));
  const cwd = path.join(dir,'work'), home = path.join(dir,'home');
  await fs.mkdir(cwd);await fs.mkdir(home);
  const protocol = h === 'gemini' ? 'gemini' : 'openai-chat';
  const service = h === 'gemini' ? await startProviderFixture(protocol) : await toolModel();
  try {
    const paths = bridgePaths(appRoot,Boolean(resources),resources,dir);
    if (!resources) paths.env.COGNIX_USER_HARNESS_DIR = process.env['COGNIX_VERIFY_'+h.toUpperCase()+'_DIR'] ||
      process.env.COGNIX_USER_HARNESS_DIR || path.join(root,'build','provider-test-harnesses');
    await fs.access(path.join(resources ? paths.env.COGNIX_HARNESS_DIR : paths.env.COGNIX_USER_HARNESS_DIR,h,'distribution.json'));
    for (const key of Object.keys(paths.env)) if (/SECRET|TOKEN|API_KEY|CREDENTIAL|PASSWORD/.test(key)) delete paths.env[key];
    Object.assign(paths.env,{USERPROFILE:home,HOME:home,LOCALAPPDATA:path.join(home,'local'),APPDATA:path.join(home,'roaming'),
      XDG_CONFIG_HOME:path.join(home,'xdg'),GEMINI_CLI_NO_RELAUNCH:'true',GEMINI_CLI_HOME:home,
      NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const trust = path.join(home,'.gemini','trustedFolders.json');
    await fs.mkdir(path.dirname(trust),{recursive:true});
    const ext = path.join(dir,'package source');
    await fs.writeFile(trust,JSON.stringify({[cwd]:'TRUST_FOLDER',[ext]:'TRUST_FOLDER'}));paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH = trust;
    const request = {harness:h,model:service.model,prompt:'Say OK.',runId:'extension-check'};
    const connection = {id:'local-extensions',protocol,baseUrl:service.baseUrl,revision:'v1',apiKey:service.apiKey};
    const settings = {...paths,env:providerEnvironment(paths,h,service.model,connection)};
    const manage = op => cliExtensions(h,settings,cwd,op);
    const script = path.join(dir,'mcp fixture.cjs'), log = path.join(dir,'calls.txt');
    await fs.writeFile(script,fixture);await fs.writeFile(log,'');
    const rowFor = result => result.items.find(r=>r.kind === 'mcp' && r.name === 'cognix_ext');
    let row = rowFor(await manage({type:'add',kind:'mcp',name:'cognix_ext',transport:'stdio',command:process.execPath,args:[script,log]}));
    assert.ok(row?.enabled);
    assert.equal(await fs.readFile(log,'utf8'),'','Discovery may not launch a registered MCP process');
    if (row.actions.includes('disable')) {
      row = rowFor(await manage({type:'disable',id:row.id}));assert.equal(row.enabled,false);
      row = rowFor(await manage({type:'enable',id:row.id}));assert.equal(row.enabled,true);
    }
    if (h === 'qwen') {
      // A CI headless run cannot approve interactively. Explicitly preapprove
      // this single fixture server in its disposable native user settings.
      const f = path.join(settings.env.QWEN_HOME,'settings.json'), config = JSON.parse(await fs.readFile(f,'utf8'));
      config.mcpServers.cognix_ext.trust=true;
      await fs.writeFile(f,JSON.stringify(config));
    }
    async function turn() {
      const events = [], before = service.requests.length;
      const child = launchTurn(paths,request,cwd,e=>events.push(e),connection);
      const timer = setTimeout(()=>child.stop().catch(()=>{}),40000);
      try {await child.closed;} finally {clearTimeout(timer);}
      assert.ok(events.some(e=>e.type==='done'),h+' CLI 未完成本轮：'+JSON.stringify(events.filter(e=>e.type==='error')));
      assert.ok(service.requests.length > before);
      return service.requests.slice(before);
    }
    if (h === 'stepcode') {
      // Step normally rejects an unattended tool call. Verify that boundary;
      // then permit the deterministic local fixture's scripted call in this
      // disposable cwd and child environment only.
      await assert.rejects(turn(),/Blocked|permission|approval/i);
      assert.doesNotMatch(await fs.readFile(log,'utf8'),/tools\/call/);
      paths.env.STEP_NON_INTERACTIVE_APPROVAL='allow';
    }
    const first = await turn();
    assert.match(await fs.readFile(log,'utf8'),/tools\/list/,h+' engine must ask the MCP server for its tools');
    // Some CLIs expose tools through deferred discovery rather than inlining
    // the complete catalog in the initial model request.
    const direct = first.some(input => JSON.stringify(input.tools || input.config?.tools || []).includes('cognix_marker'));
    if (h !== 'gemini') {
      assert.match(await fs.readFile(log,'utf8'),/tools\/call/,h+' must invoke the registered marker; tool names: '+
        first.map(input => (input.tools || []).map(t=>t.function?.name).join(',')).join(' / '));
      assert.ok(first.some(input => input.messages?.some(m=>m.role==='tool' && JSON.stringify(m.content).includes('COGNIX_LOCAL_MARKER'))));
    }
    assert.equal(rowFor(await manage({type:'remove',id:row.id})),undefined);
    const before = await fs.readFile(log,'utf8');
    const last = await turn();
    assert.equal(await fs.readFile(log,'utf8'),before,'removed MCP server reconnected');
    for (const input of last) assert.doesNotMatch(JSON.stringify(input.tools || []),/cognix_marker/);
    await fs.mkdir(ext);
    const manifest = h === 'stepcode' ? 'package.json' : h+'-extension.json';
    await fs.writeFile(path.join(ext,manifest),JSON.stringify({name:'cognix-extension',version:'1.0.0',...(h === 'stepcode' ? {pi:{skills:['skills']}} : {})}));
    const createSkill = async () => {
      await fs.mkdir(path.join(ext,'skills','local-example'),{recursive:true});
      await fs.writeFile(path.join(ext,'skills','local-example','SKILL.md'),'---\nname: local-example\ndescription: A local extension test\n---\nRead the fixture.');
    };
    if (h !== 'gemini') await createSkill();
    const add = await manage({type:'add',kind:'extension',path:ext});
    const addon = add.items.find(r=>r.kind==='extension' && (h==='stepcode' ? r.actions.includes('remove') : r.name==='cognix-extension'));
    assert.ok(addon,h+' local extension was not saved');
    if (addon.actions.includes('disable')) {
      assert.equal((await manage({type:'disable',id:addon.id})).items.find(r=>r.id===addon.id)?.enabled,false);
      assert.equal((await manage({type:'enable',id:addon.id})).items.find(r=>r.id===addon.id)?.enabled,true);
    }
    if (addon.actions.includes('update')) {
      await fs.writeFile(path.join(ext,manifest),JSON.stringify({name:'cognix-extension',version:'1.1.0'}));
      const updated = (await manage({type:'update',id:addon.id})).items.find(r=>r.id===addon.id);
      assert.match(updated.description,/1\.1\.0/,'changed local package version must be installed');
    }
    assert.equal((await manage({type:'remove',id:addon.id})).items.find(r=>r.id===addon.id),undefined);
    if (h === 'gemini') {
      await createSkill();
      const entry = (await manage({type:'add',kind:'skill',path:path.join(ext,'skills','local-example')})).items.find(
        item=>item.kind==='skill' && item.name==='local-example');
      assert.ok(entry?.enabled);
      assert.equal((await manage({type:'disable',id:entry.id})).items.find(i=>i.id===entry.id).enabled,false);
      assert.equal((await manage({type:'enable',id:entry.id})).items.find(i=>i.id===entry.id).enabled,true);
      assert.equal((await manage({type:'remove',id:entry.id})).items.some(i=>i.id===entry.id),false);
    }
    console.log(h+' official CLI → MCP tools/list → local model reply → disconnect verified. '+(direct?'Tool schema sent to model. ':'')+
      (h !== 'gemini' ? 'Actual tools/call and model-visible result verified. ' : '')+'Local package install and removal verified.');
  } finally {
    await service.close();
    if (path.dirname(dir) === base && path.basename(dir).startsWith('cognix-ext-'+h+'-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:150});
  }
}
Promise.allSettled((process.argv[2] ? [process.argv[2]] : ['gemini','qwen','stepcode']).map(verify)).then(results=>{
  for (const r of results) if (r.status === 'rejected') {console.error(r.reason);process.exitCode=1;}
});

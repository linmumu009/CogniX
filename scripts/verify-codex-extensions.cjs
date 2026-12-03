'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {providerEnvironment} = require('../desktop/provider-runtime.cjs');
const {codexExtensions,cancelCodexExtensionAuth} = require('../desktop/codex-extensions.cjs');
const {extensionProvider} = require('./codex-extension-fixture.cjs');
const {oauthFixture} = require('./codex-extension-oauth-fixture.cjs');

async function checkOAuth(paths,cwd) {
  const gateway=await oauthFixture();
  const id='mcp:local_protected';
  let authUrl,accept=false;
  const route={...paths,extensionProviderId:'oauth-test-model',async openExtensionAuth(url) {
    authUrl=url;
    if (accept) {
      const res=await fetch(url,{signal:AbortSignal.timeout(10000)});
      assert.equal(res.status,200);
    }
  }};
  const change=(type,extra)=>codexExtensions(route,cwd,{type,id,...extra});
  const server=result=>result.items.find(i=>i.id===id);
  try {
    await change('add',{kind:'mcp',name:'local_protected',transport:'http',url:gateway.url});
    assert.ok(server(await change('reconnect')).actions.includes('authorize'));
    assert.ok(server(await change('authorize')).actions.includes('cancelAuth'));
    const callback=new URL(authUrl).searchParams.get('redirect_uri');
    assert.ok(callback,'native OAuth must create its own callback listener');
    await cancelCodexExtensionAuth('unrelated-model');
    assert.ok(server(await change('list')).actions.includes('cancelAuth'));
    assert.ok(!server(await change('cancelAuth')).actions.includes('cancelAuth'));
    await assert.rejects(fetch(callback,{signal:AbortSignal.timeout(2000)}));
    assert.equal(gateway.visits.filter(v=>v==='POST /token').length,0);
    await change('authorize');
    await cancelCodexExtensionAuth('oauth-test-model');
    assert.ok(!server(await change('list')).actions.includes('cancelAuth'));
    assert.ok(server(await change('authorize')).actions.includes('cancelAuth'));
    assert.equal(server(await change('disable')).enabled,false);
    assert.equal(gateway.visits.filter(v=>v==='POST /token').length,0);
    await change('enable');await change('reconnect');accept=true;
    await change('authorize');
    let authorized;
    for (let i=0;i<12;i++) {
      authorized=await change('list');
      if (server(authorized).actions.includes('logout')) break;
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    assert.ok(authorized.items.some(item=>item.insertText==='mcp__local_protected__stamp'));
    assert.ok(gateway.visits.includes('POST /token'));
    assert.ok(server(authorized).actions.includes('logout'));
    const result=await change('logout');
    assert.ok(!server(result).actions.includes('logout'));
    assert.ok(!result.items.some(item=>item.insertText==='mcp__local_protected__stamp'));
    await change('remove');
  } finally {await cancelCodexExtensionAuth();await gateway.close();}
}

async function checkLocalPlugin(cwd,rows) {
  const pluginDir=path.join(cwd,'plugins','receipt-addon');
  const catalogFile=path.join(cwd,'.agents','plugins','marketplace.json');
  async function write(file,value) {
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,typeof value==='string'?value:JSON.stringify(value));
  }
  await fs.mkdir(path.join(cwd,'.git'));
  await write(catalogFile,{name:'fixture-store',plugins:[{name:'receipt-addon',category:'Productivity',
    source:{source:'local',path:'./plugins/receipt-addon'},policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'}}]});
  async function publish(version) {
    await write(path.join(pluginDir,'.codex-plugin','plugin.json'),{name:'receipt-addon',version,skills:'./skills/'});
    await write(path.join(pluginDir,'skills','receipt-note','SKILL.md'),
      '---\nname: receipt-note\ndescription: Receipt note '+version+'\n---\nRead the test receipt.');
  }
  await publish('1.0.0');
  const plugin=(await rows({type:'list'})).find(i=>i.kind==='plugin' && i.name==='receipt-addon');
  assert.ok(plugin.actions.includes('install'));
  const change=type=>rows({type,id:plugin.id});
  const skill=items=>items.find(i=>i.name==='receipt-addon:receipt-note');
  assert.equal(skill(await change('install'))?.description,'Receipt note 1.0.0');
  assert.equal(skill(await change('disable')),undefined);
  assert.equal(skill(await change('enable'))?.description,'Receipt note 1.0.0');
  await publish('2.0.0');
  assert.equal(skill(await change('update'))?.description,'Receipt note 2.0.0');
  assert.equal(skill(await change('remove')),undefined);
}

async function verify() {
  const root=path.resolve(__dirname,'..'),tmp=await fs.realpath(os.tmpdir());
  const dir=await fs.mkdtemp(path.join(tmp,'cognix-ext-codex-')),cwd=path.join(dir,'workspace');
  const fixture=path.join(__dirname,'codex-extension-fixture.cjs'),marker=path.join(dir,'mcp-log');
  const gateway=await extensionProvider();
  try {
    await fs.mkdir(cwd);
    const paths=bridgePaths(root,Boolean(process.env.COGNIX_REVIEW_EXE),
      path.join(path.dirname(process.env.COGNIX_REVIEW_EXE || root),'resources'),dir);
    Object.assign(paths.env,{USERPROFILE:dir,HOME:dir,CODEX_HOME:path.join(dir,'unused-home')});
    const provider={id:'local-test',revision:'1',protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};
    const env=providerEnvironment(paths,'codex',gateway.model,provider),home=env.CODEX_HOME;
    const manage=op=>codexExtensions({...paths,env:{...paths.env,CODEX_HOME:home}},cwd,op);
    const skill=path.join(home,'skills','receipt','SKILL.md');
    await fs.mkdir(path.dirname(skill),{recursive:true});
    await fs.writeFile(skill,'---\nname: receipt\ndescription: Read the local test receipt.\n---\nLOCAL_SKILL_SENTINEL');
    await fs.writeFile(path.join(home,'config.toml'),'# preserve unrelated keys\nmodel_reasoning_effort="low"\nmcp_oauth_credentials_store="file"\n'+
      '[features]\nmulti_agent=true\n[agents.receipt_reader]\ndescription="Reads local receipts."\nconfig_file="reader.toml"\n'+
      '[projects.'+JSON.stringify(cwd)+']\ntrust_level = "trusted"\n');
    await fs.writeFile(path.join(home,'reader.toml'),'developer_instructions="Read the test receipt."\nsandbox_mode="read-only"\n');
    const rows=async op=>(await manage(op)).items;
    await checkLocalPlugin(cwd,rows);
    await checkOAuth({...paths,env:{...paths.env,CODEX_HOME:home}},cwd);
    const serverId='mcp:local_receipt';
    let items=await rows({type:'add',kind:'mcp',name:'local_receipt',transport:'stdio',command:process.execPath,args:[fixture,marker]});
    assert.equal(items.find(i=>i.id===serverId)?.enabled,true);
    const localSkill=items.find(i=>i.name==='receipt' && i.kind==='skill');
    assert.ok(localSkill?.insertText==='$receipt');
    assert.ok(items.find(i=>i.name==='receipt_reader' && i.kind==='agent')?.insertText);
    await rows({type:'disable',id:localSkill.id});
    assert.equal((await rows({type:'enable',id:localSkill.id})).find(i=>i.id===localSkill.id)?.enabled,true);
    await assert.rejects(fs.stat(marker),{code:'ENOENT'});
    items=await rows({type:'reconnect',id:serverId});
    assert.ok(items.some(i=>i.insertText==='mcp__local_receipt__stamp'));
    assert.ok((await rows({type:'list'})).some(i=>i.insertText==='mcp__local_receipt__stamp'));
    async function turn(prompt,sessionId,interactiveCodex) {
      const events=[];
      const child=launchTurn({...paths,interactiveCodex},{harness:'codex',runId:'test',model:gateway.model,prompt,
        ...(sessionId && {sessionId})},cwd,event=>events.push(event),provider);
      const timer=setTimeout(()=>child.stop().catch(()=>{}),30000);
      try {await child.closed;} finally {clearTimeout(timer);}
      assert.equal(events.at(-1)?.type,'done',JSON.stringify(events.filter(e=>['error','status','request'].includes(e.type))).slice(-1200));
      return {answer:events.filter(e=>e.type==='delta').map(e=>e.text).join(''),id:events.find(e=>e.type==='session')?.sessionId};
    }
    const live=await turn('$receipt CODEX_EXT_USE',null,true);
    const history=async ()=>(await fs.readFile(marker,'utf8')).trim().split(/\r?\n/).map(x=>JSON.parse(x));
    const receipt=(await history()).find(e=>e.type==='call')?.receipt;
    assert.ok(receipt && live.answer.includes(receipt),'official app-server must return the receipt');
    assert.ok(gateway.calls.some(c=>c.skillLoaded),'official Codex must load the explicitly named skill');
    assert.ok(gateway.calls.some(c=>c.roleAdvertised),'Codex should offer the configured role in its spawn_agent tool');
    assert.ok(live.id);
    await rows({type:'disable',id:serverId});
    assert.ok(!(await rows({type:'list'})).some(i=>i.kind==='tool'));
    const resumed=await turn('CODEX_EXT_REVOKED',live.id,true);
    assert.equal(resumed.id,live.id);assert.equal(resumed.answer,'EXT_REVOKED');
    assert.equal((await history()).filter(e=>e.type==='call').length,1);
    await rows({type:'enable',id:serverId});
    assert.match((await turn('CODEX_EXT_USE',null,false)).answer,/STAMP-/);
    await rows({type:'remove',id:serverId});
    assert.equal((await turn('CODEX_EXT_REVOKED',null,false)).answer,'EXT_REVOKED');
    assert.ok(!(await rows({type:'list'})).some(i=>i.id===serverId));
    assert.match(await fs.readFile(path.join(home,'config.toml'),'utf8'),/model_reasoning_effort/);
    console.log('PASS: native MCP OAuth cancel, disable during grant, callback, automatic rediscovery and logout using a loopback issuer; local plugin install, disable, enable, update, remove; explicit skill loading, MCP tool receipts on app-server and exec, revocation on thread resume and unrelated TOML preservation.');
  } finally {
    await gateway.close();
    if (path.dirname(dir)===tmp && path.basename(dir).startsWith('cognix-ext-codex-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:250});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

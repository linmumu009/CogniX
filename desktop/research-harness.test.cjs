'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {bridgePaths,launchTurn} = require('./bridge.cjs');
const {researchEvent} = require('../native/events.cjs');
const {readBrowserTool} = require('./research-browser-tool.cjs');
const {createTurnPrivacy} = require('./turn-privacy.cjs');
const {researchProvider} = require('../scripts/research-provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const bundled = process.platform === 'win32' && fs.existsSync(path.join(root,'build','harnesses','launchers','codex.cjs'));

test('native search items retain only bounded queries and safe source addresses',() => {
  const item = {type:'webSearch',id:'step',query:'Q',action:{type:'search',query:'Q',queries:['Q','follow-up']}};
  assert.deepEqual(researchEvent(item,'done').queries,['Q','follow-up']);
  const find = {type:'findInPage',url:'https://example.org/article',pattern:'Title'};
  assert.deepEqual(researchEvent({...item,action:find},'done'),{type:'research',id:'step',action:'find',queries:[],
    status:'done',url:find.url,pattern:'Title'});
  for (const url of ['file:///C:/secrets','https://someone:secret@example.org/','javascript:alert(1)']) {
    assert.equal(researchEvent({...item,action:{...find,url}},'done').url,undefined);
  }
  assert.equal(researchEvent({type:'mcpToolCall',id:'tool'},'done'),null);
});

test('a grant revoked while the browser is collecting text returns no page content',async () => {
  const tab = {tabId:'test',origin:'https://a.test',url:'https://a.test/page',title:'A'};
  let grants = [tab];
  const host = {list:() => grants,async read() {grants = [];return {...tab,text:'private'};}};
  const result = await readBrowserTool(host,{},() => true);
  assert.equal(result.success,false);assert.doesNotMatch(JSON.stringify(result),/private/);
});

test('public MCP results preserve search and read provenance; turn privacy removes provider secrets from research metadata',() => {
  const secret = 'local-provider-key';
  const raw = {id:'mcp',type:'mcpToolCall',server:'configuredDocs',tool:'search_openai_docs',status:'completed',
    arguments:{query:'how to use '+secret},result:{content:[{type:'text',text:JSON.stringify({hits:[
      {url:'https://example.test/search'},{url:'javascript:void(0)'},{url:'https://example.test/'+secret},
    ]})}]}};
  const events = [],privacy = createTurnPrivacy(e => events.push(e),secret);
  privacy.emit(researchEvent(raw,'done'));
  assert.equal(events[0].via,'mcp');assert.equal(events[0].tool,'search_openai_docs');
  assert.deepEqual(events[0].sources,['https://example.test/search']);
  privacy.emit(researchEvent({...raw,tool:'fetch_openai_doc',arguments:{url:'https://example.test/'+secret}},'done'));
  assert.equal(events[1].action,'open');assert.equal(events[1].url,undefined);
  assert.ok(!JSON.stringify(events).includes(secret));
});

test('findText limits tab access to displaying a bounded literal and reports actual matches',async () => {
  const tab = {tabId:'a',origin:'https://a.test',url:'https://a.test/page',title:'A'}, calls = [];
  const host = {list:() => [tab],async read(op) {calls.push(op);return {...tab,text:'paper',matches:2};}};
  const result = await readBrowserTool(host,{findText:'paper'},() => true);
  assert.equal(JSON.parse(result.contentItems[0].text).matches,2);
  assert.deepEqual(calls,[{tabId:'a',origin:tab.origin,findText:'paper'}]);
  for (const args of [{findText:'x'.repeat(201)},{findText:'  '},{url:tab.url},{click:'button'}]) {
    assert.equal((await readBrowserTool(host,args,() => true)).success,false);
  }
  assert.equal(calls.length,1);
});

test('official Codex advertises live search, emits observed queries and sources, disables search on resume, and checks browser grants each call',
  {skip:!bundled,timeout:95000}, async t => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(),'cognix-research-cli-'));
    t.after(() => fs.promises.rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:180}));
    const gateway = await researchProvider();t.after(() => gateway.close());
    const provider = {id:'research-test',protocol:'openai-responses',revision:'v1',model:gateway.model,
      baseUrl:gateway.baseUrl,apiKey:gateway.apiKey};
    const paths = bridgePaths(root,false,'',dir);
    const tab = {tabId:'a',origin:'https://a.test',title:'Page A',url:'https://a.test/v'};
    let grants = [], reads = 0;
    const browserTool = {list:() => grants,read:async() => {reads++;return {...tab,text:'GRANTED_PAGE_FIXTURE'};}};
    const run = async (interactive,researchMode,sessionId,actions) => {
      gateway.enqueue(...actions);
      const events = [], start = gateway.calls.length;
      const proc = launchTurn({...paths,interactiveCodex:interactive,...(interactive && {browserTool})},
        {harness:'codex',runId:'research-fixture',model:provider.model,prompt:'Run the research fixture.',researchMode,
          sessionId,...(sessionId && {browserToolRegistered:true})},dir,event => events.push(event),provider);
      const timeout = setTimeout(() => proc.stop().catch(() => {}),20000);
      try {await proc.closed;} finally {clearTimeout(timeout);}
      assert.equal(events.at(-1)?.type,'done',JSON.stringify(events));
      return {events,session:events.find(e => e.type === 'session'),calls:gateway.calls.slice(start)};
    };
    const search = {type:'search',query:'fixture query',url:tab.url,text:'Read [A]('+tab.url+').'};
    const searchTools = call => call.tools.filter(tool => /^web_search/.test(tool.type));
    for (const interactive of [true,false]) {
      const first = await run(interactive,'live',undefined,[search]);
      assert.ok(searchTools(first.calls[0]).some(tool => tool.external_web_access !== false),JSON.stringify(searchTools(first.calls[0])));
      const records = first.events.filter(e => e.type === 'research' && e.status === 'done');
      assert.ok(records.some(e => e.queries.includes(search.query)),JSON.stringify(first.events));
      assert.ok(records.some(e => e.action === (interactive ? 'open':'unknown') && e.url === tab.url),JSON.stringify(records));
      const id = first.session.sessionId;
      const second = await run(interactive,'disabled',id,[{type:'answer'}]);
      assert.equal(second.session.sessionId,id);
      assert.deepEqual(searchTools(second.calls[0]),[]);
      if (!interactive) continue;
      assert.equal(first.session.browserToolRegistered,true);
      assert.ok(first.calls[0].tools.some(tool => tool.name === 'cognix_read_page'));
      grants = [tab];
      for (const [args,allowed] of [[{},true],[{tabId:'a',origin:'https://b.test'},false],[{},false]]) {
        const turn = await run(true,'disabled',id,[{type:'browser',args},{type:'answer'}]);
        assert.equal(turn.session.sessionId,id);
        const output = turn.calls.at(-1).input.filter(item => item.type === 'function_call_output').at(-1);
        assert.ok(output,JSON.stringify(turn.events));
        assert.equal(JSON.stringify(output).includes('GRANTED_PAGE_FIXTURE'),allowed);
        if (!allowed) assert.match(JSON.stringify(output),/撤销/);
        if (args.origin) grants = [];
      }
      assert.equal(reads,1);
    }
  });

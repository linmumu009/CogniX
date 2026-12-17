'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {launchGeminiTurn} = require('./gemini-acp.cjs');
const {png,blankPdf} = require('../scripts/attachment-fixtures.cjs');

const picture = {mime:'image/png',name:'example.png',data:png};
const document = {mime:'application/pdf',name:'预算 #1.pdf',data:blankPdf()};

async function fakeAgent(t, scenario) {
  const temp = await fs.realpath(os.tmpdir());
  const cwd = await fs.mkdtemp(path.join(temp,'cognix-acp-test-'));
  t.after(async () => {
    if (path.dirname(cwd) === temp && path.basename(cwd).startsWith('cognix-acp-test-'))
      await fs.rm(cwd,{recursive:true,force:true,maxRetries:3});
  });
  const fixture = [
    "const fs = require('node:fs'), readline = require('node:readline');",
    "const mode = process.env.COGNIX_TEST_ACP;",
    "const send = x => console.log(JSON.stringify({jsonrpc:'2.0',...x}));",
    "const update = text => send({method:'session/update',params:{sessionId:'saved-123',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});",
    "readline.createInterface({input:process.stdin}).on('line',line=>{",
    "  const m = JSON.parse(line); fs.appendFileSync('packets.jsonl',line+'\\n');",
    "  if (m.method === 'initialize') send({id:m.id,result:{protocolVersion:1,agentInfo:{name:'gemini-cli'},agentCapabilities:{loadSession:mode!=='no-load',promptCapabilities:{image:mode!=='no-images',embeddedContext:mode!=='no-documents'}}}});",
    "  else if (m.method === 'session/load') {update('archived response');send({id:m.id,result:mode==='swapped'?{sessionId:'another-session'}:mode==='model-mismatch'?{models:{currentModelId:'unselected'}}:{}});}",
    "  else if (m.method === 'session/new') send({id:m.id,result:{sessionId:'saved-123',modes:{availableModes:[{id:'plan'}]}}});",
    "  else if (m.method === 'session/set_mode') {",
    "    if(mode==='downgrade') send({method:'session/update',params:{sessionId:'saved-123',update:{sessionUpdate:'current_mode_update',currentModeId:'default'}}});",
    "    send({id:m.id,result:mode==='mismatch'?{currentModeId:'default'}:{}});",
    "  }",
    "  else if (m.method === 'session/prompt') {",
    "    if (mode==='error') send({id:m.id,error:{code:-1,message:'model rejected attachment'}});",
    "    else if (mode==='empty') send({id:m.id,result:{stopReason:'end_turn'}});",
    "    else {send({id:90,method:'session/request_permission',params:{sessionId:'saved-123',options:[]}});send({id:91,method:'fs/read_text_file',params:{path:'unknown'}});}",
    "  } else if (m.id===91) {send({id:99,error:{code:-1,message:'unrelated response'}});send({method:'session/update',params:{sessionId:'saved-123',update:{sessionUpdate:'future_kind',untrusted:'must not appear'}}});update('new\\u2028answer\\u2029response');send({id:3,result:{stopReason:'end_turn'}});}",
    "});",
  ].join('\n');
  await fs.writeFile(path.join(cwd,'gemini-acp'),fixture);
  const packets = async () => (await fs.readFile(path.join(cwd,'packets.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const paths = {executable:process.execPath,env:{...process.env,COGNIX_TEST_ACP:scenario}};
  async function run(files,sessionId,approvalMode) {
    const events = [];
    const turn = launchGeminiTurn(paths,{prompt:'$Literal @notes',model:'example',sessionId,approvalMode},cwd,e=>events.push(e),files,async child=>child.kill());
    await turn.closed;
    return events;
  }
  return {run,packets};
}

test('Gemini plan never sends the prompt on a missing mode or contradictory acknowledgement',async t => {
  for (const scenario of ['missing','downgrade','mismatch']) {
    const agent=await fakeAgent(t,scenario);
    const events=await agent.run([picture],scenario==='missing' ? 'saved-123' : undefined,'plan');
    assert.equal(events.at(-1).type,'error');
    assert.match(events.at(-1).message,/批准方式/);
    assert.ok(!(await agent.packets()).some(m=>m.method==='session/prompt'));
  }
});

test('ACP restore ignores replay, refuses client filesystem/permission requests and preserves all mixed input', async t => {
  const agent = await fakeAgent(t,'reply');
  const events = await agent.run([picture,document],'saved-123');
  assert.deepEqual(events.filter(e=>e.type==='delta'),[{type:'delta',text:'new\u2028answer\u2029response'}]);
  assert.deepEqual(events.filter(e=>['done','error','cancelled'].includes(e.type)),[{type:'done'}]);
  assert.deepEqual(events.filter(e=>e.type==='session'),[{type:'session',sessionId:'saved-123'}]);
  const packets = await agent.packets();
  assert.deepEqual(packets[0].params.clientCapabilities,{});
  assert.equal(packets[1].method,'session/load');
  const blocks = packets.find(p=>p.method==='session/prompt').params.prompt;
  assert.deepEqual(blocks.slice(0,2).map(b=>[b.type,b.resource.mimeType,b.resource.blob]),[
    ['resource','image/png',png],['resource','application/pdf',document.data],
  ]);
  assert.ok(blocks[1].resource.uri.startsWith('cognix-attachment://local/'));
  assert.deepEqual(blocks[2],{type:'text',text:'$Literal @notes'});
  assert.deepEqual(packets.find(p=>p.id===90).result,{outcome:{outcome:'cancelled'}});
  assert.equal(packets.find(p=>p.id===91).error.code,-32601);
  const diagnostics = events.filter(e=>e.reason==='unknownProtocolMessage');
  assert.equal(diagnostics.length,3);
  assert.ok(diagnostics.some(e=>e.detail.endsWith('session update · future_kind')));
  assert.ok(!JSON.stringify(events).includes('must not appear'));
});

test('ACP gate withholds all attachment bytes if the required capability or resumed session does not match', async t => {
  for (const [scenario,files,sessionId] of [
    ['no-images',[picture]],['no-documents',[document]],['no-load',[picture],'saved-123'],['swapped',[picture],'saved-123'],
    ['model-mismatch',[picture],'saved-123'],
  ]) {
    const agent = await fakeAgent(t,scenario);
    const events = await agent.run(files,sessionId);
    assert.equal(events.at(-1).type,'error');
    assert.ok(!(await agent.packets()).some(p=>p.method==='session/prompt'));
  }
});

test('ACP reports model rejection and empty replies without emitting success', async t => {
  for (const scenario of ['error','empty']) {
    const agent = await fakeAgent(t,scenario);
    const events = await agent.run([picture]);
    assert.equal(events.at(-1).type,'error');
    assert.ok(!events.some(e=>e.type==='done'));
    if (scenario==='empty') assert.equal(events.at(-1).reason,'emptyReply');
    else assert.match(events.at(-1).message,/model rejected/);
    const {params} = (await agent.packets()).find(p=>p.method==='session/prompt');
    assert.deepEqual(params.prompt[0],{type:'image',mimeType:'image/png',data:png});
  }
});

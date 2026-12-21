'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {launchStepImageTurn} = require('./step-rpc.cjs');

async function runFixture(t, script, request = {}, config = {}) {
  const cwd = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-step-rpc-'));
  t.after(()=>fs.rm(cwd,{recursive:true,force:true,maxRetries:3}));
  await fs.writeFile(path.join(cwd,'stepcode-rpc'),`
    const readline = require('node:readline');
    const send = message => process.stdout.write(JSON.stringify(message)+'\\n');
    const reply = (req,data) => send({id:req.id,type:'response',command:req.type,success:true,data});
    readline.createInterface({input:process.stdin}).on('line',line => {
      const req = JSON.parse(line);
      ${script}
    });`);
  const events = [];
  const turn = launchStepImageTurn({executable:process.execPath,env:process.env,...config},{prompt:'Hello',...request},
    cwd,e=>events.push(e),[{mime:'image/png',data:'ZmFrZQ=='}],async c=>c.kill());
  const deadline = setTimeout(()=>turn.stop(),5000);
  try {await turn.closed;} finally {clearTimeout(deadline);}
  return events;
}

test('Step preflight checks the active native model and exact resume ID before prompting', async t=>{
  for (const [model,id,expected] of [
    [{input:['text']},'previous',/模型/],
    [{input:['text','image']},'different',/会话/],
  ]) {
    const events = await runFixture(t,`
      if (req.type!=='get_state') throw new Error('Unexpected prompt');
      reply(req,{model:${JSON.stringify(model)},sessionId:${JSON.stringify(id)}});
    `,{sessionId:'previous'});
    assert.deepEqual(events.map(e=>e.type),['error']);
    assert.match(events[0].message,expected);
  }
  const wrongRoute = await runFixture(t,`
    if (req.type!=='get_state') throw new Error('Unexpected prompt');
    reply(req,{model:{id:'another-model',provider:'cognix',input:['image']},sessionId:'new'});
  `,{model:'chosen-model'},{providerProtocol:'openai-chat'});
  assert.deepEqual(wrongRoute.map(e=>e.type),['error']);
  assert.match(wrongRoute[0].message,/供应商连接/);
  const stale = await runFixture(t,`
    if (req.type!=='get_state') throw new Error('Unexpected prompt');
    reply(req,{model:{id:'old-model',provider:'stepfun',input:['image']},sessionId:'previous'});
  `,{model:'stepfun/chosen-model',sessionId:'previous'});
  assert.deepEqual(stale.map(e=>e.type),['error']);
  assert.match(stale[0].message,/模型标识/);
});

test('Step keeps tool timeline and file changes across automatic retry and waits for agent_settled and acknowledgement', async t=>{
  const events = await runFixture(t,`
    if (req.type === 'get_state') return reply(req,{model:{input:['image','text']},sessionId:'rpc-session'});
    if (req.type !== 'prompt' || req.images[0].data !== 'ZmFrZQ==') throw new Error('Missing image');
    send({type:'agent_start'});
    send({type:'future_step_event',payload:{secret:'not forwarded'}});
    send({type:'future_step_event',payload:{secret:'not forwarded'}});
    send({type:'message_end',message:{role:'assistant',stopReason:'error',errorMessage:'transient'}});
    send({type:'agent_end',willRetry:true});
    send({type:'auto_retry_start'});
    send({type:'tool_execution_start',toolCallId:'tool-1',toolName:'write',args:{path:'note.txt'}});
    send({type:'tool_execution_end',toolCallId:'tool-1',isError:false,result:{content:[{type:'text',text:'saved'}]}});
    send({type:'message_start',message:{role:'assistant'}});
    send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'Line\\u2028break'}});
    send({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'Line\\u2028break'}]}});
    send({type:'agent_end',willRetry:false});
    send({type:'agent_settled'});
    reply(req,{});
  `);
  assert.equal(events.at(-1).type,'done');
  assert.deepEqual(events.filter(e=>e.type==='delta').map(e=>e.text),['Line\u2028break']);
  assert.deepEqual(events.filter(e=>e.type==='step' && e.kind==='tool').map(e=>e.status),['running','done']);
  const diagnostics = events.filter(e=>e.reason==='unknownProtocolMessage');
  assert.equal(diagnostics.length,1);
  assert.match(diagnostics[0].detail,/stepcode-rpc · event · future_step_event/);
  assert.ok(!JSON.stringify(events).includes('not forwarded'));
  assert.ok(events.some(e=>e.type==='fileChange' && e.path==='note.txt'));
  assert.equal(events.filter(e=>e.type==='session')[0].sessionId,'rpc-session');
});

test('Step treats settled failures and unexpected EOF after partial assistant text as failed turns', async t=>{
  for (const end of [
    "send({type:'agent_settled',failure:{kind:'incomplete_turn',message:'No usable reply'}});",
    'process.exit(0);',
  ]) {
    const events = await runFixture(t,`
      if(req.type==='get_state') return reply(req,{sessionId:'x',model:{input:['image']}});
      reply(req,{});
      send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'partial'}});
      ${end}
    `);
    assert.equal(events.at(-1).type,'error');
    assert.equal(events.some(e=>e.type==='done'),false);
  }
});

test('Step 0.1.8 never presents clarify_user permission as a way to submit an answer',async t=>{
  const events = await runFixture(t,`
    if (req.type==='get_state') return reply(req,{model:{input:['image']},sessionId:'live'});
    if (req.type==='prompt') {
      reply(req);
      send({type:'agent_start'});
      send({type:'tool_execution_start',toolCallId:'call_1',toolName:'clarify_user',
        args:{question:'Which format?',options:[{label:'PDF'},{label:'TXT'}]}});
      send({type:'extension_ui_request',id:'confirm',method:'confirm',title:'Approve clarify_user [call_1]'});
      return;
    }
    if (req.type!=='extension_ui_response' || req.id!=='confirm' || !req.cancelled || req.confirmed)
      throw new Error('Invalid cancellation');
    send({type:'tool_execution_end',toolCallId:'call_1',toolName:'clarify_user',isError:true});
    send({type:'agent_settled'});
  `,{},{interactiveStep:true,stepVersion:'0.1.8'});
  assert.ok(!events.some(e=>e.type==='request'));
  assert.ok(events.some(e=>e.type==='status' && e.text.includes('未授权')));
  assert.ok(events.some(e=>e.type==='step' && e.status==='error' && e.detail.includes('PDF / TXT')));
  assert.equal(events.at(-1).type,'error');
});

test('Step RPC reports the native TUI-only question as a failed tool even when isError is false',async t=>{
  const events = await runFixture(t,`
    if (req.type==='get_state') return reply(req,{model:{input:['image']},sessionId:'live'});
    reply(req);
    send({type:'agent_start'});
    const tool={toolCallId:'ask',toolName:'clarify_user'};
    send({...tool,type:'tool_execution_start',args:{questions:[{question:'Which format?'}]}});
    send({...tool,type:'tool_execution_end',isError:false,result:{details:{cancelled:true,answers:[]},
      content:[{type:'text',text:'Error: clarify_user requires an interactive UI'}]}});
    send({type:'agent_settled'});
  `,{},{interactiveStep:true,stepVersion:'0.2.0'});
  assert.ok(events.some(e=>e.type==='status' && e.text.includes('内置选择题')));
  assert.ok(events.some(e=>e.type==='step' && e.status==='error' && e.detail.includes('Which format?')));
  assert.equal(events.at(-1).type,'error');
});

test('Step refuses a lower permission preset instead of silently submitting',async t=>{
  const events = await runFixture(t,`
    if (req.type!=='get_state') throw new Error('No prompt expected');
    send({type:'extension_ui_request',method:'setStatus',statusKey:'step-permission',statusText:'Mode: Approve for Me'});
    reply(req,{sessionId:'x',model:{input:['image']}});
  `,{approvalMode:'step-full-access'},{interactiveStep:true});
  assert.equal(events.at(-1)?.type,'error');
  assert.match(events.at(-1)?.message,/未确认完全访问权限/);
  assert.ok(!events.some(event=>event.type==='session'));
});

test('Step waits for the native full-access status even when get_state arrives first',async t=>{
  const events = await runFixture(t,`
    if (req.type==='get_state') {
      require('node:assert/strict').deepEqual(process.argv.slice(2),['--permission-preset','full-access']);
      reply(req,{sessionId:'x',model:{input:['image']}});
      setTimeout(()=>send({type:'extension_ui_request',method:'setStatus',statusKey:'step-permission',
        statusText:'Mode: Full Access (auto-resume)'}),50);
      return;
    }
    if (req.type!=='prompt') throw new Error('Unexpected call');
    send({type:'agent_start'});
    send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'ok'}});
    send({type:'agent_settled'});
    reply(req,{});
  `,{approvalMode:'step-full-access'},{interactiveStep:true});
  assert.equal(events.at(-1).type,'done',JSON.stringify(events));
});

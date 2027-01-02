'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {setImmediate:flush}=require('node:timers/promises');
const {projectTools,callProjectTool,codexProjectTools}=require('./cli-project-threads.cjs');
const {claudeProjectTools}=require('./claude-project-threads.cjs');
const {zcodeProjectTools}=require('./zcode-project-threads.cjs');

const row={chatId:'linked',replyId:'answer',prompt:'Who are you?',status:'done',text:'Linked response.'};
const project={kind:'app',projectId:'study'};
const request={prompt:'Collect.',runId:'run',approvalMode:'ask'};
const read='cognix_read_thread', wait='cognix_wait_threads', args={chatId:'linked'};
const active=()=>true;
const receipt=(...threads)=>({status:threads[0]?.status || 'completed',threads});
const access=(call=async()=>receipt(row))=>({projectId:project.projectId,projectName:'Study',call});
const options={codexVersion:'0.179.0',interactiveCodex:true,interactiveApprovals:true,projectThreadTools:access()};
const cwd=process.cwd();

test('only a verified interactive parent with a host grant may advertise project tools',()=>{
  const adapters=[
    (paths,req)=>codexProjectTools(paths,req),
    (paths,req)=>claudeProjectTools({harnessVersion:'2.1.345',...paths},req),
    (paths,req)=>zcodeProjectTools({harnessVersion:'0.18.0',...paths},req,cwd),
  ];
  for (const adapter of adapters) {
    assert.ok(adapter(options,request));
    for (const extra of [{projectThreadTools:undefined},{ephemeral:true},{nativeFork:{}},{qwenSubscription:true},
      {interactiveApprovals:false,interactiveCodex:false},{codexVersion:'0.999.0',harnessVersion:'unknown'}])
      assert.equal(adapter({...options,...extra},{...request,projectThreadTools:access()}),undefined);
    for (const extra of [{compact:true},{forkFrom:{chatId:'old'}},{projectId:'other'},{images:[{}]},{browserTool:{}}])
      assert.equal(adapter(options,{...request,...extra}),undefined);
  }
  assert.deepEqual(codexProjectTools({...options,codexVersion:'0.117.0'},request),projectTools);
  for (const codexVersion of ['0.173.0','0.179.0','0.180.0-alpha.5','0.180.0','0.181.0-alpha.34'])
    assert.deepEqual(codexProjectTools({...options,codexVersion},request),projectTools.map(t=>({type:'function',...t})));
  for (const harnessVersion of ['2.1.345','2.1.348','2.1.352','2.1.354','2.1.358'])
    assert.ok(claudeProjectTools({...options,harnessVersion},request));
});

test('a draft tool is absent by default and cannot return a send receipt',async()=>{
  const draft='cognix_draft_followup';
  const params={chatId:row.chatId,prompt:row.prompt};
  let calls=0;
  const host=access(async()=>{calls++;return {status:'drafted',threads:[row]};});
  assert.ok(!codexProjectTools(options,request).some(t=>t.name===draft));
  assert.ok((await callProjectTool(host,draft,params,'call',active)).error);
  assert.equal(calls,0);
  host.advice=true;
  assert.ok(codexProjectTools({...options,projectThreadTools:host},request).some(t=>t.name===draft));
  assert.equal((await callProjectTool(host,draft,params,'call',active)).status,'drafted');
  assert.ok((await callProjectTool(host,'cognix_send_to_thread',params,'call',active)).error);
  host.call=()=>({status:'accepted',threads:[row]});
  assert.ok((await callProjectTool(host,draft,params,'call',active)).error);
});

test('reject injected fields, foreign targets, failed responses and expired grants',async ()=>{
  let count=0;
  const host=access(async()=>{count++;return receipt(row);});
  for (const [name,params] of [[read,{}],[read,[args]],[read,{...args,path:'../'}],[read,{...args,model:'x'}],
    [wait,{timeoutMs:0.1}],[wait,{timeoutMs:120001}],[wait,{timeoutMs:-1}],['unauthorized',args],
    ['cognix_create_thread',{prompt:' '}],['cognix_send_to_thread',{...args,prompt:'Hi',source:'private'}]])
    assert.ok((await callProjectTool(host,name,params,'call',active)).error);
  assert.equal(count,0);
  for (const result of [receipt(),receipt(row,row),receipt({...row,chatId:'foreign'}),receipt({...row,text:''}),
    receipt({...row,text:'x'.repeat(16001)}),...[ 'cancelled','interrupted','error','missing','unknown','running','question','approval' ]
      .map(status=>receipt({...row,status})),{error:'Sensitive data',threads:[row]}]) {
    const reply=await callProjectTool(access(async()=>result),read,args,'call',active);
    assert.ok(reply.error);
    assert.doesNotMatch(JSON.stringify(reply),/Linked response|Sensitive data/);
  }
  let live=true;
  assert.ok((await callProjectTool(access(()=>{live=false;return receipt(row);}),read,args,'call',()=>live)).error);
  const notice=await callProjectTool(host,wait,{timeoutMs:120000},'call',active);
  assert.ok(!Object.hasOwn(notice.threads[0],'text'));
  const invalid=access(()=>({status:'Sensitive data',threads:[row]}));
  assert.ok((await callProjectTool(invalid,wait,{},'call',active)).error);
});

test('exact grant checks precede redaction of native tool receipts, summaries and replies',async ()=>{
  const original='Check password=syntheticOriginal',masked='Check password=[redacted]';
  const raw={...row,prompt:original,text:'Answer token=syntheticAnswer'};
  const safe={...row,prompt:masked,text:'Answer token=[redacted]'};
  const host=access(async (name,input)=>{
    if (Object.hasOwn(input,'prompt') && input.prompt!==original) return {error:'forbidden'};
    return receipt(safe);
  });
  for (const source of [host,access(()=>receipt(raw))]) {
    const readResult=await callProjectTool(source,read,args,'read',active);
    assert.deepEqual(readResult.threads,[safe]);
    const waitResult=await callProjectTool(source,wait,{},'wait',active);
    assert.equal(waitResult.threads[0].prompt,masked);
    assert.ok(!Object.hasOwn(waitResult.threads[0],'text'));
  }
  const api=zcodeProjectTools({...options,harnessVersion:'0.18.0',
    projectThreadTools:{...host,projectName:'token=syntheticTitle'}},request,cwd);
  const call=(method,input)=>api.handle('appControl/'+method,{callId:'call',input},active);
  for (const [method,target] of [['createSession',{project}],['sendToSession',{sessionId:'sess_linked'}]]) {
    const invoke=prompt=>call(method,{...target,prompt,requestId:'r'});
    assert.ok((await invoke(original)).ok);
    assert.ok(!(await invoke('Check password=syntheticDifferent')).ok);
    assert.ok(!(await invoke(masked)).ok);
  }
  assert.equal((await call('listProjects',{})).result.projects[0].title,'token=[redacted]');
  assert.equal((await call('listSessions',{project})).result.sessions[0].title,masked);
  const result=await call('readSession',{sessionId:'sess_linked',view:'messages'});
  assert.deepEqual(result.result.messages.map(m=>m.text),[masked,safe.text]);
});

test('ZCode appControl scopes operations to a single project, linked session and exact command',async ()=>{
  let rows=[row];
  const host=access(async()=>receipt(...rows));
  const paths={...options,harnessVersion:'0.18.0',projectThreadTools:host};
  const api=zcodeProjectTools(paths,request,cwd);
  const call=(method,input)=>api.handle('appControl/'+method,{callId:'call',input},active);
  const create={prompt:row.prompt,project,requestId:'r'};
  const result=await call('createSession',create);
  const {operation,session}=result.result;
  assert.equal(operation.commandId,row.replyId);
  assert.equal(session.sessionId,'sess_linked');
  assert.match(session.workspacePath,/^\/__cognix_project__\/[\da-f-]+$/);
  assert.notEqual(session.workspacePath,cwd);
  assert.equal((await call('sendToSession',{session,prompt:row.prompt,requestId:'s'})).result.admission,'accepted');
  assert.equal((await call('listSessions',{project})).result.sessions.length,1);
  assert.equal((await call('listProjects',{})).result.projects[0].title,'Study');
  const reading={session,view:'messages'};
  const reopened=zcodeProjectTools(paths,request,cwd);
  assert.equal((await reopened.handle('appControl/readSession',{callId:'new',input:reading},active)).ok,false);
  for (const input of [{...reading,sourceServerId:'other'},{...reading,sessionId:'sess_foreign'},
    ...[{project:{...project,projectId:'other'}},{workspacePath:'untrusted'},{workspacePath:cwd},{sourceServerId:'other'},
      {kind:'external'}].map(ref=>({...reading,session:{...session,...ref}}))])
    assert.equal((await call('readSession',input)).ok,false);
  for (const extra of [{prompt:'Different'},{mode:'yolo'},{model:'x'},{workspacePath:'elsewhere'},
    {project:{...project,sourceServerId:'external'}}])
    assert.equal((await call('createSession',{...create,...extra})).ok,false);
  assert.equal((await call('deleteSession',{session})).ok,false);
  const first=(await call('readSession',{...reading,limit:1})).result;
  assert.equal(first.messages[0].text,row.prompt);
  assert.equal((await call('readSession',{...reading,cursor:first.nextCursor})).result.messages[0].text,row.text);
  assert.equal((await call('readSession',{...reading,cursor:'foreign'})).ok,false);
  const poll=(ops=[operation])=>call('waitSessions',{operations:ops,mode:'all',timeoutMs:0});
  const epoch=(await poll()).result.operations[0].epoch;
  assert.notEqual(epoch,request.runId);
  assert.equal((await poll()).result.operations[0].epoch,epoch);
  assert.equal((await poll([{...operation,commandId:'wrong'}])).ok,false);
  assert.equal((await poll([operation,operation])).ok,false);
  for (const [status,out] of Object.entries({done:'completed',error:'failed',cancelled:'interrupted',
    interrupted:'interrupted',running:'running',question:'needs_attention',approval:'needs_attention',missing:'unknown',unknown:'unknown'})) {
    rows=[{...row,status}];
    assert.equal((await poll()).result.operations[0].status,out);
    assert.equal((await call('readSession',reading)).ok,status==='done');
  }
  rows=[row,{...row,chatId:'second'}];
  assert.equal((await call('createSession',create)).ok,false,'ambiguous singular receipt');
  rows=[row,{chatId:'other',replyId:'other-reply',status:'unknown'}];
  const operations=[operation,{sessionId:'sess_other',commandId:'other-reply'}];
  const mixed=(await poll(operations)).result;
  assert.deepEqual(mixed.operations.map(op=>op.status),['completed','unknown']);
  assert.equal(mixed.status,'unknown');
  assert.equal((await call('waitSessions',{operations,mode:'any',timeoutMs:0})).result.status,'completed');
  assert.equal((await call('listSessions',{project})).result.sessions[1].status,'unknown');
  assert.equal((await poll()).result.status,'completed');
});

function protocol(t,harness,patch={},input={}) {
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null});
  const spawn=t.mock.method(require('node:child_process'),'spawn',()=>child);
  const file=require.resolve('./'+harness+'-turn.cjs');
  delete require.cache[file];
  const adapter=require(file);
  delete require.cache[file];
  spawn.mock.restore();
  const sent=[],events=[],calls=[];
  const send=frame=>child.stdout.write(JSON.stringify(frame)+'\n');
  child.stdin.on('data',chunk=>sent.push(JSON.parse(chunk)));
  const paths={...options,executable:'bridge',env:{},harnessVersion:harness==='zcode'?'0.18.0':'2.1.354',
    projectThreadTools:access((...args)=>{calls.push(args);return receipt(row);}),...patch};
  const req={...request,...input};
  const emit=event=>events.push(event);
  const kill=async()=>child.emit('close',0);
  const context={paths,request:req,cwd,emit,validId:id=>Boolean(id),blocks:[]};
  const turn=harness==='chatgpt'?adapter.launchChatGPTTurn(paths,req,cwd,emit,[],kill):
    harness==='claude'?adapter.launchClaudeTurn(context,kill):adapter.launchZCodeTurn(context,kill);
  t.after(()=>{child.emit('close',0);return turn.closed;});
  child.emit('spawn');
  return {argv:spawn.mock.calls[0].arguments[1],calls,sent,events,send,turn,child};
}

function codex(t,patch,input) {
  const io=protocol(t,'chatgpt',patch,input);
  io.send({id:1,result:{}});
  const registration=io.sent.at(-1).params.dynamicTools;
  io.send({id:2,result:{approvalPolicy:'on-request',approvalsReviewer:'user',
    sandbox:{type:'workspaceWrite',networkAccess:false},thread:{id:'session'}}});
  io.send({id:3,result:{turn:{id:'turn'}}});
  return {...io,registration,invoke:extra=>io.send({method:'item/tool/call',id:42,params:{
    tool:read,arguments:args,threadId:'session',turnId:'turn',callId:'call',...extra}})};
}

test('Codex registers alongside the page tool but rejects stale declarations and foreign calls',async t=>{
  const io=codex(t,{codexVersion:'0.117.0',browserTool:{}});
  assert.equal(io.registration.length,1+projectTools.length);
  for (const name of ['cognix_list_agents','cognix_list_models','cognix_get_artifacts'])
    assert.ok(io.registration.some(spec=>spec.name===name));
  for (const patch of [{threadId:'elsewhere'},{turnId:'other'},{namespace:'plugin'}]) {
    io.invoke(patch);await flush();assert.equal(io.sent.at(-1).result.success,false);
  }
  assert.equal(io.calls.length,0);
  io.invoke();await flush();
  assert.equal(io.sent.at(-1).result.success,true);
  assert.deepEqual(io.calls,[[read,args,'call']]);
  const stale=codex(t,{projectThreadTools:undefined},{sessionId:'session'});
  assert.equal(stale.registration,undefined);
  stale.invoke();await flush();
  assert.equal(stale.sent.at(-1).result.success,false);
  assert.doesNotMatch(JSON.stringify(stale.sent),/Linked response/);
});

test('Codex drops an outstanding tool result if the CLI exits',async t=>{
  let complete;
  const io=codex(t,{projectThreadTools:access(()=>new Promise(resolve=>{complete=resolve;}))});
  io.invoke();io.child.emit('close',1);
  complete(receipt(row));await flush();
  assert.equal(io.events.at(-1).type,'error');
  assert.doesNotMatch(JSON.stringify(io.sent),/Linked response/);
});

test('a failed CLI startup never invokes any tool or retries the turn',async t=>{
  for (const id of ['chatgpt','claude','zcode']) {
    const io=protocol(t,id);
    io.child.emit('error',new Error('start failed'));
    io.child.emit('close',1);
    await io.turn.closed;
    assert.equal(io.events.filter(event=>event.type==='error').length,1);
    assert.equal(io.calls.length,0);
    assert.doesNotMatch(JSON.stringify(io.sent),/Linked response/);
  }
});

function claude(t,patch,input) {
  const io=protocol(t,'claude',patch,input);
  const rpc=(method,params,extra={})=>io.send({type:'control_request',request_id:'rpc',request:{
    subtype:'mcp_message',server_name:'cognix',message:{jsonrpc:'2.0',id:3,method,params}},...extra});
  rpc('initialize',{protocolVersion:'2025-03-26'});
  io.send({type:'system',subtype:'init',session_id:'session',permissionMode:'manual',claude_code_version:'2.1.354'});
  const name='mcp__cognix__'+read;
  const use=(extra={})=>io.send({type:'assistant',session_id:'session',message:{
    content:[{type:'tool_use',id:'tool',name,input:args}]},...extra});
  const ask=()=>io.send({type:'control_request',request_id:'perm',request:{subtype:'can_use_tool',
    mcp_server:{name:'cognix',source:'sdk'},tool_name:name,input:args,tool_use_id:'tool'}});
  return {...io,rpc,use,ask,invoke:extra=>rpc('tools/call',{name:read,arguments:args,
    _meta:{'claudecode/toolUseId':'tool'}},extra)};
}

test('Claude limits its SDK transport to this session, preserving the ordinary approval flow',async t=>{
  const io=claude(t);
  assert.deepEqual(io.argv,['claude-thread-stream']);
  io.rpc('tools/list');
  assert.deepEqual(io.sent.at(-1).response.response.mcp_response.result.tools,projectTools);
  io.invoke({session_id:'other'});io.invoke({parent_tool_use_id:'subagent'});
  assert.equal(io.calls.length,0);
  io.use({parent_tool_use_id:'nested'});io.ask();
  assert.equal(io.sent.at(-1).response.response.behavior,'deny');
  io.use();io.ask();
  const approval=io.events.at(-1);
  assert.equal(approval.kind,'approval');
  io.turn.control({type:'respond',requestId:approval.requestId,decision:'allow'});
  io.invoke();await flush();
  assert.equal(io.sent.at(-1).response.response.mcp_response.result.isError,false);
  assert.deepEqual(io.calls,[[read,args,'tool']]);
  io.invoke();await flush();
  assert.equal(io.calls.length,1,'cannot replay a prior approval');
  const closed=claude(t,{projectThreadTools:undefined},{sessionId:'session'});
  assert.deepEqual(closed.argv,['claude-stream']);
  closed.invoke();await flush();
  assert.equal(closed.sent.at(-1).response.subtype,'error');
  assert.doesNotMatch(JSON.stringify(closed.sent),/Linked response/);
});

test('Claude cancellation suppresses late SDK responses',async t=>{
  let complete;
  const io=claude(t,{projectThreadTools:access(()=>new Promise(resolve=>{complete=resolve;}))});
  io.use();io.ask();
  io.turn.control({type:'respond',requestId:io.events.at(-1).requestId,decision:'allow'});
  io.invoke();io.send({type:'control_cancel_request',request_id:'rpc'});
  complete(receipt(row));await flush();
  assert.doesNotMatch(JSON.stringify(io.sent),/Linked response/);
});

test('Claude rejects an unapproved or denied invocation even with a matching tool-use ID',async t=>{
  const io=claude(t);
  io.use();io.ask();
  const approval=io.events.at(-1);
  io.invoke();
  io.turn.control({type:'respond',requestId:approval.requestId,decision:'deny'});
  io.invoke();await flush();
  assert.equal(io.calls.length,0);
  assert.doesNotMatch(JSON.stringify(io.sent),/Linked response/);
});

function zcode(t,patch,input) {
  const io=protocol(t,'zcode',patch,input);
  const respond=result=>io.send({id:io.sent.at(-1).id,result});
  const sessionId='parent';
  respond({session:{sessionId,mode:'build'}});
  if (input?.sessionId) respond({session:{sessionId,mode:'build'}});
  respond({sessionId});
  const inputId=io.sent.at(-1).params.inputId;
  respond({sessionId,accepted:true});
  io.send({method:'session/event',params:{type:'turn.started',sessionId,turnId:'run',payload:{inputId}}});
  io.send({method:'session/requestRuntimePreferences',id:50,params:{sessionId}});
  return {...io,invoke:extra=>io.send({method:'appControl/readSession',id:51,params:{
    callerSessionId:sessionId,turnId:'run',callId:'call',input:{sessionId:'sess_linked',view:'messages'},...extra}})};
}

test('ZCode checks the calling session and accepted turn, with no authority on an ordinary resume',async t=>{
  const io=zcode(t);
  assert.equal(io.sent.at(-1).result.appControlEnabled,true);
  for (const extra of [{callerSessionId:'another'},{turnId:'unrelated'}]) {
    io.invoke(extra);assert.ok(io.sent.at(-1).error);
  }
  assert.equal(io.calls.length,0);
  io.invoke();await flush();
  assert.equal(io.sent.at(-1).result.result.messages.at(-1).text,row.text);
  const resumed=zcode(t,{projectThreadTools:undefined},{sessionId:'parent'});
  assert.ok(!resumed.sent.at(-1).result.appControlEnabled);
  resumed.invoke();await flush();
  assert.ok(resumed.sent.at(-1).error);
  assert.doesNotMatch(JSON.stringify(resumed.sent),/Linked response/);
});

test('ZCode cancellation cannot pass old output to a reused call ID',async t=>{
  let complete;
  const io=zcode(t,{projectThreadTools:access(()=>new Promise(resolve=>{complete=resolve;}))});
  io.invoke();
  io.send({method:'appControl/cancel',id:52,params:{callerSessionId:'parent',turnId:'run',callId:'call'}});
  assert.ok(io.sent.at(-1).result.cancelled);
  io.invoke();assert.ok(io.sent.at(-1).error);
  complete(receipt(row));await flush();
  assert.doesNotMatch(JSON.stringify(io.sent),/Linked response/);
});

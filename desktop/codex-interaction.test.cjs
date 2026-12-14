'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createInteractions} = require('./codex-interaction.cjs');
const {codexItem,planStep} = require('./codex-steps.cjs');
const {createTurnPrivacy} = require('./turn-privacy.cjs');

function setup() {
  const events = [], sent = [];
  const api = createInteractions({emit:event => events.push(event),send:message => sent.push(message)});
  return {api,events,sent};
}

test('command decisions are explicit, single use and bound to the upstream request', async () => {
  const {api,events,sent} = setup();
  const command = {method:'item/commandExecution/requestApproval',params:{command:'echo ok',cwd:'work',availableDecisions:['accept','decline','cancel']}};
  for (const [id,decision,wire] of [[5,'deny','decline'],['six','allow','accept'],[7,'cancel','cancel']]) {
    api.request({...command,id},true);
    const {requestId,detail,decisions} = events.at(-1);
    assert.deepEqual(decisions,['allow','deny','cancel']);
    assert.match(detail,/echo ok/);
    assert.match(detail,/work/);
    assert.equal(sent.some(s => s.id === id),false);
    await api.respond({requestId,decision});
    assert.deepEqual(sent.at(-1),{id,result:{decision:wire}});
    await assert.rejects(api.respond({requestId,decision}));
  }
  api.request({...command,id:72},true);
  const pending = events.at(-1);
  api.resolved(72); await assert.rejects(api.respond({...pending,decision:'allow'}));
  assert.equal(events.at(-1).outcome,'expired');
});

test('only upstream offers can be submitted, and ambiguous writes and late requests never reopen',async () => {
  const method = 'item/commandExecution/requestApproval';
  const command = {id:'limited',method,params:{command:'echo fixture',availableDecisions:['acceptForSession','cancel',
    {acceptWithExecpolicyAmendment:{}}]}};
  const {api,events,sent} = setup();
  api.request(command,true);
  const {requestId,decisions} = events[0];
  assert.deepEqual(decisions,['allowSession','cancel']);
  for (const decision of ['allow','deny']) await assert.rejects(api.respond({requestId,decision}),/不支持/);
  assert.equal(sent.length,0);
  await api.respond({requestId,decision:'cancel'});
  assert.deepEqual(sent,[{id:'limited',result:{decision:'cancel'}}]);
  api.resolved('already-expired');
  api.request({...command,id:'already-expired'},true);
  api.close();
  api.request({...command,id:'already-closed'},true);
  assert.equal(events.length,2);

  let rejectWrite;
  const racing = createInteractions({emit:event=>events.push(event),send:message=>{
    sent.push(message);
    return new Promise((_,reject)=>{rejectWrite=reject;});
  }});
  racing.request({...command,id:'racing'},true);
  const request = events.at(-1);
  const submit = racing.respond({requestId:request.requestId,decision:'allowSession'});
  await assert.rejects(racing.respond({requestId:request.requestId,decision:'cancel'}),/过期/);
  rejectWrite(new Error('closed stream'));
  await assert.rejects(submit,/closed stream/);
  await assert.rejects(racing.respond({requestId:request.requestId,decision:'allowSession'}),/过期/);
  assert.deepEqual(events.at(-1),{type:'requestResolved',requestId:request.requestId,outcome:'expired'});
  assert.equal(sent.length,2);
});

test('only an explicitly advertised command request accepts a session decision', async () => {
  const {api,events,sent} = setup();
  const method = 'item/commandExecution/requestApproval';
  const params = {command:'echo fixture',cwd:'fixture-workspace'};
  api.request({id:'single',method,params},true);
  const single = events.at(-1);
  assert.equal(single.approval.session,undefined);
  await assert.rejects(api.respond({requestId:single.requestId,decision:'allowSession'}),/不支持/);
  const extended = {id:'session',method,params:{...params,availableDecisions:['accept','acceptForSession','cancel'],
    proposedExecpolicyAmendment:['echo']}};
  api.request(extended,true);
  const session = events.at(-1);
  api.request(extended,true);
  assert.equal(events.length,2);
  assert.equal(session.approval.session,'command');
  await api.respond({requestId:session.requestId,decision:'allowSession'});
  assert.deepEqual(sent,[{id:'session',result:{decision:'acceptForSession'}}]);
  api.request(extended,true);
  assert.equal(events.length,3);
  await api.respond({requestId:single.requestId,decision:'allow'});
  assert.deepEqual(sent.at(-1),{id:'single',result:{decision:'accept'}});
});

test('unreviewable scopes are declined and finite permission requests grant only the displayed turn scope',async () => {
  const {api,events,sent} = setup();
  const method = 'item/permissions/requestApproval';
  api.request({id:1,method,params:{permissions:{network:{enabled:true},newCapability:true}}},true);
  assert.deepEqual(sent[0].result,{permissions:{},scope:'turn'});
  const permissions = {network:{enabled:true}};
  api.request({id:2,method,params:{permissions}},true);
  assert.match(events.at(-1).detail,/网络/);
  await assert.rejects(api.respond({...events.at(-1),decision:'allowSession'}),/不支持/);
  await api.respond({...events.at(-1),decision:'allow',permissions:{danger:'ignore'}});
  assert.deepEqual(sent.at(-1).result,{permissions,scope:'turn'});
  for (const params of [{grantRoot:'wide'},{itemId:'unseen'}]) {
    api.request({id:3,method:'item/fileChange/requestApproval',params},true);
    assert.equal(sent.at(-1).result.decision,'decline');
  }
  api.remember({id:'edit',type:'fileChange',changes:[{kind:{type:'add'},path:'sample.txt',diff:'+sample'}]});
  api.request({id:4,method:'item/fileChange/requestApproval',params:{itemId:'edit'}},true);
  assert.match(events.at(-1).detail,/sample\.txt\n\+sample/);
  await api.respond({...events.at(-1),decision:'allow'});assert.equal(sent.at(-1).result.decision,'accept');
});

test('user input validates every upstream question and secret answers are absent from display events',async () => {
  const {api,events,sent} = setup();
  api.request({id:'input-1',method:'item/tool/requestUserInput',params:{questions:[
    {id:'key',header:'本次使用',question:'输入',isSecret:true},
    {id:'choice',header:'格式',question:'格式？',options:[{label:'文本',description:''}]},
  ]}},true);
  const {requestId} = events.at(-1);
  await assert.rejects(api.respond({requestId,decision:'answer',answers:{key:'test-secret',choice:'无效'}}));
  assert.equal(sent.length,0);
  await api.respond({requestId,decision:'answer',answers:{key:'test-secret',choice:'文本'}});
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0])),{id:'input-1',result:{answers:{key:{answers:['test-secret']},choice:{answers:['文本']}}}});
  assert.doesNotMatch(JSON.stringify(events),/test-secret/);
  api.close();
});

test('skipping a question returns no answers and cannot submit a second decision',async () => {
  const {api,events,sent} = setup();
  api.request({id:'skip',method:'item/tool/requestUserInput',params:{questions:[
    {id:'choice',header:'格式',question:'格式？',options:[{label:'文本',description:''}]},
  ]}},true);
  const {requestId,decisions} = events.at(-1);
  assert.deepEqual(decisions,['answer','cancel']);
  await api.respond({requestId,decision:'cancel'});
  assert.deepEqual(sent,[{id:'skip',result:{answers:{}}}]);
  await assert.rejects(api.respond({requestId,decision:'answer',answers:{choice:'文本'}}),/过期/);
  api.close();
});

test('Codex plan and tool steps hold visible outputs, exit codes, and subtask state',() => {
  const params = {plan:[{step:'读取文件',status:'completed'}]};
  assert.match(planStep(params).detail,/已完成.*读取文件/);
  const item = {id:'x',type:'commandExecution',command:'echo',exitCode:2,aggregatedOutput:'failed'};
  assert.deepEqual([codexItem(item,true).status,codexItem(item,true).detail],['error','echo\nfailed\n退出码 2']);
  const spawn = codexItem({id:'a',type:'collabAgentToolCall',tool:'spawnAgent',status:'completed',receiverThreadIds:['child']},true);
  const subtask = codexItem({id:'s',type:'collabAgentToolCall',tool:'wait',
    agentsStates:{child:{status:'completed',message:'done'},missing:{status:'notFound'},failed:{status:'errored'}}},true);
  assert.equal(subtask.kind,'subtask'); assert.match(subtask.detail,/child.*completed\ndone/);
  assert.equal(spawn.agents[0].status,'running');
  assert.equal(subtask.agents[0].id,spawn.agents[0].id);
  assert.deepEqual(subtask.agents.map(agent=>agent.status),['done','error']);
  assert.equal(codexItem(item,true).agents,undefined);
});

test('a secret response echoed in split assistant text, tool output or failure stays out of desktop events',async () => {
  const events = [], sent = [];
  const privacy = createTurnPrivacy(event => events.push(event),'fixture-auth-key');
  const api = createInteractions({privacy,emit:privacy.emit,send:message => sent.push(message)});
  api.request({id:1,method:'item/tool/requestUserInput',params:{questions:[{id:'password',header:'授权',
    question:'临时口令？',isSecret:true}]}},true);
  await api.respond({requestId:events.at(-1).requestId,decision:'answer',answers:{password:'private-answer-1'}});
  assert.equal(sent[0].result.answers.password.answers[0],'private-answer-1');
  for (const text of ['received pri','vate-ans','wer-1.']) privacy.emit({type:'delta',text});
  assert.equal(events.filter(e=>e.type === 'delta').map(e=>e.text).join(''),'received [已隐藏].');
  privacy.emit({type:'step',kind:'tool',detail:'stdout: private-answer-1, fixture-auth-key'});
  privacy.emit({type:'error',message:'failed private-answer-1'});
  api.request({id:2,method:'item/commandExecution/requestApproval',params:{command:'echo private-answer-1'}},true);
  assert.equal(sent.at(-1).result.decision,'decline');
  assert.doesNotMatch(JSON.stringify(events),/private-answer-1|fixture-auth-key/);
});

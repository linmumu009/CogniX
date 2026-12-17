'use strict';

// Exercise the actual managed executables through the production bridge. No
// personal accounts or external inference are needed for this test.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {startProviderFixture} = require('./provider-fixture.cjs');

// Exercise the full bridge, including provider selection and native ACP resume.
async function verifyDeepseekProtocols(paths, launchTurn, root) {
  const harness='deepseek', model='deepseek-v4.1-flash-1214';
  const cwd=await fs.mkdtemp(path.join(root,'protocol-'));
  for (const [protocol,endpoint] of Object.entries({
    'openai-chat':'/v1/chat/completions','openai-responses':'/v1/responses',
    'anthropic-messages':'/v1/messages',gemini:'/v1beta/models/'+model+':streamGenerateContent',
  })) {
    const fixture=await startProviderFixture(protocol,undefined,undefined,'COGNIX-OK',{id:model});
    const modelInfo={id:model,contextWindow:protocol==='openai-responses' ? 131072 : 32768,maxOutputTokens:4096};
    const provider={id:'local',protocol,apiKey:fixture.apiKey,baseUrl:fixture.baseUrl,revision:'1',modelInfo,model};
    try {
      let sessionId;
      const first=randomUUID();
      for (const prompt of [first,'continue']) {
        const events=[];
        const turn=launchTurn({...paths,interactiveApprovals:true},
          {harness,model,prompt,approvalMode:'ask',runId:randomUUID(),sessionId},cwd,event=>events.push(event),provider);
        const timer=setTimeout(()=>void turn.stop(),75000);
        try {await turn.closed;} finally {clearTimeout(timer);}
        assert.equal(events.at(-1)?.type,'done',JSON.stringify(events));
        assert.ok(events.some(event=>event.text?.includes('COGNIX-OK')));
        const next=events.find(event=>event.type==='session')?.sessionId;
        assert.ok(next);
        if (sessionId) assert.equal(next,sessionId);
        sessionId=next;
        assert.equal(events.at(-1).usage?.modelContextWindow,modelInfo.contextWindow,protocol);
        const wire=fixture.requests.at(-1);
        const limit=wire.max_output_tokens ?? wire.max_tokens ?? wire.max_completion_tokens ?? wire.generationConfig?.maxOutputTokens;
        assert.equal(limit,modelInfo.maxOutputTokens,protocol);
      }
      assert.equal(fixture.requests.length,2);
      assert.ok(JSON.stringify(fixture.requests[1]).includes(first));
      assert.ok(fixture.routes.every(route=>route.authorized));
      const countEndpoint={'openai-responses':'/v1/responses/input_tokens','anthropic-messages':'/v1/messages/count_tokens',
        gemini:'/v1beta/models/'+model+':countTokens'}[protocol];
      const calls=fixture.routes.filter(route=>route.method==='POST').map(route=>route.pathname);
      assert.deepEqual(calls,countEndpoint ? [countEndpoint,endpoint,countEndpoint,endpoint] : [endpoint,endpoint]);
      console.log(harness,protocol,'passed chat, context and output limits, and native resume.');
    } finally {await fixture.close();}
  }
}

async function verifyManagedAgents(paths, launchTurn, root) {
  await verifyDeepseekProtocols(paths,launchTurn,root);
  for (const [harness,approvalMode] of [['deepseek','ask'],['deepseek','never'],['deepseek','deepseek-full-access'],
    ['deepseek','deepseek-read-only'],['claude','ask']]) {
    const claude = harness==='claude';
    const model = claude ? 'claude-sonnet-4-6' : 'deepseek-v4-flash';
    const cwd = await fs.mkdtemp(path.join(root,'工作区-'));
    const name = randomUUID()+'.txt';
    const full = approvalMode==='deepseek-full-access';
    const readOnly = approvalMode==='deepseek-read-only';
    const file = path.join(claude || readOnly ? cwd : root,name);
    const inside = path.join(cwd,randomUUID()+'.txt');
    // Probe only generated files. dsh first rejects a restricted write and
    // can request extra permissions on an explicit retry of the same write.
    const write=(file_path,content,extra)=>({name:'write',args:{file_path,content,...extra}});
    const probes=claude ? [{name:'Bash',args:{command:'echo approval-probe > '+name}}] : [write(file,'probe')];
    if (!claude && !full) probes.push(write(file,'probe',
      {sandbox_permissions:'danger-full-access',justification:'Write the test file?'}));
    if (approvalMode==='never') probes.push(write(inside,'workspace'));
    const fixture = await startProviderFixture('anthropic-messages','v1',undefined,'COGNIX-OK',{id:model},()=>probes.shift());
    const provider = {id:'local',protocol:'anthropic-messages',apiKey:fixture.apiKey,baseUrl:fixture.baseUrl,
      revision:'1',modelInfo:{id:model},model};
    try {
      let sessionId;
      const first = randomUUID();
      for (const prompt of [first,'continue']) {
        const events=[];
        const turn=launchTurn({...paths,interactiveApprovals:true},
          {harness,model,prompt,approvalMode,runId:randomUUID(),sessionId},cwd,event=>{
            events.push(event);
            if (event.type==='request') turn.control({type:'respond',requestId:event.requestId,decision:'deny'});
          },provider);
        const timer=setTimeout(()=>void turn.stop(),75000);
        try {await turn.closed;} finally {clearTimeout(timer);}
        assert.equal(events.at(-1)?.type,'done',JSON.stringify(events));
        assert.ok(events.some(event=>event.text?.includes('COGNIX-OK')));
        const next=events.find(event=>event.type==='session')?.sessionId;
        assert.ok(next);
        if (!sessionId) {
          if (!claude && !full) {
            const result=fixture.requests[1]?.messages?.at(-1)?.content;
            assert.ok(result?.some(part=>part.type==='tool_result' && part.is_error===true),
              'The initial write must be blocked before requesting extra permissions.');
          }
          const request=events.find(event=>event.type==='request');
          if (full) {
            assert.equal(request,undefined);
            assert.equal(await fs.readFile(file,'utf8'),'probe');
          } else if (approvalMode==='never' || readOnly) {
            assert.equal(request,undefined);
            assert.ok(events.some(event=>event.type==='status' && event.text.includes('已按本轮访问范围拒绝')),JSON.stringify(events));
          } else {
            assert.ok(request?.detail?.includes(name),JSON.stringify(events));
            assert.ok(events.some(event=>event.type==='requestResolved' && event.outcome==='deny'));
          }
          if (!full) await assert.rejects(fs.access(file),{code:'ENOENT'});
          if (approvalMode==='never') assert.equal(await fs.readFile(inside,'utf8'),'workspace');
        } else {
          assert.equal(next,sessionId);
          if (full || readOnly) assert.ok(next.startsWith(full?'dsh-full-':'dsh-read-'));
          const body=JSON.stringify(fixture.requests.at(-1).messages);
          assert.ok(body.includes(first) && body.includes(prompt));
        }
        sessionId=next;
      }
      assert.ok(fixture.requests.length>=3 && fixture.requests.every(request=>request.model===model));
      assert.ok(fixture.routes.every(route=>route.authorized));
      if (full) {
        const events=[], count=fixture.requests.length;
        const stale=launchTurn({...paths,interactiveApprovals:true},
          {harness,model,prompt:'test stale session',approvalMode:'ask',runId:randomUUID(),sessionId},cwd,e=>events.push(e),provider);
        await stale.closed;
        assert.equal(events.at(-1)?.type,'error');
        assert.match(events.at(-1).message,/访问范围/);
        assert.equal(fixture.requests.length,count);
      }
      console.log(harness,approvalMode,'passed managed chat, file access and native resume.');
    } finally {await fixture.close();}
  }
}
module.exports={verifyManagedAgents,verifyDeepseekProtocols};

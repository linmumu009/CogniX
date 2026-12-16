'use strict';

// Exercise the actual managed executables through the production bridge. No
// personal accounts or external inference are needed for this test.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {startProviderFixture} = require('./provider-fixture.cjs');

async function verifyManagedAgents(paths, launchTurn, root) {
  for (const [harness,approvalMode] of [['deepseek','ask'],['deepseek','never'],['claude','ask']]) {
    const claude = harness==='claude';
    const model = claude ? 'claude-sonnet-4-6' : 'deepseek-v4-flash';
    const cwd = await fs.mkdtemp(path.join(root,'工作区-'));
    const name = randomUUID()+'.txt';
    const file = path.join(claude ? cwd : root,name);
    let calls=0;
    const fixture = await startProviderFixture('anthropic-messages','v1',undefined,'COGNIX-OK',{id:model},()=>{
      if (claude && calls++===0) return {name:'Bash',args:{command:'echo approval-probe > '+name}};
      // dsh first denies the out-of-workspace operation, then asks the host
      // for permission on an explicit retry of that very same operation.
      if (!claude && calls++<2) return {name:'write',args:{file_path:file,content:'probe',
        ...(calls===2 && {sandbox_permissions:'danger-full-access',justification:'Write the test file?'})}};
    });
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
          if (!claude) {
            const result=fixture.requests[1]?.messages?.at(-1)?.content;
            assert.ok(result?.some(part=>part.type==='tool_result' && part.is_error===true),
              'The initial write must be blocked before requesting extra permissions.');
          }
          const request=events.find(event=>event.type==='request');
          if (approvalMode==='never') {
            assert.equal(request,undefined);
            assert.ok(events.some(event=>event.type==='status' && event.text.includes('拒绝额外权限')),JSON.stringify(events));
          } else {
            assert.ok(request?.detail?.includes(name),JSON.stringify(events));
            assert.ok(events.some(event=>event.type==='requestResolved' && event.outcome==='deny'));
          }
          await assert.rejects(fs.access(file),{code:'ENOENT'});
        } else {
          assert.equal(next,sessionId);
          const body=JSON.stringify(fixture.requests.at(-1).messages);
          assert.ok(body.includes(first) && body.includes(prompt));
        }
        sessionId=next;
      }
      assert.ok(fixture.requests.length>=3 && fixture.requests.every(request=>request.model===model));
      assert.ok(fixture.routes.every(route=>route.authorized));
      console.log(harness,approvalMode,'passed managed chat, denial and native resume.');
    } finally {await fixture.close();}
  }
}
module.exports={verifyManagedAgents};

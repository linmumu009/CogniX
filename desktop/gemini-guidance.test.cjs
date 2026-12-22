'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {launchGeminiTurn}=require('./gemini-acp.cjs');

function fakeAgent() {
  const sessionId='demo';
  const send=frame=>console.log(JSON.stringify({jsonrpc:'2.0',...frame}));
  let promptId;
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    require('node:fs').appendFileSync('wire',line+'\n');
    const {id,method}=JSON.parse(line);
    if (method==='initialize') {
      send({id,result:{protocolVersion:1,agentInfo:{name:'gemini-cli',version:process.env.VERSION},
        agentCapabilities:{loadSession:true,promptCapabilities:{image:true,embeddedContext:true}}}});
    } else if (method==='session/new') {
      send({id,result:{sessionId,modes:{availableModes:[{id:'default'}]}}});
    } else if (method==='session/set_mode') send({id,result:{currentModeId:'default'}});
    else if (method==='session/prompt') {
      promptId=id;
      send({id:17,method:'session/request_permission',params:{sessionId,toolCall:{toolCallId:'tool',title:'Review'},
        options:[{optionId:'once',kind:'allow_once'},{optionId:'reject',kind:'reject_once'}]}});
    } else if (id===17) {
      send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}});
      send({id:promptId,result:{stopReason:'end_turn'}});
    }
  });
}

for (const version of ['0.71.1','0.74.1','0.75.0-preview.1']) {
  test('Gemini '+version+' refuses steering without interrupting the active prompt or answering permission',async t=>{
    const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'cx-gemini-guidance-'));
    t.after(()=>fs.rm(cwd,{recursive:true,force:true,maxRetries:3}));
    await fs.writeFile(path.join(cwd,'gemini-acp'),'('+fakeAgent.toString()+')()');
    const paths={executable:process.execPath,interactiveApprovals:true,harnessVersion:version,env:{...process.env,VERSION:version}};
    const events=[],approval=Promise.withResolvers();
    const turn=launchGeminiTurn(paths,{harness:'gemini',prompt:'original',approvalMode:'ask'},cwd,event=>{
      events.push(event);
      if (event.type==='request') approval.resolve(event.requestId);
    },[],child=>Promise.resolve(child.kill()));
    const timer=setTimeout(()=>void turn.stop(),10000);
    try {
      const requestId=await Promise.race([approval.promise,turn.closed]);
      assert.ok(requestId,JSON.stringify(events.at(-1)));
      await assert.rejects(async()=>turn.control({type:'steer',text:'extra message',requestId}),{deliveryNotSent:true});
      await turn.control({type:'respond',requestId,decision:'deny'});
      await turn.closed;
    } finally {clearTimeout(timer);await turn.stop();}
    const wire=(await fs.readFile(path.join(cwd,'wire'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(wire.map(m=>m.method),['initialize','session/new','session/set_mode','session/prompt',undefined]);
    assert.deepEqual(wire[3].params.prompt,[{type:'text',text:'original'}]);
    assert.deepEqual(wire[4].result.outcome,{outcome:'selected',optionId:'reject'});
    assert.equal(wire[4].id,17);
    assert.equal(events.some(event=>event.steer),false);
    assert.equal(events.at(-1)?.type,'done');
  });
}

'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {launchQwenMediaTurn}=require('./qwen-media-turn.cjs');
const {qwenGuidance}=require('./qwen-guidance.cjs');

function fakeAgent() {
  const sessionId='saved', promptId=sessionId+'########3', {SCENARIO,VERSION}=process.env;
  const send=frame=>console.log(JSON.stringify({jsonrpc:'2.0',...frame}));
  const life=(executionId,extra={})=>send({method:'session/update',params:{sessionId,
    update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:''},
      _meta:{executionLifecycle:{v:1,kind:'request',phase:'started',executionId,sessionId,promptId,...extra}}}}});
  const drain=(id,params)=>send({id,method:'craft/drainMidTurnQueue',params:{sessionId,...params}});
  function complete() {
    send({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'done'}}}});
    send({id:3,result:{stopReason:'end_turn'}});
  }
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    require('node:fs').appendFileSync('wire',line+'\n');
    const {id,method}=JSON.parse(line);
    if (method==='initialize') {
      send({id,result:{protocolVersion:1,agentInfo:{name:'qwen-code',version:VERSION},agentCapabilities:{loadSession:true}}});
    } else if (method==='session/load') {
      life('old');
      send({id,result:{sessionId,models:{currentModelId:'m',availableModels:[{modelId:'m',_meta:{authType:'openai'}}]},
        modes:{availableModes:[{id:'default'}]}}});
    } else if (method==='session/set_mode') send({id,result:{currentModeId:'default'}});
    else if (method==='session/prompt') {
      life('worker',{subagentId:'sub'});
      life('real');
      if (SCENARIO==='no-pull') return complete();
      if (SCENARIO==='stop') return;
      drain(10,{sessionId:'different'});
      drain(11,{promptId:'saved########1'});
      drain(12,{promptId,subagentId:'sub'});
      drain(0,SCENARIO==='with-id'?{promptId}:{});
      drain(13,{});
    } else if (id===13) {
      life('real');
      life('worker2',{subagentId:'sub'});
      if (SCENARIO!=='unconfirmed') life('next');
      complete();
    }
  });
}

async function simulate(t,scenario,installed='0.30.9',version=installed) {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'cx-qwen-guidance-'));
  t.after(()=>fs.rm(cwd,{recursive:true,force:true,maxRetries:3}));
  await fs.writeFile(path.join(cwd,'qwen-acp'),'('+fakeAgent.toString()+')()');
  const paths={executable:process.execPath,interactiveApprovals:true,harnessVersion:installed,
    env:{...process.env,SCENARIO:scenario,VERSION:version}};
  const events=[];
  let delivery;
  const request={harness:'qwen',prompt:'test',sessionId:'saved',approvalMode:'ask'};
  const turn=launchQwenMediaTurn(paths,request,cwd,event=>{
    events.push(event);
    if (event.type==='capabilities' && event.steer) {
      delivery=turn.control({type:'steer',text:'new guidance'}).then(()=>'accepted',error=>error);
      if (scenario==='stop') void turn.stop();
    }
  },[],child=>Promise.resolve(child.kill()));
  const timer=setTimeout(()=>void turn.stop(),10000);
  try {await turn.closed;} finally {clearTimeout(timer);}
  const wire=(await fs.readFile(path.join(cwd,'wire'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(wire.filter(m=>m.method==='session/prompt').length,1);
  assert.equal(wire.filter(m=>m.method==='session/cancel').length,Number(scenario==='stop'));
  assert.equal(events.at(-1)?.type,scenario==='stop'?'cancelled':'done');
  return {delivery:await delivery,events,responses:wire.filter(m=>!m.method)};
}

test('Qwen stable and preview reply to one matching pull only and wait for the next foreground request',async t=>{
  for (const version of ['0.28.6','0.30.2-preview.0','0.30.9']) {
    const {delivery,events,responses}=await simulate(t,version==='0.28.6'?'with-id':'normal',version);
    assert.equal(delivery,'accepted');
    assert.deepEqual(events.slice(0,2).map(e=>e.type),['session','capabilities']);
    assert.deepEqual(responses.map(m=>[m.id,m.result.messages]),[[10,[]],[11,[]],[12,[]],[0,['new guidance']],[13,[]]]);
  }
});

test('Qwen returns unpulled guidance on text-only completion and stop, but flags unconfirmed pulls',async t=>{
  for (const scenario of ['no-pull','stop','unconfirmed']) {
    const {delivery}=await simulate(t,scenario);
    assert.equal(delivery[scenario==='unconfirmed'?'deliveryUncertain':'deliveryNotSent'],true);
  }
});

test('Qwen independent preview, unknown versions and handshake mismatches never enable 0.x steering',async t=>{
  for (const versions of [['1.0.0-preview.2'],['0.30.99'],['0.30.9','0.30.6']]) {
    const {events,delivery}=await simulate(t,'no-pull',...versions);
    assert.equal(events.some(e=>e.steer),false);
    assert.equal(delivery,undefined);
  }
});

function makeGuidance(privacy) {
  const guide=qwenGuidance('0.30.9',{version:'0.30.9'},()=>{},privacy);
  const observe=id=>guide.observe({sessionUpdate:'agent_message_chunk',_meta:{executionLifecycle:{
    v:1,kind:'request',sessionId:'s',promptId:'s########2',executionId:id,phase:'started'}}},'s');
  const drain=id=>{
    let messages;
    guide.request({id,method:'craft/drainMidTurnQueue',params:{sessionId:'s'}},response=>{messages=response.result.messages;});
    return messages;
  };
  return {guide,observe,drain};
}

test('Qwen refuses invalid controls, stale drain IDs and concurrent delivery',async()=>{
  const {guide,observe,drain}=makeGuidance();
  const action={type:'steer',text:'abc'};
  assert.throws(()=>guide.control(action),{deliveryNotSent:true});
  observe('1');
  for (const invalid of [{text:''},{text:' /goal reset'},{text:'@session:old'},{text:'x'.repeat(8001)},{images:[{}]}])
    assert.throws(()=>guide.control({...action,...invalid}),{deliveryNotSent:true});
  const first=guide.control(action);
  assert.throws(()=>guide.control(action),{deliveryNotSent:true});
  assert.deepEqual(drain(1),['abc']);
  observe('2');
  await first;
  const second=guide.control(action);
  assert.deepEqual(drain(1),[]);
  assert.deepEqual(drain(2),['abc']);
  observe('1'); // A replay of an older request is not an acknowledgment.
  guide.observe({sessionUpdate:'agent_message_chunk',content:{text:'✗ **UserPromptSubmit blocked**: denied'}},'s');
  await assert.rejects(second,{deliveryUncertain:true});
});

test('Qwen never hands a shell command or an active connection key to the pull endpoint',()=>{
  const {createTurnPrivacy}=require('./turn-privacy.cjs');
  const privacy=createTurnPrivacy(()=>{},'test-connection-key');
  const {guide,observe,drain}=makeGuidance(privacy);
  observe('1');
  privacy.remember('test-ephemeral-key');
  for (const text of [' !echo hello','value=test-connection-key','use test-ephemeral-key']) {
    assert.throws(()=>guide.control({type:'steer',text}),{deliveryNotSent:true});
  }
  assert.deepEqual(drain(1),[]);
});

test('Qwen timeouts never replay or promote an unconfirmed input',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for (const pulled of [false,true]) {
    const {guide,observe,drain}=makeGuidance();
    observe('1');
    const result=guide.control({type:'steer',text:'test'});
    if (pulled) drain(0);
    t.mock.timers.tick(60001);
    await assert.rejects(result,pulled?{deliveryUncertain:true}:{deliveryNotSent:true});
    assert.deepEqual(drain(1),[]);
  }
});

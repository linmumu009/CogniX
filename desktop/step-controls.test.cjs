'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {setTimeout:delay} = require('node:timers/promises');
const {launchStepTurn} = require('./step-rpc.cjs');
const {stepDialogs} = require('./step-dialogs.cjs');
const {createTurnPrivacy} = require('./turn-privacy.cjs');

// Drive a real stdio child. Gates separate the upstream queue acknowledgement,
// the native user message, and the independently emitted agent_settled.
async function fixture(t,handler) {
  const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-step-controls-'));
  const script=[
    "const fs=require('node:fs'); const send=obj=>process.stdout.write(JSON.stringify(obj)+'\\n');",
    "const ack=(r,fields={})=>send({type:'response',id:r.id,command:r.type,success:true,...fields});",
    "const user=text=>{for(const type of ['message_start','message_end']) send({type,message:{role:'user',content:[{type:'text',text}]}});};",
    "const answer=text=>send({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text}]}});",
    "const wait=fn=>{const timer=setInterval(()=>{if(fs.existsSync('go')){clearInterval(timer);fn();}},5);};",
    "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const req=JSON.parse(line);",
    "fs.appendFileSync('receipts', JSON.stringify(req)+'\\n');",
    "if(req.type==='get_state')return ack(req,{data:{sessionId:'real-session',model:{input:['text','image']}}});",
    "if(req.type==='prompt'){ack(req); send({type:'agent_start'});user(req.message);answer('first');return;}",
    handler,"});"
  ].join('\n');
  await fs.writeFile(path.join(cwd,'stepcode-rpc'),script);
  const events=[];
  const turn=launchStepTurn({executable:process.execPath,env:process.env,interactiveStep:true,
    loadImage:async image=>({kind:'image',mime:image.mime,dataUrl:'data:'+image.mime+';base64,c2FtcGxl'})},
    {prompt:'start',sessionId:'real-session'},cwd,event=>events.push(event),[],async child=>child.kill());
  t.after(async()=>{await turn.stop();await fs.rm(cwd,{recursive:true,force:true,maxRetries:3});});
  async function waitFor(predicate) {
    for (let i=0;i<1000;i++) {
      const event=events.find(predicate);
      if(event) return event;
      if(events.some(e=>['done','error','cancelled'].includes(e.type))) assert.fail(JSON.stringify(events.at(-1)));
      await delay(10);
    }
    assert.fail('Timed out waiting for Step event');
  }
  await waitFor(e=>e.type==='capabilities');
  return {turn,events,waitFor,release:()=>fs.writeFile(path.join(cwd,'go'),'1'),
    receipts:async()=>(await fs.readFile(path.join(cwd,'receipts'),'utf8')).trim().split('\n').map(line=>JSON.parse(line))};
}

test('native ACK, image delivery and follow-up answer boundaries are distinct',async t=>{
  const {turn,events,release,receipts}=await fixture(t,`
    if(req.type==='steer') {send({type:'queue_update',steering:[req.message],followUp:[]});return ack(req);}
    if(req.type==='follow_up') {
      ack(req);
      send({type:'entry_appended',entry:{message:{role:'user',content:'guide'}}});
      wait(()=>{
        send({type:'queue_update',steering:[],followUp:['next']});
        user('guide');
        send({type:'queue_update',steering:[],followUp:[]});
        user(req.message);answer('second');send({type:'agent_settled'});
      });
    }
  `);
  const submit=(type,inputId,text,mime)=>turn.control({type,inputId,text,images:[{imageHash:inputId,mime}]});
  await submit('steer','a','guide','image/gif');
  await assert.rejects(submit('steer','c','another','image/png'),/同类/);
  await submit('follow_up','b','next','image/webp');
  assert.deepEqual(events.filter(e=>e.type==='nativeQueued').map(e=>e.inputId),['a','b']);
  assert.ok(events.every(e=>e.type!=='nativeDelivery'));
  await release();await turn.closed;
  const delivered=events.filter(e=>e.type==='nativeDelivery');
  assert.deepEqual(delivered.map(e=>[e.inputId,e.mode,e.sessionId]),[['a','steer','real-session'],['b','follow_up','real-session']]);
  assert.deepEqual(delivered[1].previousResult,{type:'done'});
  assert.deepEqual(events.filter(e=>e.type==='delta').map(e=>e.text),['first','second']);
  assert.equal(events.at(-1).type,'done');
  assert.deepEqual((await receipts()).filter(r=>r.images).map(r=>r.images[0].mimeType),['image/gif','image/webp']);
});

test('a user message can prove delivery before a missing ACK and close',async t=>{
  const {turn,events}=await fixture(t,"if(req.type==='follow_up'){user(req.message);process.stdout.end(()=>process.exit(1));}");
  await turn.control({type:'follow_up',inputId:'b',text:'next'});
  await turn.closed;
  assert.deepEqual(events.filter(e=>e.type.startsWith('native')).map(e=>e.type),['nativeDelivery']);
  assert.equal(events.at(-1).type,'error');
});

test('identical captions with different images correlate to the delivered native input',async t=>{
  const {turn,events,release}=await fixture(t,`
    if(req.type==='steer') {global.guide=req;return ack(req);}
    if(req.type==='follow_up') {
      ack(req);wait(()=>{
        // Keep the same caption while delivering the follow-up first.
        for(const input of [req,global.guide]){
          for(const type of ['message_start','message_end'])send({type,message:{role:'user',content:input.images}});
        }
        answer('last');send({type:'agent_settled'});
      });
    }
  `);
  const submit=(type,inputId,mime)=>turn.control({type,inputId,text:'',images:[{imageHash:inputId,mime}]});
  await submit('steer','guide','image/png');await submit('follow_up','next','image/gif');
  await release();await turn.closed;
  assert.deepEqual(events.filter(e=>e.type==='nativeDelivery').map(e=>e.inputId),['next','guide']);
  assert.equal(events.at(-1).type,'done');
});

test('reply changes during image preparation reject before writing a command',async t=>{
  const {turn,receipts}=await fixture(t,`
    if(req.type==='clear_queue')return ack(req,{data:{steering:[],followUp:[]}});
    if(req.type==='abort'){ack(req);send({type:'agent_settled'});}
  `);
  await assert.rejects(turn.control({type:'steer',inputId:'stale',text:'stale',images:[{imageHash:'a',mime:'image/png'}],
    assertCurrentReply(){throw new Error('answer changed');}}),/answer changed/);
  await turn.stop();
  assert.ok(!(await receipts()).some(r=>r.type==='steer'));
});

test('native cancellation clears queued messages before abort and retires them once',async t=>{
  const {turn,events,receipts}=await fixture(t,`
    if(req.type==='follow_up')return ack(req);
    if(req.type==='clear_queue')return ack(req,{data:{steering:[],followUp:['hold']}});
    if(req.type==='abort'){send({type:'agent_settled'});return ack(req);}
  `);
  await turn.control({type:'follow_up',inputId:'b',text:'hold'});
  await turn.stop();
  assert.deepEqual(events.filter(e=>e.type.startsWith('native')).map(e=>e.type),['nativeQueued','nativeDropped']);
  assert.equal(events.filter(e=>e.type==='cancelled').length,1);
  assert.deepEqual((await receipts()).slice(-2).map(r=>r.type),['clear_queue','abort']);
});

test('explicit refusal leaves the running reply intact and does not retain a duplicate draft',async t=>{
  const {turn,events}=await fixture(t,`
    if(req.type==='steer'){ack(req,{success:false,error:'fixture rejected'});send({type:'agent_settled'});}
  `);
  await assert.rejects(turn.control({type:'steer',inputId:'a',text:'guide'}),/fixture rejected/);
  await turn.closed;
  assert.deepEqual(events.filter(e=>e.type.startsWith('native')),[]);
  assert.equal(events.at(-1).type,'done');
});

test('Step extension responses, expiry, select validation, and private editor values',async()=>{
  const events=[],wire=[];
  const privacy=createTurnPrivacy(e=>events.push(e),'fixture-api-key');
  const dialog=stepDialogs({emit:privacy.emit,send:async value=>wire.push(value),interactive:true,privacy});
  const open=(id,method,extra={})=>{
    dialog.receive({type:'extension_ui_request',id,method,title:'Choose an action',...extra});
    return events.at(-1);
  };
  for (const [decision,field,value] of [['allow','confirmed',true],['deny','confirmed',false],['cancel','cancelled',true]]) {
    const {requestId,decisions}=open(decision,'confirm');
    assert.deepEqual(decisions,['allow','deny','cancel']);
    await dialog.respond({requestId,decision});
    assert.deepEqual(wire.at(-1),{type:'extension_ui_response',id:decision,[field]:value});
    await assert.rejects(dialog.respond({requestId,decision}),/过期/);
    assert.equal(open(decision,'confirm').type,'requestResolved');
  }
  const select=open('select','select',{options:['one','two']});
  await assert.rejects(dialog.respond({requestId:select.requestId,decision:'answer',answers:{value:'three'}}),/输入/);
  await dialog.respond({requestId:select.requestId,decision:'answer',answers:{value:'two'}});
  assert.equal(wire.at(-1).value,'two');
  const editor=open('edit','editor',{prefill:'old text'});
  assert.deepEqual(editor.ephemeralValues,{value:'old text'});assert.ok(editor.requiresPrefill);
  privacy.emit({type:'status',text:'old text'});
  assert.equal(events.at(-1).text,'[已隐藏]');
  await dialog.respond({requestId:editor.requestId,decision:'answer',answers:{value:'private input'}});
  privacy.emit({type:'delta',text:'private '});
  privacy.emit({type:'nativeDelivery',mode:'steer'});
  privacy.emit({type:'delta',text:'input'});
  privacy.emit({type:'nativeDelivery',mode:'follow_up',previousNote:'private input',previousResult:{message:'private input'}});
  assert.ok(!JSON.stringify(events).includes('private input'));
  assert.equal(wire.at(-1).value,'private input');
  const exp=open('exp','input',{timeout:10});await delay(25);
  assert.deepEqual(events.at(-1),{type:'requestResolved',requestId:exp.requestId,outcome:'expired'});
  assert.deepEqual(open('exp','input'),events.at(-1));
  open('bad','custom');assert.equal(wire.at(-1).cancelled,true);
  open('sensitive','editor',{prefill:'fixture-api-key'});assert.equal(wire.at(-1).cancelled,true);
  const active=open('pending','input');dialog.close(true);
  assert.equal(wire.at(-1).cancelled,true);assert.equal(events.at(-1).requestId,active.requestId);
  assert.equal(dialog.pending,0);
});

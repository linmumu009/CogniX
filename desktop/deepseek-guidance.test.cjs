'use strict';

const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {deepseekGuidance} = require('./deepseek-guidance.cjs');

const info = {name:'deepseek-harness-acp',version:'0.0.1'};
const base = '- id: acp\n  config: {"provider":"cognix","model":"sample"}\n';
function profile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'cx-dsh-test-'));
  t.after(()=>fs.rmSync(dir,{force:true,recursive:true,maxRetries:5}));
  fs.writeFileSync(path.join(dir,'cognix.yml'),base);
  return {dir,paths:{harnessVersion:'0.2.3-alpha.3',interactiveApprovals:true,env:{COGNIX_PROVIDER_PROFILE:dir},
    privacy:{contains:text=>text.includes('credential')}}};
}
function host(t,p = profile(t)) {
  const {createGuidance} = deepseekGuidance(p.paths,{});
  const events=[], frames=[];
  const guidance = createGuidance(info,event=>events.push(event),frame=>frames.push(frame));
  t.after(()=>guidance.close());
  const sessionId=randomUUID(), seed=randomUUID(), turn=1;
  function observe(meta,session=sessionId) {
    guidance.observe({sessionUpdate:'agent_message_chunk',content:{type:'text',text:''},
      _meta:{cognix:{v:1,turn,seed,...meta}}},session);
  }
  guidance.start(sessionId);
  return {sessionId,seed,turn,observe,guidance,events,frames};
}

test('DSH accepts only the active attempt and counts each committed step once', t => {
  const {observe,events,guidance} = host(t);
  const step = {status:'usage',id:1,usage:{inputTokens:10,cacheReadTokens:4,cacheWriteTokens:2,outputTokens:3,reasoningTokens:1}};
  observe(step);
  observe({status:'ready'});
  observe({status:'preview',text:'ignored'},randomUUID());
  observe({status:'preview',text:'**live**'});
  observe({...step,turn:2});
  observe(step);observe(step);observe({...step,id:2});
  observe({status:'ended'});
  assert.deepEqual(events.filter(e=>e.type==='previewDelta'),[{type:'previewDelta',text:'**live**'}]);
  assert.deepEqual(guidance.turnUsage(),{input:32,output:6,total:38,cacheRead:8,cacheWrite:4,reasoning:2});
});

test('DSH uses a separate atomic patch only for verified local ACP workers', t => {
  const {paths,dir}=profile(t);
  for (const extra of [{ephemeral:true},{interactiveApprovals:false},{qwenSubscription:true},
    {harnessVersion:'0.3.0-rc.4'},{harnessVersion:''}]) {
    paths.env.cognix_provider_dsh_guidance='1';
    assert.deepEqual(deepseekGuidance({...paths,...extra},{}),{});
    assert.deepEqual(paths.env,{COGNIX_PROVIDER_PROFILE:dir});
  }
  assert.deepEqual(deepseekGuidance(paths,{compact:true}),{});
  assert.deepEqual(fs.readdirSync(dir),['cognix.yml']);
  paths.harnessVersion='0.3.0-rc.2';
  const adapter=deepseekGuidance(paths,{prompt:'private-first-prompt'});
  assert.equal(paths.env.COGNIX_PROVIDER_DSH_GUIDANCE,'1');
  assert.equal(fs.readFileSync(path.join(dir,'cognix.yml'),'utf8'),base);
  const patch=fs.readFileSync(path.join(dir,'cognix-guidance.yml'),'utf8');
  assert.ok(patch.startsWith(base+'\n- insert:'));
  assert.ok(!patch.includes('private-first-prompt'));
  assert.equal(adapter.createGuidance({...info,version:'0.0.2'}),undefined);
  assert.equal(adapter.createGuidance({...info,name:'other'}),undefined);
  fs.unlinkSync(path.join(dir,'cognix.yml'));
  assert.deepEqual(deepseekGuidance(paths,{}),{});
  assert.equal(paths.env.COGNIX_PROVIDER_DSH_GUIDANCE,undefined);
  assert.deepEqual(fs.readdirSync(dir),['cognix-guidance.yml']);
});

test('DSH host matches worker, native turn, first message and pending ID', async t => {
  const {sessionId,seed,turn,observe,guidance,events,frames}=host(t);
  const text='只改这份文档。';
  observe({status:'ready'},randomUUID());
  observe({status:'ready',turn:0});
  assert.equal(events.length,0);
  assert.throws(()=>guidance.control({text}),{deliveryNotSent:true});
  observe({status:'ready'});
  assert.deepEqual(events,[{type:'capabilities',steer:true}]);
  for (const action of [{text:' '},{text:'x'.repeat(8001)},{text:' /compact'},{text:'!do'},
    {text:'credential'},{text,images:[{}]},{text,attachments:[{}]}])
    assert.throws(()=>guidance.control(action),{deliveryNotSent:true});
  const delivery=guidance.control({text});
  const id=frames[0].params.id;
  assert.deepEqual(frames,[{method:'_cognix/steer',params:{id,sessionId,seed,turn,text}}]);
  const committed={status:'committed',id};
  observe(committed,randomUUID());
  for (const extra of [{seed:randomUUID()},{id:randomUUID()},{turn:2},{v:0}]) observe({...committed,...extra});
  assert.throws(()=>guidance.control({text}),{deliveryNotSent:true});
  observe(committed);
  await delivery;
  const second=guidance.control({text});
  observe(committed);
  observe({status:'rejected',id:frames[1].params.id});
  await assert.rejects(second,{deliveryNotSent:true});
  const last=guidance.control({text});
  observe({status:'ended'});
  await assert.rejects(last,{deliveryUncertain:true});
  assert.throws(()=>guidance.control({text}),{deliveryNotSent:true});
  assert.deepEqual(events.at(-1),{type:'capabilities',steer:false});
});

// Run the actual embedded plugin with separate private pipes but the same
// provider directory and session ID, simulating two worker processes.
function worker(dir,sessionId) {
  const text=fs.readFileSync(path.join(dir,'cognix-guidance.yml'),'utf8');
  const source=Buffer.from(text.match(/data:text\/javascript;base64,([^"]+)/)[1],'base64').toString();
  const ctx=new EventEmitter(), input=new EventEmitter(), output=[], steered=[];
  const agent={id:sessionId,session:{id:sessionId},status:'running',steer:msg=>steered.push(msg)};
  const controller=new AbortController();
  const stdin={};
  vm.runInNewContext(source.replace(/^import .*\n/,'').replace(/^export /gm,'')+'\napply(ctx)',{
    ctx,process:{stdin,stdout:{write:line=>output.push(JSON.parse(line).params.update._meta.cognix)}},
    createInterface:({input:pipe})=>{assert.equal(pipe,stdin);return input;}
  });
  const turn=3, seed=randomUUID();
  const submit=(message,which=agent) => ctx.emit('session/event',which.session,{type:'user/message',data:message});
  const claim=(message,which=agent) => ctx.emit('agent/inbox/claimed',{agent:which,message,turn});
  const first={id:seed,role:'user',source:{kind:'user'}};
  claim(first);
  ctx.emit('agent/pre-step',{agent,turn,signal:controller.signal},()=>{});
  submit(first);
  assert.deepEqual(output,[{status:'ready',turn,seed,v:1}]);
  const send=params=>input.emit('line',JSON.stringify({jsonrpc:'2.0',method:'_cognix/steer',params}));
  return {controller,claim,submit,send,output,steered,params:{sessionId,turn,seed,id:randomUUID(),text:'next'}};
}

test('DSH plugin isolates workers, avoids duplicates and honours cancellation', t => {
  const {dir,paths}=profile(t);
  deepseekGuidance(paths,{});
  const sessionId=randomUUID(), a=worker(dir,sessionId), b=worker(dir,sessionId);
  a.send(b.params);
  a.send({...a.params,turn:4});
  a.send({...a.params,sessionId:randomUUID()});
  assert.equal(a.steered.length,0);
  a.send(a.params);
  a.send(a.params);
  assert.equal(a.steered.length,1);
  const msg=a.steered[0];
  a.submit(msg);
  a.claim(msg,{session:{id:'child'}});
  a.submit(msg);
  a.claim(msg);
  a.submit({...msg,content:[{type:'text',text:'other'}]});
  assert.equal(a.output.length,1);
  a.submit(msg);
  a.send(a.params);
  assert.equal(a.steered.length,1);
  assert.equal(a.output.at(-1).status,'committed');
  assert.equal(a.output.at(-1).id,a.params.id);
  b.controller.abort();
  b.send(b.params);
  assert.equal(b.steered.length,0);
  assert.equal(b.output.at(-1).status,'ended');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {launchStepTurn} = require('./step-rpc.cjs');

// The public RPC returns the selected user message's text but excludes that
// message from the new session. Repeated text must not determine the cut.
async function fixture(t,{version='0.2.1',anchor,mode,compact=false}={}) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-step-history-'));
  t.after(()=>fs.rm(cwd,{recursive:true,force:true,maxRetries:3}));
  await fs.writeFile(path.join(cwd,'stepcode-rpc'),`
    const fs = require('node:fs'), mode = ${JSON.stringify(mode)};
    const send = e=>process.stdout.write(JSON.stringify(e)+'\\n');
    let sessionId = process.argv[process.argv.indexOf('--session')+1], ids=['a','b','c'];
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const req = JSON.parse(line);
      fs.appendFileSync('calls',line+'\\n');
      const reply = (data,error)=>send({type:'response',command:req.type,id:req.id,success:!error,data,error});
      if (req.type==='get_state') return reply({sessionId,model:{id:mode==='wrongModel' && sessionId==='child' ? 'other':'example'}});
      if (req.type==='get_fork_messages') {
        if (ids.includes('d') && mode==='missingMetadata') return reply(null,'unsupported');
        return reply({messages:ids.map(entryId=>({entryId,text:'same'}))});
      }
      if (req.type==='clone' || req.type==='fork') {
        if (mode!=='same') sessionId='child';
        if (req.type==='fork') ids=ids.slice(0,ids.indexOf(req.entryId));
        if (mode==='stale') ids[0]='other';
        return reply({cancelled:mode==='cancelled',text:'same'});
      }
      if (req.type==='compact') return mode==='short' ? reply(null,'Nothing to compact') : reply({summary:'private'});
      if (req.type!=='prompt') throw Error(req.type);
      ids.push('d');
      send({type:'agent_start'});
      send({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'OK'}]}});
      send({type:'agent_settled'});
      reply();
    });
  `);
  const events=[];
  const turn=launchStepTurn({
    executable:process.execPath,env:process.env,interactiveStep:true,stepVersion:version,
    ...(anchor && {nativeFork:{threadId:'source',lastTurnId:anchor}}),
  },{
    prompt:compact ? '/compact':'new',compact,model:'example',
    ...(anchor ? {forkFrom:{chatId:'chat',replyId:'reply'}}:{sessionId:'source'}),
  },cwd,event=>events.push(event),[],async child=>child.kill());
  const timer=setTimeout(()=>turn.stop(),5000);
  try {await turn.closed;} finally {clearTimeout(timer);}
  const calls=(await fs.readFile(path.join(cwd,'calls'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  return {events,calls};
}

test('Step RPC keeps the selected answer and sends only the new prompt to a verified child',async t=>{
  for (const [version,anchor,command] of [['0.1.8','a','fork'],['0.2.0','b','fork'],['0.2.1','c','clone']]) {
    const {calls,events}=await fixture(t,{version,anchor});
    assert.deepEqual(calls.map(r=>r.type),['get_state','get_fork_messages',command,'get_state','get_fork_messages','prompt','get_fork_messages']);
    assert.equal(calls[2].entryId,({a:'b',b:'c'})[anchor]);
    assert.equal(calls[5].message,'new');
    assert.deepEqual(events.filter(e=>e.type==='session'),[{type:'session',sessionId:'child'}]);
    assert.equal(events.at(-1).nativeTurnId,'d');
    assert.equal(events.at(-1).type,'done');
  }
});

test('Step refuses a missing anchor, cancelled fork, reused session, stale history or changed model before prompting',async t=>{
  for (const mode of ['missing','cancelled','same','stale','wrongModel']) {
    const {calls,events}=await fixture(t,{mode,anchor:mode==='missing' ? 'unknown':'a'});
    assert.equal(events.at(-1).type,'error',mode);
    assert.ok(!events.some(e=>e.type==='session'),mode);
    assert.ok(!calls.some(r=>r.type==='prompt'),mode);
  }
});

test('Step compaction uses native RPC only and requires completion',async t=>{
  for (const mode of ['long','short']) {
    const {calls,events}=await fixture(t,{compact:true,mode});
    assert.deepEqual(calls.map(r=>r.type),['get_state','compact']);
    assert.equal(events.at(-1).type,mode==='long' ? 'done':'error');
    assert.match(events.find(e=>e.type==='delta')?.text || events.at(-1).message,/压缩/);
    assert.doesNotMatch(JSON.stringify(events),/private/);
  }
});

test('Step keeps a successful reply when fork metadata cannot be fetched',async t=>{
  const {events}=await fixture(t,{mode:'missingMetadata'});
  assert.deepEqual(events.at(-1),{type:'done'});
});

test('Step history requires a verified RPC version and trusted fork coordinates',()=>{
  const run=(paths,request)=>launchStepTurn({interactiveStep:true,stepVersion:'0.2.1',...paths},request,'.',()=>{},[]);
  assert.throws(()=>run({stepVersion:'unknown'},{compact:true,prompt:'/compact',sessionId:'source'}),/验证/);
  assert.throws(()=>run({},{forkFrom:{threadId:'source',lastTurnId:'a'}}),/验证/);
  assert.throws(()=>run({nativeFork:{threadId:'source',lastTurnId:'a'}},{forkFrom:{},sessionId:'source'}),/验证/);
});

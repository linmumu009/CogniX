'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {launchChatGPTTurn} = require('./chatgpt-turn.cjs');
const {beginTurn} = require('./harness-turn.cjs');
const {killTree,startExecTurn} = require('./harness-process.cjs');

test('ZCode keeps the profile separate from a long macOS socket path and cleans up the private directory',async t=>{
  const {adapters} = require('./harness-adapters.cjs');
  const prepare = async env => {
    const turn = {paths:{env},request:{harness:'zcode'},cleanup:[]};
    await adapters.zcode.prepare(turn,'0.18.0');
    t.after(()=>Promise.all(turn.cleanup.map(remove=>remove())));
    return turn;
  };
  const safe = {TMPDIR:'/tmp/',TMP:'/tmp/'+'x'.repeat(80)};
  assert.equal((await prepare(safe)).paths.env,safe);
  const long = {TMP:'/tmp/'+'长'.repeat(20),HOME:'/isolated',ZCODE_STORAGE_DIR:'/isolated/.zcode'};
  const turn = await prepare(long);
  if (process.platform !== 'darwin') return assert.equal(turn.paths.env,long);
  const {TMPDIR,...kept} = turn.paths.env;
  assert.equal(long.TMPDIR,undefined);
  assert.deepEqual(kept,long);
  assert.ok(Buffer.byteLength(TMPDIR+'/znr-'+require('node:crypto').randomUUID()+'.sock') < 104);
  assert.equal((await fs.stat(TMPDIR)).mode & 0o077,0);
  const second = await prepare(long);
  assert.notEqual(second.paths.env.TMPDIR,TMPDIR);
  await Promise.all(turn.cleanup.splice(0).map(remove=>remove()));
  await assert.rejects(fs.stat(TMPDIR),{code:'ENOENT'});
  assert.ok((await fs.stat(second.paths.env.TMPDIR)).isDirectory());
});

async function fixture(t,command,body) {
  const base = await fs.realpath(os.tmpdir());
  const cwd = await fs.mkdtemp(path.join(base,'cognix-turn-contract-'));
  t.after(async () => {
    if (path.dirname(cwd) === base && path.basename(cwd).startsWith('cognix-turn-contract-'))
      await fs.rm(cwd,{recursive:true,force:true,maxRetries:3});
  });
  await fs.writeFile(path.join(cwd,command),body);
  return {cwd,paths:{executable:process.execPath,env:process.env}};
}

test('cancel during capability probing closes exactly once without starting the CLI', async () => {
  const events = [];
  const turn = beginTurn({adapter:{interactive:()=>true,start:()=>assert.fail('started after cancel')},
    request:{harness:'codex',prompt:'test'},paths:{executable:process.execPath},emit:event=>events.push(event),
    currentHarnessVersion:(_paths,_id,signal) => new Promise(resolve => signal.addEventListener('abort',resolve,{once:true})),
  });
  await Promise.all([turn.stop(),turn.stop(),turn.closed]);
  assert.deepEqual(events,[{type:'cancelled'}]);
});

test('Codex resumes the requested thread after an unknown request, notification and unrelated response', async t => {
  const {cwd,paths} = await fixture(t,'codex-app-server',`
    const send = value => console.log(JSON.stringify(value));
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {method,id,params,error} = JSON.parse(line);
      if (method==='initialize') send({id,result:{}});
      else if (method==='thread/resume' && params.threadId==='saved') send({id,result:{thread:{id:'saved'}}});
      else if (method==='turn/start') {
        send({id:2,error:{message:'old reply must be ignored'}});
        send({id,result:{turn:{id:'active'}}});
        send({id:42,method:'item/future/request',params:{payload:'never forward this'}});
      } else if (id===42 && error?.code===-32601) {
        send({method:'item/future/updated',params:{threadId:'saved',turnId:'active',payload:'never forward this'}});
        send({method:'item/agentMessage/delta',params:{threadId:'saved',turnId:'active',itemId:'reply',delta:'text\\u2028survives'}});
        send({method:'turn/completed',params:{threadId:'saved',turn:{id:'active',status:'completed'}}});
      }
    });`);
  const events = [];
  const turn = launchChatGPTTurn(paths,{model:'model',sessionId:'saved',prompt:'Hello'},cwd,e=>events.push(e),[],killTree);
  const timeout = setTimeout(()=>void turn.stop(),8000);
  try {await turn.closed;} finally {clearTimeout(timeout);}
  assert.equal(events.at(-1)?.type,'done');
  assert.deepEqual(events.filter(e=>e.type==='session').map(e=>e.sessionId),['saved']);
  assert.deepEqual(events.filter(e=>e.type==='delta').map(e=>e.text),['text\u2028survives']);
  assert.equal(events.filter(e=>e.reason==='unknownProtocolMessage').length,3);
  assert.ok(!JSON.stringify(events).includes('never forward this'));
});

test('exec stream continues past future event types and emits a single terminal result', async t => {
  const {cwd,paths} = await fixture(t,'run',`
    const record = value => console.log(JSON.stringify({type:'record',line:JSON.stringify(value)}));
    process.stdin.resume();
    process.stdin.on('end',()=>{
      record({type:'system',session_id:'previous'});
      record({type:'future_exec_update',payload:'private contents'});
      record({type:'future_exec_update',payload:'private contents'});
      record({type:'assistant',session_id:'previous',message:{content:[{type:'text',text:'Reply'}]}});
      console.log(JSON.stringify({type:'done'}));
    });`);
  const events = [];
  const turn = startExecTurn({adapter:{},paths,request:{harness:'qwen',sessionId:'previous',prompt:'Hello'},cwd,
    emit:e=>events.push(e),imagePaths:[],validId:id=>id==='previous'});
  await turn.closed;
  assert.deepEqual(events.map(e=>e.type),['session','step','delta','done']);
  assert.equal(events[1].reason,'unknownProtocolMessage');
  assert.match(events[1].detail,/qwen-exec · event · future_exec_update/);
  assert.ok(!JSON.stringify(events).includes('private contents'));
});

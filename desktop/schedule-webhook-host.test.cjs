'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const {randomBytes,randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {Schedules} = require('./schedules.cjs');
const {ScheduleWebhookHost} = require('./schedule-webhook-host.cjs');

const sender = path.join(__dirname,'../scripts/send-schedule-webhook.cjs');
function runSender(endpoint,secret,eventId='unit-event-1') {
  const env = {COGNIX_WEBHOOK_URL:endpoint, COGNIX_WEBHOOK_SECRET:secret};
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  return new Promise(resolve => {
    execFile(process.execPath,[sender,eventId],{env,windowsHide:true,timeout:10000},(error,stdout,stderr) => {
      resolve({code:error ? error.code : 0, stdout:stdout.trim(), stderr:stderr.trim()});
    });
  });
}

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-webhook-host-'));
  const filename = path.join(dir,'port.json');
  const keys = new Map();
  const safeStorage = {
    isEncryptionAvailable:() => true,
    encryptString(value) {
      const handle = randomBytes(32);
      keys.set(handle.toString('hex'),value);
      return handle;
    },
    decryptString:handle => keys.get(handle.toString('hex')),
  };
  const state = {history:true, ready:true, dispatched:[]}, hosts = [];
  const open = () => {
    const store = new Schedules(path.join(dir,'schedules.json'),{safeStorage});
    const host = new ScheduleWebhookHost({filename,store,
      host:{windowFor:() => state.ready, dispatch:async runs => {
        for (const run of runs) {
          const claim = await store.begin(run.id);
          assert.ok(claim);
          state.dispatched.push(claim.task.prompt);
          await store.finish(run.id,{status:'done'});
        }
      }},
      enabled:() => state.history, accepting:() => state.history, mutate:fn => fn(),
    });
    hosts.push(host);
    return {host,store};
  };
  t.after(async () => {
    await Promise.all(hosts.map(host => host.close()));
    await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const {store,host} = open();
  const task = await store.save({name:'本机验收',prompt:'只运行保存的计划',harness:'codex',
    missed:'skip',trigger:{type:'webhook',timezone:'UTC'}});
  return {state,host,store,open,task,filename};
}

async function loopbackServer(t, handler, port=0) {
  const server = http.createServer(handler);
  await new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(port,'127.0.0.1',resolve);
  });
  const close = () => new Promise(resolve => {
    if (!server.listening) return resolve();
    server.close(resolve);
    server.closeAllConnections();
  });
  t.after(close);
  return {port:server.address().port,close};
}

test('profile starts closed, persists its port before showing the URL, and restores deduplication and history preferences',async t => {
  const {host,store,open,task,state,filename} = await fixture(t);
  await host.refresh();
  assert.equal((await host.info(task.id)).bound,false);
  await assert.rejects(fs.stat(filename),{code:'ENOENT'});
  const bound = await host.change({...task,action:'bind'});
  const {endpoint,secret} = bound;
  const {port} = JSON.parse(await fs.readFile(filename,'utf8'));
  assert.equal(new URL(endpoint).port,String(port));
  assert.equal((await host.info(task.id)).secret,undefined);
  const active = await store.updateState({...task,revision:bound.revision,state:'active'});
  state.ready=false;
  assert.match((await runSender(endpoint,secret)).stderr,/503/);
  state.ready=true;
  assert.deepEqual(await runSender(endpoint,secret),{code:0,stdout:'accepted',stderr:''});
  assert.deepEqual(await runSender(endpoint,secret),{code:0,stdout:'duplicate',stderr:''});
  assert.deepEqual(state.dispatched,[task.prompt]);
  await host.close();
  assert.equal((await runSender(endpoint,secret)).code,1);

  state.history=false;
  const cold=open();
  await cold.host.refresh();
  assert.equal((await cold.host.info(task.id)).available,false);
  await assert.rejects(cold.host.change({...active,action:'retry'}),/聊天历史/);
  assert.equal((await runSender(endpoint,secret,'history-disabled')).code,1);
  state.history=true;
  await cold.host.refresh();
  assert.equal((await cold.host.info(task.id)).endpoint,endpoint);
  assert.equal((await runSender(endpoint,secret)).stdout,'duplicate');
  assert.equal((await runSender(endpoint,secret,'history-disabled')).stdout,'accepted');
  state.history=false;
  await cold.host.refresh();
  assert.equal((await runSender(endpoint,secret,'after-close')).code,1);
  const revoked = await cold.host.change({...active,action:'unbind'});
  assert.equal(revoked.bound,false);
  state.history=true;
  await cold.host.refresh();
  assert.equal((await runSender(endpoint,secret,'after-unbind')).code,1);
  assert.deepEqual(state.dispatched,[task.prompt,task.prompt]);
});

test('a saved port conflict reports the original URL; explicit retry restores that port and honors the current revision',async t => {
  const {host,store,open,task,filename} = await fixture(t);
  const binding = await host.change({...task,action:'bind'});
  const active = await store.updateState({...task,revision:binding.revision,state:'active'});
  const {port} = JSON.parse(await fs.readFile(filename,'utf8'));
  await host.close();
  const occupant = await loopbackServer(t,(_req,response) => response.writeHead(503).end(),port);
  const cold = open();
  await cold.host.refresh();
  const info = await cold.host.info(task.id);
  assert.match(info.error,/端口已被占用/);assert.equal(info.available,false);
  assert.equal(info.endpoint,binding.endpoint);
  await assert.rejects(cold.host.change({...active,action:'retry'}),/端口已被占用/);
  await occupant.close();
  await assert.rejects(cold.host.change({...active,revision:'stale',action:'retry'}),/绑定已变化/);
  const restored = await cold.host.change({...active,action:'retry'});
  assert.equal(restored.endpoint,binding.endpoint);assert.equal(restored.available,true);assert.equal(restored.error,'');
  assert.equal((await runSender(restored.endpoint,binding.secret)).stdout,'accepted');
});

test('a failed initial port save shuts the listener and publishes no binding',async t => {
  const {host,store,task} = await fixture(t);
  const write = host.file.write.bind(host.file);
  host.file.write = async () => {throw new Error('fixture: volume unavailable');};
  await assert.rejects(host.change({...task,action:'bind'}),/未能启动/);
  assert.equal(host.receiver.port,0);
  assert.equal(await store.hasWebhookBindings(),false);
  host.file.write = write;
  assert.equal((await host.change({...task,action:'bind'})).available,true);
});

test('standalone sender limits the destination and never follows a redirect or prints a secret or arbitrary response',async t => {
  const secret=randomBytes(32).toString('base64url'), id=randomUUID();
  let redirected=0, requests=0;
  const target=await loopbackServer(t,(_req,res) => {redirected++;res.writeHead(202).end();});
  const hop=await loopbackServer(t,(_req,res) => {
    requests++;
    res.writeHead(307,{Location:'http://127.0.0.1:'+target.port+'/hooks/'+id}).end(secret);
  });
  const endpoint='http://127.0.0.1:'+hop.port+'/hooks/'+id;
  const result=await runSender(endpoint,secret);
  assert.equal(result.code,1);assert.match(result.stderr,/307/);assert.ok(!result.stderr.includes(secret));
  assert.equal(result.stdout,'');assert.equal(redirected,0);
  for (const invalid of [endpoint+'?query',endpoint.replace('127.0.0.1','localhost'),endpoint.replace('http:','https:')])
    assert.equal((await runSender(invalid,secret)).code,1);
  assert.equal((await runSender(endpoint,secret,'bad event id')).code,1);
  assert.equal(requests,1);
});

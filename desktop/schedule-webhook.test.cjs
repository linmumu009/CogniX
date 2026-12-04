'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {createHmac,randomUUID} = require('node:crypto');
const {ScheduleWebhook,webhookURL,signWebhook} = require('./schedule-webhook.cjs');

const bindingId = randomUUID(), secret = 'test-only-secret', startTime = Date.UTC(2026,11,4);
function signed(time=startTime,body='{}',id=bindingId) {
  const timestamp = String(Math.floor(time/1000)), eventId = 'test-evt:1';
  // Use an independent sender, including whitespace in the body.
  const sig = createHmac('sha256',secret).update(['cognix-schedule-webhook-v1',id,timestamp,eventId,body].join('\n')).digest('hex');
  return {'Content-Type':'application/json','X-CogniX-Timestamp':timestamp,'X-CogniX-Event-Id':eventId,'X-CogniX-Signature':'v1='+sig};
}
function post(port,{headers=signed(),method='POST',body='{}',path='/hooks/'+bindingId,chunked=false}={}) {
  return new Promise((resolve,reject) => {
    const req = http.request({host:'127.0.0.1',port,path,method,headers,agent:false},res => {
      const bytes = [];
      res.on('data',chunk => bytes.push(chunk));
      res.on('end',() => resolve({code:res.statusCode,body:JSON.parse(Buffer.concat(bytes).toString('utf8')),headers:res.headers}));
      res.on('error',reject);
    });
    req.on('error',reject);
    if (chunked) {req.write(body.slice(0,2));req.write(body.slice(2));req.end();} else req.end(body);
  });
}
async function setup(t,accept,now=()=>startTime) {
  const server = new ScheduleWebhook({accept,now});
  t.after(() => server.stop());
  const port = await server.start();
  return {server,port};
}

test('an independent loopback sender signs endpoint, timestamp, event ID and exact bytes; only the store sees the gate',async t => {
  let ok = false;
  const {port}=await setup(t,async args => {
    assert.deepEqual(Object.keys(args).sort(),['bindingId','eventId','timestamp','verify']);
    const valid = args.verify(secret);
    if (valid) ok = true;
    return {status:valid ? 'accepted' : 'unauthorized',secret,run:{prompt:'private'}};
  });
  const body = ' {\r\n} ', headers = signed(startTime,body);
  assert.equal(signWebhook(secret,{bindingId,timestamp:Math.floor(startTime/1000),eventId:'test-evt:1',body}),headers['X-CogniX-Signature']);
  assert.equal(webhookURL(port,bindingId),'http://127.0.0.1:'+port+'/hooks/'+bindingId);
  assert.equal((await post(port,{headers,body:'{}'})).code,401);
  assert.equal((await post(port,{headers,body,path:'/hooks/'+randomUUID()})).code,401);
  assert.equal((await post(port,{headers:{...headers,'X-CogniX-Event-Id':'other'},body})).code,401);
  assert.equal((await post(port,{headers:{...headers,'X-CogniX-Timestamp':String(startTime/1000-1)},body})).code,401);
  assert.equal(ok,false);
  const response = await post(port,{headers,body,chunked:true});
  assert.equal(response.code,202);assert.equal(ok,true);
  assert.deepEqual(response.body,{status:'accepted'});assert.equal(response.headers['cache-control'],'no-store');
});

test('expires at both admission and consumption, and uses the latest secret',async t => {
  let now=startTime, currentKey=secret, delay=0, count=0;
  const {port}=await setup(t,args => {
    count++;now += delay;
    return {status:args.verify(currentKey,now) ? 'accepted' : 'unauthorized'};
  },()=>now);
  for (const drift of [-301,301]) assert.equal((await post(port,{headers:signed(startTime+drift*1000)})).code,401);
  assert.equal(count,0);
  assert.equal((await post(port,{headers:signed(startTime-300000)})).code,202);
  delay=1000;
  assert.equal((await post(port,{headers:signed(startTime-300000)})).code,401);
  delay=0;currentKey='replacement-fixture-key';
  assert.equal((await post(port)).code,401);
});

test('rejects browser origins, wrong hosts, duplicate headers, unrecognized paths, oversize and instruction fields before claiming',async t => {
  let count = 0;
  const {port}=await setup(t,() => {count++;return {status:'accepted'};});
  const base=signed();
  for (const [input,expected] of [
    [{headers:{...base,Origin:'http://example.invalid'}},403],
    [{headers:{...base,'Sec-Fetch-Mode':'navigate'}},403],
    [{headers:{...base,Host:'arbitrary.localhost'}},403],
    [{headers:{...base,'Content-Type':'text/plain'}},415],
    [{headers:{...base,'Content-Encoding':'gzip'}},415],
    [{headers:{...base,'X-CogniX-Event-Id':['1','2']}},401],
    [{method:'PUT'},405],[{path:'/hooks/'+bindingId+'?target=other'},404],
    [{body:' '.repeat(1025)},413],[{body:' '.repeat(1200),chunked:true},413],
    ...['{"prompt":"unused"}','{"cwd":"elsewhere"}','{"providerId":"other"}','{"permission":"allow"}','null','[]']
      .map(body=>[{body,headers:signed(startTime,body)},400]),
  ]) {
    const response=await post(port,input);
    assert.equal(response.code,expected);
    assert.equal(response.headers['access-control-allow-origin'],undefined);
  }
  assert.equal(count,0);
});

test('fixed loopback port survives restart and a conflicting listener cannot silently claim a different port',async t => {
  const outcomes = ['duplicate','inactive','full','busy'];
  const {server,port}=await setup(t,()=>({status:outcomes.shift()}));
  assert.equal(server.server.address().address,'127.0.0.1');
  const other=new ScheduleWebhook({accept:()=>({status:'busy'})});
  t.after(()=>other.stop());
  await assert.rejects(other.start(port),{code:'EADDRINUSE'});assert.equal(other.port,0);
  for (const status of [200,409,429,503]) assert.equal((await post(port)).code,status);
  await server.stop();assert.equal(server.port,0);
  await assert.rejects(post(port),{code:'ECONNREFUSED'});
  assert.equal(await server.start(port),port);assert.equal(await server.start(port),port);
});

test('shutdown invalidates an already-delivered verification gate',async t => {
  let capture,release;
  const gate=new Promise(resolve=>{capture=resolve;});
  const held=new Promise(resolve=>{release=resolve;});
  const {server,port}=await setup(t,async ({verify}) => {capture(verify);await held;return {status:'busy'};});
  const request=post(port).catch(()=>null);
  const verify=await gate;
  try {
    assert.equal(verify(secret),true);
    await server.stop();
    assert.equal(verify(secret),false);
    await server.start(port);
    assert.equal(verify(secret),false);
  } finally {release();await request;}
});

test('concurrent HTTP deliveries are bounded while the durable store is busy',async t => {
  let allArrived,release,count=0;
  const full=new Promise(resolve=>{allArrived=resolve;});
  const held=new Promise(resolve=>{release=resolve;});
  const {port}=await setup(t,async args => {
    if (!args.verify(secret)) return {status:'unauthorized'};
    if (++count===16) allArrived();
    await held;
    return {status:'duplicate'};
  });
  const pending=Promise.all(Array.from({length:16},()=>post(port)));
  try {
    await full;
    assert.equal((await post(port)).code,429);
    assert.equal(count,16);
  } finally {release();await pending;}
  assert.equal((await post(port)).code,200);
});

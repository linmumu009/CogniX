'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {EventEmitter}=require('node:events');
const {listenForFetch}=require('./provider-loopback.cjs');

test('a ZCode relay given port 1723 rebinds before the first fetch, with no probe or duplicate',async t=>{
  const requests=[];
  const server=http.createServer((req,res)=>{requests.push(req.url);res.end('ok');});
  t.after(()=>{server.close();server.closeAllConnections();});
  const address=server.address.bind(server);
  let rejected=0,bindings=0;
  server.on('listening',()=>bindings++);
  // Simulate the port chosen by Windows without binding a reserved port.
  server.address=()=>{
    const actual=address();
    if (actual && rejected<2) return {...actual,port:[1723,6667][rejected++]};
    return actual;
  };
  const base=await listenForFetch(server);
  assert.ok(bindings>=3);
  assert.equal(base,'http://127.0.0.1:'+address().port);
  assert.deepEqual(requests,[]);
  const answer=await fetch(base+'/v1/messages',{method:'POST',body:'hello'});
  assert.equal(await answer.text(),'ok');
  assert.deepEqual(requests,['/v1/messages']);
});

function fixture(ports) {
  const server=new EventEmitter();
  server.bound=false;
  server.attempts=0;
  server.listen=(port,host)=>{
    assert.equal(port,0);
    assert.equal(host,'127.0.0.1');
    assert.equal(server.bound,false);
    server.bound=true;
    server.attempts++;
    queueMicrotask(()=>server.emit('listening'));
  };
  server.address=()=>({port:ports.shift() ?? 1723});
  server.close=done=>{server.bound=false;queueMicrotask(done);};
  server.closeAllConnections=()=>{};
  return server;
}

test('excluded ranges are released, while ordinary low ephemeral ports remain usable',async()=>{
  for (const batch of [[80,443,1023,1719,1720,1723,2049],[3659,4045,4190,5060,5061,6000,6566],
    [6665,6666,6667,6668,6669,6679,6697],[10080]]) {
    const server=fixture([...batch,1412]);
    assert.equal(await listenForFetch(server),'http://127.0.0.1:1412');
    assert.equal(server.attempts,batch.length+1);
    assert.equal(server.listenerCount('error'),0);
  }
});

test('port selection is bounded and leaves nothing listening after cancellation or exhaustion',async()=>{
  const repeated=fixture([]);
  await assert.rejects(listenForFetch(repeated),/未能.*端口/);
  assert.equal(repeated.attempts,8);
  assert.equal(repeated.bound,false);
  const abort=new AbortController();
  const server=fixture([51621]);
  server.once('listening',()=>abort.abort());
  await assert.rejects(listenForFetch(server,abort.signal),{name:'AbortError'});
  assert.equal(server.bound,false);
  await assert.rejects(listenForFetch(server,abort.signal),{name:'AbortError'});
  assert.equal(server.attempts,1);
  const failure=fixture([]);
  failure.listen=()=>queueMicrotask(()=>failure.emit('error',new Error('busy')));
  await assert.rejects(listenForFetch(failure),/busy/);
});

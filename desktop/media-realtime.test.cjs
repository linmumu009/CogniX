'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {once} = require('node:events');
const {negotiateRealtime} = require('./media-realtime.cjs');

const sdp = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
async function fixture(t,handler) {
  const server = createServer(handler);
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(() => {server.close();server.closeAllConnections();});
  return {id:'voice-test',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',protocol:'openai-responses',
    model:'call-model',apiKey:'isolated-test-key'};
}
test('unified call uses the selected model and voice, server interruption and an audio-only SDP',async t => {
  const seen = [];
  const connection = await fixture(t,async (req,res) => {
    const body = await new Response(req,{headers:req.headers}).formData();
    seen.push({url:req.url,key:req.headers.authorization,sdp:body.get('sdp'),session:JSON.parse(body.get('session'))});
    res.writeHead(201,{'Content-Type':'application/sdp'});res.end(sdp);
  });
  assert.equal(await negotiateRealtime(connection,{voice:'cedar',sdp}),sdp);
  assert.equal(seen[0].url,'/v1/realtime/calls');
  assert.equal(seen[0].key,'Bearer isolated-test-key');
  assert.equal(seen[0].sdp,sdp);
  assert.equal(seen[0].session.model,connection.model);
  assert.equal(seen[0].session.audio.output.voice,'cedar');
  assert.deepEqual(seen[0].session.audio.input.turn_detection,{type:'server_vad',create_response:true,interrupt_response:true});
  await assert.rejects(negotiateRealtime({...connection,id:'chatgpt:account'},{voice:'marin',sdp}),/供应商/);
  await assert.rejects(negotiateRealtime(connection,{voice:'marin',sdp:sdp+'m=video 9\r\n'}),/参数无效/);
  assert.equal(seen.length,1);
});
test('cancel a pending call, refuse redirects and report unsupported audio endpoints without returning secrets',async t => {
  let redirectHits = 0, mode = 307;
  const sink = await fixture(t,(_req,res) => {redirectHits++;res.end();});
  const connection = await fixture(t,(_req,res) => {
    if (!mode) return;
    res.writeHead(mode,{location:sink.baseUrl});res.end('isolated-test-key');
  });
  const request = {sdp,voice:'marin'};
  await assert.rejects(negotiateRealtime(connection,request),/HTTP 307/);
  mode = 401;await assert.rejects(negotiateRealtime(connection,request),/密钥/);
  mode = 200;await assert.rejects(negotiateRealtime(connection,request),/有效的音频/);
  mode = 0;
  const cancel = new AbortController(), promise = negotiateRealtime(connection,request,cancel.signal);
  cancel.abort();await assert.rejects(promise,/已取消/);
  assert.equal(redirectHits,0);
});

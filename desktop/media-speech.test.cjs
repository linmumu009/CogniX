'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {once} = require('node:events');
const {transcribe,listVoices,synthesize} = require('./media-speech.cjs');

async function gateway(t,handler) {
  const server = http.createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => new Promise(resolve => {server.close(resolve);server.closeAllConnections();}));
  return {protocol:'openai-chat',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
    apiKey:'test-audio-secret',model:'gpt-transcribe'};
}
const clip = {mimeType:'audio/webm;codecs=opus',audio:new Uint8Array([1,2,3])};

test('dictation uses bounded multipart audio and only the explicitly chosen provider and model',async t => {
  let sent;
  const connection = await gateway(t,async (req,res) => {
    const parts = [];
    for await (const data of req) parts.push(data);
    sent = {path:req.url,auth:req.headers.authorization,type:req.headers['content-type'],body:Buffer.concat(parts).toString()};
    res.end(JSON.stringify({text:' 可以先改。 '}));
  });
  assert.equal(await transcribe(connection,clip),'可以先改。');
  assert.equal(sent.path,'/v1/audio/transcriptions');
  assert.equal(sent.auth,'Bearer test-audio-secret');
  assert.match(sent.type,/multipart\/form-data; boundary=/);
  assert.match(sent.body,/name="model"\r\n\r\ngpt-transcribe/);
  assert.match(sent.body,/filename="recording.webm"/);
  for (const bad of [{...clip,mimeType:'video/mp4'},{...clip,audio:new Uint8Array()}]) {
    await assert.rejects(transcribe(connection,bad),/录音/);
  }
  await assert.rejects(transcribe({...connection,protocol:'gemini'},clip),/供应商/);
});

test('transcription errors do not echo provider payloads and requests never follow a redirect',async t => {
  let redirected = 0;
  const destination = await gateway(t,(_req,res) => {redirected++;res.end();});
  const connection = await gateway(t,(_req,res) => {
    res.writeHead(302,{location:destination.baseUrl});
    res.end('test-audio-secret');
  });
  await assert.rejects(transcribe(connection,clip),/302/);
  assert.equal(redirected,0);
  const limited = await gateway(t,(_req,res) => res.end(JSON.stringify({text:'a'.repeat(524288)})));
  await assert.rejects(transcribe(limited,clip),/过长/);
  const unavailable = await gateway(t,(_req,res) => {res.writeHead(403);res.end('test-audio-secret');});
  await assert.rejects(transcribe(unavailable,clip),error => /鉴权/.test(error.message) && !error.message.includes('test-audio-secret'));
});

test('local speech rejects invalid requests and cancellation before spawning the Windows synthesizer',async () => {
  await assert.rejects(synthesize({text:'x'.repeat(1001),voice:''}),/文字/);
  if (process.platform === 'win32') await assert.rejects(listVoices(AbortSignal.abort()),/取消/);
});

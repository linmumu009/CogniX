'use strict';

const http = require('node:http');
const {once} = require('node:events');

const images = [
  'iVBORw0KGgoAAAANSUhEUgAAAAYAAAAGCAIAAABvrngfAAAAFElEQVR4nGNkaGhgQAVMaHwqCwEAcp4BDHQCol8AAAAASUVORK5CYII=',
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAE0lEQVR4nGNsaGDACpiwCw9WCQDNiAEQka+66wAAAABJRU5ErkJggg==',
];

async function imageGateway(frames = images) {
  const calls = [],behavior = {next:'ok'};
  const server = http.createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const call = {url:req.url,key:req.headers.authorization};
    if (req.url.endsWith('/edits')) {
      const form = await new Response(bytes,{headers:{'content-type':req.headers['content-type']}}).formData();
      for (const [k,v] of form) call[k] = typeof v === 'string' ? v : Buffer.from(await v.arrayBuffer()).toString('base64');
    } else Object.assign(call,JSON.parse(bytes.toString()));
    calls.push(call);
    const next = behavior.next;behavior.next = 'ok';
    if (next === 'hold') {
      res.once('close',() => {call.cancelled = !res.writableEnded;});
      return;
    }
    if (next === 'error') {res.writeHead(403);res.end('private diagnostic');return;}
    if (next === 'redirect') {res.writeHead(307,{location:'/other'});res.end();return;}
    const b64 = req.url.endsWith('/edits') && call.image === frames[0] ? frames[1] : frames[0];
    res.writeHead(200,{'content-type':'application/json'});
    res.end(JSON.stringify({data:[next === 'invalid' ? {url:'https://example.invalid/hidden.png'} : {b64_json:b64}]}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',calls,behavior,
    close() {server.closeAllConnections();return new Promise(resolve => server.close(resolve));}};
}

module.exports = {imageGateway,images};

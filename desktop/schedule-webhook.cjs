'use strict';

const http = require('node:http');
const {createHmac,timingSafeEqual} = require('node:crypto');

const address = '127.0.0.1';
const bindingPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const eventPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const bodyLimit = 1024;
const skewSeconds = 300;
const responseCodes = {accepted:202,duplicate:200,inactive:409,unauthorized:401,full:429,busy:503};

function webhookURL(port,bindingId) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !bindingPattern.test(bindingId))
    throw new Error('无效的 Webhook 地址。');
  return 'http://'+address+':'+port+'/hooks/'+bindingId;
}

function signWebhook(secret,{bindingId,timestamp,eventId,body}) {
  return 'v1='+createHmac('sha256',secret)
    .update('cognix-schedule-webhook-v1\n'+bindingId+'\n'+timestamp+'\n'+eventId+'\n','utf8')
    .update(body).digest('hex');
}

function respond(res,code,status) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Connection':'close'});
  res.end(JSON.stringify({status}));
}

function header(req,key) {
  const values = req.headersDistinct[key];
  return values?.length === 1 ? values[0] : '';
}

async function readBody(req) {
  let length = 0;
  const chunks = [];
  // Keep the socket writable long enough to return 413 on chunked bodies.
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    length += chunk.length;
    if (length > bodyLimit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks,length);
}

class ScheduleWebhook {
  constructor({accept,now=Date.now}) {
    this.accept = accept;
    this.now = now;
    this.server = null;
    this.pending = Promise.resolve();
  }

  get port() {return this.server?.address()?.port || 0;}

  serialize(operation) {
    const result = this.pending.then(operation);
    this.pending = result.catch(() => {});
    return result;
  }

  start(port=0) {
    return this.serialize(async () => {
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Webhook 端口无效。');
      if (this.server) {
        if (port && port !== this.port) throw new Error('请先停用当前 Webhook 接收端。');
        return this.port;
      }
      let outstanding = 0;
      const server = http.createServer({maxHeaderSize:4096,headersTimeout:8000,requestTimeout:12000,
        connectionsCheckingInterval:2000},(req,res) => {
        if (outstanding >= 16) return respond(res,429,'rate_limited');
        outstanding++;
        this.receive(server,req,res).catch(() => respond(res,503,'busy')).finally(() => {outstanding--;});
      });
      server.maxConnections = 32;
      server.setTimeout(12000,socket => socket.destroy());
      server.on('checkContinue',(_req,res) => respond(res,417,'unsupported'));
      server.on('checkExpectation',(_req,res) => respond(res,417,'unsupported'));
      await new Promise((resolve,reject) => {
        server.once('error',reject);
        server.listen({host:address,port,exclusive:true},() => {server.off('error',reject);resolve();});
      });
      this.server = server;
      return this.port;
    });
  }

  stop() {
    return this.serialize(async () => {
      const server = this.server;
      if (!server) return;
      this.server = null;
      await new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
      });
    });
  }

  async receive(server,req,res) {
    const localHost = address+':'+this.port;
    if (server !== this.server || req.socket.remoteAddress !== address || header(req,'host') !== localHost ||
        'origin' in req.headers || Object.keys(req.headers).some(key => key.startsWith('sec-fetch-')))
      return respond(res,403,'forbidden');
    if (req.method !== 'POST') return respond(res,405,'unsupported');
    const bindingId = req.url.startsWith('/hooks/') ? req.url.slice('/hooks/'.length) : '';
    if (!bindingPattern.test(bindingId)) return respond(res,404,'missing');
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(header(req,'content-type')) ||
        'content-encoding' in req.headers) return respond(res,415,'unsupported');
    if (Number(req.headers['content-length']) > bodyLimit) return respond(res,413,'too_large');

    const timestamp = header(req,'x-cognix-timestamp');
    const eventId = header(req,'x-cognix-event-id');
    const supplied = header(req,'x-cognix-signature');
    if (!/^[1-9][0-9]{0,10}$/.test(timestamp) || !eventPattern.test(eventId) || !/^v1=[0-9a-f]{64}$/.test(supplied))
      return respond(res,401,'unauthorized');
    const fresh = now => Math.abs(Math.floor(now/1000)-Number(timestamp)) <= skewSeconds;
    if (!fresh(this.now())) return respond(res,401,'unauthorized');
    const body = await readBody(req);
    if (!body) return respond(res,413,'too_large');
    if (!/^[\t\r\n ]*\{[\t\r\n ]*\}[\t\r\n ]*$/.test(body.toString('utf8')))
      return respond(res,400,'invalid_body');
    const candidate = Buffer.from(supplied.slice(3),'hex');
    const verify = (secret,nowMs=this.now()) => {
      if (this.server !== server || !fresh(this.now()) || !fresh(nowMs)) return false;
      const expected = signWebhook(secret,{bindingId,timestamp,eventId,body});
      return timingSafeEqual(Buffer.from(expected.slice(3),'hex'),candidate);
    };
    // Only the store can look up the current secret and consume an event ID.
    // The event body never enters the scheduler or any harness request.
    const result = await this.accept({bindingId,eventId,timestamp:Number(timestamp),verify});
    const status = Object.hasOwn(responseCodes,result?.status) ? result.status : 'busy';
    respond(res,responseCodes[status],status);
  }
}

module.exports = {ScheduleWebhook,webhookURL,signWebhook};

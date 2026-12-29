'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const {providerEndpoints} = require('./providers.cjs');

// ZCode's personal-provider schema requires a literal key. A per-turn loopback
// listener exchanges a random token for the saved credential in memory only.
// Never forward a caller-supplied destination, headers or redirects.
async function prepareZCodeProvider({paths,provider,request,cleanup}) {
  const {protocol,baseUrl,apiKey} = provider;
  const {model} = request;
  const target = new URL(providerEndpoints(baseUrl,protocol,model).requestUrl);
  const send = target.protocol === 'https:' ? https.request : http.request;
  const messages = protocol === 'anthropic-messages';
  const route = messages ? '/v1/messages' : protocol === 'openai-chat' ? '/v1/chat/completions' : '/v1/responses';
  const token = randomUUID();
  const server = http.createServer(async (req,res) => {
    const reject = code => {res.writeHead(code); res.end();};
    const authorized = req.headers.authorization === 'Bearer '+token || messages && req.headers['x-api-key'] === token;
    if (!authorized || req.method !== 'POST' || req.url !== route && !(messages && req.url === route+'?beta=true'))
      return reject(403);
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 64*1024*1024) return reject(413);
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (JSON.parse(body).model !== model) return reject(400);
      const headers = {'content-type':'application/json','content-length':body.length,accept:'text/event-stream, application/json'};
      if (messages) {
        headers['anthropic-version'] = req.headers['anthropic-version'] || '2023-06-01';
        if (req.headers['anthropic-beta']) headers['anthropic-beta'] = req.headers['anthropic-beta'];
      }
      if (apiKey) {
        if (messages) headers['x-api-key'] = apiKey;
        else headers.authorization = 'Bearer '+apiKey;
      }
      const upstream = send(target,{method:'POST',headers},response => {
        if (response.statusCode >= 300 && response.statusCode < 400) {
          response.destroy();
          return reject(502);
        }
        res.writeHead(response.statusCode,{'content-type':response.headers['content-type'] || 'application/json'});
        response.on('error',()=>res.destroy()).pipe(res);
      });
      res.on('close',()=>upstream.destroy());
      upstream.on('error',()=>res.headersSent ? res.destroy() : reject(502));
      upstream.end(body);
    } catch { reject(400); }
  });
  const file = path.join(paths.env.COGNIX_PROVIDER_PROFILE,randomUUID()+'.json');
  cleanup.push(async () => {
    server.close();
    server.closeAllConnections();
    await fs.rm(file,{force:true,maxRetries:3});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = 'http://127.0.0.1:'+server.address().port;
  const api = {type:protocol === 'openai-chat' ? 'openai-chat-completions' : protocol,baseUrl:messages ? url : url+'/v1'};
  const config = {
    providerConfigRules:{providerRules:[{providerId:'cognix',providerName:'CogniX',config:{
      group:'standard-personal',access:{type:'api-key',apiKey:token},api,personalModelIds:[model],
    }}]},
    modelConfigRules:{providerModelRules:[],manualProviderModelRules:[]},
    defaultModelSelection:{providerId:'cognix',modelId:model,options:{reasoningLevel:'disabled'}},
  };
  await fs.writeFile(file,JSON.stringify({schemaVersion:1,config}),{flag:'wx',mode:0o600});
  paths.env.COGNIX_PROVIDER_ZCODE_CONFIG = file;
}

module.exports = {prepareZCodeProvider};

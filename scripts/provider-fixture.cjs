'use strict';

const http = require('node:http');
const {listenForFetch} = require('../desktop/provider-loopback.cjs');
const {randomUUID} = require('node:crypto');

// A deterministic gateway for exercising the real CLI without a paid account.
async function startProviderFixture(protocol = 'openai-responses', apiVersion = protocol === 'gemini' ? 'v1beta' : 'v1', gateFirstMessage, replyText, modelInfo = {}, toolCall, afterFirstDelta) {
  const apiKey = 'fixture-' + randomUUID();
  const defaultModel = modelInfo.id || (protocol === 'gemini' ? 'gemini-2.5-flash' : 'gpt-5.4');
  const models = new Set([defaultModel]);
  const requests = [];
  const routes = [];
  let failCatalog = false;
  let rejectGenerations = false;
  let nextPlan;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url,'http://localhost');
    const pathname = url.pathname;
    const bearer = req.headers.authorization?.replace(/^Bearer /,'');
    const expectedKey = protocol === 'gemini' ? req.headers['x-goog-api-key'] || url.searchParams.get('key')
      : protocol === 'anthropic-messages' ? req.headers['x-api-key'] || bearer : bearer;
    routes.push({method:req.method,pathname,authorized:expectedKey === apiKey});
    if (expectedKey !== apiKey) {
      res.writeHead(401).end();
      return;
    }
    if (req.method === 'GET' && pathname === '/v1/models') {
      if (failCatalog) {failCatalog = false; res.writeHead(503).end(); return;}
      res.writeHead(200, {'content-type':'application/json'});
      res.end(JSON.stringify({data:[...models].map(id=>({...modelInfo,id}))}));
      return;
    }
    if (pathname === '/v1/responses/input_tokens' && req.method==='POST') {
      const chunks=[];
      for await (const chunk of req) chunks.push(chunk);
      const input=JSON.parse(Buffer.concat(chunks));
      res.writeHead(200,{'content-type':'application/json'});
      res.end(JSON.stringify({input_tokens:String(input.input).includes('OVER-LIMIT') ? 3000 : 12}));return;
    }
    const target = {'openai-chat':'/v1/chat/completions','openai-responses':'/v1/responses',
      'anthropic-messages':'/v1/messages',gemini:'/'+apiVersion+'/models/'+defaultModel+':streamGenerateContent'}[protocol];
    const planning=nextPlan && pathname===target.replace(/:streamGenerateContent$/,':generateContent');
    if (req.method !== 'POST' || pathname !== target && !planning) {
      res.writeHead(404).end(); return;
    }
    try {
      const chunks = [];
      for await (const data of req) chunks.push(data);
      const input = JSON.parse(Buffer.concat(chunks));
      const model = protocol === 'gemini' ? defaultModel : input.model;
      if (!models.has(model)) { res.writeHead(400).end(); return; }
      const count = requests.push(input);
      if (planning) {
        const handler=nextPlan;
        nextPlan=undefined;
        const {name,args}=handler(input);
        const call={name,arguments:JSON.stringify(args)};
        const result=protocol==='openai-chat' ? {choices:[{message:{tool_calls:[{type:'function',function:call}]}}]} :
          protocol==='openai-responses' ? {output:[{type:'function_call',...call}]} :
          protocol==='gemini' ? {candidates:[{content:{parts:[{functionCall:{name,args}}]}}]} :
          {content:[{type:'tool_use',name,input:args}]};
        res.writeHead(200,{'content-type':'application/json'});
        res.end(JSON.stringify(result));
        return;
      }
      // Reject actual generation attempts, not account checks or the model
      // catalogue. A CLI may repeat a rejected request before returning.
      if (rejectGenerations) {
        res.writeHead(400,{'content-type':'application/json'});
        res.end(JSON.stringify({type:'error',error:{type:'invalid_request_error',
          code:'invalid_request',message:'Synthetic rejection in the local model fixture'}}));
        return;
      }
      const text = replyText || 'COGNIX-OK-' + count;
      const tool = toolCall?.(input);
      function stream() {res.writeHead(200, {'content-type':'text/event-stream'});}
      function send(type,fields) {res.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n');}
      if (protocol !== 'openai-responses' && typeof gateFirstMessage === 'function') await gateFirstMessage(undefined,count);
      if (protocol === 'gemini') {
        stream();
        const part = tool ? {functionCall:{name:tool.name,args:tool.args}} : {text};
        res.end('data: '+JSON.stringify({candidates:[{content:{role:'model',parts:[part]},index:0,finishReason:'STOP'}],
          modelVersion:model,usageMetadata:{promptTokenCount:12,candidatesTokenCount:4,totalTokenCount:16}})+'\n\n');
        return;
      }
      if (protocol === 'openai-chat') {
        if (count === 1 && gateFirstMessage && typeof gateFirstMessage !== 'function') await gateFirstMessage;
        stream();
        const chunk = (delta,finish_reason) => res.write('data: '+JSON.stringify({id:'chat1',object:'chat.completion.chunk',
          created:Math.floor(Date.now()/1000),model,choices:[{index:0,delta,finish_reason}],
          ...(finish_reason && {usage:{prompt_tokens:12,completion_tokens:4,total_tokens:16}})})+'\n\n');
        if (tool) {
          chunk({role:'assistant',tool_calls:[{index:0,id:'call_'+count,type:'function',
            function:{name:tool.name,arguments:JSON.stringify(tool.args)}}]},null);
          chunk({},'tool_calls');
        } else {chunk({role:'assistant',content:text},null);chunk({},'stop');}
        res.end('data: [DONE]\n\n');return;
      }
      if (protocol === 'anthropic-messages') {
        stream();
        send('message_start',{message:{id:'msg1',type:'message',role:'assistant',model,content:[],
          stop_reason:null,stop_sequence:null,usage:{input_tokens:12,output_tokens:0}}});
        if (tool) {
          send('content_block_start',{index:0,content_block:{type:'tool_use',id:'tool_'+count,name:tool.name,input:{}}});
          send('content_block_delta',{index:0,delta:{type:'input_json_delta',partial_json:JSON.stringify(tool.args)}});
        } else {
          send('content_block_start',{index:0,content_block:{type:'text',text:''}});
          const split=afterFirstDelta ? Math.ceil(text.length/2) : text.length;
          send('content_block_delta',{index:0,delta:{type:'text_delta',text:text.slice(0,split)}});
          if (afterFirstDelta) {
            await afterFirstDelta();
            send('content_block_delta',{index:0,delta:{type:'text_delta',text:text.slice(split)}});
          }
        }
        send('content_block_stop',{index:0});
        send('message_delta',{delta:{stop_reason:tool?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:4}});
        send('message_stop',{});res.end();return;
      }
      const msg = {id:'msg_' + count, type:'message', role:'assistant', status:'completed',
        content:[{type:'output_text', text, annotations:[]}]};
      const response = {id:'resp_' + count, object:'response', model, status:'completed',
        created_at:Math.floor(Date.now()/1000), output:[msg], usage:{input_tokens:12,output_tokens:4,total_tokens:16}};
      stream();
      send('response.created', {response:{...response, status:'in_progress',output:[]}});
      if (tool) {
        const item = {id:'fc_'+count,type:'function_call',call_id:'call_'+count,name:tool.name,
          arguments:JSON.stringify(tool.args),status:'completed'};
        send('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',arguments:''}});
        send('response.function_call_arguments.delta',{item_id:item.id,output_index:0,delta:item.arguments});
        send('response.function_call_arguments.done',{item_id:item.id,output_index:0,arguments:item.arguments});
        send('response.output_item.done',{output_index:0,item});
        send('response.completed',{response:{...response,output:[item]}});
        res.end();return;
      }
      let outputIndex = 0;
      const progress = text => {
        const index = outputIndex++;
        const partial = {...msg,id:'msg_progress_'+index,phase:'commentary',content:[{type:'output_text',text,annotations:[]}]};
        send('response.output_item.added',{output_index:index,item:{...partial,status:'in_progress',content:[]}});
        send('response.output_text.delta',{item_id:partial.id,output_index:index,content_index:0,delta:text});
        send('response.output_item.done',{output_index:index,item:partial});
      };
      if (typeof gateFirstMessage === 'function') await gateFirstMessage(progress,count);
      else if (count === 1 && gateFirstMessage) {
        progress('正在生成测试回复。');
        await gateFirstMessage;
      }
      send('response.output_item.added', {output_index:outputIndex,item:{...msg,status:'in_progress',content:[]}});
      send('response.content_part.added', {item_id:msg.id,output_index:outputIndex,content_index:0,part:{type:'output_text',text:'',annotations:[]}});
      send('response.output_text.delta', {item_id:msg.id,output_index:outputIndex,content_index:0,delta:text});
      send('response.output_text.done', {item_id:msg.id,output_index:outputIndex,content_index:0,text});
      send('response.output_item.done', {output_index:outputIndex,item:msg});
      send('response.completed', {response});
      res.end();
    } catch { res.destroy(); }
  });
  const url=await listenForFetch(server);
  return {baseUrl:url+'/'+apiVersion, apiKey, model:defaultModel, requests,routes,
    allowModel(id) { models.add(id); },
    planOnce(handler) { nextPlan=handler; },
    failNextCatalog() {failCatalog = true;},
    rejectGenerations(value) {rejectGenerations = value === true;},
    close() { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); }};
}

// Real CLI checks start at the same Responses connection used by a Codex chat.
// The temporary vault only holds this loopback server's random test credential.
async function switchedApiProvider(directory,gateway,harness,version,protocol='gemini') {
  const assert = require('node:assert/strict');
  const {ProviderStore} = require('../desktop/providers.cjs');
  const path = require('node:path');
  const store = new ProviderStore(path.join(directory,'providers.json'),{
    isEncryptionAvailable:()=>true,
    encryptString(value) {assert.equal(value,gateway.apiKey);return Buffer.from('fixture');},
    decryptString(value) {assert.equal(value.toString(),'fixture');return gateway.apiKey;},
  });
  const model=gateway.model;
  const source=await store.save({id:'fixture',protocol:'openai-responses',models:[{id:model}],
    baseUrl:new URL('/v1',gateway.baseUrl).href,apiKey:gateway.apiKey});
  const route=await store.ensureProtocol(source.id,source.revision,model,harness,version);
  const provider=await store.resolve(route.id,model);
  assert.equal(provider.baseUrl,gateway.baseUrl);
  assert.equal(provider.protocol,protocol);
  assert.equal(provider.model,model);
  assert.deepEqual(await store.ensureProtocol(route.id,route.revision,model,'codex','0.178.0'),
    {id:source.id,revision:source.revision});
  return {...provider,modelInfo:{...provider.modelInfo,id:model}};
}
module.exports = {startProviderFixture,switchedApiProvider};

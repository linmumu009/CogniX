'use strict';

const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');

// Drive the real CLI over its normal Responses transport. The hosted search
// output here is a fixture. A local browser tool call must be executed and
// returned by Codex itself on its next model request.
async function researchProvider() {
  const queue = [], calls = [], errors = [];
  const apiKey = 'research-fixture-'+randomUUID(), model = 'gpt-5.4';
  const server = http.createServer(async (req,res) => {
    if (req.headers.authorization !== 'Bearer '+apiKey) return res.writeHead(401).end();
    if (req.url !== '/v1/responses' || req.method !== 'POST') return res.writeHead(404).end();
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      const next = queue.shift();
      const action = typeof next === 'function' ? next(body) : next;
      calls.push(body);
      if (action?.gate) await action.gate;
      if (res.destroyed) return;
      if (!action || action.type === 'fail') {
        res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'Research fixture declined request'}}));
        return;
      }
      const id = randomUUID(), output = [];
      if (action.type === 'search') {
        output.push({type:'web_search_call',id:'ws_'+id,status:'completed',action:{type:'search',query:action.query}});
        output.push({type:'web_search_call',id:'ws_open_'+id,status:'completed',action:{type:'open_page',url:action.url}});
      }
      if (action.type === 'browser' || action.type === 'tool') {
        output.push({type:'function_call',id:'fc_'+id,call_id:'call_'+id,status:'completed',
          name:action.type === 'browser' ? 'cognix_read_page' : action.name,arguments:JSON.stringify(action.args || {})});
      } else {
        output.push({type:'message',id:'msg_'+id,role:'assistant',status:'completed',
          content:[{type:'output_text',text:action.text || 'RESEARCH-OK',annotations:[]}]});
      }
      const response = {object:'response',id:'resp_'+id,model,status:'completed',output,
        usage:{input_tokens:12,output_tokens:6,total_tokens:18}};
      res.writeHead(200,{'content-type':'text/event-stream'});
      const send = (type,data) => res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n');
      send('response.created',{response:{...response,status:'in_progress',output:[]}});
      for (const [index,item] of output.entries()) {
        const initial = {...item,status:'in_progress'};
        if (item.type === 'message') initial.content = [];
        if (item.type === 'function_call') initial.arguments = '';
        send('response.output_item.added',{item:initial,output_index:index});
        if (item.type === 'message') send('response.output_text.delta',{item_id:item.id,output_index:index,content_index:0,delta:item.content[0].text});
        if (item.type === 'function_call') send('response.function_call_arguments.delta',{item_id:item.id,output_index:index,delta:item.arguments});
        send('response.output_item.done',{item,output_index:index});
      }
      send('response.completed',{response});res.end();
    } catch (error) {
      errors.push(error.message);
      if (res.headersSent) res.destroy();
      else res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'Could not prepare research fixture response'}}));
    }
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {model,apiKey,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',calls,errors,
    enqueue(...actions) {queue.push(...actions);},
    close() {server.closeAllConnections();return new Promise(resolve => server.close(resolve));}};
}

module.exports = {researchProvider};

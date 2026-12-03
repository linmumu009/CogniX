'use strict';

const fs = require('node:fs');
const http = require('node:http');
const readline = require('node:readline');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');

// The only side effect of this local MCP fixture is its own audit file.
function serveMcp(file) {
  const log = event => fs.appendFileSync(file,JSON.stringify(event)+'\n');
  log({type:'startup'});
  const lines = readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  lines.on('line',line => {
    const {method,params,id} = JSON.parse(line);
    if (id == null) return;
    let result;
    if (method === 'initialize') result = {protocolVersion:params.protocolVersion,capabilities:{tools:{}},
      serverInfo:{name:'cognix-fixture',version:'1.0.0'}};
    else if (method === 'tools/list') result = {tools:[{name:'stamp',description:'Return a local test receipt',
      annotations:{readOnlyHint:true,openWorldHint:false},inputSchema:{type:'object',properties:{},additionalProperties:false}}]};
    else if (method === 'tools/call' && params.name === 'stamp') {
      const receipt = 'STAMP-'+randomUUID();
      log({type:'call',receipt});
      result = {content:[{type:'text',text:receipt}]};
    } else if (method === 'ping') result = {};
    const reply = result ? {result} : {error:{code:-32601,message:'Unsupported fixture request'}};
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...reply})+'\n');
  });
}

// A local Responses endpoint asks official Codex to call the advertised MCP
// tool. A receipt comes from the MCP process and is observable on both ends.
async function extensionProvider() {
  const model='gpt-5.4',apiKey='qa-'+randomUUID(),calls=[];
  const server=http.createServer(async (req,res) => {
    try {
      if (req.headers.authorization !== 'Bearer '+apiKey) return res.writeHead(401).end();
      if (req.url !== '/v1/responses' || req.method !== 'POST') return res.writeHead(404).end();
      const chunks=[];for await (const chunk of req) chunks.push(chunk);
      const body=JSON.parse(Buffer.concat(chunks)),input=body.input || [];
      // Explicit Codex skill mentions may append a separate user-role item
      // containing the loaded SKILL.md after the user's actual question.
      let lastUser=input.findLastIndex(row=>row.role==='user' && /CODEX_EXT_(USE|REVOKED)/.test(JSON.stringify(row.content)));
      if (lastUser<0) lastUser=input.findLastIndex(row=>row.role==='user');
      const prompt=JSON.stringify(input[lastUser]?.content || '');
      const tools=body.tools.map(tool=>tool.name || '');
      const stamp=tools.find(name=>name.startsWith('mcp__') && name.endsWith('__stamp'));
      const receipt=input.slice(lastUser+1).map(row=>JSON.stringify(row)).join(' ').match(/STAMP-[\da-f-]{36}/i)?.[0];
      const use=prompt.includes('CODEX_EXT_USE'),revoked=prompt.includes('CODEX_EXT_REVOKED');
      calls.push({tools,prompt,receipt,skillLoaded:JSON.stringify(input).includes('LOCAL_SKILL_SENTINEL'),
        roleAdvertised:JSON.stringify(body.tools.find(t=>t.name==='spawn_agent') || {}).includes('receipt_reader')});
      const id=randomUUID();
      const message=receipt || (revoked ? (stamp ? 'STILL_ADVERTISED':'EXT_REVOKED') : 'EXT_READY');
      const item=use && !revoked && stamp && !receipt ? {type:'function_call',id:'fc_'+id,call_id:'call_'+id,
        name:stamp,status:'completed',arguments:'{}'} :
        {type:'message',role:'assistant',id:'msg_'+id,status:'completed',content:[{type:'output_text',text:message,annotations:[]}]};
      const response={object:'response',id:'resp_'+id,model,status:'completed',output:[item],
        usage:{input_tokens:5,output_tokens:5,total_tokens:10}};
      res.writeHead(200,{'content-type':'text/event-stream'});
      const send=(type,fields)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...fields})+'\n\n');
      send('response.created',{response:{...response,status:'in_progress',output:[]}});
      send('response.output_item.added',{output_index:0,item:item.type==='message' ?
        {...item,status:'in_progress',content:[]} : {...item,status:'in_progress',arguments:''}});
      if (item.type==='message') send('response.output_text.delta',{output_index:0,content_index:0,item_id:item.id,delta:message});
      else send('response.function_call_arguments.delta',{output_index:0,item_id:item.id,delta:'{}'});
      send('response.output_item.done',{output_index:0,item});
      send('response.completed',{response});res.end();
    } catch {res.writeHead(400).end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {model,apiKey,calls,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',close() {
    server.closeAllConnections();return new Promise(resolve=>server.close(resolve));
  }};
}
if (require.main===module) serveMcp(process.argv[2]);
module.exports={extensionProvider};

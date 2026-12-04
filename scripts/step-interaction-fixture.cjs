'use strict';

const http = require('node:http');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

async function stepGateway() {
  const apiKey='step-test-'+randomUUID(),model='fixture-vision';
  const requests=[], gates=new Map(), errors=[];
  function hold(marker) {const gate=Promise.withResolvers();gates.set(marker,gate);return gate.resolve;}
  const server=http.createServer(async (req,res)=>{
    try {
      if (req.headers.authorization !== 'Bearer '+apiKey) return res.writeHead(401).end();
      if (req.url !== '/v1/chat/completions' || req.method !== 'POST') return res.writeHead(404).end();
      const chunks=[];for await (const chunk of req) chunks.push(chunk);
      const input=JSON.parse(Buffer.concat(chunks));
      if (input.model !== model) return res.writeHead(400).end();
      const users=input.messages.filter(m=>m.role==='user').map(m=>{
        const parts=Array.isArray(m.content) ? m.content : [{type:'text',text:m.content}];
        const text=parts.map(p=>p.text || '').join(' ');
        return {marker:[...text.matchAll(/STEPCASE_([A-Z]+)/g)].at(-1)?.[1],images:parts.filter(p=>p.type==='image_url').map(p=>p.image_url.url)};
      });
      const marker=users.at(-1)?.marker;
      if (!marker) throw new Error('Missing user marker in Step request');
      requests.push({marker,users});
      if (marker==='ERROR') return res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'STEP_GATEWAY_REJECTED'}}));
      const gate=gates.get(marker);
      if (gate) {
        await Promise.race([gate.promise,new Promise(resolve=>res.once('close',resolve))]);
        gates.delete(marker);
      }
      if (res.destroyed) return;
      res.writeHead(200,{'content-type':'text/event-stream'});
      const send=(delta,finish_reason)=>res.write('data: '+JSON.stringify({id:randomUUID(),object:'chat.completion.chunk',
        created:Math.floor(Date.now()/1000),model,choices:[{index:0,delta,finish_reason}]})+'\n\n');
      send({role:'assistant',content:marker+'_REPLY'},null);send({},'stop');res.end('data: [DONE]\n\n');
    } catch(error) {errors.push(error.message);res.destroy();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {apiKey,model,requests,errors,hold,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
    async close() {for(const gate of gates.values()) gate.resolve();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}

// An isolated Step extension is the witness for actual returned decisions.
// A UI log alone cannot distinguish a host acknowledgement from a value that
// really reached the extension. No process/network tools are registered here.
async function installTestExtension(agentHome,dir) {
  const log=path.join(dir,'step-extension-receipts.jsonl');
  await fs.mkdir(path.join(agentHome,'extensions'),{recursive:true});
  await fs.writeFile(path.join(agentHome,'extensions','qa-receipts.ts'),`
import {appendFileSync} from 'node:fs';
export default function (pi) {
  pi.registerCommand('qa-local',{description:'Local acceptance command',handler:async()=>{}});
  pi.on('input',async (event,ctx)=>{
    const marker=[...event.text.matchAll(/STEPCASE_([A-Z]+)/g)].at(-1)?.[1];
    if (!marker) return;
    function note(operation,value) {appendFileSync(${JSON.stringify(log)},JSON.stringify({
      session:ctx.sessionManager.getSessionId(), marker,operation,value:value ?? null
    })+'\\n');}
    note('input',event.streamingBehavior || 'prompt');
    if (marker==='ALLOW' || marker==='DENY') note('confirm',await ctx.ui.confirm('QA 确认','只记录本次验收选择'));
    if (marker==='ALLOW') {
      note('select',await ctx.ui.select('QA 选择',['海蓝','松绿']));
      note('inputText',await ctx.ui.input('QA 输入','文字'));
      note('editor',await ctx.ui.editor('QA 编辑','初稿'));
    }
    if (marker==='DISMISS') note('inputText',await ctx.ui.input('QA 取消输入','忽略'));
    if (marker==='PRIVATE') note('editor',await ctx.ui.editor('QA 跨窗编辑','仅发起窗口可见的稿件'));
  });
}`,'utf8');
  return async () => {
    try {return (await fs.readFile(log,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));}
    catch(error) {if(error.code==='ENOENT') return [];throw error;}
  };
}
module.exports={stepGateway,installTestExtension};

'use strict';

// The CLI clients see only a one-run loopback provider. Only this headless
// process accesses CogniX's selected deployment. No CLI headers are forwarded.
const {app, safeStorage} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

function finish(value) {
  process.stdout.write('FIELD_RESULT ' + JSON.stringify(value) + '\n', () => app.exit(0));
}

function numeric(x, d=0) {
  return d<=6 && (Array.isArray(x) ? x.length<=64 && x.every(y=>numeric(y,d+1))
    : Number.isSafeInteger(x) && Math.abs(x)<=999);
}

function parse(text) {
  if (typeof text!=='string' || text.length>4096 || !/^[\[\]\s0-9,-]+$/.test(text)) return null;
  try {
    const v=JSON.parse(text);
    return Array.isArray(v) && numeric(v) ? v : null;
  } catch { return null; }
}

async function main() {
  const profile=path.join(app.getPath('appData'),'CogniX');
  const file=process.env.FIELD_INPUT;
  delete process.env.FIELD_INPUT;
  if (!file || !fs.existsSync(path.join(profile,'providers.json')) || fs.statSync(file).size>160000) return finish({error:'input'});
  const q=JSON.parse(fs.readFileSync(file,'utf8'));
  app.setName('CogniX');
  app.setPath('userData',profile);
  app.disableHardwareAcceleration();
  app.dock?.hide();
  await app.whenReady();
  const {ProviderStore,providerEndpoints} = require('../../desktop/providers.cjs');
  const {consult} = require('./connection.cjs');
  const selected=await consult({mode:'study-info'},profile,safeStorage);
  if (selected.route!==q.route || selected.protocol!=='openai-responses' ||
      selected.model!=='qwen4-max' || selected.provider!=='aliyun') return finish({error:'route'});
  const {route,...info}=selected;
  const chatList = JSON.parse(fs.readFileSync(path.join(profile,'conversations.json'),'utf8'));
  const current = chatList.chats.find(c=>c.id===chatList.selected);
  const effort = current?.reasoningEffort;
  if (!Array.isArray(q.input) || q.input.length>5 || q.input[0]?.role!=='user' ||
      !q.input[0]?.content?.startsWith('修复编号。') || typeof q.system!=='string' ||
      (q.name && !/^(mcp__bench__)?probe$/.test(q.name)) ||
      q.input.slice(1).some(x=>!['function_call','function_call_output'].includes(x.type))) return finish({error:'input'});
  const store=new ProviderStore(path.join(profile,'providers.json'),safeStorage);
  const c=await store.resolve(info.provider,info.model);
  const {requestUrl}=providerEndpoints(c.baseUrl,c.protocol,c.model);
  if (c.protocol!==info.protocol || !c.apiKey || !requestUrl.startsWith('https://') ||
      createHash('sha256').update(JSON.stringify([info,c.revision,requestUrl,effort])).digest('hex')!==route)
    return finish({error:'stale'});
  const body={model:info.model,store:false,stream:false,max_output_tokens:4608,input:q.input};
  if(q.system) body.instructions=q.system;
  if(effort && c.modelInfo?.reasoningLevels?.includes(effort)) body.reasoning={effort};
  if(q.name) body.tools=[{type:'function',name:q.name,description:q.tool.description,
      parameters:q.tool.inputSchema}];
  const start=Date.now();
  let res, result;
  try {
    res=await fetch(requestUrl,{method:'POST',body:JSON.stringify(body),signal:AbortSignal.timeout(90000),
      headers:{'content-type':'application/json',authorization:'Bearer '+c.apiKey},redirect:'error',credentials:'omit'});
    if(!res.ok) { await res.body?.cancel(); return finish({error:'http-'+res.status}); }
    const chunks=[];
    let size=0;
    for await (const part of res.body) {
      size+=part.length;
      if(size>524288) return finish({error:'size'});
      chunks.push(part);
    }
    result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch(e) { return finish({error:e.name==='TimeoutError'?'timeout':'transport'}); }
  const meta={ms:Date.now()-start};
  for(const k of ['input_tokens','output_tokens','total_tokens']) {
    const n=result.usage?.[k];
    if(Number.isSafeInteger(n) && n>=0) meta[k]=n;
  }
  if(result.status!=='completed'||result.error||!Array.isArray(result.output)) return finish({...meta,error:result.incomplete_details?.reason==='max_output_tokens'?'length':'incomplete'});
  const fsCalls=result.output.filter(x=>x.type==='function_call');
  if(fsCalls.length===1 && q.name && fsCalls[0].name===q.name) {
    try {
      const args=JSON.parse(fsCalls[0].arguments);
      const value=parse(args.plan);
      if(value && Object.keys(args).length===1) return finish({...meta,kind:'probe',value});
    } catch {}
  }
  if(!fsCalls.length) {
    const messages=result.output.filter(x=>x.type==='message' && x.role==='assistant');
    if(messages.length===1 && messages[0].content?.length===1 && messages[0].content[0].type==='output_text'){
      const value=parse(messages[0].content[0].text);
      if(value) return finish({...meta,kind:'final',value});
    }
  }
  finish({...meta,error:'format'});
}

main().catch(()=>finish({error:'bridge'}));

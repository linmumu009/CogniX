'use strict';

// Only this headless desktop process resolves the saved key. The native clients
// see fresh homes, a loopback provider, and one scoped MCP capability.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

const model = 'qwen4-max', providerId = 'aliyun', tool = 'mcp__bench__work';
const maxOutput = 6144;

function extract(response) {
  const usage = response?.usage || {};
  const result = {};
  for (const k of ['input_tokens','output_tokens','total_tokens']) {
    if (Number.isSafeInteger(usage[k]) && usage[k]>=0) result[k] = usage[k];
  }
  if (response?.status!=='completed' || response.error || !Array.isArray(response.output)) {
    return {...result,error:response?.incomplete_details?.reason==='max_output_tokens'?'length':'incomplete'};
  }
  const calls = response.output.filter(v=>v.type==='function_call');
  if (!calls.length) {
    const message = response.output.find(v=>v.type==='message' && v.role==='assistant');
    const text = message?.content?.[0]?.text;
    if (typeof text==='string') {
      return {...result,end:/^\s*(?:STOP|BLOCKED)\s*[.。]?\s*$/i.test(text)?'stop':'text'};
    }
  }
  if (calls.length===1 && calls[0].name===tool && typeof calls[0].arguments==='string' &&
      calls[0].arguments.length<=24000) {
    try {
      const args=JSON.parse(calls[0].arguments);
      if (args && typeof args==='object' && Object.keys(args).length===1 &&
          typeof args.plan==='object' && args.plan && !Array.isArray(args.plan)) {
        return {...result,plan:args.plan};
      }
    } catch {}
  }
  return {...result,error:calls.length>1?'parallel':'format'};
}

async function main(app, safeStorage) {
  const file=process.env.ENGINEERING_INPUT;
  delete process.env.ENGINEERING_INPUT;
  if (!file || fs.statSync(file).size>380000) return {error:'input'};
  const q=JSON.parse(fs.readFileSync(file,'utf8'));
  const input=q.input;
  if(!Array.isArray(input) || input.length>17 || input.length%2!==1 ||
      input[0]?.role!=='user' || !input[0]?.content?.startsWith('Maintenance ticket\n') ||
      typeof q.system!=='string' || q.system.length>54000 || !q.schema?.properties?.plan ||
      input.slice(1).some((x,i)=>i%2 ? x.type!=='function_call_output' :
        (x.type!=='function_call'|| x.name!==tool))) return {error:'input'};
  const profile=path.join(app.getPath('appData'),'CogniX');
  app.setName('CogniX');
  app.setPath('userData',profile);
  app.disableHardwareAcceleration();
  app.dock?.hide();
  await app.whenReady();
  const {ProviderStore,providerEndpoints} = require('../../desktop/providers.cjs');
  const {consult}=require('../cognix/connection.cjs');
  const {route,...info}=await consult({mode:'study-info',connection:{providerId,model}},profile,safeStorage);
  if(route!==q.route || info.provider!==providerId || info.model!==model || info.protocol!=='openai-responses')
    return {error:'stale'};
  const c=await new ProviderStore(path.join(profile,'providers.json'),safeStorage).resolve(providerId,model);
  const {requestUrl}=providerEndpoints(c.baseUrl,c.protocol,c.model);
  if(c.protocol!==info.protocol || !c.apiKey || !requestUrl.startsWith('https://') ||
     createHash('sha256').update(JSON.stringify([info,c.revision,requestUrl,null])).digest('hex')!==route)
    return {error:'stale'};
  const body={model,input,store:false,stream:false,max_output_tokens:maxOutput,
    tools:[{type:'function',name:tool,description:q.description,parameters:q.schema}]};
  if(q.system)body.instructions=q.system;
  const start=Date.now();
  try {
    const res=await fetch(requestUrl,{method:'POST',body:JSON.stringify(body),
      headers:{'content-type':'application/json',authorization:'Bearer '+c.apiKey},
      redirect:'error',credentials:'omit',signal:AbortSignal.timeout(105000)});
    if(!res.ok){await res.body?.cancel();return {error:'http-'+res.status,ms:Date.now()-start};}
    const parts=[];
    let n=0;
    for await(const part of res.body){
      if((n+=part.length)>524288)return {error:'oversize'};
      parts.push(part);
    }
    return {...extract(JSON.parse(Buffer.concat(parts).toString('utf8'))),ms:Date.now()-start};
  } catch(e){return {error:e.name==='TimeoutError'?'timeout':'transport',ms:Date.now()-start};}
}

if (process.versions.electron && process.type==='browser'){
  const {app,safeStorage}=require('electron');
  const finish=x=>process.stdout.write('ENGINEERING_RESULT '+JSON.stringify(x)+'\n',()=>app.exit(0));
  main(app,safeStorage).then(finish).catch(()=>finish({error:'bridge'}));
}
module.exports={extract};

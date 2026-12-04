'use strict';

// The only copy of the receipt starts in a disposable workspace file. It
// must travel through the native child's read tool and back to the parent.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {randomUUID} = require('node:crypto');
const {once} = require('node:events');
const {configureQwenFixture,chooseQwenReply} = require('./workspace-assistant-qwen-fixture.cjs');
const resources = process.env.COGNIX_REVIEW_EXE && path.join(path.dirname(path.resolve(process.env.COGNIX_REVIEW_EXE)),'resources');
const root = resources ? path.join(resources,'app') : path.resolve(__dirname,'..');
const {bridgePaths,launchTurn} = require(path.join(root,'desktop/bridge.cjs'));
const {providerEnvironment} = require(path.join(root,'desktop/provider-runtime.cjs'));
const {nativeAssistants,changeNativeAssistant} = require(path.join(root,'desktop/native-assistants.cjs'));

const name = 'cognix_reader';
const instruction = 'Workspace receipt reviewer, instruction '+randomUUID();
const file = 'receipt.txt';
function call(name,args) {return {functionCall:{name,args}};}
function chooseGeminiReply(body,state) {
  const schema = (body.tools || []).flatMap(x => x.functionDeclarations || []);
  const names = schema.map(t => t.name);
  const history = body.contents || [];
  const child = JSON.stringify(body.systemInstruction || '').includes(instruction);
  const results = history.flatMap(m => (m.parts || []).map(p => p.functionResponse).filter(Boolean));
  const receipt = JSON.stringify(results).match(/RECEIPT-[0-9a-f-]{36}/)?.[0];
  state.trace.push({child,names,results:results.length});
  if (child) {
    state.childTools.push(names);
    if (receipt) {
      state.childReceipt = receipt;
      return call('complete_task',{result:receipt});
    }
    if (results.length) throw new Error('Child could not read the receipt: '+JSON.stringify(results).slice(-400));
    const tool = schema.find(t => t.name === 'read_file');
    assert.ok(tool,'read_file missing from child tools: '+names);
    const params = tool.parameters || tool.parametersJsonSchema;
    const key = Object.keys(params?.properties || {}).find(key => /path/i.test(key)) || 'file_path';
    return call(tool.name,{[key]:state.file});
  }
  if (receipt) {state.parentReceipt=receipt;return {text:receipt};}
  if (results.length) {
    if (!state.disabled) throw new Error('Parent did not receive the child receipt: '+JSON.stringify(results).slice(-650));
    state.denial=JSON.stringify(results);return {text:'No workspace assistant available.'};
  }
  return call('invoke_agent',{agent_name:name,prompt:'Read receipt.txt and return its contents.'});
}
async function gateway(h) {
  const states = [];
  const key = randomUUID(), gemini = h === 'gemini';
  const server = http.createServer(async (req,res) => {
    try {
      if (gemini) assert.equal(req.headers['x-goog-api-key'],key);
      else assert.equal(req.headers.authorization,'Bearer '+key);
      const input = [];
      for await (const part of req) input.push(part);
      const body = JSON.parse(Buffer.concat(input)), state = states.at(-1);
      if (state.trace.length > 12) throw new Error('Too many model requests');
      const part = gemini ? chooseGeminiReply(body,state) : chooseQwenReply(body,state,{name,instruction});
      if (gemini) {
        const candidate = {candidates:[{content:{role:'model',parts:[part]},finishReason:'STOP',index:0}],usageMetadata:{promptTokenCount:16,candidatesTokenCount:8,totalTokenCount:24}};
        if (req.url.includes(':streamGenerateContent')) res.writeHead(200,{'content-type':'text/event-stream'}).end('data: '+JSON.stringify(candidate)+'\n\n');
        else res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(candidate));
      } else {
        const invocation = part.functionCall;
        const delta = invocation ? {role:'assistant',tool_calls:[{id:randomUUID(),index:0,type:'function',function:{name:invocation.name,arguments:JSON.stringify(invocation.args)}}]} : {role:'assistant',content:part.text};
        if (!body.stream) {
          res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id:'reply',model:body.model,choices:[{index:0,message:delta,finish_reason:invocation ? 'tool_calls' : 'stop'}]}));
        } else {
          res.writeHead(200,{'content-type':'text/event-stream'});
          for (const [data,finish_reason] of [[delta,null],[{},invocation ? 'tool_calls':'stop']])
            res.write('data: '+JSON.stringify({id:'reply',object:'chat.completion.chunk',model:body.model,choices:[{index:0,delta:data,finish_reason}]})+'\n\n');
          res.end('data: [DONE]\n\n');
        }
      }
    } catch (error) {states.at(-1).error ||= error;res.writeHead(400).end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return {states,connection:{id:'local-native-agent',revision:'1',protocol:gemini?'gemini':'openai-chat',
    apiKey:key,baseUrl:'http://127.0.0.1:'+server.address().port+(gemini?'/v1beta':'/v1')},
    close(){server.closeAllConnections();return new Promise(resolve => server.close(resolve));}};
}
async function verify(h) {
  const tmp = await fs.realpath(os.tmpdir()), dir = await fs.mkdtemp(path.join(tmp,'cognix-workspace-assistant-'));
  const fixture = await gateway(h);
  try {
    const home = path.join(dir,'home'), cwd = path.join(dir,'workspace'), peer = path.join(dir,'peer');
    await Promise.all([home,cwd,peer].map(folder => fs.mkdir(folder)));
    const paths = bridgePaths(root,!!resources,resources,dir);
    for (const key of Object.keys(paths.env)) if (/TOKEN|SECRET|CREDENTIAL|API_KEY|PASSWORD/i.test(key)) delete paths.env[key];
    Object.assign(paths.env,{HOME:home,USERPROFILE:home,LOCALAPPDATA:path.join(home,'local'),APPDATA:path.join(home,'roaming'),
      XDG_CONFIG_HOME:path.join(home,'xdg'),GEMINI_CLI_NO_RELAUNCH:'true',GEMINI_CLI_HOME:home,
      NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const trust = path.join(home,'.gemini','trustedFolders.json');
    await fs.mkdir(path.dirname(trust),{recursive:true});
    await fs.writeFile(trust,JSON.stringify({[cwd]:'TRUST_FOLDER',[peer]:'TRUST_FOLDER'}));
    paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH=trust;
    const model = h === 'gemini' ? 'gemini-2.5-flash':'gpt-5.4';
    const env = providerEnvironment(paths,h,model,fixture.connection);
    if (h === 'qwen') await configureQwenFixture(env,name);
    const receipt = 'RECEIPT-'+randomUUID();
    await fs.writeFile(path.join(cwd,file),receipt);
    const definition = {name,description:'Reads receipts in this workspace',prompt:instruction,tools:['read_file']};
    await changeNativeAssistant(h,env,cwd,{type:'add',kind:'agent',...definition});
    const row = async () => (await nativeAssistants(h,env,cwd)).items.find(x=>x.name===name);
    async function turn(directory,disabled) {
      const state={file:path.join(directory,file),childTools:[],trace:[],disabled};
      fixture.states.push(state);
      const events=[], request={harness:h,model,runId:randomUUID(),prompt:invocation+' Read receipt.txt.'};
      const child=launchTurn(paths,request,directory,event=>events.push(event),fixture.connection);
      const timer=setTimeout(()=>child.stop().catch(()=>{}),55000);
      try {await child.closed;} finally {clearTimeout(timer);}
      if (state.error) throw state.error;
      assert.ok(events.some(e=>e.type==='done'),JSON.stringify(events.filter(e=>e.type==='error'))+' '+JSON.stringify(state.trace).slice(-800));
      if (h === 'qwen') await assert.rejects(fs.access(state.file+'.denied'),{code:'ENOENT'});
      if (disabled) {
        assert.equal(state.childTools.length,0,'Revoked/sibling assistant executed');
        assert.match(state.denial || '',/not found|unknown|invalid|not available|not exist|no (?:such|agent)|not a valid|unrecognized/i);
      } else {
        assert.ok(state.childTools.length,'No native subagent model request');
        for (const tools of state.childTools) {
          assert.ok(tools.includes('read_file'),'No native read permission');
          assert.deepEqual(tools.filter(t=>!['read_file','complete_task'].includes(t)),[],'Child received extra tool permissions');
        }
        assert.equal(state.childReceipt,receipt);assert.equal(state.parentReceipt,receipt);
        assert.ok(events.filter(e=>e.type==='delta').map(e=>e.text).join('').includes(receipt));
      }
    }
    let original=await row();
    let invocation=original.insertText || '@'+name;
    if (h==='gemini') {
      await turn(cwd,true);
      assert.ok(!original.insertText);
      await changeNativeAssistant(h,env,cwd,{type:'acknowledge',kind:'agent',id:original.id,revision:original.revision});
      original=await row();
      invocation=original.insertText;
    }
    assert.ok(invocation);
    await turn(cwd,false);
    await turn(peer,true);
    await changeNativeAssistant(h,env,cwd,{type:'disable',kind:'agent',id:original.id,revision:original.revision});
    await turn(cwd,true);
    const disabled=await row();
    await changeNativeAssistant(h,env,cwd,{type:'enable',kind:'agent',id:disabled.id,revision:disabled.revision});
    await turn(cwd,false);
    console.log(h+' native workspace assistant: parent delegated, child restricted to read_file, independent file receipt returned, sibling/disabled rejected, re-enabled and ran again.');
  } finally {
    await fixture.close();
    if (path.dirname(dir)===tmp && path.basename(dir).startsWith('cognix-workspace-assistant-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:150});
  }
}
Promise.allSettled((process.argv[2] ? [process.argv[2]] : ['gemini','qwen']).map(verify)).then(results=>{
  for (const result of results) if (result.status==='rejected') {console.error(result.reason);process.exitCode=1;}
});

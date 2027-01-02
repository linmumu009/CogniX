'use strict';

// Optional real CLI smoke test: node scripts/verify-zcode-guidance.cjs <managed-library>
// Uses a fresh ZCode home and a loopback OpenAI-compatible model, no credentials.
const assert = require('node:assert/strict');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');

const library = path.resolve(process.argv[2] || 'build/managed-cli-qa/real-provision/zcode');
const marker = '引导-only-864213';

async function verify(mode) {
  // Resolve Windows short (%TEMP%) aliases before ZCode starts its file watcher.
  const home = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cognix-zcode-'));
  const work = path.join(home,'workspace');
  const config = path.join(home,'profiles','zcode','.zcode','v2');
  const messages = [],events = [];
  let run,delivery,timer,socketError,store,reviews,turn,chat;
  const server = http.createServer((req,res) => {
    model(req,res).catch(error => {socketError = error; res.destroy();});
  });
  function guide() {
    delivery = run.control({type:'steer',text:marker}).then(()=>({delivered:true}),error=>error);
  }
  async function model(req,res) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks));
    messages.push(JSON.stringify(input.messages.filter(m=>m.role === 'user')).split(marker).length-1);
    const nth = messages.length;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    function frame(delta,finish_reason=null) {
      const stream = {id:'local'+nth,object:'chat.completion.chunk',model:'local-model',choices:[{index:0,delta,finish_reason}]};
      res.write('data: '+JSON.stringify(stream)+'\n\n');
    }
    if (nth === 1 && mode !== 'permission' && mode!=='rewind') guide();
    if (nth === 1 && mode !== 'plain') {
      const name = mode === 'ask' ? 'AskUserQuestion' : ['permission','rewind'].includes(mode) ? 'Write' : 'Read';
      assert.ok(input.tools.some(tool=>tool.function.name === name));
      const args = mode === 'ask' ? {questions:[{header:'pick',question:'pick',multiSelect:false,
        options:[{label:'yes',description:'yes'},{label:'no',description:'no'}]}]} :
        name==='Write' ? {file_path:path.join(work,'new.txt'),content:'isolated'} : {file_path:path.join(work,'fixture.txt')};
      frame({role:'assistant',tool_calls:[{index:0,id:'tool-431',type:'function',function:{name,arguments:JSON.stringify(args)}}]});
      frame({},'tool_calls');
    } else {
      frame({role:'assistant',content:'OK-'+nth});
      frame({},'stop');
    }
    res.end('data: [DONE]\n\n');
  }
  try {
    await fs.access(path.join(library,'zcode','resources','glm','zcode.cjs'));
    await fs.mkdir(config,{recursive:true});
    await fs.mkdir(work);
    await fs.writeFile(path.join(work,'fixture.txt'),'isolated document\n');
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    await fs.writeFile(path.join(config,'provider_config.json'),JSON.stringify({schemaVersion:1,config:{
      providerConfigRules:{providerRules:[{providerId:'local',providerName:'Loopback',config:{group:'standard-personal',
        access:{type:'api-key',apiKey:'fixture-only'},api:{type:'openai-chat-completions',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1'},
        personalModelIds:['local-model']}}]},modelConfigRules:{providerModelRules:[],manualProviderModelRules:[]},
      defaultModelSelection:{providerId:'local',modelId:'local-model',options:{reasoningLevel:'disabled'}}}}));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>
      /^(path|windir|systemroot|comspec|temp|tmp|pathext|programfiles|lang)$/i.test(key)));
    const paths = bridgePaths(path.resolve(__dirname,'..'),false,'',home);
    paths.interactiveApprovals = true;
    paths.env = {...env,USERPROFILE:home,HOME:home,APPDATA:home,LOCALAPPDATA:home,XDG_CACHE_HOME:home,XDG_CONFIG_HOME:home,
      XDG_DATA_HOME:home,XDG_STATE_HOME:home,COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:library,
      COGNIX_HARNESS_DIR:path.dirname(process.execPath),COGNIX_HARNESS_PROFILE_DIR:path.join(home,'profiles'),
      HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1,::1'};
    const request = {runId:randomUUID(),harness:'zcode',model:'local/local-model$disabled',approvalMode:'ask',prompt:'hello-741'};
    if (mode==='rewind') {
      paths.observeRewind=true;request.approvalMode='auto-edit';
      request.chatId=randomUUID();
      chat={id:request.chatId,projectId:'test',cwd:work,model:request.model,harness:'zcode',headId:'a',
        messages:[{id:'q',role:'user',text:request.prompt,parentId:null},
          {id:'a',role:'assistant',parentId:'q',harness:'zcode',status:'done',reviewId:request.runId}]};
      const {LibraryStore}=require('../desktop/library.cjs');
      const {WorkspaceReviews}=require('../desktop/workspace-review.cjs');
      store=new LibraryStore(path.join(home,'review-library'));
      reviews=new WorkspaceReviews(store);
      turn=await reviews.begin(work,request,{chat,replyId:'a',enabled:true});
      assert.ok(turn.checkpoints);
    }
    run = launchTurn(paths,request,work,event=>{
      events.push(event);
      if (turn) {
        reviews.observe(turn,event);
        if (event.type==='session') chat.messages.at(-1).sessionId=event.sessionId;
        if (event.type==='fileChange') reviews.report(turn,event);
      }
      if (event.type === 'request') {
        if (mode === 'permission' && !delivery) guide();
        const decision = event.kind === 'approval' ? (mode==='rewind' ? 'allow' : 'deny') : 'cancel';
        Promise.resolve(run.control({type:'respond',requestId:event.requestId,decision}))
          .catch(error=>{socketError = error;});
      }
    });
    timer = setTimeout(()=>void run.stop(),30000);
    await run.closed;
    if (socketError) throw socketError;
    assert.equal(events.at(-1).type,'done',JSON.stringify(events.at(-1)));
    if (mode==='rewind') {
      const target=path.join(work,'new.txt');
      assert.equal(await fs.readFile(target,'utf8'),'isolated');
      const files=events.filter(e=>e.type==='fileChange');
      assert.deepEqual(files,[{type:'fileChange',path:target,operation:'add',nativeCheckpoint:true}]);
      await reviews.finish(turn,[target],'done');
      const ctx={entry:{},chatId:chat.id,cwd:work,current:()=>chat,busy:()=>false,confirm:async()=>true};
      const check=await reviews.rewind.action(ctx,{type:'rewind-preview',runId:request.runId});
      assert.ok(check.native && check.canApply,JSON.stringify(check));
      assert.equal(await fs.readFile(target,'utf8'),'isolated');
      const applied=await reviews.rewind.action(ctx,{type:'rewind-apply',runId:request.runId,token:check.token});
      assert.equal(applied.state,'applied',JSON.stringify(applied));
      await assert.rejects(fs.access(target),{code:'ENOENT'});
      assert.equal(await fs.readFile(path.join(work,'fixture.txt'),'utf8'),'isolated document\n');
      console.log('ZCode matched session, command, revision and file. Read-only preview and confirmed undo passed.');
      return;
    }
    assert.equal(events.filter(e=>e.type === 'capabilities' && e.steer).length,1);
    assert.equal(events.filter(e=>e.type === 'request' && e.kind === 'question').length,mode === 'ask' ? 1 : 0);
    assert.equal(events.filter(e=>e.type === 'request' && e.kind === 'approval').length,mode === 'permission' ? 1 : 0);
    await assert.rejects(fs.access(path.join(work,'new.txt')),{code:'ENOENT'});
    assert.ok(delivery,'ZCode did not open the expected guidance window');
    const result = await delivery;
    console.log(mode,{modelRequests:messages.length,guideOccurrences:messages,delivered:!!result.delivered,notSent:!!result.deliveryNotSent});
    assert.equal(mode === 'plain' ? result.deliveryNotSent : result.delivered,true,result.message);
    assert.deepEqual(messages,mode === 'plain' ? [0] : mode === 'read' ? [0,0,1] : [0,1]);
  } finally {
    clearTimeout(timer);
    store?.close();
    server.closeAllConnections();
    server.close();
    await fs.rm(home,{recursive:true,force:true,maxRetries:3});
  }
}
(async()=>{
  for (const mode of process.argv.includes('--rewind') ? ['rewind'] : ['ask','permission','read','plain']) await verify(mode);
})().catch(error=>{console.error(error); process.exitCode=1;});

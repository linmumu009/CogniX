'use strict';
// Only synthetic prompts and credentials. The two modes never share a profile.
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {randomUUID}=require('node:crypto');
const {bridgePaths,launchTurn}=require('../desktop/bridge.cjs');
const {startProviderFixture}=require('./provider-fixture.cjs');

async function verify(directory,executable) {
  const root=path.resolve(__dirname,'..');
  const model='claude-sonnet-4-6';
  for (const nativeTools of [false,true]) {
    const temp=await fs.mkdtemp(path.join(os.tmpdir(),'cx-cc-'));
    const cwd=path.join(temp,'project');
    await fs.mkdir(cwd);
    const paths=bridgePaths(root,false,'',temp);
    if (executable) paths.executable=path.resolve(executable);
    const env={};
    for (const [key,value] of Object.entries(process.env))
      if (/^(Path|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key)) env[key]=value;
    for (const key of ['HOME','USERPROFILE','TEMP','TMP','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) env[key]=temp;
    paths.interactiveApprovals=true;
    paths.env={...env,COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:path.resolve(directory),
      COGNIX_HARNESS_DIR:paths.env.COGNIX_HARNESS_DIR,COGNIX_HARNESS_PROFILE_DIR:path.join(temp,'profiles'),
      COGNIX_PROVIDER_CLAUDE_NATIVE_TOOLS:'1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1,::1'};
    const question={question:'Select a value?',header:'Test',multiSelect:false,
      options:['First','Second'].map(label=>({label,description:'Option '+label}))};
    let asked=false,firstDelta;
    const f=await startProviderFixture('anthropic-messages','v1',undefined,'COGNIX-OK',{id:model},input=>{
      if (!nativeTools || asked || !input.tools?.some(tool=>tool.name==='AskUserQuestion')) return;
      asked=true;
      return {name:'AskUserQuestion',args:{questions:[question]}};
    },async ()=>{
      // Withhold the rest of the reply until the first half reaches the host.
      let timer;
      try {
        firstDelta.received=await Promise.race([firstDelta.promise,new Promise(resolve=>{timer=setTimeout(resolve,5000);})]);
      } finally {clearTimeout(timer);}
    });
    const provider={id:'local-test',revision:'1',protocol:'anthropic-messages',apiKey:f.apiKey,baseUrl:f.baseUrl,
      modelInfo:{id:model},model,claude:{nativeTools}};
    try {
      let sessionId,answered=false;
      const first=randomUUID(), second=randomUUID();
      for (const prompt of [first,second]) {
        const events=[];
        firstDelta=Promise.withResolvers();
        const turn=launchTurn({...paths,env:{...paths.env}},
          {runId:randomUUID(),harness:'claude',prompt,model,sessionId,approvalMode:'ask'},cwd,e=>{
            events.push(e);
            if (e.type==='delta') firstDelta.resolve(true);
            if (e.type==='request') {
              const answer=e.kind==='question' && e.questions?.[0]?.question===question.question;
              if (answer) answered=true;
              turn.control({type:'respond',requestId:e.requestId,...(answer?
                {decision:'answer',answers:{[e.questions[0].id]:'Second'}}:{decision:'deny'})});
            }
          },provider);
        const timer=setTimeout(()=>void turn.stop(),30000);
        try { await turn.closed; } finally { clearTimeout(timer); }
        assert.equal(events.at(-1)?.type,'done',events.at(-1)?.message);
        assert.equal(firstDelta.received,true,'Claude must relay the first delta before the next one is sent');
        assert.deepEqual(events.filter(e=>e.type==='delta').map(e=>e.text),['COGNI','X-OK']);
        const id=events.find(e=>e.type==='session')?.sessionId;
        assert.ok(id&&(!sessionId||sessionId===id));
        sessionId=id;
      }
      const tools=f.requests[0].tools.map(tool=>tool.name);
      console.log(nativeTools?'Native':'Minimal',tools.length,'tools, answered',answered);
      assert.equal(tools.includes('AskUserQuestion'),nativeTools);
      assert.equal(tools.includes('Agent'),nativeTools);
      assert.equal(answered,nativeTools);
      const final=JSON.stringify(f.requests.find(req=>JSON.stringify(req.messages).includes(second))?.messages);
      assert.ok(final?.includes(first));
      if (nativeTools) {
        const results=f.requests.flatMap(req=>req.messages.flatMap(message=>message.content)).filter(block=>block.type==='tool_result');
        assert.ok(results.some(block=>!block.is_error&&JSON.stringify(block.content).includes('Second')));
      }
    } finally {
      await f.close();
      await fs.rm(temp,{recursive:true,force:true,maxRetries:4});
    }
  }
}

if (require.main===module) {
  if (!process.argv[2]) throw new Error('Supply a CogniX managed CLI directory containing claude/.');
  verify(process.argv[2],process.argv[3]).catch(error=>{console.error(error);process.exitCode=1;});
}
module.exports={verify};

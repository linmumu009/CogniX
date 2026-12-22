'use strict';

// Run with a managed library directory containing claude/distribution.json.
// Each test gets its own disposable profile, loopback provider and synthetic key.
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {randomUUID}=require('node:crypto');
const {bridgePaths,launchTurn}=require('../desktop/bridge.cjs');
const {startProviderFixture}=require('./provider-fixture.cjs');

async function verify(library,kind) {
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'cx-cc-guide-'));
  const cwd=path.join(dir,'work');
  const model='claude-sonnet-4-6', first=randomUUID(), extra=randomUUID(), second=randomUUID();
  const paths=bridgePaths(path.resolve(__dirname,'..'),false,'',dir);
  const env={};
  for (const [key,value] of Object.entries(process.env))
    if (/^(Path|SystemRoot|PATHEXT|WINDIR|ComSpec|SystemDrive|ProgramFiles|ProgramFiles\(x86\)|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS)$/i.test(key)) env[key]=value;
  for (const key of ['HOME','USERPROFILE','TEMP','TMP','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME']) env[key]=dir;
  paths.interactiveApprovals=true;
  paths.env={...env,COGNIX_MANAGED_ONLY:'1',COGNIX_USER_HARNESS_DIR:path.resolve(library),
    COGNIX_HARNESS_DIR:paths.env.COGNIX_HARNESS_DIR,COGNIX_HARNESS_PROFILE_DIR:path.join(dir,'profiles'),
    HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1,::1'};
  const file=path.join(cwd,'fixture.txt');
  let requested=0;
  const gateway=await startProviderFixture('anthropic-messages','v1',undefined,'COGNIX-OK',{id:model},input=>{
    if (kind==='text' || requested>=(kind==='twice'?2:1) || !JSON.stringify(input.messages).includes(first)) return;
    requested++;
    if (kind==='approval') return {name:'Bash',args:{command:'cp fixture.txt new.txt'}};
    return {name:'Read',args:{file_path:file}};
  });
  try {
    await fs.mkdir(cwd);
    await fs.writeFile(file,'Fixture only');
    const provider={id:'claude-guide',revision:'1',protocol:'anthropic-messages',apiKey:gateway.apiKey,
      baseUrl:gateway.baseUrl,modelInfo:{id:model},model,claude:{nativeTools:kind==='approval'}};
    const events=[];
    let guidance,approval;
    const steer=()=>Promise.resolve().then(()=>turn.control({type:'steer',text:extra}))
      .then(()=>kind==='twice'?turn.control({type:'steer',text:second}):undefined).then(()=>true,error=>error);
    const turn=launchTurn(paths,{runId:randomUUID(),harness:'claude',prompt:first,model,approvalMode:'ask'},cwd,e=>{
      events.push(e);
      if (e.type==='capabilities' && e.steer && kind!=='approval' && !guidance) guidance=steer();
      if (e.type==='request') {
        if (kind==='approval' && !guidance) guidance=steer();
        approval=Promise.resolve().then(()=>turn.control({type:'respond',requestId:e.requestId,decision:'deny'}))
          .then(()=>true,error=>error);
      }
    },provider);
    const timer=setTimeout(()=>void turn.stop(),35000);
    try {await turn.closed;} finally {clearTimeout(timer);}
    assert.equal(events.at(-1)?.type,'done',events.at(-1)?.message);
    assert.equal(events.filter(e=>e.type==='session').length,1);
    assert.equal(events.filter(e=>e.type==='done').length,1);
    assert.equal(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),'COGNIX-OK');
    assert.ok(guidance,'Claude steering unavailable');
    const requests=gateway.requests.filter(req=>JSON.stringify(req.messages).includes(first));
    assert.equal(requests.length,kind==='text'?1:kind==='twice'?3:2);
    assert.equal(JSON.stringify(requests[0].messages).includes(extra),false);
    if (kind==='text') assert.equal((await guidance)?.deliveryNotSent,true);
    else {
      assert.equal(await guidance,true);
      assert.equal(JSON.stringify(requests[1].messages).split(extra).length,2);
      if (kind==='twice') {
        assert.equal(JSON.stringify(requests[1].messages).includes(second),false);
        assert.equal(JSON.stringify(requests[2].messages).split(extra).length,2);
        assert.equal(JSON.stringify(requests[2].messages).split(second).length,2);
      }
    }
    if (kind==='approval') {
      assert.equal(await approval,true);
      assert.equal(await fs.stat(path.join(cwd,'new.txt')).then(()=>true,e=>e.code!=='ENOENT'),false);
      assert.ok(requests[1].messages.some(m=>Array.isArray(m.content) && m.content.some(c=>c.type==='tool_result' && c.is_error)));
    }
  } finally {
    await gateway.close();
    await fs.rm(dir,{recursive:true,force:true,maxRetries:4});
  }
}

if (require.main===module) (async()=>{
  if (!process.argv[2]) throw new Error('Provide a managed library directory containing claude/.');
  for (const library of process.argv.slice(2)) {
    const {version}=JSON.parse(await fs.readFile(path.join(library,'claude','distribution.json'),'utf8'));
    for (const kind of ['read','text','approval','twice']) {
      await verify(library,kind);
      console.log('PASS: Claude Code',version,kind);
    }
  }
})().catch(error=>{console.error(error);process.exitCode=1;});

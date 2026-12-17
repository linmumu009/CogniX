'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {startProviderFixture} = require('./provider-fixture.cjs');
const {version} = require('../desktop/qwen-preview-release.json');

// A 32x32 PNG avoids the CLI's automatic resizing of very small inputs.
// Verify the actual gateway body, not the ACP handshake or the assistant text.
async function verifyImages(launchTurn,paths,cwd) {
  const dataUrl='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJ0lEQVR4nO3NMQ0AAAwDoPr3UK9VsWMJGCA9FoFAIBAIBAKBQPAlGGmAXGpfuparAAAAAElFTkSuQmCC';
  const image={kind:'image',name:'sample.png',mime:'image/png',format:'png',dataUrl};
  for (const protocol of ['openai-chat','openai-responses']) {
    const gateway=await startProviderFixture(protocol,undefined,undefined,undefined,{id:'qwen4-max'});
    try {
      const model=gateway.model;
      const connection={id:'vision-'+protocol,revision:'v1',model,protocol,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,
        modelInfo:{id:model,imageInput:true,contextWindow:1048576}};
      let sessionId;
      for (const prompt of ['preview-image','preview-follow-up','preview-another-image']) {
        const events=[];
        const turn=launchTurn(paths,{runId:prompt,harness:'qwen',model,prompt,sessionId,approvalMode:'ask',
          images:prompt==='preview-follow-up' ? [] : [image]},cwd,event=>events.push(event),connection);
        const timer=setTimeout(()=>void turn.stop(),35000);
        try {await turn.closed;} finally {clearTimeout(timer);}
        assert.equal(events.at(-1)?.type,'done',JSON.stringify(events));
        const active=events.find(e=>e.type==='session')?.sessionId;
        assert.ok(active?.startsWith('qwen-preview-') && (!sessionId || sessionId===active));
        sessionId=active;
        const rows=gateway.requests.at(-1);
        assert.equal(rows?.model,model);
        const user=(rows.messages || rows.input).filter(row=>row.role==='user');
        assert.ok(JSON.stringify(user).includes(prompt));
        const images=user.flatMap(row=>row.content).flatMap(block=>
          protocol==='openai-chat' ? (block.type==='image_url' ? [block.image_url.url] : []) :
            (block.type==='input_image' ? [block.image_url] : []));
        assert.deepEqual(images,prompt==='preview-another-image' ? [dataUrl,dataUrl] : [dataUrl],
          protocol+' did not preserve the PNG on '+prompt);
      }
      assert.ok(gateway.routes.every(route=>route.authorized));
      console.log('PASS: Qwen Code',version,protocol,'delivered PNG and kept it on resume.');
    } finally {await gateway.close();}
  }
}

async function verify(resources, managed=false) {
  const app = path.join(resources,'app');
  const {bridgePaths,launchTurn,listHarnesses,installHarness,checkHarnessUpdate} = require(path.join(app,'desktop','bridge.cjs'));
  const root = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(root,'cognix-qwen-portable-'));
  const release = Promise.withResolvers();
  let write;
  const gateway = await startProviderFixture('openai-chat',undefined,(_progress,count) => {
    if (JSON.stringify(gateway.requests[count-1]).includes('preview-cancel')) return release.promise;
  },undefined,{id:'qwen4-max'},()=>{const call=write;write=undefined;return call;});
  try {
    const cwd = path.join(profile,'workspace');
    await fs.mkdir(cwd);
    const paths = bridgePaths(app,true,resources,profile);
    paths.interactiveApprovals=managed;
    Object.assign(paths.env,{HOME:profile,USERPROFILE:profile,APPDATA:profile,LOCALAPPDATA:profile,NO_PROXY:'127.0.0.1,localhost,::1'});
    const current=async()=> (await listHarnesses(paths,true)).find(row=>row.id==='qwen');
    const select=async channel=>{
      const info=await checkHarnessUpdate(paths,'qwen',channel);
      assert.ok(info.targetVersion,JSON.stringify(info));
      console.log('Qwen Code',channel,info.targetVersion,info.state);
      await installHarness(paths,'qwen','official-update',{channel,token:info.token,version:info.targetVersion});
      const installed=await current();
      assert.equal(installed.available,true,JSON.stringify(installed));
      assert.equal(installed.version,info.targetVersion);
      assert.equal(installed.update.channel,channel);
      return info.targetVersion;
    };
    if (managed) {
      assert.equal((await current()).available,false);
      await installHarness(paths,'qwen');
    } else {
      assert.equal(paths.qwenPreview,true);
      assert.equal((await current()).previewVersion,version);
    }
    assert.equal((await current()).version,'0.28.6');
    const provider = {id:'fixture',revision:'v1',protocol:'openai-chat',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,
      modelInfo:{reasoningLevels:['low','medium','high'],contextWindow:1048576}};
    async function run(prompt,sessionId,{stable=false,stop=false,effort,approvalMode,decision,connection=provider}={}) {
      const events = [];
      const turn = launchTurn({...paths,qwenPreview:!managed && !stable},{runId:prompt,harness:'qwen',model:gateway.model,
        prompt,sessionId,reasoningEffort:effort,approvalMode},cwd,event=>{
          events.push(event);
          if (event.type==='request') turn.control({type:'respond',requestId:event.requestId,decision:decision || 'deny'});
        },connection);
      const timer = setTimeout(() => void turn.stop(),35000);
      try {
        if (stop) {
          const deadline = Date.now()+20000;
          while (!gateway.requests.some(row=>JSON.stringify(row).includes(prompt)) && Date.now()<deadline) {
            assert.ok(!events.some(e=>['error','done','cancelled'].includes(e.type)),JSON.stringify(events));
            await delay(100);
          }
          assert.ok(gateway.requests.some(row=>JSON.stringify(row).includes(prompt)));
          await Promise.all([turn.stop(),turn.stop()]);
        }
        await turn.closed;
      } finally { clearTimeout(timer); }
      const approvals = events.filter(e=>e.type==='request');
      assert.equal(approvals.length,decision ? 1 : 0,JSON.stringify(events));
      if (decision) {
        assert.ok(approvals[0].detail.includes(prompt));
        assert.deepEqual(approvals[0].decisions,['allow','deny','cancel']);
        assert.ok(events.some(e=>e.type==='requestResolved' && e.outcome===decision));
        assert.throws(()=>turn.control({type:'respond',requestId:approvals[0].requestId,decision:'allow'}));
      }
      const results = events.filter(e=>['done','error','cancelled'].includes(e.type));
      assert.deepEqual(results.map(e=>e.type),[stop?'cancelled':'done'],JSON.stringify(events));
      assert.ok(!events.some(e=>e.reason==='unknownProtocolMessage'),JSON.stringify(events));
      if (!stop) assert.match(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),/COGNIX-OK/);
      const active = events.find(e=>e.type==='session')?.sessionId;
      assert.ok(active,JSON.stringify(events));
      assert.ok(sessionId===undefined || active===sessionId);
      return active;
    }
    const oldId = await run('stable-first',undefined,{stable:true});
    assert.ok(!oldId.startsWith('qwen-preview-'));
    await run('stable-resume',oldId);
    const preview=managed ? await select('preview') : version;
    const responses = await startProviderFixture('openai-responses',undefined,undefined,undefined,{id:'qwen4-max'});
    try {
      const connection={...provider,protocol:'openai-responses',model:responses.model,
        baseUrl:responses.baseUrl,apiKey:responses.apiKey};
      const options={connection,effort:'high',approvalMode:'auto-edit'};
      const session=await run('responses-first',undefined,options);
      assert.ok(session.startsWith('qwen-preview-'));
      await run('responses-second',session,options);
      assert.ok(responses.routes.every(r=>r.authorized));
      assert.ok(responses.routes.filter(r=>r.pathname==='/v1/responses').length>=2);
      const second=responses.requests.find(row=>JSON.stringify(row.input).includes('responses-second'));
      assert.ok(JSON.stringify(second?.input ?? []).includes('responses-first'));
      assert.equal(second.model,'qwen4-max');
      assert.equal(second.reasoning?.effort,'high');
      console.log('PASS: Qwen Code preview via OpenAI Responses, qwen4-max high, auto-edit, resume.');
    } finally {
      await responses.close();
    }
    if (preview === version && managed) {
      await verifyImages(launchTurn,paths,cwd);
      let existing;
      for (const [approvalMode,decision] of [['qwen-full-access',undefined],['ask','deny'],['ask','allow'],['ask','cancel']]) {
        const name='approval-'+(decision || 'full')+'.txt',file=path.join(cwd,name);
        write={name:'Write',args:{file_path:file,content:'approval marker'}};
        existing=await run(name,existing,{approvalMode,decision});
        assert.equal(write,undefined);
        if (!decision || decision==='allow') assert.equal(await fs.readFile(file,'utf8'),'approval marker');
        else await assert.rejects(fs.access(file),{code:'ENOENT'});
      }
      console.log('PASS: Qwen full access, return to ask on resume, deny, allow once and cancel.');
    }
    const id = await run('preview-first',undefined,{effort:'high',approvalMode:'default'});
    assert.match(id,/^qwen-preview-/);
    await run('preview-resume',id,{effort:'high'});
    const resumed = gateway.requests.find(row=>JSON.stringify(row).includes('preview-resume'));
    assert.ok(JSON.stringify(resumed).includes('preview-first'));
    assert.ok(gateway.routes.every(row=>row.authorized));
    await run('preview-cancel',id,{stop:true});
    release.resolve();
    await run('preview-after-cancel',id);
    if (managed) {
      await installHarness(paths,'qwen','rollback');
      assert.equal((await current()).version,'0.28.6');
      await run('stable-after-rollback',oldId);
      await select('preview');
      await run('preview-after-reinstall',id);
      await select('stable');
      assert.equal((await current()).update.previousVersion,preview);
      await run('new-stable',undefined);
      await installHarness(paths,'qwen','rollback');
      assert.equal((await current()).version,preview);
      await run('preview-after-rollback',id);
    }
    console.log('PASS: packaged Qwen Code preview, authenticated provider, preserved 0.x resume, preview resume, approval flags and cancellation.');
  } finally {
    release.resolve();
    await gateway.close();
    if (path.dirname(profile) === root && path.basename(profile).startsWith('cognix-qwen-portable-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:4});
  }
}

module.exports={verify,verifyImages};
if (require.main===module) {
  if (!process.argv[2]) throw new Error('Pass the packaged CogniX.exe.');
  verify(path.join(path.dirname(path.resolve(process.argv[2])),'resources'),process.argv.includes('--managed'))
    .catch(error=>{console.error(error);process.exitCode=1;});
}

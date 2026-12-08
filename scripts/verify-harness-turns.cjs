'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {setTimeout:delay} = require('node:timers/promises');
const {startProviderFixture} = require('./provider-fixture.cjs');
const {png,blankPdf} = require('./attachment-fixtures.cjs');
const {bridgePaths,launchTurn,listHarnesses} = require('../desktop/bridge.cjs');

const root = path.resolve(__dirname,'..');
const routes = {
  codex:{protocol:'openai-responses',model:'gpt-5.4',version:'0.117.0'},
  gemini:{protocol:'gemini',model:'gemini-3-flash-preview',version:'0.71.1',pdf:true},
  qwen:{protocol:'openai-chat',model:'gpt-4o',version:'0.28.6',pdf:true},
  stepcode:{protocol:'openai-chat',model:'gpt-4o',version:'0.1.8'},
};
const terminal = new Set(['done','error','cancelled']);
const dataUrl = (mime,data) => `data:${mime};base64,${data}`;
const image = {kind:'image',name:'验证.png',mime:'image/png',dataUrl:dataUrl('image/png',png)};
const pdf = blankPdf();
const document = {kind:'document',name:'验收.pdf',mime:'application/pdf',dataUrl:dataUrl('application/pdf',pdf)};

async function verify(harness,{protocol,model,version,pdf:hasPdf}) {
  const base = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(base,'cognix-harness-matrix-'));
  const cwd = path.join(profile,'work');
  const stopAt = 'COGNIX_MATRIX_CANCEL_'+harness;
  const gate = Promise.withResolvers();
  const gateway = await startProviderFixture(protocol,undefined,(_,count) => {
    if (JSON.stringify(gateway.requests[count-1]).includes(stopAt)) return gate.promise;
  },undefined,{id:model});
  try {
    await fs.mkdir(cwd);
    const paths = {...bridgePaths(root,false,'',profile),interactiveCodex:true,interactiveStep:true};
    Object.assign(paths.env,{COGNIX_USER_HARNESS_DIR:'',HOME:profile,USERPROFILE:profile,
      CODEX_HOME:path.join(profile,'codex'),GEMINI_CLI_HOME:profile,GEMINI_CLI_NO_RELAUNCH:'true',
      QWEN_CODE_MODELS_DEV_REFRESH:'off',QWEN_HOME:path.join(profile,'.qwen'),
      STEP_CODING_AGENT_DIR:path.join(profile,'step'),NO_PROXY:'localhost,127.0.0.1,::1',
      HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    delete paths.env.GEMINI_CLI_TRUST_WORKSPACE;
    paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH = path.join(profile,'.gemini','trustedFolders.json');
    await fs.mkdir(path.dirname(paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH),{recursive:true});
    await fs.writeFile(paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH,JSON.stringify({[cwd]:'TRUST_FOLDER'}));
    const {available,version:installed} = (await listHarnesses(paths)).find(item=>item.id===harness);
    assert.equal(available,true,`${harness} CLI missing`);
    assert.equal(installed,version);
    const provider = {id:'harness-matrix',revision:'v1',baseUrl:gateway.baseUrl,protocol,apiKey:gateway.apiKey,
      modelInfo:{imageInput:true,pdfInput:hasPdf===true}};

    async function run(suffix,sessionId,images=[],stop=false) {
      const prompt = stop ? stopAt : `COGNIX_MATRIX_${suffix}_${harness}`;
      const before = gateway.requests.length, events = [];
      const turn = launchTurn(paths,{runId:'matrix-'+suffix,harness,model,prompt,sessionId,images},cwd,event=>events.push(event),provider);
      const deadline = setTimeout(() => void turn.stop(),65000);
      let payload;
      try {
        if (stop) {
          const until = Date.now()+45000;
          while (gateway.requests.length === before && Date.now() < until && !events.some(e=>terminal.has(e.type))) await delay(75);
          payload = gateway.requests.slice(before).find(row=>JSON.stringify(row).includes(prompt));
          assert.ok(payload,JSON.stringify(events));
          await Promise.all([turn.stop(),turn.stop()]);
        }
        await turn.closed;
      } finally {clearTimeout(deadline);await turn.stop();}
      const ends = events.filter(e=>terminal.has(e.type));
      assert.deepEqual(ends.map(e=>e.type),[stop?'cancelled':'done'],JSON.stringify(ends));
      assert.deepEqual(events.filter(e=>e.reason==='unknownProtocolMessage').map(e=>e.detail),[],
        'A normal official CLI message was reported as unknown');
      if (!stop) assert.match(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),/COGNIX-OK/);
      const ids = events.filter(e=>e.type==='session').map(e=>e.sessionId);
      assert.ok(ids.length>0,JSON.stringify(events));
      assert.ok(ids.every(id=>id===(sessionId || ids[0])),JSON.stringify(ids));
      payload ??= gateway.requests.slice(before).find(row=>JSON.stringify(row).includes(prompt));
      assert.ok(payload,'The model did not receive the actual prompt');
      return {id:ids[0],payload:JSON.stringify(payload),prompt};
    }

    const first = await run('NEW');
    const resumed = await run('RESUME',first.id,hasPdf?[image,document]:[image]);
    assert.ok(resumed.payload.includes(first.prompt),'Native session did not restore the previous question');
    assert.ok(resumed.payload.includes(png),'Model did not receive the original PNG bytes');
    if (hasPdf) assert.ok(resumed.payload.includes(pdf),'Model did not receive the original PDF bytes');
    const text = await run('TEXT',first.id);
    assert.ok(text.payload.includes(resumed.prompt),'Text transport did not resume the attachment turn');
    const cancelled = await run('STOP',first.id,[image],true);
    gate.resolve();
    await run('RECOVER',cancelled.id);
    console.log(`PASS ${harness} ${version}: new, resumed with PNG${hasPdf?' and PDF':''}, text resume, cancel and recover in the same native session.`);
  } finally {
    gate.resolve();
    await gateway.close();
    if (path.dirname(profile) === base && path.basename(profile).startsWith('cognix-harness-matrix-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:4});
  }
}

async function main() {
  const requested = process.argv.slice(2);
  for (const name of requested) assert.ok(Object.hasOwn(routes,name),`Unknown test harness: ${name}`);
  for (const [name,route] of Object.entries(routes)) if (!requested.length || requested.includes(name)) await verify(name,route);
}
main().catch(error => {console.error(error);process.exitCode=1;});

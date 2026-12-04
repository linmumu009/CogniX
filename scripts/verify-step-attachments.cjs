'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const resources = process.env.COGNIX_REVIEW_EXE ? path.join(path.dirname(path.resolve(process.env.COGNIX_REVIEW_EXE)),'resources') : '';
const {bridgePaths,launchTurn} = require(path.join(resources ? path.join(resources,'app') : root,'desktop','bridge.cjs'));
const {startProviderFixture} = require('./provider-fixture.cjs');
const {setTimeout:wait} = require('node:timers/promises');
const samples = require('./attachment-fixtures.cjs');

function attachment(type) {
  const mime = 'image/'+type;
  return {kind:'image',name:'image.'+type,mime,dataUrl:'data:'+mime+';base64,'+samples[type]};
}
function receivedImages(request, protocol) {
  const last = (request.messages || request.input).findLast(message=>message.role==='user');
  assert.ok(last,'Missing user message');
  if (typeof last.content === 'string') return [];
  return last.content.filter(p=>['image','input_image','image_url'].includes(p.type)).map(p=>{
    if (protocol === 'anthropic-messages') return 'data:'+p.source.media_type+';base64,'+p.source.data;
    return typeof p.image_url === 'string' ? p.image_url : p.image_url.url;
  });
}

async function verify(protocol, cancellation = false) {
  const base = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(base,'cognix-step-images-'));
  const gate = Promise.withResolvers();
  const fixture = await startProviderFixture(protocol,'v1',cancellation ? gate.promise : undefined);
  try {
    const paths = bridgePaths(root,Boolean(resources),resources,dir);
    const manifest = JSON.parse(await fs.readFile(path.join(paths.env.COGNIX_HARNESS_DIR,'stepcode','distribution.json'),'utf8'));
    assert.equal(manifest.version,'0.1.8');
    Object.assign(paths.env,{HOME:dir,USERPROFILE:dir,COGNIX_USER_HARNESS_DIR:'',
      NO_PROXY:'127.0.0.1,localhost',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const provider = {id:'step-test',revision:'v1',protocol,apiKey:fixture.apiKey,
      baseUrl:fixture.baseUrl,modelInfo:{imageInput:true}};
    let sessionId;
    const events = [];
    async function run(prompt,types,stop = false) {
      const images = types.map(attachment);
      const before = fixture.requests.length;
      events.length = 0;
      const request = {runId:'step-images',harness:'stepcode',model:fixture.model,prompt,images,sessionId};
      const turn = launchTurn(paths,request,dir,e=>events.push(e),provider);
      const timer = setTimeout(()=>void turn.stop(),35000);
      try {
        if (stop) {
          const waiting = Date.now();
          while (fixture.requests.length === before && Date.now() - waiting < 25000 && !events.some(e=>e.type==='error')) await wait(75);
          assert.ok(fixture.requests.length > before,JSON.stringify(events));
          await turn.stop();
        }
        await turn.closed;
      } finally { clearTimeout(timer); await turn.stop(); }
      assert.equal(events.at(-1)?.type,stop ? 'cancelled' : 'done',JSON.stringify(events.filter(e=>['error','cancelled','done'].includes(e.type))));
      assert.equal(fixture.requests.length,before+1);
      const payload = fixture.requests.at(-1);
      assert.deepEqual(receivedImages(payload,protocol),images.map(f=>f.dataUrl));
      const content = (payload.messages || payload.input).findLast(m=>m.role==='user').content;
      assert.ok((typeof content === 'string' ? content : content.map(p=>p.text || '').join('')).includes(prompt));
      if (!stop) {
        const native = events.find(e=>e.type==='session')?.sessionId;
        assert.ok(native);
        if (sessionId) assert.equal(native,sessionId);
        sessionId = native;
        assert.match(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),/COGNIX-OK/);
      }
      return payload;
    }
    if (cancellation) {
      await run('STEP-CANCEL',['png','gif'],true);
      gate.resolve();
      await run('STEP-RECOVER',['webp','jpeg']);
    } else {
      const unselected = path.join(dir,'unselected.txt');
      await fs.writeFile(unselected,'UNSELECTED-BYTES-630001');
      await run('STEP-TEXT-SEED',[]);
      const first = await run('STEP-MULTI-ONE @'+unselected,['png','gif']);
      assert.ok(JSON.stringify(first).includes('STEP-TEXT-SEED'));
      assert.ok(!JSON.stringify(first).includes('UNSELECTED-BYTES-630001'));
      const second = await run('STEP-MULTI-TWO',['webp','jpeg']);
      assert.ok(JSON.stringify(second).includes('STEP-MULTI-ONE'));
      const resumed = await run('STEP-TEXT-RESUMED',[]);
      assert.ok(JSON.stringify(resumed).includes('STEP-MULTI-TWO'));
    }
    console.log('Step Code 0.1.8 '+protocol+' — '+(cancellation ? 'in-flight cancellation and recovery' : 'native multi-image bytes and same-session JSON → RPC → RPC → JSON')+' verified.');
  } finally {
    gate.resolve();
    await fixture.close();
    if (path.dirname(dir) === base && path.basename(dir).startsWith('cognix-step-images-')) {
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
    }
  }
}
async function main() {
  for (const protocol of ['openai-chat','openai-responses','anthropic-messages']) await verify(protocol);
  await verify('openai-chat',true);
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});

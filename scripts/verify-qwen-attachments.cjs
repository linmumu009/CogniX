'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const portable = process.env.COGNIX_REVIEW_EXE;
const desktop = portable ? path.join(path.dirname(path.resolve(portable)),'resources','app','desktop') :
  path.resolve(__dirname,'../desktop');
const {bridgePaths,launchTurn} = require(path.join(desktop,'bridge.cjs'));
const {startProviderFixture} = require('./provider-fixture.cjs');
const {png,gif,jpeg,webp,blankPdf} = require('./attachment-fixtures.cjs');

function attachment(name,mime,data) {
  return {kind:mime === 'application/pdf' ? 'document':'image',name,mime,dataUrl:'data:'+mime+';base64,'+data};
}
const pictures = [attachment('一.png','image/png',png),attachment('二.gif','image/gif',gif)];
const document = attachment('季度 报告.pdf','application/pdf',blankPdf());

function binaryParts(parts) {
  return parts.flatMap(part => {
    const url = part.image_url?.url || part.file?.file_data || (typeof part.image_url === 'string' && part.image_url);
    if (typeof url === 'string') return [url];
    if (part.inlineData) return ['data:'+part.inlineData.mimeType+';base64,'+part.inlineData.data];
    if (part.source?.type === 'base64') return ['data:'+part.source.media_type+';base64,'+part.source.data];
    return [];
  });
}
function findTurn(requests,marker) {
  for (const body of requests) {
    const history = body.messages || body.contents || body.input || [];
    const user = history.filter(m => m.role === 'user').findLast(m =>
      JSON.stringify(m.content ?? m.parts).includes(marker));
    if (user) return {parts:user.parts || user.content,history};
  }
  throw new Error('No authenticated native request for '+marker);
}

async function exercise(protocol) {
  const root = path.resolve(__dirname,'..');
  const base = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(base,'cognix-qwen-media-'));
  // An arbitrary model alias tests that the desktop's explicit modalities
  // reach Qwen's own route configuration instead of relying on name guesses.
  const gateway = await startProviderFixture(protocol,protocol === 'gemini' ? 'v1beta':'v1',undefined,undefined,
    {id:'qa-vision-fixture'});
  const provider = {id:'qwen-attachments',revision:'v1',baseUrl:gateway.baseUrl,protocol,apiKey:gateway.apiKey,
    modelInfo:{imageInput:true,pdfInput:true}};
  try {
    const packaged = process.env.COGNIX_REVIEW_EXE;
    const paths = bridgePaths(root,Boolean(packaged),packaged ? path.join(path.dirname(packaged),'resources'):'',dir);
    Object.assign(paths.env,{COGNIX_USER_HARNESS_DIR:'',HOME:dir,USERPROFILE:dir,QWEN_CODE_MODELS_DEV_REFRESH:'off',
      NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const project = path.join(dir,'project');
    await fs.mkdir(project);
    const unselected = path.join(project,'private.jpg');
    await fs.writeFile(unselected,Buffer.from(jpeg,'base64'));
    let sessionId;
    async function turn(marker,images,expectedError) {
      const events = [];
      const start = gateway.requests.length;
      let proc;
      try {
        proc = launchTurn(paths,{harness:'qwen',model:gateway.model,runId:'verify-attachments',
          prompt:marker,sessionId,images},project,event=>events.push(event),provider);
      } catch (error) {
        if (!expectedError) throw error;
        assert.match(error.message,expectedError);
        assert.equal(gateway.requests.length,start);
        return;
      }
      const timeout = setTimeout(() => {void proc.stop();},45000);
      try { await proc.closed; } finally { clearTimeout(timeout); }
      const last = events.at(-1);
      if (expectedError) {
        assert.match(last?.message || '',expectedError);
        assert.equal(gateway.requests.slice(start).some(body => JSON.stringify(body).includes(marker)),false);
        return;
      }
      assert.equal(last?.type,'done',JSON.stringify(last));
      if (protocol === 'openai-responses' && images?.length) {
        assert.equal(last.usage?.contextUsed,12);
        assert.ok(last.usage?.modelContextWindow>12);
        assert.equal(last.usage?.turn,undefined);
      }
      assert.match(events.filter(e=>e.type==='delta').map(e=>e.text).join(''),/^COGNIX-OK-\d+$/);
      const next = events.find(e => e.type === 'session')?.sessionId;
      if (sessionId) assert.equal(next,sessionId); else assert.ok(next);
      sessionId = next;
      const result = findTurn(gateway.requests.slice(start),marker.split(' @')[0]);
      if (images) {
        assert.deepEqual(binaryParts(result.parts),images.map(file=>file.dataUrl));
        assert.ok(!JSON.stringify(result.parts.filter(part=>part.text)).includes(png));
      }
      return result;
    }
    if (protocol === 'openai-chat') await turn('QWEN-PLAIN-BEGIN');
    const first = 'QWEN-IMAGE-PAIR';
    const mixed = await turn(first+' @'+unselected,pictures);
    if (protocol === 'openai-chat') assert.ok(JSON.stringify(mixed.history).includes('QWEN-PLAIN-BEGIN'));
    if (protocol === 'openai-responses') {
      await turn('QWEN-UNSUPPORTED-PDF',[document],/PDF/);
    } else {
      const media = protocol === 'gemini' ? [pictures[0],attachment('边界.pdf','application/pdf',blankPdf(8*1024*1024)),pictures[1],attachment('三.jpg','image/jpeg',jpeg),
        attachment('四.webp','image/webp',webp)] : [document,...pictures];
      const resumed = await turn('QWEN-MIXED-PDF',media);
      assert.ok(JSON.stringify(resumed.history).includes(first));
    }
    if (protocol === 'openai-chat') {
      const plain = await turn('QWEN-PLAIN-RETURN');
      assert.ok(JSON.stringify(plain.history).includes('QWEN-MIXED-PDF'));
      await turn('/goal status',[pictures[0]],/斜杠命令/);
      await turn('QWEN-TOO-MANY',Array(5).fill(pictures[0]),/4/);
      sessionId = undefined;
      provider.modelInfo = {};
      await turn('QWEN-UNKNOWN-IMAGE',[pictures[0]],/未声明原图/);
    }
    console.log('PASS Qwen Code '+protocol+' native attachments, session and byte checks.');
  } finally {
    await gateway.close();
    if (path.dirname(dir) === base && path.basename(dir).startsWith('cognix-qwen-media-')) {
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
    }
  }
}

async function cancel() {
  const base = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(base,'cognix-qwen-stop-'));
  let release;
  const gate = new Promise(resolve => {release=resolve;});
  const gateway = await startProviderFixture('openai-chat','v1',gate,undefined,{id:'gpt-4o'});
  try {
    const executable = process.env.COGNIX_REVIEW_EXE;
    const paths = bridgePaths(path.resolve(__dirname,'..'),Boolean(executable),
      executable ? path.join(path.dirname(executable),'resources'):'',dir);
    Object.assign(paths.env,{COGNIX_USER_HARNESS_DIR:'',HOME:dir,USERPROFILE:dir,QWEN_CODE_MODELS_DEV_REFRESH:'off',
      NO_PROXY:'localhost,127.0.0.1,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    const events = [];
    const proc = launchTurn(paths,{harness:'qwen',model:gateway.model,runId:'verify-stop',
      prompt:'QWEN-STOP',images:pictures},dir,event=>events.push(event),
    {id:'qwen-stop',revision:'v1',baseUrl:gateway.baseUrl,protocol:'openai-chat',apiKey:gateway.apiKey});
    try {
      for (let n=0; !gateway.requests.length && n<300; n++) await delay(100);
      assert.deepEqual(binaryParts(findTurn(gateway.requests,'QWEN-STOP').parts),pictures.map(f=>f.dataUrl));
    } finally {await proc.stop();release();}
    assert.equal(events.at(-1)?.type,'cancelled');
    assert.ok(!events.some(event => event.type === 'done'));
    console.log('PASS Qwen native cancellation during an in-flight model request.');
  } finally {
    release();
    await gateway.close();
    if (path.dirname(dir) === base && path.basename(dir).startsWith('cognix-qwen-stop-')) {
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
    }
  }
}

async function verify() {
  for (const protocol of ['openai-chat','openai-responses','anthropic-messages','gemini']) {
    if (!process.argv[2] || process.argv[2] === protocol) await exercise(protocol);
  }
  if (!process.argv[2] || process.argv[2] === 'cancel') await cancel();
}

verify().catch(error => {console.error(error); process.exitCode=1;});

'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {crc32, deflateSync} = require('node:zlib');
const {imageSize} = require('image-size');
const {startProviderFixture} = require('./provider-fixture.cjs');
const portable = process.env.COGNIX_REVIEW_EXE;
const resources = portable ? path.join(path.dirname(path.resolve(portable)),'resources') : '';
const root = portable ? path.join(resources,'app') : path.resolve(__dirname,'..');

function makePng(width, height, fill) {
  function chunk(name, payload) {
    const type = Buffer.from(name), size = Buffer.alloc(4), crc = Buffer.alloc(4);
    size.writeUInt32BE(payload.length);
    crc.writeUInt32BE(crc32(Buffer.concat([type,payload])));
    return Buffer.concat([size,type,payload,crc]);
  }
  const hdr = Buffer.alloc(13);
  hdr.writeUInt32BE(width); hdr.writeUInt32BE(height,4); hdr[8] = 8; hdr[9] = 2;
  const row = Buffer.alloc(1+3*width,fill); row[0] = 0;
  const raw = Buffer.alloc(row.length*height);
  for (let y=0;y<height;y++) row.copy(raw,y*row.length);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',hdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}

async function verify() {
  const starts = [];
  // Record only bridge mode names, preserving the normal resolver, child process,
  // permissions and wire traffic. Never record argv containing file paths.
  const spawn = childProcess.spawn;
  childProcess.spawn = (exe,args,options) => {
    if (path.basename(exe).startsWith('cognix-bridge')) starts.push(args[0]);
    return spawn(exe,args,options);
  };
  const {bridgePaths, launchTurn} = require(path.join(root,'desktop','bridge.cjs'));
  const temp = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(temp,'cognix-codex-media-'));
  const gateway = await startProviderFixture('openai-responses');
  try {
    const paths = bridgePaths(root,Boolean(portable),resources,dir);
    Object.assign(paths.env,{COGNIX_USER_HARNESS_DIR:'',HOME:dir,USERPROFILE:dir,CODEX_HOME:path.join(dir,'codex'),
      HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost,::1'});
    if (portable) {
      const info = JSON.parse(childProcess.execFileSync(paths.executable,['verify-cli','codex'],
        {cwd:dir,env:paths.env,encoding:'utf8',windowsHide:true,timeout:30000}));
      assert.equal(info.kind,'bundle');assert.match(info.version,/\b0\.117\.0\b/);
      console.log('Packaged Codex '+info.version+' from '+info.location);
    }
    const provider = {id:'codex-media',revision:'v1',baseUrl:gateway.baseUrl,protocol:'openai-responses',apiKey:gateway.apiKey,modelInfo:{imageInput:true}};
    const inputs = [makePng(13,7,48),makePng(3000,1500,174)];
    const images = inputs.map((file,i) => ({kind:'image',name:'sample-'+i+'.png',mime:'image/png',dataUrl:'data:image/png;base64,'+file.toString('base64')}));
    for (const [interactiveCodex,mode] of [[false,'run'],[true,'custom-app-server']]) {
      const events = [];
      const prompt = 'COGNIX CODEX IMAGE TEST '+mode;
      const count = gateway.requests.length;
      starts.length = 0;
      const turn = launchTurn({...paths,interactiveCodex},{harness:'codex',runId:mode,model:gateway.model,prompt,images},
        dir,e => events.push(e),provider);
      const deadline = setTimeout(() => turn.stop(),60000);
      try { await turn.closed; } finally {clearTimeout(deadline);}
      assert.ok(events.some(e=>e.type==='done'),JSON.stringify(events.filter(e=>['error','cancelled'].includes(e.type))));
      assert.ok(starts.includes(mode),'Expected '+mode+' bridge, observed '+starts.join(','));
      const body = gateway.requests.slice(count).find(r=>r.input?.some(m=>m.content?.some?.(p=>p.text?.includes(prompt))));
      assert.ok(body,'Missing text at loopback endpoint.');
      const imagesSent = body.input.flatMap(m=>Array.isArray(m.content)?m.content:[]).filter(p=>p.type==='input_image');
      assert.equal(imagesSent.length,2);
      console.log(mode);
      for (const [i,part] of imagesSent.entries()) {
        const match = /^data:(image\/[\w+.-]+);base64,(.+)$/.exec(part.image_url);
        assert.ok(match,'Expected binary image content.');
        const bytes = Buffer.from(match[2],'base64');
        const {width,height}=imageSize(bytes);
        const source=imageSize(inputs[i]);
        assert.equal(match[1],'image/png');
        if (i === 0) assert.deepEqual(bytes,inputs[i]);
        else assert.deepEqual([width,height],[1536,768]);
        console.log('  '+source.width+'×'+source.height+' PNG → '+width+'×'+height+' '+match[1]+', '+
          (bytes.equals(inputs[i])?'identical bytes':'CLI transformed bytes'));
      }
      assert.deepEqual(await fs.readdir(paths.imageDirectory),[]);
    }
  } finally {
    childProcess.spawn = spawn;
    await gateway.close();
    if (path.dirname(dir) === temp && path.basename(dir).startsWith('cognix-codex-media-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

verify().catch(error => {console.error(error.message);process.exitCode=1;});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const portable = process.env.COGNIX_REVIEW_EXE;
const resources = portable ? path.join(path.dirname(path.resolve(portable)),'resources') : '';
const root = portable ? path.join(resources,'app') : path.resolve(__dirname,'..');
const {bridgePaths, launchTurn} = require(path.join(root,'desktop','bridge.cjs'));
const {startProviderFixture} = require('./provider-fixture.cjs');

const {png,gif,jpeg,webp,blankPdf} = require('./attachment-fixtures.cjs');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const dir = await fs.mkdtemp(path.join(temp,'cognix-gemini-media-'));
  const gateway = await startProviderFixture('gemini','v1beta',undefined,undefined,{id:'gemini-3-flash-preview'});
  try {
    const paths = bridgePaths(root,Boolean(portable),resources,dir);
    const provider = {id:'gemini-test',revision:'v1',baseUrl:gateway.baseUrl,protocol:'gemini',apiKey:gateway.apiKey,
      modelInfo:{imageInput:true,pdfInput:true}};
    Object.assign(paths.env,{COGNIX_USER_HARNESS_DIR:'',HOME:dir,USERPROFILE:dir,GEMINI_CLI_HOME:dir,
      GEMINI_CLI_NO_RELAUNCH:'true',NO_PROXY:'localhost,127.0.0.1,::1',
      HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'});
    delete paths.env.GEMINI_CLI_TRUST_WORKSPACE;
    paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH = path.join(dir,'.gemini','trustedFolders.json');
    await fs.mkdir(path.dirname(paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH),{recursive:true});
    await fs.writeFile(paths.env.GEMINI_CLI_TRUSTED_FOLDERS_PATH,JSON.stringify({[dir]:'TRUST_FOLDER'}));
    if (portable) {
      const info = JSON.parse(execFileSync(paths.executable,['verify-cli','gemini'],
        {cwd:dir,env:paths.env,encoding:'utf8',windowsHide:true,timeout:30000}));
      assert.equal(info.kind,'bundle');assert.match(info.version,/\b0\.71\.1\b/);
      console.log('Packaged Gemini CLI '+info.version+' from '+info.location);
    }
    await fs.writeFile(path.join(dir,'local-secret.txt'),'unauthorized-file-content-3312');
    let sessionId;
    async function turn(text,attachments) {
      const events = [];
      const request = {harness:'gemini',model:gateway.model,runId:'gemini-media-test',prompt:text,sessionId};
      const previousRequestCount = gateway.requests.length;
      if (attachments) request.images = attachments.map(file => ({
        kind:file.mime==='application/pdf'?'document':'image',name:file.name,mime:file.mime,
        dataUrl:'data:'+file.mime+';base64,'+file.data,
      }));
      const process = launchTurn(paths,request,dir,e => events.push(e),provider);
      const timer = setTimeout(() => process.stop(),65000);
      try {await process.closed;} finally {clearTimeout(timer);}
      const debug = events.filter(e => ['error','cancelled'].includes(e.type));
      const completed = events.find(e => e.type === 'done');
      assert.ok(completed,JSON.stringify(debug));
      assert.equal(completed.usage?.turn?.total,16,JSON.stringify(completed.usage));
      if (attachments) {
        assert.equal(completed.usage.contextUsed,16);
        assert.ok(completed.usage.modelContextWindow>16);
        assert.equal(completed.usage.session,undefined);
      }
      assert.match(events.filter(e => e.type==='delta').map(e=>e.text).join(''),/^COGNIX-OK-\d+$/);
      const activeId = events.find(e => e.type === 'session')?.sessionId;
      if (sessionId) assert.equal(activeId,sessionId); else assert.ok(activeId);
      sessionId = activeId;
      const payload = gateway.requests.slice(previousRequestCount).find(r =>
        r.contents?.at(-1)?.parts?.some(p=>p.text?.includes(text)));
      assert.ok(payload,'Missing prompt at the authenticated local endpoint: '+text);
      assert.ok(!JSON.stringify(payload).includes('unauthorized-file-content-3312'));
      if (attachments) {
        const binary = payload.contents.at(-1).parts.filter(p=>p.inlineData).map(p=>p.inlineData);
        assert.deepEqual(binary.map(p=>[p.mimeType,p.data]),attachments.map(p=>[p.mime,p.data]));
        for (const file of attachments) assert.ok(!payload.contents.at(-1).parts.some(p=>p.text?.includes(file.data)));
      }
      return payload;
    }
    const pics = [{name:'one.png',mime:'image/png',data:png},{name:'two.gif',mime:'image/gif',data:gif}];
    const first = 'GEMINI-HEADLESS-START';
    await turn(first);
    const second = '$GEMINI-LITERAL @local-secret.txt';
    const pictures = await turn(second,pics);
    assert.ok(JSON.stringify(pictures.contents.slice(0,-1)).includes(first));
    const mixed = 'GEMINI-MIXED-MEDIA';
    const docs = await turn(mixed,[pics[0],{name:'预算 #1.pdf',mime:'application/pdf',data:blankPdf()}]);
    assert.ok(JSON.stringify(docs.contents.slice(0,-1)).includes('GEMINI-LITERAL'));
    const resumed = await turn('GEMINI-HEADLESS-RESUMED');
    assert.ok(JSON.stringify(resumed.contents.slice(0,-1)).includes(mixed));
    sessionId = undefined;
    await turn('GEMINI-NEW-FIVE-MATERIALS',[...pics,{name:'three.jpg',mime:'image/jpeg',data:jpeg},
      {name:'four.webp',mime:'image/webp',data:webp},{name:'limit.pdf',mime:'application/pdf',data:blankPdf(8*1024*1024)}]);
    console.log('Gemini CLI 0.71.1: same session across headless → ACP → ACP → headless; a fresh ACP turn delivered four image formats and an 8 MiB PDF. Exact text, MIME types and bytes matched the loopback requests.');
  } finally {
    await gateway.close();
    if (path.dirname(dir) === temp && path.basename(dir).startsWith('cognix-gemini-media-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}

verify().catch(error => {console.error(error.message);process.exitCode = 1;});

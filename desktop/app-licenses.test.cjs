'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const appInfo = require('../package.json');
const {packages} = require('../package-lock.json');
const root = path.resolve(__dirname,'..');

test('desktop packages retain the project license, brand guidelines and third-party notices',async t=>{
  const {copyAppPayload} = await import('../scripts/app-payload.mjs');
  const app = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-licenses-'));
  t.after(()=>fs.rm(app,{recursive:true,force:true,maxRetries:3}));
  await copyAppPayload(root,app,appInfo);
  const read = file=>fs.readFile(path.join(app,file),'utf8');
  assert.equal(JSON.parse(await read('package.json')).license,'Apache-2.0');
  assert.equal(packages[''].license,appInfo.license);
  for (const file of ['LICENSE','NOTICE','TRADEMARKS.md','THIRD_PARTY_NOTICES.md'])
    assert.equal(await read(file),await fs.readFile(path.join(root,file),'utf8'),file);

  const notices = await read('THIRD_PARTY_NOTICES.md');
  for (const [location,entry] of Object.entries(packages)) {
    if (!location || entry.dev || entry.optional) continue;
    const name = location.slice('node_modules/'.length);
    assert.ok(notices.includes('| `'+name+'` | '+entry.license+' |'),name);
    if (name === 'saxes') {
      assert.match(await read('licenses/saxes-'+entry.version+'.txt'),/The ISC License/);
    } else {
      const files = await fs.readdir(path.join(app,location));
      assert.ok(files.some(file=>/^LICENSE(\.md|\.txt)?$/i.test(file)),name);
    }
  }
  for (const file of ['licenses/ConPTY-MIT.txt','licenses/ConPTY-NOTICE.md','licenses/KaTeX-fonts-OFL.txt',
    'renderer/agent-icons/SOURCES.md','renderer/agent-icons/LICENSE-Apache-2.0.txt',
    'renderer/agent-icons/LICENSE-DeepSeek.txt','renderer/agent-icons/LICENSE-Step-Code.txt',
    'renderer/agent-icons/LICENSE-LobeHub.txt','pdf-assets/LICENSE','pdf-assets/cmaps/LICENSE',
    'pdf-assets/build/pdf.min.mjs','pdf-assets/build/pdf.worker.min.mjs',
    'pdf-assets/standard_fonts/LICENSE_LIBERATION','pdf-assets/standard_fonts/LICENSE_FOXIT',
    'node_modules/node-pty/deps/winpty/LICENSE','node_modules/unpdf/dist/licenses/LICENSE_PDFJS']) {
    assert.ok((await read(file)).trim(),file);
  }
});

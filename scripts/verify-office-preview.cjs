'use strict';

// node scripts/verify-office-preview.cjs [--screenshots]
// Runs against the same local Electron runtime as the other desktop checks. Use
// the production CSP and PDF resource resolver without opening a real workspace.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {setTimeout:delay} = require('node:timers/promises');
const {officePreview,pdfAsset} = require('../desktop/office-preview.cjs');
const {zip,pdf} = require('./office-fixtures.cjs');
const root = path.resolve(__dirname,'..');

function launch() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(),'cognix-office-'));
  const runtime = process.platform === 'darwin' ?
    'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';
  try {
    const result = spawnSync(path.join(root,'build',runtime),[__filename,'--user-data-dir='+profile,...process.argv.slice(2)],
      {cwd:root,stdio:'inherit',windowsHide:true,timeout:90000});
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {fs.rmSync(profile,{recursive:true,force:true,maxRetries:5});}
}

async function verify() {
  const {app,protocol,BrowserWindow} = require('electron');
  protocol.registerSchemesAsPrivileged([{scheme:'app',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
  await app.whenReady();
  const csp = fs.readFileSync(path.join(root,'desktop/main.cjs'),'utf8').match(/const csp = "([^"]+)"/)[1];
  const headers = {'Content-Security-Policy':csp,'X-Content-Type-Options':'nosniff'};
  const local = ['/icons.js','/office-preview.js','/office-preview.css','/document-workspace.css','/styles.css','/typography.css'];
  const shell = '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
    local.map(url=>url.endsWith('.css') ? '<link rel="stylesheet" href="'+url+'">' : '<script defer src="'+url+'"></script>').join('') +
    '<body><main class="answer-preview-body" style="height:100vh"><div class="answer-preview-sheet" data-content="office"></div></main></body></html>';
  const assets = new Set();
  protocol.handle('app',async request=>{
    const url = new URL(request.url);
    if (url.host !== 'cognix') return new Response(null,{status:403});
    if (url.pathname === '/') return new Response(shell,{headers:{...headers,'Content-Type':'text/html'}});
    const css = url.pathname.endsWith('.css');
    const body = local.includes(url.pathname) ? fs.readFileSync(path.join(root,'renderer',url.pathname)) : await pdfAsset(url.pathname);
    if (!body) return new Response(null,{status:404});
    assets.add(url.pathname);
    return new Response(body,{headers:{...headers,'Content-Type':css ? 'text/css' : 'text/javascript; charset=utf-8'}});
  });
  const win = new BrowserWindow({width:380,height:600,show:false,
    webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});
  const wc = win.webContents;
  const js = code => wc.executeJavaScript(code);
  const failures = [];
  wc.on('console-message',event=>{
    if (event.level === 'error') failures.push(event.message);
  });
  await win.loadURL('app://cognix/');
  async function waitFor(expression) {
    for (let n=0; n<120; n++) {
      if (await js(expression)) return;
      await delay(100);
    }
    throw new Error('Timeout waiting for '+expression+' in '+await js('document.body.innerText.slice(0,200)')+' '+failures.join(', '));
  }
  async function shot(name) {
    if (!process.argv.includes('--screenshots')) return;
    const output = path.join(root,'build','qa-office');
    fs.mkdirSync(output,{recursive:true});
    await delay(150);
    const image = await wc.capturePage(undefined,{stayHidden:true,stayAwake:true});
    assert.ok(!image.isEmpty());
    fs.writeFileSync(path.join(output,name+'.png'),image.toPNG());
  }
  async function preview(name,data) {
    const view = await officePreview(name,data);
    await js('document.querySelector(".answer-preview-sheet").replaceChildren(CognixOfficePreview.render('+JSON.stringify(view)+'))');
    assert.ok(await js('document.querySelector(".office-body").getBoundingClientRect().height > 100'));
  }

  const next = 'document.querySelector(".office-navigation button:last-child").click()';
  await preview('报价.docx',zip({'word/document.xml':
    '<document><p><pPr><pStyle val="Heading1"/></pPr><t>报价 &amp; 概览</t></p>' +
    '<p><r><b/><t>本年度</t></r><r><t>材料清单</t></r></p><tbl><tr><tc><p><t>名称</t></p></tc><tc><p><t>金额</t></p></tc></tr>' +
    '<tr><tc><p><t>图书</t></p></tc><tc><p><t>20.0</t></p></tc></tr></tbl><p><br type="page"/><t>尾页</t></p></document>'}));
  assert.equal(await js('document.querySelector(".office-page h1").textContent'),'报价 & 概览');
  assert.equal(await js('document.querySelectorAll("td").length'),4);
  await shot('word');
  await js(next);
  assert.match(await js('document.body.innerText'),/尾页/);
  await js('document.querySelector(".office-tools > button:last-of-type").click()');
  assert.match(await js('document.body.innerText'),/125%/);

  await preview('预算.xlsx',zip({
    'xl/workbook.xml':'<workbook xmlns:r="urn:rel"><sheet name="费用" r:id="a"/><sheet name="合计" r:id="b"/></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="a" Target="worksheets/1.xml"/>' +
      '<Relationship Id="b" Target="worksheets/2.xml"/></Relationships>',
    'xl/worksheets/1.xml':'<sheet><row><c t="inlineStr"><t>分类</t></c><c t="inlineStr"><t>预算</t></c></row>' +
      '<row><c t="inlineStr"><t>图书</t></c><c><v>36.00</v></c></row></sheet>',
    'xl/worksheets/2.xml':'<sheet><row><c><v>105</v></c></row></sheet>',
  }));
  assert.equal(await js('document.querySelectorAll("td").length'),4);
  await shot('excel');
  await js('const sheets = document.querySelector(".office-sheets select"); sheets.selectedIndex=1; sheets.dispatchEvent(new Event("change"))');
  assert.equal(await js('document.querySelector("td").textContent'),'105');

  await preview('汇报.pptx',zip({
    'ppt/presentation.xml':'<presentation xmlns:r="urn:rel"><sldId r:id="a"/><sldId r:id="b"/></presentation>',
    'ppt/_rels/presentation.xml.rels':'<Relationships><Relationship Id="a" Target="slides/slide2.xml"/>' +
      '<Relationship Id="b" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml':'<p><t>总结</t></p>',
    'ppt/slides/slide2.xml':'<slide><sp><ph type="title"/><p><t>季度预算</t></p></sp><p><t>本季度采购计划</t></p></slide>',
  }));
  assert.equal(await js('document.querySelector(".office-page h1").textContent'),'季度预算');
  await shot('slides');
  await js(next);
  assert.match(await js('document.body.innerText'),/总结/);

  const cidFont = '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H ' +
    '/DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light ' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 0 >> /DW 1000 >>] >>';
  const latin = pdf(['BT /F1 20 Tf 10 140 Td (Budget 42) Tj ET','BT /F1 20 Tf 10 140 Td (Page two) Tj ET']);
  const chinese = pdf('BT /F1 20 Tf 10 140 Td <91C78D2D98847B97> Tj ET',cidFont);
  for (const [name,data,text] of [['latin',latin,'Budget 42'],['chinese',chinese,'采购预算']]) {
    await preview(name+'.pdf',data);
    await waitFor('Boolean(document.querySelector("canvas"))');
    assert.ok(await js('(()=>{const c=document.querySelector("canvas"); return c.getContext("2d").getImageData(0,0,c.width,c.height).data.some(x=>x<128)})()'));
    await shot(name);
    await js('document.querySelector("[aria-pressed]").click()');
    await waitFor('document.querySelector(".office-pdf-text")?.textContent === "'+text+'"');
    if (name === 'latin') {
      await js(next);
      await waitFor('document.querySelector(".office-pdf-text")?.textContent === "Page two"');
      await js('const cached = document.querySelector(".office-view"); cached.remove()');
      await waitFor('cached.querySelector("cognix-pdf-page").session === null');
      await js('document.querySelector(".answer-preview-sheet").append(cached)');
      await waitFor('document.querySelector(".office-pdf-text")?.textContent === "Page two"');
    }
  }
  assert.ok(assets.has('/pdf-assets/cmaps/UniGB-UCS2-H.bcmap.mjs'));
  assert.ok(assets.has('/pdf-assets/standard_fonts/LiberationSans-Regular.ttf.mjs'));
  assert.deepEqual(failures,[]);
  console.log('Office preview verified on '+process.platform+' '+process.arch+': DOCX, PPTX, XLSX, PDF and cached tabs.');
}

if (process.versions.electron) {
  const {app} = require('electron');
  verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
} else launch();

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {officePreview,pdfAsset} = require('./office-preview.cjs');
const {importBytes,maxFileBytes,maxTextBytes} = require('./files.cjs');
const {zip,pdf} = require('../scripts/office-fixtures.cjs');

test('Word reading view preserves headings, emphasis, breaks and table cells without changing attachment text',async () => {
  const data = zip({'word/document.xml':
    '<w:document xmlns:w="urn:word"><w:p><w:pPr><w:pStyle w:val="Heading2"/><w:jc w:val="center"/></w:pPr>' +
    '<w:r><w:b/><w:t>报价</w:t></w:r><w:del><w:t>private</w:t></w:del><w:r><w:i/><w:t>单</w:t></w:r></w:p>' +
    '<w:p><w:r><w:br w:type="page"/><w:lastRenderedPageBreak/><w:t>金额</w:t></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:p><w:t>20</w:t></w:p></w:tc></w:tr></w:tbl></w:document>'});
  const view = await officePreview('C:\\work\\预算.DOCX',data);
  assert.equal(view.format,'docx');
  assert.equal(view.text,(await importBytes('/work/预算.docx',data)).text);
  assert.equal(view.pages.length,2);
  assert.deepEqual(view.pages[0][0],{heading:2,align:'center',runs:[{text:'报价',flags:1},{text:'单',flags:2}]});
  assert.equal(view.pages[1][1].rows[0][0][0].runs[0].text,'20');
  assert.doesNotMatch(JSON.stringify(view),/private/);
});

test('PowerPoint uses slide order, keeps blank slides and accepts only embedded raster images',async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQ1sAAAAASUVORK5CYII=';
  const data = zip({
    'ppt/presentation.xml':'<presentation xmlns:r="urn:rel"><sldId r:id="b"/><sldId r:id="a"/></presentation>',
    'ppt/_rels/presentation.xml.rels':'<Relationships><Relationship Id="b" Target="slides/slide2.xml"/>' +
      '<Relationship Id="a" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml':'<slide/>',
    'ppt/slides/slide2.xml':'<slide xmlns:r="urn:r"><sp><ph type="title"/><p><r><rPr b="1"/><t>概览</t></r></p></sp>' +
      '<blip r:embed="i"/><blip r:embed="e"/><blip r:embed="wrong"/></slide>',
    'ppt/slides/_rels/slide2.xml.rels':'<Relationships><Relationship Id="i" Target="../media/image.png"/>' +
      '<Relationship Id="e" TargetMode="External" Target="https://example.org/private"/>' +
      '<Relationship Id="wrong" Target="../media/wrong.png"/></Relationships>',
    'ppt/media/image.png':Buffer.from(png,'base64'),
    'ppt/media/wrong.png':'<svg onload="alert(1)"/>',
  });
  const view = await officePreview('slides.pptx',data);
  assert.deepEqual(view.pages,[[{heading:1,runs:[{text:'概览',flags:1}]},{image:0}],[]]);
  assert.deepEqual(view.images,['data:image/png;base64,'+png]);
  assert.equal(view.omittedImages,true);
  assert.doesNotMatch(JSON.stringify(view),/example\.org|onload/);
});

test('Excel preview follows visible workbook order, preserves sparse addresses and cached values as text',async () => {
  const data = zip({
    'xl/workbook.xml':'<workbook xmlns:r="urn:rel"><sheet name="表 2" r:id="two"/><sheet name="表 1" r:id="one"/>' +
      '<sheet name="隐藏" state="veryHidden" r:id="skip"/></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="one" Target="worksheets/1.xml"/>' +
      '<Relationship Id="two" Target="worksheets/2.xml"/></Relationships>',
    'xl/sharedStrings.xml':'<sst><si><t>预算</t></si></sst>',
    'xl/worksheets/2.xml':'<sheet><row r="7"><c t="s"><v>0</v></c><c/><c><f>4+5</f><v>9</v></c>' +
      '<c r="XFD7"><v>99</v></c></row><row><c t="b"><v>0</v></c></row></sheet>',
    'xl/worksheets/1.xml':'<sheet><row><c><f>1+1</f></c></row></sheet>',
  });
  const view = await officePreview('成本.xlsx',data);
  assert.deepEqual(view.sheets,[
    {name:'表 2',rows:[{number:7,cells:[[1,'预算'],[3,'9'],[16384,'99']]},{number:8,cells:[[1,'FALSE']]}]},
    {name:'表 1',rows:[{number:1,cells:[[1,'=1+1']]}]},
  ]);
  assert.equal(view.text,(await importBytes('成本.xlsx',data)).text);
});

test('PDF previews keep the original bytes locally, even without a text layer',async () => {
  for (const contents of ['', 'BT /F1 12 Tf 10 100 Td (Budget) Tj ET']) {
    const bytes = pdf(contents);
    const view = await officePreview('test.PDF',bytes);
    assert.equal(view.format,'pdf');
    assert.equal(view.dataUrl,'data:application/pdf;base64,'+bytes.toString('base64'));
    assert.equal(view.text,contents ? '第 1 页\nBudget' : '');
  }
  await assert.rejects(officePreview('wrong.pdf',Buffer.from('not pdf')),/PDF/);
});

test('PDF asset URLs expose only two browser modules and local font data',async () => {
  for (const resource of ['pdf.min.mjs','pdf.worker.min.mjs']) {
    assert.ok((await pdfAsset('/pdf-assets/'+resource)).byteLength > 10000);
  }
  for (const resource of ['cmaps/UniGB-UCS2-H.bcmap','standard_fonts/LiberationSans-Regular.ttf']) {
    assert.match(await pdfAsset('/pdf-assets/'+resource+'.mjs'),/^export default "[A-Za-z0-9+/=]+"$/);
  }
  for (const resource of ['../package.json','pdf.mjs','cmaps/../../x.bcmap.mjs','cmaps/x.php.mjs','standard_fonts/foo/bar.ttf.mjs'])
    assert.equal(await pdfAsset('/pdf-assets/'+resource),null);
});

test('preview parsing rejects unsafe inputs and bounds the number of structured nodes',async () => {
  assert.equal(await officePreview('notes.md',Buffer.from('abc')),null);
  await assert.rejects(officePreview('huge.pptx',Buffer.alloc(maxFileBytes+1)),/8 MiB/);
  const doc = xml => officePreview('word.docx',zip({'word/document.xml':xml}));
  await assert.rejects(doc('<!DOCTYPE x><x/>'),/XML/);
  await assert.rejects(doc('<p><t>'+'a'.repeat(maxTextBytes+1)+'</t></p>'),/256 KiB/);
  const view = await doc('<doc>'+'<p><t>A</t></p>'.repeat(25000)+'</doc>');
  assert.equal(view.truncated,true);
  assert.ok(view.pages[0].length <= 24000);
  assert.equal(view.text.length,49999);
});

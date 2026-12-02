'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {deflateRawSync, crc32} = require('node:zlib');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {importFile, importBytes, validateAttachment, maxFileBytes, maxTextBytes} = require('./files.cjs');

function zip(parts) {
  const local = [], directory = [];
  let offset = 0;
  for (const [name, text] of Object.entries(parts)) {
    const data = Buffer.from(text), filename = Buffer.from(name), packed = deflateRawSync(data);
    const header = Buffer.alloc(30), central = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(filename.length, 26);
    central.writeUInt32LE(0x02014b50);
    header.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    local.push(header, filename, packed);
    directory.push(central, filename);
    offset += header.length + filename.length + packed.length;
  }
  const central = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, central, end]);
}

function pdf(content, font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    font,
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
  ];
  const offsets = [];
  let body = '%PDF-1.4\n';
  objects.forEach((value, i) => {
    offsets.push(body.length);
    body += (i + 1) + ' 0 obj\n' + value + '\nendobj\n';
  });
  const start = body.length;
  body += 'xref\n0 6\n0000000000 65535 f \n';
  for (const offset of offsets) body += String(offset).padStart(10, '0') + ' 00000 n \n';
  return Buffer.from(body + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n');
}

test('file picker and dropped bytes produce the same portable text snapshot', async t => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'cognix-material-'));
  t.after(() => fs.rm(temp, {recursive:true, force:true}));
  const name = '数据.csv', data = Buffer.from('\ufeff项目,金额\r\n书,18\r\n');
  const filename = path.join(temp, name);
  await fs.writeFile(filename, data);
  const snapshot = {kind:'text', name, format:'csv', text:'项目,金额\r\n书,18\r\n'};
  assert.deepEqual(await importFile(filename), snapshot);
  assert.deepEqual(await importBytes('C:\\outside\\' + name, data), snapshot);
  assert.deepEqual(validateAttachment({name, text:snapshot.text}), snapshot);
  await assert.rejects(importBytes(name, Buffer.from([255])), /UTF-8/);
  await assert.rejects(importBytes(name, Buffer.alloc(maxTextBytes + 1, 97)), /256 KiB/);
  await assert.rejects(importBytes(name, Buffer.alloc(maxFileBytes + 1)), /8 MiB/);
});

test('clipboard image bytes survive persistence; invalid MIME or text cannot masquerade as an image', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQ1sAAAAASUVORK5CYII=', 'base64');
  const snapshot = await importBytes('截图.png', png);
  assert.equal(snapshot.mime, 'image/png');
  assert.equal(snapshot.dataUrl, 'data:image/png;base64,' + png.toString('base64'));
  assert.deepEqual(validateAttachment(JSON.parse(JSON.stringify(snapshot))), snapshot);
  assert.throws(() => validateAttachment({...snapshot, mime:'image/jpeg'}), /格式/);
  await assert.rejects(importBytes('截图.jpg', png), /格式/);
  await assert.rejects(importBytes('截图.png', Buffer.from('plain text')), /格式/);
  const oversized = Buffer.from(png);
  oversized.writeUInt32BE(10000, 16);
  oversized.writeUInt32BE(4001, 20);
  await assert.rejects(importBytes('过大.png', oversized), /4000 万像素/);
  assert.throws(() => validateAttachment({...snapshot, dataUrl:'data:image/png;base64,' + oversized.toString('base64')}), /4000 万像素/);
});

test('named references retain display labels and bounded conversation IDs', () => {
  for (const format of ['chat','folder','url']) {
    const ref = {kind:'text', name:'材料 A/B', text:'可见摘要', format};
    if (format === 'chat') ref.sourceChatId = 'conversation-1';
    assert.deepEqual(validateAttachment(ref), ref);
  }
  assert.throws(() => validateAttachment({kind:'text', name:'聊天', text:'', format:'chat', sourceChatId:'x'.repeat(129)}));
});

test('PDF imports actual page text and reports an empty text layer', async () => {
  const result = await importBytes('notes.pdf', pdf('BT /F1 12 Tf 10 100 Td (Budget 42) Tj ET'));
  assert.equal(result.text, '第 1 页\nBudget 42');
  const cidFont = '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H ' +
    '/DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light ' +
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 0 >> /DW 1000 >>] >>';
  const chinese = pdf('BT /F1 12 Tf 10 100 Td <91C78D2D98847B97> Tj ET', cidFont);
  assert.equal((await importBytes('采购.pdf', chinese)).text, '第 1 页\n采购预算');
  await assert.rejects(importBytes('scan.pdf', pdf('')), /OCR/);
  await assert.rejects(importBytes('broken.pdf', Buffer.from('no PDF')), /重新导出/);
});

test('DOCX retains paragraph runs and line breaks and leaves out tracked deletions', async () => {
  const parts = {'word/document.xml':'<w:document xmlns:w="urn:word"><w:p><w:r><w:t>费用 &amp; 预算</w:t><w:br/><w:t>四月</w:t></w:r></w:p><w:p><w:del><w:t>removed</w:t></w:del><w:t>合计</w:t></w:p></w:document>'};
  assert.equal((await importBytes('费用.docx', zip(parts))).text, '费用 & 预算\n四月\n合计');
  await assert.rejects(importBytes('old.doc', Buffer.from('')), /另存为 DOCX/);
  await assert.rejects(importBytes('bad.docx', zip({'word/document.xml':'<!DOCTYPE x><x/>'})), /XML/);
});

const rel = (id, target) => '<Relationship Id="' + id + '" Target="' + target + '"/>';
test('XLSX follows workbook order and resolves cached and shared values including sparse coordinates', async () => {
  const workbook = '<workbook xmlns:r="urn:rel"><sheets><sheet name="账本" r:id="rB"/><sheet name="隐藏" state="hidden" r:id="rH"/></sheets></workbook>';
  const worksheet = '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>商品</t></is></c><c r="D1"><f>1+1</f><v>2</v></c></row></sheetData></worksheet>';
  const data = zip({
    'xl/workbook.xml':workbook,
    'xl/_rels/workbook.xml.rels':'<Relationships>' + rel('rB', '/xl/worksheets/sheet9.xml') + '</Relationships>',
    'xl/sharedStrings.xml':'<sst><si><r><t>报</t></r><r><t>价</t></r></si></sst>',
    'xl/worksheets/sheet9.xml':worksheet,
  });
  assert.equal((await importBytes('成本.xlsx', data)).text, '工作表：账本\nA1\t报价\nC1\t商品\nD1\t2');
});

test('PPTX uses presentation sequence instead of archive or filename order', async () => {
  const data = zip({
    'ppt/presentation.xml':'<presentation xmlns:r="urn:rel"><sldIdLst><sldId id="1" r:id="b"/><sldId id="2" r:id="a"/></sldIdLst></presentation>',
    'ppt/_rels/presentation.xml.rels':'<Relationships>' + rel('a','slides/slide1.xml') + rel('b','slides/slide2.xml') + '</Relationships>',
    'ppt/slides/slide1.xml':'<p><t>总结</t></p>',
    'ppt/slides/slide2.xml':'<p><t>开场</t></p>',
  });
  assert.equal((await importBytes('演讲.pptx', data)).text, '第 1 张幻灯片\n开场\n\n第 2 张幻灯片\n总结');
});

'use strict';

const {parentPort, workerData} = require('node:worker_threads');
const path = require('node:path').posix;
const nativePath = require('node:path');
const {existsSync} = require('node:fs');
const {buffer:readStream} = require('node:stream/consumers');
const {fromBufferPromise} = require('yauzl');
const {SaxesParser} = require('saxes');
const {maxTextBytes} = require('./files.cjs');

class ImportError extends Error {}

class TextOutput {
  pieces = [];
  length = 0;
  add(value) {
    if (!value) return;
    this.length += Buffer.byteLength(value);
    if (this.length > maxTextBytes) throw new ImportError('提取的正文超过 256 KiB，请拆分文档后重试。');
    this.pieces.push(value);
  }
  finish() { return this.pieces.join('').trim(); }
}

async function pdfText(data) {
  const {getDocumentProxy} = await import('unpdf');
  const bundled = nativePath.resolve(__dirname, '../pdf-assets');
  const assets = existsSync(bundled) ? bundled : nativePath.dirname(require.resolve('pdfjs-assets/package.json'));
  const pdf = await getDocumentProxy(data, {
    cMapUrl:nativePath.join(assets, 'cmaps') + '/', cMapPacked:true,
    standardFontDataUrl:nativePath.join(assets, 'standard_fonts') + '/', useWorkerFetch:false,
    isEvalSupported:false, disableFontFace:true, useSystemFonts:false, verbosity:0,
  });
  try {
    if (pdf.numPages > 500) throw new ImportError('PDF 超过 500 页，请拆分文件后重试。');
    const output = new TextOutput();
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const reader = page.streamTextContent().getReader();
      const pageText = new TextOutput();
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        for (const item of value.items) {
          if (typeof item.str !== 'string') continue;
          pageText.add(item.str);
          pageText.add(item.hasEOL ? '\n' : ' ');
        }
      }
      page.cleanup();
      const text = pageText.finish();
      if (text) {
        output.add('第 ' + i + ' 页\n');
        output.add(text);
        output.add('\n\n');
      }
    }
    return output.finish();
  } finally { await pdf.loadingTask.destroy(); }
}

// The import path only reads text parts. The preview may additionally read in-archive
// picture relationships and a small pool of JPEG/PNGs. Never follow external links.
async function officeParts(data, format, preview) {
  const patterns = {
    docx:/^word\/document\.xml$/,
    pptx:/^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/[^/]+\.xml)$/,
    xlsx:/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/,
  };
  const zip = await fromBufferPromise(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  const parts = new Map();
  let expanded = 0, mediaBytes = 0, mediaCount = 0;
  try {
    if (zip.entryCount > 4096) throw new ImportError('文档内部文件太多，请拆分后重试。');
    for await (const entry of zip.eachEntry()) {
      const media = preview && format !== 'xlsx' && /^(?:word|ppt)\/media\/[^/]+\.(?:png|jpe?g)$/i.test(entry.fileName);
      if (media) {
        if (mediaBytes + entry.uncompressedSize > 4 * 1024 * 1024 || mediaCount >= 64) continue;
        mediaBytes += entry.uncompressedSize;
        mediaCount++;
      } else if (!patterns[format].test(entry.fileName) &&
        !(preview && /^(?:word\/_rels\/document\.xml|ppt\/slides\/_rels\/[^/]+\.xml)\.rels$/.test(entry.fileName))) continue;
      expanded += entry.uncompressedSize;
      if (expanded > 16 * 1024 * 1024) throw new ImportError('文档展开后过大，请拆分后重试。');
      if (parts.has(entry.fileName)) throw new ImportError('文档存在重复的内容，请重新导出。');
      const bytes = await readStream(await zip.openReadStreamPromise(entry));
      if (media) { parts.set(entry.fileName,bytes); continue; }
      const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) ? 'utf-16le' :
        (bytes[0] === 0xfe && bytes[1] === 0xff) ? 'utf-16be' : 'utf-8';
      parts.set(entry.fileName, new TextDecoder(utf16, {fatal:true}).decode(bytes));
    }
  } finally { zip.close(); }
  return parts;
}

function parse(xml, events) {
  if (!xml) throw new ImportError('文档缺少必要内容，请重新导出。');
  const parser = new SaxesParser({xmlns:true});
  const stack = [];
  parser.on('doctype', () => { throw new ImportError('文档包含不支持的 XML 文档类型定义。'); });
  parser.on('opentag', tag => {
    stack.push(tag.local);
    events.open?.(tag);
  });
  const accept = text => events.text?.(stack.at(-1), text);
  parser.on('text', accept);
  parser.on('cdata', accept);
  parser.on('closetag', tag => {
    events.close?.(tag);
    stack.pop();
  });
  parser.write(xml).close();
}

function richText(xml, section) {
  const output = new TextOutput();
  let deleted = 0;
  parse(xml, {
    open(tag) {
      const {local} = tag;
      if (local === 'del') deleted++;
      if (!deleted) section?.open(tag);
      if (!deleted && local === 'tab') output.add('\t');
      if (!deleted && ['br','cr'].includes(local)) output.add('\n');
    },
    text(local, text) {
      if (!deleted && local === 't') {
        output.add(text);
        section?.text(text);
      }
    },
    close(tag) {
      const {local} = tag;
      if (!deleted) section?.close(tag);
      if (!deleted && local === 'p') output.add('\n');
      if (local === 'del') deleted--;
    },
  });
  section?.finish();
  return output.finish();
}

function relationshipId(tag) {
  return Object.values(tag.attributes).find(attr => attr.local === 'id' && attr.prefix)?.value;
}

function orderedParts(parts, directory, document, tagName) {
  const targets = new Map();
  parse(parts.get(directory + '/_rels/' + document + '.rels'), {
    open({local, attributes:a}) {
      if (local !== 'Relationship' || a.TargetMode?.value === 'External') return;
      const target = a.Target.value;
      targets.set(a.Id.value, path.resolve('/', directory, target).slice(1));
    },
  });
  const ordered = [];
  parse(parts.get(directory + '/' + document), {
    open(tag) {
      if (tag.local !== tagName) return;
      if (['hidden','veryHidden'].includes(tag.attributes.state?.value)) return;
      const key = targets.get(relationshipId(tag));
      // A workbook can also contain chart sheets, whose contents are not cells.
      if (directory === 'xl' && key?.startsWith('xl/chartsheets/')) return;
      const xml = parts.get(key);
      if (typeof xml !== 'string' || !key.endsWith('.xml'))
        throw new ImportError('文档引用的页面或工作表缺失，请重新导出。');
      ordered.push({xml, key, name:tag.attributes.name?.value});
    },
  });
  return ordered;
}

function sharedStrings(xml) {
  const strings = [];
  if (!xml) return strings;
  let current = '', phonetics = false;
  parse(xml, {
    open({local}) {
      if (local === 'si') current = '';
      if (local === 'rPh') phonetics = true;
    },
    text(local, value) { if (local === 't' && !phonetics) current += value; },
    close({local}) {
      if (local === 'si') strings.push(current);
      if (local === 'rPh') phonetics = false;
    },
  });
  return strings;
}

function sheetText(xml, strings, sheet) {
  const output = new TextOutput();
  let cell;
  parse(xml, {
    open({local, attributes}) {
      if (local === 'row') sheet?.row(attributes.r?.value);
      if (local === 'c') cell = {ref:attributes.r?.value, type:attributes.t?.value, value:'', formula:''};
    },
    text(local, text) {
      if (!cell) return;
      if (local === 'v' || (local === 't' && cell.type === 'inlineStr')) cell.value += text;
      if (local === 'f') cell.formula += text;
    },
    close({local}) {
      if (local !== 'c' || !cell) return;
      let value = cell.value;
      if (cell.type === 's') {
        if (!/^\d+$/.test(value) || strings[Number(value)] === undefined)
          throw new ImportError('表格的共享文本索引无效，请重新导出。');
        value = strings[Number(value)];
      } else if (cell.type === 'b') value = value === '1' ? 'TRUE' : 'FALSE';
      if (!value && cell.formula) value = '=' + cell.formula;
      sheet?.cell(cell.ref,value);
      if (value) {
        if (cell.ref) output.add(cell.ref + '\t');
        output.add(value);
        output.add('\n');
      }
      cell = undefined;
    },
  });
  return output.finish();
}

async function officeText(data, format, view) {
  const parts = await officeParts(data, format, !!view);
  if (format === 'docx') return richText(parts.get('word/document.xml'),view?.section(parts,'word/document.xml'));
  const output = new TextOutput();
  if (format === 'pptx') {
    const slides = orderedParts(parts, 'ppt', 'presentation.xml', 'sldId');
    for (const [index, slide] of slides.entries()) {
      const body = richText(slide.xml,view?.section(parts,slide.key));
      if (body) output.add('第 ' + (index + 1) + ' 张幻灯片\n' + body + '\n\n');
    }
  } else {
    const strings = sharedStrings(parts.get('xl/sharedStrings.xml'));
    for (const sheet of orderedParts(parts, 'xl', 'workbook.xml', 'sheet')) {
      const body = sheetText(sheet.xml,strings,view?.sheet(sheet.name));
      if (body) output.add('工作表：' + sheet.name + '\n' + body + '\n\n');
    }
  }
  return output.finish();
}

async function extract({format, data, preview}) {
  try {
    const view = preview && format !== 'pdf' ? require('./office-preview.cjs').createOfficeView(format,parse) : null;
    const text = format === 'pdf' ? await pdfText(data) : await officeText(data,format,view);
    if (!text && !preview) throw new ImportError('未提取到文字。扫描件请先进行 OCR，或将页面截图作为图片添加。');
    parentPort.postMessage({format,text,...view?.result});
  } catch (error) {
    const message = error instanceof ImportError ? error.message : error.name === 'PasswordException' ?
      'PDF 受密码保护，请提供解锁后的副本。' : '文档无法解析，请检查文件是否损坏或加密，再重新导出。';
    parentPort.postMessage({error:message});
  }
}

extract(workerData);

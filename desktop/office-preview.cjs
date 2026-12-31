'use strict';

const fs = require('node:fs/promises');
const {existsSync} = require('node:fs');
const path = require('node:path');
const {imageSize} = require('image-size');
const {extractDocument, maxFileBytes, pdfOriginal, imageMime} = require('./files.cjs');

async function officePreview(name, bytes) {
  const format = path.extname(name).slice(1).toLowerCase();
  if (!['pdf','docx','pptx','xlsx'].includes(format)) return null;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxFileBytes)
    throw new Error('请选择 8 MiB 以内的文档。');
  const pdf = format === 'pdf' && pdfOriginal(name, bytes);
  const result = await extractDocument(format, bytes, true);
  return pdf ? {...result, dataUrl:pdf.dataUrl} : result;
}

// Only the bundled viewer and its own binary resources. Loading font data as inert
// base64 modules avoids enabling fetch, remote fonts, or blob workers in the UI CSP.
async function pdfAsset(url) {
  const module = /^\/pdf-assets\/(pdf(?:\.worker)?\.min\.mjs)$/.exec(url);
  const resource = /^\/pdf-assets\/(cmaps\/[\w-]+\.bcmap|standard_fonts\/[\w-]+\.(?:ttf|pfb))\.mjs$/.exec(url);
  if (!module && !resource) return null;
  const bundled = path.resolve(__dirname, '../pdf-assets');
  const root = existsSync(bundled) ? bundled : path.dirname(require.resolve('pdfjs-assets/package.json'));
  if (module) return fs.readFile(path.join(root,'build',module[1]));
  return 'export default "' + await fs.readFile(path.join(root,resource[1]),'base64') + '"';
}

// The following collectors run inside the same bounded worker and XML pass as text
// extraction. Never return source XML, executable formulas, or external relationships.
function attribute(tag, name) {
  return Object.values(tag.attributes).find(attr => attr.local === name)?.value;
}

function createOfficeView(format, parse) {
  const result = format === 'xlsx' ? {format,sheets:[]} : {format,pages:[],images:[]};
  let remaining = 24000;
  function reserve() {
    if (remaining-- > 0) return true;
    result.truncated = true;
    return false;
  }

  let mediaBytes = 0, mediaPixels = 0, imageCount = 0;
  const images = new Map();
  function image(parts, key) {
    if (!key || ++imageCount > 96) return;
    if (images.has(key)) return images.get(key);
    const bytes = parts.get(key);
    if (!Buffer.isBuffer(bytes)) return;
    const mime = imageMime(bytes);
    if (mime !== 'image/png' && mime !== 'image/jpeg') return;
    let size;
    try { size = imageSize(bytes); } catch { return; }
    const pixels = size.width * size.height;
    if (!(pixels > 0) || mediaPixels + pixels > 20000000 || mediaBytes + bytes.length > 4*1024*1024) return;
    mediaPixels += pixels;
    mediaBytes += bytes.length;
    const index = result.images.push('data:' + mime + ';base64,' + bytes.toString('base64')) - 1;
    images.set(key, index);
    return index;
  }

  function section(parts, file) {
    const directory = path.posix.dirname(file);
    const rels = parts.get(directory + '/_rels/' + path.posix.basename(file) + '.rels');
    const media = new Map();
    if (rels) parse(rels, {open(tag) {
      if (tag.local !== 'Relationship' || tag.attributes.TargetMode?.value === 'External') return;
      const target = tag.attributes.Target?.value;
      const id = tag.attributes.Id?.value;
      if (target && id) media.set(id,path.posix.resolve('/',directory,target).slice(1));
    }});
    let page, paragraph, table, row, cell, bold, italic, titleShape, inText = false;
    function newPage() {
      if (result.pages.length >= 500 || !reserve()) { result.truncated = true; page = null; return; }
      page = [];
      result.pages.push(page);
      table = row = cell = null;
    }
    function flush() {
      if (paragraph?.runs.length && page) (cell || page).push(paragraph);
      paragraph = null;
    }
    function text(value) {
      if (!page || !value || !reserve()) return;
      paragraph ||= {runs:[]};
      const run = paragraph.runs.at(-1);
      const flags = (bold ? 1 : 0) + (italic ? 2 : 0);
      if (run?.flags === flags) run.text += value;
      else paragraph.runs.push({text:value,flags});
    }
    newPage();
    return {
      text,
      open(tag) {
        if (!page) return;
        const {local} = tag;
        switch (local) {
          case 'tbl': flush(); if (reserve()) {table = {rows:[]}; page.push(table);} break;
          case 'tr': if (table && reserve()) {row = []; table.rows.push(row);} break;
          case 'tc': if (row && reserve()) {cell = []; row.push(cell);} break;
          case 'ph': titleShape = ['title','ctrTitle'].includes(attribute(tag,'type')); break;
          case 'p': flush(); paragraph = {runs:[]}; if (titleShape) paragraph.heading = 1; break;
          case 'pStyle': {
            const style = attribute(tag,'val') || '';
            if (paragraph && /^(title|heading|标题)/i.test(style))
              paragraph.heading = Math.min(3,Number(style.match(/\d/)?.[0]) || 1);
            break;
          }
          case 'pPr':
          case 'jc': {
            const align = attribute(tag,'algn') || attribute(tag,'val');
            if (paragraph && ['center','ctr','right','r'].includes(align))
              paragraph.align = align.startsWith('c') ? 'center' : 'right';
            break;
          }
          case 'numPr': case 'buChar': if (paragraph) paragraph.bullet = true; break;
          case 'r': bold = italic = false; inText = true; break;
          case 'rPr':
            if (inText && format === 'pptx') {
              bold = ['true','1'].includes(attribute(tag,'b'));
              italic = ['true','1'].includes(attribute(tag,'i'));
            }
            break;
          case 'b': case 'i':
            if (inText) {
              const enabled = !['0','false','off'].includes(attribute(tag,'val'));
              if (local === 'b') bold = enabled;
              else italic = enabled;
            }
            break;
          case 'tab': if (inText) text('\t'); break;
          case 'cr': text('\n'); break;
          case 'br':
            if (attribute(tag,'type') !== 'page') { text('\n'); break; }
            flush(); newPage(); break;
          case 'pageBreakBefore': case 'lastRenderedPageBreak':
            if (!['0','false','off'].includes(attribute(tag,'val'))) {
              flush(); if (page.length) newPage();
            }
            break;
          case 'blip': {
            flush();
            const id = image(parts,media.get(attribute(tag,'embed')));
            if (id === undefined) result.omittedImages = true;
            else if (reserve()) (cell || page).push({image:id});
            break;
          }
        }
      },
      close({local}) {
        if (local === 'r') inText = bold = italic = false;
        if (local === 'sp') titleShape = false;
        if (local === 'p' || local === 'tc') flush();
        if (local === 'tc') cell = null;
        if (local === 'tr') row = null;
        if (local === 'tbl') table = null;
      },
      finish:flush,
    };
  }

  function sheet(name) {
    if (result.sheets.length >= 100) { result.truncated = true; return; }
    const rows = [];
    result.sheets.push({name:(name || '').slice(0,128), rows});
    let row = 0, column = 0;
    return {
      row(index) {
        row = Number(index) || row + 1;
        column = 0;
      },
      cell(ref,value) {
        const match = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref || '');
        if (match) {
          row = Number(match[2]);
          column = 0;
          for (const letter of match[1]) column = column * 26 + letter.charCodeAt(0) - 64;
        } else column++;
        if (!value || !reserve()) return;
        if (column > 16384 || !Number.isInteger(row) || row < 1 || row > 1048576) {
          result.truncated = true;
          return;
        }
        if (rows.at(-1)?.number !== row) rows.push({number:row,cells:[]});
        rows.at(-1).cells.push([column,value]);
      },
    };
  }
  return {section,sheet,result};
}

module.exports = {officePreview, pdfAsset, createOfficeView};

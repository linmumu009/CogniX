'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {Worker} = require('node:worker_threads');
const {imageSize} = require('image-size');

const maxFiles = 5;
const maxTextBytes = 256 * 1024;
const maxFileBytes = 8 * 1024 * 1024;
const imageTypes = {png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp'};
const documentTypes = new Set(['pdf','docx','xlsx','pptx']);

function fileName(input) {
  if (typeof input !== 'string') throw new Error('文件名称无效。');
  const name = path.win32.basename(input);
  if (!name.trim() || name === '.' || name === '..' || name.length > 255 || /[\x00-\x1f]/.test(name))
    throw new Error('文件名称无效。');
  return name;
}

function checkText(text) {
  if (typeof text !== 'string' || text.includes('\0')) throw new Error('请选择有效的 UTF-8 文本。');
  if (Buffer.byteLength(text) > maxTextBytes) throw new Error('附件正文超过 256 KiB，请拆分文件后重试。');
  return text;
}

function decodeText(buffer, name) {
  let value;
  try { value = new TextDecoder('utf-8', {fatal:true}).decode(buffer); }
  catch { throw new Error('请使用 UTF-8 文本文件：' + name); }
  return checkText(value);
}

function imageMime(bytes) {
  if (bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a','hex')) &&
      bytes.toString('latin1', 12, 16) === 'IHDR') return 'image/png';
  if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 13 && ['GIF87a','GIF89a'].includes(bytes.toString('latin1', 0, 6))) return 'image/gif';
  if (bytes.length >= 20 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function checkImageDimensions(bytes) {
  let size;
  try { size = imageSize(bytes); }
  catch { throw new Error('无法读取图片尺寸，请重新导出图片。'); }
  if (!size.width || !size.height) throw new Error('图片尺寸无效。');
  if (size.width * size.height > 40_000_000) throw new Error('图片超过 4000 万像素，请缩小后重试。');
}

const isBinaryAttachment = value => value?.kind === 'image' || value?.kind === 'document';

function pdfOriginal(inputName, bytes) {
  const name = fileName(inputName);
  if (path.extname(name).toLowerCase() !== '.pdf' || !(bytes instanceof Uint8Array) ||
      bytes.length > maxFileBytes || !Buffer.from(bytes.subarray(0,5)).equals(Buffer.from('%PDF-'))) {
    throw new Error('请选择 8 MiB 以内的 PDF 原件。');
  }
  return {kind:'document', name, format:'pdf', mime:'application/pdf',
    dataUrl:'data:application/pdf;base64,'+Buffer.from(bytes).toString('base64')};
}

function validateAttachment(value) {
  if (value?.kind === 'text' && ['chat','folder','url'].includes(value.format)) {
    if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 255 ||
        /[\x00-\x1f]/.test(value.name)) throw new Error('引用名称无效。');
    const ref = {kind:'text', name:value.name, text:checkText(value.text), format:value.format};
    if (ref.format === 'chat' && value.sourceChatId !== undefined) {
      if (typeof value.sourceChatId !== 'string' || !value.sourceChatId || value.sourceChatId.length > 128)
        throw new Error('引用的聊天标识无效。');
      ref.sourceChatId = value.sourceChatId;
    }
    return ref;
  }
  const name = fileName(value?.name);
  const format = path.extname(name).slice(1).toLowerCase();
  if (value.kind === 'document') {
    const prefix = 'data:application/pdf;base64,';
    if (value.mime !== 'application/pdf' || typeof value.dataUrl !== 'string' ||
        !value.dataUrl.startsWith(prefix) || value.dataUrl.length > prefix.length + Math.ceil(maxFileBytes/3)*4) {
      throw new Error('PDF 原件格式或大小无效。');
    }
    const original = pdfOriginal(name,Buffer.from(value.dataUrl.slice(prefix.length),'base64'));
    if (original.dataUrl !== value.dataUrl) throw new Error('PDF 原件内容无效。');
    return original;
  }
  if (value.kind === 'image') {
    const mime = value.mime;
    const dataUrl = value.dataUrl;
    if (!Object.values(imageTypes).includes(mime) || typeof dataUrl !== 'string' ||
        !dataUrl.startsWith('data:' + mime + ';base64,')) throw new Error('图片格式无效。');
    const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1);
    if (encoded.length > Math.ceil(maxFileBytes / 3) * 4) throw new Error('图片超过 8 MiB。');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.length > maxFileBytes || imageMime(bytes) !== mime || bytes.toString('base64') !== encoded)
      throw new Error('图片数据无效，请重新添加。');
    checkImageDimensions(bytes);
    return {kind:'image', name, mime, dataUrl, format};
  }
  if (value.kind && value.kind !== 'text') throw new Error('材料类型无效。');
  return {kind:'text', name, text:checkText(value.text), format};
}

async function readBytes(filename, limit) {
  const file = await fs.open(filename, 'r');
  try {
    return await readHandle(file, limit);
  } finally { await file.close(); }
}

async function readHandle(file, limit) {
  const stats = await file.stat();
  if (!stats.isFile()) throw new Error('请选择普通文件。');
  if (stats.size > limit) throw new Error('附件超出大小限制。');
  // One extra byte detects growth between stat and read.
  const buffer = Buffer.alloc(stats.size + 1);
  let length = 0;
  while (length < buffer.length) {
    const {bytesRead} = await file.read(buffer, length, buffer.length - length);
    if (!bytesRead) break;
    length += bytesRead;
  }
  if (length > stats.size) throw new Error('文件在读取时发生了变化，请重试。');
  return buffer.subarray(0, length);
}

function extractDocument(format, bytes, preview = false) {
  return new Promise((resolve, reject) => {
    const data = Uint8Array.from(bytes);
    const worker = new Worker(path.join(__dirname, 'attachment-document.cjs'), {
      workerData:{format, data, preview}, transferList:[data.buffer], resourceLimits:{maxOldGenerationSizeMb:192},
    });
    const timeout = setTimeout(() => {
      reject(new Error('文档解析时间过长，请拆分文件后重试。'));
      worker.terminate();
    }, 30000);
    worker.once('message', result => {
      if (result.error) reject(new Error(result.error));
      else resolve(preview ? result : result.text);
    });
    worker.once('error', () => reject(new Error('文档解析失败，请拆分文件或另存后重试。')));
    worker.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error('文档解析提前结束，请重试。'));
    });
  });
}

async function importBytes(inputName, input) {
  const name = fileName(inputName);
  if (!(input instanceof Uint8Array)) throw new Error('缺少文件内容。');
  if (input.byteLength > maxFileBytes) throw new Error('单个文件最大为 8 MiB，请拆分文件后重试。');
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const format = path.extname(name).slice(1).toLowerCase();
  const mime = imageMime(bytes);
  if (mime || Object.hasOwn(imageTypes, format)) {
    if (!mime || (Object.hasOwn(imageTypes, format) && imageTypes[format] !== mime))
      throw new Error('图片内容与格式不符，请重新导出图片。');
    checkImageDimensions(bytes);
    return {kind:'image', name, mime, dataUrl:'data:' + mime + ';base64,' + bytes.toString('base64'), format};
  }
  if (['doc','xls','ppt'].includes(format))
    throw new Error('请将旧版 Office 文件另存为 DOCX、XLSX 或 PPTX 后重试。');
  const text = documentTypes.has(format) ? await extractDocument(format, bytes) : decodeText(bytes, name);
  return {kind:'text', name, text:checkText(text), format};
}

async function importFile(filename) {
  let bytes;
  try { bytes = await readBytes(filename, maxFileBytes); }
  catch (error) {
    if (error.code) throw new Error('无法读取文件，请检查文件位置和读取权限后重试。');
    if (error.message === '附件超出大小限制。') throw new Error('单个文件最大为 8 MiB，请拆分文件后重试。');
    throw error;
  }
  return importBytes(filename, bytes);
}

function isBinaryPreview(format) {
  return documentTypes.has(format) || Object.hasOwn(imageTypes,format);
}

// Only explicit viewer requests get rich documents. Keep attachment snapshots
// and conversation history on the existing import path.
async function previewBytes(inputName,bytes,{rich=true}={}) {
  const name = fileName(inputName);
  const format = path.extname(name).slice(1).toLowerCase();
  if (rich && documentTypes.has(format)) {
    const office = await require('./office-preview.cjs').officePreview(name,bytes);
    if (office) return {office,preview:{kind:'text',name,format,text:office.text || ''}};
  }
  return {preview:await importBytes(name,bytes)};
}

// Older callers expect only text and enforce one shared byte budget.
async function readTextFiles(paths) {
  if (paths.length > maxFiles) throw new Error('每次最多可添加 5 个文件。');
  let budget = maxTextBytes;
  const files = [];
  for (const filename of paths) {
    const name = fileName(filename);
    let bytes;
    try { bytes = await readBytes(filename, budget); }
    catch (error) {
      if (error.message === '附件超出大小限制。') throw new Error('附件合计超过 256 KiB。');
      throw error;
    }
    files.push({name, text:decodeText(bytes, name)});
    budget -= bytes.length;
  }
  return files;
}

module.exports = {importFile, importBytes, previewBytes, isBinaryPreview, pdfOriginal, isBinaryAttachment, validateAttachment, readTextFiles, readHandle,
  maxTextBytes, maxFileBytes, extractDocument, imageMime};

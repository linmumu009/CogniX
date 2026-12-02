'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const maxFiles = 5;
const maxBytes = 256 * 1024;

async function readTextFiles(paths) {
  if (paths.length > maxFiles) throw new Error('每次最多可添加 5 个文件。');
  let budget = maxBytes;
  const files = [];
  for (const filename of paths) {
    const file = await fs.open(filename, 'r');
    try {
      const stats = await file.stat();
      if (!stats.isFile()) throw new Error('请选择普通文本文件。');
      const tooLarge = () => new Error('附件合计超过 256 KiB。');
      if (stats.size > budget) throw tooLarge();
      const buffer = Buffer.alloc(budget + 1);
      let length = 0;
      while (length < buffer.length) {
        const {bytesRead} = await file.read(buffer, length, buffer.length - length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > budget) throw tooLarge();
      const content = buffer.subarray(0, length);
      const name = path.basename(filename);
      try {
        const text = new TextDecoder('utf-8', {fatal: true}).decode(content);
        if (text.includes('\0')) throw new Error();
        files.push({name, text});
      } catch {
        throw new Error('请使用 UTF-8 文本文件：' + name);
      }
      budget -= length;
    } finally {
      await file.close();
    }
  }
  return files;
}

module.exports = {readTextFiles};

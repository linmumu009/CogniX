'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

async function folderSnapshot(directory) {
  const name = path.basename(directory) || directory;
  const entries = [];
  let truncated = false;
  for await (const entry of await fs.opendir(directory)) {
    if (entries.length === 200) {truncated = true; break;}
    entries.push(entry.name + (entry.isDirectory() ? '/' : ''));
  }
  entries.sort((a,b) => a.localeCompare(b,'zh-CN'));
  const text = [name + ' · 一级目录清单', ...entries,
    ...(truncated ? ['…（仅列出前 200 项）'] : entries.length ? [] : ['（空文件夹）'])].join('\n');
  return {kind:'text', name:'目录 · ' + name, format:'folder', text};
}

module.exports = {folderSnapshot};

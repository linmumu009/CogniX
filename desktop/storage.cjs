'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

// Serialize writes so an earlier save cannot overwrite a newer conversation.
class JsonFile {
  constructor(filename) {
    this.filename = filename;
    this.pending = Promise.resolve();
  }

  async read() {
    await this.pending;
    try {
      return JSON.parse(await fs.readFile(this.filename, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  write(value) {
    const content = JSON.stringify(value);
    if (Buffer.byteLength(content) > 32 * 1024 * 1024) {
      throw new Error('本地会话已超出 32 MB，请删除不需要的会话后重试。');
    }
    const save = this.pending.then(async () => {
      await fs.mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 });
      const temp = this.filename + '.tmp';
      await fs.writeFile(temp, content, { encoding: 'utf8', mode: 0o600 });
      await fs.rename(temp, this.filename);
    });
    this.pending = save.catch(() => {});
    return save;
  }
}

module.exports = { JsonFile };

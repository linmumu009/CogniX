'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isBinaryAttachment} = require('./files.cjs');
const {attachmentOwners,chatAttachments} = require('./chat-attachments.cjs');

function jsonForDisk(value) {
  const content = JSON.stringify(value);
  if (Buffer.byteLength(content) > 32 * 1024 * 1024) {
    throw new Error('本地会话已超出 32 MB，请删除不需要的会话后重试。');
  }
  return content;
}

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
    return this.writeContent(jsonForDisk(value));
  }

  writeContent(content) {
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

const imageHashPattern = /^[a-f0-9]{64}$/;
const imageHash = bytes => createHash('sha256').update(bytes).digest('hex');

// Image files belong to the saved conversation tree, including inactive
// versions. Only retire a blob after its last reference is atomically removed.
class ConversationFile {
  constructor(filename,directory=filename+'.images',check=()=>{}) {
    this.index = new JsonFile(filename);
    this.directory = directory;
    this.check = check;
    this.pending = Promise.resolve();
    this.savedHashes = null;
    this.committedHashes = null;
  }

  enqueue(operation) {
    const task = this.pending.then(()=>{this.check();return operation();});
    this.pending = task.catch(() => {});
    return task;
  }

  async readIndex() {
    const state = await this.index.read();
    const hashes = new Set();
    for (const chat of Array.isArray(state?.chats) ? state.chats : []) {
      for (const file of chatAttachments(chat)) {
        if (isBinaryAttachment(file) && imageHashPattern.test(file.imageHash)) {
          hashes.add(file.imageHash);
          // A previously missing snapshot can be restored from the original.
          delete file.unavailable;
        }
      }
    }
    this.committedHashes = hashes;
    return state;
  }

  read() { return this.enqueue(() => this.readIndex()); }

  loadImage(attachment) {
    return this.enqueue(async () => {
      const hash = attachment?.imageHash;
      if (!this.committedHashes) await this.readIndex();
      if (!isBinaryAttachment(attachment) || !imageHashPattern.test(hash) || !this.committedHashes.has(hash)) {
        throw new Error('本机聊天中找不到这份附件，请重新导入原文件。');
      }
      const {validateAttachment, maxFileBytes} = require('./files.cjs');
      try {
        const filename = path.join(this.directory, hash);
        const stat = await fs.stat(filename);
        if (!stat.isFile() || stat.size > maxFileBytes) throw new Error();
        const bytes = await fs.readFile(filename);
        if (bytes.length !== stat.size || imageHash(bytes) !== hash) throw new Error();
        const image = validateAttachment({...attachment, dataUrl:'data:' + attachment.mime + ';base64,' + bytes.toString('base64')});
        return {...image,imageHash:hash};
      } catch {
        throw new Error(attachment.kind==='document' ? '无法读取本机 PDF 快照，请检查文件权限或重新导入原件。' :
          '无法读取本机图片快照，请检查文件权限或重新导入原图。');
      }
    });
  }

  write(state, importedImages = new Map()) {
    return this.enqueue(async () => {
      if (!this.committedHashes) await this.readIndex();
      const retained = new Set();
      const blobs = new Map();
      const newHashes = [];
      function store(file) {
        if (!isBinaryAttachment(file)) return file;
        if (!file.dataUrl && (file.unavailable || imageHashPattern.test(file.imageHash))) {
          if (imageHashPattern.test(file.imageHash)) retained.add(file.imageHash);
          return file;
        }
        const image = require('./files.cjs').validateAttachment(file);
        const bytes = Buffer.from(image.dataUrl.slice(image.dataUrl.indexOf(',') + 1), 'base64');
        const hash = imageHash(bytes);
        blobs.set(hash, bytes);
        retained.add(hash);
        newHashes.push(hash);
        const {dataUrl, ...metadata} = file;
        return {...metadata, imageHash:hash};
      }
      const chats = state.chats.map(chat => {
        const messages = chat.messages.map(message => {
          if (!attachmentOwners(message).length) return message;
          const copy = structuredClone(message);
          for (const item of attachmentOwners(copy)) item.attachments = item.attachments.map(store);
          return copy;
        });
        return {...chat, messages, ...(Array.isArray(chat.draftFiles) ? {draftFiles:chat.draftFiles.map(store)} : {})};
      });
      // An over-limit merged snapshot cannot publish new draft-image blobs.
      const content = jsonForDisk({...state,chats});
      for (const [hash,bytes] of importedImages) {
        if (retained.has(hash)) {
          if (imageHash(bytes) !== hash) throw new Error('备份附件校验失败。');
          blobs.set(hash,bytes);
        }
      }
      for (const hash of retained) {
        if (!this.committedHashes.has(hash) && !blobs.has(hash)) throw new Error('本机附件快照未保存，请重新添加原文件。');
      }
      if (blobs.size) {
        this.savedHashes = null;
        await fs.mkdir(this.directory, {recursive:true, mode:0o700});
      }
      for (const [hash, bytes] of blobs) {
        const target = path.join(this.directory, hash);
        // A fresh import also repairs a missing or corrupted same-size blob.
        const temp = target + '.tmp';
        await fs.writeFile(temp, bytes, {mode:0o600});
        await fs.rename(temp, target);
      }
      this.check();
      await this.index.writeContent(content);
      this.committedHashes = retained;
      if (this.savedHashes?.size === retained.size && [...retained].every(hash => this.savedHashes.has(hash))) {
        return newHashes;
      }
      let files;
      try { files = await fs.readdir(this.directory); }
      catch (error) { if (error.code !== 'ENOENT') throw error; files = []; }
      for (const name of files) {
        if (/^[a-f0-9]{64}(?:\.tmp)?$/.test(name) && !retained.has(name)) {
          await fs.unlink(path.join(this.directory,name));
        }
      }
      this.savedHashes = retained;
      return newHashes;
    });
  }
}

module.exports = { JsonFile, ConversationFile, jsonForDisk };

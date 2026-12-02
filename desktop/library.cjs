'use strict';

const {createHash, randomUUID} = require('node:crypto');
const {mkdirSync} = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {validateAttachment} = require('./files.cjs');

const columns = 'id, name, kind, format, folderId, favorite, trashed, createdAt';

function metadata(row) {
  return {...row, favorite:Boolean(row.favorite), trashed:Boolean(row.trashed)};
}

class LibraryStore {
  constructor(directory) {
    this.directory = directory;
    this.db = null;
  }

  database() {
    if (this.db) return this.db;
    mkdirSync(this.directory, {recursive:true, mode:0o700});
    const db = new DatabaseSync(path.join(this.directory, 'materials.sqlite'));
    try {
      db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS folders (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, nameKey TEXT NOT NULL UNIQUE
        );
        CREATE TABLE IF NOT EXISTS materials (
          id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
          kind TEXT NOT NULL, format TEXT NOT NULL,
          folderId TEXT REFERENCES folders(id) ON DELETE SET NULL,
          favorite INTEGER NOT NULL DEFAULT 0, trashed INTEGER NOT NULL DEFAULT 0,
          createdAt INTEGER NOT NULL, snapshot TEXT NOT NULL
        );
      `);
      this.db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  list() {
    const db = this.database();
    return {
      folders:db.prepare('SELECT id, name FROM folders ORDER BY nameKey').all().map(row => ({...row})),
      items:db.prepare(`SELECT ${columns} FROM materials ORDER BY createdAt DESC, rowid DESC`)
        .all().map(metadata),
    };
  }

  save(attachment) {
    const value = validateAttachment(attachment);
    // A stable serialization allows saving a historical snapshot or importing the
    // same file again without duplicating its payload.
    const snapshot = JSON.stringify(value, Object.keys(value).sort());
    const digest = createHash('sha256').update(snapshot).digest('hex');
    const row = this.database().prepare(`
      INSERT INTO materials (id, digest, name, kind, format, createdAt, snapshot)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(digest) DO UPDATE SET trashed = 0
      RETURNING ${columns}
    `).get(randomUUID(), digest, value.name, value.kind, value.format || '', Date.now(), snapshot);
    return metadata(row);
  }

  get(id) {
    if (typeof id !== 'string') throw new Error('无效的资料编号。');
    const row = this.database().prepare('SELECT snapshot FROM materials WHERE id = ? AND trashed = 0').get(id);
    if (!row) throw new Error('资料不存在或已移入回收站。');
    return JSON.parse(row.snapshot);
  }

  change(op) {
    if (!op || typeof op !== 'object') throw new Error('无效的资料库操作。');
    const db = this.database();
    if (op.type === 'createFolder') {
      const name = typeof op.name === 'string' ? op.name.trim().normalize('NFC') : '';
      if (!name || name.length > 80) throw new Error('文件夹名称应为 1–80 个字符。');
      const result = db.prepare('INSERT INTO folders (id, name, nameKey) VALUES (?, ?, ?) ON CONFLICT(nameKey) DO NOTHING')
        .run(randomUUID(), name, name.toLowerCase());
      if (!result.changes) throw new Error('已存在同名文件夹。');
    } else {
      if (typeof op.id !== 'string') throw new Error('无效的资料编号。');
      let result;
      switch (op.type) {
        case 'move':
          if (op.folderId !== null && (typeof op.folderId !== 'string' ||
              !db.prepare('SELECT 1 FROM folders WHERE id = ?').get(op.folderId))) {
            throw new Error('请选择已有文件夹。');
          }
          result = db.prepare('UPDATE materials SET folderId = ? WHERE id = ? AND trashed = 0').run(op.folderId, op.id);
          break;
        case 'favorite':
          if (typeof op.value !== 'boolean') throw new Error('无效的收藏状态。');
          result = db.prepare('UPDATE materials SET favorite = ? WHERE id = ? AND trashed = 0').run(Number(op.value), op.id);
          break;
        case 'trash':
          result = db.prepare('UPDATE materials SET trashed = 1 WHERE id = ? AND trashed = 0').run(op.id);
          break;
        case 'restore':
          result = db.prepare('UPDATE materials SET trashed = 0 WHERE id = ? AND trashed = 1').run(op.id);
          break;
        case 'purge':
          result = db.prepare('DELETE FROM materials WHERE id = ? AND trashed = 1').run(op.id);
          break;
        default:
          throw new Error('未知的资料库操作。');
      }
      if (!result.changes) throw new Error('资料已移动或不存在，请重新打开资料库。');
    }
    return this.list();
  }

  close() {
    this.db?.close();
    this.db = null;
  }
}

module.exports = {LibraryStore};

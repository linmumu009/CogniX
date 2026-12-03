'use strict';

const {randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const limits = {name:80, title:120, note:16000, page:262144};

function textField(value, label, maxLength) {
  if (typeof value !== 'string' || value.includes('\0') || value.length > maxLength) {
    throw new Error(label + '应为不超过 ' + maxLength + ' 个字符的文本。');
  }
  return value;
}

function titleField(value, label, maxLength) {
  const title = textField(value, label, maxLength).trim();
  if (!title || /[\x00-\x1f]/.test(title)) throw new Error('请输入有效的' + label + '。');
  return title;
}

function identifier(value) {
  if (typeof value !== 'string' || !value || value.length > 128 || value.includes('\0')) {
    throw new Error('项目、页面或来源编号无效。');
  }
  return value;
}

async function checkDirectory(directory) {
  if (await fs.realpath(directory) !== directory || !(await fs.stat(directory)).isDirectory()) {
    throw new Error('工作目录已更改，请重新选择。');
  }
  return directory;
}

async function makeLocalDirectory(directory) {
  try { await fs.mkdir(directory, {mode:0o700}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return checkDirectory(directory);
}

class ProjectStore {
  constructor(library, {approvedDirectories, readState}) {
    this.library = library;
    this.approvedDirectories = approvedDirectories;
    this.readState = readState;
  }

  database() {
    const db = this.library.database();
    if (this.db === db) return db;
    // Keep project links in the library database so a permanent material
    // deletion removes its links in the same transaction.
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, directory TEXT NOT NULL,
        instructions TEXT NOT NULL, memory TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_materials (
        projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        materialId TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
        PRIMARY KEY (projectId, materialId)
      );
      CREATE TABLE IF NOT EXISTS project_pages (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL, text TEXT NOT NULL, updatedAt INTEGER NOT NULL,
        chatId TEXT, messageId TEXT, chatTitle TEXT,
        UNIQUE (projectId, chatId, messageId)
      );
      CREATE TABLE IF NOT EXISTS personal_memory (
        id INTEGER PRIMARY KEY CHECK(id = 1), text TEXT NOT NULL
      );
    `);
    this.db = db;
    return db;
  }

  list() {
    const db = this.database();
    const projects = db.prepare('SELECT * FROM projects ORDER BY rowid').all()
      .map(project => ({...project, materialIds:[], pages:[]}));
    const byId = new Map(projects.map(project => [project.id, project]));
    for (const {projectId, materialId} of db.prepare('SELECT * FROM project_materials ORDER BY rowid').iterate()) {
      byId.get(projectId).materialIds.push(materialId);
    }
    for (const {projectId, chatId, messageId, chatTitle, ...page} of
      db.prepare('SELECT * FROM project_pages ORDER BY updatedAt DESC, rowid DESC').iterate()) {
      byId.get(projectId).pages.push({...page, source:chatId ? {chatId, messageId, chatTitle} : null});
    }
    const personalMemory = db.prepare('SELECT text FROM personal_memory WHERE id = 1').get()?.text || '';
    return {projects, personalMemory};
  }

  async runDirectory({projectId, cwd}, workspace) {
    if (projectId != null) {
      // Only IDs minted at project creation may become a directory component.
      if (typeof projectId !== 'string' ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(projectId) ||
          !this.database().prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) {
        throw new Error('项目不存在，请重新选择。');
      }
      if (!cwd) {
        const root = await makeLocalDirectory(path.join(path.dirname(workspace), 'project-workspaces'));
        return makeLocalDirectory(path.join(root, projectId));
      }
    }
    if (cwd && (projectId != null || cwd !== workspace) && !this.approvedDirectories.has(cwd)) {
      throw new Error('请通过文件夹选择器选择工作目录。');
    }
    return checkDirectory(cwd || workspace);
  }

  saveProject(db, op, current) {
    const fields = {...(current || {directory:'', instructions:'', memory:''}), ...op};
    const name = titleField(fields.name, '项目名称', limits.name);
    const instructions = textField(fields.instructions, '项目说明', limits.note);
    const memory = textField(fields.memory, '项目记忆', limits.note);
    const directory = fields.directory;
    if (directory !== '' && !this.approvedDirectories.has(directory)) {
      throw new Error('请通过文件夹选择器指定项目目录。');
    }
    if (current) {
      db.prepare('UPDATE projects SET name = ?, directory = ?, instructions = ?, memory = ? WHERE id = ?')
        .run(name, directory, instructions, memory, current.id);
    } else {
      db.prepare('INSERT INTO projects (id, name, directory, instructions, memory) VALUES (?, ?, ?, ?, ?)')
        .run(randomUUID(), name, directory, instructions, memory);
    }
  }

  async saveAnswer(db, projectId, op) {
    const chatId = identifier(op.chatId);
    const messageId = identifier(op.messageId);
    const state = await this.readState();
    const chat = state?.chats?.find(chat => chat.id === chatId && chat.projectId === projectId);
    const answer = chat?.messages?.find(message => message.id === messageId);
    if (answer?.role !== 'assistant' || answer.status !== 'done' || !answer.text?.trim()) {
      throw new Error('在该项目中找不到这条已完成的回答。');
    }
    const text = textField(answer.text, '回答正文', limits.page);
    const question = chat.messages.find(message => message.id === answer.parentId);
    const defaultTitle = (question?.text || chat.title || '回答').replace(/[\x00-\x1f\s]+/g, ' ').trim().slice(0, limits.title) || '回答';
    const title = titleField(op.title ?? defaultTitle, '页面标题', limits.title);
    // Retrying a save must preserve subsequent edits to the resulting page.
    db.prepare(`INSERT INTO project_pages (id, projectId, title, text, updatedAt, chatId, messageId, chatTitle)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(projectId, chatId, messageId) DO NOTHING`)
      .run(randomUUID(), projectId, title, text, Date.now(), chatId, messageId, chat.title || '新对话');
  }

  async change(op) {
    if (!op || typeof op !== 'object' || Array.isArray(op)) throw new Error('无效的项目操作。');
    const db = this.database();
    if (op.type === 'personalMemory') {
      const text = textField(op.text, '个人记忆', limits.note);
      db.prepare('INSERT INTO personal_memory (id, text) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET text = excluded.text')
        .run(text);
      return this.list();
    }
    if (op.type === 'create') {
      this.saveProject(db, op);
      return this.list();
    }

    const projectId = identifier(op.projectId);
    const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
    if (!project) throw new Error('项目不存在，请重新选择。');
    switch (op.type) {
      case 'update':
        this.saveProject(db, op, project);
        break;
      case 'linkMaterial': {
        const materialId = identifier(op.materialId);
        if (!db.prepare('SELECT 1 FROM materials WHERE id = ? AND trashed = 0').get(materialId)) {
          throw new Error('资料不存在或已移入回收站。');
        }
        db.prepare('INSERT INTO project_materials (projectId, materialId) VALUES (?, ?) ON CONFLICT DO NOTHING')
          .run(projectId, materialId);
        break;
      }
      case 'unlinkMaterial':
        db.prepare('DELETE FROM project_materials WHERE projectId = ? AND materialId = ?')
          .run(projectId, identifier(op.materialId));
        break;
      case 'savePage': {
        const title = titleField(op.title, '页面标题', limits.title);
        const text = textField(op.text, '页面正文', limits.page);
        if (op.pageId === undefined || op.pageId === null) {
          db.prepare('INSERT INTO project_pages (id, projectId, title, text, updatedAt) VALUES (?, ?, ?, ?, ?)')
            .run(randomUUID(), projectId, title, text, Date.now());
        } else {
          const updated = db.prepare('UPDATE project_pages SET title = ?, text = ?, updatedAt = ? WHERE id = ? AND projectId = ?')
            .run(title, text, Date.now(), identifier(op.pageId), projectId);
          if (!updated.changes) throw new Error('在该项目中找不到这个页面。');
        }
        break;
      }
      case 'removePage': {
        const removed = db.prepare('DELETE FROM project_pages WHERE id = ? AND projectId = ?')
          .run(identifier(op.pageId), projectId);
        if (!removed.changes) throw new Error('在该项目中找不到这个页面。');
        break;
      }
      case 'saveAnswer':
        await this.saveAnswer(db, projectId, op);
        break;
      default:
        throw new Error('未知的项目操作。');
    }
    return this.list();
  }
}

module.exports = {ProjectStore};

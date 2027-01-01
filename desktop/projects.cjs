'use strict';

const {createHash, randomUUID} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {reanchor, maxNotes, maxQuote, maxComment, historyLimit} = require('../renderer/page-edits.js');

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

function pageNotes(notes, text) {
  if (!Array.isArray(notes) || notes.length > maxNotes) throw new Error('每页最多保存 ' + maxNotes + ' 条批注。');
  return notes.map(note => {
    const quote = textField(note?.quote, '批注选区', maxQuote);
    const comment = textField(note?.comment, '批注内容', maxComment).trim();
    const start = note?.start;
    if (!quote || !comment || (start !== null && (!Number.isSafeInteger(start) || start < 0 ||
        text.slice(start, start + quote.length) !== quote))) throw new Error('批注内容或选区无效。');
    return {start, quote, comment};
  });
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
  constructor(library, {approvedDirectories, readState, threadWorkspaces}) {
    this.library = library;
    this.approvedDirectories = approvedDirectories;
    this.readState = readState;
    this.threadWorkspaces = threadWorkspaces;
  }

  database() {
    const db = this.library.database();
    if (this.db === db) return db;
    // Keep project links in the library database so a permanent material
    // deletion removes its links in the same transaction.
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, directory TEXT NOT NULL,
        instructions TEXT NOT NULL, memory TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS project_materials (
        projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        materialId TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
        PRIMARY KEY (projectId, materialId)
      );
      CREATE TABLE IF NOT EXISTS project_pages (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL, text TEXT NOT NULL, updatedAt INTEGER NOT NULL,
        version INTEGER NOT NULL DEFAULT 1, notes TEXT NOT NULL DEFAULT '[]',
        chatId TEXT, messageId TEXT, chatTitle TEXT,
        UNIQUE (projectId, chatId, messageId)
      );
      CREATE TABLE IF NOT EXISTS personal_memory (
        id INTEGER PRIMARY KEY CHECK(id = 1), text TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_page_history (
        pageId TEXT NOT NULL REFERENCES project_pages(id) ON DELETE CASCADE,
        version INTEGER NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL,
        notes TEXT NOT NULL, updatedAt INTEGER NOT NULL, PRIMARY KEY (pageId, version)
      );
    `);
    // Existing 0.3 pages become version one, including pages saved from answers.
    const fields = db.prepare('PRAGMA table_info(project_pages)').all().map(column => column.name);
    if (!fields.includes('version')) db.exec('ALTER TABLE project_pages ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    if (!fields.includes('notes')) db.exec("ALTER TABLE project_pages ADD COLUMN notes TEXT NOT NULL DEFAULT '[]'");
    if (!db.prepare('PRAGMA table_info(projects)').all().some(column => column.name === 'pinned')) {
      db.exec('ALTER TABLE projects ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
    }
    this.db = db;
    return db;
  }

  list() {
    const db = this.database();
    const projects = db.prepare('SELECT * FROM projects ORDER BY rowid').all()
      .map(project => ({...project, pinned:project.pinned === 1, materialIds:[], pages:[]}));
    const byId = new Map(projects.map(project => [project.id, project]));
    for (const {projectId, materialId} of db.prepare('SELECT * FROM project_materials ORDER BY rowid').iterate()) {
      byId.get(projectId).materialIds.push(materialId);
    }
    for (const {projectId, chatId, messageId, chatTitle, ...page} of
      db.prepare('SELECT * FROM project_pages ORDER BY updatedAt DESC, rowid DESC').iterate()) {
      byId.get(projectId).pages.push({...page, notes:JSON.parse(page.notes), source:chatId ? {chatId, messageId, chatTitle} : null});
    }
    const personalMemory = db.prepare('SELECT text FROM personal_memory WHERE id = 1').get()?.text || '';
    return {projects, personalMemory};
  }

  async boundDirectory(projectId) {
    const project = this.database().prepare('SELECT directory FROM projects WHERE id = ?').get(identifier(projectId));
    if (!project) throw new Error('项目不存在，请重新选择。');
    if (!project.directory) throw new Error('此项目尚未绑定工作目录。');
    if (!this.approvedDirectories.has(project.directory)) {
      throw new Error('请通过文件夹选择器指定项目目录。');
    }
    try {return await checkDirectory(project.directory);}
    catch {throw new Error('无法访问项目工作目录，请在项目设置中重新选择。');}
  }

  workingDirectory({id, projectId, cwd, sideChat}, workspace) {
    if (projectId != null) {
      // Only IDs minted at project creation may become a directory component.
      if (typeof projectId !== 'string' ||
          !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(projectId) ||
          !this.database().prepare('SELECT 1 FROM projects WHERE id = ?').get(projectId)) {
        throw new Error('项目不存在，请重新选择。');
      }
      if (!cwd) {
        return {directory:path.join(path.dirname(workspace),'project-workspaces',projectId), managed:true};
      }
    }
    if (cwd && (projectId != null || cwd !== workspace) && !this.approvedDirectories.has(cwd)) {
      throw new Error('请通过文件夹选择器选择工作目录。');
    }
    if (!cwd && sideChat) {
      const name = createHash('sha256').update(identifier(id)).digest('hex');
      return {directory:path.join(path.dirname(workspace),'side-chat-workspaces',name), managed:true};
    }
    return {directory:cwd || workspace, managed:false};
  }

  async runDirectory(context, workspace) {
    const {directory,managed} = this.workingDirectory(context,workspace);
    // The logical cwd still links a delegated chat to its project. Never
    // recreate a missing copy or run a restored thread in the original.
    if (context.threadWorkspace !== undefined) {
      if (!this.threadWorkspaces) throw new Error('此设备上没有可用的线程工作目录。');
      return this.threadWorkspaces.resolve(context,directory);
    }
    if (!managed) return checkDirectory(directory);
    await makeLocalDirectory(path.dirname(directory));
    return makeLocalDirectory(directory);
  }

  saveProject(db, op, current) {
    if (current && op.previous && Object.entries(op.previous).some(([key,value]) =>
      ['name','directory','instructions','memory'].includes(key) && current[key] !== value && current[key] !== op[key])) {
      throw new Error('该项目设置已在另一个窗口修改，请重新打开项目设置后保存。');
    }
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
    const chat = state?.chats?.find(chat => !chat.sealed && chat.id === chatId && chat.projectId === projectId);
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

  pageHistory({projectId, pageId, version}) {
    const db = this.database();
    if (!db.prepare('SELECT 1 FROM project_pages WHERE projectId = ? AND id = ?').get(identifier(projectId), identifier(pageId))) {
      throw new Error('在该项目中找不到这个页面。');
    }
    if (version === undefined) {
      return db.prepare('SELECT version, updatedAt, title FROM project_page_history WHERE pageId = ? ORDER BY version DESC').all(pageId);
    }
    if (!Number.isSafeInteger(version) || version < 1) throw new Error('页面版本无效。');
    const row = db.prepare('SELECT version, updatedAt, title, text, notes FROM project_page_history WHERE pageId = ? AND version = ?').get(pageId, version);
    if (!row) throw new Error('找不到这个页面版本。');
    return {...row, notes:JSON.parse(row.notes)};
  }

  savePage(db, projectId, op) {
    const title = titleField(op.title, '页面标题', limits.title);
    const text = textField(op.text, '页面正文', limits.page);
    if (op.pageId == null) {
      const notes = JSON.stringify(pageNotes(op.notes ?? [], text));
      db.prepare('INSERT INTO project_pages (id, projectId, title, text, notes, updatedAt) VALUES (?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), projectId, title, text, notes, Date.now());
      return;
    }
    const pageId = identifier(op.pageId);
    db.exec('BEGIN IMMEDIATE');
    try {
      const page = db.prepare('SELECT * FROM project_pages WHERE id = ? AND projectId = ?').get(pageId, projectId);
      if (!page) throw new Error('在该项目中找不到这个页面。');
      const notes = JSON.stringify(pageNotes(op.notes ?? reanchor(JSON.parse(page.notes), page.text, text), text));
      if (page.title !== title || page.text !== text || page.notes !== notes) {
        if (op.baseVersion !== undefined && op.baseVersion !== page.version) {
          throw new Error('页面已有较新版本。请先复制要保留的草稿，再重新打开页面。');
        }
        db.prepare('INSERT INTO project_page_history (pageId, version, title, text, notes, updatedAt) VALUES (?, ?, ?, ?, ?, ?)')
          .run(pageId, page.version, page.title, page.text, page.notes, page.updatedAt);
        db.prepare('UPDATE project_pages SET version = version + 1, title = ?, text = ?, notes = ?, updatedAt = ? WHERE id = ?')
          .run(title, text, notes, Date.now(), pageId);
        db.prepare('DELETE FROM project_page_history WHERE pageId = ? AND version <= ?').run(pageId, page.version - historyLimit);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async change(op) {
    if (!op || typeof op !== 'object' || Array.isArray(op)) throw new Error('无效的项目操作。');
    const db = this.database();
    if (op.type === 'clearMemory') {
      if (!Array.isArray(op.items) || !op.items.length) throw new Error('请选择要清除的记忆。');
      db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
      try {
        for (const item of op.items) {
          const previous = textField(item?.previous, '记忆', limits.note);
          const result = item.projectId === null
            ? db.prepare('DELETE FROM personal_memory WHERE id = 1 AND text = ?').run(previous)
            : db.prepare("UPDATE projects SET memory = '' WHERE id = ? AND memory = ?").run(identifier(item.projectId),previous);
          if (!previous || result.changes !== 1) throw new Error('记忆已变更，请重新查看后再清除。');
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return this.list();
    }
    if (op.type === 'personalMemory') {
      const text = textField(op.text, '个人记忆', limits.note);
      if (typeof op.previous === 'string') {
        const stored = db.prepare('SELECT text FROM personal_memory WHERE id = 1').get()?.text || '';
        if (stored !== op.previous && stored !== text) throw new Error('另一窗口已修改个人记忆，请重新打开编辑。');
      }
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
      case 'setPinned':
        if (typeof op.pinned !== 'boolean') throw new Error('项目置顶状态无效。');
        db.prepare('UPDATE projects SET pinned = ? WHERE id = ?').run(Number(op.pinned), projectId);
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
      case 'savePage':
        this.savePage(db, projectId, op);
        break;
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

module.exports = {ProjectStore,pageNotes};

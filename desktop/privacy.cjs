'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {JsonFile} = require('./storage.cjs');

class PrivacyData {
  constructor(stores,{flush,active,resetViews,clearRemote,changed}) {
    Object.assign(this,stores,{flush,active,resetViews,clearRemote,changed});
    this.file = new JsonFile(path.join(this.dataDirectory,'privacy.json'));
    this.intent = new JsonFile(path.join(this.dataDirectory,'clear-content.json'));
    this.prefs = {historyEnabled:true,memoryEnabled:true,internalThreads:true,externalAgentRequests:true,fileRewindEnabled:true};
    this.updating = Promise.resolve();
    this.previews = new Map();
    this.mutations = new Set();
    this.busy = false;
  }

  async init() {
    const prefs = await this.file.read();
    for (const key of Object.keys(this.prefs)) if (typeof prefs?.[key] === 'boolean') this.prefs[key]=prefs[key];
    if (!this.prefs.fileRewindEnabled) this.reviews?.rewind.clear();
    const pending = await this.intent.read();
    if (pending) await this.erase(pending.scope);
  }

  async info() {
    const snapshot = await this.shared.read();
    const db = this.projects.database();
    return {...this.prefs,storagePath:this.dataDirectory,counts:{
      chats:snapshot.chats.filter(c => c.messages?.length || c.draft || c.draftFiles?.length || c.title !== '新对话').length,
      projects:db.prepare('SELECT count(*) AS n FROM projects').get().n,
      materials:db.prepare('SELECT count(*) AS n FROM materials').get().n,
    }};
  }

  update(patch) {
    if (!patch || typeof patch !== 'object' || !Object.keys(patch).length ||
        Object.entries(patch).some(([k,v]) => !Object.hasOwn(this.prefs,k) || typeof v !== 'boolean'))
      throw new Error('隐私设置无效。');
    const result = this.updating.then(async () => {
      const next = {...this.prefs,...patch};
      if (!next.fileRewindEnabled && this.reviews?.rewind.writing) throw Error('正在撤销文件改动，请完成后重试。');
      if (this.prefs.historyEnabled && !next.historyEnabled) await this.flush();
      await this.file.write(next);
      this.prefs = next;
      if (!next.fileRewindEnabled) this.reviews?.rewind.clear();
      this.changed('preferences');
      return this.info();
    });
    this.updating = result.catch(() => {});
    return result;
  }

  mutate(operation) {
    if (this.busy || this.needsRecovery) throw new Error('正在处理本机数据，请完成恢复或清理后重试。');
    const task = Promise.resolve().then(operation);
    this.mutations.add(task);
    return task.finally(() => this.mutations.delete(task));
  }

  historyPatch(patch,owner) {
    if (this.prefs.historyEnabled || !patch) return patch;
    // An input event can cross IPC just after a different window turns off
    // history. Return the saved snapshot so that editor also goes read-only.
    const edits = patch.edits.filter(edit => !edit.create ||
      !(edit.create.draft || edit.create.draftFiles?.length || edit.create.messages?.length));
    for (const edit of edits) {
      const running = this.shared.leases.get(edit.id)?.owner === owner;
      if (edit.change) {
        if (!running || edit.change.set.draft) delete edit.change.set.draft;
        if (!running || edit.change.set.draftFiles?.length) delete edit.change.set.draftFiles;
        if (!running) edit.change.unset = edit.change.unset.filter(k => k !== 'draft' && k !== 'draftFiles');
      }
      if (!running && edit.messages?.length) {
        const newIds = new Set(edit.messages.filter(m => m.create).map(m => m.id));
        if (edit.change && newIds.has(edit.change.set.headId)) delete edit.change.set.headId;
        edit.messages = edit.messages.filter(m => !m.create);
      }
    }
    return {...patch,edits};
  }

  async exclusive(operation,{idle = true,restore = false,purpose} = {}) {
    if (this.operation) throw new Error('另一项数据操作尚未完成。');
    const task = (async () => {
      if (!this.needsRecovery) await this.flush(purpose);
      this.busy = true;
      const busyMessage = '请先结束正在运行的对话、媒体操作或终端，再更改本机数据。';
      if (idle && this.active()) throw new Error(busyMessage);
      await Promise.allSettled([...this.mutations]);
      if (idle && this.active()) throw new Error(busyMessage);
      if (!restore && this.backup.hasPending()) await this.backup.recover();
      if (this.vault?.hasPending()) {
        await this.vault.recover();
        this.changed('vault-recovered');
      }
      const pending = await this.intent.read();
      if (pending) await this.erase(pending.scope);
      this.needsRecovery = false;
      try {return await operation();}
      catch (error) {
        this.needsRecovery = this.backup.hasPending() || !!this.vault?.hasPending() || !!await this.intent.read();
        if (this.vault?.hasPending()) this.changed('vault-recovered');
        throw error;
      }
    })();
    this.operation = task;
    try {return await task;} finally {this.busy = false;this.operation = null;}
  }

  forget(owner) { this.previews.delete(owner); }
  async preview(owner,filename) {
    this.forget(owner);
    const details = await this.backup.inspectFile(filename);
    const token = randomUUID();
    this.previews.set(owner,{filename,token,digest:details.digest});
    return {...details,token};
  }
  restore(owner,{token,conflicts} = {}) {
    const input = this.previews.get(owner);
    if (!input || token !== input.token || !['skip','copy'].includes(conflicts)) throw new Error('请重新选择并预览备份。');
    return this.exclusive(async () => {
      const result = await this.backup.restoreFile(input.filename,{digest:input.digest,conflicts});
      this.previews.clear();
      this.changed('restored');
      return result;
    },{restore:true});
  }

  clear(scope) {
    if (!['history','all-content'].includes(scope)) throw new Error('清理范围无效。');
    return this.exclusive(async () => {
      // A crash between the SQLite and JSON writes resumes the confirmed
      // operation at startup, before a window can modify the old content.
      await this.intent.write({scope});
      await this.erase(scope);
      this.previews.clear();
      this.changed('cleared');
      return {cleared:true};
    });
  }

  async erase(scope) {
    if (!['history','all-content'].includes(scope)) throw new Error('无法读取待完成的清理操作。');
    const all = scope === 'all-content';
    const db = this.projects.database();
    const existing = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    const tables = ['turn_file_comments','turn_file_sites','turn_files','workspace_rewinds','workspace_review_notes','workspace_reviews','chat_vault'];
    if (all) tables.push('project_page_history','project_pages','whiteboards','project_materials','backup_project_origins',
      'projects','personal_memory','materials','folders');
    db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
    try {
      for (const name of tables) if (existing.has(name)) db.exec('DELETE FROM '+name);
      db.exec('COMMIT');
    } catch (error) {db.exec('ROLLBACK');throw error;}
    await this.schedules?.clear(scope);
    await this.clearRemote?.(scope);
    if (all) {
      await this.browser?.clear();
      if (this.presets) await this.presets.edit(rows => {rows.length = 0;});
      const host = this.terminals;
      await (host.ready ||= host.load().catch(error => {host.ready=null;throw error;}));
      await host.editCommands(() => ({commands:[]}));
      await host.file.write({sessions:[]});
      host.sessions.clear();
    }
    await this.shared.enqueue(async () => {
      const current = this.shared.current;
      const next = {...current,chats:[],selected:null};
      delete next.historySnapshots;
      // Mark before writing so a retry after a partially completed file
      // operation cannot let another window resurrect a deleted chat.
      for (const c of current.chats) this.shared.deleted.add(c.id);
      await this.shared.file.write(next);
      this.shared.current = next;
    });
    await this.resetViews();
    await fs.unlink(this.intent.filename).catch(e => {if (e.code !== 'ENOENT') throw e;});
  }
}
module.exports = {PrivacyData};

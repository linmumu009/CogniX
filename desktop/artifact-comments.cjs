'use strict';

const initialized = new WeakSet();
const commentId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function ensureComments(db) {
  if (!initialized.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS turn_file_comments (
      artifactId TEXT NOT NULL REFERENCES turn_files(id) ON DELETE CASCADE,
      id TEXT NOT NULL, text TEXT NOT NULL, createdAt INTEGER NOT NULL,
      PRIMARY KEY (artifactId, id)
    )`);
    initialized.add(db);
  }
}

function artifactComments(store, artifactId, action) {
  // A file can disappear after registration. Its record still owns its comments.
  store.lookup(artifactId);
  const db = store.database();
  ensureComments(db);
  if (action !== undefined) {
    if (typeof action?.id !== 'string' || !commentId.test(action.id)) throw new Error('评论编号无效。');
    if (action.type === 'add') {
      const value = typeof action.text === 'string' ? action.text.trim() : '';
      if (!value || value.length > 2000 || value.includes('\0')) throw new Error('请输入 1–2000 个字符的评论。');
      const existing = db.prepare('SELECT text FROM turn_file_comments WHERE artifactId = ? AND id = ?').get(artifactId, action.id);
      if (existing && existing.text !== value) throw new Error('这条评论已保存，请重新添加。');
      if (!existing) {
        const added = db.prepare(`INSERT INTO turn_file_comments (artifactId, id, text, createdAt)
          SELECT ?, ?, ?, ? WHERE (SELECT count(*) FROM turn_file_comments WHERE artifactId = ?) < 200`)
          .run(artifactId, action.id, value, Date.now(), artifactId);
        if (!added.changes) throw new Error('此成果的本机评论已达到 200 条。');
      }
    } else if (action.type === 'remove') {
      db.prepare('DELETE FROM turn_file_comments WHERE artifactId = ? AND id = ?').run(artifactId, action.id);
    } else throw new Error('未知的评论操作。');
  }
  return db.prepare('SELECT id, text, createdAt FROM turn_file_comments WHERE artifactId = ? ORDER BY createdAt, rowid')
    .all(artifactId);
}

module.exports = {artifactComments,ensureComments};

'use strict';

const colors = new Set(['ink','teal','coral']);
const coord = value => Number.isInteger(value) && value >= 0 && value <= 1000;

function validateMarks(marks) {
  if (!Array.isArray(marks) || marks.length > 400) throw new Error('白板最多可保存 400 项。');
  let pointCount = 0;
  return marks.map(mark => {
    if (!mark || !colors.has(mark.color)) throw new Error('白板颜色无效。');
    if (mark.type === 'note' && coord(mark.x) && coord(mark.y) &&
        typeof mark.text === 'string' && mark.text.trim() && mark.text.length <= 120) {
      return {type:'note', color:mark.color, x:mark.x, y:mark.y, text:mark.text};
    }
    if (mark.type !== 'stroke' || !Array.isArray(mark.points) || !mark.points.length ||
        (pointCount += mark.points.length) > 40000 ||
        !mark.points.every(p => Array.isArray(p) && p.length === 2 && p.every(coord))) {
      throw new Error('白板笔迹无效或超过 40,000 个点。');
    }
    return {type:'stroke', color:mark.color, points:mark.points};
  });
}

function whiteboard(projects, id, update) {
  const db = projects.database();
  if (typeof id !== 'string' || !db.prepare('SELECT 1 FROM projects WHERE id = ?').get(id)) {
    throw new Error('找不到对应的项目。');
  }
  db.exec('CREATE TABLE IF NOT EXISTS whiteboards (projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, revision INTEGER NOT NULL, marks TEXT NOT NULL)');
  const current = db.prepare('SELECT revision, marks FROM whiteboards WHERE projectId = ?').get(id);
  const revision = current?.revision || 0;
  if (update === undefined) return {revision, marks:current ? JSON.parse(current.marks) : []};
  if (update?.revision !== revision) throw new Error('白板已在别处更新，请重新打开。');
  const marks = validateMarks(update.marks);
  db.prepare('INSERT INTO whiteboards VALUES (?, ?, ?) ON CONFLICT(projectId) DO UPDATE SET revision=excluded.revision, marks=excluded.marks')
    .run(id, revision+1, JSON.stringify(marks));
  return {revision:revision+1};
}

module.exports = {whiteboard,validateMarks};

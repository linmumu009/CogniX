'use strict';

const path=require('node:path');
const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const {randomUUID}=require('node:crypto');
const {identity}=require('./artifacts.cjs');
const {readHandle}=require('./files.cjs');
const {location,hash,capture,same,MAX_FILE}=require('./workspace-checkpoints.cjs');

// Work in a private directory on the same volume. Never rename over the
// original path: a writer may have created a new file since our last check.
async function held(filename) {
  const stats=await fs.lstat(filename,{bigint:true});
  if (!stats.isFile() || path.relative(filename,await fs.realpath(filename))) throw Error('unsafe');
  const h=await fs.open(filename,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const bytes=await readHandle(h,MAX_FILE);
    const end=await h.stat({bigint:true});
    if (identity(stats)!==identity(end) || stats.mtimeNs!==end.mtimeNs || end.size!==BigInt(bytes.length))
      throw Error('changed');
    return {id:identity(stats),digest:hash(bytes)};
  } finally {await h.close();}
}
async function validateFolder(cwd,row) {
  if (await location(cwd,row.item.path)!==row.item.post.folder ||
      identity(await fs.lstat(row.dir,{bigint:true}))!==row.dirId ||
      path.relative(row.dir,await fs.realpath(row.dir))) throw Error('changed');
}
function matches(actual,expected) {
  return actual.id===expected.id && actual.digest===expected.digest;
}
async function prepare(cwd,row) {
  const {dir,staged,item}=row;
  if (await location(cwd,item.path)!==item.post.folder) throw Error('changed');
  await fs.mkdir(dir,{mode:0o700});
  row.dirId=identity(await fs.lstat(dir,{bigint:true}));
  await validateFolder(cwd,row);
  const handle=await fs.open(staged,'wx',0o600);
  try {
    if (item.action!=='remove') {
      const bytes=Buffer.from(item.data,'base64');
      if (bytes.length>MAX_FILE || hash(bytes)!==item.digest) throw Error('damaged');
      await handle.writeFile(bytes);
      await handle.chmod(item.mode);
      await handle.sync();
    }
    row.prepared={id:identity(await handle.stat({bigint:true})),digest:item.digest || hash('')};
  } finally {await handle.close();}
  // Prove that exclusive links work before moving any user file. FAT and
  // unsupported shares fail closed, including for a new-file-only rewind.
  const test=path.join(dir,'probe');
  await fs.link(staged,test);
  await fs.unlink(test);
  if (!matches(await held(staged),row.prepared)) throw Error('damaged');
}
async function replace(cwd,row) {
  const {item,target,backup,staged}=row;
  await validateFolder(cwd,row);
  if (!same(item.post,await capture(cwd,item.path))) throw Error('changed');
  if (!item.post.absent) {
    await fs.rename(target,backup);
    row.moved=true;
    if (!matches(await held(backup),item.post)) throw Error('changed');
  }
  if (item.action!=='remove') {
    await validateFolder(cwd,row);
    await fs.link(staged,target);
    row.installed=true;
  }
}
async function verify(cwd,row) {
  await validateFolder(cwd,row);
  if (row.moved && !matches(await held(row.backup),row.item.post)) throw Error('changed');
  if (row.installed) {
    if (!matches(await held(row.target),row.prepared)) throw Error('changed');
  } else if (!(await capture(cwd,row.item.path)).absent) throw Error('changed');
}
async function compensate(cwd,row) {
  if (!row.moved && !row.installed) return;
  await validateFolder(cwd,row);
  if (row.installed) {
    // Only remove our own exact staged bytes. A replacement or even an
    // in-place edit belongs to its writer. Keep both versions for inspection.
    if (!matches(await held(row.target),row.prepared)) throw Error('changed');
    const moved=path.join(row.dir,'rolled-back');
    await fs.rename(row.target,moved);
    if (!matches(await held(moved),row.prepared)) {
      await fs.link(moved,row.target);
      throw Error('changed');
    }
    row.rolledBack=moved;
  }
  if (row.moved) {
    await fs.link(row.backup,row.target);
    row.restored=true;
  }
}
async function cleanup(cwd,row) {
  if (!row.dirId) return;
  await validateFolder(cwd,row);
  for (const name of [row.rolledBack,row.staged]) {
    if (!name || !row.prepared) continue;
    if (!matches(await held(name),row.prepared)) throw Error('changed');
    await fs.unlink(name);
  }
  if (row.moved) {
    const data=await held(row.backup);
    if (row.restored ? !matches(await held(row.target),data) : !matches(data,row.item.post))
      throw Error('changed');
    await fs.unlink(row.backup);
  }
  await fs.rmdir(row.dir);
}

// persist() records only generated recovery folder names. A crash leaves
// "applying" in the local DB and makes a second automatic attempt impossible.
async function writeAll(cwd,items,{persist,recheck,guard}) {
  const rows=items.map(item=>{
    const target=path.join(cwd,item.path);
    const dir=path.join(path.dirname(target),'.cognix-undo-'+randomUUID());
    return {item,target,dir,backup:path.join(dir,'after'),staged:path.join(dir,'before')};
  });
  const folders=rows.map(r=>path.relative(cwd,r.dir));
  persist('applying',folders);
  let committed=false,incomplete=false;
  try {
    for (const row of rows) await prepare(cwd,row);
    await recheck();
    for (const row of rows) {
      guard();
      await replace(cwd,row);
    }
    for (const row of rows) await verify(cwd,row);
    guard();
    persist('applied',folders);
    committed=true;
  } catch {
    for (const row of [...rows].reverse()) {
      try {await compensate(cwd,row);} catch {incomplete=true;}
    }
  }
  const leftover=[];
  for (const row of rows) {
    try {
      if (incomplete && (row.moved || row.installed)) throw Error('keep');
      await cleanup(cwd,row);
    } catch {leftover.push(path.relative(cwd,row.dir));}
  }
  const state=committed ? 'applied' : incomplete ? 'recovery' : 'rolledBack';
  // Permit a fresh inspection after a preflight failure only if no
  // originals were ever moved and no staging data needs reconciliation.
  const untouched=!committed && !leftover.length && rows.every(r=>!r.moved && !r.installed);
  try {persist(untouched ? 'ready' : state,leftover);} catch {return {state,folders:leftover,uncertain:true};}
  return {state,folders:leftover};
}
module.exports={writeAll};

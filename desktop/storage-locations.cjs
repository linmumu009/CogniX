'use strict';

const fs = require('node:fs/promises');
const {constants,createReadStream,lstatSync,readFileSync,realpathSync} = require('node:fs');
const path = require('node:path');
const {createHash,randomUUID} = require('node:crypto');
const {JsonFile} = require('./storage.cjs');
const {cachedPackage} = require('./client-updates.cjs');

const categories = ['chats','attachments','library','cache'];
const keys = ['root',...categories];
const marker = '.cognix-storage';
const unsafe = '存储位置包含链接、无效目录或无法确认的文件，请检查文件夹。';
const changed = '迁移期间数据或目标目录发生变化，已保留原位置。';
const offline = '找不到原存储位置或目录标记。请重新连接原磁盘并检查目录。';
const conflict = '目标位置已有同类数据，无法覆盖。请选择其他空文件夹。';

function contains(parent,file) {
  const relative = path.relative(parent,file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..'+path.sep);
}
function overlaps(a,b) {return contains(a,b) || contains(b,a);}
function stat(file) {
  try {return lstatSync(file);}
  catch (error) {if (error.code !== 'ENOENT') throw error;}
}
function plainFolder(folder) {
  if (!stat(folder)?.isDirectory() || path.relative(folder,realpathSync.native(folder))) throw new Error(unsafe);
}
function verify(location) {
  if (!location) return;
  const {path:folder,id} = location;
  try {
    plainFolder(folder);
    const file=path.join(folder,marker),entry=stat(file);
    if (entry?.isFile() && entry.size===36 && readFileSync(file,'utf8')===id) return;
  } catch { /* A detached drive can return with the same mount point. */ }
  throw new Error(offline+'\n'+folder);
}
function validateMap(map) {
  if (!map || typeof map!=='object' || Array.isArray(map)) throw new Error(unsafe);
  const folders=[];
  for (const [key,location] of Object.entries(map)) {
    if (!keys.includes(key) || typeof location?.path!=='string' || !path.isAbsolute(location.path) ||
        typeof location.id!=='string' || !/^[\da-f-]{36}$/.test(location.id)) throw new Error(unsafe);
    if (folders.some(folder=>overlaps(folder,location.path))) throw new Error(unsafe);
    folders.push(location.path);
  }
}
function nextMap(current,{key,target}) {
  if (!keys.includes(key)) throw new Error(unsafe);
  const result = {...current};
  if (target===null) delete result[key];
  else result[key]=target;
  validateMap(result);
  return result;
}
function base(data,map,key) {return (map[key] || map.root)?.path || data;}
function pathsFor(data,map) {
  const cache = map.cache || map.root;
  const temp = cache ? path.join(cache.path,'cache') : data;
  return {
    chats:path.join(base(data,map,'chats'),'conversations.json'),
    attachments:path.join(base(data,map,'attachments'),'conversations.json.images'),
    library:path.join(base(data,map,'library'),'library'),
    packages:cache ? path.join(temp,'packages') : path.join(data,'client-updates','packages'),
    turnImages:path.join(temp,'turn-images'),temporary:path.join(temp,'temporary-runs'),
  };
}

// Only these files are owned by the stores. Never traverse a workspace,
// arbitrary user content or the rest of an Electron profile during a move.
const patterns = {
  attachments:/^[a-f0-9]{64}$/,
  library:/^materials\.sqlite(?:-(?:wal|shm|journal))?$/,
  packages:{test:cachedPackage},
};
async function inventory(paths,ids) {
  const files=[];
  for (const id of ids) {
    const key=id==='cache'?'packages':id;
    const root=paths[key], entry=stat(root);
    if (!entry) continue;
    if (key!=='chats' && !entry.isDirectory()) throw new Error(unsafe);
    const names=key==='chats'?['']:(await fs.readdir(root)).filter(name=>patterns[key].test(name)).sort();
    for (const name of names) {
      const source=path.join(root,name), info=await fs.lstat(source);
      if (!info.isFile() || info.nlink!==1) throw new Error(unsafe);
      files.push({key,name,source,size:info.size,mtime:info.mtimeMs,ino:info.ino});
    }
  }
  return files;
}

async function hash(file) {
  const result=createHash('sha256');
  for await (const chunk of createReadStream(file)) result.update(chunk);
  return result.digest('hex');
}
async function space(folder) {
  const disk=await fs.statfs(folder,{bigint:true});
  return Number(disk.bavail*disk.bsize);
}
async function workingBytes(folder,pattern) {
  const entry=stat(folder);
  if (!entry) return 0;
  if (!entry.isDirectory()) throw new Error(unsafe);
  let bytes=0;
  async function walk(dir,filter) {
    for (const name of await fs.readdir(dir)) {
      if (filter && !filter.test(name)) continue;
      const file=path.join(dir,name), info=stat(file);
      if (info?.isFile()) bytes+=info.size;
      else if (info?.isDirectory()) await walk(file);
    }
  }
  await walk(folder,pattern);
  return bytes;
}

class StorageLocations {
  constructor(data,{appDirectory,agentDirectory}={}) {
    this.data=data;
    this.appDirectory=appDirectory;
    this.agentDirectory=agentDirectory;
    this.file=new JsonFile(path.join(data,'storage-locations.json'));
    this.map={};
    this.warning='';
  }

  get paths() {return pathsFor(this.data,this.map);}
  get folders() {return Object.values(this.map).map(location=>location.path);}
  directory(key) {
    if (!keys.includes(key)) throw new Error(unsafe);
    const paths=this.paths;
    if (key==='root' || key==='chats') return base(this.data,this.map,key);
    if (key==='cache') return this.map.cache || this.map.root ? path.dirname(paths.packages) : paths.packages;
    return paths[key];
  }

  // Recheck before writes too. Never create a fresh database on a disconnected
  // volume, or recreate an absent custom mount point as a local directory.
  check(key,map=this.map) {
    verify(map[key] || map.root);
    if (key==='root') return;
    const paths=pathsFor(this.data,map);
    const directories=key==='cache' ? [path.dirname(paths.packages),paths.packages,paths.turnImages,paths.temporary] :
      key==='chats' ? [] : [paths[key]];
    for (const folder of directories) {
      const entry=stat(folder);
      if (entry && !entry.isDirectory()) throw new Error(unsafe);
    }
    const files=key==='chats' ? [paths.chats,paths.chats+'.tmp'] :
      key==='library' ? ['','-wal','-shm','-journal'].map(s=>path.join(paths.library,'materials.sqlite'+s)) : [];
    for (const file of files) {
      const entry=stat(file);
      if (entry && (!entry.isFile() || entry.nlink!==1)) throw new Error(unsafe);
    }
  }

  async open(key,shell) {
    const dir=this.directory(key);
    this.check(key);
    await fs.mkdir(dir,{recursive:true,mode:0o700});
    const error=await shell.openPath(dir);
    if (error) throw new Error(error);
  }

  async info(cache) {
    const result=await Promise.all(categories.map(async id=>{
      const row={id,path:this.directory(id),custom:!!this.map[id]};
      try {
        this.check(id);
        const files=await inventory(this.paths,[id]);
        let bytes=files.reduce((n,file)=>n+file.size,0);
        if (id==='cache') {
          bytes+=await workingBytes(this.paths.turnImages,/^run-[a-zA-Z0-9]{6}$/);
          bytes+=await workingBytes(this.paths.temporary,/^turn-[a-zA-Z0-9]{6}$/);
          bytes+=cache.webBytes || 0;
        }
        return {...row,bytes,free:await space(base(this.data,this.map,id))};
      } catch (error) {return {...row,bytes:null,free:null,error:error.message};}
    }));
    const root={path:this.directory('root'),custom:!!this.map.root,
      free:await space(this.directory('root')).catch(()=>null),
      bytes:result.some(row=>row.bytes===null)?null:result.reduce((n,row)=>n+row.bytes,0)};
    return {root,categories:result,cache,warning:this.warning};
  }

  async checkOverlap(target,folders=this.folders) {
    const exclude=[this.data,this.appDirectory,this.agentDirectory?.(),...folders].filter(Boolean);
    for (const other of exclude) {
      if (overlaps(target,await fs.realpath(other).catch(()=>other)))
        throw new Error('存储位置不能与应用、用户档案、CLI 或已选目录重叠。');
    }
  }

  async validateTarget(folder) {
    if (typeof folder!=='string' || !path.isAbsolute(folder) || path.parse(folder).root===folder ||
        (process.platform==='win32' && folder.startsWith('\\\\')) || !stat(folder)?.isDirectory())
      throw new Error('请选择本机可写的空文件夹。');
    const target=await fs.realpath(folder);
    await this.checkOverlap(target);
    if ((await fs.readdir(target)).some(name=>name!=='.DS_Store'))
      throw new Error('目标目录已有文件，请选择空文件夹。');
    return target;
  }

  async plan(key,folder) {
    if (!keys.includes(key) || folder===null && !this.map[key]) throw new Error('无法更改此存储位置。');
    for (const id of keys) this.check(id);
    const target=folder===null ? null : {path:await this.validateTarget(folder),id:randomUUID()};
    const pending={key,target}, next=nextMap(this.map,pending);
    const ids=categories.filter(id=>base(this.data,this.map,id)!==base(this.data,next,id));
    const files=await inventory(this.paths,ids);
    const bytes=files.reduce((n,file)=>n+file.size,0);
    const destination=base(this.data,next,key);
    if (bytes>await space(destination)) throw new Error('目标磁盘可用空间不足，已保留原位置。');
    return {pending,ids,bytes,destination};
  }

  // Persist intent only after all windows have saved. The next process holds
  // the single-instance lock and runs migrate() before opening SQLite or JSON.
  async queue({pending}) {
    const {target}=pending;
    nextMap(this.map,pending);
    if (target) {
      if (await this.validateTarget(target.path)!==target.path) throw new Error(changed);
      await fs.writeFile(path.join(target.path,marker),target.id,{flag:'wx',mode:0o600});
    }
    try {await this.file.write({version:1,active:this.map,pending});}
    catch (error) {
      if (target) await this.unmark(target).catch(()=>{});
      throw error;
    }
  }

  async unmark(location) {
    verify(location);
    await fs.unlink(path.join(location.path,marker));
  }

  async cancel({pending}) {
    await this.file.write({version:1,active:this.map});
    if (pending.target) await this.unmark(pending.target);
  }

  async load() {
    const config=stat(this.file.filename);
    const temp=stat(this.file.filename+'.tmp');
    if ([config,temp].some(file=>file && (!file.isFile() || file.nlink!==1))) throw new Error(unsafe);
    const saved=await this.file.read();
    if (config && !saved) throw new Error(unsafe);
    if (saved!==null) {
      if (saved.version!==1) throw new Error(unsafe);
      validateMap(saved.active);
      this.map=saved.active;
      for (const folder of this.folders) await this.checkOverlap(folder,[]);
    }
    for (const key of keys) this.check(key);
    if (saved?.pending) {
      if (saved.pending.target) await this.checkOverlap(saved.pending.target.path);
      await this.migrate(saved.pending);
      for (const key of keys) this.check(key);
    }
    if (this.map.cache || this.map.root)
      await fs.mkdir(this.directory('cache'),{recursive:true,mode:0o700});
    return this;
  }

  async migrate(pending) {
    const previous=this.map, next=nextMap(previous,pending);
    const from=this.paths, to=pathsFor(this.data,next);
    const ids=categories.filter(id=>base(this.data,previous,id)!==base(this.data,next,id));
    const created=[],copies=[],newFolders=new Set();
    async function ensureDirectory(dir) {
      if (stat(dir)) return;
      if (await fs.mkdir(dir,{recursive:true,mode:0o700})) newFolders.add(dir);
    }
    try {
      if (pending.target) verify(pending.target);
      for (const id of ids) this.check(id,next);
      const files=await inventory(from,ids);
      const existing=await inventory(to,ids);
      if (existing.length && !pending.started) throw new Error(conflict);
      const names=new Set(files.map(f=>path.join(to[f.key],f.name)));
      if (existing.some(entry=>!names.has(entry.source))) throw new Error(conflict);
      const destination=base(this.data,next,pending.key);
      if (files.reduce((n,file)=>n+file.size,0)>await space(destination)+existing.reduce((n,f)=>n+f.size,0))
        throw new Error('目标磁盘的可用空间不足。');
      await this.file.write({version:1,active:previous,pending:{...pending,started:true}});
      if (ids.includes('cache') && (next.cache || next.root))
        await ensureDirectory(path.dirname(to.packages));
      for (const file of files) {
        const dest=path.join(to[file.key],file.name);
        const hashBefore=await hash(file.source);
        this.check(file.key==='packages'?'cache':file.key,next);
        const already=stat(dest);
        if (already) {
          // A power loss may have interrupted this exact copy. Only reuse
          // complete, identical files in a transaction already started by us.
          if (!pending.started || !already.isFile() || already.nlink!==1) throw new Error(conflict);
        } else {
          await ensureDirectory(path.dirname(dest));
          await fs.copyFile(file.source,dest,constants.COPYFILE_EXCL);
          const info=await fs.lstat(dest);
          if (!info.isFile() || info.nlink!==1) throw new Error(changed);
          const copy={dest,ino:info.ino,mtime:info.mtimeMs,size:info.size};
          created.push(copy);
          await fs.chmod(dest,0o600);
          // Copying a download between volumes must not reset its expiry.
          if (file.key==='packages' && cachedPackage(file.name).partial) {
            await fs.utimes(dest,info.atime,file.mtime/1000);
            copy.mtime=(await fs.lstat(dest)).mtimeMs;
          }
        }
        if (await hash(dest)!==hashBefore) throw new Error('迁移文件校验失败。');
        copies.push({source:file.source,dest,hashBefore});
      }
      for (const id of ids) {this.check(id,next); this.check(id,previous);}
      const targets=await inventory(to,ids);
      if (targets.length!==copies.length || targets.some(file=>!names.has(file.source))) throw new Error(changed);
      for (const {dest,hashBefore} of copies) {
        if (await hash(dest)!==hashBefore) throw new Error(changed);
      }
      if (JSON.stringify(files)!==JSON.stringify(await inventory(from,ids))) throw new Error(changed);
      if (pending.target) verify(pending.target);
      await this.file.write({version:1,active:next});
      this.map=next;
    } catch (error) {
      let leftover=false;
      for (const {dest,ino,mtime,size} of created) {
        try {
          if (pending.target) verify(pending.target);
          const item=stat(dest);
          if (item?.ino!==ino || item.mtimeMs!==mtime || item.size!==size) throw new Error(changed);
          await fs.unlink(dest);
        } catch {leftover=true;}
      }
      for (const dir of [...newFolders].reverse()) await fs.rmdir(dir).catch(()=>{leftover=true;});
      if (pending.target) await this.unmark(pending.target).catch(()=>{});
      await this.file.write({version:1,active:previous});
      this.warning='存储迁移未完成，已保留原位置。'+error.message+(leftover?' 请检查目标目录中的副本。':'');
      return;
    }

    // Only retire files that still match the verified copy. Never remove the
    // selected folder itself or unrelated files added by the user.
    let leftover=false;
    for (const {source,dest,hashBefore} of copies) {
      try {
        if (await hash(source)!==hashBefore || await hash(dest)!==hashBefore) throw new Error(changed);
        await fs.unlink(source);
      } catch {leftover=true;}
    }
    for (const key of ['attachments','library','packages','turnImages','temporary']) {
      if (from[key]!==to[key]) await fs.rmdir(from[key]).catch(error=>{
        if (error.code!=='ENOENT' && (key==='temporary' || key==='turnImages')) leftover=true;
      });
    }
    if ((previous.cache || previous.root) && from.packages!==to.packages)
      await fs.rmdir(path.dirname(from.packages)).catch(()=>{});
    if (previous[pending.key]) await this.unmark(previous[pending.key]).catch(()=>{leftover=true;});
    if (leftover) this.warning='存储位置已切换。旧位置仍有部分副本，请确认后再清理。';
  }
}

module.exports={StorageLocations,contains,overlaps};

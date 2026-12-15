'use strict';

const fs = require('node:fs/promises');
const {lstatSync,readFileSync,createReadStream,constants} = require('node:fs');
const path = require('node:path');
const {randomUUID,createHash} = require('node:crypto');
const {JsonFile} = require('./storage.cjs');
const {releases,relocateHarnesses} = require('./harness-updates.cjs');
const {withRuntimeLock} = require('./harness-macos.cjs');

const marker = '.cognix-harness-location';
const ids = Object.keys(releases);
const reserved = new Set(['node','node.exe','launchers',marker,
  ...ids.flatMap(id=>[id,'.previous-'+id,'.repair-'+id])]);
const locks = new Set(ids.map(id=>'.install-'+id+'.lock'));
const offline = '智能体安装目录不可用，请重新连接磁盘或在智能体管理中恢复默认位置。';
const unsafe = '安装目录中有链接或不受支持的文件，请检查目录后重试。';
const changed = '迁移期间安装目录发生变化，请重新检查后再试。';

function contains(parent,child) {
  const rel=path.relative(parent,child);
  return !path.isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+path.sep);
}

async function stat(file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
}

async function digest(file) {
  const hash=createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Only the installer owns these slots. In particular, .profiles, abandoned
// downloads, lock files and user files beside the CLI folders never move.
async function inventory(root) {
  const slots=[], files=[], directories=[], agents=new Set();
  let bytes=0;
  async function visit(name,entry) {
    if (entry.isDirectory()) {
      directories.push(name);
      for (const child of (await fs.readdir(path.join(root,name))).sort()) {
        const relative=path.join(name,child);
        await visit(relative,await fs.lstat(path.join(root,relative)));
      }
    } else if (entry.isFile()) {
      files.push({name,size:entry.size,mtime:entry.mtimeMs,mode:entry.mode});
      bytes+=entry.size;
    } else throw new Error(unsafe);
  }
  const base=await stat(root);
  if (base && !base.isDirectory()) throw new Error(unsafe);
  if (base) for (const id of ids) {
    for (const name of [id,'.previous-'+id,'.repair-'+id]) {
      const folder=path.join(root,name);
      const entry=await stat(folder);
      if (!entry) continue;
      if (!entry.isDirectory()) throw new Error(unsafe);
      const metadata=path.join(folder,'distribution.json');
      const info=await stat(metadata);
      const record=info?.isFile() && info.size<512*1024 &&
        JSON.parse((await fs.readFile(metadata,'utf8')).replace(/^\uFEFF/,''));
      if (record?.id!==id || !record.version)
        throw new Error('无法确认智能体的安装记录，请先在智能体管理中修复。');
      slots.push(name);
      agents.add(id);
      await visit(name,entry);
    }
  }
  return {slots,files,directories,count:agents.size,bytes};
}

async function copyVerified(from,to,plan) {
  for (const name of plan.directories) await fs.mkdir(path.join(to,name),{mode:0o700});
  for (const {name,mode} of plan.files) {
    const source=path.join(from,name), dest=path.join(to,name);
    if (!(await fs.lstat(source)).isFile()) throw new Error(unsafe);
    await fs.copyFile(source,dest,constants.COPYFILE_EXCL);
    if (process.platform!=='win32') {
      await fs.chmod(dest,mode & 0o777);
      if (mode & 0o111) await fs.access(dest,constants.X_OK);
    }
    const [original,copy]=await Promise.all([digest(source),digest(dest)]);
    if (original!==copy) throw new Error('智能体文件校验失败，已保留原安装。');
  }
}

class HarnessStorage {
  constructor(data,appDirectory) {
    this.data=data;
    this.appDirectory=appDirectory;
    this.defaultDirectory=path.join(data,'harnesses');
    this.file=new JsonFile(path.join(data,'harness-location.json'));
  }

  async load() {
    this.selection=await this.file.read().catch(()=>({invalid:true}));
    return this;
  }

  get custom() { return this.selection!=null; }
  get directory() {
    const folder=this.selection?.directory;
    return typeof folder==='string' && path.isAbsolute(folder) ? folder : this.defaultDirectory;
  }

  // A drive letter or volume name can be reused. Never run programs from a
  // replacement disk, recreate a missing mount point or fall back to PATH.
  error(selection=this.selection) {
    if (selection==null) return;
    const {directory,id}=selection;
    try {
      if (typeof directory==='string' && path.isAbsolute(directory) && typeof id==='string' &&
          /^[a-f0-9-]{36}$/.test(id) && lstatSync(directory).isDirectory()) {
        const file=path.join(directory,marker), entry=lstatSync(file);
        if (entry.isFile() && entry.size===36 && readFileSync(file,'utf8')===id) return;
      }
    } catch { /* Keep the saved location visible even when offline. */ }
    return offline;
  }

  async info() {
    const location={directory:this.directory,custom:this.custom};
    const error=this.error();
    if (error) return {...location,error,offline:true};
    try {
      const {count,bytes}=await inventory(location.directory);
      return {...location,count,bytes};
    } catch (e) { return {...location,error:e.message}; }
  }

  async open(shell) {
    if (this.error()) throw new Error(offline);
    const directory=this.directory;
    if (!this.custom) await fs.mkdir(directory,{recursive:true,mode:0o700});
    if (!(await fs.lstat(directory)).isDirectory()) throw new Error(unsafe);
    const error=await shell.openPath(directory);
    if (error) throw new Error(error);
  }

  async target(folder) {
    const restore=folder===null;
    if (restore) {
      folder=this.defaultDirectory;
      await fs.mkdir(folder,{recursive:true,mode:0o700});
    }
    if (!path.isAbsolute(folder) || (process.platform==='win32' && folder.startsWith('\\\\')) ||
        !(await fs.lstat(folder)).isDirectory()) throw new Error('请选择本机的空文件夹。');
    const target=await fs.realpath(folder);
    const data=await fs.realpath(this.data);
    if (!restore && (contains(data,target) || contains(target,data) ||
        (this.appDirectory && contains(await fs.realpath(this.appDirectory),target))))
      throw new Error('请选择 CogniX 程序和用户数据目录之外的空文件夹。');
    const current=await fs.realpath(this.directory).catch(()=>this.directory);
    if (!this.error() && (contains(current,target) || contains(target,current)))
      throw new Error('新旧安装目录不能相同或互相包含。');
    for (const name of await fs.readdir(target)) {
      // The default folder may still contain profiles, interrupted downloads or unrelated files.
      if (name==='.DS_Store' || (restore && !reserved.has(name.toLowerCase()))) continue;
      if (locks.has(name) && (await fs.lstat(path.join(target,name))).isFile()) continue;
      throw new Error('目标文件夹中已有其他文件，请选择空文件夹。');
    }
    return restore ? folder : target;
  }

  async change(paths,folder,confirm) {
    const previous=this.selection, source=this.directory;
    if (folder===null && !this.custom) return {cancelled:true};
    const target=await this.target(folder);
    const info=await this.info();
    const resetOffline=info.offline && folder===null;
    if (info.error && !resetOffline) throw new Error(info.error);
    if (!await confirm({...info,target})) return {cancelled:true};
    return relocateHarnesses(async ()=>{
      if (previous!==this.selection || Boolean(this.error())!==Boolean(resetOffline) ||
          target!==await this.target(folder)) throw new Error(changed);
      if (resetOffline) {
        await this.file.write(null);
        this.selection=null;
        return {reset:true};
      }
      return withRuntimeLock(paths,null,async child=>{
        const plan=await inventory(source);
        if (plan.bytes!==info.bytes || plan.count!==info.count) throw new Error(changed);
        const space=await fs.statfs(target,{bigint:true});
        if (space.bavail*space.bsize<BigInt(plan.bytes))
          throw new Error('目标磁盘空间不足，已保留原安装。');
        const selection=folder===null ? null : {directory:target,id:randomUUID()};
        const stage=await fs.mkdtemp(path.join(target,'.cognix-move-'));
        const published=[];
        let marked=false;
        try {
          if (selection) {
            await fs.writeFile(path.join(target,marker),selection.id,{flag:'wx',mode:0o600});
            marked=true;
          }
          await copyVerified(source,stage,plan);
          if (JSON.stringify(await inventory(source))!==JSON.stringify(plan) || this.error()) throw new Error(changed);
          for (const slot of plan.slots) {
            const dest=path.join(target,slot);
            if (await stat(dest)) throw new Error(changed);
            await fs.rename(path.join(stage,slot),dest);
            published.push(dest);
          }
          if (child.exitCode!==null || child.signalCode || this.error() || this.error(selection)) throw new Error(changed);
          // Commit the device-local pointer only after every slot has arrived.
          await this.file.write(selection);
          this.selection=selection;
        } catch (e) {
          for (const dest of published) await fs.rm(dest,{recursive:true,maxRetries:3}).catch(()=>{});
          if (marked) await fs.unlink(path.join(target,marker)).catch(()=>{});
          throw e;
        } finally {
          await fs.rm(stage,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
        }
        if (this.error(previous) || this.error()) return {cleanupFailed:true};
        let cleanupFailed=false;
        for (const slot of plan.slots) {
          try { await fs.rm(path.join(source,slot),{recursive:true,maxRetries:3}); }
          catch { cleanupFailed=true; }
        }
        if (previous && !cleanupFailed) await fs.unlink(path.join(source,marker)).catch(()=>{cleanupFailed=true;});
        return {cleanupFailed};
      });
    });
  }
}

module.exports={HarnessStorage};

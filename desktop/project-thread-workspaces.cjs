'use strict';

const {createHash,randomUUID} = require('node:crypto');
const {constants} = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const {workspacePath} = require('./workspace-files.cjs');
const {readHandle} = require('./files.cjs');
const {privateFile} = require('./project-private-files.cjs');
const {inspectRepository,baselinePlan,checkWorktree,oid} = require('./project-thread-git.cjs');

const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validId = id=>typeof id === 'string' && /^[a-zA-Z0-9][\w.:-]{0,199}$/.test(id);
const invalid = '线程工作目录已移除、不可用或已变化。不会切换到原项目。';
const invalidInput = '请选择项目中的普通文件。不能复制隐藏文件、密钥、链接或快捷方式。';
const tooLarge = '每个线程最多复制 64 个文件，单个不超过 64 MiB，总共不超过 256 MiB。';
const protectedName = value=>privateFile(value,{allowEnvTemplates:true}) ||
  value.split('/').some(part=>/^\.cognix-output$/i.test(part));
const identity = stats=>[stats.dev,stats.ino,stats.birthtimeNs].join('/');
const sameFile = (a,b)=>identity(a) === identity(b) && a.size === b.size &&
  a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && b.isFile() && b.nlink === 1n;
const inside = (parent,child)=>{
  const relative = path.relative(parent,child);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..'+path.sep);
};

function relativeFile(name) {
  if (typeof name !== 'string' || !name || name.length > 4096) throw new Error(invalidInput);
  const relative = name.replaceAll('\\','/');
  if (protectedName(relative) || relative.split('/').some(part=>!part || part.length > 255 ||
      part.startsWith('.') || /[:*?"<>|\x00-\x1f]|[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) throw new Error(invalidInput);
  return relative;
}

function deliveryPath(name,index) {
  if (typeof name !== 'string' || /[\\/]/.test(name) ||
      !Number.isInteger(index) || index < 0 || index >= 8) throw new Error(invalidInput);
  return 'inputs/'+(index+1)+'/'+relativeFile(name);
}

async function directoryKey(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory) ||
      path.resolve(directory) !== directory) throw new Error(invalid);
  const stat = await fs.lstat(directory,{bigint:true});
  if (!stat.isDirectory() || path.relative(directory,await fs.realpath(directory))) throw new Error(invalid);
  return identity(stat);
}

function binding(projectId,chatId,directory,key) {
  return createHash('sha256').update(JSON.stringify([projectId,chatId,directory,key])).digest('hex');
}

// Read through the verified handle just once per shared input. Recheck both
// the open file and the selected path before fanning out identical bytes.
async function readFile(filename,stats,limit) {
  const file = await fs.open(filename,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    if (!sameFile(stats,await file.stat({bigint:true})) || path.relative(filename,await fs.realpath(filename)))
      throw new Error(invalid);
    const bytes = await readHandle(file,limit);
    if (bytes.length !== Number(stats.size) || !sameFile(stats,await file.stat({bigint:true})) ||
        !sameFile(stats,await fs.lstat(filename,{bigint:true})) || path.relative(filename,await fs.realpath(filename)))
      throw new Error('文件已变化，请重新选择。');
    return bytes;
  } finally {await file.close();}
}

async function planCopies(directory,targets) {
  const shared = new Map(), plans = [];
  for (const {files=[],deliveries=[]} of targets) {
    if (!Array.isArray(files) || !Array.isArray(deliveries) || files.length && deliveries.length ||
        deliveries.length > 8) throw new Error(invalidInput);
    if (files.length > 64) throw new Error(tooLarge);
    const names = files.map(relativeFile);
    if (new Set(names.map(name=>name.normalize().toLowerCase())).size !== names.length)
      throw new Error('请勿重复选择同一文件。');
    let bytes = 0;
    for (const name of names) {
      if (!shared.has(name)) {
        const input = await workspacePath(directory,name);
        shared.set(name,{...input,indexes:[]});
      }
      const input = shared.get(name);
      const size = Number(input.stats.size);
      bytes += size;
      if (size > 64*1024**2 || bytes > 256*1024**2) throw new Error(tooLarge);
      input.indexes.push(plans.length);
    }
    for (const [index,delivery] of deliveries.entries()) {
      if (!Buffer.isBuffer(delivery?.data) || delivery.data.length > 8*1024**2)
        throw new Error('每件合稿材料不超过 8 MiB。');
      names.push(deliveryPath(delivery.name,index));
      bytes += delivery.data.length;
    }
    plans.push({files:names,bytes,deliveries});
  }
  return {plans,async fingerprints() {
    const digests=new Map();
    for (const [name,{filename,stats}] of shared) {
      const bytes=await readFile(filename,stats,64*1024**2);
      digests.set(name,createHash('sha256').update(bytes).digest('hex'));
    }
    return plans.map(p=>p.files.map(name=>digests.get(name)));
  },async populate(rows) {
    for (const [name,{filename,stats,indexes}] of shared) {
      const bytes = await readFile(filename,stats,64*1024**2);
      const digest=createHash('sha256').update(bytes).digest('hex');
      for (const index of indexes) {
        const expected=targets[index].digests;
        if (expected && expected[plans[index].files.indexOf(name)]!==digest)
          throw Error('计划中的材料已变更。请重新审阅后再批准。');
        await writeFile(rows[index],name,bytes);
      }
    }
    for (const [index,item] of plans.entries()) {
      for (const [i,{data}] of item.deliveries.entries()) await writeFile(rows[index],item.files[i],data);
    }
  }};
}

async function writeFile(row,relative,bytes) {
  if (await directoryKey(row.target) !== row.identity) throw new Error(invalid);
  let parent = row.target;
  const parts = relative.split('/');
  const name = parts.pop();
  for (const part of parts) {
    parent = path.join(parent,part);
    await fs.mkdir(parent,{mode:0o700}).catch(error=>{if (error.code !== 'EEXIST') throw error;});
    await directoryKey(parent);
  }
  await fs.writeFile(path.join(parent,name),bytes,{flag:'wx',mode:0o600});
  row.inputs.set(relative.normalize(),createHash('sha256').update(bytes).digest('hex'));
}

// Pending copies can be cancelled after preparation. The in-memory list of
// files we wrote is not a deletion grant for any new or edited content.
async function discardPendingCopy(row,validate) {
  const expected=new Set(['.cognix-output']);
  for (const name of row.inputs.keys()) {
    const parts=name.split('/');
    while (parts.length) { expected.add(parts.join('/'));parts.pop(); }
  }
  const stack=[''],files=[],folders=[];
  while (stack.length) {
    const sub=stack.pop();
    const directory=path.join(row.target,sub);
    folders.push({directory,key:await directoryKey(directory)});
    for await (const entry of await fs.opendir(directory)) {
      const relative=(sub ? sub+'/' : '')+entry.name;
      const key=relative.normalize();
      if (!expected.delete(key)) throw new Error(invalid);
      if (!row.inputs.has(key)) {
        if (!entry.isDirectory()) throw new Error(invalid);
        stack.push(relative);
      } else {
        const {filename,stats}=await workspacePath(row.target,relative);
        const bytes=await readFile(filename,stats,64*1024**2);
        if (createHash('sha256').update(bytes).digest('hex')!==row.inputs.get(key)) throw new Error(invalid);
        files.push({relative,stats});
      }
    }
  }
  if (expected.size) throw new Error(invalid);
  await validate();
  // Remove only checked inputs, then empty folders. An addition made during
  // cleanup will block rmdir and remain on disk.
  for (const file of files) {
    const {filename,stats}=await workspacePath(row.target,file.relative);
    if (!sameFile(file.stats,stats)) throw new Error(invalid);
    await fs.unlink(filename);
  }
  for (const {directory,key} of folders.reverse()) {
    if (await directoryKey(directory)!==key) throw new Error(invalid);
    await fs.rmdir(directory);
  }
}

async function outputDirectory(target) {
  const output = path.join(target,'.cognix-output');
  await fs.mkdir(output,{mode:0o700}).catch(error=>{if (error.code !== 'EEXIST') throw error;});
  await directoryKey(output);
}

class ThreadWorkspaces {
  constructor({data,workspace}) {
    this.data = workspace ? path.dirname(workspace) : data;
    this.root = path.join(this.data,'thread-workspaces');
    this.pending = new Map();
    this.removing = new Set();
  }

  async source(directory) {
    if (typeof directory !== 'string' || inside(directory,this.root) || inside(this.root,directory))
      throw new Error('请选用独立的项目目录，不能嵌套创建线程工作区。');
    return directoryKey(directory);
  }

  async inspect({directory}) {
    await this.source(directory);
    return inspectRepository(directory);
  }

  async prepare({directory,projectId,targets,mode,base}) {
    if (!validId(projectId) || !Array.isArray(targets) || !targets.length || targets.length > 4 ||
        targets.some(t=>!validId(t?.chatId)) || new Set(targets.map(t=>t.chatId)).size !== targets.length ||
        (mode !== 'copy' && mode !== 'git') || (mode === 'git' && (typeof base !== 'string' ||
          targets.some(t=>t.files?.length || t.deliveries?.length)))) throw new Error('线程工作目录参数无效。');
    const sourceKey = await this.source(directory);
    const git = mode === 'git' && await baselinePlan(directory,base,protectedName);
    const copies = !git && await planCopies(directory,targets);
    await directoryKey(this.data);
    const bytes = git ? git.bytes*targets.length : copies.plans.reduce((n,p)=>n+p.bytes,0);
    const disk = await fs.statfs(this.data).catch(()=>null);
    if (disk && disk.bavail*disk.bsize < bytes) throw new Error('可用空间不足，请减少文件数量或改用串行执行。');
    await fs.mkdir(this.root,{mode:0o700}).catch(error=>{if (error.code !== 'EEXIST') throw error;});
    const rootKey = await directoryKey(this.root);
    const rows = [];
    try {
      for (const item of targets) {
        if (await directoryKey(this.root) !== rootKey) throw new Error(invalid);
        const id = randomUUID();
        const target = path.join(this.root,id);
        await fs.mkdir(target,{mode:0o700});
        const row = {id,mode,target,directory,rootKey,identity:await directoryKey(target),
          owner:binding(projectId,item.chatId,directory,sourceKey)};
        rows.push(row);
        if (git) {
          row.base = base;
          row.admin = await git.add(target,async()=>{
            if (await directoryKey(this.root)!==rootKey || await directoryKey(target)!==row.identity ||
                await this.source(directory)!==sourceKey || (await fs.readdir(target)).length) throw new Error(invalid);
          });
          await git.populate(target,row.admin);
        } else row.inputs=new Map();
        await outputDirectory(target);
      }
      if (copies) await copies.populate(rows);
      if (await this.source(directory) !== sourceKey || await directoryKey(this.root) !== rootKey)
        throw new Error(invalid);
      for (const row of rows) {
        if (await directoryKey(row.target) !== row.identity) throw new Error(invalid);
        // The record contains no path chosen by a renderer and cannot grant
        // access on another computer or to a different project/chat.
        const {id,mode,base,owner,rootKey,identity,admin} = row;
        const record = await fs.open(row.target+'.json','wx',0o600);
        try {
          row.registered = await record.stat({bigint:true});
          row.registration=JSON.stringify({id,mode,base,owner,rootKey,identity,admin});
          await record.writeFile(row.registration);
          await record.sync();
        } finally {await record.close();}
      }
      return rows.map((row,i)=>{
        this.pending.set(row.id,row);
        return {id:row.id,mode,directory:row.target,...(git && {base}),files:copies ? copies.plans[i].files : [],
          bytes:git ? git.bytes : copies.plans[i].bytes};
      });
    } catch (error) {
      await this.rollback(rows);
      throw error;
    }
  }

  // Only an uncommitted preparation in this process can be rolled back.
  // Reopening the app never grants automatic deletion authority.
  commit(ids) {
    for (const id of ids) this.pending.delete(id);
  }

  async discard(ids) {
    const rows = [...new Set(ids)].map(id=>this.pending.get(id)).filter(Boolean);
    this.commit(ids);
    await this.rollback(rows,{onlyClean:true});
  }

  async rollback(rows,options) {
    const results = await Promise.allSettled(rows.map(row=>this.erase(row,options)));
    const remaining = rows.filter((row,index)=>results[index].status === 'rejected');
    if (remaining.length) {
      const names=remaining.map(row=>'thread-workspaces/'+row.id);
      throw new Error('部分工作副本无法安全清理。请检查 CogniX 数据目录下的 '+names.join('、')+'。');
    }
  }

  async load(chat,directory) {
    const marker = chat?.threadWorkspace;
    if (!validId(chat?.id) || !validId(chat?.projectId) || chat.sealed || chat.historyOnly || marker?.unavailable ||
        typeof marker?.id !== 'string' || !idPattern.test(marker.id) || this.removing.has(marker.id) ||
        !['copy','git'].includes(marker.mode) || (marker.mode === 'git' ?
          typeof marker.base !== 'string' || !oid.test(marker.base) : marker.base !== undefined))
      throw new Error(invalid);
    const rootKey = await directoryKey(this.root);
    const target = path.join(this.root,marker.id);
    const filename = target+'.json';
    const stats = await fs.lstat(filename,{bigint:true});
    if (!stats.isFile() || stats.nlink !== 1n || stats.size > 2048n) throw new Error(invalid);
    const record = JSON.parse(await readFile(filename,stats,2048));
    const owner = binding(chat.projectId,chat.id,directory,await this.source(directory));
    if (record.id !== marker.id || record.mode !== marker.mode || record.base !== marker.base ||
        record.owner !== owner || record.rootKey !== rootKey || record.identity !== await directoryKey(target) ||
        (marker.mode === 'git') !== Boolean(record.admin)) throw new Error(invalid);
    return {...record,target,directory,registered:stats};
  }

  async resolve(chat,directory,{readOnly=false}={}) {
    try {
      const row = await this.load(chat,directory);
      if (row.admin) await checkWorktree(directory,row.target,row.admin);
      if (!readOnly) await outputDirectory(row.target);
      if (this.removing.has(row.id)) throw new Error(invalid);
      return row.target;
    } catch {throw new Error(invalid);}
  }

  async remove({chat,confirm}) {
    if (confirm !== true || !validId(chat?.projectId)) throw new Error('请先确认移除线程工作目录。');
    const source = chat.cwd || path.join(this.data,'project-workspaces',chat.projectId);
    const row = await this.load(chat,source).catch(()=>{throw new Error(invalid);});
    if (this.pending.has(row.id) || this.removing.has(row.id)) throw new Error(invalid);
    await this.erase(row);
  }

  async erase(row,{onlyClean=false}={}) {
    if (this.removing.has(row.id)) throw new Error(invalid);
    this.removing.add(row.id);
    try {
      const checkRegistration=async()=>{
        if (row.registered) {
          const file = await fs.lstat(row.target+'.json',{bigint:true});
          if (!file.isFile() || file.nlink !== 1n || identity(file) !== identity(row.registered)) throw new Error(invalid);
          if (onlyClean && (await readFile(row.target+'.json',file,2048)).toString()!==row.registration)
            throw new Error(invalid);
        }
      };
      const validate=async()=>{
        if (!idPattern.test(row.id) || path.join(this.root,row.id) !== row.target ||
            await directoryKey(this.root) !== row.rootKey || await directoryKey(row.target) !== row.identity)
          throw new Error(invalid);
        await checkRegistration();
      };
      if (row.admin) await checkWorktree(row.directory,row.target,row.admin,{base:row.base,validate,onlyClean});
      else {
        await validate();
        // If Git failed before registration, remove only an empty folder.
        if (row.mode==='git') await fs.rmdir(row.target);
        else if (onlyClean) await discardPendingCopy(row,validate);
        else await fs.rm(row.target,{recursive:true,maxRetries:3});
      }
      if (row.registered) {
        if (await directoryKey(this.root)!==row.rootKey) throw new Error(invalid);
        await checkRegistration();
        await fs.unlink(row.target+'.json');
      }
    } finally {this.removing.delete(row.id);}
  }
}

module.exports = {ThreadWorkspaces,deliveryPath,planCopies,directoryKey};

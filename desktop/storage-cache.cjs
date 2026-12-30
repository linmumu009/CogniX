'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {JsonFile} = require('./storage.cjs');
const {cachedPackage} = require('./client-updates.cjs');
const {suffixes} = require('./client-release.cjs');
const {compare,version} = require('./maintenance.cjs');

const hour = 3600000, day = 24 * hour;
const intervals = [0,7,30];
const unavailable = '缓存目录发生变化，请重新检查存储位置。';

async function stat(file) {
  try {return await fs.lstat(file,{bigint:true});}
  catch (error) {if (error.code!=='ENOENT') throw error;}
}

// A crashed turn may have left an isolated CLI home. Inspect the entire
// candidate before removing anything. Never recurse into a link or a mount.
async function turnEntries(folder,device,images) {
  const entries = [];
  async function visit(file,depth) {
    const item = await stat(file);
    if (!item || item.dev!==device) return false;
    if (depth===1) {
      const name = path.basename(file);
      if (images && (!item.isFile() || !/^[1-5]\.(?:png|jpeg|gif|webp)$/.test(name))) return false;
      if (!images && !(item.isFile() ? name==='trust.json' : /^(?:workspace|images|provider)$/.test(name))) return false;
    }
    if (item.isDirectory()) {
      for (const name of await fs.readdir(file)) {
        if (!await visit(path.join(file,name),depth+1)) return false;
      }
    } else if (!depth || !item.isFile() || item.nlink!==1n) return false;
    entries.push({file,item});
    return true;
  }
  return await visit(folder,0) ? entries : [];
}

function same(a,b) {
  return b && a.dev===b.dev && a.ino===b.ino && a.birthtimeNs===b.birthtimeNs;
}

class StorageCache {
  constructor({data,paths,clientUpdates,busy,validateCache,sessions=[],now=Date.now}) {
    Object.assign(this,{paths,clientUpdates,busy,validateCache,sessions,now});
    this.settings = new JsonFile(path.join(data,'storage-cache.json'));
    this.pending = Promise.resolve();
  }

  enqueue(task) {
    const job = this.pending.then(task);
    this.pending = job.catch(()=>{});
    return job;
  }

  async preferences() {
    const value = await this.settings.read().catch(()=>null);
    const time = n=>Number.isSafeInteger(n) && n>0 ? n : 0;
    const days = intervals.includes(value?.days) && time(value.next) ? value.days : 0;
    return {days,lastClean:time(value?.lastClean),next:time(value?.next)};
  }

  save(days,lastClean) {
    return this.settings.write({days,lastClean,next:days ? this.now()+days*day : 0});
  }

  schedule(days) {
    return this.enqueue(async()=>{
      if (!intervals.includes(days)) throw new Error('请选择有效的缓存清理周期。');
      const prefs = await this.preferences();
      if (prefs.days!==days) await this.save(days,prefs.lastClean);
    });
  }

  occupied() {
    const updates = this.clientUpdates;
    return this.closed || this.busy() || updates.transfer || updates.install || updates.checking;
  }

  async *candidates(retained) {
    const current = version(this.clientUpdates.env.currentVersion);
    const kind = this.clientUpdates.kind;
    const baseName = Object.hasOwn(suffixes,kind) ? 'CogniX-'+current+'-'+suffixes[kind] : null;
    for (const id of ['packages','turnImages','temporary']) {
      const dir = this.paths[id];
      const base = await stat(dir);
      if (!base) continue;
      if (!base.isDirectory()) throw new Error(unavailable);
      const real = await fs.realpath(dir);
      for (const name of await fs.readdir(dir)) {
        const file = path.join(dir,name);
        if (id==='packages') {
          const pkg = cachedPackage(name);
          // A ready package can still be needed after an offline restart.
          if (!pkg || !current || name===this.clientUpdates.target?.name) continue;
          const item = await stat(file);
          if (!item?.isFile() || item.nlink!==1n || item.dev!==base.dev) continue;
          if (pkg.partial) {
            if (Number(item.mtimeMs)>this.now()-(pkg.resumable ? 7 : 1)*day) {
              if (pkg.resumable && retained) retained.resumeBytes+=Number(item.size);
              continue;
            }
          } else {
            // If the installation kind is unknown, defer pruning this version
            // until the updater can identify the one matching base package.
            if (pkg.version===current && (!baseName || name===baseName)) {
              if (baseName && retained) retained.baseBytes=Number(item.size);
              continue;
            }
            if (compare(pkg.version,current)==='newer') continue;
          }
          yield {dir,real,base,entries:[{file,item}]};
        } else {
          const images = id==='turnImages';
          if (!(images ? /^run-[A-Za-z0-9]{6}$/ : /^turn-[A-Za-z0-9]{6}$/).test(name)) continue;
          const entries = await turnEntries(file,base.dev,images);
          if (entries.length) yield {dir,real,base,entries};
        }
      }
    }
  }

  async webSize() {
    const sizes = await Promise.all(this.sessions.map(session=>session.getCacheSize()));
    return sizes.reduce((sum,size)=>sum+Math.max(0,size),0);
  }

  async info() {
    await this.pending;
    await this.clientUpdates.initial;
    const {days,lastClean} = await this.preferences();
    const webBytes = await this.webSize();
    const result = {days,lastClean,webBytes,cleanable:0};
    if (this.occupied()) return result;
    try {
      await this.validateCache?.();
      let cleanable = webBytes;
      const retained = {baseBytes:0,resumeBytes:0};
      for await (const {entries} of this.candidates(retained))
        for (const {item} of entries) if (item.isFile()) cleanable+=Number(item.size);
      if (!this.occupied()) {
        result.cleanable = cleanable;
        if (retained.baseBytes) result.baseBytes = retained.baseBytes;
        if (retained.resumeBytes) result.resumeBytes = retained.resumeBytes;
      }
    } catch {
      // StorageLocations reports inaccessible paths on the affected row.
      // Keep other settings usable while a removable disk is disconnected.
    }
    return result;
  }

  clean(automatic=false) {
    return this.enqueue(async()=>{
      const {days,next} = await this.preferences();
      if (automatic && (!days || this.now()<next)) return;
      await this.clientUpdates.initial;
      const idle = () => {
        if (this.occupied()) throw new Error('正在运行任务或更新客户端，请稍后清理缓存。');
      };
      idle();
      await this.validateCache?.();
      let cleared = 0;
      for await (const {dir,real,base,entries} of this.candidates()) {
        await this.validateCache?.();
        if (!same(base,await stat(dir))) throw new Error(unavailable);
        for (const {file,item} of entries) {
          const current = await stat(file);
          if (!current) continue;
          // Recheck identity, ancestors and activity at the point of use.
          if (!same(item,current) || path.relative(path.join(real,path.relative(dir,file)),await fs.realpath(file)))
            throw new Error(unavailable);
          idle();
          if (item.isDirectory()) await fs.rmdir(file);
          else {
            if (!current.isFile() || current.nlink!==1n || item.mtimeNs!==current.mtimeNs || item.size!==current.size)
              throw new Error(unavailable);
            await fs.unlink(file);
            cleared+=Number(item.size);
          }
        }
      }
      const before = await this.webSize();
      await this.validateCache?.();
      idle();
      // clearCache is HTTP-only. Do not clear storage, cookies or credentials.
      await Promise.all(this.sessions.map(session=>session.clearCache()));
      cleared+=Math.max(0,before-await this.webSize());
      await this.save(days,this.now());
      return {cleared};
    });
  }

  start() {
    if (this.timer || this.closed) return;
    // Offline drives, busy clients or interrupted work leave the due date
    // unchanged. Retry on the next hourly tick or the next application start.
    const check = ()=>this.clean(true).catch(()=>{});
    this.timer = setInterval(check,hour);
    this.timer.unref();
    return check();
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.pending;
  }
}

module.exports = {StorageCache};

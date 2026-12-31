'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {JsonFile} = require('./storage.cjs');
const {version,compare} = require('./maintenance.cjs');
const {latestRelease,downloadAsset,verifyFile,failure,suffixes,baseNames,legacyMacBase} = require('./client-release.cjs');

const minute = 60000;
const reasons = new Set(['offline','limited','unavailable','invalid','missing-asset','integrity','download','disk','install','manual','busy']);
function reason(error,fallback) {
  if (['ENOSPC','EDQUOT','EROFS'].includes(error?.code)) return 'disk';
  if (error?.code === 'MANUAL_UPDATE') return 'manual';
  return reasons.has(error?.code) ? error.code : fallback;
}

async function packageKind({packaged,platform,arch,exePath}) {
  if (!packaged) return 'development';
  if (platform === 'darwin' && ['arm64','x64'].includes(arch)) return arch;
  if (platform === 'win32' && arch === 'x64')
    return require('./client-update-windows.cjs').detectWindowsInstall({exePath});
  return 'unsupported';
}

function platformPrepare(options) {
  return options.platform === 'darwin'
    ? require('./client-update-macos.cjs').prepareMacUpdate(options)
    : require('./client-update-windows.cjs').prepareWindowsUpdate(options);
}

function cachedPackage(name) {
  const match = /^CogniX-(\d+\.\d+\.\d+)-(macos-(?:x64|arm64)\.(?:dmg|zip)|win-x64(?:-setup\.exe|\.zip))(?:\.([\da-f]{64}|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\.part)?$/.exec(name);
  if (match && version(match[1])) return {version:match[1],partial:Boolean(match[3]),resumable:match[3]?.length===64};
}

// One owner for every window. A renderer may select an action and the version
// it saw, never a package location, command, hash, file path or installation mode.
class ClientUpdates {
  constructor({currentVersion,userData,packageDirectory,validateCache,packaged,platform=process.platform,arch=process.arch,exePath=process.execPath,
    fetchImpl=globalThis.fetch,detect=packageKind,prepare=platformPrepare,notify=()=>{},english=()=>false,restart,migrateMacBase}) {
    this.env = {currentVersion,userData,packaged,platform,arch,exePath};
    Object.assign(this,{fetchImpl,prepare,notify,english,restart,migrateMacBase});
    this.root = path.join(userData,'client-updates');
    // Only downloads follow the storage setting. Boot receipts, preferences
    // and the restart helper must stay accessible at the fixed profile path.
    this.directory = packageDirectory ?? path.join(this.root,'packages');
    this.validateCache = validateCache;
    this.prefs = new JsonFile(path.join(this.root,'settings.json'));
    this.state = {phase:'idle'};
    this.autoDownload = false;
    this.failures = 0;
    this.initial = this.initialize(detect).catch(error=>{
      this.kind='unsupported';
      this.state={phase:'unsupported',reason:reason(error,'unsupported')};
    });
  }

  async initialize(detect) {
    this.kind = await detect(this.env);
    if (!Object.hasOwn(suffixes,this.kind)) {
      this.state={phase:'unsupported',reason:this.kind};
      return;
    }
    await this.ensureCache();
    const saved = await this.prefs.read().catch(()=>null);
    this.autoDownload = saved?.autoDownload === true;
    this.skipped = version(saved?.skipped);
    this.paused = version(saved?.paused);
    const last=saved?.lastTransfer;
    if (last && typeof last.sha256==='string' && /^[a-f0-9]{64}$/.test(last.sha256) &&
        ['delta','fallback','full'].includes(last.transferMode) &&
        [last.downloadedBytes,last.resumedBytes].every(value=>Number.isSafeInteger(value) && value>=0)) {
      const {sha256,transferMode,downloadedBytes,resumedBytes}=last;
      this.lastTransfer={sha256,transferMode,downloadedBytes,resumedBytes};
    }
    const recovery = path.join(this.root,'recovery.json');
    const failed = await new JsonFile(recovery).read().catch(()=>null);
    if (failed?.reason === 'install' && version(failed.version) && compare(failed.version,this.env.currentVersion)==='newer') {
      this.state={phase:'error',reason:'install',retry:'check',version:failed.version};
      this.paused = failed.version;
      await this.save();
    }
    if (failed) await fs.unlink(recovery).catch(()=>{});
    await this.cleanDownloads().catch(()=>{});
  }

  async ensureCache() {
    if (this.validateCache) await this.validateCache();
    for (const dir of [this.root,this.directory]) {
      await fs.mkdir(dir,{mode:0o700}).catch(error=>{
        if (error.code!=='EEXIST') throw error;
      });
      if (!(await fs.lstat(dir)).isDirectory()) throw failure('manual');
    }
  }

  // The package cache is private to this updater. Never traverse the CLI or
  // user-configured data folders, nor follow links into installation backups.
  async cleanDownloads(keep) {
    const names = await fs.readdir(this.directory).catch(()=>[]);
    const bases=baseNames(this.kind,this.env.currentVersion);
    for (const name of names) {
      const item = cachedPackage(name);
      if (!item || name === keep || bases.includes(name)) continue;
      if (item.partial || keep || compare(item.version,this.env.currentVersion) !== 'newer') {
        const file = path.join(this.directory,name);
        const stat = await fs.lstat(file).catch(()=>null);
        if (!stat?.isFile() || stat.nlink!==1 ||
            item.partial && stat.mtimeMs>Date.now()-(item.resumable ? 7 : 1)*24*60*minute) continue;
        if (this.validateCache) await this.validateCache();
        await fs.unlink(file).catch(()=>{});
      }
    }
  }

  async windowReady() {
    await this.initial;
    if (this.started || this.closed || this.state.phase === 'unsupported') return;
    this.started = true;
    const {currentVersion,userData,platform} = this.env;
    await this.ensureCache();
    await fs.writeFile(this.marker(currentVersion),currentVersion,{flag:'wx',mode:0o600}).catch(error=>{
      if (error.code!=='EEXIST') throw error;
    });
    if (platform === 'win32' && this.env.packaged) {
      setTimeout(()=>require('./client-update-windows.cjs').cleanupWindowsHelper({userData}).catch(()=>{}),60000).unref();
    }
    if (this.state.phase !== 'error') this.schedule(12000);
    else this.publish(this.state);
  }

  marker(v) { return path.join(this.root,'boot-'+v+'.ok'); }

  schedule(delay) {
    clearTimeout(this.timer);
    if (!this.started || this.closed) return;
    const interval = Math.min(60*minute,(this.target && this.skipped!==this.target.version ? 5 : 15)*minute*(2**Math.min(this.failures,4)));
    const wait = delay ?? Math.round(interval*(0.85+Math.random()*0.15));
    this.nextCheck = Date.now()+wait;
    this.timer = setTimeout(()=>this.wake(),wait).unref();
  }

  wake() {
    if (!this.started || this.closed || !this.nextCheck || Date.now()<this.nextCheck) return;
    if (this.transfer || this.install || this.checking || this.state.phase==='error' && this.state.retry!=='check') return;
    void this.check(false);
  }

  snapshot() {
    const t=this.target;
    return {currentVersion:this.env.currentVersion,kind:this.kind,autoDownload:this.autoDownload,
      ...(t && {version:t.version,notes:t.notes,size:t.size,skipped:this.skipped===t.version}),...this.state};
  }

  publish(next) {
    this.state=next;
    if (!this.closed) this.notify(this.snapshot());
    return this.snapshot();
  }

  async save() {
    await this.ensureCache();
    return this.prefs.write({autoDownload:this.autoDownload,skipped:this.skipped,paused:this.paused,lastTransfer:this.lastTransfer});
  }

  async command(action,selected) {
    await this.initial;
    if (this.closed || this.state.phase==='unsupported' || action==='status') return this.snapshot();
    // A silent refresh leaves the current offer visible. Do not drop a
    // click during the fetch or apply it to a different release afterwards.
    if (this.checking && action!=='check' && action!=='cancel') await this.checking;
    if (this.closed) return this.snapshot();
    if (action==='enable-auto' || action==='disable-auto') {
      this.autoDownload = action==='enable-auto';
      if (this.autoDownload) this.paused='';
      await this.save();
      if (this.autoDownload && this.state.phase==='available' && !this.snapshot().skipped) this.startDownload();
      return this.publish(this.state);
    }
    if (action==='check') return this.check(true);
    if (action==='retry' && this.state.phase==='error') {
      if (this.state.retry==='check') return this.check(true);
      action=this.state.retry;
    }
    if (!this.target || selected!==this.target.version || this.install) return this.snapshot();
    if (action==='cancel' && this.transfer) {
      this.paused=selected;
      this.transfer.abort();
      await this.save();
    } else if (!this.transfer && !this.checking) {
      if (action==='skip' && this.state.phase==='available') {
        this.skipped=selected;
        await this.save();
        this.publish(this.state);
      } else if (action==='download' && (this.state.phase==='available' || this.state.retry==='download')) {
        this.startDownload();
      } else if (action==='install' && (this.state.phase==='ready' || this.state.retry==='install')) {
        this.install=this.apply().finally(()=>{this.install=null;this.schedule();});
        await this.install;
      }
    }
    return this.snapshot();
  }

  latest() { return latestRelease(this.fetchImpl,this.env.currentVersion,this.kind,this.english()); }

  async check(manual) {
    if (this.transfer || this.install || this.closed) return this.snapshot();
    if (manual) this.userCheck=true;
    if (!this.checking) {
      this.checking=this.refresh().finally(()=>{
        this.checking=null;
        this.userCheck=false;
        this.schedule();
      });
    }
    await this.checking;
    return this.snapshot();
  }

  async refresh() {
    const old = this.state, previous=this.target;
    if (this.userCheck || !this.target) this.publish({phase:'checking'});
    try {
      const target=await this.latest();
      if (this.closed) return;
      await this.ensureCache();
      this.failures=0;
      this.target=target;
      if (!target) {
        this.publish({phase:'current'});
        return;
      }
      const {name,version:v}=target;
      await this.cleanDownloads(name);
      if (this.userCheck && this.skipped===v) {
        this.skipped='';
        await this.save();
      }
      const file=path.join(this.directory,name);
      const cached=await fs.lstat(file).catch(()=>null);
      if (!this.closed && this.skipped!==v && cached) {
        try {
          // Avoid re-reading a large package at every periodic poll. Always
          // recheck the file against a fresh release digest before installing.
          if (this.userCheck || old.phase!=='ready' || previous?.sha256!==target.sha256 ||
              previous?.name!==name || !cached.isFile() || cached.size!==target.size)
            await verifyFile(file,target);
          this.publish({phase:'ready',...this.statsFor(target)});
          return;
        } catch { await fs.unlink(file).catch(()=>{}); }
      }
      this.publish({phase:'available'});
      if (this.skipped!==v && this.paused!==v && this.autoDownload && !this.closed) this.startDownload();
    } catch (error) {
      this.failures++;
      const code=reason(error,'unavailable');
      if (['missing-asset','invalid','manual'].includes(code)) this.target=null;
      if (!this.userCheck && this.target && ['available','ready'].includes(old.phase)) this.publish(old);
      else this.publish({phase:'error',reason:code,retry:'check'});
    }
  }

  statsFor(target) {
    if (this.lastTransfer?.sha256!==target.sha256) return {};
    const {transferMode,downloadedBytes,resumedBytes}=this.lastTransfer;
    return {transferMode,downloadedBytes,resumedBytes,downloadSize:downloadedBytes,received:target.size};
  }

  startDownload() {
    if (this.transfer || this.install || this.closed) return;
    const target=this.target;
    this.skipped='';
    this.paused='';
    const controller=this.transfer=new AbortController();
    this.publish({phase:'downloading',received:0});
    let last=0,stats={};
    this.pendingDownload=this.ensureCache().then(()=>downloadAsset({fetchImpl:this.fetchImpl,target,directory:this.directory,signal:controller.signal,
      legacyMac:legacyMacBase({kind:this.kind,current:this.env.currentVersion,directory:this.directory,target,
        receipt:this.lastTransfer?.sha256,fetchImpl:this.fetchImpl,migrate:this.migrateMacBase,
        preparing:()=>this.publish({phase:'migrating',...stats})}),
      validateCache:()=>this.ensureCache(),
      progress:(received,details)=>{
        const changed=stats.transferMode!==details.transferMode || stats.resumedBytes!==details.resumedBytes;
        stats=details;
        if (!changed && Date.now()-last<160 && received<target.size) return;
        last=Date.now();
        this.publish({phase:'downloading',received,...stats});
      },
      verifying:()=>this.publish({phase:'verifying',received:target.size,...stats}),
    })).then(()=>{
      this.lastTransfer={sha256:target.sha256,transferMode:stats.transferMode,
        downloadedBytes:stats.downloadedBytes,resumedBytes:stats.resumedBytes};
      this.publish({phase:'ready',received:target.size,...stats});
    },error=>{
      if (controller.signal.aborted) this.publish({phase:'available'});
      else {
        this.paused=target.version;
        this.publish({phase:'error',reason:reason(error,'download'),retry:'download'});
      }
    }).finally(()=>{
      this.transfer=null;
      this.schedule();
      return this.save().catch(()=>{});
    });
  }

  async apply() {
    const {version:v,name,sha256}=this.target;
    this.publish({phase:'installing'});
    let prepared;
    try {
      // A release can be withdrawn or replaced after it has been downloaded.
      await this.ensureCache();
      const fresh=await this.latest();
      if (!fresh || fresh.sha256!==sha256 || fresh.name!==name) {
        this.target=null;
        return this.publish({phase:'error',reason:'unavailable',retry:'check'});
      }
      const file=path.join(this.directory,name);
      try { await verifyFile(file,fresh); }
      catch {
        await fs.unlink(file).catch(()=>{});
        return this.publish({phase:'error',reason:'integrity',retry:'download'});
      }
      const readyFile=this.marker(v);
      await fs.rm(readyFile,{force:true});
      if (this.closed) return;
      prepared=await this.prepare({...this.env,kind:this.kind,file,version:v,sha256,readyFile});
      if (!this.closed && await this.restart(prepared,v)) {
        prepared=null; // Ownership passed to the external installer.
        return;
      }
      this.publish({phase:'ready',...this.statsFor(this.target)});
    } catch (error) {
      const code=reason(error,'install');
      this.publish({phase:'error',reason:code,retry:code==='integrity'?'download':'install'});
    } finally { await prepared?.dispose?.().catch(()=>{}); }
  }

  async close() {
    this.closed=true;
    clearTimeout(this.timer);
    this.transfer?.abort();
    await this.pendingDownload;
    await this.prefs.pending;
  }
}

module.exports={ClientUpdates,packageKind,cachedPackage};

'use strict';

const {randomUUID} = require('node:crypto');
const {JsonFile} = require('./storage.cjs');

const captionHeight = 38;
const compactInset = 10;
const compactReach = 24;

// Each workspace has its own renderer and selection. Quick Chat and Mini
// share one renderer so switching presentation never restarts a turn.
class WorkspaceWindows {
  constructor({BrowserWindow,screen,preload,url,settingsFile,canHideMain,ownsRun,onCrash,onClose,onQuit,onHide,onStartup,onFocus,platform = process.platform}) {
    Object.assign(this,{BrowserWindow,screen,preload,url,canHideMain,ownsRun,onCrash,onClose,onQuit,onHide,onStartup,onFocus,platform});
    this.file = new JsonFile(settingsFile);
    this.entries = new Map();
    this.view = {};
    this.exiting = false;
  }

  async init() {
    this.view = await this.file.read() || {};
  }

  record(contents) { return this.entries.get(contents?.id); }
  byKey(key) { return [...this.entries.values()].find(item => item.key === key); }
  all() { return [...this.entries.values()]; }
  isReading(chatId) {
    return this.all().some(({selected,ready,win}) => selected === chatId && ready && !win.isDestroyed() &&
      win.isVisible() && !win.isMinimized() && win.isFocused());
  }

  select(entry, id) {
    if (typeof id !== 'string' || !id || id.length > 200 || /[\x00-\x1f]/.test(id)) return;
    entry.selected = id;
    if (['main','quick'].includes(entry.key) && this.view[entry.key] !== id) {
      this.view[entry.key] = id;
      return this.file.write(this.view);
    }
  }

  info(entry) {
    return {kind:entry.kind,windowKey:entry.key,initialChatId:entry.initial || null,detachedTab:entry.detached?.tab,
      ...(entry.key === 'quick' && {dock:entry.dock})};
  }

  caption(entry,dark,contrast) {
    if (!entry.overlay || entry.win.isDestroyed()) return;
    const symbolColor = contrast ? (dark ? '#ffffff' : '#000000') : (dark ? '#ebeeec' : '#293330');
    entry.win.setTitleBarOverlay({height:captionHeight,color:'#00000000',symbolColor});
  }

  ready(entry) {
    if (entry.win.isDestroyed() || this.entries.get(entry.id) !== entry) return;
    entry.ready = true;
    if (entry.preserveVisibility) entry.pendingShow = false;
    this.present(entry);
    entry.preserveVisibility = false;
    if (this.onFocus && entry.win.isFocused()) this.onFocus(entry);
    // A peer may have saved a turn between this renderer's first read and
    // subscription. Pull the current snapshot before handling new navigation.
    entry.win.webContents.send('state:changed');
    for (const action of entry.queue.splice(0)) this.navigate(entry,action);
    entry.tabReady?.(true);
  }

  navigate(entry,action) {
    if (entry.win.isDestroyed() || (action.type === 'focus' && entry.kind === 'mini')) return;
    if (!entry.ready) entry.queue.push(action);
    else entry.win.webContents.send('desktop:navigate',action);
  }

  pinCompact(entry) {
    const win = entry.win;
    if (this.platform !== 'win32' || entry.key !== 'quick' || this.exiting || entry.closing ||
        win.isDestroyed() || this.entries.get(entry.id) !== entry || win.isAlwaysOnTop()) return;
    // Electron places floating windows immediately below the Windows taskbar.
    // If that also clears WS_EX_TOPMOST, its next band keeps the native flag.
    win.setAlwaysOnTop(true,'floating');
    if (!win.isAlwaysOnTop()) win.setAlwaysOnTop(true,'pop-up-menu');
  }

  placeCompact(entry,side,area) {
    const win = entry.win;
    const bounds = win.getBounds();
    area ??= this.screen.getDisplayMatching(bounds).workArea;
    if (entry.dock !== side) {
      entry.dock = side;
      this.navigate(entry,{type:'compactDock',side});
    }
    if (!side) return;
    const inset = Math.min(compactInset,Math.max(0,Math.floor((area.width-bounds.width)/2)));
    const x = side === 'left' ? area.x+inset : Math.max(area.x,area.x+area.width-bounds.width-inset);
    const y = Math.max(area.y,Math.min(bounds.y,area.y+area.height-bounds.height));
    if (Math.abs(bounds.x-x) > 1 || Math.abs(bounds.y-y) > 1) win.setPosition(x,y);
  }

  detectCompactDock(entry) {
    if (!entry.presented || entry.closing || entry.win.isDestroyed() || entry.win.isMinimized() || !entry.win.isVisible()) return;
    const bounds = entry.win.getBounds();
    const {workArea} = this.screen.getDisplayMatching(bounds);
    const left = Math.abs(bounds.x-workArea.x);
    const right = Math.abs(workArea.x+workArea.width-bounds.x-bounds.width);
    const side = Math.min(left,right) <= compactReach ? (left <= right ? 'left' : 'right') : null;
    this.placeCompact(entry,side,workArea);
  }

  present(entry) {
    const startup = entry.key === 'main' && !entry.presented;
    if (!entry.pendingShow || !entry.painted || (!entry.ready && !startup) || entry.closing || entry.preserveVisibility ||
        this.exiting || entry.win.isDestroyed() || this.entries.get(entry.id) !== entry) return;
    entry.pendingShow = false;
    entry.presented = true;
    const win = entry.win;
    if (!entry.ready) this.onStartup?.(entry);
    if (entry.kind === 'mini') {
      // On Windows showInactive also restores an iconic window without taking
      // foreground ownership. An explicit restore() here would activate it.
      win.showInactive();
    } else {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    this.pinCompact(entry);
  }

  show(kind = 'main', action, detached) {
    if (this.exiting) return;
    const compact = kind === 'quick' || kind === 'mini';
    const key = compact ? 'quick' : kind === 'window' ? randomUUID() : 'main';
    let entry = this.byKey(key);
    if (!entry) {
      const initial = action?.type === 'chat' ? action.chatId : this.view[key] || null;
      entry = this.create(key,kind,initial,detached);
      if (action?.type === 'chat') action = null; // Consumed once via initialChatId at boot.
      if (!action && compact && !initial) action = {type:'new'};
    } else if (entry.kind !== kind && compact) {
      const dock = entry.dock;
      const area = dock && this.screen.getDisplayMatching(entry.win.getBounds()).workArea;
      entry.kind = kind;
      entry.win.setMinimumSize(...(kind === 'mini' ? [340,290] : [420,400]));
      entry.win.setSize(...(kind === 'mini' ? [440,380] : [650,595]));
      if (dock) this.placeCompact(entry,dock,area);
      this.navigate(entry,{type:'mode',kind});
    }
    if (action) this.navigate(entry,action);
    else this.navigate(entry,{type:'focus'});
    entry.closing = false;
    entry.preserveVisibility = false;
    entry.pendingShow = true;
    this.present(entry);
    return entry;
  }

  create(key,kind,initial,detached) {
    const compact = key === 'quick', mini = kind === 'mini';
    const overlay = !compact && this.platform === 'win32';
    const win = new this.BrowserWindow({
      title:compact ? (mini ? 'CogniX Mini' : 'CogniX Quick Chat') : 'CogniX',
      icon:require('./windows-entries.cjs').iconFile,
      width:mini ? 440 : compact ? 650 : 1250, height:mini ? 380 : compact ? 595 : 850,
      minWidth:mini ? 340 : compact ? 420 : 720, minHeight:mini ? 290 : compact ? 400 : 540,
      alwaysOnTop:compact, backgroundColor:'#f9f9f7',autoHideMenuBar:true,show:false,
      ...(overlay && {titleBarStyle:'hidden',titleBarOverlay:{height:captionHeight,color:'#00000000',symbolColor:'#293330'}}),
      webPreferences:{preload:this.preload,contextIsolation:true,sandbox:true,
        nodeIntegration:false,webSecurity:true,webviewTag:false,backgroundThrottling:false},
    });
    const contents = win.webContents;
    const id = contents.id;
    const entry = {id,key,kind,win,initial,detached,overlay,dock:null,selected:initial,ready:false,painted:false,pendingShow:false,queue:[],closing:false,flush:null};
    this.entries.set(id,entry);
    this.pinCompact(entry);
    contents.setWindowOpenHandler(() => ({action:'deny'}));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
    const closePrivateView = () => {
      if (entry.ready && !contents.isDestroyed() && !contents.isCrashed())
        contents.send('desktop:navigate',{type:'endVault'});
    };
    win.on('hide',closePrivateView);
    win.on('minimize',closePrivateView);
    const checkPin = () => this.pinCompact(entry);
    win.on('show',checkPin);
    win.on('restore',checkPin);
    win.on('blur',checkPin);
    win.on('focus',() => {if (entry.ready) this.onFocus?.(entry);});
    if (compact && this.screen) {
      win.on('moved',() => this.detectCompactDock(entry));
      win.on('resized',() => {
        if (entry.dock && !entry.closing && !win.isMinimized()) this.placeCompact(entry,entry.dock);
      });
    }
    contents.on('render-process-gone', () => {
      entry.ready = false;
      entry.flush?.finish(false);
      void this.onCrash(entry);
    });
    win.once('ready-to-show', () => {
      entry.painted = true;
      this.present(entry);
    });
    win.on('close', event => {
      if (this.exiting) return;
      event.preventDefault();
      if (!this.canHideMain() && (key === 'main' || (compact && !this.hasOtherWindow(entry)))) {
        this.onQuit(); return;
      }
      this.hide(entry);
    });
    win.on('closed', () => {
      entry.flush?.finish(false);
      entry.tabReady?.(false);
      entry.tabDock?.finish(false);
      this.entries.delete(id);
      this.onClose(entry);
    });
    win.loadURL(this.url).catch(() => { if (!win.isDestroyed()) win.destroy(); });
    return entry;
  }

  waitForTabReady(entry) {
    if (entry.ready) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = setTimeout(() => entry.tabReady(false),10000);
      entry.tabReady = ok => {clearTimeout(timer);entry.tabReady = null;resolve(ok);};
    });
  }

  returnTab(source,tab) {
    const origin = source.detached;
    const parent = this.byKey(origin.origin) || this.show('main');
    if (parent.tabDock || parent.win.isDestroyed()) throw new Error('原窗口正在处理另一个标签，请重试。');
    return new Promise(resolve => {
      const token = randomUUID();
      const timer = setTimeout(() => finish(false),10000);
      function finish(ok) {
        clearTimeout(timer);
        parent.tabDock = null;
        resolve(ok);
      }
      parent.tabDock = {token,finish};
      this.navigate(parent,{type:'dockTab',token,tab,index:origin.index,before:origin.before,after:origin.after});
    }).then(ok => {
      if (ok && !parent.win.isDestroyed()) {
        parent.closing = false;
        parent.pendingShow = true;
        this.present(parent);
      }
      return ok;
    });
  }

  hide(entry) {
    entry.closing = true;
    entry.pendingShow = false;
    this.onHide?.(entry);
    entry.win.hide();
    // Independent windows retire after their last reply is safely committed.
    // The reusable compact window stays alive with its attachments and draft.
    if (entry.kind === 'window') void this.retireHidden(entry);
    else void this.flush(entry);
  }

  hasOtherWindow(entry) {
    return this.all().some(other => other !== entry && !other.closing && !other.win.isDestroyed() &&
      (other.pendingShow || other.win.isVisible() || other.win.isMinimized()));
  }

  async retireHidden(entry) {
    if (!entry.closing || entry.kind !== 'window' || this.ownsRun(entry.id)) return;
    const saved = await this.flush(entry);
    if (saved && entry.closing && !entry.win.isDestroyed() && !this.ownsRun(entry.id)) entry.win.destroy();
  }

  flush(entry,purpose) {
    const contents = entry.win.isDestroyed() ? null : entry.win.webContents;
    if (!entry.ready || !contents || contents.isCrashed()) return Promise.resolve(true);
    if (entry.flush) {
      if (purpose && purpose !== entry.flush.purpose)
        return entry.flush.promise.then(ok => ok && this.flush(entry,purpose));
      return entry.flush.promise;
    }
    const token = randomUUID();
    let finish;
    const promise = new Promise(resolve => {finish = resolve;});
    const timer = setTimeout(() => entry.flush?.finish(false),10000);
    entry.flush = {token,promise,purpose,finish(ok) {clearTimeout(timer);entry.flush = null;finish(ok);}};
    contents.send('state:flush',token,purpose);
    return promise;
  }

  flushed(contents, token, success) {
    const job = this.record(contents)?.flush;
    if (job?.token === token) job.finish(success === true);
  }
}

module.exports = {WorkspaceWindows};

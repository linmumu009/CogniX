'use strict';

const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {pathToFileURL} = require('node:url');
const {BrowserData,emptyData,pageReference,webURL} = require('./browser-data.cjs');
const {brandIcon,defaultBrand,setWindowBrand} = require('./brand.cjs');

const shellFile = path.join(__dirname,'browser-shell.html');
const shellURL = pathToFileURL(shellFile).href;
const locked = {sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:false,
  nodeIntegrationInWorker:false,allowRunningInsecureContent:false,webSecurity:true,webviewTag:false,devTools:false};
const normalPartition = 'persist:cognix-browser';
const originOf = url => {try {return new URL(webURL(url)).origin;} catch {return ''; } };
const selectedText = "String(window.getSelection() || '').trim().slice(0,16000)";
const visibleText = "(document.body?.innerText || '').trim().slice(0,16000)";

class ResearchBrowser {
  constructor({electron,dataDirectory,onReference,english = () => false}) {
    this.e = electron;
    this.onReference = onReference;
    this.english = english;
    this.data = new BrowserData(dataDirectory);
    this.loaded = this.data.load();
    this.loaded.catch(() => {}); // A damaged browser index is reported when opened.
    this.rooms = new Map();
    this.pages = new Map();
    this.sessions = new Map();
    this.activeDownloads = new Map();
    this.dataEpoch = 0;
    this.appearance = {theme:'system',contrast:'system',motion:'system',fontPreset:'modern',brandPreset:defaultBrand,brandDark:false,zoom:1};
    electron.ipcMain.handle('browser:action',(event,op) => {
      const room = this.rooms.get(event.sender.id);
      if (!room || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== shellURL)
        throw new Error('无效的浏览器请求。');
      return this.action(room,op);
    });
  }

  async open({ownerId,chatId,temporary = false,url}) {
    if (url) url = webURL(url);
    await this.loaded;
    if (this.clearing) throw new Error('正在清理浏览数据。');
    let room = [...this.rooms.values()].find(r => r.ownerId === ownerId && r.chatId === chatId && r.temporary === temporary);
    if (room) {
      if (url) {
        const found = [...room.tabs.values()].find(tab => tab.url === url);
        if (found) this.activate(room,found); else this.addTab(room,url);
      }
      room.win.show(); room.win.focus(); this.publish(room); return;
    }
    const icon = brandIcon(this.appearance.brandPreset,this.appearance.brandDark);
    const win = new this.e.BrowserWindow({title:'CogniX · '+(this.english()?'Browser':'网页浏览器'),
      width:1060,height:760,minWidth:660,minHeight:420,show:false,autoHideMenuBar:true,
      icon,
      webPreferences:{...locked,partition:'cognix-browser-chrome',preload:path.join(__dirname,'browser-preload.cjs')}});
    setWindowBrand(win,icon,this.e.app);
    const shell = win.webContents, id = shell.id;
    const data = temporary ? new BrowserData() : this.data;
    const partition = temporary ? 'cognix-private-'+randomUUID() : normalPartition;
    room = {ownerId,chatId,temporary,partition,data,win,id,tabs:new Map(),active:null,top:117,side:0};
    this.rooms.set(id,room);
    this.configureSession(partition,data);
    shell.setWindowOpenHandler(() => ({action:'deny'}));
    shell.on('will-navigate',e => e.preventDefault());
    shell.on('will-redirect',e => e.preventDefault());
    shell.on('will-attach-webview',e => e.preventDefault());
    win.on('resize',() => this.layout(room));
    win.on('closed',() => {
      this.rooms.delete(id);
      for (const tab of room.tabs.values()) this.destroyPage(tab);
      if (temporary) {
        void this.e.session.fromPartition(partition).clearStorageData().catch(()=>{});
        this.detachSession(partition);
        for (const job of this.activeDownloads.values()) if (job.room === room) job.item.cancel();
      }
    });
    try {
      await win.loadFile(shellFile);
      if (win.isDestroyed()) return;
      shell.setZoomFactor(this.appearance.zoom);
      const restored = !temporary && data.value.sessions.find(item => item.chatId === chatId);
      const urls = Array.isArray(restored?.urls) ? restored.urls.filter(originOf).slice(0,20) : [];
      for (const href of urls) this.addTab(room,href,false);
      if (url && !urls.includes(url)) this.addTab(room,url);
      else if (room.tabs.size) this.activate(room,[...room.tabs.values()].find(t => t.url === (url || restored.current)) || [...room.tabs.values()][0]);
      else this.addTab(room,'');
      this.publish(room); win.show(); win.focus();
    } catch (error) {if (!win.isDestroyed()) win.destroy(); throw error;}
  }

  configureSession(partition,data) {
    if (this.sessions.has(partition)) return;
    const ses = this.e.session.fromPartition(partition);
    const allowed = (wc,permission,requesting,details) => {
      if (['media','display-capture','speaker-selection'].includes(permission)) return false;
      const tab = wc && this.pages.get(wc.id);
      const origin = originOf(requesting);
      return Boolean(tab && tab.room.active === tab.id && !tab.failed && origin && origin === originOf(wc.getURL()) &&
        details?.isMainFrame !== false && data.allowed(origin,permission));
    };
    ses.setPermissionRequestHandler((wc,permission,cb,details) => cb(allowed(wc,permission,details.requestingUrl,details)));
    ses.setPermissionCheckHandler((wc,permission,origin,details) => {
      if (wc || permission!=='notifications') return allowed(wc,permission,origin,details);
      // Chromium can check notification status without a WebContents. Limit
      // that case to an open top-level page in the same browsing partition.
      return [...this.pages.values()].some(tab => tab.room.data===data &&
        allowed(tab.view.webContents,permission,origin,details));
    });
    ses.setDevicePermissionHandler(() => false);
    ses.setDisplayMediaRequestHandler((_request,callback) => callback({}));
    ses.webRequest.onBeforeRequest((req,cb) => {
      // The privileged workbench protocol and local files are never fetched by a browsing partition.
      const safe = /^(?:https?|wss?):/i.test(req.url) || (req.resourceType !== 'mainFrame' && /^(?:data|blob|about):/i.test(req.url));
      cb({cancel:!safe});
    });
    const download = (event,item,wc) => {
      const tab = wc && this.pages.get(wc.id);
      if (!tab || !originOf(item.getURL()) || tab.room.win.isDestroyed()) {event.preventDefault();return;}
      const room = tab.room;
      const name = path.basename(item.getFilename()).replace(/[<>:"|?*\x00-\x1f]/g,'_') || 'download';
      const destination = this.e.dialog.showSaveDialogSync(room.win,{title:this.english()?'Save download':'保存下载',
        defaultPath:path.join(this.e.app.getPath('downloads'),name)});
      if (!destination || room.win.isDestroyed()) {event.preventDefault();return;}
      item.setSavePath(destination);
      const id = randomUUID(), record = {id,name,url:item.getURL(),at:Date.now(),path:destination,state:'progressing'};
      const epoch=this.dataEpoch;
      this.activeDownloads.set(id,{room,item,record});
      this.background(room,room.data.download(record));
      item.once('done',(_event,state) => {
        this.activeDownloads.delete(id);
        if (room.temporary && room.win.isDestroyed()) return;
        if (this.clearing || this.disposed || this.dataEpoch!==epoch) return;
        this.background(room,room.data.download({...record,state}));
      });
    };
    ses.on('will-download',download);
    this.sessions.set(partition,{ses,download});
  }
  detachSession(partition) {
    const item = this.sessions.get(partition);
    if (!item) return;
    item.ses.removeListener('will-download',item.download);
    item.ses.setPermissionCheckHandler(()=>false);item.ses.setPermissionRequestHandler((_wc,_key,cb)=>cb(false));
    item.ses.setDevicePermissionHandler(()=>false);item.ses.setDisplayMediaRequestHandler((_r,cb)=>cb({}));
    item.ses.webRequest.onBeforeRequest((_req,cb)=>cb({cancel:true}));
    this.sessions.delete(partition);
  }
  addTab(room,url,activate = true) {
    if (room.tabs.size >= 24) throw new Error('最多可同时打开 24 个标签。');
    const tab = {room,id:randomUUID(),url,title:'',view:null,failed:'',loading:false,epoch:0,grant:null};
    room.tabs.set(tab.id,tab);
    if (activate) this.activate(room,tab);
    return tab;
  }
  activate(room,tab) {
    const old = room.tabs.get(room.active);
    if (old !== tab && old) {
      this.revoke(old);
      if (old.view) room.win.contentView.removeChildView(old.view);
    }
    room.active = tab.id;
    if (!tab.view && tab.url) this.createPage(tab);
    if (tab.view) room.win.contentView.addChildView(tab.view);
    this.remember(room); this.publish(room);
  }
  setAppearance(next) {
    const previous = this.appearance;
    if (Object.keys(next).every(key=>next[key]===previous[key])) return;
    this.appearance = next;
    const icon = brandIcon(next.brandPreset,next.brandDark);
    const iconChanged = icon !== brandIcon(previous.brandPreset,previous.brandDark);
    for (const room of this.rooms.values()) {
      if (room.win.isDestroyed()) continue;
      if (iconChanged) setWindowBrand(room.win,icon,this.e.app);
      if (previous.zoom!==next.zoom) room.win.webContents.setZoomFactor(next.zoom);
      this.publish(room);
    }
  }
  layout(room) {
    const tab = room.tabs.get(room.active);
    if (room.win.isDestroyed() || !tab?.view) return;
    const [width,height] = room.win.getContentSize();
    const zoom = room.win.webContents.getZoomFactor();
    const top = Math.min(height-1,Math.ceil(room.top*zoom));
    const side = Math.min(width-1,Math.ceil(room.side*zoom));
    tab.view.setBounds({x:0,y:top,width:width-side,height:height-top});
    tab.view.setVisible(this.pageState(tab).live);
  }
  createPage(tab) {
    const room = tab.room;
    const view = new this.e.WebContentsView({webPreferences:{...locked,partition:room.partition,
      navigateOnDragDrop:false,disableDialogs:true}});
    tab.view = view;
    const wc = view.webContents; this.pages.set(wc.id,tab);
    wc.on('before-input-event',(event,input) => {
      if (room.active!==tab.id || input.type!=='keyDown' || !input.control || input.alt || input.shift || input.key.toLowerCase()!=='l') return;
      event.preventDefault();
      room.win.webContents.focus();
      room.win.webContents.send('browser:address-focus');
    });
    const guard = event => {
      if (originOf(event.url) || (!event.isMainFrame && /^about:(blank|srcdoc)$/.test(event.url))) return;
      event.preventDefault();
    };
    wc.on('will-frame-navigate',guard);wc.on('will-redirect',guard);
    wc.on('will-attach-webview',e=>e.preventDefault());
    wc.on('content-bounds-updated',e=>e.preventDefault());
    wc.setWindowOpenHandler(({url}) => {
      if (originOf(url) && this.pages.has(wc.id) && room.active === tab.id && room.tabs.size < 24)
        this.addTab(room,webURL(url));
      return {action:'deny'};
    });
    wc.on('did-start-navigation',event => {
      if (event.isMainFrame) {
        tab.epoch++;this.revoke(tab);tab.failed = '';
        if (!event.isSameDocument) tab.loading = true;
        this.publish(room);
      }
    });
    const visited = url => {
      if (!originOf(url)) return;
      tab.url = webURL(url);tab.title = wc.getTitle().slice(0,180);
      this.remember(room); this.publish(room);
      this.background(room,room.data.visit(tab.url,tab.title));
    };
    wc.on('did-navigate',(_event,url) => visited(url));
    wc.on('did-navigate-in-page',(_event,url,main) => {if (main) visited(url);});
    wc.on('page-title-updated',(_e,title) => {tab.title = title.slice(0,180);this.publish(room);});
    wc.on('did-finish-load',() => {if (originOf(wc.getURL())) this.background(room,room.data.visit(tab.url,wc.getTitle().slice(0,180)));});
    wc.on('did-stop-loading',() => {tab.loading=false;this.publish(room);});
    wc.on('did-fail-load',(_e,code,description,url,main) => {
      if (main && code !== -3) {tab.loading=false;tab.failed = description;this.revoke(tab);if (originOf(url)) tab.url=url;this.publish(room);}
    });
    wc.on('render-process-gone',() => {tab.loading=false;tab.failed='页面进程已停止，请重新加载。';this.revoke(tab);this.publish(room);});
    wc.on('context-menu',(_event,p) => {
      const template = [];
      if (p.selectionText) template.push({label:this.english()?'Copy selection':'复制选文',click:()=>wc.copy()});
      if (originOf(p.linkURL)) template.push({label:this.english()?'Open link in new tab':'在新标签打开链接',
        click:()=>{if (room.tabs.size < 24) this.addTab(room,webURL(p.linkURL));}});
      if (template.length) this.e.Menu.buildFromTemplate(template).popup({window:room.win});
    });
    if (tab.url) this.load(tab,tab.url);
  }
  load(tab,url) {
    tab.url = webURL(url);tab.failed='';tab.loading=true;this.revoke(tab);tab.epoch++;
    if (!tab.view) {this.createPage(tab);this.activate(tab.room,tab);return;}
    const load=tab.view.webContents.loadURL(tab.url);
    this.publish(tab.room);
    load.catch(error => {
      if (tab.view && !tab.view.webContents.isDestroyed() && tab.url===url && error.code !== 'ERR_ABORTED' && error.errno !== -3) {
        tab.loading=false;tab.failed ||= error.code || error.message;this.publish(tab.room);
      }
    });
  }
  destroyPage(tab) {
    this.revoke(tab);tab.epoch++;
    if (tab.view && !tab.view.webContents.isDestroyed()) {
      this.pages.delete(tab.view.webContents.id);tab.view.webContents.close({waitForBeforeUnload:false});
    }
    tab.view=null;
  }
  remember(room) {
    if (room.temporary || this.clearing || this.disposed) return;
    const urls = [...room.tabs.values()].map(tab => tab.url).filter(Boolean);
    const current = room.tabs.get(room.active)?.url || '';
    this.background(room,room.data.session(room.chatId,urls,current));
  }
  background(room,op) {
    op.then(()=>this.publishRoomData(room.data),e=>this.publish(room,e.message));
  }
  publishRoomData(data) {for (const room of this.rooms.values()) if (room.data===data) this.publish(room);}
  publish(room,error) {
    if (!room.win.isDestroyed() && room.win.webContents.getURL() === shellURL) {
      this.layout(room);
      room.win.webContents.send('browser:state',this.info(room),error);
    }
  }
  pageState(tab) {
    const wc = tab?.view?.webContents;
    const available = wc && !wc.isDestroyed() && !wc.isCrashed();
    const loading = Boolean(available && !tab.failed && (tab.loading || wc.isLoadingMainFrame()));
    const live = Boolean(available && !tab.failed && !loading && originOf(wc.getURL()));
    return {loading,live};
  }
  info(room) {
    const tab = room.tabs.get(room.active);
    const wc = tab?.view?.webContents;
    const nav = wc && !wc.isDestroyed() && wc.navigationHistory;
    const catalog = room.data.value;
    const origin = originOf(tab?.url);
    return {english:this.english(),temporary:room.temporary,appearance:this.appearance,
      tabs:[...room.tabs.values()].map(t=>({id:t.id,url:t.url,title:t.title,failed:Boolean(t.failed),loading:this.pageState(t).loading})),
      active:room.active,url:tab?.url || '',origin,failed:tab?.failed || '',...this.pageState(tab),
      back:Boolean(nav?.canGoBack()),forward:Boolean(nav?.canGoForward()),grant:Boolean(tab?.grant),
      bookmarked:catalog.bookmarks.some(x=>x.url===tab?.url),permissions:catalog.sites.filter(x=>x.origin===origin).map(x=>x.permission),
      bookmarks:catalog.bookmarks,history:catalog.history,notes:catalog.notes,downloads:catalog.downloads};
  }
  async capture(tab,readBody = false) {
    const wc = tab?.view?.webContents;
    if (!wc || wc.isDestroyed() || wc.isCrashed() || wc.isLoadingMainFrame() || tab.failed || !originOf(wc.getURL()))
      throw new Error('请先打开并加载网页。');
    const url = wc.getURL(), epoch=tab.epoch;
    // Fixed expressions in an isolated world. Remote content never receives an IPC bridge.
    const code = readBody ? '('+selectedText+') || '+visibleText : selectedText;
    const text = await wc.executeJavaScriptInIsolatedWorld(234,[{code}]);
    if (tab.epoch!==epoch || wc.isDestroyed() || wc.getURL()!==url || wc.isLoadingMainFrame()) throw new Error('网页已改变，请重试。');
    return {url:webURL(url),title:wc.getTitle().slice(0,180),text};
  }
  grants({ownerId,chatId}) {
    const out=[];
    for (const room of this.rooms.values()) {
      if (room.ownerId!==ownerId || room.chatId!==chatId) continue;
      const tab=room.tabs.get(room.active);
      if (tab?.grant && this.eligible(tab,tab.grant.origin)) out.push({tabId:tab.id,origin:tab.grant.origin,
        grantId:tab.grant.id,title:tab.title,url:tab.url});
    }
    return out;
  }
  eligible(tab,origin) {
    const wc=tab?.view?.webContents;
    return Boolean(tab?.grant && tab.grant.origin===origin && tab.room.active===tab.id && wc && !wc.isDestroyed() &&
      !wc.isCrashed() && !wc.isLoadingMainFrame() && !tab.failed && originOf(wc.getURL())===origin);
  }
  revoke(tab) {
    tab.grant=null;
    if (tab.search) {
      tab.search.cancel?.();tab.search=null;
      const wc=tab.view?.webContents;
      if (wc && !wc.isDestroyed() && !wc.isCrashed()) wc.stopFindInPage('clearSelection');
    }
  }
  findText(tab,phrase) {
    const wc=tab.view.webContents;
    if (tab.search) {
      tab.search.cancel?.();wc.stopFindInPage('clearSelection');
    }
    const search={};tab.search=search;
    return new Promise((resolve,reject) => {
      let id;
      const finish=(err,matches) => {
        wc.removeListener('found-in-page',onResult);clearTimeout(timer);delete search.cancel;
        if (err) reject(err);else resolve(matches);
      };
      const onResult=(_event,result) => {
        if (result.requestId===id && result.finalUpdate) finish(null,result.matches);
      };
      const timer=setTimeout(()=>finish(new Error('本页文字定位超时，请重试。')),6000);
      search.cancel=()=>finish(new Error('本页文字定位已取消。'));
      wc.on('found-in-page',onResult);
      try {id=wc.findInPage(phrase,{matchCase:false,forward:true,findNext:false});}
      catch(error){finish(error);}
    });
  }
  async read({ownerId,chatId,tabId,origin,findText,grantId}) {
    const room=[...this.rooms.values()].find(r=>r.ownerId===ownerId && r.chatId===chatId && r.active===tabId);
    const tab=room?.tabs.get(tabId);
    if (!this.eligible(tab,origin) || (grantId!==undefined && grantId!==tab.grant.id))
      throw new Error('当前标签没有网页读取授权。');
    const grant=tab.grant;
    const result=await this.capture(tab,true);
    if (tab.grant!==grant || !this.eligible(tab,origin)) throw new Error('网页读取授权已关闭。');
    if (findText!==undefined) {
      if (typeof findText!=='string' || !findText.trim() || findText.length>200 || /[\x00-\x1f\x7f-\x9f]/.test(findText))
        throw new Error('请提供 1 至 200 个字符的查找文字。');
      result.findText=findText;result.matches=await this.findText(tab,findText);
      if (tab.grant!==grant || !this.eligible(tab,origin)) throw new Error('网页读取授权已关闭。');
    }
    return result;
  }
  async action(room,op) {
    if (!op || typeof op.type!=='string' || this.clearing) throw new Error('无效的浏览器操作。');
    const tab=room.tabs.get(room.active), data=room.data;
    switch (op.type) {
    case 'info':return this.info(room);
    case 'layout':
      if (Number.isFinite(op.top) && Number.isFinite(op.side)) {
        room.top=Math.max(72,Math.min(240,Math.ceil(op.top)));
        room.side=Math.max(0,Math.min(500,Math.ceil(op.side)));this.layout(room);
      }
      return;
    case 'new':this.addTab(room,op.url ? webURL(op.url) : '');break;
    case 'select':if (room.tabs.has(op.id)) this.activate(room,room.tabs.get(op.id));break;
    case 'close':{
      const item=room.tabs.get(op.id);
      if (!item) return;
      if (item.view && item===tab) room.win.contentView.removeChildView(item.view);
      this.destroyPage(item);room.tabs.delete(item.id);
      if (item===tab && room.tabs.size) this.activate(room,[...room.tabs.values()].at(-1));
      if (!room.tabs.size) this.addTab(room,'');
      this.remember(room);break;
    }
    case 'navigate':this.load(tab,webURL(op.url));break;
    case 'back':if (tab?.view?.webContents.navigationHistory.canGoBack()) tab.view.webContents.navigationHistory.goBack();break;
    case 'forward':if (tab?.view?.webContents.navigationHistory.canGoForward()) tab.view.webContents.navigationHistory.goForward();break;
    case 'reload':if (tab?.url) this.load(tab,tab.url);break;
    case 'bookmark':await data.bookmark(webURL(tab.url),tab.title);break;
    case 'removeBookmark':await data.change(d=>{d.bookmarks=d.bookmarks.filter(row=>row.url!==op.url);});break;
    case 'clearHistory':await data.change(d=>{d.history=[];});break;
    case 'note':{
      const snap=await this.capture(tab);
      await data.note(snap.url,snap.title,snap.text,op.body);break;
    }
    case 'removeNote':await data.change(d=>{d.notes=d.notes.filter(x=>x.id!==op.id);});break;
    case 'referenceNote':{
      const n=data.value.notes.find(row=>row.id===op.id);
      if (!n) throw new Error('此批注已移除。');
      const source=[n.excerpt,'用户批注：'+n.body].filter(Boolean).join('\n\n');
      await this.onReference({ownerId:room.ownerId,chatId:room.chatId,temporary:room.temporary,
        attachment:pageReference(n.url,n.title,source)});
      break;
    }
    case 'permission':
      if (!op.origin || op.origin !== originOf(tab?.view?.webContents.getURL())) throw new Error('网页已改变，请重试。');
      await data.site(op.origin,op.permission,op.allow);break;
    case 'grant':
      if (op.allow === false) {if (tab) this.revoke(tab);break;}
      if (op.allow !== true || room.temporary || op.tabId!==tab?.id || !op.origin || op.origin!==originOf(tab.view?.webContents.getURL()) ||
          !this.info(room).live) throw new Error('网页已改变，请重试。');
      this.revoke(tab);tab.grant={origin:op.origin,id:randomUUID()};break;
    case 'reference':{
      const snap=await this.capture(tab);
      if (op.kind==='selection' && !snap.text) throw new Error('请先在网页正文中选择文字。');
      const attachment=pageReference(snap.url,snap.title,op.kind==='selection' ? snap.text : '');
      await this.onReference({ownerId:room.ownerId,chatId:room.chatId,temporary:room.temporary,attachment});
      break;
    }
    case 'copy':{
      const snap=await this.capture(tab);this.e.clipboard.writeText(snap.text || snap.url);break;
    }
    case 'reveal':{
      const row=data.value.downloads.find(x=>x.id===op.id && x.state==='completed');
      if (row) this.e.shell.showItemInFolder(row.path);break;
    }
    case 'cancelDownload':{
      const job=this.activeDownloads.get(op.id);
      if (job?.room.data===data) job.item.cancel();break;
    }
    case 'retryDownload':{
      const row=data.value.downloads.find(x=>x.id===op.id && ['interrupted','cancelled'].includes(x.state));
      if (!row) throw new Error('找不到可重试的下载。');
      if (!tab.view) {this.createPage(tab);this.activate(room,tab);}
      tab.view.webContents.downloadURL(webURL(row.url));break;
    }
    default:throw new Error('未知的浏览器操作。');
    }
    this.publishRoomData(data);
  }
  closeOwner(ownerId,chatId) {
    for (const room of this.rooms.values()) {
      if (room.ownerId===ownerId && (!chatId || room.chatId===chatId) && !room.win.isDestroyed()) room.win.destroy();
    }
  }
  async clear() {
    this.clearing=true;this.dataEpoch++;
    try {
      for (const job of this.activeDownloads.values()) job.item.cancel();
      for (const room of this.rooms.values()) room.win.destroy();
      const ses=this.e.session.fromPartition(normalPartition);
      await Promise.all([ses.clearStorageData(),ses.clearCache(),ses.clearAuthCache()]);
      // Explicitly clearing content must also recover an unreadable browser index.
      await this.loaded.catch(()=>{});await this.data.change(d=>Object.assign(d,emptyData()));
      this.loaded=Promise.resolve();
    } finally {this.clearing=false;}
  }
  async dispose() {
    this.disposed=true;
    for (const job of this.activeDownloads.values()) job.item.cancel();
    for (const room of this.rooms.values()) if (!room.win.isDestroyed()) room.win.destroy();
    for (const partition of this.sessions.keys()) this.detachSession(partition);
    this.e.ipcMain.removeHandler('browser:action');
    await this.data.pending;
  }
}

module.exports = {ResearchBrowser};

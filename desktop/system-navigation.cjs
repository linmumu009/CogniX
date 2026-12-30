'use strict';

const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {JsonFile} = require('./storage.cjs');
const {WindowsEntries} = require('./windows-entries.cjs');
const {installedFontFamilies} = require('./local-fonts.cjs');
const appearance = require('./appearance.cjs');
const handoff = require('../renderer/context-handoff.js');
const {fontZoom} = appearance;
const {modes:approvalModes,supportsMode,approvalFor,isElevatedMode} = require('./approval-modes.cjs');
const {brandPresets,brandIcon,isDarkTheme,darkIcon,menuBarImage} = require('./brand.cjs');

const choices = {
  ...handoff.choices,
  theme:['system','light','dark'],
  brandPreset:brandPresets,
  iconTheme:['app','system','light','dark'],
  contrast:['system','standard','high'],motion:['system','full','reduced'],
  menuDensity:['standard','compact','comfortable'],
  language:['zh-CN','en','system'],sendKey:['enter','ctrl-enter'],notificationLevel:['all','attention'],
};

const validApprovalDefault = (harness,mode) => Object.hasOwn(approvalModes,harness) &&
  (mode === '' || supportsMode(harness,approvalModes[harness],false,false,mode));
const versionKey = version => typeof version === 'string' && version.length <= 100 && /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version);
const defaults = {hotkey:'Ctrl+Alt+Space', tray:true, pet:false, codexPredictions:false, claudePredictions:false,
  qwenPredictions:false, zcodePredictions:false, notifications:true, windowsIntegration:false, firstConnectionConfigured:false,
  ...appearance.defaults,...appearance.booleanFlags,...handoff.flags,approvalDefaults:{},approvalProfiles:{},
  ...Object.fromEntries(Object.entries(choices).map(([key,values]) => [key,values[0]]))};
const chatId = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(id);

function parseDeepLink(raw) {
  if (typeof raw !== 'string' || raw.length > 1024) return null;
  const entry = /^cognix:\/\/(quick|mini|main)\/?$/i.exec(raw);
  if (entry) return {type:entry[1].toLowerCase()};
  const match = /^cognix:\/\/chat\/([^/?#]+)$/i.exec(raw);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]);
    return chatId(id) ? {type:'chat',chatId:id} : null;
  } catch {return null;}
}

function parseLaunchArgs(argv) {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== 'string') continue;
    if (/^cognix:/i.test(arg)) return parseDeepLink(arg);
    if (arg === '--open-dir') {
      const dir = argv[i + 1];
      if (typeof dir !== 'string' || dir.length > 32767 || /["<>|\x00-\x1f]/.test(dir) ||
          !( /^[a-z]:[\\/]/i.test(dir) || /^\\\\[^\\?.][^\\]*\\[^\\]+/.test(dir))) return null;
      const value = path.win32.normalize(dir);
      return {type:'directory',path:value};
    }
    if (arg === '--quick-chat') return {type:'quick'};
    if (arg === '--mini') return {type:'mini'};
  }
  return null;
}

function accelerator(input) {
  if (typeof input !== 'string' || input.length > 70) throw new Error('请输入有效的全局快捷键。');
  if (!input.trim()) return '';
  const parts = input.trim().split(/\s*\+\s*/);
  const key = parts.pop().toLowerCase();
  const keys = {space:'Space',enter:'Return',return:'Return',tab:'Tab',backspace:'Backspace',
    up:'Up',down:'Down',left:'Left',right:'Right',home:'Home',end:'End',pageup:'PageUp',pagedown:'PageDown'};
  const named = Object.hasOwn(keys,key) ? keys[key] :
    (/^(?:[a-z0-9]|f(?:[1-9]|1[0-9]|2[0-4]))$/.test(key) ? key.toUpperCase() : null);
  const aliases = {ctrl:'Ctrl',control:'Ctrl',alt:'Alt',option:'Alt',shift:'Shift',meta:'Super',win:'Super',super:'Super',
    cmd:'Super',command:'Super',cmdorctrl:'Ctrl',commandorcontrol:'Ctrl'};
  const mods = parts.map(raw => Object.hasOwn(aliases,raw.toLowerCase()) ? aliases[raw.toLowerCase()] : undefined);
  if (!named || !mods.length || mods.includes(undefined) || (mods.length === 1 && mods[0] === 'Shift') ||
      new Set(mods).size !== mods.length) throw new Error('请使用 Ctrl、Alt 或 Win 加字母、数字、空格或功能键，例如 Ctrl+Alt+Space。');
  return ['Ctrl','Alt','Shift','Super'].filter(name => mods.includes(name)).concat(named).join('+');
}

function escaped(value) {
  return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]));
}

class SystemNavigation {
  constructor({electron,dataDirectory,onAction,onSettings = () => {},readFonts = installedFontFamilies}) {
    this.e = electron;
    this.onAction = onAction;
    this.onSettings = onSettings;
    this.readFonts = readFonts;
    this.revision = 0;
    this.file = new JsonFile(path.join(dataDirectory,'desktop-navigation.json'));
    this.prefs = {...defaults};
    this.pending = Promise.resolve();
    this.tray = null;
    this.pet = null;
    this.bound = '';
    this.hotkeyError = '';
    this.windowsError = '';
    this.trayError = '';
    this.notifications = new Set();
    this.balloons = [];
    this.disposed = false;
    const app = electron.app;
    if (process.platform === 'win32' && app.isPackaged) {
      this.entries = new WindowsEntries({shell:electron.shell,executable:process.execPath,dataDirectory,
        profileDirectory:app.commandLine.hasSwitch('user-data-dir') ? dataDirectory : ''});
    }
  }
  settings() {
    const approvalDefaults = {...this.prefs.approvalDefaults};
    for (const [id,version] of this.approvalVersions || []) {
      const profiles = this.prefs.approvalProfiles[id];
      const modes = this.approvalChannels?.get(id) || approvalFor(id,version)?.modes;
      const saved = profiles ? profiles[version] : approvalDefaults[id];
      if (saved && supportsMode(id,modes,false,false,saved)) approvalDefaults[id] = saved;
      else if (saved === '' || (!profiles && !saved)) delete approvalDefaults[id];
      else {
        // A new release must not inherit elevated permissions. Keep a
        // restrictive policy if supported, otherwise start with confirmation.
        const previous = approvalDefaults[id];
        const safe = ['never','default','plan','deepseek-read-only'].includes(previous) && supportsMode(id,modes,false,false,previous)
          ? previous : modes?.text.find(mode => ['ask','confirm'].includes(mode));
        if (safe) approvalDefaults[id] = safe;
        else delete approvalDefaults[id];
      }
    }
    return {...this.prefs,approvalDefaults,iconDark:darkIcon(this.prefs,this.e),readingDefaults:{...appearance.defaults},palettes:structuredClone(appearance.palettes),
      typographyKeys:[...appearance.typographyKeys],windowFont:appearance.windowFont(this.prefs,isDarkTheme(this.prefs,this.e.nativeTheme)),
      revision:this.revision,systemLocale:this.locale(),screenReaderActive:Boolean(this.e.app.isAccessibilitySupportEnabled?.()),
      hotkeyActive:Boolean(this.bound),hotkeyError:this.hotkeyError,trayError:this.trayError,
      windowsError:this.windowsError,canIntegrate:Boolean(this.entries)};
  }
  broadcastSettings() {
    this.revision++;
    this.onSettings(this.settings());
  }
  locale() { return this.e.app.getPreferredSystemLanguages?.()[0] || this.e.app.getLocale?.() || 'zh-CN'; }
  english() {
    return this.prefs.language === 'en' || this.prefs.language === 'system' && !/^zh\b/i.test(this.locale());
  }
  dispatch(action) {
    if (!this.disposed) Promise.resolve().then(() => this.onAction(action)).catch(error => console.warn('桌面入口失败：',error.message));
  }
  register(key) {
    try {
      return this.e.globalShortcut.register(key,() => {
        // A replacement is reserved before settings are written. Keep the
        // previous key in effect until that write succeeds.
        if (this.bound === key) this.dispatch({type:'quick'});
      });
    }
    catch { return false; }
  }
  async start() {
    const stored = await this.file.read();
    if (stored) {
      for (const [key,values] of Object.entries(choices)) {
        if (values.includes(stored[key])) this.prefs[key] = stored[key];
      }
      Object.assign(this.prefs,appearance.read(stored));
      Object.assign(this.prefs,handoff.settings(stored));
      this.prefs.approvalDefaults = Object.fromEntries(Object.entries(stored.approvalDefaults || {})
        .filter(([harness,mode]) => mode && validApprovalDefault(harness,mode)));
      this.prefs.approvalProfiles = {};
      for (const [id,versions] of Object.entries(stored.approvalProfiles || {})) {
        if (!Object.hasOwn(approvalModes,id) || !versions || typeof versions !== 'object') continue;
        const valid = Object.entries(versions).filter(([version,mode]) => versionKey(version) && validApprovalDefault(id,mode));
        if (valid.length) this.prefs.approvalProfiles[id] = Object.fromEntries(valid);
      }
      for (const key of ['tray','pet','codexPredictions','claudePredictions','qwenPredictions','zcodePredictions','notifications','windowsIntegration','firstConnectionConfigured',...Object.keys(appearance.booleanFlags)]) {
        if (typeof stored[key] === 'boolean') this.prefs[key] = stored[key];
      }
      if (typeof stored.hotkey === 'string') {
        try { this.prefs.hotkey = accelerator(stored.hotkey); } catch {}
      }
    }
    if (process.platform === 'darwin' && this.e.systemPreferences?.subscribeNotification) {
      this.themeObserver = this.e.systemPreferences.subscribeNotification('AppleInterfaceThemeChangedNotification',()=>{
        if (!this.disposed && this.prefs.iconTheme === 'system') this.broadcastSettings();
      });
    }
    if (this.prefs.hotkey) {
      if (this.register(this.prefs.hotkey)) this.bound = this.prefs.hotkey;
      else this.hotkeyError = '全局快捷键已被占用或系统拒绝注册，可以在桌面设置中更换。';
    }
    if (this.prefs.tray) {
      try { this.enableTray(); }
      catch { this.prefs.tray = false; this.trayError = '系统托盘不可用。'; }
    }
    if (this.prefs.pet) await this.enablePet();
    if (this.prefs.windowsIntegration && !await this.entries?.reconnect().catch(() => false)) {
      this.windowsError = 'Windows 入口未连接到当前程序。已保留偏好。请检查已有入口，需要时关闭再开启以修复。';
    }
    return this.settings();
  }
  enableTray() {
    if (this.tray) return;
    const {Tray,Menu} = this.e;
    const icon = this.currentBrandIcon();
    const tray = new Tray(process.platform === 'darwin' ? menuBarImage(this.e.nativeImage) : icon);
    try {
      tray.setToolTip('CogniX');
      tray.setContextMenu(this.trayMenu(Menu));
      tray.on('click',() => this.dispatch({type:'main'}));
      tray.on('balloon-click',() => {
        if (this.balloon) this.dispatch({type:'chat',chatId:this.balloon.id});
        this.advanceBalloon();
      });
      tray.on('balloon-closed',() => this.advanceBalloon());
      this.tray = tray; this.trayIcon = icon; this.trayError = '';
    } catch (error) {tray.destroy(); throw error;}
  }
  currentBrandIcon() {
    return brandIcon(this.prefs.brandPreset,darkIcon(this.prefs,this.e));
  }
  syncTrayIcon() {
    if (!this.tray || process.platform === 'darwin') return;
    const icon = this.currentBrandIcon();
    if (icon === this.trayIcon) return;
    this.tray.setImage(icon);
    this.trayIcon = icon;
  }
  syncShortcutIcons(icon) {
    if (!this.entries || this.disposed) return;
    const integrated = this.prefs.windowsIntegration && !this.windowsError;
    if (this.shortcutIcon === icon && this.shortcutIntegrated === integrated) return;
    this.shortcutIcon = icon;
    this.shortcutIntegrated = integrated;
    // Serialize with Windows integration changes. Never create links on a theme change.
    this.pending = this.pending.then(async () => {
      if (this.disposed || this.shortcutIcon !== icon || this.shortcutIntegrated !== integrated) return;
      await this.entries.syncIcons(icon,{desktop:this.e.app.getPath('desktop'),integrated});
    }).catch(error=>{
      this.shortcutIcon = null;
      console.warn('无法同步 CogniX 快捷方式图标。',error.message);
    });
  }
  trayMenu(Menu) {
    const en = this.english();
    return Menu.buildFromTemplate([
      {label:en ? 'Open main window':'打开主窗口',click:() => this.dispatch({type:'main'})},
      {type:'separator'},
      {label:en ? 'Quick Chat':'快速聊天',click:() => this.dispatch({type:'quick'})},
      {label:en ? 'New quick chat':'新建快速对话',click:() => this.dispatch({type:'quick',fresh:true})},
      {label:en ? 'Mini window':'Mini 小窗',click:() => this.dispatch({type:'mini'})},
      {type:'separator'}, {label:en ? 'Quit CogniX':'退出 CogniX',click:() => this.dispatch({type:'quit'})},
    ]);
  }
  advanceBalloon() {
    this.balloon = null;
    if (!this.balloonTimer) this.balloonTimer = setTimeout(() => {
      this.balloonTimer = null; this.showBalloon();
    },150);
  }
  showBalloon() {
    this.balloons = this.balloons.filter(item => this.wantsNotification(item.reason));
    if (!this.tray || this.balloon || this.balloonTimer || !this.balloons.length) return;
    this.balloon = this.balloons.shift();
    try { this.tray.displayBalloon({title:this.balloon.heading,content:this.balloon.title,noSound:true}); }
    catch {this.advanceBalloon();}
  }
  disableTray() {
    clearTimeout(this.balloonTimer);
    this.balloonTimer = null; this.balloon = null; this.balloons = [];
    this.tray?.destroy(); this.tray = null;
  }
  async enablePet() {
    if (this.pet && !this.pet.isDestroyed()) return;
    const {BrowserWindow,screen,Menu} = this.e;
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const pet = new BrowserWindow({title:'CogniX 桌面伙伴',x:area.x + area.width - 96,y:area.y + area.height - 110,
      width:76,height:82,frame:false,transparent:true,resizable:false,skipTaskbar:true,alwaysOnTop:true,show:false,
      minimizable:false,maximizable:false,fullscreenable:false,hasShadow:false,
      webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,webviewTag:false,preload:path.join(__dirname,'pet-preload.cjs')}});
    this.pet = pet;
    const filename = path.join(__dirname,'pet.html');
    const allowedURL = pathToFileURL(filename).href;
    const trusted = event => !pet.isDestroyed() && event.sender === pet.webContents &&
      event.senderFrame === pet.webContents.mainFrame && event.senderFrame.url === allowedURL;
    const activate = event => {if (trusted(event)) this.dispatch({type:'quick'});};
    const popup = () => Menu.buildFromTemplate([
      {label:this.english()?'Quick Chat':'快速聊天',click:() => this.dispatch({type:'quick'})},
      {label:this.english()?'Open Mini':'打开 Mini',click:() => this.dispatch({type:'mini'})},
      {label:this.english()?'Open main window':'打开主窗口',click:() => this.dispatch({type:'main'})},
      {type:'separator'}, {label:this.english()?'Hide companion':'收起桌面伙伴',click:() => this.configure({pet:false}).catch(() => {})},
    ]).popup({window:pet});
    const showMenu = event => {if (trusted(event)) popup();};
    this.e.ipcMain.on('pet:quick',activate);
    this.e.ipcMain.on('pet:menu',showMenu);
    pet.webContents.setWindowOpenHandler(() => ({action:'deny'}));
    pet.webContents.on('will-navigate',event => event.preventDefault());
    pet.webContents.on('context-menu',popup);
    pet.on('closed',() => {
      this.e.ipcMain.removeListener('pet:quick',activate);
      this.e.ipcMain.removeListener('pet:menu',showMenu);
      if (this.pet === pet) this.pet = null;
    });
    try { await pet.loadFile(filename); this.applyPetPreferences(); pet.showInactive(); }
    catch (error) {if (!pet.isDestroyed()) pet.destroy(); throw error;}
  }
  applyPetPreferences() {
    this.pet?.webContents.send('pet:preferences',{english:this.english(),motion:this.prefs.motion,
      theme:this.prefs.theme,contrast:this.prefs.contrast});
  }
  observeApprovals(items) {
    // Serialize detection and preference writes. Bind legacy defaults only
    // once, to the installation present before the first upgrade.
    const apply = this.pending.then(async () => {
      if (this.disposed) return;
      const versions = new Map(items.filter(item => item.available && versionKey(item.version) &&
        Object.hasOwn(approvalModes,item.id)).map(item => [item.id,item.version]));
      const channels = new Map(items.filter(item => versions.has(item.id)).map(item =>
        [item.id,item.approval?.modes || approvalFor(item.id,item.version)?.modes]));
      const profiles = {...this.prefs.approvalProfiles};
      let changed = false;
      for (const [id,version] of versions) {
        const mode = this.prefs.approvalDefaults[id];
        if (!profiles[id] && (!mode || supportsMode(id,channels.get(id),false,false,mode))) {
          profiles[id] = {[version]:mode || ''};
          changed = true;
        }
      }
      if (changed) {
        const next = {...this.prefs,approvalProfiles:profiles};
        await this.file.write(next);
        this.prefs = next;
      }
      const previous = this.approvalVersions;
      this.approvalVersions = versions;
      const previousChannels = this.approvalChannels;
      this.approvalChannels = channels;
      if ([...channels].some(([id,value]) => JSON.stringify(value) !== JSON.stringify(previousChannels?.get(id)))) changed = true;
      if (changed || previous?.size !== versions.size || [...versions].some(([id,v]) => v !== previous?.get(id)))
        this.broadcastSettings();
    });
    this.pending = apply.catch(() => {});
    return apply;
  }
  configure(patch) {
    const apply = this.pending.then(() => this.apply(patch));
    this.pending = apply.catch(() => {});
    return apply;
  }
  async fontFamilies() {
    this.fontRequest ??= this.readFonts().then(names => (this.installedFonts = names))
      .finally(() => {this.fontRequest = undefined;});
    return this.fontRequest;
  }
  exportTheme() {
    const values = Object.fromEntries(Object.keys(appearance.defaults).map(key=>[key,this.prefs[key]]));
    return JSON.stringify({format:'cognix.theme.1',values},null,2);
  }
  async apply(patch) {
    if (this.disposed || !patch || Array.isArray(patch) || typeof patch !== 'object') throw new Error('桌面设置无效。');
    const next = {...this.prefs};
    for (const [key,value] of Object.entries(patch)) {
      if (key === 'hotkey') next.hotkey = accelerator(value);
      else if (Object.hasOwn(appearance.defaults,key)) {
        const normalized = appearance.normalize(key,value);
        if (normalized === undefined) throw new Error('桌面设置无效。');
        if (appearance.familyFields.has(key) && normalized && normalized !== this.prefs[key] &&
            !(this.installedFonts ?? await this.fontFamilies()).includes(normalized)) throw new Error('所选字体未安装。');
        next[key] = normalized;
      }
      else if (key === 'approvalDefaults' && value && !Array.isArray(value) && typeof value === 'object') {
        next.approvalDefaults = {...this.prefs.approvalDefaults};
        next.approvalProfiles = {...this.prefs.approvalProfiles};
        for (const [harness,mode] of Object.entries(value)) {
          if (!validApprovalDefault(harness,mode)) throw new Error('此智能体不支持所选批准方式。');
          const version = this.approvalVersions?.get(harness);
          if (!version && isElevatedMode(mode)) throw new Error('请先检测 CLI 版本，再选择高权限模式。');
          if (version) {
            if (mode && !supportsMode(harness,this.approvalChannels?.get(harness) || approvalFor(harness,version)?.modes,false,false,mode))
              throw new Error('当前版本不支持所选批准方式。');
            next.approvalProfiles[harness] = {...next.approvalProfiles[harness],[version]:mode};
          }
          if (mode) next.approvalDefaults[harness] = mode;
          else delete next.approvalDefaults[harness];
        }
      }
      else if (Object.hasOwn(choices,key) && choices[key].includes(value)) next[key] = value;
      else if (Object.hasOwn(defaults,key) && typeof defaults[key] === 'boolean' && typeof value === 'boolean') next[key] = value;
      else throw new Error('桌面设置无效。');
    }
    const changeKey = Object.hasOwn(patch,'hotkey') && next.hotkey !== this.bound;
    if (changeKey && next.hotkey && !this.register(next.hotkey))
      throw new Error('快捷键已被占用或系统拒绝注册，请换一组按键。');
    const entriesChanged = next.windowsIntegration !== this.prefs.windowsIntegration;
    let registryApplied = false;
    try {
      if (next.tray && !this.tray) this.enableTray();
      if (next.pet && !this.pet) await this.enablePet();
      if (entriesChanged) {
        if (!this.entries) throw new Error('请在 Windows 便携版中设置系统入口。');
        await this.entries.set(next.windowsIntegration); registryApplied = true;
      }
      await this.file.write(next);
    } catch (error) {
      if (changeKey && next.hotkey) this.e.globalShortcut.unregister(next.hotkey);
      if (!this.prefs.tray) this.disableTray();
      if (!this.prefs.pet) this.pet?.destroy();
      if (registryApplied) await this.entries.set(this.prefs.windowsIntegration);
      throw error;
    }
    if (changeKey) {
      if (this.bound) this.e.globalShortcut.unregister(this.bound);
      this.bound = next.hotkey;
    }
    if (Object.hasOwn(patch,'hotkey')) this.hotkeyError = '';
    if (entriesChanged) this.windowsError = '';
    if (!next.tray) this.disableTray();
    if (!next.pet) this.pet?.destroy();
    const languageChanged = next.language !== this.prefs.language;
    this.prefs = next;
    if (languageChanged) {
      this.tray?.setContextMenu(this.trayMenu(this.e.Menu));
    }
    this.applyPetPreferences();
    this.broadcastSettings();
    return this.settings();
  }
  wantsNotification(reason) {
    return !this.disposed && this.prefs.notifications && (reason !== 'done' || this.prefs.notificationLevel !== 'attention');
  }
  notify(id, title, reason = 'done') {
    if (!this.wantsNotification(reason) || !chatId(id)) return false;
    const en = this.english();
    const label = typeof title === 'string' && title.trim() ? title.trim().slice(0,120) : (en?'Open conversation':'打开对话');
    const headings = en ? {done:'Reply complete',error:'Task failed',approval:'Approval needed',question:'Answer needed'} :
      {done:'回复已完成',error:'任务运行失败',approval:'任务等待审批',question:'任务需要你回答'};
    const heading = headings[reason];
    if (!Object.hasOwn(headings,reason)) return false;
    const returnLabel = en ? 'Open conversation' : '打开对话';
    const balloon = () => {
      if (!this.wantsNotification(reason) || !this.tray || process.platform !== 'win32') return false;
      this.balloons.push({id,title:label+'\n'+returnLabel,heading,reason}); this.showBalloon(); return true;
    };
    const integrated = this.prefs.windowsIntegration && !this.windowsError;
    if (process.platform === 'win32' && !integrated && this.tray) return balloon();
    const {Notification} = this.e;
    if (!Notification.isSupported()) return balloon();
    const options = {title:'CogniX · '+heading,body:label,icon:this.currentBrandIcon(),silent:true};
    if (process.platform === 'win32' && integrated) {
      const url = 'cognix://chat/'+encodeURIComponent(id);
      options.toastXml = '<toast activationType="protocol" launch="'+url+'">'+
        '<visual><binding template="ToastGeneric"><text>'+escaped(options.title)+'</text><text>'+escaped(label)+'</text>'+
        '</binding></visual><actions><action content="'+returnLabel+'" activationType="protocol" arguments="'+url+'"/>'+
        '</actions><audio silent="true"/></toast>';
    }
    const note = new Notification(options);
    this.notifications.add(note);
    note.on('click',() => {this.notifications.delete(note);this.dispatch({type:'chat',chatId:id});});
    note.on('close',() => this.notifications.delete(note));
    note.on('failed',() => {this.notifications.delete(note);balloon();});
    try { note.show(); return true; }
    catch { this.notifications.delete(note);return balloon(); }
  }
  dispose() {
    this.disposed = true;
    if (this.themeObserver != null) {
      this.e.systemPreferences.unsubscribeNotification(this.themeObserver);
      this.themeObserver = null;
    }
    if (this.bound) this.e.globalShortcut.unregister(this.bound);
    this.bound = '';
    this.disableTray(); this.pet?.destroy();
    for (const note of this.notifications) {
      // A registered Windows toast launches its chat URI even after exit.
      // Calling close here would explicitly remove that item from Action Center.
      if (process.platform === 'win32' && note.toastXml) continue;
      note.close(); this.notifications.delete(note);
    }
  }
}

module.exports = {SystemNavigation,parseLaunchArgs,parseDeepLink,accelerator,fontZoom};

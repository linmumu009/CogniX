'use strict';

const {app, BrowserWindow, dialog, ipcMain, net, protocol, session} = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const {pathToFileURL} = require('node:url');
const {JsonFile} = require('./storage.cjs');
const {bridgePaths, installHarness, listHarnesses, openHarnessLogin, validateRun, launchTurn} = require('./bridge.cjs');
const {readTextFiles} = require('./files.cjs');

const root = path.resolve(__dirname, '..');
const ui = path.join(root, 'renderer');
const homeURL = 'app://cognix/index.html';
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
protocol.registerSchemesAsPrivileged([{scheme:'app', privileges:{standard:true, secure:true, supportFetchAPI:true}}]);

let win;
let state;
let folders;
let workspace;
let probe;
const approved = new Set();
const runs = new Map();
const bridge = () => bridgePaths(root, app.isPackaged, process.resourcesPath, app.getPath('userData'));

// Serve only the bundled renderer and give it no remote network capability.
function setupProtocol() {
  protocol.handle('app', async request => {
    const url = new URL(request.url);
    if (url.host !== 'cognix' || request.method !== 'GET') return new Response(null, {status:403});
    let file;
    try {
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.includes('\\') || pathname.includes('\0')) return new Response(null, {status:400});
      file = path.resolve(ui, '.' + pathname);
    } catch { return new Response(null, {status:400}); }
    const rel = path.relative(ui, file);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return new Response(null, {status:403});
    try {
      const source = await net.fetch(pathToFileURL(file).href);
      const headers = new Headers(source.headers);
      headers.set('Content-Security-Policy', csp);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(source.body, {status:source.status, headers});
    } catch { return new Response(null, {status:404}); }
  });
  const allowClipboardWrite = (contents, permission, details) =>
    contents === win?.webContents && contents?.getURL() === homeURL &&
    permission === 'clipboard-sanitized-write' && details?.isMainFrame !== false;
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(allowClipboardWrite(contents, permission, details)));
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    allowClipboardWrite(contents, permission, details));
  session.defaultSession.on('will-download', event => event.preventDefault());
}

function installHandlers() {
  function handle(channel, fn) {
    ipcMain.handle(channel, (event, ...args) => {
      const frame = event.senderFrame;
      if (!win || win.isDestroyed() || event.sender !== win.webContents || !frame ||
          frame.parent || frame.processId !== event.sender.mainFrame.processId ||
          frame.routingId !== event.sender.mainFrame.routingId || frame.url !== homeURL) {
        throw new Error('无效的桌面请求来源。');
      }
      return fn(...args);
    });
  }
  handle('state:load', () => state.read());
  handle('state:save', value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('本地会话数据无效。');
    return state.write(value);
  });
  handle('folder:choose', async () => {
    const {canceled, filePaths} = await dialog.showOpenDialog(win, {
      title:'选择工作目录', properties:['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths.length) return null;
    const folder = await fs.realpath(filePaths[0]);
    approved.add(folder);
    await folders.write([...approved]);
    return folder;
  });
  handle('files:choose', async () => {
    const {canceled, filePaths} = await dialog.showOpenDialog(win, {
      title:'添加文本附件', properties:['openFile', 'multiSelections'],
      filters:[{name:'文本与代码', extensions:['txt','md','csv','json','jsonl','yaml','yml','toml','xml','js','ts','html','css','py','rs','go','java','c','cpp','h','sql','sh','ps1']},
        {name:'所有文件',extensions:['*']}],
    });
    return canceled ? [] : readTextFiles(filePaths);
  });
  handle('harness:list', () => {
    if (!probe) probe = listHarnesses(bridge()).finally(() => { probe = null; });
    return probe;
  });
  handle('harness:login', id => openHarnessLogin(bridge(), id, workspace));
  handle('harness:install', async id => {
    await installHarness(bridge(), id);
    // A detection begun before installation may still be using the old CLI.
    await probe;
  });
  handle('run:start', async request => {
    validateRun(request);
    const owner = win.webContents;
    const cwd = request.cwd || workspace;
    if (cwd !== workspace && !approved.has(cwd)) throw new Error('请通过文件夹选择器选择工作目录。');
    if (await fs.realpath(cwd) !== cwd || !(await fs.stat(cwd)).isDirectory()) {
      throw new Error('工作目录已更改，请重新选择。');
    }
    if (owner.isDestroyed() || owner !== win?.webContents) throw new Error('桌面窗口已关闭。');
    if (runs.has(request.runId)) throw new Error('相同请求正在运行。');
    const emit = event => {
      if (!owner.isDestroyed() && owner.getURL() === homeURL)
        owner.send('run:event', {...event, runId:request.runId});
    };
    const turn = launchTurn(bridge(), request, cwd, emit);
    runs.set(request.runId, turn);
    turn.closed.finally(() => runs.delete(request.runId));
  });
  handle('run:cancel', runId => runs.get(runId)?.stop());
}

function stopRuns() { return Promise.allSettled([...runs.values()].map(turn => turn.stop())); }

function openWindow() {
  win = new BrowserWindow({
    title:'CogniX', backgroundColor:'#f9f9f7', width:1250, height:850, minWidth:720, minHeight:540,
    autoHideMenuBar:true, show:false,
    webPreferences:{preload:path.join(__dirname, 'preload.cjs'), contextIsolation:true,
      sandbox:true, nodeIntegration:false, webSecurity:true, webviewTag:false},
  });
  const current = win;
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({action:'deny'}));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('render-process-gone', () => stopRuns());
  current.on('closed', () => {
    if (win === current) win = undefined;
    stopRuns();
  });
  current.once('ready-to-show', () => current.show());
  return current.loadURL(homeURL);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
  app.whenReady().then(async () => {
    const data = app.getPath('userData');
    state = new JsonFile(path.join(data, 'conversations.json'));
    folders = new JsonFile(path.join(data, 'approved-folders.json'));
    for (const folder of (await folders.read()) || []) approved.add(folder);
    workspace = path.join(data, 'workspace');
    await fs.mkdir(workspace, {recursive:true, mode:0o700});
    workspace = await fs.realpath(workspace);
    setupProtocol();
    installHandlers();
    await openWindow();
    app.on('activate', () => { if (!win) openWindow(); });
  }).catch(error => {
    dialog.showErrorBox('CogniX 无法启动', error.message);
    app.quit();
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  let quitting = false;
  app.on('before-quit', event => {
    if (quitting || !state) return;
    event.preventDefault();
    quitting = true;
    Promise.allSettled([stopRuns(), state.pending, folders.pending]).finally(() => app.quit());
  });
}

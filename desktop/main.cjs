'use strict';

const {app, BrowserWindow, desktopCapturer, dialog, ipcMain, net, protocol, safeStorage, session, shell} = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const {pathToFileURL} = require('node:url');
const {JsonFile, ConversationFile} = require('./storage.cjs');
const {LibraryStore} = require('./library.cjs');
const {ProjectStore} = require('./projects.cjs');
const {bridgePaths, installHarness, listHarnesses, openHarnessLogin, prepareImageDirectory, validateRun, launchTurn} = require('./bridge.cjs');
const {importBytes} = require('./files.cjs');
const {folderSnapshot} = require('./references.cjs');
const {ArtifactStore, TurnOutputs, sourceURL, turnResult} = require('./artifacts.cjs');
const {ProviderStore, providerTemplates, protocols, providerEndpoints} = require('./providers.cjs');
const {supportedProtocols, supportsConnection} = require('./provider-runtime.cjs');
const {ChatGPTAccounts} = require('./chatgpt-accounts.cjs');
const {createChatGPTOAuth} = require('./chatgpt-oauth.cjs');

const root = path.resolve(__dirname, '..');
const ui = path.join(root, 'renderer');
const homeURL = 'app://cognix/index.html';
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
protocol.registerSchemesAsPrivileged([{scheme:'app', privileges:{standard:true, secure:true, supportFetchAPI:true}}]);

let win;
let state;
let folders;
let library;
let projects;
let artifacts;
let providers;
let chatgpt;
let modelTest;
let workspace;
let probe;
const approved = new Set();
const runs = new Map();
const bridge = () => bridgePaths(root, app.isPackaged, process.resourcesPath, app.getPath('userData'));

async function connectionFor(request) {
  if (request.providerId == null || request.providerId === '') return;
  if (typeof request.providerId !== 'string') throw new Error('模型连接标识无效。');
  const account = request.providerId.startsWith('chatgpt:');
  if (account && request.harness !== 'codex') throw new Error('ChatGPT 账号连接适用于 Codex。');
  const connection = await (account ? chatgpt : providers).resolve(request.providerId, request.model);
  if (!supportsConnection(request.harness, connection))
    throw new Error('此智能体不支持所选连接的 API 协议或端点版本。');
  if (request.providerRevision && connection.revision !== request.providerRevision)
    throw new Error('模型连接已修改，请重新选择连接后发送。');
  return connection;
}

async function testModel(selection) {
  if (modelTest) throw new Error('正在测试模型，请稍后重试。');
  if (!selection?.providerId) throw new Error('请选择要测试的连接。');
  const request = {harness:selection.harness, providerId:selection.providerId,
    model:selection.model, runId:'connection-test', prompt:'只回复 OK。'};
  validateRun(request);
  // Use a fresh directory for the official CLI's one-turn check.
  let turn, directory, timer, cancelled = false;
  modelTest = {providerId:request.providerId, stop() { cancelled = true; return turn?.stop(); }};
  try {
    const connection = await connectionFor(request);
    directory = await fs.mkdtemp(path.join(app.getPath('temp'), 'cognix-model-check-'));
    if (cancelled) throw new Error('测试已取消。');
    let reply = false, result;
    const paths = bridge();
    // The model check runs only in the newly created, empty scratch directory.
    // Real conversations retain the user's native Gemini workspace decisions.
    if (request.harness === 'gemini') paths.env.GEMINI_CLI_TRUST_WORKSPACE ??= 'true';
    turn = launchTurn(paths, request, directory, event => {
      if (event.type === 'delta' && event.text.trim()) reply = true;
      if (['done','error','cancelled'].includes(event.type)) result = event;
    }, connection);
    timer = setTimeout(() => { cancelled = true; turn.stop().catch(() => {}); }, 60000);
    await turn.closed;
    if (cancelled) throw new Error('模型测试超时或已取消。');
    if (!reply || result?.type !== 'done') throw new Error(result?.message || '模型未返回文本。');
  } finally {
    clearTimeout(timer);
    try { if (directory) await fs.rm(directory, {recursive:true, force:true, maxRetries:3}); }
    finally { modelTest = null; }
  }
}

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
    if (url.pathname === '/math-assets/katex.min.js') file = require.resolve('katex/dist/katex.min.js');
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
  handle('state:load', async () => {
    const snapshot = await state.read();
    // History remains readable if the independent artifact database is unavailable.
    try { artifacts.retainConversationFiles(snapshot,true); }
    catch (error) { console.warn('无法清理成果索引：',error.message); }
    return snapshot;
  });
  handle('image:load', attachment => state.loadImage(attachment));
  handle('state:save', value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('本地会话数据无效。');
    return state.write(value).then(hashes => {
      try { artifacts.retainConversationFiles(value); }
      catch (error) { console.warn('无法清理成果索引：',error.message); }
      return hashes;
    });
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
  handle('files:import', (name, bytes) => importBytes(name, bytes));
  handle('source:open', url => shell.openExternal(sourceURL(url)));
  handle('artifact:site-address', (id, value) => artifacts.siteAddress(id, value));
  handle('artifact:preview', id => artifacts.preview(id));
  handle('artifact:comments', (id, op) => require('./artifact-comments.cjs').artifactComments(artifacts, id, op));
  handle('artifact:action', (id, action) => artifacts.act(id, action, {
    open:filename => shell.openPath(filename),
    reveal:filename => shell.showItemInFolder(filename),
    async chooseDestination(name) {
      const choice = await dialog.showSaveDialog(win, {title:'成果另存为', defaultPath:name});
      return choice.canceled ? null : choice.filePath;
    },
  }));
  handle('files:folder', async () => {
    const {canceled, filePaths} = await dialog.showOpenDialog(win, {
      title:'引用文件夹的一级目录清单', properties:['openDirectory'],
    });
    return canceled ? null : folderSnapshot(filePaths[0]);
  });
  const captureTypes = ['window','screen'];
  handle('capture:list', async () => (await desktopCapturer.getSources({
    types:captureTypes, thumbnailSize:{width:0,height:0},
  })).map(({id,name}) => ({id,name})));
  handle('capture:take', async id => {
    const type = typeof id === 'string' && id.split(':')[0];
    if (!captureTypes.includes(type)) throw new Error('请选择屏幕或应用窗口。');
    const sources = await desktopCapturer.getSources({types:[type], thumbnailSize:{width:1920,height:1080}});
    const source = sources.find(s => s.id === id);
    if (!source || source.thumbnail.isEmpty()) throw new Error('无法截取该画面，请确认窗口可见或重新选择。');
    return importBytes(source.name.replace(/[\\/:*?"<>|]/g,'_').slice(0,100) + '.png', source.thumbnail.toPNG());
  });
  handle('library:list', () => library.list());
  handle('library:get', id => library.get(id));
  handle('library:save', attachment => library.save(attachment));
  handle('library:change', op => library.change(op));
  handle('projects:list', () => projects.list());
  handle('projects:page-history', request => projects.pageHistory(request));
  handle('whiteboard:read', id => require('./whiteboard.cjs').whiteboard(projects, id));
  handle('whiteboard:save', (id, update) => {
    if (!update) throw new Error('缺少白板内容。');
    return require('./whiteboard.cjs').whiteboard(projects, id, update);
  });
  handle('projects:change', op => projects.change(op));
  handle('providers:info', () => ({templates:providerTemplates, protocols, compatibility:supportedProtocols}));
  const compatibleHarnesses = row => Object.keys(supportedProtocols).filter(id => supportsConnection(id,row));
  handle('providers:list', async () => {
    const [local, accounts] = await Promise.all([providers.list(), chatgpt.list()]);
    return [...local.map(row => ({...row,harnesses:compatibleHarnesses(row)})),
      ...accounts.accounts.filter(item => item.connected).map(row => ({...row,harnesses:['codex']}))];
  });
  handle('providers:preview', (url, protocol, model) => {
    const endpoints = providerEndpoints(url, protocol, model);
    return {...endpoints, harnesses:compatibleHarnesses({protocol,baseUrl:endpoints.baseUrl})};
  });
  handle('providers:save', (draft, id) => providers.save(draft, id));
  handle('providers:remove', id => providers.remove(id));
  handle('providers:discover', (draft, id) => providers.discover(draft, id));
  handle('providers:test', testModel);
  handle('chatgpt:list', () => chatgpt.list());
  handle('chatgpt:signin', id => chatgpt.signIn(id));
  handle('chatgpt:cancel', () => chatgpt.cancel());
  handle('chatgpt:select', id => chatgpt.select(id));
  handle('chatgpt:models', id => chatgpt.refreshModels(id));
  handle('chatgpt:usage', () => shell.openExternal('https://chatgpt.com/settings/usage'));
  handle('chatgpt:disconnect', async id => {
    const revoke = chatgpt.disconnect(id);
    const affected = [...runs.values(), modelTest].filter(turn => turn?.providerId === id);
    const [result] = await Promise.all([revoke, Promise.allSettled(affected.map(turn => turn.stop()))]);
    return result;
  });
  handle('harness:list', () => {
    if (!probe) probe = listHarnesses(bridge()).finally(() => { probe = null; });
    return probe;
  });
  handle('harness:login', async (id, context) => {
    const directory = id === 'gemini' && context
      ? await projects.runDirectory({cwd:context.cwd, projectId:context.projectId}, workspace) : workspace;
    return openHarnessLogin(bridge(), id, directory);
  });
  handle('harness:install', async id => {
    await installHarness(bridge(), id);
    // A detection begun before installation may still be using the old CLI.
    await probe;
  });
  handle('run:start', async request => {
    validateRun(request);
    const owner = win.webContents;
    if (runs.has(request.runId)) throw new Error('相同请求正在运行。');
    const emit = event => {
      if (!owner.isDestroyed() && owner.getURL() === homeURL)
        owner.send('run:event', {...event, runId:request.runId});
    };
    let cancelled = false;
    const starting = (async () => {
      const cwd = await projects.runDirectory(request, workspace);
      const connection = await connectionFor(request);
      if (cancelled) {emit({type:'cancelled'}); return;}
      if (owner.isDestroyed() || owner !== win?.webContents) throw new Error('桌面窗口已关闭。');
      const outputs = new TurnOutputs(cwd);
      const paths = bridge();
      paths.env.COGNIX_OUTPUT_DIR = outputs.outputDirectory;
      let terminal;
      const receive = event => {
        if (request.harness === 'gemini' && event.type === 'error' &&
            /not running in a trusted directory|workspace (?:is )?not trusted/i.test(event.message || '')) {
          event = {...event,message:'Gemini CLI 尚未信任当前工作目录。在「智能体管理」中打开 Gemini 官方 CLI，在该目录确认信任后重试。'};
        }
        if (event.type === 'fileChange') outputs.add(event.path);
        else if (['done','error','cancelled'].includes(event.type)) terminal = event;
        else {
          if (event.type === 'delta') outputs.append(event.text);
          emit(event);
        }
      };
      let child;
      outputs.watch();
      try { child = launchTurn({...paths,loadImage:image => state.loadImage(image)}, request, cwd, receive, connection); }
      catch (error) { outputs.stopWatching(); throw error; }
      const closed = child.closed.then(async () => {
        let files;
        try { files = await artifacts.finish(outputs); }
        catch { files = {artifactNote:'本轮成果清单未能保存。'}; }
        emit(turnResult(terminal, files));
      });
      return {closed, async stop() { await child.stop(); await closed; }};
    })();
    runs.set(request.runId, {providerId:request.providerId, async stop() {
      cancelled = true;
      const turn = await starting;
      await turn?.stop();
    }});
    const retire = () => runs.delete(request.runId);
    starting.then(turn => turn?.closed).then(retire,retire);
    await starting;
  });
  handle('run:cancel', runId => runs.get(runId)?.stop());
}

function stopRuns() { return Promise.allSettled([...runs.values(), modelTest].filter(Boolean).map(turn => turn.stop())); }

function openWindow() {
  win = new BrowserWindow({
    title:'CogniX', backgroundColor:'#f9f9f7', width:1250, height:850, minWidth:720, minHeight:540,
    autoHideMenuBar:true, show:false,
    webPreferences:{preload:path.join(__dirname, 'preload.cjs'), contextIsolation:true,
      sandbox:true, nodeIntegration:false, webSecurity:true, webviewTag:false},
  });
  const current = win;
  const contents = win.webContents;
  let allowClose = false, flushTimer;
  const finishClose = event => {
    if (event && event.sender !== contents) return;
    clearTimeout(flushTimer);
    allowClose = true;
    if (!current.isDestroyed()) current.close();
  };
  current.on('close', event => {
    if (allowClose || contents.isDestroyed() || contents.isCrashed() || contents.getURL() !== homeURL) return;
    event.preventDefault();
    if (flushTimer) return;
    ipcMain.on('state:flushed',finishClose);
    flushTimer = setTimeout(finishClose,5000);
    contents.send('state:flush');
  });
  contents.setWindowOpenHandler(() => ({action:'deny'}));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('render-process-gone', () => stopRuns());
  current.on('closed', () => {
    clearTimeout(flushTimer);
    ipcMain.removeListener('state:flushed',finishClose);
    if (win === current) win = undefined;
    chatgpt.cancel();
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
    state = new ConversationFile(path.join(data, 'conversations.json'));
    providers = new ProviderStore(path.join(data, 'providers.json'), safeStorage);
    const oauth = createChatGPTOAuth({openBrowser:url => {
      if (new URL(url).origin !== 'https://auth.openai.com') throw new Error('无效的 ChatGPT 登录地址。');
      return shell.openExternal(url);
    }});
    chatgpt = new ChatGPTAccounts(path.join(data, 'chatgpt-accounts.json'), safeStorage, oauth);
    library = new LibraryStore(path.join(data, 'library'));
    artifacts = new ArtifactStore(library);
    projects = new ProjectStore(library, {approvedDirectories:approved, readState:() => state.read()});
    folders = new JsonFile(path.join(data, 'approved-folders.json'));
    for (const folder of (await folders.read()) || []) approved.add(folder);
    workspace = path.join(data, 'workspace');
    await fs.mkdir(workspace, {recursive:true, mode:0o700});
    workspace = await fs.realpath(workspace);
    await prepareImageDirectory(bridge().imageDirectory);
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
    chatgpt?.cancel();
    Promise.allSettled([stopRuns(), state.pending, folders.pending, providers?.pending, chatgpt?.pending]).finally(() => {
      library.close(); app.quit();
    });
  });
}

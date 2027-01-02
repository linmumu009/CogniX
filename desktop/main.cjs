'use strict';

const electron = require('electron');
const {checkRoster,externalIntent} = require('./agent-boundary.cjs');
const threadIntent = require('../renderer/project-thread-intent.js');
const {eligibleChat,predictionEnabled} = require('./composer-prediction.cjs');
const {createNativeHistory} = require('./native-history.cjs');
const {NativeCleanup} = require('./native-cleanup.cjs');
const {nativeForkSource,verifiedReplay,nativeProfileFor,canCompactSession} = require('../renderer/conversation.js');
const {app, BrowserWindow, desktopCapturer, dialog, ipcMain, net, protocol, safeStorage, session, shell} = electron;
const path = require('node:path');
const fs = require('node:fs/promises');
const {pathToFileURL} = require('node:url');
const {randomUUID} = require('node:crypto');
const {ResearchBrowser} = require('./browser.cjs');
const {turnPageAccess} = require('./page-access.cjs');
const {JsonFile, ConversationFile} = require('./storage.cjs');
const {StorageLocations,overlaps} = require('./storage-locations.cjs');
const {StorageCache} = require('./storage-cache.cjs');
const {LibraryStore} = require('./library.cjs');
const {ProjectStore} = require('./projects.cjs');
const {checkThreadStart,projectThreadRun} = require('./project-threads.cjs');
const {cancelBatch,waitForPredecessors,replyInputs} = require('./project-thread-batches.cjs');
const {ThreadWorkspaces} = require('./project-thread-workspaces.cjs');
const {placement} = require('./project-thread-placement.cjs');
const threadPlan = require('./project-thread-plan.cjs');
const {cleanupQwenRunSettings} = require('./qwen-media-turn.cjs');
const {bridgePaths, checkHarnessUpdate, installHarness, listHarnesses, openHarnessLogin, prepareImageDirectory, validateRun, launchTurn, withHarnessInUse, readCodexModelSettings} = require('./bridge.cjs');
const {clearCodexModelCache} = require('./codex-models.cjs');
const {codexConfigFile} = require('./codex-permissions.cjs');
const {HarnessStorage} = require('./harness-storage.cjs');
const {maintenanceState,withIdleHarnesses,inspectHarness,waitForRelocation,progress:harnessProgress} = require('./harness-updates.cjs');
const {createAccountUsage, usagePages} = require('./account-usage.cjs');
const {importBytes} = require('./files.cjs');
const {pdfAsset} = require('./office-preview.cjs');
const {folderSnapshot} = require('./references.cjs');
const {ArtifactStore, TurnOutputs, sourceURL, turnResult} = require('./artifacts.cjs');
const {ProviderStore, providerTemplates, protocols, providerEndpoints, routeId} = require('./providers.cjs');
const {supportedProtocols, supportsConnection} = require('./provider-runtime.cjs');
const {ChatGPTAccounts} = require('./chatgpt-accounts.cjs');
const {createChatGPTOAuth} = require('./chatgpt-oauth.cjs');
const {QwenSubscriptionAccount,qwenAccountId} = require('./qwen-account.cjs');
const {authorizeQwenSubscription} = require('./qwen-subscription.cjs');
const {qwenSubscriptionPaths,qwenSubscriptionDirectory} = require('./qwen-subscription-profile.cjs');
const {WorkspaceWindows} = require('./workspace-windows.cjs');
const {ClientMaintenance} = require('./maintenance.cjs');
const {ClientUpdates} = require('./client-updates.cjs');
const {failure} = require('./client-release.cjs');
const {SharedConversations} = require('./shared-conversations.cjs');
const {isCoreCommand,dispatchCore,coreEvent} = require('../build/shared/desktop-ipc.js');
const {StepInputs} = require('./step-inputs.cjs');
const {SystemNavigation,parseLaunchArgs,parseDeepLink,fontZoom} = require('./system-navigation.cjs');
const {brandIcon,isDarkTheme,darkIcon,appId,setWindowBrand} = require('./brand.cjs');
const {WorkspaceReviews} = require('./workspace-review.cjs');
const {WorkspaceTerminals} = require('./workspace-terminal.cjs');
const {runFileAction} = require('./workspace-files.cjs');
const {runGitAction} = require('./workspace-git.cjs');
const {PortableBackup} = require('./portable-backup.cjs');
const {PrivacyData} = require('./privacy.cjs');
const {ChatVault} = require('./chat-vault.cjs');
const {TemporaryTurns} = require('./temporary-turn.cjs');
const {ExtensionCenter,profileKey,workspaceKey} = require('./extension-center.cjs');
const {TaskPresets} = require('./task-presets.cjs');
const {Schedules} = require('./schedules.cjs');
const {ScheduleHost,resultOf} = require('./schedule-host.cjs');
const {ScheduleWebhookHost} = require('./schedule-webhook-host.cjs');
const {MediaHost} = require('./media-host.cjs');
const {runImage,saveImage} = require('./media-images.cjs');
const {transcribe,synthesize,listVoices} = require('./media-speech.cjs');
const {negotiateRealtime} = require('./media-realtime.cjs');
const {RemoteHost} = require('./remote-host.cjs');
const {RemoteClient} = require('./remote-client.cjs');
const {CollaborationHost} = require('./collaboration-host.cjs');
const {CollaborationClient} = require('./collaboration-client.cjs');
const {source:collaborationSource} = require('./collaboration-source.cjs');

const root = path.resolve(__dirname, '..');
const ui = path.join(root, 'renderer');
const homeURL = 'app://cognix/index.html';
const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
protocol.registerSchemesAsPrivileged([{scheme:'app', privileges:{standard:true, secure:true, supportFetchAPI:true}}]);

let windows, system, shared, maintenance, harnessStorage;
let clientUpdates, pendingUpgrade;
let locations, storageCache, pendingStorage;
let state;
let folders;
let library;
let projects;
let artifacts;
let providers;
let accountUsage;
let chatgpt, qwenAccount;
let modelTest;
let workspace;
let reviews, terminals;
let privacy, temporary, vault;
let media;
let browser;
const pendingReferences = new Map();
let extensions, presets, lastDetection;
let schedules, scheduleHost, webhookHost, polling, scheduleTimer;
let remoteHost, remoteClient;
let collaborationHost, collaborationClient;
const collaborationPreviews = new Map();
let vaultRevision = 0;
let probe;
const approved = new Set();
const runs = new Map();
const validateCache = () => locations.check('cache');
const bridge = () => ({...bridgePaths(root, app.isPackaged, process.resourcesPath, app.getPath('userData'),harnessStorage),
  imageDirectory:locations.paths.turnImages,validateCache});

function broadcastCatalog(kind,except) {
  for (const peer of windows.all()) {
    if (peer !== except && peer.ready && !peer.win.isDestroyed()) peer.win.webContents.send('catalog:changed',kind);
  }
}

function detectHarnesses(recent = false) {
  if (maintenanceState().activeId==='storage') return waitForRelocation().then(()=>detectHarnesses());
  if (recent && lastDetection && Date.now() - lastDetection.at < 30000) return lastDetection.items;
  if (!probe) probe = listHarnesses(bridge()).then(async items => {
    await system.observeApprovals(items);
    lastDetection = {at:Date.now(),items};return items;
  }).finally(() => {probe = null;});
  return probe;
}

async function connectionFor(request) {
  if (request.providerId == null || request.providerId === '') return;
  if (typeof request.providerId !== 'string') throw new Error('模型连接标识无效。');
  if (request.providerId === qwenAccountId) return qwenAccount.resolve(request);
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
  if (!selection?.providerId && selection?.useCliConfig !== true) throw new Error('请选择要测试的连接。');
  const request = {harness:selection.harness, providerId:selection.providerId,
    providerRevision:selection.providerRevision,model:selection.model,reasoningEffort:selection.reasoningEffort,
    runId:'connection-test', prompt:'只回复 OK。'};
  validateRun(request);
  // Use a fresh directory for the official CLI's one-turn check.
  let turn, directory, timer, cancelled = false;
  extensions.checkStart(request);
  modelTest = {providerId:request.providerId,profile:profileKey(request),stop() { cancelled = true; return turn?.stop(); }};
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
    if (url.pathname === '/terminal-assets/xterm.js') file = require.resolve('@xterm/xterm');
    if (url.pathname === '/terminal-assets/xterm.css') file = require.resolve('@xterm/xterm/css/xterm.css');
    if (url.pathname === '/shared-assets/model-capabilities.js') file = require.resolve('../build/shared/model-capabilities.js');
    try {
      if (url.pathname.startsWith('/pdf-assets/')) {
        const asset = await pdfAsset(url.pathname);
        return asset ? new Response(asset, {headers:{'Content-Type':'text/javascript; charset=utf-8',
          'Content-Security-Policy':csp, 'X-Content-Type-Options':'nosniff'}}) : new Response(null, {status:404});
      }
      const source = await net.fetch(pathToFileURL(file).href);
      const headers = new Headers(source.headers);
      headers.set('Content-Security-Policy', csp);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(source.body, {status:source.status, headers});
    } catch { return new Response(null, {status:404}); }
  });
  const allowClipboardWrite = (contents, permission, details) =>
    Boolean(windows.record(contents)) && contents?.getURL() === homeURL &&
    permission === 'clipboard-sanitized-write' && details?.isMainFrame !== false;
  const localMediaOwner = contents => contents?.getURL() === homeURL ? windows.record(contents)?.id : null;
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(allowClipboardWrite(contents, permission, details) ||
      media.permits(localMediaOwner(contents),permission,details.requestingUrl,details,false)));
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) =>
    allowClipboardWrite(contents, permission, details) || media.permits(localMediaOwner(contents),permission,origin,details,true));
  session.defaultSession.on('will-download', event => event.preventDefault());
}

const shellText = (zh,en) => system?.english() ? en : zh;
function updateCaption(entry,settings) {
  if (entry.win.isDestroyed()) return;
  const dark = isDarkTheme(settings,electron.nativeTheme);
  const icon = brandIcon(settings.brandPreset,darkIcon(settings,electron));
  if (entry.brandIcon !== icon) {
    setWindowBrand(entry.win,icon,app);
    entry.brandIcon = icon;
  }
  const contrast = settings.contrast === 'high' ||
    (settings.contrast === 'system' && electron.nativeTheme.shouldUseHighContrastColors);
  windows.caption(entry,dark,contrast);
}
function applyWindowPreferences(entry,settings) {
  if (entry.win.isDestroyed() || entry.win.webContents.isCrashed()) return;
  updateCaption(entry,settings);
  entry.win.webContents.setZoomFactor(fontZoom(settings.windowFont.fontSize));
  entry.win.webContents.send('desktop:settings',settings);
}
function applyDesktopPreferences(settings) {
  if (electron.nativeTheme.themeSource !== settings.theme) electron.nativeTheme.themeSource = settings.theme;
  applyNativeBrand(settings);
  for (const entry of windows.all()) if (entry.ready) applyWindowPreferences(entry,settings);
}
let dockIcon;
function applyNativeBrand(settings) {
  const brandDark = darkIcon(settings,electron);
  const icon = brandIcon(settings.brandPreset,brandDark);
  if (process.platform === 'darwin' && icon !== dockIcon) {
    app.dock.setIcon(icon);
    dockIcon = icon;
  }
  system?.syncTrayIcon();
  system?.syncShortcutIcons(icon);
  browser?.setAppearance({theme:settings.theme,contrast:settings.contrast,motion:settings.motion,
    brandPreset:settings.brandPreset,brandDark,
    fontPreset:settings.windowFont.fontPreset,fontFamily:settings.windowFont.fontFamily,zoom:fontZoom(settings.windowFont.fontSize)});
}
function updateBlocked() {
  return pendingStorage || windows.exiting || privacy.busy || privacy.needsRecovery || maintenanceState().activeId;
}

function storageBusy() {
  return Boolean(updateBlocked() || pendingUpgrade || updateWouldInterrupt() || extensions.changing.size);
}

async function manageStorage(entry,action,key) {
  if (action==='info') return locations.info(await storageCache.info());
  if (action==='open') return locations.open(key,shell);
  if (action==='schedule') return storageCache.schedule(key);
  const confirm=async (message,detail,button)=>{
    const answer=await dialog.showMessageBox(entry.win,{type:'question',message,detail,
      buttons:[shellText('取消','Cancel'),button],defaultId:0,cancelId:0,noLink:true});
    return answer.response===1 && !entry.win.isDestroyed() && !windows.exiting;
  };
  if (action==='clean') {
    if (!await confirm(shellText('清理可释放的缓存？','Clear unused cache?'),
      shellText('将清理旧更新包、闲置的临时文件和网页缓存。保留聊天、附件、登录状态和待安装的更新。',
        'Remove old downloads, unused temporary files and web cache. Keep chats, attachments, sign-ins and pending updates.'),
      shellText('清理','Clear'))) return {cancelled:true};
    return storageCache.clean();
  }
  if (!['choose','reset'].includes(action)) throw new Error('无效的存储请求。');
  const idle=()=>{
    if (storageBusy() || clientUpdates.transfer || clientUpdates.install)
      throw new Error(shellText('请等待任务、排队消息和更新完成，关闭正在运行的终端后重试。',
        'Wait for tasks, queued messages and updates to finish and close active terminals.'));
  };
  idle();
  let folder=null;
  if (action==='choose') {
    const choice=await dialog.showOpenDialog(entry.win,{properties:['openDirectory','createDirectory'],
      title:shellText('选择一个空文件夹','Choose an empty folder')});
    if (choice.canceled || !choice.filePaths[0]) return {cancelled:true};
    folder=choice.filePaths[0];
  }
  const plan=await locations.plan(key,folder);
  const size=(plan.bytes/1024**2).toFixed(1)+' MB';
  if (!await confirm(shellText('迁移数据并重启 CogniX？','Move data and restart CogniX?'),
    plan.destination+'\n\n'+shellText('预计迁移 '+size+'。校验通过后才会移除旧副本。其他单独设置的目录、账号和 CLI 保持不变。',
      'About '+size+' will move. Old copies are removed after verification. Other custom folders, accounts and CLIs stay in place.'),
    shellText('迁移并重启','Move and restart'))) return {cancelled:true};
  idle();
  return new Promise((resolve,reject)=>{
    pendingStorage={...plan,resolve,reject};
    app.quit();
  });
}

function updateWouldInterrupt() {
  // Include windows with unconsumed follow-ups as well as live CLI processes,
  // terminal sessions, remote work, scheduled runs, temporary chats and media.
  return Boolean(privacy.active() || modelTest ||
    shared.current?.chats?.some(chat=>chat.messages?.some(m=>m.queuedFollowup || m.queuedSteer)));
}

async function restartForUpdate(prepared,v) {
  if (updateBlocked()) throw failure('busy');
  const interrupting=updateWouldInterrupt();
  if (interrupting) {
    const answer=await dialog.showMessageBox({type:'warning',
      title:shellText('重启以更新 CogniX','Restart to update CogniX'),
      message:shellText('仍有任务正在运行或消息正在排队。','There are running tasks or queued messages.'),
      detail:shellText('现在重启会中断任务和终端，排队消息可能无法执行。也可以稍后再安装 '+v+'。',
        'Restarting interrupts tasks and terminals. Queued messages might not run. You can install '+v+' later.'),
      buttons:[shellText('稍后','Later'),shellText('中断并重启','Interrupt and restart')],defaultId:0,cancelId:0});
    if (answer.response!==1) return false;
  }
  if (updateBlocked()) throw failure('busy');
  return new Promise((resolve,reject)=>{
    pendingUpgrade={prepared,interrupting,resolve,reject};
    app.quit();
  });
}

function settleUpgrade(error) {
  const request=pendingUpgrade;
  pendingUpgrade=null;
  if (error) request?.reject(error);
  else request?.resolve(true);
}

function scheduleAllowed() {
  return started && !windows.exiting && privacy.prefs.historyEnabled && !privacy.busy && !privacy.needsRecovery;
}

function remoteAllowed() {
  return !windows.exiting && privacy.prefs.historyEnabled && !privacy.busy && !privacy.needsRecovery;
}
function pollSchedules(eventKey) {
  if (!scheduleAllowed() || (polling && !eventKey)) return;
  const job = privacy.mutate(async () => eventKey ? scheduleHost.unlock(eventKey) : scheduleHost.poll(await shared.read()));
  if (!eventKey) polling = job;
  job.catch(error => console.warn('计划任务检查失败',error.message)).finally(() => {if (polling === job) polling = null;});
}
// Search, image and share dialogs may hold snapshots from before a lock.
// Replace the old documents only after all workspaces have saved their drafts.
function invalidateVaultViews(chatId,openIn) {
  vaultRevision++;
  collaborationPreviews.clear();
  privacy.previews.clear();
  for (const pending of pendingReferences.values()) pending.finish('窗口已更新，请重新引用。');
  for (const entry of windows.all()) {
    if (entry.win.isDestroyed() || entry.win.webContents.isCrashed()) continue;
    browser.closeOwner(entry.id,chatId);
    const contents = entry.win.webContents;
    contents.send('vault:changed');
    const target = entry===openIn ? chatId : entry.selected;
    entry.initial = shared.current?.chats.some(c=>c.id===target && c.sealed) ? null : target;
    entry.ready = false;
    entry.preserveVisibility = true;
    entry.replacingDocument = true;
    contents.once('did-navigate',() => {entry.replacingDocument = false;});
    contents.reload();
  }
}
function installHandlers() {
  // Native file pickers may outlive the document that opened them. Recheck
  // its generation after selection and serialize the actual read and write.
  function fileWriteGuard(entry) {
    const revision = vaultRevision;
    return operation => privacy.mutate(() => {
      if (revision !== vaultRevision || entry.win.isDestroyed()) throw new Error('聊天保护状态已变化，请重新选择文件。');
      return operation();
    });
  }
  // Content writes already in progress must finish before a restore/clear.
  // Keep the window flush handshake and read-only snapshot reads available.
  const mutations = new Set(['state:commit','run:reserve','run:queue','projects:change','threads:placement',
    'whiteboard:save','artifact:site-address','artifact:comments','artifact:delivery','library:save','library:change','study:save','study:update',
    'providers:save','providers:set-dictation','providers:ensure-protocol','providers:update-model','providers:remove','workbench:terminal','workbench:git','workbench:review',
    'extensions:change','presets:save','presets:remove','schedules:save','schedules:state','schedules:manual','schedules:webhook-change',
    'remote:host','remote:pair','remote:peer','remote:sync','remote:job','collaboration:host','collaboration:preview','collaboration:publish','collaboration:join','collaboration:forget',
    'vault:view','browser:open','history:nativeList','history:nativeRead','native-cleanup:list','native-cleanup:apply']);
  function withWindow(channel, fn) {
    ipcMain.handle(channel, (event, ...args) => {
      const frame = event.senderFrame;
      const entry = windows.record(event.sender);
      if (!entry || entry.win.isDestroyed() || !frame ||
          frame.parent || frame.processId !== event.sender.mainFrame.processId ||
          frame.routingId !== event.sender.mainFrame.routingId || frame.url !== homeURL) {
        throw new Error('无效的桌面请求来源。');
      }
      if ((pendingUpgrade || pendingStorage) && (mutations.has(channel) && channel!=='state:commit' ||
          ['storage:manage','harness:storage','maintenance:update'].includes(channel) ||
          /^(harness:(install|official-update|login)|run:start|media:run|providers:test|privacy:(restore|clear|update)|vault:protect)$/.test(channel)))
        throw new Error('CogniX 正在准备重启。');
      if (entry.replacingDocument) throw new Error('窗口正在更新，请稍后重试。');
      if (privacy.needsRecovery && vault.hasPending() &&
          !['privacy:export','privacy:clear','privacy:restore','vault:lock','vault:unprotect','desktop:info','desktop:ready','privacy:info','state:load'].includes(channel))
        throw new Error('聊天保护操作尚待恢复，请重启 CogniX 后重试。');
      const invoke = () => isCoreCommand(channel)
        ? dispatchCore(channel,args,(...checked) => fn(entry,...checked))
        : fn(entry,...args);
      return mutations.has(channel) ? privacy.mutate(invoke) : invoke();
    });
  }
  const handle = (channel,fn) => withWindow(channel,(_entry,...args) => fn(...args));
  handle('collaboration:info',()=>({host:collaborationHost.info(),peers:collaborationClient.list(),allowed:remoteAllowed()}));
  handle('collaboration:host',(action,input)=>collaborationHost.local(action,input));
  withWindow('collaboration:preview',async (entry,input)=>{
    if (!remoteAllowed() || !collaborationHost.server) throw new Error('请先启用协作主机和聊天历史。');
    collaborationPreviews.delete(entry.id);
    const payload=await collaborationSource({shared,projects,library,presets,schedules,artifacts},input);
    if (!remoteAllowed() || entry.win.isDestroyed()) throw new Error('当前窗口或分享设置已变化。');
    const token=randomUUID();
    collaborationPreviews.set(entry.id,{payload,token,chatId:['chat','answer'].includes(input.kind) ? input.id : null,expires:Date.now()+900000});
    return {...payload,token};
  });
  withWindow('collaboration:publish',(entry,{token,include,parent,source,title}={})=>{
    const stored=collaborationPreviews.get(entry.id);
    if (!stored || stored.token!==token || Date.now()>stored.expires ||
        (stored.chatId && !shared.current?.chats.some(c=>c.id===stored.chatId && !c.sealed)))
      throw new Error('分享预览已失效，请重新预览。');
    const {payload}=stored;
    if (!Array.isArray(include) || !include.length || include.length>payload.blocks.length || new Set(include).size!==include.length ||
        include.some(index=>!Number.isInteger(index) || !payload.blocks[index] || payload.blocks[index].unavailable) ||
        (payload.kind==='page' && !include.includes(0))) throw new Error('请选择可分享的内容。');
    const result=collaborationHost.publish({kind:payload.kind,title,blocks:payload.blocks.filter((_block,index)=>include.includes(index))},parent,source);
    collaborationPreviews.delete(entry.id);return result;
  });
  handle('collaboration:link',raw=>collaborationClient.inspect(raw));
  handle('collaboration:join',(raw,name)=>collaborationClient.join(raw,name));
  handle('collaboration:objects',id=>collaborationClient.objects(id));
  handle('collaboration:object',(peer,id,action,input)=>collaborationClient.object(collaborationClient.row(peer),id,action,input));
  handle('collaboration:forget',id=>collaborationClient.forget(id));
  handle('remote:info',()=>({host:remoteHost.info(),peers:remoteClient.list(),allowed:remoteAllowed()}));
  handle('remote:host',(action,input) => {
    if (action==='configure') return remoteHost.config(input);
    if (action==='invite') return remoteHost.issue(input);
    if (action==='revoke') return remoteHost.revoke(input);
    if (action==='removeHistory') return remoteHost.removeHistory(input);
    if (action==='removeJob') return remoteHost.removeJob(input);
    throw new Error('未知的主机操作。');
  });
  handle('remote:pair',input=>remoteClient.pair(input));
  handle('remote:preview',input=>remoteClient.preview(input));
  handle('remote:peer',(id,action)=>remoteClient.change(id,action));
  handle('remote:status',id=>remoteClient.status(id));
  handle('remote:jobs',id=>remoteClient.jobs(id));
  handle('remote:job',(id,jobId,action,prompt)=>remoteClient.job(id,jobId,action,prompt));
  handle('remote:history',id=>remoteClient.historyList(id));
  handle('remote:sync',(peerId,action,input) => {
    if (action==='sync') return remoteClient.sync(peerId,input?.chatId,input?.resolve);
    if (action==='import') return remoteClient.importHistory(peerId,input?.id);
    throw new Error('未知的聊天同步操作。');
  });
  withWindow('media:mic',async (entry,purpose,token,quick) => {
    if (windows.exiting || privacy.busy || entry.closing || !entry.win.isVisible()) return false;
    return media.requestMic(entry.id,purpose,token,async () => {
      const route = purpose === 'dictation' && quick === true ? await providers.dictation() : null;
      if (quick && !route) return false;
      const allowed = () => !windows.exiting && !privacy.busy && !entry.closing &&
        !entry.win.isDestroyed() && entry.win.isVisible();
      if (!allowed()) return false;
      const key = route && JSON.stringify([route.providerId,route.providerRevision,route.model]);
      if (key && entry.dictationConsent === key) return true;
      const answer = await dialog.showMessageBox(entry.win,{
        type:'question',title:shellText('CogniX · 麦克风','CogniX · Microphone'),
        message:shellText('允许 CogniX 在本次操作中使用麦克风？','Allow CogniX to use the microphone for this action?'),
        ...(route && {checkboxLabel:shellText('本窗口后续使用此听写模型时不再询问','Remember this dictation model for this window'),checkboxChecked:false}),
        detail:route ? shellText('点停止或发送后，录音会发送至 ','Stop or Send submits the audio to ')+
          route.baseUrl+' · '+route.model : shellText('停止或关闭窗口后会释放麦克风。内置浏览器的网页没有这项权限。',
          'Stopping or closing the window releases the microphone. Web pages in the built-in browser have separate permissions.'),
        buttons:[route ? shellText('允许','Allow') : shellText('允许这一次','Allow once'),shellText('取消','Cancel')],defaultId:1,cancelId:1});
      if (answer.response !== 0 || !allowed()) return false;
      if (key && answer.checkboxChecked) entry.dictationConsent = key;
      return true;
    });
  });
  withWindow('media:release',(entry,token) => media.releaseMic(entry.id,token));
  withWindow('media:run',(entry,kind,request) => {
    if (windows.exiting || privacy.busy || privacy.needsRecovery || entry.closing) throw new Error('当前窗口无法开始媒体操作。');
    if (request?.chatId && shared.current?.chats.some(c=>c.id===request.chatId && c.sealed))
      throw new Error('此聊天已锁定。');
    if (!privacy.prefs.historyEnabled && ['image','transcribe'].includes(kind))
      throw new Error('请先启用普通对话记录，才能保存图片或听写草稿。');
    return kind === 'image' ? privacy.mutate(() => media.run(entry,kind,request)) : media.run(entry,kind,request);
  });
  withWindow('media:cancel',(entry,kind) => media.cancel(entry.id,kind));
  withWindow('media:save-image', (entry,attachment) => saveImage({attachment,state,commit:fileWriteGuard(entry),chooseDestination:async name => {
    const result = await dialog.showSaveDialog(entry.win,{defaultPath:name,title:shellText('图片另存为','Save image as')});
    return result.canceled ? null : result.filePath;
  }}));
  withWindow('browser:open',async (entry,{chatId,url} = {}) => {
    if (privacy.busy || windows.exiting) throw new Error('应用正在处理数据，请稍后重试。');
    if (!(await shared.read()).chats.some(chat => chat.id === chatId && !chat.sealed)) throw new Error('请选择已保存且未锁定的对话。');
    await browser.open({ownerId:entry.id,chatId,temporary:!privacy.prefs.historyEnabled,url:url ? sourceURL(url) : undefined});
  });
  withWindow('browser:grants',(entry,{chatId} = {}) => browser.grants({ownerId:entry.id,chatId}));
  withWindow('browser:received',(entry,id,error) => {
    const pending = pendingReferences.get(id);
    if (pending?.owner === entry.id) pending.finish(error);
  });
  handle('privacy:info',() => privacy.info());
  // Opaque preview handles belong to one local window and one vault generation.
  const historyReaders = new WeakMap();
  const nativeCleanup = new NativeCleanup({paths:bridge,shared,busy:()=>Boolean(privacy.busy || privacy.active() || maintenanceState().activeId)});
  async function nativeAccess(entry) {
    if (!privacy.prefs.historyEnabled || privacy.busy || privacy.needsRecovery || windows.exiting || entry.win.isDestroyed())
      throw new Error('请在保存聊天历史开启且本机数据可用时管理原生会话。');
    // Sealed placeholders deliberately contain no session identifiers. Do not
    // expose transcripts or classify them as orphaned without that knowledge.
    if ((await shared.read()).chats.some(chat=>chat.sealed))
      throw new Error('存在受保护的聊天，无法排除它们的原生记录。请先在「受保护的对话」中解除保护。');
  }
  withWindow('history:nativeList',async entry=>{
    await nativeAccess(entry);
    const reader = createNativeHistory(bridge);
    historyReaders.set(entry,{reader,revision:vaultRevision});
    const result = await reader.list();
    await nativeAccess(entry);
    return result;
  });
  withWindow('history:nativeRead',async (entry,id)=>{
    await nativeAccess(entry);
    const preview = historyReaders.get(entry);
    if (!preview || preview.revision !== vaultRevision) throw new Error('原生会话列表已失效，请重新打开。');
    const result = await preview.reader.read(id);
    await nativeAccess(entry);
    return result;
  });
  withWindow('native-cleanup:list',async entry=>{
    await nativeAccess(entry);
    return nativeCleanup.list();
  });
  withWindow('native-cleanup:apply',async (entry,input)=>{
    await nativeAccess(entry);
    return withIdleHarnesses(()=>nativeCleanup.apply(input));
  });
  handle('vault:view',({chatId,password}) => vault.view(chatId,password));
  for (const [channel,method] of [['vault:lock','lock'],['vault:unprotect','unlock']]) {
    withWindow(channel,(entry,{chatId,password}) => privacy.exclusive(async () => {
      await vault[method](chatId,password);
      invalidateVaultViews(chatId,method==='unlock' ? entry : null);
      return {chatId};
    },{purpose:'vault'}));
  }
  handle('privacy:update',patch => privacy.update(patch));
  handle('privacy:open-storage',async () => {
    const error = await shell.openPath(privacy.dataDirectory);
    if (error) throw new Error(error);
  });
  const backupFilters = [{name:'CogniX Backup',extensions:['json']}];
  withWindow('privacy:export',async (entry,options) => {
    const chatId = options?.chatId;
    if (chatId != null && (typeof chatId !== 'string' || !chatId || chatId.length > 200)) throw new Error('聊天编号无效。');
    const file = await dialog.showSaveDialog(entry.win,{title:shellText('导出 CogniX 备份','Export CogniX backup'),
      defaultPath:'CogniX-'+(chatId ? 'chat' : 'backup')+'-'+new Date().toISOString().slice(0,10)+'.cognix.json',filters:backupFilters});
    if (file.canceled || !file.filePath) return null;
    const result = await privacy.exclusive(() => privacy.backup.exportFile(file.filePath,{chatId}),{idle:false});
    return {...result,fileName:path.basename(file.filePath)};
  });
  withWindow('privacy:preview',async entry => {
    privacy.forget(entry.id);
    const file = await dialog.showOpenDialog(entry.win,{title:shellText('预览备份','Preview backup'),filters:backupFilters,properties:['openFile']});
    if (file.canceled || !file.filePaths.length) return null;
    return privacy.preview(entry.id,file.filePaths[0]);
  });
  withWindow('privacy:restore',(entry,options) => privacy.restore(entry.id,options));
  withWindow('privacy:clear',async (entry,{scope} = {}) => {
    if (!['history','all-content'].includes(scope)) throw new Error('清理范围无效。');
    const all = scope === 'all-content';
    const result = await dialog.showMessageBox(entry.win,{type:'warning',
      title:shellText('清理本机数据','Clear local data'),
      message:all ? shellText('清除本机聊天和资料内容？','Clear local chats and library content?') :
        shellText('清除本机全部聊天历史？','Clear all local chat history?'),
      detail:all ? shellText('将清除聊天及图片、项目、记忆、资料、评审、预设、计划任务、终端、浏览器数据、远程配对和同步记录，以及本机托管的分享和协作身份。工作文件、CLI 配置、已有备份和其他设备上的数据会保留。',
        'Removes local chats, images, projects, memories, materials, reviews, presets, schedules, terminal and browser data, remote pairings and synced records, and locally hosted shares and collaboration identities. Workspace files, CLI settings, backups and data on other devices remain.') :
        shellText('将清除聊天、草稿、图片、成果索引、评审、计划运行记录、本机的远程任务及同步副本，以及本机托管的聊天、回答、任务和成果分享。项目资料、记忆、计划定义及工作文件会保留。',
          'Removes local chats, drafts, images, artifact records, reviews, schedule runs, remote jobs and synced copies, and locally hosted shares of chats, answers, artifacts and tasks. Project materials, memories, schedules and workspace files remain.'),
      buttons:[shellText('取消','Cancel'),shellText('清除','Clear')],defaultId:0,cancelId:0});
    return result.response === 1 ? privacy.clear(scope) : null;
  });
  withWindow('temporary:start',(entry,request) => {
    if (windows.exiting || privacy.busy) throw new Error('应用正在处理数据，请稍后重试。');
    return temporary.start(entry.id,request);
  });
  withWindow('temporary:stop',entry => temporary.stop(entry.id));
  const catalogChange = (channel,kind,fn) => withWindow(channel,async (owner,...args) => {
    const result = await fn(...args);
    broadcastCatalog(kind,owner);
    return result;
  });
  handle('extensions:list',context => extensions.list(context));
  catalogChange('extensions:change','extensions',(context,op) => extensions.change(context,op));
  withWindow('extensions:choose-source',async ({win}) => {
    const result = await dialog.showOpenDialog(win, {title:shellText('选择本机扩展来源目录','Select local extension folder'),properties:['openDirectory']});
    return result.canceled ? null : result.filePaths[0];
  });
  handle('presets:list',() => presets.list());
  catalogChange('presets:save','presets',input => presets.save(input));
  catalogChange('presets:remove','presets',input => presets.remove(input));
  handle('schedules:list',() => schedules.list());
  handle('schedules:webhook-info',id => webhookHost.info(id));
  handle('schedules:webhook-change',input => webhookHost.change(input));
  handle('schedules:save',async input => {
    if (!scheduleAllowed()) throw new Error('请先开启聊天历史，再配置计划任务。');
    await projects.runDirectory({projectId:input.projectId || null,cwd:input.cwd || ''},workspace);
    if (input.providerId === qwenAccountId) qwenAccount.resolve(input);
    else if (input.providerId) {
      // Inspect only public configuration here. Account tokens are resolved by
      // the existing part-02 runner at the time of each actual execution.
      const account = input.providerId.startsWith('chatgpt:');
      const rows = account ? (await chatgpt.list()).accounts.filter(row => row.connected) : await providers.list();
      const row = rows.find(item => item.id === input.providerId);
      const model = row?.models?.find(model => model.id === input.model);
      if (model?.enabled === false) throw new Error('计划任务的模型已停用，请重新选择模型。');
      if (!row || row.revision !== input.providerRevision ||
          !(account ? input.harness === 'codex' : supportsConnection(input.harness,{...row,model:input.model})) ||
          !model) throw new Error('模型连接已变化，请重新选择连接和模型。');
    }
    const task = await schedules.save(input);
    await webhookHost.refresh();
    return task;
  });
  handle('schedules:state',async input => {
    if (input.state === 'active' && !scheduleAllowed()) throw new Error('请先开启聊天历史。');
    const task = await schedules.updateState(input);
    await webhookHost.refresh();
    return task;
  });
  handle('schedules:manual',(id,key) => scheduleHost.manual(id,key));
  withWindow('schedule:failed',(entry,id,detail) => scheduleHost.fail(entry.id,id,detail));
  withWindow('schedules:result',async (entry,id) => {
    const run = (await schedules.list()).runs.find(row => row.id === id);
    const chat = run?.chatId && (await shared.read()).chats.find(row => row.id === run.chatId);
    if (!chat || chat.sealed) throw new Error('本次对话已锁定、已清除或尚未生成。');
    windows.navigate(entry,{type:'chat',chatId:chat.id,replyId:run.replyId});
  });
  handle('state:load', async () => {
    const snapshot = await shared.read();
    if (privacy.needsRecovery && vault.hasPending()) throw new Error('聊天保护操作尚待恢复，请重启 CogniX。');
    return snapshot;
  });
  handle('image:load', attachment => state.loadImage(attachment));
  withWindow('state:commit', async (entry, patch) => {
    const snapshot = await shared.commit(privacy.historyPatch(patch,entry.id),{
      source:entry.id,primary:entry.key === 'main',isReading:chatId => windows.isReading(chatId),
    });
    await scheduleHost.observe(snapshot);
    for (const edit of patch?.edits || []) {
      if (edit.remove && !snapshot.chats.some(c => c.id === edit.id)) reviews.dropChat(edit.id);
    }
    return snapshot;
  });
  function workbench(name, action) {
    withWindow('workbench:'+name,async (entry,context,op) => {
      if (windows.exiting) throw new Error('CogniX 正在退出。');
      const chat = (await shared.read()).chats.find(c => c.id === context?.chatId);
      if (!chat || chat.sealed || (chat.cwd || '') !== (context.cwd || '') || (chat.projectId || null) !== (context.projectId || null))
        throw new Error('对话的工作目录已变化，请重新打开工作区。');
      // Historical annotations and patches belong to the chat. Reading them
      // still works after a checkout has moved or been deleted.
      if (name==='review') {
        const resolve=async current=>{
          const {directory}=projects.workingDirectory(current,workspace);
          return current.threadWorkspace ? projects.threadWorkspaces.resolve(current,directory,{readOnly:true}) : directory;
        };
        const cwd=await resolve(chat).catch(()=>null);
        if (!['rewind-preview','rewind-apply'].includes(op?.type)) return action(cwd,op,chat.id);
        const current=()=>shared.current.chats.find(c=>c.id===chat.id);
        const revision=vaultRevision;
        const busy=()=>windows.exiting || entry.win.isDestroyed() || entry.closing || revision!==vaultRevision ||
          !privacy.prefs.fileRewindEnabled || !privacy.prefs.historyEnabled || !cwd || shared.leases.has(chat.id) ||
          reviews.running(cwd) || [...terminals.sessions.values()].some(s=>s.info.status==='running' && reviews.overlaps(cwd,s.info.cwd));
        return reviews.rewind.action({entry,chatId:chat.id,current,cwd,busy,confirm:async rows=>{
          if (busy() || !entry.win.isFocused()) return false;
          const count=rows.filter(item=>item.action==='remove').length;
          const answer=await dialog.showMessageBox(entry.win,{
            type:'warning',defaultId:0,cancelId:0,noLink:true,
            buttons:[shellText('取消','Cancel'),shellText('撤销文件改动','Undo file changes')],
            message:shellText('确定撤销本轮的 '+rows.length+' 个文件改动？','Undo changes to '+rows.length+' files?'),
            detail:shellText('将移除 '+count+' 个本轮新文件，其余文件恢复到运行前。对话和 Git 暂存区保持不变。没有自动重做。',
              'Removes '+count+' newly created files and restores the others. Chat and the Git index stay intact. No automatic redo.')+
              '\n\n'+cwd+'\n'+rows.map(row=>row.path).join('\n'),
          });
          if (answer.response!==1 || busy()) return false;
          await shared.read();
          return !busy() && Boolean(current()) && await resolve(current()).catch(()=>null)===cwd;
        }},op);
      }
      if (reviews.rewind.writing && ['git','terminal'].includes(name)) throw new Error('正在撤销文件改动，请稍后重试。');
      const cwd = await projects.runDirectory(chat,workspace);
      return action(cwd,op,chat.id);
    });
  }
  workbench('files',(cwd,op) => runFileAction(cwd,op,shell));
  workbench('git',(cwd,op) => runGitAction(cwd,op,{approvedDirectories:approved}));
  workbench('terminal',(cwd,op) => terminals.action(cwd,op));
  workbench('review',(cwd,op,chatId) => reviews.action(cwd,chatId,op));
  withWindow('threads:placement',(entry,action,input)=>placement({
    shared,projects,workspace,entry,privacy,store:projects.threadWorkspaces,terminals,artifacts,dialog,shell,t:shellText,
    providers,catalog:threadCatalog,detected:()=>lastDetection?.items || [],
  },action,input));
  handle('run:cancel-batch',input=>cancelBatch({shared,runs},input));
  withWindow('run:reserve', async (entry, request) => {
    if (windows.exiting) throw new Error('CogniX 正在退出。');
    if (!privacy.prefs.historyEnabled) throw new Error('已关闭聊天历史，请使用临时聊天。');
    for (const run of runs.values()) if (run.chatId === request.chatId) run.prediction?.cancel();
    let approved;
    if (request.threadGroup) {
      if (!privacy.prefs.internalThreads) throw new Error('项目线程协作已关闭。');
      const paths=bridge();
      paths.env.COGNIX_MANAGED_ONLY='1';
      // Check the current installations just before reserving. Unrelated
      // and explicitly excluded CLIs should never be started by this check.
      const {sourceHarness,targets}=request.threadGroup;
      const participants=[...new Set([sourceHarness,...targets.map(t=>t.harness)])];
      const items=await listHarnesses(paths,true,participants);
      checkRoster(request.threadGroup,items,privacy.prefs.internalThreads);
      if (request.threadGroup.targets.length>1 && !request.threadGroup.placement)
        throw new Error('请先选择每个线程的工作目录或逐个执行。');
      const {chats}=await shared.read();
      approved=await threadPlan.take({entry,projects,workspace},chats.find(c=>c.id===request.chatId),request.threadGroup,items);
      const prior=[request.chatId,...request.threadGroup.targets.filter(t=>!t.create).map(t=>t.chatId)];
      for (const id of prior) {
        const chat=chats.find(c=>c.id===id);
        if (chat?.threadWorkspace) await projects.runDirectory(chat,workspace);
      }
      if (!privacy.prefs.internalThreads) throw new Error('项目线程协作已关闭。');
      if (!privacy.prefs.historyEnabled || entry.win.isDestroyed() || windows.exiting) throw new Error('线程请求已失效。');
    }
    return shared.reserve(request,entry.id,approved);
  });
  handle('run:queue', request => {
    if (windows.exiting) throw new Error('CogniX 正在退出。');
    if (request?.action === 'add' && !privacy.prefs.historyEnabled) throw new Error('已关闭聊天历史，请使用临时聊天。');
    if (request?.action === 'steer' || request?.action === 'steerDraft') {
      if (!privacy.prefs.historyEnabled) throw new Error('聊天历史已关闭。');
      return shared.steerQueued(request,(runId,action) => {
        const run = runs.get(runId);
        if (!run || run.chatId !== request.chatId || shared.wasCancelled(runId))
          throw Object.assign(new Error('任务已停止或结束。'),{deliveryNotSent:true});
        return run.control(action);
      }).then(()=>null);
    }
    return shared.queue(request);
  });
  withWindow('run:finish-queue', (entry, queueId) => {
    shared.finishQueue(queueId,entry.id);
    void windows.retireHidden(entry);
  });
  withWindow('run:release', async (entry, id, queueId) => {
    await shared.finishRun(id,entry.id,queueId);
    void windows.retireHidden(entry);
  });
  ipcMain.on('state:flushed', (event,token,ok) => {
    if (event.senderFrame?.url === homeURL && !event.senderFrame.parent)
      windows.flushed(event.sender,token,ok);
  });
  withWindow('desktop:info', entry => ({...windows.info(entry),settings:system.settings()}));
  handle('desktop:fonts', () => system.fontFamilies());
  withWindow('desktop:save-theme',async entry => {
    const commit = fileWriteGuard(entry);
    const theme = system.exportTheme();
    const file = await dialog.showSaveDialog(entry.win,{title:shellText('导出 CogniX 主题','Export CogniX theme'),
      defaultPath:'CogniX.theme.json',filters:[{name:'CogniX Theme',extensions:['json']}]});
    if (file.canceled || !file.filePath) return false;
    if (path.extname(file.filePath).toLowerCase()!=='.json') throw new Error(shellText('请另存为 JSON 文件。','Save the theme as a JSON file.'));
    await commit(() => fs.writeFile(file.filePath,theme,'utf8'));
    return true;
  });
  handle('desktop:show-codex-permissions', async () => {
    shell.showItemInFolder(await codexConfigFile(bridge().codexPermissionFile));
  });
  withWindow('desktop:ready', entry => {
    applyWindowPreferences(entry,system.settings());
    windows.ready(entry);
    void clientUpdates.windowReady().catch(()=>{});
    pollSchedules();
  });
  handle('maintenance:info',() => maintenance.info());
  handle('maintenance:check',() => maintenance.check());
  handle('maintenance:update',(action,version)=>clientUpdates.command(action,version));
  handle('maintenance:report',() => maintenance.report());
  withWindow('desktop:action', (entry,action) => desktopAction(action,entry));
  handle('desktop:update', async patch => {
    await system.configure(patch);
    const settings = system.settings();
    for (const run of runs.values()) if (!predictionEnabled(settings,run.harness)) run.prediction?.cancel();
    if (!settings.tray && !windows.all().some(entry => entry.win.isVisible())) windows.show('main');
    return settings;
  });
  async function currentDirectory(context) {
    const chat=context?.id && (await shared.read()).chats.find(c=>c.id===context.id);
    if (chat?.sealed) throw Error('此聊天已锁定。');
    return chat?.threadWorkspace ? projects.runDirectory(chat,workspace) : projects.workingDirectory(context,workspace).directory;
  }
  handle('folder:current',currentDirectory);
  withWindow('folder:choose', async ({win}, context, includeName) => {
    let defaultPath;
    if (context) {
      try {defaultPath=await currentDirectory(context);} catch {}
    }
    const {canceled, filePaths} = await dialog.showOpenDialog(win, {
      title:shellText('选择工作目录','Choose working directory'), properties:['openDirectory', 'createDirectory'],
      ...(defaultPath && {defaultPath}),
    });
    if (canceled || !filePaths.length) return null;
    const folder = await fs.realpath(filePaths[0]);
    approved.add(folder);
    await folders.write([...approved]);
    return includeName === true ? {directory:folder, name:path.parse(folder).base} : folder;
  });
  handle('files:import', (name, bytes, asPdf) => asPdf === true ? require('./files.cjs').pdfOriginal(name,bytes) : importBytes(name, bytes));
  handle('source:open', url => shell.openExternal(sourceURL(url)));
  handle('artifact:site-address', (id, value) => artifacts.siteAddress(id, value));
  handle('artifact:preview', id => artifacts.preview(id));
  withWindow('artifact:delivery', (entry,action,input) =>
    require('./artifact-delivery.cjs').deliveryAction({artifacts,shared,projects,workspace,privacy,
      async chooseDestination(name) {
        const choice = await dialog.showSaveDialog(entry.win,{title:shellText('另存交付时版本','Save the delivered version'),defaultPath:name});
        return choice.canceled || entry.win.isDestroyed() ? null : choice.filePath;
      },
      notify(id) {
        for (const target of windows.all()) if (target.ready && !target.win.isDestroyed())
          target.win.webContents.send('artifact:delivery-changed',id);
      }},action,input));
  handle('artifact:comments', (id, op) => require('./artifact-comments.cjs').artifactComments(artifacts, id, op));
  withWindow('artifact:action', (entry, id, action) => {
    const host = {
      commit:fileWriteGuard(entry),
      open:filename => shell.openPath(filename),
      reveal:filename => shell.showItemInFolder(filename),
      async chooseDestination(name) {
        const choice = await dialog.showSaveDialog(entry.win, {title:shellText('成果另存为','Save a copy of this file'), defaultPath:name});
        return choice.canceled ? null : choice.filePath;
      },
    };
    if (id && typeof id === 'object') return require('./turn-file-actions.cjs').turnFileAction(id,action,
      {entry,electron,shared,projects,workspace,reviews,artifacts,t:shellText},host);
    if (!['open','reveal','saveAs'].includes(action)) throw new Error(shellText('未知的成果操作。','Unknown file action.'));
    return artifacts.act(id,action,host);
  });
  withWindow('files:folder', async ({win}) => {
    const {canceled, filePaths} = await dialog.showOpenDialog(win, {
      title:shellText('引用文件夹的一级目录清单','Reference a folder listing'), properties:['openDirectory'],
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
  handle('study:open', (kind,id) => library.openStudy(kind,id));
  handle('study:save', (kind,input) => library.saveStudy(kind,input));
  handle('study:update', (kind,id,revision,round) => library.updateStudy(kind,id,revision,round));
  handle('projects:list', () => projects.list());
  handle('projects:open-directory', async id => {
    const directory = await projects.boundDirectory(id);
    const error = await shell.openPath(directory);
    if (error) throw new Error(shellText('无法在资源管理器中打开项目目录。','Could not open the project folder in File Explorer.'));
  });
  handle('projects:page-history', request => projects.pageHistory(request));
  handle('whiteboard:read', id => require('./whiteboard.cjs').whiteboard(projects, id));
  handle('whiteboard:save', (id, update) => {
    if (!update) throw new Error('缺少白板内容。');
    return require('./whiteboard.cjs').whiteboard(projects, id, update);
  });
  catalogChange('projects:change','projects', op => projects.change(op));
  handle('providers:dictation',() => providers.dictation());
  catalogChange('providers:set-dictation','providers',async selection => {
    const result = await providers.setDictation(selection);
    for (const entry of windows.all()) delete entry.dictationConsent;
    return result;
  });
  handle('providers:info', () => ({templates:providerTemplates, protocols, compatibility:supportedProtocols}));
  const compatibleHarnesses = row => Object.keys(supportedProtocols).filter(id => supportsConnection(id,row));
  async function threadCatalog() {
    const [local, {accounts,active}] = await Promise.all([providers.list(), chatgpt.list()]);
    return [...local.map(row => ({...row,kind:'api',authMethod:'api-key',authState:row.hasKey ? 'key-saved' : 'no-key',
      catalogState:'ready',harnesses:compatibleHarnesses(row)})),
      ...accounts.map(row => ({...row,active:row.id === active})),...qwenAccount.list()];
  }
  handle('providers:list',threadCatalog);
  handle('providers:probe', (url,protocol) => providers.probe(url,protocol));
  handle('providers:preview', (url, protocol, model) => {
    const endpoints = providerEndpoints(url, protocol, model);
    return {...endpoints, harnesses:compatibleHarnesses({protocol,baseUrl:endpoints.baseUrl})};
  });
  function stopProviderServices(id) {
    const ids = [id,...protocols.map(protocol => routeId(id,protocol.id))];
    return Promise.all(ids.flatMap(key => [extensions.cancelAuthorization(key),media.stopProvider(key)]));
  }
  catalogChange('providers:save','providers', async (draft, id, expected) => {
    const result = await providers.save(draft,id,expected);
    if (id) await stopProviderServices(id);
    return result;
  });
  catalogChange('providers:ensure-protocol','providers',(...args) => providers.ensureProtocol(...args));
  catalogChange('providers:update-model','providers',(id,revision,expected,draft) =>
    providers.updateModel(id,revision,expected,draft));
  catalogChange('providers:remove','providers', async id => {
    const result = await providers.remove(id);
    await stopProviderServices(id);return result;
  });
  handle('providers:discover', (draft,id) => maintenance.track('catalog',{providerId:id || draft?.id,protocol:draft?.protocol},
    () => providers.discover(draft,id)));
  handle('providers:test', selection => maintenance.track('model',selection,() => testModel(selection)));
  handle('chatgpt:list', () => chatgpt.list());
  withWindow('qwen-subscription:signin', entry => qwenAccount.signIn(entry.id));
  withWindow('qwen-subscription:cancel', entry => qwenAccount.cancel(entry.id));
  handle('qwen-subscription:disconnect', revision => qwenAccount.disconnect(revision));
  withWindow('chatgpt:signin', (entry,id) => chatgpt.signIn(id,entry.id,phase => {
    const event = coreEvent('chatgpt:signin-phase',phase);
    if (event && !entry.win.isDestroyed() && entry.win.webContents.getURL() === homeURL)
      entry.win.webContents.send('chatgpt:signin-phase',event);
  }));
  withWindow('chatgpt:cancel', entry => chatgpt.cancel(entry.id));
  handle('chatgpt:select', id => chatgpt.select(id));
  handle('chatgpt:models', id => maintenance.track('account',{providerId:id,harness:'codex'},
    () => chatgpt.refreshModels(id)));
  handle('chatgpt:usage', () => shell.openExternal('https://chatgpt.com/settings/usage'));
  handle('chatgpt:disconnect', async id => {
    const revoke = chatgpt.disconnect(id);
    const affected = [...runs.values(), modelTest].filter(turn => turn?.providerId === id);
    const [result] = await Promise.all([revoke,temporary.stopProvider(id),extensions.cancelAuthorization(id),Promise.allSettled(affected.map(turn => turn.stop()))]);
    return result;
  });
  handle('harness:list', () => {
    clearCodexModelCache();
    return detectHarnesses();
  });
  withWindow('storage:manage',manageStorage);
  withWindow('harness:storage',async (entry,action) => {
    if (action==='info') return harnessStorage.info();
    if (action==='open') return harnessStorage.open(shell);
    if (!['choose','restore'].includes(action) || windows.exiting) throw new Error('无法更改智能体安装位置。');
    let folder=null;
    if (action==='choose') {
      const choice=await dialog.showOpenDialog(entry.win,{properties:['openDirectory','createDirectory'],
        title:shellText('选择空文件夹作为智能体安装位置','Choose an empty folder for agents')});
      if (choice.canceled || !choice.filePaths[0]) return {cancelled:true};
      folder=choice.filePaths[0];
      const target=await fs.realpath(folder);
      if (locations.folders.some(dir=>overlaps(dir,target)))
        throw new Error(shellText('智能体安装位置不能和数据目录重叠。','Agent installations cannot overlap data folders.'));
    }
    const result=await harnessStorage.change(bridge(),folder,async ({count,bytes,target,offline})=>{
      const size=(bytes/1024**2).toFixed(1)+' MB';
      const answer=await dialog.showMessageBox(entry.win,{type:offline?'warning':'question',
        message:offline ? shellText('安装目录不可用，仍要恢复默认位置吗？','Reset while the agent folder is unavailable?') :
          count ? shellText('将 '+count+' 个智能体迁移到新位置？','Move '+count+' installed agent(s) to this folder?') :
          shellText('使用这个文件夹安装智能体？','Install agents in this folder?'),
        detail:target+'\n\n'+(offline ? shellText('原目录的文件将保留。需要重新下载智能体，账号和聊天记录不受影响。',
          'Files in the old folder will remain. You will need to download the agents again. Accounts and chats are unaffected.') :
          (count ? shellText('包含回滚版本，共 '+size+'。文件校验通过后将移除旧副本。','Includes rollback versions ('+size+'). Old copies are removed after verification. '):'')+
          shellText('登录信息、设置和聊天记录保留在原处。','Sign-ins, settings and chats stay where they are.')),
        buttons:[shellText('取消','Cancel'),offline?shellText('恢复默认','Reset'):count?shellText('迁移','Move'):shellText('确定','Confirm')],
        defaultId:0,cancelId:0,noLink:true});
      if (answer.response!==1 || windows.exiting || entry.win.isDestroyed()) return false;
      await probe;
      if (runs.size || modelTest || extensions.changing.size)
        throw new Error('智能体正在使用或更新，请等任务结束并关闭 CLI 登录窗口后重试。');
      return !windows.exiting && !pendingStorage;
    });
    if (!result.cancelled) { await probe; lastDetection=null; }
    return result;
  });
  handle('harness:check-update', (id,channel) => checkHarnessUpdate(bridge(),id,channel));
  handle('harness:maintenance-state', maintenanceState);
  harnessProgress.on('change',state => {
    for (const entry of windows.all()) {
      if (entry.ready && !entry.win.isDestroyed()) entry.win.webContents.send('harness:maintenance-change',state);
    }
  });
  handle('harness:codex-model-settings', async ({chatId,cwd,projectId} = {}) => {
    const chat=chatId && (await shared.read()).chats.find(item => item.id===chatId);
    const directory=await projects.runDirectory(chat?.sideChat || chat?.threadWorkspace ? chat : {cwd,projectId},workspace);
    return inspectHarness('codex',() => readCodexModelSettings(bridge(),directory));
  });
  handle('account-usage:read', selection => {
    const read = () => accountUsage.read(selection);
    return selection?.harness === 'codex' && !selection.providerId ? inspectHarness('codex',read) : read();
  });
  handle('account-usage:open', source => {
    if (typeof source !== 'string' || !Object.hasOwn(usagePages,source)) throw new Error('未知的账号管理入口。');
    return shell.openExternal(usagePages[source]);
  });
  handle('harness:login', async (id, context) => {
    const chat=context?.chatId && (await shared.read()).chats.find(c=>c.id===context.chatId);
    const directory = id === 'gemini' && context
      ? await projects.runDirectory(chat?.threadWorkspace ? chat : {cwd:context.cwd, projectId:context.projectId}, workspace) : workspace;
    return withHarnessInUse(id,()=>openHarnessLogin(bridge(), id, directory));
  });
  async function changeHarness(id,operation,version) {
    try { return await installHarness(bridge(),id,operation,version); }
    finally {
      // A detection begun before the change may still describe the previous CLI.
      if (id==='codex') clearCodexModelCache();
      await probe; lastDetection = null;
    }
  }
  handle('harness:install', (id,operation) => changeHarness(id,operation));
  handle('harness:official-update', (id,version) => changeHarness(id,'official-update',version));
  withWindow('run:prediction', async (entry,runId,replyId,accept) => {
    const run = runs.get(runId);
    if (!run?.prediction || run.owner !== entry.id || run.predictionReply !== replyId) return null;
    const allowed = () => !windows.exiting && !entry.closing && !entry.win.isDestroyed() && entry.win.isVisible() &&
      privacy.prefs.historyEnabled && !privacy.busy && !privacy.needsRecovery && predictionEnabled(system.prefs,run.harness) &&
      !shared.wasCancelled(runId);
    if (!accept || !allowed()) {
      run.prediction.cancel();
      return null;
    }
    const text = await run.prediction.sample();
    return allowed() ? text : null;
  });
  withWindow('run:start', async (entry,request) => {
    validateRun(request);
    scheduleHost.validateRequest(entry.id,request);
    extensions.checkStart(request);
    const owner = entry.win.webContents;
    if (!request.chatId || !shared.owned(request.runId,entry.id,request.chatId)) throw new Error('此窗口没有取得该对话的生成权限。');
    if (runs.has(request.runId)) throw new Error('相同请求正在运行。');
    // A queued release can finish while read() drains. Never reinterpret a
    // released thread as an ordinary turn or adopt a replacement reservation.
    const lease = shared.leases.get(request.chatId);
    const requireLease = () => {
      if (!lease || shared.leases.get(request.chatId) !== lease) throw new Error('此请求的生成权限已失效。');
    };
    let planExpired=false;
    const emit = event => {
      if (event.type === 'session' && request.forkFrom) {
        const lease = shared.leases.get(request.chatId);
        if (lease?.runId === request.runId) delete lease.forkSource;
      }
      if (planExpired && event.type==='cancelled') event={...event,message:shellText('达到计划时限，已停止。','Stopped at the plan time limit.')};
      forwardRunEvent(owner,'run:event',{...event,runId:request.runId});
    };
    const notify = async reason => {
      const snapshot = await shared.read();
      const chat = snapshot.chats.find(chat => chat.id === request.chatId);
      if (!chat || windows.exiting || windows.isReading(request.chatId)) return;
      system.notify(chat.id,chat.title,reason);
    };
    if (windows.exiting || shared.wasCancelled(request.runId)) {emit({type:'cancelled'}); return;}
    let cancelled = false;
    let stepInputs;
    let initialReplyId;
    const waiting = new AbortController();
    const starting = (async () => {
      const snapshot = await shared.read();
      const chat = snapshot.chats.find(item => item.id === request.chatId);
      requireLease();
      initialReplyId = chat?.messages.find(m => m.pendingRunId === request.runId && m.status === 'pending')?.id;
      checkThreadStart(chat,lease,request,initialReplyId);
      const parent=chat?.messages.find(m=>m.id===initialReplyId)?.parentId;
      const instruction=chat?.messages.find(m=>m.id===parent && m.role==='user')?.text || '';
      const delegated=Boolean(lease?.threadGroup || lease?.threadSource);
      if (delegated && !privacy.prefs.internalThreads) throw new Error('项目线程协作已关闭。');
      const intent=!delegated && threadIntent.parse(instruction);
      if (intent?.action==='create' && (chat?.projectId || intent.suggest || intent.distinct || intent.include?.length || intent.exclude?.length || intent.unresolved))
        throw new Error('请从项目输入框或「新建线程」发起协作。未转交终端执行。');
      if (lease?.threadGroup || lease?.threadSource) {
        if (lease.started) throw new Error('此线程任务已提交，请勿重复发送。');
        lease.started = true;
      }
      if (lease.after?.length) {
        emit({type:'status',text:shellText('按顺序执行，正在等待前面的线程。','Queued behind earlier threads.')});
        try { await waitForPredecessors(shared,lease,waiting.signal); }
        catch (error) {
          if (cancelled || windows.exiting) {emit({type:'cancelled'});return;}
          throw error;
        }
        requireLease();
        checkThreadStart(shared.current.chats.find(c=>c.id===chat.id),lease,request,initialReplyId);
        if (!privacy.prefs.historyEnabled || !privacy.prefs.internalThreads) throw new Error('项目线程协作已关闭。');
      }
      let projectThreadTools,threadReport,connection;
      async function finishUnstartedSummary(error) {
        // The parent CLI has not run. The previous native session is still
        // safe to resume even if a finished target vanished during setup.
        const session = request.sessionId ? {sessionResumable:true,sessionId:request.sessionId} : {};
        if (!error || cancelled || windows.exiting) emit({type:'cancelled',...session});
        else {
          emit({type:'error',message:error.message,...session});
          await notify('error').catch(() => {});
        }
      }
      if (lease?.threadGroup) {
        const project = projects.list().projects.find(p => p.id === chat.projectId);
        if (!project) throw new Error('原项目已不存在。');
        const coordination = projectThreadRun({shared,sourceId:chat.id,lease,projectName:project.name,
          signal:waiting.signal,emit,english:system.english(),
          allowed:() => !cancelled && !windows.exiting && !owner.isDestroyed() && privacy.prefs.historyEnabled && privacy.prefs.internalThreads});
        try {
          // Start no parent CLI, file watcher or review until dispatch finishes.
          // The parent never occupies a CLI slot while its targets need one.
          threadReport = await coordination.prepareReport({prompt:request.prompt,prefs:system.prefs,modelInfo:async () => {
            connection = await connectionFor(request);
            return connection?.modelInfo;
          }});
          if (cancelled || windows.exiting) return finishUnstartedSummary();
          projectThreadTools = coordination.tools;
        } catch (error) {
          return finishUnstartedSummary(error);
        }
      }
      if (request.harness === 'stepcode') {
        if (!initialReplyId) throw new Error('未找到需要运行的 Step Code 回答。');
        stepInputs = new StepInputs(shared,request,lease,initialReplyId);
      }
      // Lock the source before async workspace/connection checks. A tip-only
      // CLI cannot exclude an intervening message from another window.
      if (request.forkFrom && !request.forkFrom.replayQuestionId) {
        if (!lease || shared.leases.has(request.forkFrom.chatId)) throw new Error('原对话正在运行，请稍后再创建分支。');
        lease.forkSource = request.forkFrom.chatId;
      }
      if (chat?.threadWorkspace && ((chat.cwd || '')!==(request.cwd || '') || chat.projectId!==request.projectId))
        throw new Error('此线程的工作目录已变化，请重新打开。');
      const cwd = await projects.runDirectory(chat?.sideChat || chat?.threadWorkspace ? chat : request, workspace);
      extensions.checkStart(request,cwd);
      runs.get(request.runId).workspace = workspaceKey(request.harness,cwd);
      if (!projectThreadTools) connection = await connectionFor(request);
      if (cancelled) {
        if (threadReport) return finishUnstartedSummary();
        emit({type:'cancelled'});return;
      }
      if (owner.isDestroyed() || !windows.record(owner)) throw new Error('桌面窗口已关闭。');
      const paths = bridge();
      paths.english=system.english();
      if (delegated || chat?.threadWorkspace) paths.env.COGNIX_MANAGED_ONLY='1';
      const agent=externalIntent(instruction);
      if (agent) {
        if (delegated || !privacy.prefs.externalAgentRequests || !entry.win.isFocused() || request.images?.length || instruction.length>2000)
          throw new Error('外部智能体调用未获授权。请在前台普通对话中单独提出简短的文字请求。');
        const en=paths.english;
        const answer=await dialog.showMessageBox(entry.win,{
          type:'warning',defaultId:0,cancelId:0,noLink:true,
          message:en ? 'Allow this turn to use the external agent '+agent+'?' : '允许本轮使用外部智能体 '+agent+'？',
          detail:(en ? 'The external program may access the workspace and send data using its own account.' :
            '外部程序可能访问工作目录，并通过自己的账号发送数据。')+'\n\n'+cwd+'\n\n'+instruction,
          buttons:en ? ['Cancel','Allow this turn'] : ['取消','仅允许本轮'],
        });
        requireLease();
        if (answer.response!==1 || cancelled || !privacy.prefs.externalAgentRequests || windows.exiting)
          throw new Error('已取消外部智能体调用。');
        paths.externalAgent=agent;
      }
      let profileSource;
      if (request.forkFrom) {
        const ref = request.forkFrom;
        const pending = chat?.messages.at(-1);
        const source = ref.replayQuestionId ? lease.replaySource : snapshot.chats.find(c=>c.id===ref.chatId);
        if (ref.replayQuestionId) {
          paths.nativeFork = verifiedReplay(chat,lease,request,cwd);
        } else {
          const inherited = chat?.messages.slice(0,-2);
          if (inherited?.length && inherited.every(m=>m.inherited) && chat.messages.at(-2)?.role === 'user' &&
              !chat.messages.at(-2).attachments?.length && !shared.leases.has(ref.chatId))
            paths.nativeFork = nativeForkSource(source,chat,ref,request,cwd,true);
        }
        if (!paths.nativeFork || !initialReplyId || pending?.id !== initialReplyId)
          throw new Error('原对话、连接或工作目录已变化，未复制原生历史。请重新选择分支点。');
        if (paths.nativeFork.lastTurnId) delete lease.forkSource;
        profileSource = source.messages.find(m=>m.id===ref.replyId);
      } else if (request.sessionId && lease?.nativeParent?.nativeProfileModel) {
        profileSource = lease.nativeParent;
        if (lease.nativeSession !== request.sessionId || profileSource.model !== request.model ||
            profileSource.harness !== request.harness || profileSource.providerId !== request.providerId ||
            profileSource.providerRevision !== request.providerRevision)
          throw new Error('会话档案与当前连接不一致，请重新选择模型。');
      }
      const profile = nativeProfileFor(profileSource,request.model);
      if (profile || paths.nativeFork?.sourceModel) {
        if (!connection || (connection.kind && connection.kind !== 'api') || !request.providerRevision)
          throw new Error('跨模型续聊需要同一个已保存的 API 连接。');
        // Revalidate both the source model and the profile owner on A → B → C.
        for (const model of new Set([profile,paths.nativeFork?.sourceModel])) {
          if (model) await connectionFor({...request,model});
        }
        if (profile) paths.nativeProfileModel = profile;
      }
      if (request.compact && (!initialReplyId || !canCompactSession(chat,lease,request,cwd)))
        throw new Error('请在当前普通对话中压缩上下文。');
      if (request.harness === 'codex') {
        paths.browserTool = turnPageAccess(browser,{ownerId:entry.id,chatId:request.chatId},request.browserTool,
          () => !cancelled && !windows.exiting && shared.owned(request.runId,entry.id,request.chatId));
      } else if (request.browserTool) throw new Error('此智能体未接入内置网页工具。');
      const outputsFor = replyId => new TurnOutputs(cwd,{chatId:request.chatId,replyId,
        runId:request.runId,harness:request.harness});
      let outputs = outputsFor(initialReplyId);
      // Capture the user's existing index and worktree before starting the CLI.
      // A tracking failure must allow the conversation to continue.
      const reviewContext=replyId=>({chat,replyId,enabled:privacy.prefs.fileRewindEnabled && privacy.prefs.historyEnabled});
      if (reviews.rewind?.writing) throw new Error('正在撤销文件改动，请稍后重试。');
      let review = await reviews.begin(cwd,request,reviewContext(initialReplyId)).catch(() => null);
      if (cancelled) {
        await reviews.finish(review,[],'cancelled').catch(() => {});
        if (threadReport) return finishUnstartedSummary();
        emit({type:'cancelled',reviewId:review?.id});return;
      }
      // Only the source gets the scoped receipt tools. Both sides know that
      // this is a delegated turn, independently of renderer preferences.
      if (delegated) paths.projectThreadTurn = true;
      if (projectThreadTools) paths.projectThreadTools = projectThreadTools;
      paths.env.COGNIX_OUTPUT_DIR = outputs.outputDirectory;
      paths.interactiveCodex = true;
      paths.interactiveApprovals = Boolean(initialReplyId);
      paths.interactiveStep = Boolean(stepInputs);
      paths.observeRewind=Boolean(review?.checkpoints);
      paths.noteFileStart=filename=>reviews.beforeWrite(review,filename);
      paths.noteWorkspaceRisk=kind=>{
        if (!review?.checkpoints) return;
        if (kind==='shell') review.shell=true;
        else review.checkpoints.uncertain=true;
      };
      let terminal;
      async function finishSegment(last,changes,outcome) {
        let files;
        try { files = await artifacts.finish(last); }
        catch { files = {artifactNote:'本轮成果清单未能保存。'}; }
        const result = turnResult(outcome,files);
        try {
          await reviews.finish(changes,last.observed.values(),result.type);
          if (changes && (changes.body.files.length || changes.body.prior.length)) result.reviewId = changes.id;
          const reportedPaths = changes?.body.files.filter(file=>file.reported).slice(0,12).map(file=>file.path);
          if (reportedPaths?.length) result.changedPaths = reportedPaths;
          if (!changes) result.artifactNote = [result.artifactNote,'未能取得运行前的工作区基线。'].filter(Boolean).join(' ');
        } catch { result.artifactNote = [result.artifactNote,'本轮代码审阅记录未能保存。'].filter(Boolean).join(' '); }
        return result;
      }
      let boundary;
      const processEvent = event => {
        if (review?.checkpoints) reviews.observe(review,event);
        if (request.harness === 'gemini' && event.type === 'error' &&
            /not running in a trusted directory|workspace (?:is )?not trusted/i.test(event.message || '')) {
          event = {...event,message:'Gemini CLI 尚未信任当前工作目录。在「智能体管理」中打开 Gemini 官方 CLI，在该目录确认信任后重试。'};
        }
        if (event.type === 'fileChange') {
          if (review) reviews.report(review,event);
          if (event.operation !== 'delete') outputs.add(event.moveTo || event.path);
        }
        else if (['done','error','cancelled'].includes(event.type)) terminal ??= event;
        else {
          if (event.type === 'capabilities' && event.desktopQueue === true && lease) lease.desktopQueue = true;
          if (event.type === 'capabilities' && typeof event.steer === 'boolean' && lease) lease.canSteer = event.steer;
          if (event.type === 'delta') outputs.append(event.text);
          emit(event);
          if (event.type === 'request') void notify(event.kind === 'question' ? 'question' : 'approval').catch(() => {});
        }
      };
      const receive = raw => {
        const event = stepInputs ? stepInputs.event(raw) : raw;
        if (!event) return;
        if (stepInputs?.lease.nativeQueue) event.replyId ||= stepInputs.replyId;
        else if (event.type === 'request' || event.type === 'requestResolved') event.replyId = initialReplyId;
        if (event.type === 'nativeDelivery' && event.mode === 'follow_up') {
          const previous = outputs, next = outputsFor(event.replyId);
          // The existing Step process retains its output directory. Split the
          // watcher and timestamp range at the actual user-message boundary.
          previous.stopWatching();
          next.outputDirectory = previous.outputDirectory;
          next.watch();
          next.directoryFrom = previous.directoryUntil = next.startedNs;
          boundary = Promise.resolve(boundary).then(async () => {
            const result = await finishSegment(previous,review,event.previousResult || {type:'done'});
            outputs = next;
            review = await reviews.begin(cwd,{...request,runId:event.replyId},reviewContext(event.replyId)).catch(() => null);
            emit({...event,previousResult:result});
          });
        } else if (boundary) boundary = boundary.then(() => processEvent(event));
        else processEvent(event);
      };
      // A prediction may briefly keep the CLI alive after the last reply.
      // Finish the normal turn (including review and durable UI delivery) once.
      let reporting;
      function report() {
        return reporting ??= (async () => {
          await boundary;
          const result = await finishSegment(outputs,review,terminal || {type:'error',message:'智能体进程已结束，未返回完成状态。'});
          emit(result);
          if (result.type === 'done' || result.type === 'error') {
            maintenance.note('turn',request,result.type === 'error' ? result.message : null);
            await notify(result.type).catch(() => {});
          }
        })();
      }
      if (request.predictionRequested === true && predictionEnabled(system.prefs,request.harness) &&
          privacy.prefs.historyEnabled && !entry.win.isDestroyed() && entry.win.isVisible() &&
          eligibleChat(chat,initialReplyId,request)) {
        paths.onPredictionReady = prediction => {
          const run = runs.get(request.runId);
          if (!run || cancelled || windows.exiting || !predictionEnabled(system.prefs,run.harness) ||
              owner.isDestroyed() || !entry.win.isVisible() || terminal?.type !== 'done') return prediction.cancel();
          run.prediction = prediction;
          run.predictionReply = initialReplyId;
          terminal.predictionAvailable = true;
          void report().catch(() => prediction.cancel());
        };
      }
      let child;
      outputs.watch();
      try {
        await scheduleHost.authorize(entry.id,request);
        if (lease.approvedDirectory) await threadPlan.verifyDirectory(lease,chat,cwd);
        if (threadReport || lease.threadSource) await shared.read(); // Drain earlier changes from other windows.
        if (cancelled || windows.exiting) {
          outputs.stopWatching();
          await reviews.finish(review,[],'cancelled').catch(() => {});
          if (threadReport) return finishUnstartedSummary();
          emit({type:'cancelled'});return;
        }
        requireLease();
        if (lease.threadSource) {
          if (!privacy.prefs.internalThreads || !privacy.prefs.historyEnabled) throw new Error('项目线程协作已关闭。');
          checkThreadStart(shared.current.chats.find(c=>c.id===chat.id),lease,request,initialReplyId);
          if (lease.inputs?.length) {
            const extra=replyInputs(shared.current,lease,connection?.modelInfo,system.prefs,request.prompt,paths.english);
            request={...request,prompt:request.prompt+extra};
            validateRun(request);
          }
        }
        if (threadReport) {
          // No awaits between revalidating the group and handing it to the CLI.
          const current = shared.current.chats.find(c => c.id === chat.id);
          checkThreadStart(current,lease,request,initialReplyId);
          request = {...request,prompt:request.prompt+threadReport()};
          validateRun(request);
          threadReport = null;
        }
        if (delegated) emit({type:'capabilities',threadLaunchedAt:Date.now()});
        child = launchTurn({...paths,loadImage:image => state.loadImage(image),
          onTransportReady:() => receive({type:'capabilities',desktopQueue:true})},request,cwd,receive,connection);
      }
      catch (error) {
        outputs.stopWatching();
        await reviews.finish(review,[],'error').catch(() => {});
        if (threadReport) return finishUnstartedSummary(error);
        throw error;
      }
      const closed = child.closed.catch(() => { terminal ??= {type:'error',message:'智能体进程意外结束。'}; })
        .then(report).then(() => runs.get(request.runId)?.prediction?.settled);
      return {closed,control:child.control?.bind(child), async stop() { await child.stop(); await closed; }};
    })();
    runs.set(request.runId, {harness:request.harness,providerId:request.providerId,profile:profileKey(request),owner:entry.id,chatId:request.chatId,
      async control(action) {
        const turn = await starting;
        if (cancelled || windows.exiting || !turn?.control) throw new Error('当前任务无法接收此操作。');
        if (stepInputs?.lease.nativeQueue) {
          stepInputs.check(action.replyId);
          if (['steer','follow_up'].includes(action.type)) return stepInputs.submit(action,op => turn.control(op));
        } else {
          if (action.replyId !== initialReplyId || !initialReplyId) throw new Error('此操作所属的回答已结束，请打开当前回答。');
          if (action.type === 'follow_up' || action.images?.length) throw new Error('当前运行不支持此原生输入。');
        }
        await turn.control(action);
        if (action.type === 'steer') emit({type:'steered',text:action.text});
      }, checkTarget(replyId) {
        if (!replyId) return;
        if (stepInputs?.lease.nativeQueue) stepInputs.check(replyId);
        else if (initialReplyId && replyId !== initialReplyId) throw new Error('此操作所属的回答已结束，请打开当前回答。');
      }, async stop() {
      cancelled = true;
      waiting.abort();
      runs.get(request.runId)?.prediction?.cancel();
      const turn = await starting;
      await turn?.stop();
    }});
    const clearDeadline=threadPlan.limitRun(lease,()=>{
      if (shared.leases.get(request.chatId)!==lease || cancelled) return;
      planExpired=true;
      shared.requestCancel(request.runId);
      void runs.get(request.runId)?.stop().catch(()=>{});
    });
    const retire = () => {
      clearDeadline();
      waiting.abort();
      runs.delete(request.runId);
      void windows.retireHidden(entry);
    };
    starting.then(turn => turn?.closed).then(retire,retire);
    try { await starting; }
    catch (error) { maintenance.note('turn',request,error); await notify('error').catch(() => {}); throw error; }
  });
  withWindow('run:control', (entry,runId, action) => {
    const run = runs.get(runId);
    if (!run || shared.wasCancelled(runId)) throw new Error('任务已停止或结束。');
    if (action.type === 'setApprovalMode' || action.decision === 'allowRule') {
      if (run.owner !== entry.id) throw new Error('请在启动此任务的窗口调整批准方式。');
      if (action.type === 'setApprovalMode') return run.control(action);
    }
    if (action.type !== 'respond') {
      return run.control({type:action.type,text:action.text.trim(),replyId:action.replyId,images:action.images});
    }
    return run.control({type:'respond',requestId:action.requestId,replyId:action.replyId,decision:action.decision,answers:action.answers});
  });
  handle('run:cancel', (runId,replyId) => {
    runs.get(runId)?.checkTarget(replyId);
    shared.requestCancel(runId);
    return runs.get(runId)?.stop();
  });
}

function forwardRunEvent(owner,channel,event) {
  if (!owner || owner.isDestroyed() || owner.getURL() !== homeURL) return;
  const checked = coreEvent(channel,event) || (['done','error','cancelled'].includes(event?.type) &&
    coreEvent(channel,{type:'error',runId:event.runId,message:'智能体返回了无效的运行结果。'}));
  if (checked) owner.send(channel,checked);
}

function stopRuns() { return Promise.allSettled([...runs.values(), modelTest].filter(Boolean).map(turn => turn.stop())); }

async function moveWorkspaceTab(sender,action) {
  if (!sender.ready || sender.closing || sender.key === 'quick' || sender.tabMoving)
    throw new Error('当前窗口无法移动标签。');
  const {tab,index,before,after} = action;
  const isKey = value => typeof value === 'string' && /^[\da-f-]{36}$/i.test(value);
  const isChatId = value => typeof value === 'string' && value.length > 0 && value.length <= 200;
  if (!isKey(tab?.key) || !Array.isArray(tab.trail) || tab.trail.length > 100 || !tab.trail.every(isChatId) ||
      !Number.isInteger(tab.cursor) || !tab.trail[tab.cursor]) throw new Error('标签状态无效。');
  const docking = action.type === 'dockTab';
  if (docking && sender.detached?.tab.key !== tab.key) throw new Error('此标签没有原停靠窗口。');
  if (!docking && sender.detached?.tab.key === tab.key) throw new Error('请先将标签停靠回原窗口。');
  sender.tabMoving = true;
  try {
    if (!await windows.flush(sender)) throw new Error('草稿保存失败，请重试。');
    const snapshot = await shared.read();
    const available = new Set(snapshot.chats.filter(chat => !chat.sealed).map(chat => chat.id));
    const chatId = tab.trail[tab.cursor];
    if (!available.has(chatId)) throw new Error('此对话已删除或锁定。');
    const prior = tab.trail.slice(0,tab.cursor).filter(id => available.has(id));
    const transfer = {key:tab.key,trail:[...prior,chatId,...tab.trail.slice(tab.cursor+1).filter(id => available.has(id))],cursor:prior.length};
    if (docking) {
      if (!await windows.returnTab(sender,transfer)) throw new Error('原窗口未接收标签，请重试。');
      sender.detached = null;
    } else {
      const detached = windows.show('window',{type:'chat',chatId},{tab:transfer,origin:sender.key,
        index:Number.isSafeInteger(index) ? Math.max(0,index) : 0,before:isKey(before) ? before : null,after:isKey(after) ? after : null});
      if (!await windows.waitForTabReady(detached)) {
        if (!detached.win.isDestroyed()) detached.win.destroy();
        throw new Error('独立窗口未打开，请重试。');
      }
    }
    return true;
  } finally {sender.tabMoving = false;}
}

function readSelectedChat(entry) {
  const isReading = id => !windows.exiting && windows.isReading(id);
  if (entry.selected && isReading(entry.selected))
    void shared.markRead(entry.selected,isReading).catch(error => console.warn('Could not mark chat as read:',error.message));
}

async function desktopAction(action, sender) {
  if (!action || typeof action.type !== 'string') throw new Error('桌面入口无效。');
  if (windows.exiting) return;
  if (sender && action.type === 'selected') {
    const saved = windows.select(sender,action.chatId);
    if (sender.selected === action.chatId) readSelectedChat(sender);
    return saved;
  }
  if (sender?.key === 'quick' && action.type === 'compactDock' && ['left','right'].includes(action.side))
    return windows.placeCompact(sender,action.side);
  if (sender && ['detachTab','dockTab'].includes(action.type)) return moveWorkspaceTab(sender,action);
  if (sender && action.type === 'tabDockReceipt') {
    if (sender.tabDock?.token === action.token) sender.tabDock.finish(action.ok === true);
    return;
  }
  if (action.type === 'quit') { app.quit(); return; }
  if (sender && action.type === 'hide') {
    if (sender.key === 'main' && !system.tray) sender.win.minimize();
    else if (sender.key === 'quick') sender.win.close();
    else windows.hide(sender);
    return;
  }
  if (!sender && action.type === 'directory') {
    const entry = windows.show('main');
    const input = action.path;
    if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('请选择有效的工作目录。');
    const choice = await dialog.showMessageBox(entry.win,{type:'question',title:shellText('使用工作目录','Use working directory'),
      message:shellText('在 CogniX 新对话中使用此工作目录？','Use this directory for a new CogniX conversation?'),detail:input,
      buttons:[shellText('使用此目录','Use this directory'),shellText('取消','Cancel')],defaultId:1,cancelId:1});
    if (choice.response !== 0) return;
    const cwd = await fs.realpath(input);
    if (!(await fs.stat(cwd)).isDirectory()) throw new Error('指定位置不是目录。');
    approved.add(cwd); await folders.write([...approved]);
    windows.navigate(entry,{type:'directory',cwd}); return;
  }
  const kind = !sender && action.type === 'chat' ? 'main' : action.type;
  if (!['main','window','quick','mini'].includes(kind)) throw new Error('未知的桌面入口。');
  if (sender && !(await windows.flush(sender))) throw new Error('草稿保存失败，请重试。');
  let target;
  if (action.chatId != null) {
    if (typeof action.chatId !== 'string' || action.chatId.length > 200) throw new Error('聊天标识无效。');
    const snapshot = await shared.read();
    const found = snapshot?.chats?.some(chat => chat.id === action.chatId);
    target = {type:found ? 'chat' : 'missing',chatId:action.chatId};
  } else if (!sender && kind === 'quick' && action.fresh === true) target = {type:'new'};
  windows.show(kind,target);
  if (sender?.key === 'quick' && kind === 'main') windows.hide(sender);
}

let started = false;
const pendingLaunches = [];
function dispatchLaunch(action) {
  if (!started) { if (pendingLaunches.length < 32) pendingLaunches.push(action); return; }
  desktopAction(action || {type:'main'}).catch(error => dialog.showErrorBox(shellText('无法打开桌面入口','Could not open the desktop entry'),error.message));
}

// Chromium can move positional paths behind its own flags when delivering a
// second-instance event on Windows. Preserve the original argument ordering.
const launchArgs = process.argv.slice(1);
if (!app.requestSingleInstanceLock({launchArgs})) {
  app.quit();
} else {
  if (process.platform === 'win32') app.setAppUserModelId(appId);
  app.on('second-instance', (_event, argv, _directory, data) => {
    const args=Array.isArray(data?.launchArgs) ? data.launchArgs : argv;
    const action=parseLaunchArgs(args);
    if (action || !args.some(arg=>arg==='--remote-worker' || arg==='--collaboration-worker')) dispatchLaunch(action);
  });
  app.on('open-url', (event,url) => {event.preventDefault(); const action = parseDeepLink(url); if (action) dispatchLaunch(action);});
  app.whenReady().then(async () => {
    const data = app.getPath('userData');
    await cleanupQwenRunSettings(data);
    const installRoot=process.platform==='darwin' ? path.resolve(process.resourcesPath,'../..') : path.dirname(process.execPath);
    harnessStorage = await new HarnessStorage(data,app.isPackaged ? installRoot : null).load();
    for (;;) {
      locations = new StorageLocations(data,{appDirectory:app.isPackaged ? installRoot : root,
        agentDirectory:()=>harnessStorage.directory});
      try {await locations.load();break;}
      catch (error) {
        const choice=await dialog.showMessageBox({type:'warning',message:'CogniX 无法打开存储位置 / Storage unavailable',
          detail:error.message,buttons:['退出 / Quit','重试 / Retry'],defaultId:1,cancelId:0,noLink:true});
        if (choice.response!==1) {app.quit();return;}
      }
    }
    if (locations.warning) await dialog.showMessageBox({type:'warning',message:locations.warning});
    const paths=locations.paths;
    state = new ConversationFile(paths.chats,paths.attachments,()=>{
      locations.check('chats');
      locations.check('attachments');
    });
    shared = new SharedConversations(state,(source,snapshot) => {
      try { artifacts.retainConversationFiles(snapshot); }
      catch (error) { console.warn('无法整理成果索引：',error.message); }
      for (const entry of windows.all()) {
        if (entry.id !== source && entry.ready) entry.win.webContents.send('state:changed');
      }
    });
    providers = new ProviderStore(path.join(data, 'providers.json'), safeStorage);
    const oauth = createChatGPTOAuth({openBrowser:url => {
      if (new URL(url).origin !== 'https://auth.openai.com') throw new Error('无效的 ChatGPT 登录地址。');
      return shell.openExternal(url);
    }});
    chatgpt = new ChatGPTAccounts(path.join(data, 'chatgpt-accounts.json'), safeStorage, oauth,() => broadcastCatalog('providers'));
    qwenAccount = new QwenSubscriptionAccount({filename:path.join(data,'qwen-subscription.json'),
      root:path.join(bridge().providerDirectory,'qwen-subscription'),
      authorize:(revision,signal) => withHarnessInUse('qwen',async () => {
        const paths = bridge();
        const cwd = path.join(qwenSubscriptionDirectory(paths,revision),'login-workspace');
        const isolated = qwenSubscriptionPaths(paths,revision);
        await fs.mkdir(cwd,{mode:0o700});
        return authorizeQwenSubscription({paths:isolated,cwd,signal,openBrowser:url => shell.openExternal(url)});
      }),onChange:() => broadcastCatalog('providers'),
      stopRuns:() => Promise.all([...runs.values(),modelTest].filter(turn => turn?.providerId === qwenAccountId).map(turn => turn.stop())),
    });
    // A damaged optional subscription profile must not prevent opening other chats.
    await qwenAccount.init().catch(() => {qwenAccount.current = null;qwenAccount.unavailable = true;});
    accountUsage = createAccountUsage({providers,chatgpt,qwenAccount,bridge,workspace:async selection => {
      if (!selection?.chatId) return workspace;
      const chat = (await shared.read()).chats.find(row => row.id === selection.chatId);
      if (!chat || chat.sealed) throw new Error('该聊天已关闭或锁定，请重新选择连接。');
      return projects.runDirectory(chat,workspace);
    }});
    maintenance = new ClientMaintenance({version:app.getVersion(),packaged:app.isPackaged,
      bridgePresent:() => Boolean(bridge().executable),harnesses:() => listHarnesses(bridge()),
      providers:() => providers.list(),accounts:() => chatgpt.list()});
    clientUpdates = new ClientUpdates({currentVersion:app.getVersion(),packaged:app.isPackaged,userData:data,
      packageDirectory:paths.packages,validateCache,
      english:()=>system?.english(),restart:restartForUpdate,notify:snapshot=>{
        for (const entry of windows?.all() || []) {
          if (entry.ready && !entry.win.isDestroyed()) entry.win.webContents.send('maintenance:update-state',snapshot);
        }
      }});
    storageCache = new StorageCache({data,paths,clientUpdates,busy:storageBusy,validateCache,
      sessions:[session.defaultSession,session.fromPartition('persist:cognix-browser')]});
    library = new LibraryStore(paths.library,locations.map.library || locations.map.root ?
      ()=>locations.check('library') : undefined);
    reviews = new WorkspaceReviews(library);
    terminals = new WorkspaceTerminals(data,bridge().executable);
    artifacts = new ArtifactStore(library);
    folders = new JsonFile(path.join(data, 'approved-folders.json'));
    for (const folder of (await folders.read()) || []) approved.add(folder);
    workspace = path.join(data, 'workspace');
    await fs.mkdir(workspace, {recursive:true, mode:0o700});
    workspace = await fs.realpath(workspace);
    projects = new ProjectStore(library,{approvedDirectories:approved,readState:() => shared.read(),
      threadWorkspaces:new ThreadWorkspaces({data,workspace})});
    temporary = new TemporaryTurns({directory:paths.temporary,validateCache,bridge,connectionFor,emit:(owner,event) => {
      const entry = windows?.entries.get(owner);
      if (entry && !entry.win.isDestroyed()) forwardRunEvent(entry.win.webContents,'temporary:event',event);
    }});
    await temporary.init();
    validateCache();
    await prepareImageDirectory(bridge().imageDirectory);
    if (process.platform === 'win32') electron.Menu.setApplicationMenu(null);
    windows = new WorkspaceWindows({BrowserWindow,screen:electron.screen,preload:path.join(__dirname,'preload.cjs'),url:homeURL,
      settingsFile:path.join(data,'desktop-views.json'),
      canHideMain:() => Boolean(system.tray),
      onStartup:entry => updateCaption(entry,system.settings()),
      onFocus:readSelectedChat,
      ownsRun:id => shared.hasOwner(id) || [...runs.values()].some(turn => turn.owner === id) ||
        [...(scheduleHost?.deliveries.values() || [])].some(item => item.owner === id),
      onHide:entry => {
        void media.stop(entry.id);
        void temporary.stop(entry.id).catch(() => {});
        windows.navigate(entry,{type:'endTemporary'});
      },
      onQuit:() => app.quit(), onClose:entry => {void media.stop(entry.id);browser.closeOwner(entry.id);privacy.forget(entry.id);
        chatgpt.cancel(entry.id); void qwenAccount.cancel(entry.id);
        collaborationPreviews.delete(entry.id);void temporary.stop(entry.id).catch(() => {});}, onCrash:async entry => {
        chatgpt.cancel(entry.id); void qwenAccount.cancel(entry.id);
        await media.stop(entry.id);
        browser.closeOwner(entry.id);
        privacy.forget(entry.id);
        collaborationPreviews.delete(entry.id);
        await temporary.stop(entry.id).catch(() => {});
        await Promise.allSettled([...runs.values()].filter(turn => turn.owner === entry.id).map(turn => turn.stop()));
        await shared.interrupt(entry.id);
        await scheduleHost.lost(entry.id,await shared.read());
        if (!entry.win.isDestroyed() && !windows.exiting) {
          entry.queue = entry.selected ? [{type:'chat',chatId:entry.selected}] : [];
          entry.win.webContents.reload();
        }
      },
    });
    await windows.init();
    electron.nativeTheme.on('updated',() => {
      const prefs = system?.settings();
      if (!prefs) return;
      if (prefs.iconTheme === 'system') return system.broadcastSettings();
      applyNativeBrand(prefs);
      for (const entry of windows.all()) {
        updateCaption(entry,prefs);
        if (entry.ready && !entry.win.isDestroyed() && !entry.win.webContents.isCrashed())
          entry.win.webContents.setZoomFactor(fontZoom(prefs.windowFont.fontSize));
      }
    });
    media = new MediaHost({resolve:(id,model,options) => providers.resolve(id,model,options),services:{
      image:(owner,request,connection,signal) => runImage({owner,request,connection,signal,shared,state}),
      transcribe:(_entry,request,connection,signal) => transcribe(connection,request,signal),
      realtime:(_entry,request,connection,signal) => negotiateRealtime(connection,request,signal),
      speech:(_entry,request,_connection,signal) => synthesize(request,signal),
      voices:(_entry,_request,_connection,signal) => listVoices(signal),
    },notify:id => {
      const entry = windows.entries.get(id);
      if (entry?.ready && !entry.win.isDestroyed() && !entry.win.webContents.isCrashed())
        entry.win.webContents.send('media:stop');
    }});
    browser = new ResearchBrowser({electron,dataDirectory:data,english:() => system?.english(),
      onReference:async ({ownerId,chatId,attachment}) => {
        const owner = windows.entries.get(ownerId);
        if (windows.exiting || privacy.busy || !privacy.prefs.historyEnabled || !owner?.ready || owner.win.isDestroyed() ||
            !(await shared.read()).chats.some(c => c.id === chatId && !c.sealed)) throw new Error('当前对话无法接收引用。');
        return new Promise((resolve,reject) => {
          const id = randomUUID();
          const finish = error => {
            clearTimeout(timer);pendingReferences.delete(id);
            if (error) reject(new Error(String(error).slice(0,512))); else resolve();
          };
          const timer = setTimeout(() => finish('对话窗口未确认保存引用，请检查草稿。'),10000);
          pendingReferences.set(id,{owner:ownerId,finish});
          try {owner.win.webContents.send('browser:reference',{id,chatId,attachment});}
          catch {finish('对话窗口已关闭。');}
        });
      }});
    presets = new TaskPresets(path.join(data,'task-presets.json'));
    schedules = new Schedules(path.join(data,'schedules.json'),{safeStorage,onChange:() => {
      for (const entry of windows.all()) if (entry.ready && !entry.win.isDestroyed() && !entry.win.webContents.isCrashed())
        entry.win.webContents.send('schedules:changed');
    }});
    scheduleHost = new ScheduleHost({store:schedules,allowed:scheduleAllowed,retire:id => {
      const entry = windows.entries.get(id);
      if (entry) void windows.retireHidden(entry);
    },windowFor:() => {
      const usable = entry => entry?.ready && !entry.win.isDestroyed() && !entry.win.webContents.isCrashed() &&
        !(entry.kind === 'window' && entry.closing);
      const main = windows.byKey('main');
      return usable(main) ? main : windows.all().find(usable);
    }});
    webhookHost = new ScheduleWebhookHost({filename:path.join(data,'schedule-webhook-port.json'),store:schedules,host:scheduleHost,
      enabled:() => !windows.exiting && Boolean(privacy?.prefs.historyEnabled),accepting:scheduleAllowed,
      mutate:fn => privacy.mutate(fn)});
    extensions = new ExtensionCenter({bridge,read:() => shared.read(),runDirectory:chat => projects.runDirectory(chat,workspace),
      installed:() => detectHarnesses(true),providerList:async id => id.startsWith('chatgpt:') ?
        (await chatgpt.list()).accounts : providers.list(),
      isRunning:profile => modelTest?.profile === profile || [...runs.values()].some(turn => turn.profile === profile),
      isWorkspaceRunning:key => [...runs.values()].some(turn => turn.workspace === key),
      openExtensionAuth:address => {
        const url = new URL(address);
        if (url.username || url.password || !(url.protocol === 'https:' || url.protocol === 'http:' &&
            ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) throw new Error('扩展返回了无效的授权页面。');
        return shell.openExternal(url.href);
      },onExtensionAuthChanged:() => {
        for (const entry of windows.all()) if (entry.ready && !entry.win.isDestroyed()) entry.win.webContents.send('catalog:changed','extensions');
      }});
    const stores = {dataDirectory:data,shared,library,projects,artifacts,providers,terminals,presets,browser,schedules,
      storageFolders:()=>[...locations.folders,...(harnessStorage.custom ? [harnessStorage.directory] : [])],
      onSeal:id=>remoteHost.forgetChat(id)};
    stores.vault = vault = new ChatVault(stores);
    const backup = new PortableBackup(stores);
    privacy = new PrivacyData({...stores,backup,reviews},{
      flush:async purpose => {
        const saved = await Promise.all(windows.all().map(entry => windows.flush(entry,purpose)));
        if (saved.includes(false)) throw new Error(purpose==='vault' ? '请先结束临时聊天并确认各窗口的草稿已保存，再重试。' : '有窗口尚未保存草稿，请重试。');
      },
      active:() => reviews.rewind.writing || runs.size || remoteHost?.jobs.size || scheduleHost.deliveries.size || shared.leases.size || shared.handoffs.size || temporary.busy || media.busy ||
        [...terminals.sessions.values()].some(s => s.info.status === 'running'),
      clearRemote:async scope => {
        await remoteHost.clear(scope);
        collaborationPreviews.clear();
        collaborationHost.clear(scope==='all-content');
        if (scope==='all-content') await Promise.all([remoteClient.clear(),collaborationClient.clear()]);
      },
      resetViews:async () => {
        windows.view = {};
        await windows.file.write({});
        for (const entry of windows.all()) {
          browser.closeOwner(entry.id);entry.initial = entry.selected = null;entry.queue = [];
        }
        await session.defaultSession.clearStorageData({origin:'app://cognix',storages:['localstorage']});
      },
      changed:kind => {
        if (kind === 'vault-recovered') {invalidateVaultViews();return;}
        if (['preferences','cleared','restored'].includes(kind)) void webhookHost.refresh();
        if (kind === 'cleared' || kind === 'restored') vaultRevision++;
        if (kind === 'preferences' && !privacy.prefs.historyEnabled) {
          void scheduleHost.cancelPending().catch(error => console.warn('无法取消待派发的计划',error.message));
          remoteClient.abortAll();
          void remoteHost.suspend().catch(error => console.warn('无法暂停远程主机',error.message));
          collaborationPreviews.clear();
          collaborationClient.interrupt();
          void collaborationHost.suspend().catch(error => console.warn('无法暂停协作主机',error.message));
        }
        if (kind==='preferences' && privacy.prefs.historyEnabled) void collaborationHost.resume();
        for (const entry of windows.all()) if (entry.ready && !entry.win.isDestroyed()) {
          if (kind === 'preferences' && !privacy.prefs.historyEnabled) {
            browser.closeOwner(entry.id);void media.stop(entry.id);
          }
          const contents = entry.win.webContents;
          contents.send('privacy:changed',{...privacy.prefs});
          if (kind !== 'preferences') {
            contents.send('state:changed');
            contents.send('catalog:changed','projects');
            contents.send('catalog:changed','providers');
            contents.send('catalog:changed','presets');
            contents.send('catalog:changed','extensions');
          }
        }
      },
    });
    await backup.recover();
    remoteHost=new RemoteHost({directory:path.join(data,'remote-host'),bridge,connectionFor:request => {
      if (request.providerId === qwenAccountId) throw new Error('Qwen 个人订阅连接仅供本机 Qwen Code 使用。');
      return connectionFor(request);
    },allowed:remoteAllowed,
      isSealed:id=>shared.current?.chats.some(c=>c.id===id && c.sealed)});
    remoteClient=new RemoteClient(path.join(data,'remote-devices.json'),safeStorage,shared,remoteAllowed);
    await remoteClient.init();
    await remoteHost.init({listen:false});
    await vault.recover();
    const savedRuns = await shared.read();
    await schedules.recover(run => resultOf(savedRuns,run,true));
    collaborationHost=new CollaborationHost(path.join(data,'collaboration-host'),remoteAllowed);
    collaborationClient=new CollaborationClient(path.join(data,'collaboration-identities.json'),safeStorage,remoteAllowed);
    await Promise.all([collaborationHost.init(),collaborationClient.init()]);
    await privacy.init();
    await Promise.all([remoteHost.resume(),collaborationHost.resume(),webhookHost.refresh()]);
    const snapshot = await shared.read();
    try { if (snapshot) artifacts.retainConversationFiles(snapshot,true); }
    catch (error) { console.warn('无法整理成果索引：',error.message); }
    system = new SystemNavigation({electron,dataDirectory:data,onAction:dispatchLaunch,onSettings:applyDesktopPreferences});
    app.on('accessibility-support-changed',() => system.broadcastSettings());
    setupProtocol();
    installHandlers();
    applyDesktopPreferences(await system.start());
    started = true;
    void storageCache.start();
    scheduleTimer = setInterval(pollSchedules,5000);
    scheduleTimer.unref();
    electron.powerMonitor.on('resume',() => {pollSchedules();clientUpdates.wake();});
    app.on('browser-window-focus',()=>clientUpdates.wake());
    let lockCycle;
    const closePrivateViewers = () => {
      for (const entry of windows.all()) if (entry.ready && !entry.win.isDestroyed())
        windows.navigate(entry,{type:'endVault'});
    };
    electron.powerMonitor.on('suspend',closePrivateViewers);
    electron.powerMonitor.on('lock-screen',() => {closePrivateViewers();lockCycle ??= schedules.captureLock();});
    electron.powerMonitor.on('unlock-screen',() => {
      const cycle = lockCycle;lockCycle = null;
      if (cycle) pollSchedules(cycle);
    });
    const initial=parseLaunchArgs(launchArgs) || pendingLaunches.shift();
    const background=(launchArgs.includes('--remote-worker') && remoteHost.server) ||
      (launchArgs.includes('--collaboration-worker') && collaborationHost.server);
    if (initial || !background) dispatchLaunch(initial || {type:'main'});
    for (const action of pendingLaunches.splice(0)) dispatchLaunch(action);
    app.on('activate', () => dispatchLaunch({type:'main'}));
  }).catch(error => {
    dialog.showErrorBox(shellText('CogniX 无法启动','Could not start CogniX'), error.message);
    app.exit(1);
  });
  app.on('window-all-closed', () => { if (!system?.tray && process.platform !== 'darwin') app.quit(); });
  let ending = false, allowQuit = false;
  app.on('before-quit', event => {
    if (allowQuit || !started) return;
    event.preventDefault();
    if (ending) return;
    ending = true; windows.exiting = true;
    (async () => {
      if (pendingUpgrade || pendingStorage) {
        const flushed=await Promise.all(windows.all().map(entry=>windows.flush(entry,'update')));
        await Promise.allSettled([polling,shared.pending,...privacy.mutations]);
        if (flushed.includes(false) || privacy.busy || privacy.needsRecovery || maintenanceState().activeId ||
            !pendingUpgrade?.interrupting && updateWouldInterrupt()) throw failure('busy');
      }
      await waitForRelocation();
      chatgpt.cancel();
      await qwenAccount.cancel();
      await Promise.all([stopRuns(),temporary.stopAll(),...windows.all().map(entry => media.stop(entry.id))]);
      if (privacy.operation) await privacy.operation.catch(() => {});
      await Promise.all([extensions.pending,presets.pending]);
      await extensions.cancelAuthorization();
      await privacy.updating;
      const saved = await Promise.all(windows.all().map(entry => windows.flush(entry)));
      if (saved.includes(false)) {
        if (pendingUpgrade || pendingStorage) throw failure('busy');
        const choice = await dialog.showMessageBox({type:'warning',title:shellText('草稿尚未保存','Unsaved drafts'),
          message:shellText('部分窗口尚未确认保存。返回应用重试，或退出并放弃未保存的修改。',
            'Some windows have unsaved edits. Return to CogniX to retry, or quit and discard those edits.'),
          buttons:[shellText('返回应用','Return to CogniX'),shellText('仍然退出','Quit anyway')],defaultId:0,cancelId:0});
        if (!choice.response) { windows.exiting = ending = false; windows.show('main'); return; }
      }
      await Promise.allSettled([polling,schedules.pending,shared.pending,state.pending,folders.pending,windows.file.pending,providers.pending,chatgpt.pending,system.pending]);
      if (pendingUpgrade) await pendingUpgrade.prepared.launch();
      if (pendingStorage) {
        await storageCache.pending;
        await locations.queue(pendingStorage);
        pendingStorage.queued=true;
      }
      clearInterval(scheduleTimer);
      await terminals.close();
      await browser.dispose();
      await remoteClient.pending;
      collaborationClient.interrupt();
      await Promise.all([remoteHost.close(),collaborationHost.close(),collaborationClient.pending,webhookHost.close()]);
      await storageCache.close();
      await clientUpdates.close();
      system.dispose();
      library.close();
      if (pendingStorage) {
        app.relaunch({args:[...(process.defaultApp ? [root] : []),'--user-data-dir='+locations.data]});
        pendingStorage.resolve({restarting:true});
      }
      settleUpgrade();
      allowQuit = true; app.quit();
    })().catch(async error => {
      ending = windows.exiting = false;
      if (pendingStorage) {
        if (pendingStorage.queued) await locations.cancel(pendingStorage).catch(e=>{error=e;});
        pendingStorage.reject(error);
        pendingStorage=null;
        windows.show('main');
        return;
      }
      if (pendingUpgrade) {settleUpgrade(error);windows.show('main');return;}
      windows.show('main'); dialog.showErrorBox(shellText('退出时无法保存','Could not save before quitting'),error.message);
    });
  });
}

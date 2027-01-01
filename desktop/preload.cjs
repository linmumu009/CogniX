'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/** @type {import('../shared/desktop-ipc').InvokeCore} */
const invokeCore = async (channel,...args) => {
  const result = await ipcRenderer.invoke(channel,...args);
  if (result?.ok === true) return result.value;
  if (result?.ok === false && typeof result.error?.message === 'string')
    throw Object.assign(new Error(result.error.message),{code:result.error.code});
  throw new Error('桌面通信返回格式无效。');
};

/** @type {import('../shared/desktop-ipc').SubscribeCore} */
const subscribeCore = (channel,listener) => {
  if (typeof listener !== 'function') throw new TypeError('需要传入事件监听函数。');
  const callback = (_event,value) => listener(value);
  ipcRenderer.on(channel,callback);
  return () => {ipcRenderer.off(channel,callback);};
};

/** @type {import('../shared/desktop-ipc').CorePreload & Record<string,unknown>} */
const desktopApi = {
  nativeHistoryList:()=>invokeCore('history:nativeList'),
  nativeHistoryRead:id=>invokeCore('history:nativeRead',id),
  nativeCleanup:{
    list:()=>invokeCore('native-cleanup:list'),
    apply:input=>invokeCore('native-cleanup:apply',input),
  },
  vault:{
    lock:input => ipcRenderer.invoke('vault:lock',input),
    view:input => ipcRenderer.invoke('vault:view',input),
    unprotect:input => ipcRenderer.invoke('vault:unprotect',input),
    onChanged(listener) {
      const receive = () => listener();
      ipcRenderer.on('vault:changed',receive);
      return () => ipcRenderer.off('vault:changed',receive);
    },
  },
  collaboration:{
    info:()=>ipcRenderer.invoke('collaboration:info'),
    host:(action,input)=>ipcRenderer.invoke('collaboration:host',action,input),
    preview:input=>ipcRenderer.invoke('collaboration:preview',input),
    publish:input=>ipcRenderer.invoke('collaboration:publish',input),
    link:raw=>ipcRenderer.invoke('collaboration:link',raw),
    join:(raw,name)=>ipcRenderer.invoke('collaboration:join',raw,name),
    objects:peer=>ipcRenderer.invoke('collaboration:objects',peer),
    object:(peer,id,action,input)=>ipcRenderer.invoke('collaboration:object',peer,id,action,input),
    forget:peer=>ipcRenderer.invoke('collaboration:forget',peer),
  },
  remote:{
    info:()=>ipcRenderer.invoke('remote:info'),
    host:(action,input)=>ipcRenderer.invoke('remote:host',action,input),
    pair:input=>ipcRenderer.invoke('remote:pair',input),
    preview:input=>ipcRenderer.invoke('remote:preview',input),
    peer:(id,action)=>ipcRenderer.invoke('remote:peer',id,action),
    status:id=>ipcRenderer.invoke('remote:status',id),
    jobs:id=>ipcRenderer.invoke('remote:jobs',id),
    job:(id,jobId,action,prompt)=>ipcRenderer.invoke('remote:job',id,jobId,action,prompt),
    history:id=>ipcRenderer.invoke('remote:history',id),
    sync:(id,action,input)=>ipcRenderer.invoke('remote:sync',id,action,input),
  },
  schedules:{
    list:() => ipcRenderer.invoke('schedules:list'),
    webhookInfo:id => ipcRenderer.invoke('schedules:webhook-info',id),
    changeWebhook:input => ipcRenderer.invoke('schedules:webhook-change',input),
    save:input => ipcRenderer.invoke('schedules:save',input),
    updateState:input => ipcRenderer.invoke('schedules:state',input),
    manual:(id,key) => ipcRenderer.invoke('schedules:manual',id,key),
    openResult:id => ipcRenderer.invoke('schedules:result',id),
    dispatchFailed:(id,detail) => ipcRenderer.invoke('schedule:failed',id,detail),
    onChanged(listener) {
      const fn = () => listener();
      ipcRenderer.on('schedules:changed',fn);
      return () => ipcRenderer.off('schedules:changed',fn);
    },
    onDispatch(listener) {
      const fn = (_event,job) => listener(job);
      ipcRenderer.on('schedule:dispatch',fn);
      return () => ipcRenderer.off('schedule:dispatch',fn);
    },
  },
  media:{
    run:(kind,request) => ipcRenderer.invoke('media:run',kind,request),
    cancel:kind => ipcRenderer.invoke('media:cancel',kind),
    voices:() => ipcRenderer.invoke('media:run','voices',{}),
    saveImage:attachment => ipcRenderer.invoke('media:save-image',attachment),
    dictation:() => ipcRenderer.invoke('providers:dictation'),
    setDictation:selection => ipcRenderer.invoke('providers:set-dictation',selection),
    requestMic:(purpose,token,quick) => ipcRenderer.invoke('media:mic',purpose,token,quick),
    releaseMic:token => ipcRenderer.invoke('media:release',token),
    onStop(listener) {
      const receive = () => listener();
      ipcRenderer.on('media:stop',receive);
      return () => ipcRenderer.off('media:stop',receive);
    },
  },
  browser:{
    open:options => ipcRenderer.invoke('browser:open',options),
    grants:context => ipcRenderer.invoke('browser:grants',context),
    onReference(listener) {
      const receive = async (_event,{id,chatId,attachment}) => {
        let error;
        try {await listener({chatId,attachment});} catch (e) {error = e?.message || '无法保存网页引用。';}
        await ipcRenderer.invoke('browser:received',id,error);
      };
      ipcRenderer.on('browser:reference',receive);
      return () => ipcRenderer.off('browser:reference',receive);
    },
  },
  extensions:{
    list:context => ipcRenderer.invoke('extensions:list',context),
    change:(context,operation) => ipcRenderer.invoke('extensions:change',context,operation),
    chooseSource:() => ipcRenderer.invoke('extensions:choose-source'),
    presets:() => ipcRenderer.invoke('presets:list'),
    savePreset:input => ipcRenderer.invoke('presets:save',input),
    removePreset:input => ipcRenderer.invoke('presets:remove',input),
  },
  privacy:{
    info:() => ipcRenderer.invoke('privacy:info'),
    update:patch => ipcRenderer.invoke('privacy:update',patch),
    openStorage:() => ipcRenderer.invoke('privacy:open-storage'),
    export:options => ipcRenderer.invoke('privacy:export',options),
    previewImport:() => ipcRenderer.invoke('privacy:preview'),
    restore:options => ipcRenderer.invoke('privacy:restore',options),
    clear:options => ipcRenderer.invoke('privacy:clear',options),
    onChanged(listener) {
      const fn = (_event,settings) => listener(settings);
      ipcRenderer.on('privacy:changed',fn);
      return () => ipcRenderer.off('privacy:changed',fn);
    },
  },
  temporary:{
    start:request => invokeCore('temporary:start',request),
    stop:() => invokeCore('temporary:stop'),
    onEvent:listener => subscribeCore('temporary:event',listener),
  },
  workbench: {
    files: (context,op) => ipcRenderer.invoke('workbench:files',context,op),
    git: (context,op) => ipcRenderer.invoke('workbench:git',context,op),
    terminal: (context,op) => ipcRenderer.invoke('workbench:terminal',context,op),
    review: (context,op) => ipcRenderer.invoke('workbench:review',context,op),
  },
  loadState: () => invokeCore('state:load'),
  loadImage: attachment => ipcRenderer.invoke('image:load', attachment),
  commitState: patch => invokeCore('state:commit',patch),
  onStateChanged(listener) {
    const callback = () => listener();
    ipcRenderer.on('state:changed',callback);
    return () => ipcRenderer.off('state:changed',callback);
  },
  onCatalogChanged(listener) {
    const callback = (_event,kind) => listener(kind);
    ipcRenderer.on('catalog:changed',callback);
    return () => ipcRenderer.off('catalog:changed',callback);
  },
  desktop: {
    info: () => ipcRenderer.invoke('desktop:info'),
    fonts: () => ipcRenderer.invoke('desktop:fonts'),
    saveTheme: () => ipcRenderer.invoke('desktop:save-theme'),
    showCodexPermissions: () => ipcRenderer.invoke('desktop:show-codex-permissions'),
    ready: () => ipcRenderer.invoke('desktop:ready'),
    update: patch => ipcRenderer.invoke('desktop:update',patch),
    action: action => ipcRenderer.invoke('desktop:action',action),
    onSettingsChanged(listener) {
      const callback = (_event,settings) => listener(settings);
      ipcRenderer.on('desktop:settings',callback);
      return () => ipcRenderer.off('desktop:settings',callback);
    },
    onNavigate(listener) {
      const callback = (_event,action) => listener(action);
      ipcRenderer.on('desktop:navigate',callback);
      return () => ipcRenderer.off('desktop:navigate',callback);
    },
  },
  maintenance: {
    info: () => ipcRenderer.invoke('maintenance:info'),
    check: () => ipcRenderer.invoke('maintenance:check'),
    update: (action,version) => ipcRenderer.invoke('maintenance:update',action,version),
    onUpdate(listener) {
      const callback = (_event,snapshot) => listener(snapshot);
      ipcRenderer.on('maintenance:update-state',callback);
      return () => ipcRenderer.off('maintenance:update-state',callback);
    },
    report: () => ipcRenderer.invoke('maintenance:report'),
  },
  workingDirectory: context => ipcRenderer.invoke('folder:current',context),
  chooseDirectory: context => ipcRenderer.invoke('folder:choose',context),
  chooseProjectDirectory: () => ipcRenderer.invoke('folder:choose',null,true),
  importAttachment: (name, bytes, asPdf) => ipcRenderer.invoke('files:import', name, bytes, asPdf),
  openSource: url => ipcRenderer.invoke('source:open', url),
  artifactSiteAddress: (id, value) => ipcRenderer.invoke('artifact:site-address', id, value),
  artifactPreview: id => ipcRenderer.invoke('artifact:preview', id),
  artifactDelivery: (action,input) => ipcRenderer.invoke('artifact:delivery',action,input),
  onArtifactDeliveryChanged(listener) {
    const receive = (_event,id) => listener(id);
    ipcRenderer.on('artifact:delivery-changed',receive);
    return () => ipcRenderer.off('artifact:delivery-changed',receive);
  },
  artifactComments: (id, op) => ipcRenderer.invoke('artifact:comments', id, op),
  artifactAction: (id, action) => ipcRenderer.invoke('artifact:action', id, action),
  chooseFolderSnapshot: () => ipcRenderer.invoke('files:folder'),
  captureSources: () => ipcRenderer.invoke('capture:list'),
  captureSource: id => ipcRenderer.invoke('capture:take', id),
  libraryList: () => ipcRenderer.invoke('library:list'),
  librarySave: attachment => ipcRenderer.invoke('library:save', attachment),
  libraryGet: id => ipcRenderer.invoke('library:get', id),
  libraryChange: op => ipcRenderer.invoke('library:change', op),
  study: Object.freeze({
    open:(kind,id) => ipcRenderer.invoke('study:open',kind,id),
    save:(kind,input) => ipcRenderer.invoke('study:save',kind,input),
    update:(kind,id,revision,round) => ipcRenderer.invoke('study:update',kind,id,revision,round),
  }),
  projectsList: () => ipcRenderer.invoke('projects:list'),
  projectOpenDirectory: id => ipcRenderer.invoke('projects:open-directory', id),
  pageHistory: request => ipcRenderer.invoke('projects:page-history', request),
  readWhiteboard: id => ipcRenderer.invoke('whiteboard:read', id),
  saveWhiteboard: (id, update) => ipcRenderer.invoke('whiteboard:save', id, update),
  projectsChange: op => ipcRenderer.invoke('projects:change', op),
  providers: {
    info: () => invokeCore('providers:info'),
    list: () => invokeCore('providers:list'),
    probe: (url, protocol) => invokeCore('providers:probe',url,protocol),
    preview: (url, protocol, model) => invokeCore('providers:preview',url,protocol,model),
    save: (draft, existingId, expected) => invokeCore('providers:save',draft,existingId,expected),
    ensureProtocol: (...args) => invokeCore('providers:ensure-protocol',...args),
    updateModel: (id, revision, expected, draft) => invokeCore('providers:update-model',id,revision,expected,draft),
    remove: id => invokeCore('providers:remove',id),
    discover: (draft, existingId) => invokeCore('providers:discover',draft,existingId),
    test: request => invokeCore('providers:test',request),
  },
  qwenSubscription: {
    signIn: () => invokeCore('qwen-subscription:signin'),
    cancel: () => invokeCore('qwen-subscription:cancel'),
    disconnect: revision => invokeCore('qwen-subscription:disconnect',revision),
  },
  chatgpt: {
    list: () => invokeCore('chatgpt:list'),
    signIn: id => invokeCore('chatgpt:signin',id),
    onSignInPhase: listener => subscribeCore('chatgpt:signin-phase',listener),
    cancel: () => invokeCore('chatgpt:cancel'),
    select: id => invokeCore('chatgpt:select',id),
    models: id => invokeCore('chatgpt:models',id),
    disconnect: id => invokeCore('chatgpt:disconnect',id),
    usage: () => invokeCore('chatgpt:usage'),
  },
  listHarnesses: () => invokeCore('harness:list'),
  checkHarnessUpdate: (id,channel='stable') => invokeCore('harness:check-update',id,channel),
  codexModelSettings: context => invokeCore('harness:codex-model-settings',context),
  installHarness: (id, operation, version) => operation === 'official-update'
    ? invokeCore('harness:official-update',id,version) : ipcRenderer.invoke('harness:install',id,operation),
  harnessStorage: action => ipcRenderer.invoke('harness:storage',action),
  storage: (action,value) => ipcRenderer.invoke('storage:manage',action,value),
  harnessMaintenanceState: () => ipcRenderer.invoke('harness:maintenance-state'),
  onHarnessMaintenance(listener) {
    ipcRenderer.on('harness:maintenance-change',(_event,state) => listener(state));
  },
  accountUsage: {
    read: request => invokeCore('account-usage:read',request),
    openPage: source => invokeCore('account-usage:open',source),
  },
  openHarnessLogin: (id, context) => invokeCore('harness:login',id,context),
  startRun: request => invokeCore('run:start',request),
  predictRun: (runId,replyId,accept) => invokeCore('run:prediction',runId,replyId,accept),
  reserveRun: request => invokeCore('run:reserve',request),
  releaseRun: (id,queueId) => invokeCore('run:release',id,queueId),
  queueRun: request => invokeCore('run:queue',request),
  finishQueue: id => invokeCore('run:finish-queue',id),
  controlRun: (runId,action) => invokeCore('run:control',runId,action),
  cancelRun: (runId,replyId) => invokeCore('run:cancel',runId,replyId),
  cancelThreadBatch: input => invokeCore('run:cancel-batch',input),
  threadPlacement: (action,input) => ipcRenderer.invoke('threads:placement',action,input),
  onFlushState(listener) {
    ipcRenderer.on('state:flush', async (_event,token,purpose) => {
      let saved = false;
      try {saved = await listener(purpose) !== false;} finally {ipcRenderer.send('state:flushed',token,saved);}
    });
  },
  onRunEvent: listener => subscribeCore('run:event',listener),
};
contextBridge.exposeInMainWorld('cognix',desktopApi);

declare const require: (path: './model-capabilities.js') => typeof CognixModelCapabilities;

type Guard<T> = (value: unknown) => value is T;
type Value<G> = G extends Guard<infer T> ? T : never;
type Fields = Record<string, Guard<unknown>>;
type OptionalKeys<S extends Fields> = {[K in keyof S]: undefined extends Value<S[K]> ? K : never}[keyof S];
type Shape<S extends Fields> = {[K in Exclude<keyof S, OptionalKeys<S>>]: Value<S[K]>} &
  {[K in OptionalKeys<S>]?: Value<S[K]>};

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
function shape<S extends Fields>(schema: S): Guard<Shape<S>> {
  return (value): value is Shape<S> => record(value) && Object.entries(schema).every(([key,guard]) =>
    guard(Object.hasOwn(value,key) ? value[key] : undefined));
}
function either<const G extends readonly Guard<unknown>[]>(...guards: G): Guard<Value<G[number]>> {
  return (value): value is Value<G[number]> => guards.some(guard => guard(value));
}
function oneOf<const T extends readonly (string | boolean)[]>(...choices: T): Guard<T[number]> {
  return (value): value is T[number] => choices.some(choice => choice === value);
}
const omitted = (value: unknown): value is undefined => value === undefined;
const nil = (value: unknown): value is null => value === null;
const optional = <T>(guard: Guard<T>) => either(omitted,guard);
const nullable = <T>(guard: Guard<T>) => either(nil,guard);
const text = (value: unknown): value is string => typeof value === 'string';
const bounded = (max: number): Guard<string> =>
  (value): value is string => text(value) && value.length <= max;
const nonblank = (max: number): Guard<string> =>
  (value): value is string => text(value) && value.length <= max && Boolean(value.trim());
const bool = (value: unknown): value is boolean => typeof value === 'boolean';
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const id = (value: unknown): value is string => text(value) && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(value);
function list<T>(item: Guard<T>, limit: number): Guard<T[]> {
  return (value): value is T[] => {
    if (!Array.isArray(value) || value.length > limit) return false;
    for (const entry of value) if (!item(entry)) return false;
    return true;
  };
}
function dictionary<T>(item: Guard<T>, limit: number): Guard<Record<string,T>> {
  return (value): value is Record<string,T> => record(value) && Object.keys(value).length <= limit &&
    Object.entries(value).every(([key,entry]) => key !== '__proto__' && item(entry));
}

const {harnessIds,levels} = require('./model-capabilities.js');
const harness = oneOf(...harnessIds);
const protocol = oneOf('openai-chat','openai-responses','anthropic-messages','gemini');
const effort = oneOf(...levels);
const approvalMode = oneOf('ask','guardian','never','codex-full-access','qwen-full-access','deepseek-read-only','deepseek-full-access','codex-custom','default','auto_edit','auto-edit','auto','plan','confirm','step-auto',
  'claude-full-access','gemini-full-access','qwen-yolo','zcode-full-access','zcode-guarded','step-full-access','antigravity-full-access');
const shortText = bounded(256);
const contextFields = {chatId:optional(nullable(id)),cwd:optional(nullable(text)),projectId:optional(nullable(id))};
const context = shape(contextFields);
const routeFields = {harness,providerId:optional(nullable(shortText)),providerRevision:optional(nullable(shortText)),
  model:optional(nullable(shortText)),reasoningEffort:optional(nullable(either(effort,oneOf(''))))};

// Model and account metadata are public projections. Credentials are inputs to the save/discovery service only.
const noCredentials = (value: unknown): value is Record<string, unknown> => record(value) &&
  !['apiKey','encryptedKey','secret','accessToken','refreshToken','idToken'].some(key => Object.hasOwn(value,key));
function publicShape<S extends Fields>(schema: S): Guard<Shape<S>> {
  const valid = shape(schema);
  return (value): value is Shape<S> => noCredentials(value) && valid(value);
}
const modelFields = {reasoningLevels:optional(list(effort,8)),defaultReasoningEffort:optional(effort),
  reasoningLevelsSource:optional(oneOf('catalog','manual')),reasoningAlternativeProtocol:optional(oneOf('openai-chat')),
  maxInputTokens:optional(number),maxOutputTokens:optional(number),contextWindow:optional(number),imageInput:optional(bool),pdfInput:optional(bool)};
const model = publicShape({id:nonblank(256),name:optional(nullable(bounded(200))),enabled:optional(bool),protocols:optional(list(protocol,4)),...modelFields});
const models = list(model,8192);
const apiRoutes = optional(list(publicShape({protocol,baseUrl:bounded(2048),revision:optional(shortText)}),3));
const roleModel = optional(nonblank(256));
const claudeModels = optional(publicShape({main:roleModel,haiku:roleModel,sonnet:roleModel,opus:roleModel,
  subagent:roleModel,longContext:optional(bool),nativeTools:optional(bool)}));
const providerFields = {id:shortText,name:text,protocol,baseUrl:text,revision:optional(shortText),models,routes:apiRoutes,claude:claudeModels};
const provider = publicShape({...providerFields,ownerId:optional(id),hasKey:bool,kind:optional(oneOf('api')),authMethod:optional(oneOf('api-key')),
  authState:optional(oneOf('key-saved','no-key')),catalogState:optional(oneOf('ready')),harnesses:optional(list(harness,harnessIds.length))});
const account = publicShape({...providerFields,kind:oneOf('chatgpt'),connected:bool,active:optional(bool),
  authMethod:optional(oneOf('chatgpt')),authState:optional(oneOf('connected','signed-out')),
  catalogState:optional(oneOf('ready','unavailable','unloaded','error')),harnesses:optional(list(harness,harnessIds.length)),
  email:optional(nullable(text)),workspace:optional(nullable(text))});
const subscription = publicShape({id:oneOf('qwen:subscription'),kind:oneOf('qwen-subscription'),
  authMethod:oneOf('qwen-subscription'),authState:oneOf('connected'),revision:nonblank(36),
  name:text,harnesses:list(oneOf('qwen'),1),models:list(model,1)});
const providerKey = {apiKey:optional(nullable(bounded(8192))),clearKey:optional(bool)};
const providerDraft = shape({...providerFields,name:optional(nullable(bounded(200))),baseUrl:bounded(2048),...providerKey});
const discover = shape({id:optional(shortText),baseUrl:bounded(2048),protocol,...providerKey});
const expectedProvider = shape({routes:apiRoutes,revision:shortText,name:optional(nullable(bounded(200))),models});
const endpoints = {baseUrl:text,modelsUrl:text,requestUrl:text};
const usagePage = oneOf('chatgpt','openai','deepseek');
const usage = publicShape({
  source:oneOf('native','siwc','provider','qwen-subscription'),name:text,state:optional(text),checkedAt:optional(number),
  account:optional(nullable(text)),workspace:optional(nullable(text)),plan:optional(nullable(text)),usagePage:optional(nullable(usagePage)),
  notes:optional(list(text,128)),
  windows:optional(list(shape({bucket:text,period:oneOf('primary','secondary'),usedPercent:number,
    durationMins:optional(nullable(number)),resetsAt:optional(nullable(number))}),8192)),
  credits:optional(list(shape({bucket:text,unlimited:bool,hasCredits:bool,balance:optional(nullable(text))}),8192)),
  balances:optional(list(shape({currency:text,total:text,granted:optional(nullable(text)),purchased:optional(nullable(text))}),8192)),
});
const approvalModes = shape({text:optional(list(approvalMode,10)),media:optional(list(approvalMode,10)),temporary:optional(list(approvalMode,10))});
const cli = shape({id:harness,available:bool,openSource:bool,cognixInstalled:bool,
  detail:optional(text),source:optional(text),version:optional(text),versionVerified:optional(bool),
  previewVersion:optional(text),
  approval:optional(shape({modes:approvalModes,interactiveRequests:bool})),approvalModes:optional(approvalModes),
  imageModels:optional(dictionary(bool,8192)),update:optional(record)});
const nativeModels = shape({status:oneOf('unavailable','ready','cli'),model:optional(shortText),effort:optional(effort),
  models:optional(dictionary(shape(modelFields),9216)),aliases:optional(dictionary(shortText,9216)),visibleModels:optional(list(shortText,9216))});
const releaseChannel=oneOf('stable','preview');
const releaseVersion: Guard<string> = (value): value is string => text(value) && value.length<=96 &&
  /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}(-(alpha|beta|preview|rc|canary)([.-][a-zA-Z0-9]+)*)?$/.test(value);
const releaseToken: Guard<string> = (value): value is string => text(value) && /^[a-f0-9]{64}$/.test(value);
const versionIfKnown = either(oneOf(''),releaseVersion);
const officialCheck = publicShape({id:harness,channel:releaseChannel,token:optional(releaseToken),state:oneOf('available','current','unverified','unavailable'),
  latestVersion:versionIfKnown,releaseVersion:versionIfKnown,targetVersion:versionIfKnown,source:bounded(2048)});
const signInPhase = oneOf('browser','callback','saving','saved');

// Execution and approval payloads keep the service's authorization, lease and attachment checks.
const attachment = shape({kind:oneOf('image','document'),name:nonblank(512),mime:text,
  format:optional(text),dataUrl:optional(text),imageHash:optional(shortText),id:optional(shortText)});
const images = optional(list(attachment,5));
const tokens = (value: unknown): value is number => number(value) && Number.isSafeInteger(value) && value >= 0;
const tokenCounts = shape({total:optional(tokens),input:optional(tokens),output:optional(tokens),
  cacheRead:optional(tokens),cacheWrite:optional(tokens),reasoning:optional(tokens)});
const replyUsage = shape({turn:optional(tokenCounts),session:optional(tokenCounts),
  contextUsed:optional(tokens),modelContextWindow:optional(tokens)});
const runFields = {...routeFields,runId:id,prompt:nonblank(4*1024*1024),approvalMode:optional(approvalMode),approvalVersion:optional(nonblank(100))};
const runRequest = shape({...runFields,...contextFields,chatId:id,sessionId:optional(nullable(either(id,oneOf('')))),images,
  forkFrom:optional(shape({chatId:id,replyId:id,replayQuestionId:optional(id)})),compact:optional(bool),predictionRequested:optional(bool),
  browserTool:optional(shape({tabId:id,grantId:id,origin:nonblank(2048)})),browserToolRegistered:optional(bool),
  researchMode:optional(oneOf('live','disabled')),resetReasoningEffort:optional(bool),previousUsage:optional(tokenCounts)});
const temporaryRequest = shape({...runFields,providerId:nonblank(256),model:nonblank(256)});
const threadGroup = shape({replyId:id,sourceHarness:optional(harness),distinct:optional(bool),approvalId:optional(id),
  operation:optional(oneOf('summary','retry')),previous:optional(id),split:optional(bool),
  placement:optional(oneOf('copy','git','serial','read-only')),targets:list(shape({
  chatId:id,runId:id,replyId:id,headId:nullable(id),create:bool,harness:optional(harness),
}),4)});
const reserve = shape({runId:id,chatId:id,replay:optional(bool),headId:optional(nullable(id)),queueId:optional(nullable(id)),
  queueText:optional(bounded(32000)),threadGroup:optional(threadGroup)});
const queueTarget = {chatId:id,replyId:id,mode:optional(oneOf('steer','follow_up'))};
const queueItem = {...queueTarget,queueId:id,expectedText:bounded(32000)};
const direction: Guard<-1|1> = (v): v is -1|1 => v === -1 || v === 1;
const queue = either(shape({...queueTarget,action:oneOf('add'),text:bounded(32000),
  draft:shape({text:bounded(32000),files:list(record,5)})}),
  shape({...queueTarget,action:oneOf('remove','restore'),queueId:id,expectedText:optional(bounded(32000))}),
  shape({...queueItem,action:oneOf('steer')}),
  shape({chatId:id,replyId:id,runId:id,action:oneOf('steerDraft'),draft:nonblank(32000)}),
  shape({...queueItem,action:oneOf('requeue')}),
  shape({...queueItem,action:oneOf('move'),direction}),
  shape({...queueItem,action:oneOf('edit'),text:bounded(32000)}));
const queued = shape({id,text,route:optional(list(text,7)),mode:optional(oneOf('native')),delivery:optional(oneOf('sending','uncertain','notSent')),attachments:optional(list(record,5))});
const fieldEdit = shape({set:record,unset:list(shortText,256)});
const edit = {id:nonblank(200),remove:optional(bool),change:optional(nullable(fieldEdit))};
const messageEdit = shape({...edit,create:optional(shape({id:nonblank(200)}))});
const chatEdit = shape({...edit,create:optional(shape({id:nonblank(200),messages:list(record,500000)})),
  messages:optional(list(messageEdit,500000)),oldHead:optional(nullable(shortText)),oldDraft:optional(text),
  oldFiles:optional(list(record,5)),oldAssistant:optional(record)});
const patch = shape({edits:list(chatEdit,500000),settings:optional(nullable(fieldEdit)),defaults:optional(nullable(fieldEdit))});
// Old chat rows are interpreted by the existing conversation migration, not by IPC.
const snapshot = shape({chats:(value): value is unknown[] => Array.isArray(value),
  version:optional(number),selected:optional(nullable(text)),modelDefaults:optional(nullable(record))});
const answers = dictionary(bounded(32000),12);
const decision = oneOf('allow','deny','allowSession','allowRule','answer','cancel');
const respondTarget = {type:oneOf('respond'),requestId:id,replyId:id};
const respond = either(shape({...respondTarget,decision:oneOf('answer'),answers:dictionary(either(bounded(32000),list(nonblank(4000),31)),12)}),
  shape({...respondTarget,decision:oneOf('allow','deny','allowSession','allowRule','cancel'),answers:omitted}));
const runInput = either(shape({type:oneOf('steer'),text:bounded(8000),replyId:id,images}),
  shape({type:oneOf('follow_up'),text:bounded(32000),replyId:id,images}));
const changeApproval = shape({type:oneOf('setApprovalMode'),replyId:id,mode:oneOf('ask','never','auto-edit')});
function control(value: unknown): value is Value<typeof respond> | Value<typeof runInput> | Value<typeof changeApproval> {
  if (changeApproval(value)) return Object.keys(value).every(key => ['type','replyId','mode'].includes(key));
  if (respond(value)) return Object.keys(value).every(key => ['type','replyId','requestId','decision','answers'].includes(key));
  return runInput(value) && Boolean(value.text.trim() || value.images?.length);
}

const eventBase = {runId:id,replyId:optional(id)};
const approval = shape({operation:oneOf('command','terminal','file','permissions'),
  fields:list(shape({kind:text,text:optional(text),detail:optional(text)}),128),session:optional(oneOf('command','network'))});
const question = shape({id,question:text,header:optional(text),isSecret:optional(bool),isOther:optional(bool),optional:optional(bool),
  multiline:optional(bool),multiSelect:optional(bool),placeholder:optional(text),options:optional(list(shape({label:text,description:optional(text)}),40))});
const requestEvent = shape({...eventBase,type:oneOf('request'),requestId:id,kind:oneOf('approval','question'),
  rule:optional(shape({scope:oneOf('run','project'),text:nonblank(512)})),
  title:nonblank(6000),detail:optional(text),decisions:optional(list(decision,5)),questions:optional(list(question,12)),approval:optional(approval),
  extensionMethod:optional(oneOf('confirm','select','input','editor')),requiresPrefill:optional(bool),ephemeralValues:optional(answers)});
const terminalFields = {type:oneOf('done','error','cancelled'),message:optional(text),sessionId:optional(id),
  predictionAvailable:optional(bool),nativeTurnId:optional(id),sessionResumable:optional(bool),artifactNote:optional(text),reviewId:optional(id),
  changedPaths:optional(list(text,12)),artifacts:optional(list(shape({id,path:text,name:text}),2048)),usage:optional(replyUsage)};
const terminal = shape({...eventBase,...terminalFields});
const delta = shape({...eventBase,type:oneOf('delta'),text});
const nativeInput = {...eventBase,inputId:id,mode:oneOf('steer','follow_up'),originalReplyId:optional(id)};
const runEvent = either(delta,terminal,
  shape({...eventBase,type:oneOf('previewDelta'),text,reset:optional(bool)}),
  shape({...eventBase,type:oneOf('status'),text,threadWaitTimedOut:optional(bool),
    threadSuggestion:optional(shape({chatId:id,replyId:id,prompt:nonblank(2000)}))}),
  shape({...eventBase,type:oneOf('steered'),text}),
  shape({...eventBase,type:oneOf('session'),sessionId:id,browserToolRegistered:optional(bool)}),
  shape({...eventBase,type:oneOf('capabilities'),steer:optional(bool),followUp:optional(bool),controlImages:optional(bool),nativeQueue:optional(bool),desktopQueue:optional(bool),
    liveModes:optional(list(approvalMode,4)),activeMode:optional(approvalMode),threadLaunchedAt:optional(tokens)}),
  shape({...eventBase,type:oneOf('step'),id:nonblank(256),title:text,kind:optional(text),status:optional(text),detail:optional(text),
    reason:optional(text),goalRecorded:optional(bool),agents:optional(list(shape({id:nonblank(256),status:text}),128))}),
  shape({...eventBase,type:oneOf('research'),id:nonblank(256),action:oneOf('unknown','search','open','find'),
    status:oneOf('running','done','error'),queries:list(text,32),url:optional(text),pattern:optional(text),
    via:optional(oneOf('mcp')),server:optional(text),tool:optional(text),sources:optional(list(text,32))}),
  requestEvent,
  shape({...eventBase,type:oneOf('requestResolved'),requestId:id,outcome:either(decision,oneOf('expired'))}),
  shape({...nativeInput,type:oneOf('nativeQueued','nativeDropped')}),
  shape({...nativeInput,type:oneOf('nativeDelivery'),text,sessionId:optional(id),questionId:optional(id),attachments:images,
    previousResult:optional(shape(terminalFields))}));

type Arguments<G extends readonly Guard<unknown>[]> = G extends readonly [infer First extends Guard<unknown>,...infer Rest extends Guard<unknown>[]]
  ? undefined extends Value<First> ? [Value<First>?,...Arguments<Rest>] : [Value<First>,...Arguments<Rest>]
  : [];
function command<const A extends readonly Guard<unknown>[], R>(args: A, result: Guard<R>) {
  return {args:(values: unknown[]): values is Arguments<A> =>
    values.length <= args.length && args.every((guard,index) => guard(values[index])), result};
}
const repeatedId = optional(nullable(id));
const accountId = nonblank(200);
// Transcripts are deliberately narrow projections. Reject accidental IPC
// exposure of paths, session state, raw CLI metadata or tool payloads.
function historyShape<S extends Fields>(schema: S): Guard<Shape<S>> {
  const valid = shape(schema);
  return (value): value is Shape<S> => valid(value) && Object.keys(value).every(key=>Object.hasOwn(schema,key));
}
const historyToken: Guard<string> = (value): value is string => text(value) && /^[0-9a-f]{64}$/.test(value);
const nativeEntry = {id,harness,title:bounded(100)};
const commands = {
  'history:nativeList':command([],historyShape({items:list(historyShape({...nativeEntry,updated:number,size:number}),200),truncated:bool})),
  'history:nativeRead':command([id],historyShape({...nativeEntry,
    messages:list(historyShape({role:oneOf('user','assistant'),text:bounded(65536)}),400),truncated:bool})),
  'native-cleanup:list':command([],historyShape({files:list(historyShape({token:historyToken,harness,title:bounded(100),sessionId:nonblank(200),
    updated:number,size:number,trashed:bool}),500),truncated:bool,protectedCount:number})),
  'native-cleanup:apply':command([historyShape({token:historyToken,restore:bool})],oneOf(true)),
  'providers:info':command([],shape({templates:list(publicShape({id,name:text,endpoints:dictionary(nonblank(2048),4)}),64),
    protocols:list(shape({id:protocol,name:text}),16),compatibility:dictionary(list(protocol,16),16)})),
  'providers:list':command([],list(either(provider,account,subscription),8192)),
  'providers:probe':command([bounded(2048),protocol],shape({status:number,elapsedMs:number})),
  'providers:preview':command([bounded(2048),protocol,optional(nullable(shortText))],shape({...endpoints,harnesses:list(harness,harnessIds.length)})),
  'providers:save':command([providerDraft,optional(nullable(id)),optional(nullable(expectedProvider))],provider),
  'providers:ensure-protocol':command([id,shortText,nonblank(256),harness,shortText],nullable(publicShape({id,revision:shortText}))),
  'providers:update-model':command([id,shortText,model,model],model),
  'providers:remove':command([id],omitted),
  'providers:discover':command([discover,optional(nullable(id))],models),
  'providers:test':command([shape({...routeFields,useCliConfig:optional(bool)})],omitted),
  'harness:list':command([],list(cli,harnessIds.length)),
  'harness:check-update':command([harness,releaseChannel],officialCheck),
  'harness:official-update':command([harness,shape({channel:releaseChannel,version:releaseVersion,token:releaseToken})],omitted),
  'harness:codex-model-settings':command([optional(context)],nativeModels),
  'harness:login':command([harness,optional(nullable(context))],omitted),
  'chatgpt:list':command([],shape({active:nullable(accountId),accounts:list(account,8192)})),
  'chatgpt:signin':command([optional(nullable(shortText))],publicShape({id:accountId,welcome:optional(bool),catalogError:optional(text)})),
  'chatgpt:cancel':command([],omitted),
  'chatgpt:select':command([accountId],omitted),
  'chatgpt:models':command([accountId],models),
  'chatgpt:disconnect':command([accountId],shape({revoked:bool})),
  'chatgpt:usage':command([],omitted),
  'qwen-subscription:signin':command([],omitted),
  'qwen-subscription:cancel':command([],omitted),
  'qwen-subscription:disconnect':command([nonblank(36)],omitted),
  'account-usage:read':command([shape({...contextFields,harness,providerId:optional(shortText)})],usage),
  'account-usage:open':command([usagePage],omitted),
  'state:load':command([],snapshot),
  'state:commit':command([optional(nullable(patch))],snapshot),
  'run:start':command([runRequest],omitted),
  'run:prediction':command([id,id,bool],nullable(nonblank(400))),
  'run:reserve':command([reserve],oneOf(true)),
  'run:release':command([id,repeatedId],omitted),
  'run:queue':command([queue],nullable(queued)),
  'run:finish-queue':command([id],omitted),
  'run:control':command([id,control],omitted),
  'run:cancel':command([id,repeatedId],omitted),
  'run:cancel-batch':command([shape({chatId:id,replyId:id})],shape({requested:tokens,failed:tokens})),
  'temporary:start':command([temporaryRequest],omitted),
  'temporary:stop':command([],omitted),
};
const events = {
  'chatgpt:signin-phase':signInPhase,
  'run:event':runEvent,
  'temporary:event':either(delta,terminal),
};

export type Command = keyof typeof commands;
export type EventChannel = keyof typeof events;
export type EventValue<C extends EventChannel> = Value<typeof events[C]>;
type CheckedArgs<G> = G extends ((raw: unknown[]) => raw is infer T extends unknown[]) ? T : never;
export type Request<C extends Command> = CheckedArgs<typeof commands[C]['args']>;
export type Response<C extends Command> = Value<typeof commands[C]['result']>;
export type IpcError = {code:'invalid-request'|'service-error'|'invalid-response'; message:string};
export type IpcResult<T> = {ok:true; value:T} | {ok:false; error:IpcError};
export type InvokeCore = <C extends Command>(channel: C,...args: Request<C>) => Promise<Response<C>>;
export type SubscribeCore = <C extends EventChannel>(channel: C,listener: (event: EventValue<C>) => void) => () => void;
export type Method<C extends Command> = (...args: Request<C>) => Promise<Response<C>>;
export type On<C extends EventChannel> = (listener: (event: EventValue<C>) => void) => () => void;
type PreloadApi<T> = {[K in keyof T]: T[K] extends Command ? Method<T[K]> :
  T[K] extends EventChannel ? On<T[K]> : PreloadApi<T[K]>};
export type CorePreload = PreloadApi<{
  nativeHistoryList:'history:nativeList';nativeHistoryRead:'history:nativeRead';
  nativeCleanup:{list:'native-cleanup:list';apply:'native-cleanup:apply'};
  providers:{info:'providers:info';list:'providers:list';probe:'providers:probe';preview:'providers:preview';save:'providers:save';
    ensureProtocol:'providers:ensure-protocol';updateModel:'providers:update-model';remove:'providers:remove';discover:'providers:discover';test:'providers:test'};
  chatgpt:{list:'chatgpt:list';signIn:'chatgpt:signin';onSignInPhase:'chatgpt:signin-phase';cancel:'chatgpt:cancel';
    select:'chatgpt:select';models:'chatgpt:models';disconnect:'chatgpt:disconnect';usage:'chatgpt:usage'};
  qwenSubscription:{signIn:'qwen-subscription:signin';cancel:'qwen-subscription:cancel';disconnect:'qwen-subscription:disconnect'};
  accountUsage:{read:'account-usage:read';openPage:'account-usage:open'};
  listHarnesses:'harness:list';checkHarnessUpdate:'harness:check-update';codexModelSettings:'harness:codex-model-settings';openHarnessLogin:'harness:login';
  loadState:'state:load';commitState:'state:commit';
  startRun:'run:start';predictRun:'run:prediction';reserveRun:'run:reserve';releaseRun:'run:release';queueRun:'run:queue';
  finishQueue:'run:finish-queue';controlRun:'run:control';cancelRun:'run:cancel';cancelThreadBatch:'run:cancel-batch';onRunEvent:'run:event';
  temporary:{start:'temporary:start';stop:'temporary:stop';onEvent:'temporary:event'};
}>;

export function isCoreCommand(channel: string): channel is Command {
  return Object.hasOwn(commands,channel);
}

export async function dispatchCore<C extends Command>(channel: C, raw: unknown[],
    service: (...args: Request<C>) => Response<C> | Promise<Response<C>>): Promise<IpcResult<Response<C>>> {
  // A generic lookup loses the channel/tuple correlation in TypeScript.
  const {args,result} = commands[channel] as {args:Guard<Request<C>>;result:Guard<Response<C>>};
  if (!args(raw)) return {ok:false,error:{code:'invalid-request',message:`桌面请求参数无效（${channel}）。`}};
  try {
    const value = await service(...raw);
    if (result(value)) return {ok:true,value};
    return {ok:false,error:{code:'invalid-response',message:`桌面服务返回的数据无效（${channel}）。`}};
  } catch (cause) {
    return {ok:false,error:{code:'service-error',message:cause instanceof Error && cause.message
      ? cause.message : '桌面服务未能完成请求。'}};
  }
}

export function coreEvent<C extends EventChannel>(channel: C, value: unknown): EventValue<C> | undefined {
  const guard = events[channel] as Guard<EventValue<C>>;
  return guard(value) ? value : undefined;
}

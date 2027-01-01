'use strict';

const fs = require('node:fs/promises');
const modelCaps = require('../build/shared/model-capabilities.js');
const {approvalFor,verifiedVersions,canPromptAcp} = require('./approval-modes.cjs');
const {effortDefaults,geminiEffortAlias} = require('./provider-runtime.cjs');
const {checkAccountRoute,launchChatGPTTurn} = require('./chatgpt-turn.cjs');
const {customSettings,windowsCodexDirectory} = require('./codex-permissions.cjs');
const {codexImageModels,readCodexModelSettings} = require('./codex-models.cjs');
const {launchGeminiTurn} = require('./gemini-acp.cjs');
const {launchAcpMediaTurn} = require('./acp-media-turn.cjs');
const {launchQwenMediaTurn,prepareQwenSuggestions} = require('./qwen-media-turn.cjs');
const {prepareQwenPreview} = require('./qwen-preview-turn.cjs');
const {launchZCodeTurn} = require('./zcode-turn.cjs');
const {prepareApiEffort} = require('./provider-effort.cjs');
const {launchStepTurn} = require('./step-rpc.cjs');
const {startExecTurn,killTree} = require('./harness-process.cjs');

function startCodex(turn) {
  const {paths,request,cwd,emit,imagePaths} = turn;
  return paths.chatGPTAccount || paths.interactiveCodex
    ? launchChatGPTTurn(paths,request,cwd,emit,imagePaths,killTree)
    : startExecTurn(turn);
}

function canPredict({paths,request},version) {
  return Boolean(paths.onPredictionReady && paths.interactiveApprovals && !paths.ephemeral &&
    !request.images?.length && !paths.qwenSubscription && modelCaps.cliCapabilities(request.harness,version).prediction);
}

// Headless text cannot forward an unexpected permission request. Keep
// subscription, unattended runs and explicit denials on their original path.
function interactiveAcp({paths,request}) {
  if (!canPromptAcp(paths,request.approvalMode)) return false;
  if (request.harness === 'qwen' && /^\/goal(?:\s|$)/.test(request.prompt.trimStart()) && request.approvalMode !== 'ask') return false;
  return Boolean(request.approvalMode);
}

// A transport returns {closed, stop, control?}. Start receives the prepared
// request with the exact native session ID when resuming. Stop waits for the
// upstream transport to shut down its process tree before closed resolves.
const adapters = {
  codex:{
    diskImages:true,
    checkAccountRoute,
    readModels:readCodexModelSettings,
    nativeImages:({env}) => codexImageModels(env),
    interactive:paths => Boolean(paths.interactiveCodex),
    supportsApproval:paths => Boolean(paths.interactiveCodex),
    async prepare(turn,version,verified) {
      if (process.platform === 'win32') {
        turn.cwd = await windowsCodexDirectory(turn.cwd);
        turn.paths.codexSandboxCwd = turn.cwd;
      }
      const {paths,request,provider,cwd,signal} = turn;
      if (request.reasoningEffort && provider && provider.kind !== 'chatgpt' && version === '0.117.0') {
        // In this version Codex gates the Responses reasoning object on a model catalog capability.
        paths.env = {...paths.env,COGNIX_PROVIDER_EXPLICIT_EFFORT:'1'};
      }
      if (request.resetReasoningEffort === true && request.sessionId && !provider && !request.reasoningEffort &&
          paths.interactiveCodex && modelCaps.supportsVersion('codex',version)) {
        const native = await readCodexModelSettings(paths,cwd,signal);
        const {inherited} = modelCaps.resolveReasoning('codex',{model:request.model,native,version});
        if (inherited && modelCaps.available('codex',{reasoningLevels:[inherited]},undefined,{version}).includes(inherited))
          paths.defaultReasoningEffort = inherited;
      }
      const capabilities = modelCaps.cliCapabilities('codex',version);
      const persistent = verified && !!paths.interactiveCodex && !paths.ephemeral;
      paths.codexHistory = capabilities.history && persistent;
      paths.codexPrediction = capabilities.prediction && persistent;
      if ((request.compact || request.forkFrom) && (!paths.codexHistory || (request.forkFrom && !paths.nativeFork)))
        throw new Error('当前 Codex 版本或会话无法执行原生历史操作，请重新检测。');
      if (!paths.interactiveCodex) return;
      paths.interactiveCodex = verified;
      paths.codexVersion = version;
      if (request.approvalMode === 'codex-custom') paths.customCodexPermissions = await customSettings(paths.codexPermissionFile);
      if (version !== verifiedVersions.codex) {
        paths.browserTool = undefined;
        if (request.browserTool)
          throw new Error('当前 Codex 版本未通过内置标签工具验证。请切换到随包 Codex 0.117.0，或取消本轮标签授权。');
      }
    },
    execArgs({paths,request}) {
      const args = [];
      if (request.researchMode) args.push('--web-search',request.researchMode);
      if (paths.ephemeral) args.push('--ephemeral');
      if (paths.contextWindow) args.push('--context-window',String(paths.contextWindow));
      const effort = request.reasoningEffort || paths.defaultReasoningEffort;
      if (effort) args.push('--reasoning-effort',effort);
      return args;
    },
    start:startCodex,
  },
  claude:{
    prepare(turn,version) {turn.paths.claudePrediction = canPredict(turn,version);},
    start:turn=>require('./claude-turn.cjs').launchClaudeTurn(turn,killTree),
  },
  deepseek:{
    prepare:prepareApiEffort,
    start({paths,request,cwd,emit,provider}) {
      if (!provider) throw new Error('请为 DeepSeek Harness 配置 API 连接并选择模型。');
      // dsh can pin the prior sandbox on resume. Bind IDs to the isolated
      // profile and refuse a stale grant before sending session/prompt.
      const mode=request.approvalMode || 'ask';
      if (mode==='deepseek-full-access' && !paths.interactiveApprovals)
        throw new Error('DeepSeek 完全访问权限仅可在本机普通聊天中使用。');
      const prefix=modelCaps.deepseekSessionPrefix(mode);
      const sessionId=request.sessionId?.slice(prefix.length);
      if (request.sessionId && (!sessionId || !modelCaps.canResumeDeepseek(request.sessionId,mode)))
        throw new Error('DeepSeek 访问范围已变化，无法沿用原生会话。请从对话中重新发送。');
      const forward=event=>emit(event.type==='session' ? {...event,sessionId:prefix+event.sessionId} : event);
      paths.env={...paths.env,COGNIX_MODEL_MODE:mode};
      return launchAcpMediaTurn(paths,{...request,sessionId,approvalMode:undefined},cwd,forward,[],killTree,{
        command:'deepseek-acp',args:['deepseek-acp'],label:'DeepSeek Harness',agentName:'deepseek-harness-acp',requireApprovalInput:true,
        ...require('./deepseek-guidance.cjs').deepseekGuidance(paths,request),
        desktopApprovals:Boolean(paths.interactiveApprovals && mode==='ask'),
        workspaceMode:['ask','never'].includes(mode) ? mode : undefined,
        denyExtraPermissions:mode==='never' || mode==='deepseek-read-only',
        resumeMethod:caps=>caps?.sessionCapabilities?.resume ? 'session/resume' : undefined,
        validateSession(result) {
          const route=result?.configOptions?.find(item=>item.category==='model')?.currentValue;
          const expected=provider.protocol==='anthropic-messages'?'deepseek-official':'cognix';
          if (route!==JSON.stringify([expected,request.model]))
            throw new Error('DeepSeek Harness 未确认所选模型，消息尚未发出。');
        },
        promptBlocks:text=>[{type:'text',text}],
      });
    },
  },
  zcode:{
    async prepare(turn,version) {
      turn.paths.zcodePrediction = canPredict(turn,version);
      if (process.platform === 'darwin') {
        // ZCode binds tmpdir()/znr-<uuid>.sock. macOS sun_path has 104 bytes
        // including NUL. Keep data and credentials in their original profile.
        const {env} = turn.paths;
        const temp = env.TMPDIR || env.TMP || env.TEMP || '/tmp';
        const socketBytes = Buffer.byteLength(temp.replace(/\/+$/,'')) + '/znr-.sock'.length + 36;
        if (socketBytes >= 104) {
          const shortDir = await fs.mkdtemp('/tmp/cx-zcode-');
          turn.cleanup.push(() => fs.rm(shortDir,{recursive:true,force:true,maxRetries:3}));
          turn.paths.env = {...env,TMPDIR:shortDir};
        }
      }
      if (turn.provider) await require('./zcode-provider.cjs').prepareZCodeProvider(turn);
    },
    start:turn => launchZCodeTurn(turn,killTree),
  },
  antigravity:{
    prepare:prepareApiEffort,
    start({paths,request,cwd,emit,blocks}) {
      // Antigravity exposes a process switch, not an ACP mode. Do not
      // disable the terminal sandbox or apply a second permission change.
      const skip = request.approvalMode === 'antigravity-full-access';
      const acpRequest = {...request};
      if (skip) acpRequest.approvalMode = undefined;
      // Select and verify the same ACP ID, keeping the Gemini API route intact.
      if (paths.providerProtocol === 'gemini' && request.model === 'gemini-3.1-pro-preview')
        acpRequest.model = 'gemini-3.1-pro';
      return launchAcpMediaTurn(paths,acpRequest,cwd,emit,blocks,killTree,{
        ...(skip && {args:['antigravity-acp','--skip-tool-approvals']}),
        command:'antigravity-acp',label:'Antigravity',agentName:'Antigravity ACP Server',desktopApprovals:true,standardFork:true,
        createGuidance:(agentInfo,emit,send,fail)=>require('./antigravity-guidance.cjs').antigravityGuidance(paths,request,agentInfo,emit,send,fail),
        resumeMethod:caps => caps?.sessionCapabilities?.resume ? 'session/resume' : undefined,
        approvalMode:mode => ({ask:'default','auto-edit':'accept-edits'}[mode] || mode),
        errorMessage(detail) {
          if (!/^authentication required\.?$/i.test(detail)) return;
          if (paths.providerProtocol==='openai-chat')
            return 'Antigravity 未能使用 Chat Completions 连接。请更新 CLI 并在「模型设置」中测试连接。';
          return 'Antigravity 需要单独登录。请在「桌面设置 → 智能体管理」选择「打开独立 CLI 登录」。';
        },
        promptBlocks:(prompt,attachments) => [
          {type:'text',text:prompt},
          ...attachments.map(file => ({type:'image',mimeType:file.mime,data:file.data})),
        ],
        configureModel(result,model,sessionId) {
          const option = result?.configOptions?.find(item => item.category === 'model' && item.type === 'select');
          if (option?.currentValue === model || result?.models?.currentModelId === model) return;
          const choices = option?.options?.flatMap(item => item.options || [item]);
          if (choices?.some(item => item.value === model)) {
            return {method:'session/set_config_option',params:{sessionId,configId:option.id,value:model}};
          }
          if (result?.models?.availableModels?.some(item => item.modelId === model)) {
            return {method:'session/set_model',params:{sessionId,modelId:model}};
          }
          if (paths.providerProtocol==='openai-chat')
            throw new Error('Antigravity 未声明该模型。请更新 CLI，并检查 Chat Completions 连接中的模型 ID。');
          throw new Error('Antigravity 未声明该模型。请使用官方 CLI 中的模型标识，或沿用默认模型。');
        },
      });
    },
  },
  gemini:{
    prepare({request}) {
      if (request.reasoningEffort) request.model = geminiEffortAlias(request.model,request.reasoningEffort);
    },
    start(turn) {
      const {paths,request,cwd,emit,blocks} = turn;
      // The headless CLI can silently downgrade plan to default. Require
      // the ACP session to advertise and accept it even on a text turn.
      return blocks.length || request.approvalMode === 'plan' || interactiveAcp(turn) ? launchGeminiTurn(paths,request,cwd,emit,blocks,killTree) : startExecTurn(turn);
    },
  },
  qwen:{
    execArgs:({paths}) => paths.qwenSubscription ? ['--account','qwen-subscription'] : [],
    async prepare(turn,version) {
      turn.paths.qwenPrediction = canPredict(turn,version);
      if (await prepareQwenPreview(turn,version)) return;
      await prepareQwenSuggestions(turn,version);
      const {request,paths,cleanup} = turn;
      if (request.approvalMode === 'qwen-yolo' && !interactiveAcp(turn))
        throw new Error('Qwen Code 跳过批准需要普通交互会话，不支持千问订阅或 /goal。');
      if (request.approvalMode === 'ask' && paths.qwenSubscription)
        throw new Error('千问订阅暂不支持交互批准。请选择其他批准方式。');
      if (!request.reasoningEffort) return;
      const defaults = effortDefaults(paths,request.reasoningEffort);
      cleanup.push(() => fs.rm(defaults.file,{force:true}));
      paths.env = defaults.env;
    },
    decodeOptions({prompt}) {return {goalCommand:/^\/goal(?:\s|$)/.test(prompt.trim())};},
    start(turn) {
      if (turn.startPreview) return turn.startPreview();
      const {paths,request,cwd,emit,blocks} = turn;
      if ((request.forkFrom || request.compact) && !interactiveAcp(turn))
        throw new Error('Qwen Code 原生历史操作需要可用的交互会话。');
      return blocks.length || interactiveAcp(turn) ? launchQwenMediaTurn(paths,request,cwd,emit,blocks,killTree) : startExecTurn(turn);
    },
  },
  stepcode:{
    interactive:paths => Boolean(paths.interactiveStep),
    prepare({paths,emit,provider,signal,request},version,verified) {
      if ((request?.forkFrom || request?.compact) && (!paths.interactiveStep || !verified))
        throw new Error('Step Code 原生历史操作需要可用的交互会话。');
      paths.stepVersion = version;
      if (!paths.interactiveStep) return;
      paths.interactiveStep = verified;
      paths.stepModelImages = modelCaps.normalize(provider?.modelInfo).imageInput !== false;
      if (!verified && !signal.aborted) emit({type:'capabilities',nativeQueue:false,steer:false});
    },
    execArgs({request}) {return request.reasoningEffort ? ['--reasoning-effort',request.reasoningEffort] : [];},
    start(turn) {
      const {paths,request,cwd,emit,blocks} = turn;
      return blocks.length || paths.interactiveStep ? launchStepTurn(paths,request,cwd,emit,blocks,killTree) : startExecTurn(turn);
    },
  },
};

function runtimeCapabilities(id,available,version,paths,nativeApproval) {
  const nativeImages = adapters[id].nativeImages?.(paths);
  const approval = available && approvalFor(id,version,nativeApproval);
  return {versionVerified:available && version === verifiedVersions[id],
    ...(nativeImages && {imageModels:nativeImages}),
    ...(approval && {approval})};
}

module.exports = {adapters,runtimeCapabilities};

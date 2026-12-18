'use strict';

const fs = require('node:fs');
const {cliCapabilities,modelIdPattern} = require('../build/shared/model-capabilities.js');
const {providerProfile} = require('./provider-runtime.cjs');

// The desktop has already bound the source reply and the target connection.
// Keep their native log in the originating model's directory across A→B→C,
// while model, credential, limits and endpoint always come from the target.
function prepareModelResume(paths, request, provider) {
  const {harness,model,providerId,providerRevision} = request;
  const source = paths.nativeFork?.sourceModel;
  const origin = paths.nativeProfileModel;
  if (source == null && origin == null) return;
  const id = new RegExp('^'+modelIdPattern(harness)+'$');
  const valid = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && id.test(value);
  const fork = request.forkFrom && paths.nativeFork?.threadId && paths.nativeFork.lastTurnId;
  if (!['codex','claude','stepcode'].includes(harness) || paths.ephemeral || !paths.interactiveApprovals ||
      !provider || (provider.kind && provider.kind !== 'api') || !providerId || !providerRevision ||
      provider.id !== providerId || provider.revision !== providerRevision || provider.model !== model ||
      !valid(model) || (origin != null && !valid(origin)) ||
      (source != null && (!valid(source) || !fork || source === model)) ||
      (fork ? request.sessionId || request.compact || request.images?.length : !request.sessionId || request.forkFrom || paths.nativeFork))
    throw new Error('跨模型续聊需要同一有效的 API 连接和可核对的原生会话。');
  const profile = providerProfile(paths,harness,origin || model,provider,request.approvalMode);
  const stat = fs.lstatSync(profile.directory,{throwIfNoEntry:false});
  if (!stat?.isDirectory() || stat.isSymbolicLink())
    throw new Error('原生历史所在的模型配置目录已失效，请回到原对话或改用文字节选。');
  paths.modelResume = profile;
}

function verifyModelResume(paths,request,version) {
  if (paths.modelResume && (!cliCapabilities(request.harness,version).modelFork ||
      request.harness === 'stepcode' && !paths.interactiveStep ||
      request.harness === 'codex' && !paths.interactiveCodex))
    throw new Error('当前 CLI 版本或运行方式未验证跨模型续聊，请恢复兼容版本或改用文字节选。');
}

module.exports={prepareModelResume,verifyModelResume};

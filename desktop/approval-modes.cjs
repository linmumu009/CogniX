'use strict';

const {cliCapabilities} = require('../build/shared/model-capabilities.js');
const verifiedVersions = {deepseek:'0.2.3-alpha.3',claude:'2.1.345',codex:'0.117.0',gemini:'0.71.1',qwen:'0.28.6',stepcode:'0.1.8',zcode:'0.18.0',antigravity:'1.5.28'};

const codexModes = ['ask','guardian','codex-full-access','codex-custom'];
const qwenClassic = ['ask','default','auto-edit','auto','qwen-yolo','plan'];
const qwenLegacy = {text:qwenClassic,media:qwenClassic,temporary:['plan']};
const qwenPreview = ['ask','auto-edit','auto','qwen-full-access','plan'];
const qwenModes = [...qwenPreview,'default','qwen-yolo'];
const geminiBasic = ['ask','default','auto_edit','gemini-full-access'];
const geminiWithPlan = [...geminiBasic,'plan'];
const modes = {
  codex:{text:codexModes,media:codexModes},
  // Gemini silently falls back to default in headless mode when plan is
  // disabled by the CLI's effective settings. Its ACP list is session-specific.
  gemini:{text:geminiWithPlan,media:geminiWithPlan},
  // Static validation accepts the union. The version check below restricts each launch.
  qwen:{...qwenLegacy,text:qwenModes,media:qwenModes},
  // 'never' is the saved workspace-only choice from 0.41.1.
  deepseek:{text:['ask','deepseek-read-only','never','deepseek-full-access']},
  claude:{text:['ask','auto-edit','claude-full-access','plan'],media:['ask','auto-edit','claude-full-access','plan']},
  zcode:{text:['ask','auto-edit','zcode-guarded','zcode-full-access','plan']},
  antigravity:{text:['ask','auto-edit','auto','antigravity-full-access','plan'],media:['ask','auto-edit','auto','antigravity-full-access','plan']},
  stepcode:{text:['confirm','step-auto','step-full-access'],media:['confirm','step-auto','step-full-access'],temporary:['confirm']},
};

function isElevatedMode(mode) {
  return mode === 'qwen-yolo' || mode === 'zcode-guarded' || (typeof mode === 'string' && mode.endsWith('-full-access'));
}

function approvalFor(harness,version,nativeApproval) {
  const capability = cliCapabilities(harness,version);
  if (capability.approval === 'cli') return undefined;
  // For unlisted builds, a positive live flag check only enables the
  // corresponding mode. It does not certify every release-specific option.
  if (capability.approval === 'ask') {
    const text = ['ask'];
    if (nativeApproval === true && ['claude','antigravity','gemini'].includes(harness)) text.push(harness+'-full-access');
    return {modes:{text,...(capability.media && {media:text})},interactiveRequests:true};
  }
  let channels = modes[harness];
  if (harness === 'gemini' && !capability.geminiPlan) channels = {text:geminiBasic,media:geminiBasic};
  if (harness === 'qwen') channels = capability.qwenV1 ? {text:qwenPreview,...(capability.media && {media:qwenPreview})} : qwenLegacy;
  if (nativeApproval === false) channels = Object.fromEntries(Object.entries(channels)
    .map(([key,options]) => [key,options.filter(mode => !isElevatedMode(mode))]));
  return {modes:channels,interactiveRequests:true};
}

function supportedModes(channels,temporary,media) {
  return channels?.[temporary ? 'temporary' : media ? 'media' : 'text'] || [];
}

function supportsMode(harness,channels,temporary,media,mode) {
  const available = supportedModes(channels,temporary,media);
  // Old desktop preferences still run with the original constrained policy.
  return available.includes(mode) || (harness === 'qwen' && mode === 'default' && available.includes('qwen-full-access')) ||
    (harness === 'codex' && mode === 'never' && available.includes('ask'));
}

function canPromptAcp(paths,mode) {
  return Boolean(paths.interactiveApprovals && !paths.ephemeral && !paths.qwenSubscription &&
    mode !== 'default' && mode !== 'plan');
}

module.exports = {verifiedVersions,approvalFor,modes,supportedModes,supportsMode,canPromptAcp,isElevatedMode};

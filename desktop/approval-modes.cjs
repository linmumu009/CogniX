'use strict';

const {cliCapabilities} = require('../build/shared/model-capabilities.js');
const verifiedVersions = {deepseek:'0.2.3-alpha.3',claude:'2.1.345',codex:'0.117.0',gemini:'0.71.1',qwen:'0.28.6',stepcode:'0.1.8',zcode:'0.18.0',antigravity:'1.5.28'};

const codexModes = ['ask','guardian','codex-full-access','codex-custom'];
const qwenLegacy = {text:['ask','default','auto-edit','auto','plan'],media:['ask','default','auto-edit','auto','plan'],temporary:['plan']};
const qwenPreview = ['ask','auto-edit','auto','qwen-full-access','plan'];
const qwenModes = [...qwenPreview,'default'];
const geminiBasic = ['ask','default','auto_edit'];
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
  claude:{text:['ask','auto-edit','plan'],media:['ask','auto-edit','plan']},
  zcode:{text:['ask','auto-edit','plan']},
  antigravity:{text:['ask','auto-edit','auto','plan'],media:['ask','auto-edit','auto','plan']},
  stepcode:{text:['confirm','step-auto'],media:['confirm','step-auto'],temporary:['confirm']},
};

function approvalFor(harness,version) {
  const capability = cliCapabilities(harness,version);
  if (capability.approval === 'cli') return undefined;
  if (capability.approval === 'ask') return {modes:{text:['ask'],...(capability.media && {media:['ask']})},interactiveRequests:true};
  if (harness === 'gemini' && !capability.geminiPlan)
    return {modes:{text:geminiBasic,media:geminiBasic},interactiveRequests:true};
  if (capability.qwenV1) return {modes:{text:qwenPreview,...(capability.media && {media:qwenPreview})},interactiveRequests:true};
  return {modes:harness === 'qwen' ? qwenLegacy : modes[harness],interactiveRequests:true};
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

module.exports = {verifiedVersions,approvalFor,modes,supportedModes,supportsMode,canPromptAcp};

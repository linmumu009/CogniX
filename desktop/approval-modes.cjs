'use strict';

const {version:qwenPreviewVersion} = require('./qwen-preview-release.json');
const verifiedVersions = {codex:'0.117.0',gemini:'0.71.1',qwen:'0.28.6',stepcode:'0.1.8',zcode:'0.18.0',antigravity:'1.5.28'};

const codexModes = ['ask','guardian','codex-full-access','codex-custom'];
const qwenLegacy = {text:['ask','default','auto-edit','auto','plan'],media:['ask','default','auto-edit','auto','plan'],temporary:['plan']};
const qwenPreview = {text:['ask','auto-edit','auto','qwen-full-access','plan']};
const modes = {
  codex:{text:codexModes,media:codexModes},
  // Gemini silently falls back to default in headless mode when plan is
  // disabled by the CLI's effective settings. Its ACP list is session-specific.
  gemini:{text:['ask','default','auto_edit'],media:['ask','default','auto_edit']},
  // Static validation accepts the union. The version check below restricts each launch.
  qwen:{...qwenLegacy,text:[...qwenPreview.text,'default']},
  zcode:{text:['ask','auto-edit','plan']},
  antigravity:{text:['ask','auto-edit','auto','plan'],media:['ask','auto-edit','auto','plan']},
  stepcode:{text:['confirm','step-auto'],media:['confirm','step-auto'],temporary:['confirm']},
};

function approvalFor(harness,version) {
  if (harness==='qwen' && version===qwenPreviewVersion) return {modes:qwenPreview,interactiveRequests:true};
  if (!version || (version !== verifiedVersions[harness] && !(harness === 'codex' && version === '0.173.0')))
    return undefined;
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

module.exports = {verifiedVersions,approvalFor,modes,supportedModes,supportsMode};

'use strict';

const verifiedVersions = {codex:'0.117.0',gemini:'0.71.1',qwen:'0.28.6',stepcode:'0.1.8'};

function approvalVersionVerified(harness,version) {
  return Boolean(version) && (version === verifiedVersions[harness] || (harness==='codex' && version==='0.173.0'));
}
const modes = {
  codex:{text:['ask','guardian','never'],media:['ask','guardian','never']},
  // Gemini silently falls back to default in headless mode when plan is
  // disabled by the CLI's effective settings. Its ACP list is session-specific.
  gemini:{text:['default','auto_edit'],media:['default','auto_edit']},
  qwen:{text:['default','auto-edit','auto','plan'],media:['default','auto-edit','auto','plan'],temporary:['plan']},
  stepcode:{text:['confirm','step-auto'],media:['confirm','step-auto'],temporary:['confirm']},
};

function channel(temporary,media) {
  return temporary ? 'temporary' : media ? 'media' : 'text';
}

function supportedModes(harness,temporary,media) {
  return modes[harness]?.[channel(temporary,media)] || [];
}

module.exports = {verifiedVersions,approvalVersionVerified,modes,supportedModes};

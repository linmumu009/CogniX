'use strict';

const verifiedVersions = {codex:'0.117.0',gemini:'0.71.1',qwen:'0.28.6',stepcode:'0.1.8'};

const modes = {
  codex:{text:['ask','guardian','never'],media:['ask','guardian','never']},
  // Gemini silently falls back to default in headless mode when plan is
  // disabled by the CLI's effective settings. Its ACP list is session-specific.
  gemini:{text:['default','auto_edit'],media:['default','auto_edit']},
  qwen:{text:['default','auto-edit','auto','plan'],media:['default','auto-edit','auto','plan'],temporary:['plan']},
  stepcode:{text:['confirm','step-auto'],media:['confirm','step-auto'],temporary:['confirm']},
};

function approvalFor(harness,version) {
  if (!version || (version !== verifiedVersions[harness] && !(harness === 'codex' && version === '0.173.0')))
    return undefined;
  return {modes:modes[harness],interactiveRequests:harness === 'codex' || harness === 'stepcode'};
}

function supportedModes(channels,temporary,media) {
  return channels?.[temporary ? 'temporary' : media ? 'media' : 'text'] || [];
}

module.exports = {verifiedVersions,approvalFor,modes,supportedModes};

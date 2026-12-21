'use strict';

const {launchAcpMediaTurn} = require('./acp-media-turn.cjs');
const {canPromptAcp} = require('./approval-modes.cjs');

// The Gemini 0.71.1 resolver discards standalone image blocks in a prompt
// containing embedded resources. Use embedded bytes for every attachment in
// a mixed turn. These URIs label content; the CLI never opens a local path.
function promptBlocks(prompt, attachments) {
  if (!attachments.length && /^(?:[!$]|\/[\w:-]+(?:\s|$))/.test(prompt.trimStart()))
    throw new Error('交互批准通道不执行 Gemini 快捷命令。请改用普通文字提问。');
  const useResources = attachments.some(file => file.mime === 'application/pdf');
  const blocks = attachments.map((file, index) => {
    if (!useResources) return {type:'image', mimeType:file.mime, data:file.data};
    return {type:'resource', resource:{
      uri:'cognix-attachment://local/' + (index + 1) + '/' + encodeURIComponent(file.name),
      mimeType:file.mime, blob:file.data,
    }};
  });
  // A leading binary block also keeps slash- or dollar-prefixed questions
  // literal instead of dispatching them as Gemini shell or slash commands.
  return [...blocks, {type:'text', text:prompt}];
}

function launchGeminiTurn(paths, request, cwd, emit, attachments, killTree) {
  return launchAcpMediaTurn(paths, request, cwd, emit, attachments, killTree, {
    command:'gemini-acp', label:'Gemini CLI', agentName:'gemini-cli', promptBlocks,
    desktopApprovals:canPromptAcp(paths,request.approvalMode),
    approvalMode:mode => ({auto_edit:'autoEdit',ask:'default','gemini-full-access':'yolo'}[mode] || mode),
    errorMessage:detail => /untrusted folder/i.test(detail) ?
      'Gemini CLI 不信任此目录，拒绝了所选权限。请使用请求批准或在官方 CLI 中检查目录信任设置。' : undefined,
    validateSession(result,request) {
      const current = result?.models?.currentModelId;
      if (request.model && current && current !== request.model)
        throw new Error('Gemini 会话使用的模型与所选模型不符，请新建对话或重新选择模型。');
    },
  });
}

module.exports = {launchGeminiTurn};

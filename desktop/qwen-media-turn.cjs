'use strict';

const {launchAcpMediaTurn} = require('./acp-media-turn.cjs');
const {canPromptAcp} = require('./approval-modes.cjs');
const notifications = new Set(['qwen/notify/session/goal-changed','qwen/notify/session/last-user-prompt']);

function validateCapabilities(caps, attachments) {
  const images = attachments.filter(file => file.mime.startsWith('image/'));
  const limits = caps._meta?.imageCapability;
  if (Number.isSafeInteger(limits?.maxImagesPerTurn) && images.length > limits.maxImagesPerTurn) {
    throw new Error('当前 Qwen Code 每轮最多接收 '+limits.maxImagesPerTurn+' 张图片。');
  }
  if (Number.isSafeInteger(limits?.maxBytes) &&
      images.some(file => Buffer.byteLength(file.data,'base64') > limits.maxBytes)) {
    throw new Error('图片超过当前 Qwen Code 声明的大小限制。');
  }
}

function validateSession(result,request,attachments,paths) {
  // The handshake describes the CLI. Only the active model entry describes
  // the modalities used by its wire converter; unsupported blobs become text.
  const models = result?.models;
  const selected = models?.availableModels?.find(model => model.modelId === models.currentModelId);
  const info = selected?._meta;
  if (!info || (request.model && request.model !== info.baseModelId && request.model !== selected.modelId)) {
    throw new Error('Qwen Code 未确认所选模型的原生输入能力，材料尚未发送。');
  }
  const route = {openai:'openai-chat', 'openai-responses':'openai-responses',
    anthropic:'anthropic-messages', gemini:'gemini'}[info.authType];
  if (paths.providerProtocol && route !== paths.providerProtocol) {
    throw new Error('Qwen Code 返回的模型连接与所选供应商协议不一致，材料尚未发送。');
  }
  if (attachments.some(file => file.mime.startsWith('image/')) && info.modalities?.image !== true) {
    throw new Error('当前 Qwen Code 模型未声明原图输入能力。请切换到支持图片的模型。');
  }
  if (attachments.some(file => file.mime === 'application/pdf')) {
    // 0.28.6 preserves the PDF on these wires. Its Responses converter emits
    // an unsupported-media placeholder even when the model advertises PDF.
    const supported = route === 'anthropic-messages' || route === 'gemini' ||
      (route === 'openai-chat' && paths.providerProtocol === 'openai-chat');
    if (!supported || info.modalities?.pdf !== true) {
      throw new Error('此 Qwen 模型或连接未确认可接收原始 PDF。请使用提取文字，或选择支持 PDF 的 Anthropic、Gemini 或明确的 OpenAI Chat 连接。');
    }
  }
}

function promptBlocks(prompt, attachments) {
  // Qwen processes slash commands separately, before it delivers the media.
  if (/^\/[\w:-]+(?:\s|$)/.test(prompt.trimStart())) {
    throw new Error('请切换到 CLI 默认后单独发送 Qwen 斜杠命令，或改用普通文字提问。');
  }
  // The CLI scans each text block for @absolute-image-path and extension
  // mentions. Splitting immediately after @ keeps literal text while allowing
  // only the attachments explicitly selected in the desktop composition.
  const blocks = prompt.split(/(?<=@)/u).map(text => ({type:'text',text}));
  // The ACP resolver appends embedded resources after standalone images.
  // One representation for a mixed turn keeps the user's source order.
  const mixed = attachments.some(file => file.mime === 'application/pdf');
  for (const [index, file] of attachments.entries()) {
    if (!mixed && file.mime.startsWith('image/')) {
      blocks.push({type:'image',mimeType:file.mime,data:file.data});
    } else if (file.mime === 'application/pdf' || file.mime.startsWith('image/')) {
      blocks.push({type:'resource',resource:{
        uri:'cognix-attachment://local/'+(index+1)+'/'+encodeURIComponent(file.name),
        mimeType:file.mime,blob:file.data,
      }});
    } else throw new Error('Qwen 原生附件仅支持图片或 PDF。');
  }
  return blocks;
}

function launchQwenMediaTurn(paths,request,cwd,emit,attachments,killTree) {
  return launchAcpMediaTurn(paths,request,cwd,emit,attachments,killTree,{
    label:'Qwen Code',agentName:'qwen-code',command:'qwen-acp',useProviderProtocol:true,
    desktopApprovals:canPromptAcp(paths,request.approvalMode),
    approvalMode:mode => mode === 'ask' ? 'default' : mode,
    validateCapabilities,validateSession,promptBlocks,notifications,
  });
}

module.exports = {launchQwenMediaTurn};

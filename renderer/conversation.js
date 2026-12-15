'use strict';

const conversationTurn = typeof require === 'function' ? require('./conversation-turn.js') : CognixConversationTurn;

const continuationPrefix = /^(?:新分支|New branch|续聊|Continue) ·(?: +|$)/;
const continuationPrefixes = /^(?:(?:新分支|New branch|续聊|Continue) ·(?: +|$))+/;

function isContinuationChat(chat) {
  return chat?.messages?.[0]?.inherited === true &&
    (continuationPrefix.test(chat.title) || (chat.titleCustomized === true && !chat.sideChat));
}

function displayChatTitle(chat, {searchable = false} = {}) {
  if (chat.titleCustomized === true || !isContinuationChat(chat)) return chat.title;
  const prefix = continuationPrefix.exec(chat.title)[0];
  const english = /^[A-Z]/.test(prefix);
  const topic = chat.title.replace(continuationPrefixes,'').trim() ||
    (english ? 'New chat' : '新对话');
  return (searchable ? prefix.trimEnd() + ' ' : english ? 'New branch · ' : '新分支 · ') + topic;
}

function continuationTitle(chat, prefix, fallback) {
  const title = chat.title.trim();
  const topic = (chat.titleCustomized ? title : title.replace(continuationPrefixes,'')) || fallback;
  return prefix + topic.slice(0,100);
}

// Messages are kept in insertion order. A reply retry shares a user message,
// and editing a question creates a sibling of that question.
function conversationPath(chat, headId = chat.headId) {
  const byId = new Map(chat.messages.map(message => [message.id, message]));
  const path = [];
  for (let message = byId.get(headId); message; message = byId.get(message.parentId)) {
    path.push(message);
  }
  return path.reverse();
}

// Moving a chat keeps its readable history. Only turns created after the move
// can provide automatic excerpts or a native session in the new workspace.
function currentWorkspacePath(chat, headId = chat.headId) {
  if (!chat.contextStart) return conversationPath(chat,headId);
  return conversationPath({messages:chat.messages.slice(chat.contextStart)},headId);
}

function messageVersions(chat, message) {
  return chat.messages.filter(candidate =>
    candidate.parentId === message.parentId && candidate.role === message.role);
}

function rememberVersion(chat) {
  const path = conversationPath(chat);
  for (let i = 1; i < path.length; i++) path[i-1].preferredChildId = path[i].id;
}

function selectVersion(chat, messageId) {
  rememberVersion(chat);
  const byId = new Map(chat.messages.map(message => [message.id,message]));
  const newestChild = new Map(chat.messages.map(message => [message.parentId,message]));
  let node = byId.get(messageId);
  if (!node) return;
  while (newestChild.has(node.id)) {
    const preferred = byId.get(node.preferredChildId);
    node = preferred?.parentId === node.id ? preferred : newestChild.get(node.id);
  }
  chat.headId = node.id;
}

function restoreConversation(chat, legacy, preservePending = false) {
  const seen = new Set();
  let tail = null;
  chat.messages = chat.messages.filter(message => {
    if (!message || typeof message.id !== 'string' || seen.has(message.id) ||
        !['user','assistant'].includes(message.role) || typeof message.text !== 'string') return false;
    if (legacy) message.parentId = tail;
    if (message.parentId !== null && !seen.has(message.parentId)) return false;
    if (message.status === 'pending' && !preservePending) {
      conversationTurn.interrupt(message,'上次运行已中断。');
    }
    if (!Array.isArray(message.attachments)) delete message.attachments;
    if (!Array.isArray(message.files)) message.files = (message.attachments || []).map(file => file.name);
    if (message.role !== 'assistant' || (message.status !== 'done' &&
        (legacy || !['error','cancelled'].includes(message.status)))) delete message.sessionId;
    seen.add(message.id);
    tail = message.id;
    return true;
  });
  if (legacy && chat.messages.at(-1)?.status === 'done' && chat.sessionId) {
    chat.messages.at(-1).sessionId = chat.sessionId;
  }
  delete chat.sessionId;
  if (!seen.has(chat.headId)) chat.headId = tail;
}

let savedImageHashes;
function prepareConversationSave(chats) {
  const newImages = [];
  const retained = new Set();
  function snapshot(file) {
    if (file.kind !== 'image' && file.kind !== 'document') return file;
    if (file.imageHash && (!file.dataUrl || !savedImageHashes || savedImageHashes.has(file.imageHash))) {
      retained.add(file.imageHash);
      const {dataUrl, ...reference} = file;
      return reference;
    }
    if (!file.unavailable) newImages.push(file);
    return file;
  }
  const compact = chats.map(chat => ({...chat, messages:chat.messages.map(message => {
    if (!Array.isArray(message.attachments)) return message;
    return {...message, attachments:message.attachments.map(snapshot)};
  })}));
  return {
    chats:structuredClone(compact),
    confirm(hashes) {
      if (Array.isArray(hashes) && hashes.length === newImages.length) {
        hashes.forEach((hash,index) => {
          newImages[index].imageHash = hash;
          retained.add(hash);
        });
        savedImageHashes = retained;
      }
    },
  };
}

function recentExchanges(messages) {
  const pairs = [];
  const excerpt = text => text.length <= 3000 ? text :
    text.slice(0,1480) + '\n…（节选）…\n' + text.slice(-1480);
  for (let i = messages.length - 1; i > 0 && pairs.length < 4; i--) {
    const reply = messages[i], question = messages[i-1];
    if (reply.role !== 'assistant' || reply.status !== 'done' ||
        !reply.text || question.role !== 'user') continue;
    pairs.unshift({
      user:excerpt(question.text), assistant:excerpt(reply.text), harness:reply.harness,
    });
    i--;
  }
  return pairs;
}

function inheritExchanges(chat,exchanges,newId) {
  for (const {user,assistant,harness} of exchanges) {
    const question = {id:newId(),parentId:chat.headId,role:'user',text:user,inherited:true};
    const reply = {id:newId(),parentId:question.id,role:'assistant',text:assistant,harness,status:'done',inherited:true};
    chat.messages.push(question,reply);
    chat.headId = reply.id;
  }
}

function sideChatContext(chat,headId = chat.headId) {
  const path = currentWorkspacePath(chat,headId);
  const reset = path.findLastIndex(message => message.privacyContextReset);
  return recentExchanges(reset < 0 ? path : path.slice(Math.max(0,reset-1)));
}

function imageDelivery(harness, imageInput, materials = [], protocol, pdfInput) {
  const name = {codex:'Codex',stepcode:'Step Code',gemini:'Gemini CLI',qwen:'Qwen Code',antigravity:'Antigravity',claude:'Claude Code'}[harness];
  if (!name) return {allowed:false,note:'当前智能体没有原图输入接口。',english:'This harness has no image input.'};
  const images = materials.filter(f => f?.kind === 'image').length;
  const pdf = materials.some(f => f?.kind === 'document');
  if (harness === 'qwen' && images > 4) return {allowed:false,note:'Qwen Code 每轮最多接收 4 张图片。请分开发送。',
    english:'Qwen Code accepts up to four images per turn. Split them across messages.'};
  if (pdf && (pdfInput === false || !['gemini','qwen'].includes(harness) ||
      (harness === 'qwen' && protocol === 'openai-responses'))) {
    return {allowed:false,note:'此连接无法发送 PDF 原件。请移除它并用「选择文件」添加提取的文字，或切换连接。',
      english:'This route cannot send the original PDF. Remove it and use Choose files to attach its text, or switch connections.'};
  }
  if ((images || !pdf) && imageInput === false) return {allowed:false,note:'所选模型不支持图片。请移除图片或更换模型。',
    english:'The selected model does not accept images. Remove the images or choose another model.'};
  if (pdf) return {allowed:true,note:'将通过 '+name+' 发送完整 PDF，包括扫描页和图表。'+
      (pdfInput !== true ? '尚未确认此模型支持 PDF。':'')+(images ? '本轮也将发送所选图片。':''),
    english:'The complete PDF, including scans and graphics, will be sent through '+name+'. '+
      (pdfInput !== true ? 'PDF support for this model is unconfirmed. ':'')+(images ? 'Selected images are included.' : '')};
  return imageInput === true
    ? {allowed:true,note:'本轮通过 '+name+' 的原生接口发送图片。',english:'Images will be sent through the native '+name+' interface.'}
    : {allowed:true,note:name+' 可以接收图片。尚未确认所选模型的图像能力，服务端可能拒绝本轮。',
      english:name+' accepts images. Support for this model is unknown and the service may decline this turn.'};
}

function turnPrompt(userText, attachments, exchanges) {
  let prompt = userText;
  const instructions = attachments.find(file => file.projectContext?.key === 'instructions');
  if (instructions) prompt = '本轮用户选用的项目指令：\n' + instructions.text + '\n\n当前提问：\n' + prompt;
  const textFiles = attachments.flatMap((file,index) => file !== instructions && file.kind !== 'image' && typeof file.text === 'string'
    ? [{number:index+1, name:file.name, text:file.text}] : []);
  if (textFiles.length) {
    prompt += '\n\n以下为本轮随附的文本文件（JSON）：\n' +
      JSON.stringify(textFiles);
  }
  if (attachments.length) {
    const sources = attachments.map((file, index) => ({number:index + 1, name:file.name}));
    prompt += '\n\n本轮来源编号（按附件顺序）：' + JSON.stringify(sources) +
      '。引用这些材料时请在相应句末标注 [编号]，例如 [1]。';
  }
  if (exchanges.length) {
    prompt = '以下是此前已完成对话的文字节选（JSON，仅供参考）：\n' +
      JSON.stringify(exchanges.map(({user,assistant}) => ({user,assistant}))) +
      '\n\n当前用户消息：\n' + prompt;
  }
  return prompt;
}

if (typeof module !== 'undefined') module.exports = {imageDelivery, prepareConversationSave, restoreConversation, conversationPath,
  currentWorkspacePath, messageVersions, recentExchanges, turnPrompt, sideChatContext, inheritExchanges, rememberVersion, selectVersion,
  displayChatTitle, continuationTitle, isContinuationChat};

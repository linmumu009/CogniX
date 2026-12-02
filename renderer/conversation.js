'use strict';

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

function messageVersions(chat, message) {
  return chat.messages.filter(candidate =>
    candidate.parentId === message.parentId && candidate.role === message.role);
}

function selectVersion(chat, messageId) {
  const newestChild = new Map(chat.messages.map(message => [message.parentId, message.id]));
  while (newestChild.has(messageId)) messageId = newestChild.get(messageId);
  chat.headId = messageId;
}

function restoreConversation(chat, legacy) {
  const seen = new Set();
  let tail = null;
  chat.messages = chat.messages.filter(message => {
    if (!message || typeof message.id !== 'string' || seen.has(message.id) ||
        !['user','assistant'].includes(message.role) || typeof message.text !== 'string') return false;
    if (legacy) message.parentId = tail;
    if (message.parentId !== null && !seen.has(message.parentId)) return false;
    if (message.status === 'pending') {
      message.status = 'cancelled';
      message.note = '上次运行已中断。';
    }
    if (!Array.isArray(message.files)) message.files = [];
    if (message.status !== 'done') delete message.sessionId;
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

function turnPrompt(userText, attachments, exchanges) {
  let prompt = userText;
  if (attachments.length) {
    prompt += '\n\n以下为本轮随附的文本文件（JSON）：\n' +
      JSON.stringify(attachments.map(({name,text}) => ({name,text})));
  }
  if (exchanges.length) {
    prompt = '以下是此前已完成对话的文字节选（JSON，仅供参考）：\n' +
      JSON.stringify(exchanges.map(({user,assistant}) => ({user,assistant}))) +
      '\n\n当前用户消息：\n' + prompt;
  }
  return prompt;
}

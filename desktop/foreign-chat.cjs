'use strict';

const {createHash} = require('node:crypto');

const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const digest = input => createHash('sha256').update(input).digest('hex');
const invalid = detail => {throw new Error('第三方聊天导入失败：'+detail);};
const supported = new Set(['user','assistant']);

// Preserve only content that can be represented faithfully as plain text.
// Never resolve attachment URLs, local paths, tool calls or credentials.
function textOf(message,chatgpt) {
  if (!isObject(message)) invalid('消息格式无效。');
  const role = chatgpt ? message.author?.role : message.role;
  if (message.attachments?.length || message.files?.length || message.metadata?.attachments?.length ||
      message.tool_calls?.length || message.function_call || message.tool_call_id ||
      (message.recipient && message.recipient !== 'all')) invalid('含有附件或工具调用，本入口仅支持纯文本聊天。');
  let text;
  const content = message.content;
  if (chatgpt && content?.content_type === 'text' && Array.isArray(content.parts) && content.parts.every(x => typeof x === 'string')) {
    text = content.parts.join('\n');
  } else if (!chatgpt && typeof content === 'string') text = content;
  else if (!chatgpt && Array.isArray(content) && content.every(x => x?.type === 'text' && typeof x.text === 'string')) {
    text = content.map(x => x.text).join('\n');
  } else invalid('含有图片、缺失的附件或不支持的消息内容，本入口仅支持纯文本。');
  // The ordinary ChatGPT export may start with an empty system placeholder.
  if (chatgpt && role === 'system' && !text.trim()) return null;
  if (!supported.has(role) || message.metadata?.is_visually_hidden_from_conversation) invalid('含有无法显示的角色或隐藏消息，仅支持用户和助手的可见文字。');
  if (!text.length || text.includes('\0')) invalid('消息缺少有效文字。');
  return {role,text};
}

function mappedConversation(chat) {
  const nodes = new Map(Object.entries(chat.mapping));
  const children = new Map(), roots = [];
  for (const [key,node] of nodes) {
    if (!key || !isObject(node) || (node.id != null && node.id !== key)) invalid('ChatGPT 节点标识无效。');
    if (node.parent == null) roots.push(key);
    else {
      if (!nodes.has(node.parent)) invalid('ChatGPT 分支缺少父节点。');
      if (!children.has(node.parent)) children.set(node.parent,[]);
      children.get(node.parent).push(key);
    }
  }
  if (roots.length !== 1) invalid('ChatGPT 分支缺少唯一根节点。');
  for (const [key,node] of nodes) {
    if (node.children == null) continue;
    if (!Array.isArray(node.children) || new Set(node.children).size !== node.children.length ||
        node.children.length !== (children.get(key)?.length || 0) ||
        node.children.some(id => !nodes.has(id) || nodes.get(id).parent !== key)) invalid('ChatGPT 分支的子节点不完整。');
    children.set(key,node.children);
  }
  const messages = [], nearestMessage = new Map(), queue = roots.slice();
  for (let n=0;n<queue.length;n++) {
    const key = queue[n], node = nodes.get(key);
    const parent = nearestMessage.get(node.parent) ?? null;
    const message = node.message == null ? null : textOf(node.message,true);
    if (message) messages.push({...message,id:key,parentId:parent});
    nearestMessage.set(key,message ? key : parent);
    for (const child of children.get(key) || []) queue.push(child);
  }
  if (nearestMessage.size !== nodes.size) invalid('ChatGPT 分支含有循环或孤立节点。');
  if (chat.current_node != null && !nearestMessage.has(chat.current_node)) invalid('ChatGPT 当前分支节点已缺失。');
  return {messages,headId:chat.current_node == null ? messages.at(-1)?.id : nearestMessage.get(chat.current_node)};
}

function decodeOne(chat) {
  let messages,headId;
  if (isObject(chat.mapping)) ({messages,headId} = mappedConversation(chat));
  else {
    if (!Array.isArray(chat.messages)) invalid('缺少消息数组。');
    messages = chat.messages.map((item,n) => ({...textOf(item,false),id:String(n),parentId:n ? String(n-1) : null}));
    headId = messages.at(-1)?.id;
  }
  if (!messages.length || headId == null) invalid('没有可还原的文本消息。');
  const title = typeof chat.title === 'string' && chat.title.trim() ? chat.title : messages[0].text.slice(0,80);
  // Stable origins make the existing import conflict choices work on retry.
  const sourceId = chat.conversation_id || chat.id;
  const sourceKey = typeof sourceId === 'string' && sourceId ? 'id:'+sourceId : 'text:'+JSON.stringify([title,messages]);
  const id = 'foreign-'+digest((chat.mapping ? 'chatgpt:' : 'messages:')+sourceKey);
  const ids = new Map(messages.map(m => [m.id,'m-'+digest(id+'\0'+m.id)]));
  const timestamp = chat.update_time ?? chat.create_time ?? chat.updated_at;
  const milliseconds = typeof timestamp === 'number' ? timestamp*(timestamp < 1e11 ? 1000 : 1) :
    typeof timestamp === 'string' ? Date.parse(timestamp) : 0;
  const updated = Math.floor(milliseconds);
  return {id,title,updated:Number.isSafeInteger(updated) && updated>=0 ? updated : 0,headId:ids.get(headId),messages:messages.map(m => ({
    id:ids.get(m.id),parentId:m.parentId == null ? null : ids.get(m.parentId),role:m.role,text:m.text,
    ...(m.role === 'assistant' ? {status:'done'} : {}),
  }))};
}

function decodeForeignChat(value) {
  if (value?.format || value?.version && Array.isArray(value?.chats)) return null;
  const source = Array.isArray(value?.conversations) ? value.conversations : value;
  let conversations;
  if (Array.isArray(source) && source.length) {
    if (Array.isArray(source[0])) conversations = source.map(messages => ({messages}));
    else if (isObject(source[0]) && 'role' in source[0]) conversations = [{messages:source}];
    else if (isObject(source[0]) && ('mapping' in source[0] || 'messages' in source[0])) conversations = source;
    else return null;
  } else if (isObject(source) && ('mapping' in source || 'messages' in source)) conversations = [source];
  else if (isObject(source) && 'role' in source) conversations = [{messages:[source]}];
  else return null;
  if (!conversations.every(isObject)) invalid('聊天列表含有无效条目。');
  return {version:2,chats:conversations.map(decodeOne)};
}

module.exports = {decodeForeignChat};

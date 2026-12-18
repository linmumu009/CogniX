'use strict';

const {randomUUID} = require('node:crypto');
const {listNativeFiles,readNativeFile} = require('./native-history-files.cjs');

const maxMessage = 65536, maxTranscript = 512 * 1024;
const hidden = '[已隐藏]';

// Never serialize an event or pass through its metadata. These patterns are
// additional protection for credentials pasted into otherwise visible text.
function scrub(text) {
  return text.replace(/-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/g,hidden)
    .replace(/\b(?:sk-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]{8,}|AKIA[A-Z0-9]{16}|eyJ[\w-]{5,}\.[\w-]+\.[\w-]+)\b/g,hidden)
    .replace(/\b(?:bearer|basic)\s+[^\s"',;]+/gi,hidden)
    .replace(/(?:\b(?:[\w-]{0,64}[_-])?(?:api[_-]?key|(?:client)?secret|(?:access|refresh|auth|id)?token|password|passwd|authorization|cookie)|密钥|密码)["']?\s*[:=：]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&]+)/gi,hidden)
    .replace(/\b([a-z]{1,16}:\/\/)[^/:\s]+:[^/\s]+@/gi,'$1'+hidden+'@');
}

function plain(content,parts=false) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(block=>typeof block?.text === 'string' && !block.thought &&
    (block.type === 'text' || (parts && !block.type && !block.functionResponse && !block.functionCall)))
    .map(block=>block.text).join('\n');
}

function originalPrompt(raw) {
  let text = raw.trim();
  if (text.startsWith('Use web search for this question.') || text.startsWith('Use web search to compare independent sources'))
    text = text.slice(text.indexOf('\n\n') >= 0 ? text.indexOf('\n\n')+2 : 0);
  for (const [prefix,delimiter] of [
    ['以下是此前已完成对话的文字节选（JSON，仅供参考）：\n','\n\n当前用户消息：\n'],
    ['本轮用户选用的项目指令：\n','\n\n当前提问：\n'],
  ]) {
    if (!text.startsWith(prefix)) continue;
    const index = text.lastIndexOf(delimiter);
    if (index < 0) return '';
    text = text.slice(index+delimiter.length);
  }
  return text.split(/\n\n(?:以下为本轮随附的文本文件（JSON）：|本轮来源编号（按附件顺序）：)/,1)[0].trim();
}

function visible(item,row) {
  if (!row || typeof row !== 'object' || row.isSidechain || row.isMeta || row.isCompactSummary ||
      row.isApiErrorMessage || row.parent_tool_use_id || row.sessionId && row.sessionId !== item.sessionId) return;
  const msg = row.message;
  let role, text;
  switch (item.format) {
    case 'codex':
      if (row.type !== 'event_msg' || typeof row.payload?.message !== 'string') return;
      if (row.payload.type === 'user_message') role = 'user';
      else if (row.payload.type === 'agent_message' && row.payload.phase !== 'commentary') role = 'assistant';
      text = row.payload.message;
      break;
    case 'stepcode':
      if (row.type !== 'message') return;
      role = msg?.role;
      text = plain(msg?.content);
      break;
    case 'claude':
    case 'qwen-preview':
      if (row.type !== msg?.role || row.sessionId !== item.sessionId || row.isSidechain !== false) return;
      role = row.type;
      if (role === 'user') {
        if (row.origin && row.origin.kind !== 'human' || row.toolUseResult ||
            Array.isArray(msg.content) && msg.content.some(block=>block?.type === 'tool_result')) return;
      }
      text = plain(msg.content);
      break;
    case 'qwen':
      if (row.sessionId !== item.sessionId) return;
      if (row.type === 'user' && msg?.role === 'user' && row.provenance === 'real_user') role = 'user';
      else if (row.type === 'assistant' && msg?.role === 'model' && row.provenance === 'assistant_output') role = 'assistant';
      text = plain(msg?.parts,true);
      break;
    case 'gemini':
      if (row.type === 'user') role = 'user';
      if (row.type === 'gemini') role = 'assistant';
      text = plain(row.content,true);
      break;
  }
  if (!['user','assistant'].includes(role) || !text) return;
  if (role === 'user') text = originalPrompt(text);
  text = text.trim();
  if (!text || /^<(?:system-reminder|session_context|environment_context|local-command-|command-name|task-notification|permissions instructions)/i.test(text)) return;
  return {role,text:scrub(text)};
}

function clip(text,length) {
  return text.length > length ? text.slice(0,length-1).replace(/[\uD800-\uDBFF]$/,'')+'…' : text;
}

function titleFromHeader(item,header) {
  for (const line of header.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { break; } // the last line can be partial
    const value = visible(item,row);
    if (value?.role === 'user') return clip(value.text.replace(/\s+/g,' '),100);
  }
  return '';
}

function parseTranscript(item,text) {
  // A transcript can contain sibling replies or discarded turns. Follow the
  // chosen leaf, keeping only the minimal links needed to cross tool records.
  const parents = new Map(), records = [];
  let leaf, activeLeaf, truncated = false, lines = 0;
  for (const [line] of text.matchAll(/[^\n]+/g)) {
    if (!line.trim()) continue;
    if (++lines > 100000) throw new Error('原生记录行数过多，请在原 CLI 中查看。');
    let row;
    try { row = JSON.parse(line); } catch { throw new Error('原生会话尚未写完或记录格式无效。'); }
    if (!row || row.isSidechain || row.sessionId && row.sessionId !== item.sessionId) continue;
    if (item.format === 'codex' && row.type === 'event_msg' && row.payload?.type === 'thread_rolled_back') {
      let turns = row.payload.num_turns;
      if (!Number.isSafeInteger(turns) || turns < 0) throw new Error('无法确认原生会话的回退位置。');
      while (turns && records.length) if (records.pop().message.role === 'user') --turns;
      continue;
    }
    if (item.format === 'qwen-preview' && row.type === 'active-leaf') activeLeaf = row.leafUuid;
    const step = item.format === 'stepcode';
    const id = step ? row.id : row.uuid, parent = step ? row.parentId : row.parentUuid;
    if (typeof id === 'string' && (typeof parent === 'string' || parent === null)) {
      parents.set(id,parent);
      leaf = id;
    }
    const message = visible(item,row);
    if (!message) continue;
    records.push({id,message});
  }
  const selected = new Set();
  for (let id=activeLeaf || leaf; id && parents.has(id); id=parents.get(id)) {
    if (selected.has(id)) throw new Error('原生会话的消息链无效。');
    selected.add(id);
  }
  const messages = [];
  let length = 0;
  for (const {id,message} of records) {
    if (parents.size && !selected.has(id)) continue;
    if (message.text.length > maxMessage) {
      message.text = clip(message.text,maxMessage);
      truncated = true;
    }
    messages.push(message);
    length += message.text.length;
    while (messages.length > 400 || length > maxTranscript) {
      truncated = true;
      length -= messages.shift().text.length;
    }
  }
  if (truncated) while (messages[0]?.role === 'assistant') messages.shift();
  if (!messages.length) throw new Error('未找到可导入的问答文字。');
  return {messages,truncated};
}

function createNativeHistory(getPaths) {
  // The untrusted UI can only present an opaque, short-lived selection. It can
  // never pass file paths, connection settings or native session IDs.
  const handles = new Map();
  return {
    async list() {
      const {files,truncated} = await listNativeFiles(getPaths(),{description:titleFromHeader});
      const items = files.slice(0,200).map(item=>{
        const id = randomUUID();
        handles.set(id,{item,expires:Date.now()+10*60*1000});
        const {harness,title,updated,size} = item;
        return {id,harness,title,updated,size};
      });
      while (handles.size > 800) handles.delete(handles.keys().next().value);
      return {items,truncated:truncated || files.length > items.length};
    },
    async read(id) {
      const record = handles.get(id), paths = getPaths();
      if (!record || record.expires < Date.now() ||
          ![paths.providerDirectory,paths.env?.COGNIX_HARNESS_PROFILE_DIR].includes(record.item.root))
        throw new Error('原生会话预览已失效，请刷新列表。');
      const {item} = record;
      const {messages,truncated} = parseTranscript(item,await readNativeFile(item));
      const title = clip(messages.find(m=>m.role === 'user')?.text.replace(/\s+/g,' ') || '',100);
      return {id,harness:item.harness,title,messages,truncated};
    },
  };
}

module.exports = {createNativeHistory,titleFromHeader};

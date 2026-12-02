'use strict';

const textBlocks = blocks => Array.isArray(blocks)
  ? blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('')
  : '';

function errorMessage(value, fallback) {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value?.message === 'string') return value.message;
  return fallback;
}

// Consume exactly one provider turn. Only normalized display events cross the renderer boundary.
function createDecoder(harness) {
  let receivedText = false;
  let lastSession;
  let messageHasDeltas = false;
  let providerError;
  let malformed = false;
  let ended = false;

  return function decode(frame) {
    if (ended) return [];
    if (frame?.type === 'done' || frame?.type === 'error') {
      ended = true;
      let problem = providerError;
      if (frame.type === 'error' && !problem) problem = frame.text || 'CLI 已异常退出。';
      if (!problem && malformed) problem = 'CLI 输出包含无效的 JSON 事件，请检查 CLI 版本。';
      if (!problem && !receivedText) problem = 'CLI 已退出，但未返回助手文本。请检查 CLI 版本和登录状态。';
      return problem ? [{ type: 'error', text: problem }] : [{ type: 'done' }];
    }
    if (frame?.type !== 'record') return [];
    let event;
    try { event = JSON.parse(frame.line); } catch { malformed = true; return []; }
    if (!event || typeof event !== 'object') { malformed = true; return []; }

    const output = [];
    function session(id) {
      if (typeof id === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(id) && id !== lastSession) {
        lastSession = id;
        output.push({ type: 'session', id });
      }
    }
    function append(text, paragraph = false) {
      if (typeof text !== 'string' || text === '') return;
      output.push({ type: 'text', text: receivedText && paragraph ? '\n\n' + text : text });
      receivedText = true;
    }
    function activity(name) {
      if (typeof name === 'string' && name) output.push({ type: 'activity', text: name.slice(0, 128) });
    }
    switch (harness) {
      case 'codex':
        if (event.type === 'thread.started') session(event.thread_id);
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') append(event.item.text, true);
        if (event.type === 'item.started' && ['command_execution','file_change','mcp_tool_call','web_search'].includes(event.item?.type)) {
          activity(event.item.tool || event.item.type);
        }
        if (event.type === 'error') activity(event.message);
        if (event.type === 'turn.failed') providerError = errorMessage(event.error, 'Codex 会话失败。');
        break;
      case 'gemini':
        if (event.type === 'init') session(event.session_id);
        if (event.type === 'message' && event.role === 'assistant') append(event.content);
        if (event.type === 'tool_use') activity(event.tool_name);
        if (event.type === 'error') {
          if (event.severity === 'warning') activity(event.message);
          else providerError = errorMessage(event.message, 'Gemini CLI 会话失败。');
        }
        if (event.type === 'result' && event.status === 'error') providerError = errorMessage(event.error, providerError || 'Gemini CLI 会话失败。');
        break;
      case 'qwen':
        session(event.session_id);
        if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
          append(textBlocks(event.message.content), true);
          for (const block of event.message.content) if (block?.type === 'tool_use') activity(block.name);
        }
        if (event.type === 'result') {
          if (event.is_error || (event.subtype && event.subtype !== 'success')) {
            providerError = errorMessage(event.error || event.result, 'Qwen Code 会话失败。');
          } else if (!receivedText) append(event.result);
        }
        break;
      case 'stepcode': {
        if (event.type === 'session') session(event.id);
        if (event.type === 'message_start') messageHasDeltas = false;
        const chunk = event.assistantMessageEvent;
        if (event.type === 'message_update' && chunk?.type === 'text_delta') {
          append(chunk.delta, !messageHasDeltas);
          messageHasDeltas = true;
        }
        if (event.type === 'message_end' && event.message?.role === 'assistant') {
          if (!messageHasDeltas) append(textBlocks(event.message.content), true);
          if (['error', 'aborted'].includes(event.message.stopReason)) {
            providerError = errorMessage(event.message.errorMessage, 'Step Code 会话失败。');
          } else { providerError = undefined; }
          messageHasDeltas = false;
        }
        if (event.type === 'tool_execution_start') activity(event.toolName);
        break;
      }
    }
    return output;
  };
}

module.exports = { createDecoder };

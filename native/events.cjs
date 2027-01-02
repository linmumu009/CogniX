'use strict';

const {normalizeUsage:normalize} = require('../renderer/conversation-turn.js');
const {execUsage,cumulativeUsage,stepUsageCollector,usageCollector,qwenResponseUsage} = require('./turn-usage.cjs');

const textBlocks = blocks => Array.isArray(blocks)
  ? blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('')
  : '';

function stepQuestion(args) {
  const questions = Array.isArray(args?.questions) ? args.questions : [args];
  return questions.slice(0,12).map(q=>{
    if (typeof q?.question !== 'string') return '';
    const labels = Array.isArray(q.options) ? q.options.slice(0,30).map(o=>o?.label)
      .filter(label=>typeof label === 'string').map(label=>label.slice(0,400)) : [];
    return [q.question.slice(0,2000),labels.join(' / ')].filter(Boolean).join(' · ');
  }).filter(Boolean).join('\n').slice(0,2000);
}

function errorMessage(value, fallback) {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value?.message === 'string') return value.message;
  return fallback;
}

function sourceUrl(value) {
  try {
    if (typeof value !== 'string' || value.length > 4096) return;
    const url = new URL(value);
    if (['https:','http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Some providers use opaque source IDs rather than URLs. */ }
}

// Record the upstream's returned result URLs, never infer successful
// retrieval from the prompt or the final answer. The MCP server name is
// user-configurable, so retain it and the exact tool name for provenance.
function docsSearchRecord(item,status) {
  const search = item.tool === 'search_openai_docs';
  if (!search && item.tool !== 'fetch_openai_doc') return null;
  const args = item.arguments || {};
  const record = {type:'research',id:item.id,action:search ? 'search' : 'open',via:'mcp',
    server:String(item.server || '').slice(0,100),tool:item.tool,
    queries:search && typeof args.query === 'string' ? [args.query.slice(0,600)] : [],
    status:item.error || item.status === 'failed' ? 'error':status};
  if (!search) {
    const url = sourceUrl(args.url);
    if (url) record.url = url;
  } else if (record.status === 'done') {
    const sources = new Set();
    function collect(result) {
      if (!Array.isArray(result?.hits)) return;
      for (const hit of result.hits.slice(0,20)) {
        const url = sourceUrl(hit?.url);
        if (url && sources.size < 20) sources.add(url);
      }
    }
    collect(item.result?.structuredContent || item.result?.structured_content);
    for (const block of (Array.isArray(item.result?.content) ? item.result.content : []).slice(0,6)) {
      if (block?.type !== 'text' || typeof block.text !== 'string' || block.text.length > 512000) continue;
      try { collect(JSON.parse(block.text)); } catch { /* Plain-text tool diagnostics carry no result catalog. */ }
    }
    if (sources.size) record.sources = [...sources];
  }
  return record;
}

// Exec JSON and app-server name the same native item differently. Search
// queries and opened pages are evidence from the CLI, independent of links
// the model may later put in its answer.
function researchEvent(item, status) {
  if (typeof item?.id !== 'string' || !item.id || item.id.length > 200) return null;
  if (['mcpToolCall','mcp_tool_call'].includes(item.type)) return docsSearchRecord(item,status);
  if (!['webSearch','web_search'].includes(item.type)) return null;
  const native = item.action || {};
  const rawQueries = [item.query,native.query,...(Array.isArray(native.queries) ? native.queries.slice(0,12) : [])];
  const queries = [...new Set(rawQueries.filter(q => typeof q === 'string' && q.trim()).map(q => q.trim().slice(0,600)))];
  const kind = native.type;
  const action = ['openPage','open_page'].includes(kind) ? 'open' :
    ['findInPage','find_in_page','find'].includes(kind) ? 'find' :
    kind === 'search' || (!kind && queries.length) ? 'search' : 'unknown';
  const record = {type:'research',id:item.id,action,queries:action === 'search' ? queries : [],
    status:item.status === 'failed' ? 'error' : status};
  // Exec 0.117 collapses open/find to "other" and puts the address in
  // query. Keep the address without claiming which action took place.
  if (action !== 'search') {
    const url = sourceUrl(native.url || (kind === 'other' ? item.query : null));
    if (url) record.url = url;
    if (action === 'find' && typeof native.pattern === 'string') record.pattern = native.pattern.slice(0,600);
  }
  return record;
}

const eventTypes = {
  codex:new Set(['thread.started','turn.started','turn.completed','turn.failed','item.started','item.updated','item.completed','error']),
  gemini:new Set(['init','message','tool_use','tool_result','error','result']),
  qwen:new Set(['system','stream_event','assistant','user','result','control_request','control_response','keep_alive']),
  stepcode:new Set(['session','message_start','message_update','message_end','tool_execution_start','tool_execution_end']),
};

// Consume exactly one provider turn. Only normalized display events cross the renderer boundary.
function createDecoder(harness,{goalCommand = false,onUnknown,resumed = false,previousUsage} = {}) {
  let receivedText = false;
  let lastSession;
  let messageHasDeltas = false;
  let providerError;
  let malformed = false;
  let ended = false;
  let lastGoalSummary;
  let reportedUsage;
  const stepUsage = harness === 'stepcode' ? stepUsageCollector() : undefined;
  const qwenUsage = harness === 'qwen' ? usageCollector() : undefined;
  const pendingWrites = new Map();
  const toolNames = new Map();

  return function decode(frame) {
    if (ended) return [];
    if (frame?.type === 'done' || frame?.type === 'error') {
      ended = true;
      let problem = providerError;
      if (frame.type === 'error' && !problem) problem = frame.text || 'CLI 已异常退出。';
      if (!problem && malformed) problem = 'CLI 输出包含无效的 JSON 事件，请检查 CLI 版本。';
      if (problem) return [{type:'error',text:problem,...(malformed && !providerError && frame.type!=='error' && {reason:'invalidProtocolMessage'})}];
      const usage = harness === 'codex' ? cumulativeUsage(reportedUsage,resumed,previousUsage) :
        qwenUsage ? normalize({turn:qwenUsage.total(),session:reportedUsage}) : stepUsage?.finish() || normalize({turn:reportedUsage});
      const done = {type:'done',...(usage && {usage})};
      if (!receivedText && goalCommand && lastGoalSummary) {
        return [{type:'text',text:lastGoalSummary},done];
      }
      return [{...done,...(!receivedText && {emptyText:true})}];
    }
    if (frame?.type !== 'record') {onUnknown?.(frame?.type,'bridge frame');return [];}
    let event;
    try { event = JSON.parse(frame.line); } catch { malformed = true; return []; }
    if (!event || typeof event !== 'object' || Array.isArray(event)) {malformed = true;return [];}
    if (!eventTypes[harness]?.has(event.type)) {onUnknown?.(event.type);return [];}
    const sample = execUsage(harness,event);
    if (sample && (sample.total ?? 0) >= (reportedUsage?.total ?? 0)) reportedUsage = sample;
    stepUsage?.record(event);
    if (qwenUsage) qwenResponseUsage(event,qwenUsage);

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
    function fileChange(path) {
      if (typeof path === 'string' && path.length > 0 && path.length <= 4096) output.push({type:'fileChange', path});
    }
    function step(id,kind,title,detail,status,extra) {
      if (typeof id !== 'string' || !id || id.length > 200) return;
      output.push({type:'step',id,kind,title:String(title || '').slice(0,200),detail:String(detail || '').slice(0,4000),status,...extra});
    }
    function startTool(id, name, args) {
      activity(name);
      if (typeof id !== 'string' || !id || id.length > 256) return;
      const detail = args?.command || args?.file_path || args?.path || args?.description || args?.query || '';
      const kind = /^(?:agent|task|spawn_agent)$/i.test(name) ? 'subtask' : /^(?:TodoWrite|write_todos|todo_write)$/i.test(name) ? 'plan' : 'tool';
      const preview = kind === 'plan' && Array.isArray(args?.todos) ? args.todos.slice(0,40).map(t => (t.status || '')+' '+(t.content || t.description || '')).join('\n') : detail;
      // Step can chain a command to a write without a separate shell event.
      // Record only that fact, never echo the following command or its input.
      const followup = harness === 'stepcode' && args?.then_run;
      const runsCommand = typeof followup === 'string' ? Boolean(followup.trim()) : Boolean(followup);
      step(id,kind,name,preview,'running',runsCommand ? {runsCommand:true} : undefined);
      if (toolNames.size >= 256) toolNames.delete(toolNames.keys().next().value);
      toolNames.set(id,{name,kind,detail:String(preview).slice(0,2000)});
      pendingWrites.delete(id);
      if (!['write_file','replace','edit_file','Write','Edit','write','edit'].includes(name)) return;
      const path = args?.file_path ?? args?.path;
      if (typeof path === 'string' && path.length <= 4096 && pendingWrites.size < 256) pendingWrites.set(id, path);
    }
    function finishTool(id, success, value) {
      const tool = toolNames.get(id);
      if (tool) {
        const summary = typeof value === 'string' ? value : textBlocks(Array.isArray(value) ? value : value?.content);
        step(id,tool.kind,tool.name,[tool.detail,summary].filter(Boolean).join('\n'),success ? 'done':'error');
        toolNames.delete(id);
      }
      if (success) fileChange(pendingWrites.get(id));
      pendingWrites.delete(id);
    }
    switch (harness) {
      case 'codex':
        if (event.type === 'thread.started') session(event.thread_id);
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') append(event.item.text, true);
        if (event.type === 'item.completed' && event.item?.type === 'file_change' &&
            event.item.status === 'completed' && Array.isArray(event.item.changes)) {
          for (const change of event.item.changes.slice(0,256)) {
            if (change?.kind === 'add' || change?.kind === 'update') fileChange(change.path);
          }
        }
        if (event.type === 'item.started' && ['command_execution','file_change','mcp_tool_call','web_search'].includes(event.item?.type)) {
          activity(event.item.tool || event.item.type);
        }
        if (['item.started','item.updated','item.completed'].includes(event.type) && event.item?.id) {
          const item = event.item;
          const done = event.type === 'item.completed';
          const research = researchEvent(item,done ? 'done' : 'running');
          if (research) output.push(research);
          const types = {command_execution:'执行命令',file_change:'文件修改',mcp_tool_call:item.tool,
            web_search:'搜索网页',todo_list:'执行计划',collab_tool_call:'子任务'};
          if (Object.hasOwn(types,item.type)) {
            const kind = item.type === 'todo_list' ? 'plan' : item.type === 'collab_tool_call' ? 'subtask' : 'tool';
            const detail = [item.command,item.aggregated_output,item.query,textBlocks(item.result?.content),
              ...(item.items || []).slice(0,40).map(s => (s.completed ? '已完成 ' : '待执行 ')+s.text),
              ...(item.changes || []).slice(0,30).map(c => c.kind+' '+c.path)].filter(Boolean).join('\n');
            step(item.id,kind,types[item.type],detail,item.status === 'failed' || item.exit_code ? 'error' : done ? 'done':'running');
          }
        }
        if (event.type === 'error') activity(event.message);
        if (event.type === 'turn.failed') providerError = errorMessage(event.error, 'Codex 会话失败。');
        break;
      case 'gemini':
        if (event.type === 'init') session(event.session_id);
        if (event.type === 'message' && event.role === 'assistant') append(event.content);
        if (event.type === 'tool_use') startTool(event.tool_id, event.tool_name, event.parameters);
        if (event.type === 'tool_result') finishTool(event.tool_id, event.status === 'success',event.output || event.error?.message);
        if (event.type === 'error') {
          if (event.severity === 'warning') activity(event.message);
          else providerError = errorMessage(event.message, 'Gemini CLI 会话失败。');
        }
        if (event.type === 'result' && event.status === 'error') providerError = errorMessage(event.error, providerError || 'Gemini CLI 会话失败。');
        break;
      case 'qwen':
        session(event.session_id);
        if (event.type === 'stream_event' && event.event?.type === 'goal_state') {
          const snapshot = event.event.goal_state;
          const goal = snapshot?.goal;
          if (snapshot?.v === 2 && (goal || goalCommand) && (goal === null || typeof goal?.objective === 'string')) {
            const labels = {active:'进行中',paused:'已暂停',complete:'已完成',blocked:'受阻',usage_limited:'已达用量限制'};
            const state = goal ? labels[goal.status] || goal.status : snapshot.clearedGoal ? '已清除' : '未设置';
            const title = 'Qwen 持续目标 · '+state;
            const details = [goal?.objective,goal?.lastReason,goal?.turnCount > 0 && '已运行 '+goal.turnCount+' 轮',
              goal?.tokensUsed > 0 && '已用 '+goal.tokensUsed+(goal.tokenBudget > 0 ? ' / '+goal.tokenBudget : '')+' token'];
            const detail = details.filter(entry => typeof entry === 'string' && entry.length).join('\n').slice(0,4000);
            lastGoalSummary = [title,detail].filter(Boolean).join('\n');
            step('qwen-goal','plan',title,detail,goal?.status === 'active' ? 'running':'done',{goalRecorded:Boolean(goal)});
          }
        }
        if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
          append(textBlocks(event.message.content), true);
          for (const block of event.message.content) {
            if (block?.type === 'tool_use') startTool(block.id, block.name, block.input);
          }
        }
        if (event.type === 'user' && Array.isArray(event.message?.content)) {
          for (const block of event.message.content) {
            if (block?.type === 'tool_result') finishTool(block.tool_use_id, !block.is_error,block.content);
          }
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
        if (event.type === 'tool_execution_start') startTool(event.toolCallId,event.toolName,
          event.toolName === 'clarify_user' ? {description:stepQuestion(event.args)} : event.args);
        if (event.type === 'tool_execution_end') {
          // Step RPC 0.2.0 reports this UI failure with isError:false.
          const unsupported = event.toolName === 'clarify_user' && event.result?.details?.cancelled === true &&
            textBlocks(event.result.content).includes('clarify_user requires an interactive UI');
          if (unsupported) activity('Step Code 当前通道无法显示内置选择题。请查看工具详情，在聊天中回答。');
          finishTool(event.toolCallId, event.isError === false && !unsupported,event.result);
        }
        break;
      }
    }
    return output;
  };
}

module.exports = {createDecoder,researchEvent};

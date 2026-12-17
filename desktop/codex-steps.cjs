'use strict';

const {createHash} = require('node:crypto');
const text = value => typeof value === 'string' ? value.slice(0,4000) : '';
const content = values => Array.isArray(values) ? values.filter(v => v?.type === 'text' || v?.type === 'inputText').map(v => text(v.text)).join('\n') : '';
function stepId(id) {
  return createHash('sha256').update(String(id)).digest('hex').slice(0,24);
}

const agentStates = new Map(Object.entries({
  pendingInit:'running',running:'running',completed:'done',errored:'error',interrupted:'cancelled',shutdown:'closed',
}));
function agentsFor(item) {
  const targets = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
  const reported = item.agentsStates || {};
  const ids = new Set([...targets.slice(0,128),...Object.keys(reported).slice(0,128)]);
  const agents = [];
  for (const id of ids) {
    if (typeof id !== 'string' || !id || id.length > 256) continue;
    const state = Object.hasOwn(reported,id) ? reported[id]?.status : undefined;
    // A lookup of an absent target is not evidence of a child agent.
    if (state === 'notFound') continue;
    const status = agentStates.get(state) ||
      (item.tool === 'spawnAgent' && item.status === 'completed' && targets.includes(id) ? 'running' : '');
    if (status) agents.push({id:stepId(id),status});
  }
  return agents;
}

function codexItem(item,completed) {
  if (!item?.id) return;
  let kind = 'tool',title,detail,agents;
  let status = completed ? 'done':'running';
  if (['failed','declined','errored'].includes(item.status) || item.exitCode != null && item.exitCode !== 0 || item.success === false) status = 'error';
  switch (item.type) {
    case 'contextCompaction': title = '压缩上下文'; break;
    case 'plan': kind = 'plan'; title = '计划'; detail = text(item.text); break;
    case 'commandExecution':
      title = '执行命令';
      detail = [text(item.command),text(item.cwd),text(item.aggregatedOutput),item.exitCode != null && '退出码 '+item.exitCode].filter(Boolean).join('\n');
      break;
    case 'fileChange': title = '文件修改'; detail = (item.changes || []).slice(0,30).map(c => c.kind?.type+' '+text(c.path)).join('\n'); break;
    case 'mcpToolCall': title = text(item.server)+' / '+text(item.tool); detail = text(item.error?.message) || content(item.result?.content); break;
    case 'dynamicToolCall': title = text(item.tool); detail = content(item.contentItems); break;
    case 'collabAgentToolCall':
      kind = 'subtask'; title = '子任务 · '+text(item.tool);
      detail = [text(item.prompt),...Object.entries(item.agentsStates || {}).slice(0,20).map(([agent,s]) =>
        text(agent)+' · '+text(s?.status)+(s?.message ? '\n'+text(s.message) : ''))].filter(Boolean).join('\n');
      agents = agentsFor(item);
      break;
    case 'webSearch': title = '搜索网页'; detail = text(item.query); break;
    case 'imageView': title = '查看图片'; detail = text(item.path); break;
    default: return;
  }
  return {type:'step',id:stepId(item.id),kind,title:text(title).slice(0,200),detail:text(detail),status,
    ...(agents?.length ? {agents} : {})};
}

function planStep(params) {
  if (!Array.isArray(params.plan)) return;
  const label = {pending:'待执行',inProgress:'进行中',completed:'已完成'};
  const entries = params.plan.slice(0,60);
  const detail = [text(params.explanation), ...entries.map(s => (label[s.status] || '')+'　'+text(s.step))].filter(Boolean).join('\n');
  return {type:'step',id:'turn-plan',kind:'plan',title:'执行计划',detail:text(detail),
    status:entries.length && entries.every(s => s.status === 'completed') ? 'done':'running'};
}

function trackSteps(emit) {
  const live = new Map();
  return (method,params) => {
    if (method === 'turn/plan/updated') {
      const plan = planStep(params); if (plan) emit(plan);
      return;
    }
    const item = params.item;
    if (method === 'item/started' || method === 'item/completed') {
      const completed = method === 'item/completed';
      const step = codexItem(item,completed);
      if (!step) return;
      const current = live.get(item.id);
      if (completed) {
        if (current?.output && !item.aggregatedOutput && !item.text) step.detail = text(step.detail+'\n'+current.output);
        live.delete(item.id);
      } else {
        if (live.size >= 128) live.delete(live.keys().next().value);
        live.set(item.id,{step,output:'',lastEmit:0});
      }
      emit(step);
      return;
    }
    if (!['item/commandExecution/outputDelta','item/fileChange/outputDelta','item/plan/delta'].includes(method) ||
        typeof params.delta !== 'string') return;
    const current = live.get(params.itemId);
    if (!current) return;
    current.output = (current.output+params.delta).slice(-3000);
    const now = Date.now();
    if (now-current.lastEmit >= 150) {
      current.lastEmit = now;
      emit({...current.step,detail:text(current.step.detail+'\n'+current.output)});
    }
  };
}

module.exports = {codexItem,planStep,trackSteps};

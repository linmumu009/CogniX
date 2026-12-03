'use strict';

const {randomUUID} = require('node:crypto');
const path = require('node:path');
const MAX_SCOPE = 8000;
const bounded = (value,max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const simpleId = value => bounded(value,180) && !['__proto__','prototype','constructor'].includes(value);

function permissionScope(profile) {
  if (!profile || !Object.keys(profile).every(k => ['fileSystem','network'].includes(k))) return null;
  const lines = [];
  if (profile.network != null) {
    if (typeof profile.network !== 'object' || !Object.keys(profile.network).every(k => k === 'enabled') ||
        typeof profile.network.enabled !== 'boolean') return null;
    if (profile.network.enabled) lines.push('网络访问');
  }
  if (profile.fileSystem != null) {
    const files = profile.fileSystem;
    if (typeof files !== 'object' || !Object.keys(files).every(k => ['read','write'].includes(k))) return null;
    for (const key of ['read','write']) {
      if (files[key] == null) continue;
      if (!Array.isArray(files[key]) || files[key].length > 64 ||
          !files[key].every(p => bounded(p,4096) && path.isAbsolute(p))) return null;
      for (const p of files[key]) lines.push((key === 'read' ? '读取 ' : '写入 ') + p);
    }
  }
  return lines.length ? lines.join('\n') : null;
}

function requestDetails(method,p,changedFiles) {
  const reason = typeof p.reason === 'string' ? p.reason : '';
  let title, scope, questions;
  if (method === 'item/commandExecution/requestApproval') {
    title = '允许执行这次命令？';
    if (!bounded(p.command,MAX_SCOPE) || p.additionalPermissions || p.skillMetadata) return null;
    if (p.availableDecisions && !p.availableDecisions.includes('accept')) return null;
    scope = ['命令　'+p.command,p.cwd && '目录　'+p.cwd,p.networkApprovalContext && '网络　'+JSON.stringify(p.networkApprovalContext)].filter(Boolean).join('\n');
  } else if (method === 'item/fileChange/requestApproval') {
    title = '允许这次文件修改？';
    if (p.grantRoot || !changedFiles?.length) return null;
    scope = changedFiles.map(c => c.kind?.type+' '+c.path+(c.kind?.move_path ? ' → '+c.kind.move_path : '')+'\n'+(c.diff || '')).join('\n');
  } else if (method === 'item/permissions/requestApproval') {
    title = '允许 Codex 在本轮使用这些权限？';
    scope = permissionScope(p.permissions);
    if (!scope) return null;
    scope += '\n仅本轮有效，停止运行即结束授权。';
  } else if (method === 'item/tool/requestUserInput') {
    if (!Array.isArray(p.questions) || !p.questions.length || p.questions.length > 12) return null;
    questions = [];
    for (const q of p.questions) {
      if (!simpleId(q?.id) || questions.some(item => item.id === q.id) || !bounded(q.question,2000) ||
          typeof q.header !== 'string' || q.header.length > 256) return null;
      const options = q.options || [];
      if (!Array.isArray(options) || options.length > 30 ||
          options.some(o => !bounded(o?.label,400) || typeof o.description !== 'string' || o.description.length > 800)) return null;
      questions.push({id:q.id,header:q.header,question:q.question,isSecret:q.isSecret === true,isOther:q.isOther === true,
        options:options.map(o => ({label:o.label,description:o.description}))});
    }
    title = 'Codex 需要你补充信息'; scope = '';
  } else return null;
  const detail = [scope,reason].filter(Boolean).join('\n');
  if (detail.length > MAX_SCOPE || (questions && JSON.stringify(questions).length > MAX_SCOPE)) return null;
  return {type:'request',requestId:randomUUID(),kind:questions ? 'question':'approval',title,detail,...(questions && {questions})};
}

function replyTo(method,accepted,params) {
  if (['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(method)) return {decision:accepted ? 'accept':'decline'};
  if (['execCommandApproval','applyPatchApproval'].includes(method)) return {decision:'denied'};
  if (method === 'item/permissions/requestApproval') return {permissions:accepted ? params.permissions : {},scope:'turn'};
  if (method === 'mcpServer/elicitation/request') return {action:'decline',content:null};
  if (method === 'item/tool/requestUserInput') return {answers:{}};
  return null;
}

function questionAnswers(questions, answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers) ||
      Object.keys(answers).length !== questions.length) throw new Error('请填写本轮所有问题。');
  const result = Object.create(null);
  for (const q of questions) {
    const answer = Object.hasOwn(answers,q.id) && answers[q.id];
    if (!bounded(answer,4000) || !answer.trim() ||
        (q.options.length && !q.isOther && !q.options.some(o => o.label === answer))) throw new Error('请填写有效的回答。');
    result[q.id] = {answers:[answer]};
  }
  return {answers:result};
}

// The server request ID, turn and exact grant remain in this process. The
// renderer can return only a decision against a random, single-use prompt.
function createInteractions({emit,send,privacy}) {
  const pending = new Map();
  const changes = new Map();
  function remove(key,outcome) {
    pending.delete(key);
    emit({type:'requestResolved',requestId:key,outcome});
  }
  return {
    remember(item) {
      if (item?.type !== 'fileChange' || !simpleId(item.id)) return;
      if (changes.size >= 32) changes.delete(changes.keys().next().value);
      if (Array.isArray(item.changes) && item.changes.length <= 64 && item.changes.every(c =>
        bounded(c?.path,4096) && typeof c.diff === 'string' && ['add','update','delete'].includes(c.kind?.type) &&
        (c.kind.move_path == null || bounded(c.kind.move_path,4096))) &&
        JSON.stringify(item.changes).length <= MAX_SCOPE) changes.set(item.id,item.changes);
      else changes.delete(item.id);
    },
    request(message,enabled) {
      const {method,id,params = {}} = message;
      const preview = enabled && pending.size < 24 && requestDetails(method,params,changes.get(params.itemId));
      const visible = preview && [preview.title,preview.detail,...(preview.questions || []).flatMap(q =>
        [q.header,q.question,...q.options.flatMap(o => [o.label,o.description])])];
      if (!preview || visible.some(value => privacy?.contains(value))) {
        const result = replyTo(method,false,params);
        send(result ? {id,result} : {id,error:{code:-32601,message:'Unsupported client request.'}});
        if (result) emit({type:'status',text:'Codex 请求的操作无法在当前窗口完整确认，已跳过。'});
        return;
      }
      pending.set(preview.requestId,{id,method,params,preview:structuredClone(preview)});
      emit(preview);
    },
    async respond(action) {
      const item = pending.get(action.requestId);
      if (!item || item.answering) throw new Error('这条请求已处理或已过期。');
      const {decision} = action;
      let result;
      if (item.preview.kind === 'question' && decision === 'answer') {
        result = questionAnswers(item.preview.questions,action.answers);
        for (const question of item.preview.questions) if (question.isSecret) privacy?.remember(action.answers[question.id]);
      }
      else if (decision === 'deny' || (decision === 'allow' && item.preview.kind === 'approval')) {
        result = replyTo(item.method,decision === 'allow',item.params);
      } else throw new Error('此请求不支持所选操作。');
      item.answering = true;
      try { await send({id:item.id,result},true); }
      catch (error) { item.answering = false; throw error; }
      if (pending.has(action.requestId)) remove(action.requestId,decision);
    },
    resolved(id) {
      for (const [key,item] of pending) if (item.id === id && !item.answering) remove(key,'expired');
    },
    close() {
      for (const key of [...pending.keys()]) remove(key,'expired');
      changes.clear();
    },
  };
}

module.exports = {createInteractions};

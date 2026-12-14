'use strict';

const {randomUUID} = require('node:crypto');
const path = require('node:path');
const MAX_SCOPE = 8000;
const bounded = (value,max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const simpleId = value => bounded(value,180) && !['__proto__','prototype','constructor'].includes(value);
const commandMethod = 'item/commandExecution/requestApproval';
const commandDecisions = new Map([['accept','allow'],['acceptForSession','allowSession'],['decline','deny'],['cancel','cancel']]);
const requestIdValid = value => Number.isSafeInteger(value) || bounded(value,256);

function permissionScope(profile) {
  if (!profile || !Object.keys(profile).every(k => ['fileSystem','network'].includes(k))) return null;
  const lines = [];
  if (profile.network != null) {
    if (typeof profile.network !== 'object' || !Object.keys(profile.network).every(k => k === 'enabled') ||
        typeof profile.network.enabled !== 'boolean') return null;
    if (profile.network.enabled) lines.push({kind:'network'});
  }
  if (profile.fileSystem != null) {
    const files = profile.fileSystem;
    if (typeof files !== 'object' || !Object.keys(files).every(k => ['read','write'].includes(k))) return null;
    for (const key of ['read','write']) {
      if (files[key] == null) continue;
      if (!Array.isArray(files[key]) || files[key].length > 64 ||
          !files[key].every(p => bounded(p,4096) && path.isAbsolute(p))) return null;
      for (const p of files[key]) lines.push({kind:key,text:p});
    }
  }
  return lines.length ? lines : null;
}

function requestDetails(method,p,changedFiles) {
  const reason = typeof p.reason === 'string' ? p.reason : '';
  let title, scope, questions, approval, decisions;
  if (method === commandMethod) {
    title = '允许执行这次命令？';
    if (!bounded(p.command,MAX_SCOPE) || p.additionalPermissions || p.skillMetadata ||
        (p.cwd != null && typeof p.cwd !== 'string')) return null;
    const offers = p.availableDecisions ?? ['accept','decline'];
    if (!Array.isArray(offers)) return null;
    const network = p.networkApprovalContext;
    const fields = [{kind:'command',text:p.command}];
    if (p.cwd) fields.push({kind:'cwd',text:p.cwd});
    if (network) fields.push({kind:'network',text:JSON.stringify(network)});
    decisions = [...new Set(offers.map(value => commandDecisions.get(value)).filter(value => value &&
      (value !== 'allowSession' || !network || bounded(network.host,4096))))];
    if (!decisions.length) return null;
    approval = {operation:'command',fields,
      ...(decisions.includes('allowSession') &&
        {session:network ? 'network':'command'})};
    scope = fields.map(({kind,text}) => ({command:'命令',cwd:'目录',network:'网络'}[kind]+'　'+text)).join('\n');
  } else if (method === 'item/fileChange/requestApproval') {
    title = '允许这次文件修改？';
    if (p.grantRoot || !changedFiles?.length) return null;
    const fields = changedFiles.map(c => ({kind:c.kind.type,text:c.path+(c.kind.move_path ? ' → '+c.kind.move_path : ''),detail:c.diff}));
    approval = {operation:'file',fields};
    scope = fields.map(field => field.kind+' '+field.text+'\n'+field.detail).join('\n');
  } else if (method === 'item/permissions/requestApproval') {
    title = '允许 Codex 在本轮使用这些权限？';
    const fields = permissionScope(p.permissions);
    if (!fields) return null;
    approval = {operation:'permissions',fields};
    scope = fields.map(({kind,text}) => ({network:'网络访问',read:'读取 ',write:'写入 '}[kind]+(text || ''))).join('\n') +
      '\n仅本轮有效，停止运行即结束授权。';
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
  if (approval && reason) approval.fields.push({kind:'reason',text:reason});
  return {type:'request',requestId:randomUUID(),kind:questions ? 'question':'approval',title,detail,
    decisions:decisions || (questions ? ['answer','cancel'] : ['allow','deny']),
    ...(questions && {questions}),...(approval && {approval})};
}

function replyTo(method,accepted,params) {
  if (method === commandMethod) {
    const offered = params.availableDecisions ?? ['accept','decline'];
    if (!Array.isArray(offered)) return null;
    const decision = (accepted ? ['accept'] : ['decline','cancel']).find(value => offered.includes(value));
    return decision ? {decision} : null;
  }
  if (method === 'item/fileChange/requestApproval') return {decision:accepted ? 'accept':'decline'};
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
function createInteractions({emit,send,privacy,onUnknown}) {
  const pending = new Map();
  const seen = new Set();
  const changes = new Map();
  let closed = false;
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
      const {method,id} = message;
      const params = message.params || {};
      if (closed || !requestIdValid(id) || seen.has(id)) return;
      seen.add(id);
      const preview = enabled && pending.size < 24 && requestDetails(method,params,changes.get(params.itemId));
      const visible = preview && [preview.title,preview.detail,...(preview.questions || []).flatMap(q =>
        [q.header,q.question,...q.options.flatMap(o => [o.label,o.description])])];
      if (!preview || visible.some(value => privacy?.contains(value))) {
        const result = replyTo(method,false,params);
        send(result ? {id,result} : {id,error:{code:-32601,message:'Unsupported client request.'}});
        if (result) emit({type:'status',text:'Codex 请求的操作无法在当前窗口完整确认，已跳过。'});
        else onUnknown?.(method,'request');
        return;
      }
      pending.set(preview.requestId,{id,method,params,preview:structuredClone(preview)});
      emit(preview);
    },
    async respond(action) {
      const item = pending.get(action.requestId);
      if (!item || item.answering) throw new Error('这条请求已处理或已过期。');
      const {decision} = action;
      if (!item.preview.decisions.includes(decision)) throw new Error('此请求不支持所选操作。');
      let result;
      if (item.preview.kind === 'question' && decision === 'answer') {
        result = questionAnswers(item.preview.questions,action.answers);
        for (const question of item.preview.questions) if (question.isSecret) privacy?.remember(action.answers[question.id]);
      }
      else if (decision === 'cancel' && item.preview.kind === 'question') result = replyTo(item.method,false,item.params);
      else if (decision === 'deny' || (decision === 'allow' && item.preview.kind === 'approval')) {
        result = replyTo(item.method,decision === 'allow',item.params);
      } else if (decision === 'allowSession' && item.preview.approval?.session) {
        result = {decision:'acceptForSession'};
      } else if (decision === 'cancel' && item.method === commandMethod) {
        result = {decision:'cancel'};
      } else throw new Error('此请求不支持所选操作。');
      item.answering = true;
      try { await send({id:item.id,result},true); }
      // A failed acknowledgement does not establish whether the response was delivered.
      catch (error) { if (pending.has(action.requestId)) remove(action.requestId,'expired'); throw error; }
      if (pending.has(action.requestId)) remove(action.requestId,decision);
    },
    resolved(id) {
      if (closed || !requestIdValid(id)) return;
      seen.add(id);
      for (const [key,item] of pending) if (item.id === id && !item.answering) remove(key,'expired');
    },
    close() {
      closed = true;
      for (const key of [...pending.keys()]) remove(key,'expired');
      seen.clear();
      changes.clear();
    },
  };
}

module.exports = {createInteractions};

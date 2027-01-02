'use strict';

const {createHash} = require('node:crypto');
const path = require('node:path');
const {validateAttachment,maxFileBytes,isBinaryAttachment} = require('./files.cjs');
const {sourceURL} = require('./artifacts.cjs');
const threads = require('../renderer/project-thread-state.js');
const {normalizeUsage}=require('../renderer/conversation-turn.js');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = label => {throw new Error('备份内容无效：'+label);};
const record = (x,label) => x && typeof x === 'object' && !Array.isArray(x) ? x : fail(label);
const array = (x,label) => Array.isArray(x) ? x : fail(label);
const str = (x,n,label) => typeof x === 'string' && x.length <= n && !x.includes('\0') ? x : fail(label);
const num = (x,label) => Number.isSafeInteger(x) && x>=0 ? x : fail(label);
const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(x) ? x : fail('ID');
const {harnessIds} = require('../build/shared/model-capabilities.js');
const harness = x => harnessIds.includes(x) ? x : 'codex';
const checkedImages = new WeakMap();
const imageBudgets = new WeakMap();
const maxBytes = 256*1024*1024;

function storeImage(images,digest,encoded) {
  if (Object.hasOwn(images,digest)) return;
  const total=(imageBudgets.get(images) || 0)+encoded.length;
  if (total>maxBytes) throw new Error('备份的图片和 PDF 原件编码后超过 256 MiB，请分批导出。');
  imageBudgets.set(images,total); images[digest]=encoded;
}

function unique(rows,key) {
  const seen = new Set();
  for (const row of rows) {
    const k = id(row[key]);
    if (seen.has(k)) fail('重复的 '+key);
    seen.add(k);
  }
  return rows;
}

// Historical chat entries may explicitly record that no original was saved.
// A hash or inline payload always claims a real original and must be verified.
const missingChatImage = file => isBinaryAttachment(file) && file.unavailable===true &&
  file.imageHash==null && file.dataUrl==null;

function imageName(value) {
  const name=path.win32.basename(str(value,255,'附件名称'));
  if (!name.trim() || name==='.' || name==='..' || /[\x00-\x1f]/.test(name)) fail('附件名称');
  return name;
}

function attachment(value, images, allowMissing=false) {
  record(value,'附件');
  let out;
  if (allowMissing && missingChatImage(value)) {
    const document = value.kind === 'document';
    const name=imageName(value.name ?? (document ? '缺失的原件.pdf' : '缺失的图片'));
    if (document && path.extname(name).toLowerCase() !== '.pdf') fail('PDF 文件名');
    out={kind:value.kind,name,unavailable:true};
    if (value.mime!=null) {
      if (document ? value.mime!=='application/pdf' :
          typeof value.mime!=='string' || !/^image\/[a-z0-9][a-z0-9.+-]{0,63}$/i.test(value.mime)) fail('附件类型');
      out.mime=value.mime;
    }
    const format=path.extname(name).slice(1).toLowerCase();
    if (format) out.format=format;
  } else if (isBinaryAttachment(value)) {
    let encoded, digest = value.imageHash;
    if (value.dataUrl) {
      const a = validateAttachment(value);
      encoded = a.dataUrl.slice(a.dataUrl.indexOf(',')+1);
      const actual = hash(Buffer.from(encoded,'base64'));
      if (digest && actual !== digest) fail('附件 SHA-256');
      digest = actual;
      storeImage(images,digest,encoded);
    }
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) || !Object.hasOwn(images,digest)) fail(value.kind==='document' ? '缺少 PDF 原件' : '缺少图片原件');
    let checked = checkedImages.get(images);
    if (!checked) {checked=new Set();checkedImages.set(images,checked);}
    const name=imageName(value.name);
    if (value.kind === 'document' && path.extname(name).toLowerCase() !== '.pdf') fail('PDF 原件名称');
    const key = digest+':'+value.mime+':'+value.kind;
    if (!checked.has(key)) {
      validateAttachment({...value,dataUrl:'data:'+value.mime+';base64,'+images[digest]});
      checked.add(key);
    }
    out = {kind:value.kind,name,mime:value.mime,format:path.extname(name).slice(1).toLowerCase(),imageHash:digest};
  } else out = validateAttachment(value);
  if (value.projectContext) {
    const p = value.projectContext;
    out.projectContext = {key:str(p.key,240,'上下文'),projectName:str(p.projectName || '',100,'项目'),projectId:p.projectId ? id(p.projectId) : null};
    if (p.source?.chatId) out.projectContext.source = {chatId:id(p.source.chatId),messageId:id(p.source.messageId),chatTitle:str(p.source.chatTitle || '',1024,'来源')};
  }
  return out;
}

function historicalStep(s,index,images) {
  record(s,'任务记录');
  const waiting = s.status === 'waiting';
  return {id:'history-'+index,kind:str(s.kind,64,'任务类型'),title:str(s.title || '',64000,'任务'),
    detail:str(s.detail || '',64000,'任务详情'),status:waiting || s.status === 'running' ? 'closed' : str(s.status || '',64,'状态'),
    ...(s.outcome || waiting ? {outcome:waiting ? 'expired' : str(s.outcome,64,'结果')} : {}),
    ...(s.at ? {at:num(s.at,'时间')} : {}),
    ...(s.attachments ? {attachments:array(s.attachments,'引导附件').map(a=>attachment(a,images,true))} : {})};
}

function historicalSubagents(value) {
  const agents = array(value,'子智能体记录');
  if (agents.length > 256) fail('子智能体记录过多');
  const ids = new Set();
  return agents.map(agent => {
    record(agent,'子智能体记录');
    const {id,status} = agent;
    if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) || ids.has(id) ||
        !['running','done','error','cancelled','closed'].includes(status))
      fail('子智能体身份或状态');
    ids.add(id);
    return {id,status:status === 'running' ? 'closed' : status};
  });
}

function historicalResearch(value) {
  record(value,'研究记录');
  if (!['search','report'].includes(value.mode)) fail('研究模式');
  const items = array(value.actions,'研究步骤');
  if (items.length > 100) fail('研究步骤过多');
  return {mode:value.mode,actions:items.map(item => {
    record(item,'研究步骤');
    if (!['search','open','find','unknown'].includes(item.action) ||
        !['running','done','error'].includes(item.status)) fail('研究步骤状态');
    const queries = array(item.queries || [],'查询');
    if (queries.length > 16) fail('查询过多');
    const action = {id:str(item.id,256,'研究步骤编号'),action:item.action,
      queries:queries.map(query => str(query,2048,'查询')),status:item.status === 'running' ? 'error' : item.status};
    if (item.url) action.url = sourceURL(item.url);
    if (item.pattern) action.pattern = str(item.pattern,2048,'页内查找');
    if (item.via === 'mcp') {
      action.via = 'mcp';
      action.server = str(item.server,256,'检索服务');
      action.tool = str(item.tool,256,'检索工具');
      const sources = array(item.sources || [],'候选来源');
      if (sources.length > 32) fail('候选来源过多');
      action.sources = [...new Set(sources.map(sourceURL))];
    }
    return action;
  })};
}

// Sign-in profile display names include an account email and workspace. Old
// exports retained the generated label while omitting its local route ID.
function accountLabel(message) {
  return typeof message.providerName === 'string' && (typeof message.providerId === 'string' &&
    message.providerId.startsWith('chatgpt:') || !message.providerId && message.providerName.startsWith('ChatGPT · '));
}

// The original prompt includes serialized filenames and one-off excerpts.
// Keep only the assignment a user can review before granting fresh inputs.
// Never accept a second, hidden prompt distinct from the visible question.
function portableTask(message) {
  const task=record(message.threadTask,'线程分工');
  const prompt=str(task.prompt,32000,'线程任务');
  if (!prompt.trim() || prompt.trimStart().startsWith('/') || message.text.length>32000) fail('线程任务');
  const saved={prompt,english:task.english===true};
  if (task.after!=null) {
    if (!require('../renderer/project-thread-routing.js').validInputs(task.after,[1,2,3])) fail('引用任务');
    saved.after=task.after;
  }
  if (task.stage!=null) {
    if (!Object.hasOwn(threads.stages,task.stage)) fail('任务阶段');
    saved.stage=task.stage;
  }
  if (task.plannedFiles!=null) str(task.plannedFiles,4096,'拟改文件');
  for (const key of ['role','deliverable']) if (task[key]!=null) saved[key]=str(task[key],32000,'线程分工');
  if (task.material!=null) str(task.material,32000,'任务节选');
  if (task.files!=null) {
    const names=array(task.files,'任务文件');
    if (names.length>64) fail('任务文件');
    for (const name of names) str(name,4096,'任务文件');
  }
  // A second export must still require new input, without any original paths.
  if (task.files?.length || task.needsFiles===true) saved.needsFiles=true;
  if (threads.taskText(task,saved.english)!==message.text) fail('线程分工与消息内容不一致');
  return saved;
}

function cleanChat(c, images, legacy) {
  record(c,'聊天');
  const result = {id:id(c.id),title:str(c.title,65536,'标题'),draft:str(c.draft || '',32*1024*1024,'草稿'),harness:harness(c.harness),
    model:str(c.model || '',256,'模型'),projectId:c.projectId ? id(c.projectId) : null,headId:null,
    updated:num(c.updated || 0,'更新时间'),pinned:c.pinned === true,archived:c.archived === true,
    unread:c.unread === true,group:str(c.group || '',1024,'分组'),messages:[]};
  if (c.titleCustomized === true) result.titleCustomized = true;
  // Bindings identify a local directory, never a portable permission. Keep
  // a tombstone even after repeated imports so execution cannot fall back to
  // the project root, including for a single chat or a portable vault entry.
  if (Object.hasOwn(c,'threadWorkspace'))
    result.threadWorkspace={mode:c.threadWorkspace?.mode==='git' ? 'git' : 'copy',unavailable:true};
  if (c.branchSourceTitle) result.branchSourceTitle = str(c.branchSourceTitle,256,'分支来源');
  if (c.portableOriginId) result.portableOriginId = id(c.portableOriginId);
  if (['chat','work','codex'].includes(c.scene)) result.scene = c.scene;
  if (c.sideChat) {
    const source = record(c.sideChat,'旁聊来源');
    result.sideChat = {chatId:id(source.chatId),replyId:source.replyId == null ? null : id(source.replyId)};
  }
  if (c.contextStart) result.contextStart = num(c.contextStart,'上下文位置');
  if (c.draftFiles) result.draftFiles = array(c.draftFiles,'草稿附件').map(a=>attachment(a,images,true));
  const seen = new Set();
  for (const m of array(c.messages,'消息')) {
    const mid = id(m.id);
    const parentId = legacy ? result.headId : m.parentId;
    if (seen.has(mid) || (parentId !== null && !seen.has(parentId)) || !['assistant','user'].includes(m.role)) fail('消息版本树');
    const message = {id:mid,parentId,role:m.role,text:str(m.text,32*1024*1024,'消息')};
    if (m.role==='user' && m.threadTask!=null) {
      message.threadTask=portableTask(m);
      message.text=threads.taskText(message.threadTask,message.threadTask.english);
      if (!result.titleCustomized && result.title===m.text.replace(/\s+/g,' ').slice(0,40))
        result.title=message.text.replace(/\s+/g,' ').slice(0,40);
    }
    seen.add(mid);
    if (m.files) message.files = array(m.files,'附件名').map(name=>str(name,255,'附件名'));
    if (m.attachments) message.attachments = array(m.attachments,'附件').map(a=>attachment(a,images,true));
    if (!message.files && message.attachments) message.files = message.attachments.map(file=>file.name);
    if (m.inherited) message.inherited = true;
    if (m.role === 'assistant') {
      message.status = ['error','cancelled','pending'].includes(m.status) ? (m.status === 'pending' ? 'cancelled' : m.status) : 'done';
      if (!m.inherited && message.status === 'done' && ['helpful','unhelpful'].includes(m.feedback)) message.feedback = m.feedback;
      if (m.privacyContextReset === true) message.privacyContextReset = true;
      message.harness = harness(m.harness || c.harness);
      // Numeric snapshots only. Never restore a live lease or a billing identity.
      const usage=normalizeUsage(m.usage);
      if (usage) message.usage=usage;
      if (m.threadRunId && !m.inherited) {
        message.threadRunId=id(m.threadRunId);
        if (m.threadLaunchedAt!=null) message.threadLaunchedAt=num(m.threadLaunchedAt,'threadLaunchedAt');
      }
      for (const key of ['note','contextNote','artifactNote','model']) if (m[key]) message[key] = str(m[key],65536,key);
      if (m.providerName && !accountLabel(m)) message.providerName = str(m.providerName,65536,'providerName');
      if (m.remoteHostLabel) message.remoteHostLabel = str(m.remoteHostLabel,80,'远程主机名称');
      if (m.status === 'pending') message.note = '导出时尚在运行；已作为中断记录恢复。';
      for (const key of ['citationScheme','startedAt','finishedAt','omittedSteps']) if (m[key] != null) message[key] = num(m[key],key);
      if (m.timeline) message.timeline = array(m.timeline,'任务时间线').map((s,i)=>historicalStep(s,i,images));
      if (m.subagents) message.subagents = historicalSubagents(m.subagents);
      if (m.subagentsTruncated === true) message.subagentsTruncated = true;
      if (m.research) message.research = historicalResearch(m.research);
      if (message.attachments?.some(file => file.kind === 'image')) {
        if (['generate','edit','variation'].includes(m.imageOperation)) message.imageOperation=m.imageOperation;
        if (['auto','1024x1024','1536x1024','1024x1536'].includes(m.imageSize)) message.imageSize=m.imageSize;
      }
      if (m.reviewId) message.reviewId = id(m.reviewId);
      if (m.artifacts) message.artifacts = array(m.artifacts,'成果').map(a=>({id:id(a.id),name:str(a.name,255,'成果名'),
        path:str(a.path || a.name,4096,'成果相对位置'),...(a.links ? {links:array(a.links,'成果链接').map(link=>str(link,2048,'链接'))} : {})}));
      function pendingInput(queued) {
        if (queued && (queued.text || queued.attachments?.length)) return {
          id:id(queued.id),text:str(queued.text || '',32000,'排队输入'),route:[],
          ...(queued.mode === 'native' ? {mode:'native'} : {}),
          ...(queued.delivery ? {delivery:queued.delivery === 'notSent' ? 'notSent' : 'uncertain'} : {}),
          ...(queued.attachments ? {attachments:array(queued.attachments,'排队附件').map(a=>attachment(a,images,true))} : {})};
      }
      for (const field of ['queuedFollowup','queuedSteer']) {
        const input = pendingInput(m[field]);
        if (input) message[field] = input;
      }
      if (m.queuedTail?.length) {
        const tail = array(m.queuedTail,'待发消息');
        if (!message.queuedFollowup || tail.length > 19) throw new Error('待发消息队列不完整或过长。');
        message.queuedTail = tail.map(pendingInput).filter(Boolean);
      }
    }
    result.messages.push(message); result.headId = mid;
  }
  if (!legacy) {
    const preferred = new Map(c.messages.map(message => [message.id,message.preferredChildId]));
    const parents = new Map(result.messages.map(message => [message.id,message.parentId]));
    for (const message of result.messages) {
      const child = preferred.get(message.id);
      if (parents.get(child) === message.id) message.preferredChildId = child;
    }
  }
  if (!legacy && c.headId != null) {
    if (!seen.has(c.headId)) fail('当前消息版本');
    result.headId = c.headId;
  }
  return result;
}

// cleanChat deliberately omits cross-chat capabilities (including in encrypted
// single-chat exports). Only a full snapshot may reconstruct a verified pair.
// Both lists have the same order after cleanChat validates every message ID.
function copyThreadLinks(raw,chats,projects) {
  if (!Array.isArray(projects)) return;
  const included = new Set(projects.map(p=>p?.id));
  const peers = new Map();
  for (const [i,chat] of chats.entries()) {
    if (included.has(chat.projectId) && threads.valid(chat) && threads.valid(raw[i]))
      peers.set(chat.id,{chat,source:raw[i]});
  }
  function position(peer,id) {
    peer.index ??= new Map(peer.source.messages.map((item,j)=>[item.id,j]));
    return peer.index.get(id);
  }
  function markInterrupted(current,saved) {
    if (saved.status==='cancelled' && (current.status==='pending' || current.threadInterrupted===true))
      saved.threadInterrupted=true;
  }
  for (const owner of peers.values()) for (const [i,message] of owner.source.messages.entries()) {
    const links=message.threadLinks;
    if (!Array.isArray(links) || !links.length || links.length>4 ||
        new Set(links.map(link=>link?.chatId)).size!==links.length) continue;
    const request=owner.source.messages[position(owner,message.parentId)];
    if (request?.role!=='user' || request.inherited) continue;
    for (const link of links) {
      if (link && Object.hasOwn(link,'fromReplyId')) continue;
      const peer=peers.get(link?.chatId);
      if (!peer) continue;
      const answerAt=position(peer,link.replyId);
      const reply=peer.source.messages[answerAt];
      const questionAt=position(peer,reply?.parentId);
      const question=peer.source.messages[questionAt];
      if (!threads.matches(owner.source,message,peer.source,question,reply) ||
          question.attachments?.length || !question.text.trim() || question.text.length>32000) continue;
      if (questionAt===0) peer.owner=owner;
      (owner.edges ??= []).push({peer,i,answerAt,questionAt});
    }
  }
  // Only the first question can establish the owner. Walk from roots so a
  // circular claim, orphaned follow-up or foreign sender cannot create a link.
  const stack=[...peers.values()].filter(entry=>!entry.owner);
  while (stack.length) {
    const owner=stack.pop();
    for (const {peer,i,answerAt,questionAt} of owner.edges || []) {
      if (peer.owner!==owner) continue;
      if (questionAt===0) stack.push(peer);
      const saved=owner.chat.messages[i],reply=peer.chat.messages[answerAt];
      (saved.threadLinks ??= []).push({chatId:peer.chat.id,replyId:reply.id});
      peer.chat.messages[questionAt].threadSource={chatId:owner.chat.id,replyId:saved.id};
      if (peer.source.messages[questionAt].threadReadOnly===true)
        peer.chat.messages[questionAt].threadReadOnly=true;
      markInterrupted(owner.source.messages[i],saved);
      markInterrupted(peer.source.messages[answerAt],reply);
    }
  }
  for (const owner of peers.values()) {
    if (!owner.source.messages.some(m=>m.threadBatch)) continue;
    copyBatches(owner,peers,position,markInterrupted);
  }
}

// A retry combines newly dispatched work with quotations. Reconstruct it
// only from complete, verified batches on this exact branch. Walking the
// version tree once avoids repeatedly searching long imported histories.
function copyBatches(owner,peers,position,markInterrupted) {
  const children=new Map(),active=new Map(),retried=new Set();
  const messages=owner.chat.messages,source=owner.source.messages;
  for (const [i,m] of messages.entries()) {
    if (!children.has(m.parentId)) children.set(m.parentId,[]);
    children.get(m.parentId).push(i);
  }
  function copy(i) {
    const {threadBatch:batch,threadLinks:links}=source[i],saved=messages[i];
    if (saved.role!=='assistant' || saved.inherited || !Array.isArray(links) ||
        !links.length || links.length>4 || new Set(links.map(l=>l?.chatId)).size!==links.length) return;
    const request=messages[position(owner,saved.parentId)];
    if (request?.role!=='user' || request.inherited) return;
    const meta={};
    if (['copy','git','serial','read-only'].includes(batch?.placement)) meta.placement=batch.placement;
    if (batch?.split===true) meta.split=true;
    const retry=batch?.retryOf!=null,summary=batch?.summaryOf!=null;
    const direct=saved.threadLinks || [];
    if (!retry && !summary) {
      if (direct.length!==links.length) return;
    } else {
      const previous=retry ? batch.retryOf : batch.summaryOf;
      const at=active.get(previous), start=owner.chat.contextStart || 0;
      if (at==null || retry && summary || at<start && i>=start ||
          !['done','cancelled','error'].includes(source[at].status) ||
          retry && (retried.has(previous) || messages[at].threadBatch?.summaryOf) ||
          summary && (meta.placement || meta.split)) return;
      const earlier=messages[at].threadLinks;
      if (earlier.length!==links.length) return;
      const ordered=[];
      let completed=0,replaced=0;
      for (const [slot,prior] of earlier.entries()) {
        const peer=peers.get(prior.chatId),link=links[slot];
        const replyAt=position(peer,prior.replyId),reply=peer.chat.messages[replyAt];
        const status=threads.statusOf(reply);
        if (peer.source.messages[replyAt].status==='pending') return;
        if (status==='done') completed++;
        if (retry && threads.failed({status})) {
          const fresh=direct.find(l=>l.chatId===link?.chatId && l.replyId===link.replyId);
          if (!fresh || earlier.some(l=>l.chatId===fresh.chatId)) return;
          const target=peers.get(fresh.chatId);
          const answer=target.chat.messages[position(target,fresh.replyId)];
          if (answer.harness!==reply.harness || answer.parentId!==target.chat.messages[0].id) return;
          ordered.push(fresh);
          replaced++;
        } else {
          const fromReplyId=prior.fromReplyId || previous;
          if (link?.chatId!==prior.chatId || link.replyId!==prior.replyId || link.fromReplyId!==fromReplyId) return;
          ordered.push({chatId:prior.chatId,replyId:prior.replyId,fromReplyId});
        }
      }
      if (retry ? !replaced : !completed) return;
      saved.threadLinks=ordered;
      if (retry) {meta.retryOf=previous;retried.add(previous);}
      else meta.summaryOf=previous;
      markInterrupted(source[i],saved);
    }
    const approval=batch?.approved;
    if (!summary && Array.isArray(approval?.slots) && approval.slots.length===direct.length && direct.length &&
        Array.isArray(approval.stages) && approval.stages.length===direct.length && approval.stages.every(s=>Object.hasOwn(threads.stages,s)) &&
        Number.isInteger(approval.revision) && approval.revision>0 && approval.revision<=10000 &&
        Number.isInteger(approval.total) && approval.total<=4 && [0,5,15,30,60,120].includes(approval.minutes) &&
        approval.slots.every((n,j)=>Number.isInteger(n) && n>(approval.slots[j-1] || 0) && n<=approval.total)) {
      const {revision,slots,total,stages,minutes}=approval;
      meta.approved={revision,slots,total,stages,minutes};
    }
    if (Object.keys(meta).length) saved.threadBatch=meta;
    active.set(saved.id,i);
  }
  const stack=(children.get(null) || []).map(i=>({i}));
  while (stack.length) {
    const {i,leave}=stack.pop(),message=messages[i];
    if (leave) {
      active.delete(message.id);
      if (message.threadBatch?.retryOf) retried.delete(message.threadBatch.retryOf);
      continue;
    }
    copy(i);
    stack.push({i,leave:true});
    for (const child of children.get(message.id) || []) stack.push({i:child});
  }
}

function decode(raw) {
  let sourceFormat = raw?.format==='cognix.backup' ? 'cognix' : 'legacy';
  if (raw?.format !== 'cognix.backup' && !(raw?.format == null && [1,2].includes(raw?.version) && Array.isArray(raw.chats))) {
    const foreign = require('./foreign-chat.cjs').decodeForeignChat(raw);
    if (foreign) {raw = foreign;sourceFormat='foreign';}
  }
  record(raw,'文件格式');
  const native = raw.format === 'cognix.backup';
  if (!native && (raw.format != null || ![1,2].includes(raw.version))) fail('仅支持 CogniX 备份或旧版会话 JSON');
  if (native && (![1,2].includes(raw.version) || !['chat','full'].includes(raw.kind))) fail('不支持的备份版本或类型');
  const images = Object.create(null);
  for (const [k,v] of Object.entries(record(raw.images || {},'图片清单'))) {
    if (!/^[a-f0-9]{64}$/.test(k) || typeof v !== 'string' || v.length>Math.ceil(maxFileBytes/3)*4) fail('图片');
    const bytes = Buffer.from(v,'base64');
    if (bytes.toString('base64') !== v || hash(bytes)!==k) fail('图片校验');
    storeImage(images,k,v);
  }
  const sealedEnvelopes = new Map();
  const chats = unique(array(raw.chats,'对话列表').map(c=>{
    if (!c?.sealed && !Object.hasOwn(c || {},'envelope')) return cleanChat(c,images,!native && raw.version === 1);
    if (!native || raw.version!==2 || c.sealed!==true || !c.envelope) fail('锁定聊天需要包含密文的便携备份');
    if (Object.keys(c).some(key=>!['id','sealed','portableOriginId','envelope'].includes(key))) fail('锁定聊天条目含有额外字段');
    const {lockedChat,validateEnvelope}=require('./chat-vault.cjs');
    const chatId=id(c.id);
    const originId=c.portableOriginId==null ? chatId : id(c.portableOriginId);
    const envelope=validateEnvelope(c.envelope);
    if (envelope.sourceId!==originId) fail('密文与聊天的来源标识不匹配');
    sealedEnvelopes.set(chatId,envelope);
    return lockedChat(chatId,originId!==chatId ? originId : undefined);
  }),'id');
  if (raw.kind === 'chat' && chats.length!==1) fail('单聊数量');
  if (sourceFormat==='cognix' && raw.kind==='full') copyThreadLinks(raw.chats,chats,raw.catalog?.projects);
  return {kind:native ? raw.kind : 'full',sourceFormat,chats,sealedEnvelopes,images,catalog:native ? record(raw.catalog,'资料清单') : {},
    settings:native ? raw.settings : undefined};
}
module.exports = {maxBytes,storeImage,missingChatImage,cleanChat,copyThreadLinks,accountLabel,decode,attachment,unique,hash,str,id,record,array,num,fail};

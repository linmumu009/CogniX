'use strict';

const {createHash,randomBytes,randomUUID} = require('node:crypto');
const path = require('node:path');
const {JsonFile} = require('./storage.cjs');

const minute = 60000, day = 1440 * minute;
const maxTasks = 256, maxRuns = 4096;
const maxWebhookEvents = 4096, maxProfileEvents = 65536;
const {harnessIds:harnesses,modelIdPattern} = require('../build/shared/model-capabilities.js');
const finalStates = ['done','failed','cancelled','interrupted','skipped'];
const open = run => run.status === 'claimed' || run.status === 'running';
const blank = () => ({version:1,tasks:[],runs:[],receipts:{},webhookBindings:{}});
const views = new Map();

function text(value,max,required = false) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (required && !value.trim()))
    throw new Error('计划任务字段为空、过长或格式无效。');
  return value.trim();
}
function reference(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(value))
    throw new Error('计划任务中的本机引用无效。');
  return value;
}
function requiredId(value) {
  if (!reference(value)) throw new Error('计划任务或运行标识无效。');
  return value;
}

function clock(zone) {
  if (views.has(zone)) return views.get(zone);
  if (typeof zone !== 'string' || !/^[a-zA-Z0-9_/+.-]{1,100}$/.test(zone)) throw new Error('请选择有效时区。');
  let format;
  try {
    format = new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',calendar:'iso8601',numberingSystem:'latn'});
  } catch { throw new Error('无法识别该时区。'); }
  if (views.size >= 256) views.clear();
  views.set(zone,format);
  return format;
}
function wallStamp(epoch,zone) {
  const values = {};
  for (const part of clock(zone).formatToParts(epoch)) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  return Date.UTC(values.year,values.month-1,values.day,values.hour,values.minute,values.second);
}
// Try the offsets on both sides of this local date. A gap has no candidates.
// During a fold both candidates match and only the earlier occurrence is used.
function resolveWall(wall,zone) {
  const result = [];
  const offsets = new Set([-2*day,0,2*day].map(delta => wallStamp(wall+delta,zone)-(wall+delta)));
  for (const offset of offsets) {
    const epoch = wall-offset;
    if (wallStamp(epoch,zone) === wall) result.push(epoch);
  }
  return result.length ? Math.min(...result) : null;
}
function triggerOf(input) {
  if (!input || !['once','daily','weekly','unlock','webhook'].includes(input.type)) throw new Error('请选择有效的触发方式。');
  clock(input.timezone);
  const trigger = {type:input.type,timezone:input.timezone};
  if (trigger.type === 'unlock' || trigger.type === 'webhook') return trigger;
  if (typeof input.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(input.time))
    throw new Error('请输入 24 小时制时间。');
  trigger.time = input.time;
  if (trigger.type === 'once') {
    if (typeof input.date !== 'string' || !/^(?:[2-9]\d{3})-\d{2}-\d{2}$/.test(input.date))
      throw new Error('请输入有效日期。');
    const wall = Date.parse(input.date+'T'+input.time+':00Z');
    if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0,10) !== input.date)
      throw new Error('输入的日期不存在。');
    if (resolveWall(wall,trigger.timezone) == null) throw new Error('该本地时刻因时区调整不存在，请选择其他时间。');
    trigger.date = input.date;
  }
  if (trigger.type === 'weekly') {
    if (!Number.isInteger(input.weekday) || input.weekday < 0 || input.weekday > 6) throw new Error('请选择星期。');
    trigger.weekday = input.weekday;
  }
  return trigger;
}
// Find the next (exclusive) or latest (inclusive) wall-clock occurrence
// directly near the anchor, even after months of downtime.
function occurrence(trigger,anchor,direction) {
  if (trigger.type === 'unlock' || trigger.type === 'webhook') return null;
  const matches = stamp => stamp != null && (direction > 0 ? stamp > anchor : stamp <= anchor);
  if (trigger.type === 'once') {
    const stamp = resolveWall(Date.parse(trigger.date+'T'+trigger.time+':00Z'),trigger.timezone);
    return matches(stamp) ? stamp : null;
  }
  const local = new Date(wallStamp(anchor,trigger.timezone));
  const [hour,min] = trigger.time.split(':').map(Number);
  local.setUTCHours(hour,min,0,0);
  // Three weeks cover a weekly occurrence skipped by a DST gap or date-line jump.
  for (let n=0; n<22; n++) {
    if (trigger.type === 'daily' || local.getUTCDay() === trigger.weekday) {
      const stamp = resolveWall(local.getTime(),trigger.timezone);
      if (matches(stamp)) return stamp;
    }
    local.setUTCDate(local.getUTCDate()+direction);
  }
  throw new Error('无法计算时区内的下次运行。');
}

function definition(input) {
  if (!harnesses.includes(input?.harness)) throw new Error('请选择已支持的官方智能体。');
  const name = text(input.name,120,true), prompt = text(input.prompt,32000,true);
  const model = text(input.model ?? '',256);
  if (model && !new RegExp('^'+modelIdPattern(input.harness)+'$').test(model)) throw new Error('模型标识无效。');
  const providerId = reference(input.providerId), providerRevision = reference(input.providerRevision);
  if (providerId && (!providerRevision || !model) || !providerId && providerRevision)
    throw new Error('请重新选择模型和对应的供应商连接。');
  const cwd = text(input.cwd ?? '',32767);
  if (cwd && !path.isAbsolute(cwd)) throw new Error('执行目录必须是经选择的绝对路径。');
  if (!['skip','latest'].includes(input.missed)) throw new Error('请选择错过触发时的处理方式。');
  return {name,prompt,harness:input.harness,model,providerId,providerRevision,cwd,
    projectId:reference(input.projectId) || null,trigger:triggerOf(input.trigger),missed:input.missed};
}
function boundedRuns(runs) {
  if (runs.length <= maxRuns) return runs;
  const live = runs.filter(open);
  return [...live,...runs.filter(row => !open(row)).slice(0,maxRuns-live.length)]
    .sort((a,b) => b.createdAt-a.createdAt);
}
function trimReceipts(store) {
  const ids=new Set(store.runs.map(row=>row.id));
  for (const [key,value] of Object.entries(store.receipts)) {
    if (!ids.has(value)) delete store.receipts[key];
  }
}
function safeDetail(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/\bBearer\s+[^\s,;"']+/gi,'Bearer [已隐藏]')
    .replace(/\bsk-[\w-]{8,}/g,'[已隐藏]').replace(/[\u0000-\u0008\u000B-\u001F]/g,' ').slice(0,1200);
}
function settle(run,status,detail,now) {
  run.status = status;
  run.detail = safeDetail(detail);
  run.finishedAt = now;
}
function newRun(task,source,dueAt,now) {
  return {id:randomUUID(),taskId:task.id,taskName:task.name,source,dueAt,status:'claimed',detail:'',
    timezone:task.trigger.timezone,target:{harness:task.harness,model:task.model,providerId:task.providerId,
      projectId:task.projectId,cwd:task.cwd},createdAt:now,startedAt:null,finishedAt:null,chatId:null,replyId:null};
}
function cancelClaims(data,id,now,source) {
  for (const run of data.runs) if (run.taskId === id && run.status === 'claimed' && (!source || run.source===source))
    settle(run,'cancelled','任务设置已变更，本次待执行记录已取消。',now);
}
function getTask(data,id,revision) {
  const task=data.tasks.find(row => row.id === id);
  if (!task) throw new Error('找不到计划任务。');
  if (revision !== undefined && revision !== task.revision) throw new Error('任务已在其他窗口更新，请刷新后重试。');
  return task;
}
function keyFor(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

class Schedules {
  constructor(filename,{now=Date.now,onChange=()=>{},safeStorage}={}) {
    this.file=new JsonFile(filename);
    this.now=now;
    this.onChange=onChange;
    this.safeStorage=safeStorage;
    this.pending=Promise.resolve();
    this.current=null;
  }
  async read() {
    if (!this.current) {
      const data=await this.file.read() ?? blank();
      if (data.version !== 1 || !Array.isArray(data.tasks) || !Array.isArray(data.runs) || !data.receipts)
        throw new Error('本机计划任务数据格式无效。');
      for (const task of data.tasks) task.manualKey ||= keyFor(['next-manual',task.id,task.revision]);
      data.webhookBindings ??= {};
      this.current=data;
    }
    return this.current;
  }
  transaction(operation) {
    const request=this.pending.then(async () => {
      const current=await this.read();
      let staged;
      // Fast polls do not copy, serialize or write the store when nothing is due.
      const edit=() => staged ??= structuredClone(current);
      const result=operation(current,edit);
      if (staged) {
        staged.runs=boundedRuns(staged.runs);
        trimReceipts(staged);
        await this.file.write(staged);
        this.current=staged;
        Promise.resolve().then(() => this.onChange()).catch(() => {});
      }
      return structuredClone(result);
    });
    this.pending=request.catch(() => {});
    return request;
  }
  list() {return this.transaction(data => ({tasks:data.tasks,runs:data.runs}));}
  save(input) {
    return this.transaction((data,edit) => {
      const value=definition(input);
      const old=input.id ? getTask(data,input.id,input.revision ?? '') : null;
      if (!old && data.tasks.length >= maxTasks) throw new Error('最多可保存 256 个计划任务。');
      if (old?.needsBinding && input.bind !== true) throw new Error('请明确选择并确认本机的执行目标。');
      const now=this.now(), changed=!old || JSON.stringify(value.trigger)!==JSON.stringify(old.trigger);
      const next=changed ? occurrence(value.trigger,now,1) : old.nextAt;
      if (changed && value.trigger.type === 'once' && next == null) throw new Error('一次性任务需要未来的执行时间。');
      const updated={...old,...value,id:old?.id ?? randomUUID(),revision:randomUUID(),manualKey:randomUUID(),state:old?.state ?? 'active',
        lastDueAt:changed ? null : old.lastDueAt,nextAt:old && old.state !== 'active' ? null : next,needsBinding:false};
      const staged=edit();
      // Signing authority is granted for one local task definition. Editing a
      // destination or the instructions cannot grant the old sender new work.
      const changedWork=old && ['prompt','harness','model','providerId','providerRevision','projectId','cwd']
        .some(key=>old[key]!==value[key]);
      if (updated.webhookBindingId && (value.trigger.type!=='webhook' || changedWork)) {
        delete staged.webhookBindings[updated.webhookBindingId];
        delete updated.webhookBindingId;
        updated.state='paused';updated.nextAt=null;
      }
      if (value.trigger.type==='webhook' && !updated.webhookBindingId && updated.state==='active') updated.state='paused';
      if (old) {
        cancelClaims(staged,old.id,now);
        staged.tasks[staged.tasks.findIndex(row => row.id === old.id)]=updated;
      } else staged.tasks.unshift(updated);
      return updated;
    });
  }
  updateState({id,revision,state}) {
    return this.transaction((data,edit) => {
      const current=getTask(data,id,revision ?? '');
      if (!['active','paused','archived'].includes(state)) throw new Error('未知的计划任务状态。');
      if (current.state === state) return current;
      if (current.needsBinding && state === 'active') throw new Error('请先重新选择本机执行目标。');
      if (state==='active' && current.trigger.type==='webhook' && !data.webhookBindings[current.webhookBindingId])
        throw new Error('请先为此计划绑定 Webhook。');
      const staged=edit(), task=getTask(staged,id), now=this.now();
      task.state=state;
      task.revision=randomUUID();
      task.manualKey=randomUUID();
      task.nextAt=state === 'active' ? occurrence(task.trigger,Math.max(now,task.lastDueAt ?? 0),1) : null;
      if (state !== 'active') cancelClaims(staged,id,now);
      if (state==='archived' && task.webhookBindingId) {
        delete staged.webhookBindings[task.webhookBindingId]; delete task.webhookBindingId;
      }
      return task;
    });
  }
  manual(id,input) {
    return this.transaction((data,edit) => {
      const requestId=requiredId(typeof input === 'string' ? input : input?.key);
      const retryOf=typeof input === 'string' ? '' : reference(input?.retryOf);
      const task=getTask(data,id), key=keyFor(['manual',id,requestId]);
      if (Object.hasOwn(data.receipts,key)) {
        const previous=data.runs.find(r => r.id===data.receipts[key]);
        if (previous && (previous.retryOf || '')===retryOf) return previous;
        throw new Error('这次手动请求已处理。');
      }
      if (task.state !== 'active' || task.needsBinding) throw new Error('请先恢复任务并确认执行目标。');
      // Tickets originate in this profile. Once the receipt falls out of
      // retained history an old ticket stays invalid without a tombstone.
      if (requestId!==task.manualKey) throw new Error('这次手动请求已处理或已过期，请刷新后重试。');
      if (data.runs.some(r => r.taskId === id && open(r))) throw new Error('该任务已有一轮等待或正在运行。');
      if (retryOf && !data.runs.some(run => run.id===retryOf && run.taskId===id && ['failed','interrupted'].includes(run.status)))
        throw new Error('只能重试此计划中失败或中断的运行。');
      const staged=edit(), now=this.now(), run=newRun(task,'manual',now,now);
      if (retryOf) run.retryOf=retryOf;
      getTask(staged,id).manualKey=randomUUID();
      staged.receipts[key]=run.id;
      staged.runs.unshift(run);
      return run;
    });
  }
  hasWebhookBindings() {return this.transaction(data=>Object.keys(data.webhookBindings).length>0);}

  keyStorage() {
    if (!this.safeStorage?.isEncryptionAvailable() ||
        (process.platform==='linux' && this.safeStorage.getSelectedStorageBackend?.()==='basic_text'))
      throw new Error('系统凭据存储不可用，无法保护 Webhook 密钥。');
    return this.safeStorage;
  }

  bindWebhook({id,revision,action}) {
    return this.transaction((data,edit) => {
      const current=getTask(data,id,revision ?? '');
      if (current.trigger.type!=='webhook' || current.needsBinding || current.state==='archived')
        throw new Error('请先确认本机执行目标，再绑定 Webhook。');
      if (!['bind','rotate','unbind'].includes(action)) throw new Error('未知的 Webhook 操作。');
      const existing=current.webhookBindingId;
      if (action==='bind' ? existing : !existing || !Object.hasOwn(data.webhookBindings,existing))
        throw new Error('Webhook 绑定已变化，请刷新后重试。');
      const staged=edit(),task=getTask(staged,id);
      task.revision=randomUUID();task.manualKey=randomUUID();
      if (action==='unbind') {
        delete staged.webhookBindings[existing];delete task.webhookBindingId;
        task.state='paused';task.nextAt=null;
        cancelClaims(staged,id,this.now());
        return {bindingId:null,revision:task.revision};
      }
      const secret=randomBytes(32).toString('base64url');
      const ciphertext=this.keyStorage().encryptString(secret).toString('base64');
      const bindingId=existing || randomUUID();
      task.webhookBindingId=bindingId;
      if (existing) {
        staged.webhookBindings[existing].ciphertext=ciphertext;
        cancelClaims(staged,id,this.now(),'webhook');
      } else staged.webhookBindings[bindingId]={taskId:id,ciphertext,seen:[]};
      return {bindingId,secret,revision:task.revision};
    });
  }

  acceptWebhook(bindingId,eventId,verify) {
    return this.transaction((data,edit) => {
      if (typeof bindingId!=='string' || !Object.hasOwn(data.webhookBindings,bindingId) ||
          typeof eventId!=='string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(eventId)) return {status:'invalid'};
      const binding=data.webhookBindings[bindingId],now=this.now();
      let verified=false;
      try {
        const secret=this.keyStorage().decryptString(Buffer.from(binding.ciphertext,'base64'));
        verified=verify(secret,now)===true;
      } catch { /* Invalid signature or unavailable OS credential. */ }
      if (!verified) return {status:'invalid'};
      const task=data.tasks.find(row=>row.id===binding.taskId);
      if (task?.trigger.type!=='webhook' || task.webhookBindingId!==bindingId) return {status:'invalid'};
      const digest=createHash('sha256').update(eventId).digest('base64url');
      if (binding.seen.includes(digest)) return {status:'duplicate'};
      if (task.state!=='active' || task.needsBinding) return {status:'inactive'};
      if (data.runs.some(row=>row.taskId===task.id && open(row))) return {status:'busy'};
      // A sender can sign a retry with a new timestamp. Never age out an ID
      // while this endpoint still exists, even after rotating its secret.
      if (binding.seen.length>=maxWebhookEvents ||
          Object.values(data.webhookBindings).reduce((n,row)=>n+row.seen.length,0)>=maxProfileEvents)
        return {status:'full'};
      const staged=edit(),run=newRun(task,'webhook',now,now);
      staged.webhookBindings[bindingId].seen.push(digest);
      staged.runs.unshift(run);
      return {status:'accepted',run};
    });
  }
  tick() {
    return this.transaction((data,edit) => {
      const now=this.now();
      const due=data.tasks.filter(task => task.state==='active' && !task.needsBinding && task.nextAt!=null && task.nextAt<=now);
      if (!due.length) return [];
      const staged=edit(), claims=[];
      for (const source of due) {
        const task=getTask(staged,source.id);
        const dueAt=occurrence(task.trigger,now,-1);
        const run=newRun(task,'timer',dueAt,now);
        if (staged.runs.some(row => row.taskId===task.id && open(row)))
          settle(run,'skipped','上一轮尚未结束，已跳过本次触发。',now);
        else if (now-dueAt>=minute && task.missed==='skip')
          settle(run,'skipped','已错过计划时间，按任务设置跳过。',now);
        else claims.push(run);
        staged.runs.unshift(run);
        task.lastDueAt=dueAt;
        task.nextAt=occurrence(task.trigger,now,1);
      }
      return claims;
    });
  }
  // Only the native lock handler can mint a cycle. An unlock consumes it,
  // and a new process starts with no cycle to replay following a crash.
  captureLock() {this.unlockKey=randomUUID();return this.unlockKey;}
  event(eventId) {
    if (!eventId || eventId!==this.unlockKey) return Promise.resolve([]);
    this.unlockKey=null;
    return this.transaction((data,edit) => {
      if (!data.tasks.some(task=>task.trigger.type==='unlock' && task.state==='active' && !task.needsBinding)) return [];
      const staged=edit(), now=this.now(), claims=[];
      for (const task of staged.tasks) {
        if (task.trigger.type!=='unlock' || task.state!=='active' || task.needsBinding) continue;
        const run=newRun(task,'event',now,now);
        if (staged.runs.some(row=>row.taskId===task.id && open(row)))
          settle(run,'skipped','上一轮尚未结束，已跳过这次解锁。',now);
        else claims.push(run);
        staged.runs.unshift(run);
      }
      return claims;
    });
  }
  begin(id) {
    return this.transaction((data,edit) => {
      const item=data.runs.find(r=>r.id===id);
      if (!item || item.status!=='claimed') return null;
      const task=getTask(data,item.taskId),run=edit().runs.find(r=>r.id===id);
      if (task.state!=='active' || task.needsBinding || (item.source==='webhook' &&
          (task.trigger.type!=='webhook' || !data.webhookBindings[task.webhookBindingId]))) {
        settle(run,'cancelled','执行前任务已停用。',this.now());return null;
      }
      run.status='running';run.startedAt=this.now();
      return {task,run};
    });
  }
  link(id,{chatId,replyId}) {
    return this.transaction((data,edit) => {
      const item=data.runs.find(r=>r.id===id);
      if (!item || !open(item)) return item || null;
      const chat=requiredId(chatId),reply=reference(replyId) || null;
      if (item.chatId && item.chatId!==chat || item.replyId && reply && item.replyId!==reply)
        throw new Error('本次运行已关联其他对话。');
      const row=edit().runs.find(r=>r.id===id);
      row.chatId=chat;row.replyId=reply || row.replyId;
      return row;
    });
  }
  finish(id,result) {
    return this.transaction((data,edit) => {
      const item=data.runs.find(r=>r.id===id);
      if (!item || !open(item)) return item || null;
      if (!finalStates.includes(result?.status)) throw new Error('无效的运行结果。');
      const row=edit().runs.find(r=>r.id===id);
      row.chatId=reference(result.chatId) || row.chatId;
      row.replyId=reference(result.replyId) || row.replyId;
      settle(row,result.status,result.detail,this.now());
      return row;
    });
  }
  async recover(lookup=async()=>null) {
    // Lookup can read the shared conversation store. Never acquire its queue
    // while holding a schedule transaction (backups take the reverse order).
    const candidates=await this.transaction(data => data.runs.filter(open));
    for (const row of candidates) {
      const saved=await lookup(row);
      await this.finish(row.id,saved || {status:'interrupted',detail:'应用上次退出时本轮尚未完成，可手动重新运行。'});
    }
  }
  clear(scope) {
    return this.transaction((data,edit) => {
      if (!['all','all-content','history'].includes(scope)) throw new Error('未知的清理范围。');
      const staged=edit();
      if (scope==='history') {
        if (data.runs.some(open)) throw new Error('请等待计划任务结束后再清理记录。');
        staged.runs=[];
      } else Object.assign(staged,blank());
    });
  }
  forgetChat(chatId) {
    return this.transaction((data,edit)=>{
      const runs=data.runs.filter(row=>row.chatId!==chatId && 'schedule-'+row.id!==chatId);
      if (runs.length!==data.runs.length) edit().runs=runs;
    });
  }
  exportPortable(protectedIds=new Set()) {return this.transaction(data => portableRows(data,protectedIds));}
  importPortable(prepared) {
    return this.transaction((data,edit) => {
      // Only the backup journal supplies an already mapped chat ID here.
      const normalized=preparePortable(prepared,new Map((prepared?.runs ?? []).filter(r=>r.chatId).map(r=>[r.chatId,r.chatId])));
      const known=new Map(data.tasks.map(t=>[t.id,t]));
      const imported=normalized.tasks.filter(task=>!known.has(task.id));
      if (data.tasks.length+imported.length>maxTasks) throw new Error('恢复后将超过 256 个计划任务。');
      const runIds=new Set(data.runs.map(r=>r.id));
      const records=normalized.runs.filter(r=>!runIds.has(r.id) && (!known.has(r.taskId) || known.get(r.taskId).imported));
      if (imported.length || records.length) {
        const staged=edit();
        staged.tasks.push(...imported);
        staged.runs=[...staged.runs,...records].sort((a,b)=>b.createdAt-a.createdAt);
      }
      return {tasks:imported.length,runs:records.length};
    });
  }
}

function portableRows(data,protectedIds) {
  const visible=data.runs.filter(row=>!protectedIds.has(row.chatId) && !protectedIds.has('schedule-'+row.id));
  const visibleIds=new Set(visible.map(row=>row.id));
  return {tasks:data.tasks.map(({id,name,prompt,harness,trigger,missed})=>({id,name,prompt,harness,trigger,missed})),
    runs:visible.map(({id,taskId,taskName,source,dueAt,status,detail,createdAt,startedAt,finishedAt,chatId,replyId,timezone,retryOf})=>
      ({id,taskId,taskName,source,dueAt,status,detail,createdAt,startedAt,finishedAt,chatId,replyId,timezone,
        ...(visibleIds.has(retryOf) && {retryOf})}))};
}
function preparePortable(data,chatIds=new Map(),protectedIds=new Set()) {
  if (!data) return {tasks:[],runs:[]};
  if (!Array.isArray(data.tasks) || data.tasks.length>maxTasks || !Array.isArray(data.runs) || data.runs.length>maxRuns)
    throw new Error('备份中的计划任务或记录数量无效。');
  const ids=new Set(),runIds=new Set();
  const tasks=data.tasks.map(row=>{
    const id=requiredId(row?.id);
    if (ids.has(id)) throw new Error('备份中有重复的计划任务。');
    ids.add(id);
    const content=definition({name:row.name,prompt:row.prompt,harness:row.harness,trigger:row.trigger,missed:row.missed});
    return {...content,id,revision:randomUUID(),manualKey:randomUUID(),state:'paused',needsBinding:true,imported:true,nextAt:null,lastDueAt:null};
  });
  const stamp=value=>Number.isSafeInteger(value) && value>=0 && value<=8640000000000000 ? value : null;
  const runs=data.runs.filter(r=>!protectedIds.has(r?.chatId) && !protectedIds.has('schedule-'+r?.id)).map(r=>{
    const id=requiredId(r?.id),taskId=requiredId(r.taskId);
    if (!ids.has(taskId) || runIds.has(id) || !['manual','timer','event','webhook'].includes(r.source))
      throw new Error('备份中的计划运行引用无效。');
    runIds.add(id);
    const chatId=reference(chatIds.get(r.chatId)) || null;
    let timezone;
    if (r.timezone) {try {clock(r.timezone);timezone=r.timezone;} catch { /* Old backups may omit the occurrence time zone. */ }}
    return {id,taskId,taskName:text(r.taskName,120,true),source:r.source,dueAt:stamp(r.dueAt),createdAt:stamp(r.createdAt) ?? 0,
      status:finalStates.includes(r.status)?r.status:'interrupted',detail:safeDetail(r.detail),startedAt:stamp(r.startedAt),
      ...(timezone && {timezone}),...(r.source==='manual' && r.retryOf && {retryOf:reference(r.retryOf)}),
      finishedAt:stamp(r.finishedAt),chatId,replyId:chatId ? reference(r.replyId) || null : null};
  });
  const records=new Map(runs.map(run=>[run.id,run]));
  for (const run of runs) {
    const prior=records.get(run.retryOf);
    if (!prior || prior.id===run.id || prior.taskId!==run.taskId || !['failed','interrupted'].includes(prior.status)) delete run.retryOf;
  }
  return {tasks,runs};
}

module.exports={Schedules,preparePortable};

'use strict';

const {projectAccess,callProjectTool,identifier}=require('./cli-project-threads.cjs');
const {randomUUID}=require('node:crypto');
const {redact}=require('../renderer/context-handoff.js');

// ZCode appControl uses sess_* references and an operation (session, command)
// for each wait. Only expose this user turn's receipts, never CLI session IDs
// or general workspace, project or conversation management.
const unavailable = {ok:false,error:{code:'forbidden',message:'Only the project chats delegated in this turn are available.'}};
const ok = result => ({ok:true,result});
const states = {done:'completed',error:'failed',cancelled:'interrupted',interrupted:'interrupted',running:'running',
  approval:'needs_attention',question:'needs_attention',missing:'unknown',unknown:'unknown'};
const idOf = value => typeof value === 'string' && /^sess_[\w-]{1,200}$/.test(value) ? value.slice(5) : undefined;
const only = (object,...keys) => object && typeof object==='object' && !Array.isArray(object) &&
  Object.keys(object).every(key=>keys.includes(key));
const inputs = new Map([
  ['appControl/listProjects',['query','limit','cursor']],
  ['appControl/listSessions',['project','query','limit','cursor','archived']],
  ['appControl/createSession',['project','prompt','requestId']],
  ['appControl/sendToSession',['session','sessionId','prompt','requestId']],
  ['appControl/waitSessions',['operations','mode','timeoutMs']],
  ['appControl/readSession',['session','sessionId','view','limit','cursor']],
]);

function zcodeProjectTools(paths,request) {
  const access = projectAccess(paths,request);
  if (!paths.interactiveApprovals || paths.harnessVersion !== '0.18.0' ||
      !identifier(access?.projectId) || !identifier(request.runId)) return;
  const project = {kind:'app',projectId:access.projectId};
  // ZCode 0.18 requires an absolute-looking workspace reference even for
  // app sessions. This opaque per-turn alias is never opened on disk.
  const epoch = randomUUID();
  const workspacePath = '/__cognix_project__/'+epoch;
  const searchScope = {scopes:[{...project,scope:'project'}],unavailableSources:[]};
  const sameProject = ref => only(ref,'kind','projectId') && ref.kind==='app' && ref.projectId===project.projectId;
  function target(input) {
    const ref = input?.session;
    if (ref!=null && (!only(ref,'kind','workspacePath','project','sessionId') ||
        ref.kind!=='app' || ref.workspacePath!==workspacePath || ref.project && !sameProject(ref.project) ||
        input.sessionId!=null && input.sessionId!==ref.sessionId)) return;
    return idOf(input?.sessionId ?? ref?.sessionId);
  }
  const session = row => ({kind:'app',workspacePath,project,sessionId:'sess_'+row.chatId});
  const operation = row => ({session:session(row),sessionId:session(row).sessionId,commandId:row.replyId});
  const summary = row => ({session:session(row),title:row.prompt?.slice(0,120) || 'CogniX',
    status:row.status==='running'?'running':states[row.status]==='unknown'?'unknown':
      states[row.status]==='needs_attention'?'needs_attention':'idle',availableActions:['readSession']});
  let revision = 0;
  async function handle(method,params,active) {
    const {input,callId} = params || {};
    if (!active() || !identifier(callId) || !inputs.has(method) || !only(input,...inputs.get(method)) ||
        input.project!=null && !sameProject(input.project) ||
        input.limit!=null && (!Number.isSafeInteger(input.limit) || input.limit<1) ||
        input.query!=null && typeof input.query!=='string') return unavailable;
    const call = (name,args)=>callProjectTool(access,name,args,callId,active);
    if (method==='appControl/listProjects' || method==='appControl/listSessions') {
      const {threads} = await call('cognix_wait_threads',{timeoutMs:0});
      if (!threads) return unavailable;
      if (method==='appControl/listProjects') {
        const title = redact(access.projectName || project.projectId);
        return ok({projects:input.cursor || input.query && !title.includes(input.query) ? [] : [{project,title}],searchScope});
      }
      if (input.cursor || input.archived==='only') return ok({sessions:[],searchScope});
      return ok({sessions:threads.map(summary).filter(s=>!input.query || s.title.includes(input.query))
        .slice(0,input.limit ?? 4),searchScope});
    }
    if (method==='appControl/createSession' || method==='appControl/sendToSession') {
      const create = method==='appControl/createSession', chatId = target(input);
      if (!identifier(input.requestId) || (create ? !sameProject(input.project) : !chatId)) return unavailable;
      const {threads} = create ? await call('cognix_create_thread',{prompt:input.prompt}) :
        await call('cognix_send_to_thread',{chatId,prompt:input.prompt});
      if (threads?.length!==1 || threads[0].status==='missing') return unavailable;
      const [row] = threads;
      return ok({requestId:input.requestId,session:session(row),operation:operation(row),
        ...(create ? {creation:'created',firstInput:'accepted'} : {admission:'accepted'}),delivery:'start_now'});
    }
    if (method==='appControl/waitSessions') {
      const ops = input.operations;
      if (!Array.isArray(ops) || !ops.length || ops.length>4 || !['any','all'].includes(input.mode) ||
          input.timeoutMs!=null && !Number.isSafeInteger(input.timeoutMs) ||
          !ops.every(op=>only(op,'session','sessionId','commandId') && target(op) && identifier(op.commandId))) return unavailable;
      const {threads} = await call('cognix_wait_threads',{timeoutMs:Math.min(input.timeoutMs ?? 30000,120000)});
      const rows = ops.map(op=>threads?.find(row=>row.chatId===target(op) && row.replyId===op.commandId));
      if (rows.some(row=>!row) || new Set(rows).size!==rows.length) return unavailable;
      revision++;
      const operations = rows.map(row=>({operation:operation(row),epoch,revision,
        status:states[row.status] || 'unknown',...(states[row.status]==='needs_attention' && {attention:{kind:row.status}})}));
      const settled = item=>!['unknown','running'].includes(item.status);
      const finished = input.mode==='any' ? operations.some(settled) : operations.every(settled);
      return ok({status:finished?'completed':operations.some(item=>item.status==='unknown')?'unknown':'timed_out',operations});
    }
    if (method==='appControl/readSession') {
      const chatId = target(input);
      if (!chatId || !['summary','messages'].includes(input.view)) return unavailable;
      const {threads} = input.view==='summary' ? await call('cognix_wait_threads',{timeoutMs:0}) :
        await call('cognix_read_thread',{chatId});
      const row = threads?.find(item=>item.chatId===chatId);
      if (!row || row.status==='missing') return unavailable;
      if (input.view==='summary') return ok({view:'summary',summary:summary(row)});
      const messages = [{id:'q_'+row.replyId,role:'user',text:row.prompt}];
      if (row.status==='done' && row.text) messages.push({id:row.replyId,role:'assistant',text:row.text+(row.truncated?'\n[…]':'')});
      const start = input.cursor ? messages.findIndex(m=>m.id===input.cursor)+1 : 0;
      if (input.cursor && !start) return unavailable;
      const page = messages.slice(start,start+(input.limit ?? 50));
      return ok({view:'messages',session:session(row),messages:page,
        ...(page.length && start+page.length<messages.length && {nextCursor:page.at(-1).id})});
    }
    return unavailable;
  }
  return {handle};
}

module.exports = {zcodeProjectTools};

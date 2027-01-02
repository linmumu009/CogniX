'use strict';

const {toolsFor,projectAccess,callProjectTool,identifier}=require('./cli-project-threads.cjs');
const {isDeepStrictEqual}=require('node:util');

// Claude's SDK MCP requests are nested in the existing control channel. No
// external MCP process or socket, and no grant survives this CLI process.
function claudeProjectTools(paths,request) {
  const access = projectAccess(paths,request);
  if (!access || !paths.interactiveApprovals ||
      !['2.1.345','2.1.348','2.1.352','2.1.354','2.1.358'].includes(paths.harnessVersion)) return;
  const projectTools=toolsFor(access);
  const pending = new Map();
  // SDK control frames have no session ID of their own. Bind each invocation
  // to the matching top-level tool_use, including the approved arguments.
  const uses = new Map();
  function observe(message) {
    if (!Array.isArray(message?.content)) return;
    for (const part of message.content) {
      if (part?.type!=='tool_use' || !identifier(part.id) || uses.has(part.id) || uses.size>=24 ||
          !projectTools.some(t=>'mcp__cognix__'+t.name===part.name)) continue;
      uses.set(part.id,{name:part.name,input:part.input,allowed:request.approvalMode==='claude-full-access'});
    }
  }
  function permission(op) {
    const use = uses.get(op.tool_use_id);
    if (!use || use.asked || use.name!==op.tool_name || !isDeepStrictEqual(op.input,use.input)) return;
    use.asked = true;
    use.allowed = false;
    return decision=>{if (decision==='allow') use.allowed=true; else uses.delete(op.tool_use_id);};
  }
  let initialized = false;
  async function handle(frame,active,respond) {
    const id = frame.request_id;
    const message = frame.request.message;
    const {method,params} = message || {};
    const envelope = {jsonrpc:'2.0',...(message?.id != null && {id:message.id})};
    const reply = result=>respond(id,{mcp_response:{...envelope,result}});
    const reject = ()=>respond(id,{mcp_response:{...envelope,error:{code:-32601,message:'Project operation unavailable'}}});
    if (message?.jsonrpc!=='2.0' || frame.parent_tool_use_id || frame.request.parent_tool_use_id ||
        pending.has(id) || pending.size>=8) return reject();
    if (method==='initialize' && identifier(params?.protocolVersion)) {
      initialized = true;
      return reply({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'cognix',version:'1.0.0'}});
    }
    if (!initialized) return reject();
    if (method==='notifications/initialized' || method==='ping') return reply({});
    if (method==='tools/list') return reply({tools:projectTools});
    if (method!=='tools/call' || message.id==null || !active()) return reject();
    const toolId = params?._meta?.['claudecode/toolUseId'];
    const use = uses.get(toolId);
    if (!use?.allowed || use.name!=='mcp__cognix__'+params.name || !isDeepStrictEqual(params.arguments,use.input))
      return reject();
    uses.delete(toolId);
    pending.set(id,true);
    const live = ()=>pending.get(id) && active();
    try {
      const data = await callProjectTool(access,params.name,params.arguments,toolId,live);
      if (live()) reply({content:[{type:'text',text:JSON.stringify(data)}],isError:Boolean(data.error)});
    } finally {pending.delete(id);}
  }
  return {handle,observe,permission,cancel(id) {if (pending.has(id)) pending.set(id,false);}};
}

module.exports = {claudeProjectTools};

'use strict';

const http = require('node:http');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const commandCases = ['ALLOW','DENY','DENYAGAIN','EXPIRE','NEVER','GALLOW','GDENY','SCHEDULE','TEMPORARYAPPROVAL','FULL'];

// Supply model responses to the official Codex executable. It must run its
// own tools and return the actual result before we issue the next instruction.
async function taskProvider({gateChild = false,review,planBeforeApproval = true,gateApprovedReply = false} = {}) {
  const model = 'gpt-5.4', apiKey = 'qa-' + randomUUID();
  const calls = [], counts = new Map(), errors = [], gates = new Map();
  let revoked = false, denied = 0;
  const server = http.createServer(async (req,res) => {
    try {
      if (revoked || req.headers.authorization !== 'Bearer '+apiKey) {
        denied++;
        return res.writeHead(401,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'Test credential expired'}}));
      }
      if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end();
      const body = [];
      for await (const chunk of req) body.push(chunk);
      const input = JSON.parse(Buffer.concat(body));
      const userText = input.input.filter(row => row.role === 'user').map(row =>
        typeof row.content === 'string' ? row.content : row.content.map(part => part.text || '').join('')).join('\n');
      const scenario = [...userText.matchAll(/TASKCASE_([A-Z]+)/g)].at(-1)?.[1];
      const reviewText = review?.(input);
      if (!scenario && !reviewText) throw new Error('No task test marker in the user input.');
      if (reviewText) {
        const response = {object:'response',id:'review_'+randomUUID(),model:input.model,status:'completed',
          output:[{type:'message',id:'review_msg',role:'assistant',status:'completed',
            content:[{type:'output_text',text:reviewText,annotations:[]}]}]};
        res.writeHead(200,{'content-type':'text/event-stream'});
        res.end(['response.output_item.done','response.completed'].map(type => 'event: '+type+'\ndata: '+
          JSON.stringify({type,item:response.output[0],response,output_index:0})+'\n\n').join(''));
        return;
      }
      const count = (counts.get(scenario) || 0) + 1;
      counts.set(scenario,count);
      const tools = input.tools.map(item => item.name);
      const outputs = input.input.filter(row => row.type === 'function_call_output');
      const call = {scenario,count,tools,outputs,userText,model:input.model,effort:input.reasoning?.effort};
      calls.push(call);
      const commandTurn = planBeforeApproval ? 2 : 1;
      if ((['WAIT','CANCEL','ASK','REVIEWB','BACKGROUND'].includes(scenario) && count === 1) ||
          (gateChild && scenario === 'CHILD' && count === 1) ||
          (scenario === 'ALLOW' && (count === commandTurn || (gateApprovedReply && count === commandTurn+1))) ||
          (scenario === 'FAIL' && count === 2)) {
        await new Promise(resolve => {gates.set(scenario,resolve);res.once('close',resolve);});
        gates.delete(scenario);
        if (res.destroyed) return;
      }
      if ((scenario === 'FAIL' && count === 2) || (scenario === 'BACKGROUND' && count === 1)) {
        res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'TASK_GATEWAY_REJECTED'}}));
        return;
      }
      const id = randomUUID();
      const fn = (name,args) => {
        if (!tools.includes(name)) throw new Error('Harness did not offer '+name+' (offered '+tools.join(', ')+')');
        return {type:'function_call',name,call_id:'call_'+id,id:'fc_'+id,status:'completed',arguments:JSON.stringify(args)};
      };
      let item;
      if (scenario === 'REVIEWA' && count === 1) {
        const patch = '*** Begin Patch\n*** Update File: shared.txt\n@@\n-task_seed\n+task_from_A\n*** End Patch';
        const tool=input.tools.find(t => t.name === 'apply_patch');
        if (!tool) throw new Error('apply_patch not offered: '+tools.join(', '));
        item = tool.type === 'custom' ? {type:'custom_tool_call',name:tool.name,call_id:'call_'+id,id:'ct_'+id,
          status:'completed',input:patch} : fn(tool.name,{input:patch});
      } else if (((planBeforeApproval && commandCases.includes(scenario)) || ['FAIL','HEADERPLAN'].includes(scenario)) && count === 1) {
        item = fn('update_plan',{explanation:'核对运行步骤',plan:[{step:'核对测试输出',status:'in_progress'}]});
      } else if (['LOCALREAD','LOCALWRITE','OUTSIDEWRITE'].includes(scenario) && count === 1) {
        // No elevation request. These commands must run under the actual
        // workspace policy, or be denied without creating the outside file.
        const command = {
          LOCALREAD:"Get-Content -LiteralPath './seed.txt'",
          LOCALWRITE:"Set-Content -LiteralPath './copy.txt' -Value (Get-Content -LiteralPath './seed.txt')",
          OUTSIDEWRITE:"Set-Content -LiteralPath '../outside.txt' -Value UNEXPECTED",
        }[scenario];
        const tool = tools.includes('shell_command') ? 'shell_command' : 'exec_command';
        item = fn(tool,{[tool === 'shell_command' ? 'command' : 'cmd']:command});
      } else if (commandCases.includes(scenario) && count === commandTurn) {
        const file = scenario === 'FULL' ? '../cognix-full-access-test.txt' : './cognix-approval-test.txt';
        const command = "Set-Content -LiteralPath '"+file+"' -Value COGNIX_SAFE_APPROVAL; Get-Content -LiteralPath '"+file+"'";
        const tool = tools.includes('shell_command') ? 'shell_command' : 'exec_command';
        item = fn(tool,{[tool === 'shell_command' ? 'command' : 'cmd']:command,
          ...(scenario !== 'FULL' && {sandbox_permissions:'require_escalated',justification:'在本轮临时工作目录写入并读回固定测试标记。'})});
      } else if (['ASK','EXIT','ABORT'].includes(scenario) && count === 1) {
        const questions = [{id:'color',header:'颜色',question:'请选择验收颜色',
          options:[{label:'蓝色',description:'记录为蓝色。'},{label:'绿色',description:'记录为绿色。'}]}];
        if (scenario === 'ASK') questions.push({id:'view',header:'视图',question:'请选择报告视图',
          options:[{label:'明细',description:'逐项展示。'},{label:'摘要',description:'仅显示摘要。'}]});
        item = fn('request_user_input',{questions});
      } else if (scenario === 'SUB' && count === 1) {
        item = fn('spawn_agent',{message:'TASKCASE_CHILD'});
      } else if (scenario === 'SUB' && count === 2) {
        const agent = JSON.parse(outputs.at(-1).output).agent_id;
        if (!agent) throw new Error('Expected a native subagent id from Codex.');
        item = fn('wait_agent',{targets:[agent],timeout_ms:10000});
      } else {
        const note = scenario === 'SCHEDULE' ? ' [cognix-approval-test.txt](cognix-approval-test.txt)' :
          scenario === 'REVIEWB' ? ' [shared.txt](shared.txt)' : '';
        // Codex can request another response when a child completion notice
        // arrives after wait_agent already returned the child's result.
        call.answer = scenario === 'SUB' && calls.some(c=>c.scenario==='SUB' && c.answer) ?
          'SUB_NOTICE_RECEIVED' : scenario+'_FINISHED'+note;
        item = {type:'message',id:'msg_'+id,role:'assistant',status:'completed',content:[{type:'output_text',text:call.answer,annotations:[]}]};
      }
      const response = {object:'response',id:'resp_'+id,model,status:'completed',output:[item],usage:{input_tokens:5,output_tokens:5,total_tokens:10}};
      res.writeHead(200,{'content-type':'text/event-stream'});
      const send = (type,data) => res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n');
      send('response.created',{response:{...response,status:'in_progress',output:[]}});
      send('response.output_item.added',{output_index:0,item:item.type === 'message' ? {...item,content:[],status:'in_progress'} :
        item.type === 'custom_tool_call' ? {...item,input:'',status:'in_progress'} : {...item,arguments:'',status:'in_progress'}});
      if (item.type === 'message') send('response.output_text.delta',{item_id:item.id,output_index:0,content_index:0,delta:item.content[0].text});
      else if (item.type === 'custom_tool_call') send('response.custom_tool_call_input.delta',{item_id:item.id,output_index:0,delta:item.input});
      else send('response.function_call_arguments.delta',{item_id:item.id,output_index:0,delta:item.arguments});
      send('response.output_item.done',{output_index:0,item});
      send('response.completed',{response}); res.end();
    } catch (error) {errors.push(error.message);res.destroy();}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return {calls,counts,errors,model,apiKey,baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
    revoke() {revoked=true;}, get denied() {return denied;},
    release(scenario) {gates.get(scenario)?.();},close() {
    server.closeAllConnections();return new Promise(resolve => server.close(resolve));
  }};
}
module.exports = {taskProvider};

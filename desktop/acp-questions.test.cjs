'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {launchAcpMediaTurn} = require('./acp-media-turn.cjs');
const {acpForm,qwenQuestions} = require('./acp-questions.cjs');

const questions = [{header:'Format',question:'Select a file format',multiSelect:false,
  options:[{label:'txt',description:'Text'},{label:'pdf',description:'PDF'}]}];
const options = [{kind:'allow_once',optionId:'proceed_once',name:'Submit'},{kind:'reject_once',optionId:'cancel',name:'Cancel'}];
const call = {kind:'think',toolCallId:'ask-1',rawInput:{questions},
  _meta:{toolName:'ask_user_question',qwenInteractionKind:'user_question',qwenQuestions:questions}};
const qwen = {jsonrpc:'2.0',id:0,method:'session/request_permission',params:{sessionId:'live',options,toolCall:call}};
const single = {type:'string',title:'Format',oneOf:[{const:'txt',title:'Text'},{const:'pdf',title:'PDF'}]};
const many = {type:'array',title:'Colors',minItems:1,maxItems:2,items:{anyOf:[{const:'red',title:'Red'},{const:'blue',title:'Blue'}]}};
const form = {jsonrpc:'2.0',id:'request',method:'elicitation/create',params:{sessionId:'live',mode:'form',toolCallId:'ask-1',
  message:'Answer Questions',requestedSchema:{type:'object',properties:{q0:single,q1:many},required:['q0','q1']}}};

async function fixture(t,packet,interact,{interactive=true,agentName='qwen-code',updates=[]}={}) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(),'cognix-acp-question-'));
  t.after(()=>fs.rm(cwd,{recursive:true,force:true,maxRetries:3}));
  const script = [
    "const send = x=>process.stdout.write(JSON.stringify(x)+'\\n');",
    "const update = (update,sessionId='live')=>send({method:'session/update',params:{sessionId,update}});",
    "require('node:readline').createInterface({input:process.stdin}).on('line',line=>{",
    "  const p=JSON.parse(line);require('node:fs').appendFileSync('wire',line+'\\n');",
    "  if (p.method==='initialize') send({id:1,result:{protocolVersion:1,agentInfo:{name:"+JSON.stringify(agentName)+"}}});",
    "  else if (p.method==='session/new') send({id:2,result:{sessionId:'live'}});",
    "  else if (p.method==='session/prompt') {",
    "    for(const u of "+JSON.stringify(updates)+")update(u);",
    "    send("+JSON.stringify(packet)+");",
    "  } else if(p.id==="+JSON.stringify(packet.id)+"){",
    "    update({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'OK'}});",
    "    send({id:3,result:{stopReason:'end_turn'}});",
    "  }",
    "});",
  ].join('\n');
  await fs.writeFile(path.join(cwd,'agent'),script);
  const events=[];
  let assertion;
  const turn = launchAcpMediaTurn({executable:process.execPath,env:process.env,interactiveApprovals:interactive},
    {prompt:'test'},cwd,event=>{
      events.push(event);
      if (event.type !== 'request') return;
      try {
        const respond = (decision,answers)=>turn.control({type:'respond',requestId:event.requestId,decision,answers});
        interact(event,respond);
      } catch(error) {assertion=error;void turn.stop();}
    },[],async child=>child.kill(),{command:'agent',agentName,desktopApprovals:interactive,label:'Test',
      promptBlocks:()=>[{type:'text',text:'Question'}]});
  const timeout=setTimeout(()=>turn.stop(),5000);
  try {await turn.closed;} finally {clearTimeout(timeout);}
  if (assertion) throw assertion;
  assert.equal(events.at(-1).type,'done',JSON.stringify(events.at(-1)));
  const wire=(await fs.readFile(path.join(cwd,'wire'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  return {events,caps:wire[0].params.clientCapabilities,response:wire.at(-1)};
}

test('Qwen 0.x Submit carries indexed answers. Ordinary approval and duplicate answers cannot submit questions',async t=>{
  const {events,response}=await fixture(t,qwen,(event,respond)=>{
    assert.equal(event.kind,'question');
    assert.deepEqual(event.decisions,['answer','cancel']);
    assert.throws(()=>respond('allow'));
    assert.throws(()=>respond('answer',{foo:'txt'}));
    respond('answer',{answer_0:'pdf'});
    assert.throws(()=>respond('answer',{answer_0:'txt'}));
  });
  assert.equal(response.id,0);
  assert.deepEqual(response.result,{outcome:{outcome:'selected',optionId:'proceed_once'},answers:{0:'pdf'}});
  assert.deepEqual(events.filter(e=>e.type==='requestResolved').map(e=>e.outcome),['answer']);
  assert.deepEqual(qwenQuestions(call,options).respond({decision:'cancel'}),{outcome:{outcome:'cancelled'}});
  assert.equal(qwenQuestions(call,[...options,{kind:'allow_always',optionId:'always'}]),undefined);
  assert.equal(qwenQuestions({...call,kind:'execute'},options),undefined);
});

test('Qwen preview uses typed ACP forms and can decline, cancel or send exactly one validated response',async t=>{
  for (const [decision,result] of [['deny',{action:'decline'}],['cancel',{action:'cancel'}],
    ['answer',{action:'accept',content:{q0:'pdf',q1:['blue','red']}}]]) {
    const {caps,response}=await fixture(t,form,(event,respond)=>{
      assert.equal(event.kind,'question');
      assert.deepEqual(event.decisions,['answer','deny','cancel']);
      assert.equal(event.questions[1].multiSelect,true);
      assert.throws(()=>respond('allow'));
      assert.throws(()=>respond('answer',{field_0:'PDF',field_1:['Red','Red']}));
      assert.throws(()=>respond('answer',{field_0:'exe',field_1:['Red']}));
      respond(decision,{field_0:'PDF',field_1:['Blue','Red']});
    });
    assert.deepEqual(caps,{elicitation:{form:{}}});
    assert.deepEqual(response.result,result);
  }
});

test('Legacy Qwen fallbacks, disabled UI, other sessions and URL elicitation never become approvals',async t=>{
  const fallback={...qwen,params:{...qwen.params,toolCall:{...call,_meta:{qwen:{toolName:'AskUserQuestion'}}}}};
  const ambiguous={...qwen,params:{...qwen.params,toolCall:{title:'Choose a scope'},options:[
    ...options,{kind:'allow_once',optionId:'different_scope'}]}};
  for (const [packet,interactive] of [[fallback,true],[ambiguous,true],[qwen,false],[form,false],
    [{...form,params:{...form.params,sessionId:'stale'}},true],
    [{...form,params:{...form.params,mode:'url',url:'https://example.test'}},true]]) {
    const {caps,response,events}=await fixture(t,packet,()=>assert.fail('unexpected request'),{interactive});
    if (!interactive) assert.deepEqual(caps,{});
    assert.ok(events.some(e=>e.type==='status'));
    if (packet.method==='elicitation/create') assert.equal(response.error.code,-32602);
    else assert.deepEqual(response.result,{outcome:{outcome:'cancelled'}});
  }
});

test('Optional ACP fields stay omitted and unchecked or unsupported data cannot enter the response',()=>{
  const create = properties=>acpForm({...form.params,requestedSchema:{type:'object',properties}});
  const fields=create({count:{type:'integer',minimum:1,maximum:5},enabled:{type:'boolean'},
    note:{type:'string',maxLength:4},optional:{type:'string',enum:['A','B'],default:'B'}});
  assert.ok(fields.preview.every(q=>q.optional));
  const send = answers=>fields.respond({decision:'answer',answers});
  assert.deepEqual({...send({field_0:'3',field_1:'否',field_2:'test',field_3:''}).content},{count:3,enabled:false,note:'test'});
  for (const answers of [{field_0:'7'},{field_0:'1.1'},{field_1:'OK'},{field_2:'length'},{extra:'value'}]) assert.throws(()=>send(answers));
  for (const properties of [{password:{type:'string'}},{a:{type:'string',pattern:'.*'}},
    {x:{type:'object'}},{x:{type:'string',enum:['same','same']}},{constructor:{type:'integer'}}]) assert.equal(create(properties),undefined);
  assert.equal(acpForm(form.params,{contains:()=>true}),undefined);
});

test('ACP plan snapshots replace the same checklist, Gemini tool counts remain separate and require approval',async t=>{
  const update = (content,status)=>({sessionUpdate:'plan',entries:[{content,status,priority:'high'}]});
  const toolCall={toolCallId:'write_todos__write_todos_1',kind:'other',title:'Set 3 todo(s)'};
  const packet={...qwen,params:{...qwen.params,toolCall}};
  const {events,response}=await fixture(t,packet,(event,respond)=>{
    assert.equal(event.kind,'approval');
    assert.throws(()=>respond('answer',{value:'allow'}));
    respond('deny');
  },{agentName:'gemini-cli',updates:[update('Original','pending'),update('Replaced','completed'),
    {sessionUpdate:'plan',entries:[]},{sessionUpdate:'tool_call',...toolCall}]});
  const steps=events.filter(e=>e.kind==='plan');
  assert.deepEqual(steps.map(e=>e.status),['running','done','done','running']);
  assert.equal(steps[0].id,steps[1].id);
  assert.equal(steps[1].id,steps[2].id);
  assert.doesNotMatch(steps[1].detail,/Original/);
  assert.match(steps[1].detail,/Replaced/);
  assert.equal(steps[2].detail,'');
  assert.equal(steps[3].title,toolCall.title);
  assert.equal(response.result.outcome.optionId,'cancel');
});

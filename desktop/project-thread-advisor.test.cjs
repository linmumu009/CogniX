'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {EventEmitter,once}=require('node:events');
const {advise,cancel,validate,roster}=require('./project-thread-advisor.cjs');
const {generate}=require('./thread-planning-model.cjs');
const routing=require('../renderer/project-thread-routing.js');
const {parse,limits,agents}=require('../renderer/project-thread-intent.js');
const t=(zh,en)=>en;
const options=['codex','claude','qwen'].map(harness=>({harness,model:'',providerId:'',providerRevision:''}));
const proposal={tasks:[{route:'R1',prompt:'Draft'},{route:'R2',prompt:'Review',after:[1]}]};
const planner={providerId:'sensitive-provider',providerRevision:'rev',model:'planner'};
const source={id:'chat',headId:null,projectId:'project',messages:[{text:'Secret transcript'}],...options[0]};
const rosterRows=Object.values(agents).map(id=>({id,version:'1.0.0',available:true,cognixInstalled:true}));
const brief='新开两个项目线程，用不同的智能体，你来分工，不要 Antigravity';
const request={brief,options,source:options[0],headId:null,planner,textOnly:false,requestId:'job'};
const args=(tasks=proposal.tasks,rules={})=>validate({tasks},options,rules,t);

test('only explicit project collaboration can open a proposal, with no command in its payload',()=>{
  for (const example of ['刚才提到过协作吗','请翻译“帮我开三个项目线程”','假如新开三个项目线程，费用如何',
    '帮我新开两个线程，一个负责接收消息，一个写入数据库','新开两个项目线程，先别发',
    'Create two threads to write to a queue','I was told to “open a new project chat”.','/explain /team anything',
    '想一想如何新建三个独立对话','先讨论一下，帮我新开三个项目线程',
    '帮我写个项目，必要时可以让 Codex 帮忙','别帮我开三个项目线程','请不要新开三个项目对话'])
    assert.equal(parse(example),null,example);
  assert.equal(parse('/team 帮我安排').suggest,true);
  assert.equal(parse('/team').confirm,true);
  assert.equal(parse(brief).suggest,true);
  assert.deepEqual(parse(brief).exclude,['antigravity']);
  assert.equal(parse(brief).count,2);
  assert.deepEqual(parse('让 Codex 写提纲，Claude Code 核对数据，帮我新开两个独立对话').tasks.map(x=>x.prompt),['写提纲','核对数据']);
  const same=parse('新建两个线程，用同一个智能体、不同模型，分别问问他是谁。');
  assert.ok(same.sameAgent && !same.distinct && same.requirePlan && same.prompt==='你是谁？');
  assert.equal(same.modelRule,'different');
  assert.equal(parse('新建两个线程，用不同智能体、同一个模型，分别问问他是谁。').modelRule,'same');
  assert.equal(limits('新开三个线程，使用不同供应商').providerRule,'different');
  assert.deepEqual(limits('Open two project chats, use the same model, different agents, excluding Antigravity'),
    {count:2,modelRule:'same',distinct:true,exclude:['antigravity']});
  assert.deepEqual(limits('新开两个对话，问“不要 Codex，用同一个模型”'),{count:2});
});

test('mixed routing and task clauses retain the complete brief while quoted comparisons stay literal',()=>{
  for (const text of ['请开三个线程，用不同的智能体各自检查这个项目，再统一回答我',
    '新建三个线程，用不同智能体查资料，不要 Anti-Gravity','开三个线程，让三个不同的模型轮流回答问题']) {
    const intent=parse(text);
    assert.ok(intent?.suggest && intent.confirm && intent.count===3 && !intent.prompt,text);
    assert.equal(intent.brief,text);
  }
  assert.deepEqual(limits('用不同的智能体，不要 Anti-Gravity').exclude,['antigravity']);
  for (const end of ['','，排除千问']) {
    const intent=parse('新建两个线程，分别问“用不同智能体有啥好处”'+end);
    assert.equal(intent.prompt,'用不同智能体有啥好处');
    assert.ok(!intent.distinct && !intent.suggest);
  }
  for (const [text,required] of [
    ['让 Codex 和 Claude Code 分工写计划和代码',['codex','claude']],
    ['请让 Codex、Claude Code 和千问分别审查文档',['codex','claude','qwen']],
    ['Have Qwen Code and Claude Code independently review this application.',['qwen','claude']],
  ]) {
    const intent=parse(text);
    assert.ok(intent?.suggest && intent.distinct && intent.count===required.length);
    assert.deepEqual(intent.required,required);
  }
  for (const s of ['我觉得让 Codex 和千问分工是个好主意','不要让 Codex 和 Claude Code 分工写计划',
    '请翻译“让 Codex 和 Claude Code 分工写计划和代码”','开三个线程训练模型']) assert.equal(parse(s),null,s);
});

test('proposal tools accept only existing aliases, plain messages, explicit assignments and earlier dependencies',()=>{
  assert.deepEqual(args(),{tasks:[{prompt:'Draft'},{prompt:'Review',after:[1]}],indices:[0,1]});
  const a=proposal.tasks[0],b=proposal.tasks[1];
  for (const bad of [null,[],[a,b,a,b,a],[a,{...b,after:[1,1]}],[a,{...b,after:[2]}],
    [a,{...b,after:[3]}],[a,{...b,after:[0]}],[{...a,after:[1]}],[a,{...b,after:'1'}]])
    assert.throws(()=>args(bad));
  for (const change of [{route:'R4'},{route:'R01'},{route:'Codex'},{prompt:'/run'},{prompt:'  '},{prompt:'x'.repeat(8001)},
    {role:[]},{files:['secret']},{material:'secret'},{model:'x'},{command:'ls'},{stage:['research']},{stage:'__proto__'},
    {approvalMode:'full'},{folder:'x'},{providerId:'x'},{prompt:'x\0'}])
    assert.throws(()=>args([{...a,...change}]));
  for (const rules of [{sameAgent:true},{modelRule:'different'},{count:3},{required:['qwen']},{exclude:['claude']},{isolated:true}])
    assert.throws(()=>args(undefined,rules));
  assert.throws(()=>args([a,a],{distinct:true}));
  assert.throws(()=>validate({...proposal,command:'anything'},options,{},t));
  assert.deepEqual(args([{...a,prompt:'keep token=private'}]).tasks,[{prompt:'keep token=[redacted]'}]);
});

test('discussion of the feature stays in chat while direct dependent work is offered for review',()=>{
  for (const phrase of ['这个项目涉及新开三个线程的逻辑，请帮我检查一下','开两个项目线程的逻辑改一改',
    '我觉得用三个智能体分别研究挺好的','我不同意找三个智能体分别研究','帮我做一个支持用户新建两个对话的界面',
    '请编写一个程序，在这个项目中新建三个线程，分别处理文件','You can use three agents to do different things.',
    'Let users open two project chats in this interface.', 'Users can open two project chats.'])
    assert.equal(parse(phrase),null,phrase);
  for (const phrase of ['开三个线程，第三个核对前两份答复','开三个线程，前两人分别调研，第三人核对前两个人的答复',
    '帮我分别找三个智能体分析一下这个项目','开三个线程，前两个分别查资料，第三个读取前两个的结果做总结'])
    assert.ok(parse(phrase)?.suggest,phrase);
});

test('delegation requests may name people, agents or approval checkpoints without using the word thread',()=>{
  for (const s of ['帮我写一份报告。你可以自行分工，找几个智能体分别研究，最后你来统稿。',
    '你找两个人各自审一遍这份报告，别互相看答案','核数这块另开一个对话交给 Claude，提纲你自己写',
    '新建3个线程，第一个写提纲，第二个写报告，第三个等前两个完成后汇总',
    'Have two different agents independently review the report.'])
    assert.equal(parse(s)?.suggest,true,s);
  assert.deepEqual(limits('你找两个人各自审一遍这份报告，别互相看答案'),{count:2,isolated:true,distinct:true});
  const vendors=parse('找三个不同厂商的模型，独立评审一下这篇论文，最后比较它们的意见。');
  assert.ok(vendors?.suggest && vendors.isolated && vendors.count===3 && vendors.providerRule==='different' && !vendors.distinct);
  assert.equal(parse('找三个不同的智能体并行研究，不要用 Antigravity').exclude[0],'antigravity');
  assert.equal(parse('找3个不同模型，各自写一篇报告').modelRule,'different');
  assert.equal(parse('不要用两个智能体分别研究'),null);
  assert.equal(parse('Use three models from different providers to review this.').providerRule,'different');
  assert.deepEqual(limits('核数这块另开一个对话交给 Claude，提纲你自己写').required,['claude']);
  assert.deepEqual(limits('新建2个线程，不要用 Antigravity 做，排除 ZCode、千问').exclude,['antigravity','zcode','qwen']);
  const rules=limits('先让 Claude Code 写提纲，等我确认后再安排千问写正文');
  assert.ok(rules.firstOnly);
  assert.deepEqual(rules.order,['claude','qwen']);
  assert.equal(parse('先让 Claude Code 写提纲，等我确认后再安排千问写正文').suggest,true);
  const tasks=[{route:'R2',prompt:'outline'},{route:'R3',prompt:'draft'}];
  assert.deepEqual(args(tasks,rules).indices,[1,2]);
  assert.throws(()=>args(tasks.reverse(),rules));
  for (const s of ['不要找两个智能体分别研究','如果让三个智能体分别研究，费用是多少？',
    '请翻译“先让 Claude 写提纲，等我确认后再安排千问写正文”','举例说明找两个智能体分别研究有什么用',
    '帮我招两个人各自写一份求职材料','我们有几个智能体？','请帮我写一份多智能体协作的调研报告',
    'Do not use two agents to review this','请解释多线程和多智能体的区别']) assert.equal(parse(s),null,s);
});

test('provider aliases share one identity, CLI defaults do not prove same model, and routes are chosen as a group',()=>{
  const a={providerId:'owner',model:'first',harness:'codex'};
  const b={providerId:'api:owner:anthropic-messages',model:'second',harness:'claude'};
  const c={providerId:'other',model:'first',harness:'claude'};
  const rows=[a,b];
  assert.equal(routing.issue(rows,{providerRule:'same',modelRule:'different',distinct:true}),'');
  assert.equal(routing.issue(rows,{providerRule:'different'}),'provider-different');
  assert.equal(routing.issue([a,c],{modelRule:'different'}),'model-different');
  assert.equal(routing.issue(options,{modelRule:'same'}),'model-same');
  assert.equal(routing.issue([a,c],{sameAgent:true}),'sameAgent');
  const choices=[{id:'codex',variants:[{key:'a',r:a}]},{id:'claude',variants:[{key:'b',r:b},{key:'c',r:c}]}];
  assert.deepEqual(routing.suggest(choices,{providerRule:'different',modelRule:'same',count:2,distinct:true},'codex'),
    {include:['codex','claude'],modelKeys:['a','c']});
  assert.equal(routing.suggest(choices,{providerRule:'same',modelRule:'same',count:2,distinct:true},'codex'),undefined);
  assert.equal(routing.validInputs([1,3],[1,3]),true);
  assert.equal(routing.validInputs([1,2],[1,3]),false);
});

test('roster rejects non-managed programs and stale or ineligible models, including preview differences',()=>{
  const chat={...source,projectId:'valid'};
  assert.deepEqual(roster(chat,options,rosterRows,[],{},t).agents,['codex','claude','qwen']);
  for (const change of [{available:false},{cognixInstalled:false},{update:{state:'missing'}}])
    assert.throws(()=>roster(chat,options,rosterRows.map(r=>r.id==='claude'?{...r,...change}:r),[],{},t));
  const p={kind:'api',harnesses:['qwen'],id:'private',revision:'rev',models:[{id:'abc'}],protocol:'openai-chat',baseUrl:'http://localhost/v1'};
  const r={providerId:p.id,providerRevision:p.revision,harness:'qwen',model:'abc'};
  const preview=roster(chat,[r],rosterRows,[p],{},t);
  assert.deepEqual(preview.models,[{route:'R1',agent:'qwen',model:'abc',provider:'P1'}]);
  assert.ok(!JSON.stringify(preview).includes('private'));
  for (const change of [{revision:'later'},{kind:'qwen-subscription'},{authState:'signed-out'},{protocol:'gemini'},
    {models:[{id:'abc',enabled:false}]},{harnesses:[]}]) assert.throws(()=>roster(chat,[r],rosterRows,[{...p,...change}],{},t));
  assert.throws(()=>roster(chat,[r],rosterRows,[p],{exclude:['qwen']},t));
  assert.throws(()=>roster(chat,[{...r,executable:'cursor'}],rosterRows,[p],{},t));
});

async function fixture(check) {
  const requests=[];
  const server=http.createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const record={headers:req.headers,path:req.url,body:JSON.parse(Buffer.concat(chunks))};
    requests.push(record);
    const value=check(record,res);
    if (value) res.end(JSON.stringify(value));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return {baseUrl:'http://127.0.0.1:'+server.address().port,requests,
    close(){server.close();server.closeAllConnections();}};
}
function context(baseUrl) {
  const win=new EventEmitter();
  win.webContents=new EventEmitter();
  const provider={id:planner.providerId,revision:planner.providerRevision,kind:'api',protocol:'openai-chat',baseUrl,
    models:[{id:planner.model}],name:'private name'};
  const entry={win};
  return {t,entry,provider,shared:{leases:new Map(),read:async()=>{}},privacy:{prefs:{internalThreads:true}},detected:()=>rosterRows,
    catalog:async()=>[provider],providers:{resolve:async()=>({...provider,model:planner.model,apiKey:'private-key'})}};
}
const output=(name='cognix_propose_plan',data=proposal)=>({choices:[{message:{tool_calls:[{
  type:'function',function:{name,arguments:JSON.stringify(data)},
}]}}],usage:{prompt_tokens:6,completion_tokens:9}});

test('one explicit proposal and one revision each make one bounded request, never send history or credentials as input',async test=>{
  const server=await fixture(({body})=>output(body.tools[0].function.name));
  test.after(server.close);
  const ctx=context(server.baseUrl);
  for (const prior of [undefined,proposal]) {
    const result=await advise(ctx,{...request,prior},()=>source);
    assert.deepEqual(result.indices,[0,1]);
    assert.equal(result.tokens,15);
    const {body,headers}=server.requests.at(-1);
    assert.equal(headers.authorization,'Bearer private-key');
    assert.equal(body.tool_choice.function.name,prior?'cognix_revise_plan':'cognix_propose_plan');
    assert.doesNotMatch(JSON.stringify(body),/Secret transcript|private-key|sensitive-provider|private name|projectId/);
    assert.equal(body.messages.length,1);
    assert.equal(ctx.entry.win.listenerCount('closed'),0);
  }
  for (const change of [{headId:'new'},{source:options[2]},{brief:'新开五个项目线程'},{brief:' '},
    {prior:{...proposal,secret:'x'}},{options:[{...options[0],harness:'cursor'}]}])
    await assert.rejects(advise(ctx,{...request,...change},()=>source));
  ctx.privacy.prefs.internalThreads=false;
  await assert.rejects(advise(ctx,request,()=>source));
  assert.equal(server.requests.length,2);
});

test('only the visible opt-in exchange can resolve references and it must match at dispatch',async test=>{
  const server=await fixture(()=>output());
  test.after(server.close);
  const ctx=context(server.baseUrl);
  const chat={...source,headId:'a',messages:[
    {id:'q',role:'user',parentId:null,text:'Compare the two groups',attachments:[{path:'hidden-path'}]},
    {id:'a',role:'assistant',parentId:'q',status:'done',text:'Findings token=doNotExpose',timeline:[{text:'never share'}]},
  ]};
  const contextValue={question:'Compare the two groups',answer:'Findings token=[redacted]'};
  const input={...request,headId:'a',context:contextValue};
  await advise(ctx,input,()=>chat);
  const body=server.requests[0].body;
  assert.deepEqual(JSON.parse(body.messages[0].content.split('\n').at(-1)).context,contextValue);
  assert.doesNotMatch(JSON.stringify(body),/doNotExpose|hidden-path|never share/);
  await assert.rejects(advise(ctx,{...input,context:{...contextValue,path:'injected'}},()=>chat));
  chat.messages[1].inherited=true;
  await assert.rejects(advise(ctx,input,()=>chat));
  delete chat.messages[1].inherited;
  chat.messages[1].text='A new version';
  await assert.rejects(advise(ctx,input,()=>chat));
  assert.equal(server.requests.length,1);
});

test('closing, navigation, cancellation and duplicate generation do not yield a stale plan',async test=>{
  const waiting=new EventEmitter();
  const server=await fixture((_,response)=>{waiting.emit('sent',response);});
  test.after(server.close);
  const ctx=context(server.baseUrl);
  for (const reason of ['close','navigate','cancel','change']) {
    const sent=once(waiting,'sent');
    const pending=advise(ctx,request,()=>source);
    const [response]=await sent;
    await assert.rejects(advise(ctx,request,()=>source),/already/);
    assert.equal(cancel(ctx.entry,'other'),false);
    if (reason==='cancel') assert.equal(cancel(ctx.entry,request.requestId),true);
    if (reason==='close') ctx.entry.win.emit('closed');
    if (reason==='navigate') ctx.entry.win.webContents.emit('did-start-navigation');
    if (reason==='change') {
      ctx.provider.revision='changed';
      response.end(JSON.stringify(output()));
    }
    await assert.rejects(pending,/stopped|changed/);
    // The aborted connection is closed asynchronously by the client's pool.
    if (reason!=='change' && !response.destroyed) await once(response,'close');
    assert.equal(cancel(ctx.entry,request.requestId),false);
  }
  assert.equal(server.requests.length,4);
});

test('a cancellation while loading the local roster costs no request, neither does an impossible combination',async test=>{
  const server=await fixture(()=>output());
  test.after(server.close);
  const ctx=context(server.baseUrl);
  let finish;
  ctx.shared.read=()=>new Promise(done=>{finish=done;});
  const draft=advise(ctx,request,()=>source);
  assert.ok(cancel(ctx.entry,request.requestId));
  finish();
  await assert.rejects(draft,/stopped/);
  ctx.shared.read=async()=>{};
  await assert.rejects(advise(ctx,{...request,brief:'新开三个线程，使用不同模型'},()=>source),/match/);
  assert.equal(server.requests.length,0);
});

test('Responses, Chat, Messages and Gemini accept only the selected planning tool or explicit JSON mode',async test=>{
  const name='cognix_propose_plan',value=JSON.stringify(proposal);
  const server=await fixture(({path,body,headers},res)=>{
    assert.doesNotMatch(JSON.stringify(body),/secret/);
    const tools=Boolean(body.tools);
    if (path==='/v1/responses') {
      assert.equal(headers.authorization,'Bearer secret');
      assert.equal(body.store,false);
      if (tools) assert.equal(body.tool_choice.name,name);
      return {output:tools?[{type:'function_call',name,arguments:value}]:[{type:'message',content:[{type:'output_text',text:value}]}]};
    }
    if (path==='/v1/chat/completions') return tools?output(name):{choices:[{message:{content:value}}]};
    if (path==='/v1/messages') {
      assert.equal(headers['x-api-key'],'secret');
      if (tools) assert.equal(body.tool_choice.name,name);
      return {content:tools?[{type:'tool_use',name,input:proposal}]:[{type:'text',text:value}]};
    }
    if (path==='/v1beta/models/model:generateContent') {
      assert.equal(headers['x-goog-api-key'],'secret');
      if (tools) assert.equal(body.toolConfig.functionCallingConfig.allowedFunctionNames[0],name);
      return {candidates:[{content:{parts:tools?[{functionCall:{name,args:proposal}}]:[{text:value}]}}]};
    }
    res.writeHead(404).end();
  });
  test.after(server.close);
  for (const protocol of ['openai-chat','openai-responses','anthropic-messages','gemini']) {
    for (const json of [false,true]) {
      const {proposal:returned}=await generate({baseUrl:server.baseUrl,protocol,apiKey:'secret',model:'model'},
        {brief:'test'},json,AbortSignal.timeout(3000),t);
      assert.deepEqual(returned,proposal);
    }
  }
  assert.equal(server.requests.length,8);
});

test('no redirects, raw error leakage, fallback calls, mixed proposals or oversized responses',async test=>{
  const both=output();
  both.choices[0].message.tool_calls.push({function:{name:'other'}});
  const cases=[both,output('another'),{choices:[{message:{content:JSON.stringify(proposal)}}]},
    {error:'sensitive'},'large','redirect','failed'];
  const server=await fixture((_,res)=>{
    const value=cases.shift();
    if (value==='redirect') return void res.writeHead(307,{location:'/redirect-here'}).end();
    if (value==='failed') return void res.writeHead(403).end('secret contents');
    if (value==='large') return void res.end(' '.repeat(1024*1024)+JSON.stringify(output()));
    return value;
  });
  test.after(server.close);
  const total=cases.length;
  while (cases.length) await assert.rejects(generate({baseUrl:server.baseUrl,protocol:'openai-chat',
    model:'example',apiKey:'private'},request,false,AbortSignal.timeout(3000),t),e=>!/sensitive|secret|private/.test(e.message));
  assert.equal(server.requests.length,total);
});

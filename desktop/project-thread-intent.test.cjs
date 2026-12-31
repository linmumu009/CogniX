'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {parse} = require('../renderer/project-thread-intent.js');

const create = (prompt,options={})=>({action:'create',prompt,harness:null,count:1,confirm:false,...options});

test('explicit project chat requests send only the question, never the original instruction',()=>{
  for (const text of [
    '帮我在这个项目下新建一个线程，问问他是谁',
    '帮我在本项目中新开一个独立线程，问问它是谁',
    '请帮我在这个项目下新建一个线程，问问他是谁，等他回答后告诉我。',
    '在本项目中开个独立的对话并问一下它是谁，等待它回复后再把结果告诉我',
    '新建一条项目会话，然后问她是谁？',
    '请在当前项目下新建一个独立的线程，问问它：你是谁？',
  ]) assert.deepEqual(parse(text),create('你是谁？'),text);
  for (const text of [
    'Create a new thread in this project and ask it who it is.',
    'Please open an independent chat in the same project and ask who they are.',
    'In the current project, start a new conversation, ask it who it is, then wait for the reply and report back.',
  ]) assert.deepEqual(parse(text),create('Who are you?'),text);
});

test('an independent subthread with a message opens review without claiming programming or CLI subtasks',()=>{
  for (const text of ['帮我在这个项目下发起一个独立的子线程，问问他是谁','新建一个单独子线程，发消息给它：“你是谁？”'])
    assert.deepEqual(parse(text),create('你是谁？',{confirm:true}),text);
  for (const text of ['Open a separate sub-thread and send it "Who are you?"','Create an independent subthread and ask it who it is.'])
    assert.deepEqual(parse(text),create('Who are you?',{confirm:true}),text);
  for (const text of ['创建子线程，问它是谁','开启一个独立的子线程','创建一个独立子线程，向主线程发送信号',
    '发起一个独立的子线程读取数据','创建一个独立的子线程：执行函数','Start an independent subthread to run the callback.',
    'Create a subthread and send it "hello"','Open a new subagent and ask it who it is.'])
    assert.equal(parse(text),null,text);
});

test('follow-ups can use the same independent subthread wording and always require review',()=>{
  for (const text of ['向刚才的独立子线程发送“再举一个例子”','继续问刚才的独立的子线程：“再举一个例子”',
    '给之前的单独子线程发消息“再举一个例子”','追问刚才的独立子线程：再举一个例子'])
    assert.deepEqual(parse(text),create('再举一个例子',{action:'followup',confirm:true}),text);
  for (const text of ['Ask the previous independent subthread "What else can you do?"',
    'Send to the linked separate sub-thread: What else can you do?'])
    assert.deepEqual(parse(text),create('What else can you do?',{action:'followup',confirm:true}),text);
  for (const text of ['向刚才的子线程发送“stop”','询问刚才的子线程有什么用',
    'Send to the previous subthread: signal','向刚才的独立子线程发送给另一个项目的消息'])
    assert.equal(parse(text),null,text);
});

test('draft, withdrawal and hold instructions outside the payload do not delegate',()=>{
  for (const text of [
    '新建一个线程，问问进度（先不发）','新建一个线程，问问进度（暂不发送）',
    '新建一个线程，问问进度——算了取消','新建一个线程，问问进度（仅起草）',
    '新建一个线程，问问进度，等我确认后再发','向刚才的线程发送“你好”暂时不发',
    '向刚才的独立子线程发送“你好”先不要问','新建一个线程，问问题时为什么会卡住？',
    '新建一个对话，问问题前需要先授权吗？','新建一个线程，问问题的时候会收费吗？',
    '追问刚才的线程，问问题前需要先授权吗？',
    'Create a new chat and ask for a status update (draft only)',
    'Create a thread and ask for progress — cancel that',
    'Create a thread and ask for an update but wait for my approval before sending',
    'Ask the previous chat "Hello" but hold off on sending',
  ]) assert.equal(parse(text),null,text);
  for (const payload of ['请先不发通知','问问题前需要先授权吗？','仅起草','等我确认再发送','draft only','cancel that'])
    assert.deepEqual(parse('新建线程，原样发送“'+payload+'”'),create(payload),payload);
  assert.deepEqual(parse('新建线程，问问它如何取消订阅'),create('如何取消订阅'));
  assert.deepEqual(parse('新建线程，问问问题出在哪里'),create('问题出在哪里'));
});

test('all eight CLI selections resolve consistently without treating model names as agents',()=>{
  const agents = {'Codex':'codex','Claude Code':'claude','Qwen Code':'qwen','Gemini CLI':'gemini',
    'Step Code':'stepcode','DeepSeek Harness':'deepseek','ZCode':'zcode','Antigravity':'antigravity'};
  for (const [name,harness] of Object.entries(agents)) {
    const expected=create('你好',{harness});
    for (const text of [
      '请用 '+name+' 在这个项目下新建一个线程，原样发送“你好”。',
      '在当前项目使用'+name+'创建一条新对话，发消息给它：你好',
      '新建一个 '+name+' 线程，发送：你好',
      'Create a new '+name.toUpperCase()+' chat and ask it "你好".',
      'Start a conversation in this project using '+name+' and send it exactly: 你好',
    ]) assert.deepEqual(parse(text),expected,text);
  }
  assert.equal(parse('请用 Claude Code 新建一个 Codex 线程，问他是谁'),null);
  assert.equal(parse('用 glm-5.4 创建一个线程，问它是谁'),null);
  assert.equal(parse('Create a GPT-5 thread and send "hello"'),null);
});

test('verbatim forwarding keeps whitespace, punctuation, line breaks and literal pronouns',()=>{
  const prompt='  他是谁？\n\tWho is it, really? ☀️  ';
  for (const [a,b] of [['“','”'],['‘','’'],['「','」'],['『','』'],['"','"'],["'","'"]]) {
    assert.deepEqual(parse('请新建一个线程，只发'+a+prompt+b+'，等他回复后告诉我'),create(prompt));
    assert.deepEqual(parse('Open a new thread and send it exactly '+a+prompt+b+'.'),create(prompt));
  }
  assert.deepEqual(parse('新建线程，问问它：“他是谁”'),create('他是谁'));
  assert.deepEqual(parse('新建线程，逐字发送：你是谁'),create('你是谁'));
  assert.deepEqual(parse('创建对话，问他：他是谁'),create('他是谁'));
  assert.deepEqual(parse('Start a new chat and send exactly "who it is"'),create('who it is'));
});

test('only an explicitly linked follow-up can address a previous chat',()=>{
  for (const text of [
    '继续问刚才那个线程：“还能做什么？”',
    '请追问关联的对话， 还能做什么？',
    '给刚刚创建的那条会话发送消息：还能做什么？',
    'Follow up with the linked thread: 还能做什么？',
    'Ask the previous conversation "还能做什么？"',
  ]) assert.deepEqual(parse(text),create('还能做什么？',{action:'followup'}),text);
  assert.deepEqual(parse('Ask the linked thread who it is'),create('Who are you?',{action:'followup'}));
  for (const text of ['问问他是谁','继续问它','新的线程发给他','Ask him again','ask another thread about us'])
    assert.equal(parse(text),null,text);
});

test('questions about following up and explicit instructions not to send stay in the current conversation',()=>{
  for (const text of [
    '追问刚才的线程时为什么提示授权失败？','追问刚刚的线程需要用户确认吗？',
    '追问刚才的线程是否需要我授权？','追问刚才的线程后会不会扣费？',
    '继续问之前的对话的入口在哪里？','给刚才那个线程发送消息需要批准吗？',
    '追问刚才的线程“你是谁”需要用户确认吗？',
    '追问刚才的线程，问他是谁，不用发消息。','追问刚才的线程，问问它是谁，先不要再发送。',
    '追问关联的对话：“进展如何？”但请勿转发。','追问刚才的线程：无需实际发送',
    'Ask the linked chat how many tokens were used without sending anything',
    'Ask the linked chat "Who are you?" without actually posting a message.',
    'Ask the linked chat "Who are you?", does this require approval?',
    'Ask the previous conversation who it is but don’t send anything yet.',
    'Follow up with the linked thread: no need to send a message.',
  ]) assert.equal(parse(text),null,text);
});

test('unclear linked requests require review but explicit punctuation and literal quotes keep their meaning',()=>{
  for (const [text,prompt] of [
    ['追问刚才的线程还能做什么？','还能做什么？'],
    ['问刚刚的对话需要几个人','需要几个人'],
    ['追问刚才的线程后端准备好了吗','后端准备好了吗'],
    ['Ask the linked chat how many tokens were used','how many tokens were used'],
  ]) assert.deepEqual(parse(text),create(prompt,{action:'followup',confirm:true}),text);
  for (const [text,prompt] of [
    ['追问刚才的线程，问他是谁','你是谁？'],
    ['追问刚才的线程：需要用户确认吗？','需要用户确认吗？'],
    ['继续问之前的线程“请勿转发这条消息”','请勿转发这条消息'],
    ['Ask the linked chat: how many tokens were used','how many tokens were used'],
    ['Ask the previous chat "Measure costs without sending anything."','Measure costs without sending anything.'],
  ]) assert.deepEqual(parse(text),create(prompt,{action:'followup'}),text);
});

test('multiple and over-limit counts must be reviewed, never silently clamped',()=>{
  for (const [text,count] of [
    ['在这个项目下新建两个线程，分别问他们是谁',2],
    ['请创建三条独立的对话，分别发送“a”',3],
    ['新建4个线程，问问它们是谁',4],
    ['创建五个线程，问他是谁',5],
    ['开十一个对话，发消息“hi”',11],
    ['新建十个线程，问问他是谁',10],
    ['创建二十个聊天，发送：你是谁？',20],
    ['创建多个线程，问问他们是谁',0],
    ['Start two threads in this project and ask them who they are.',2],
    ['Start 16 conversations and send each "hello".',16],
    ['Create threads in this project and ask each "hello".',0],
  ]) {
    const result=parse(text);
    assert.equal(result?.confirm,true,text);
    assert.equal(result.count,count,text);
    assert.ok(result.prompt,text);
  }
});

test('missing or ambiguous payloads require an editable review with the complete remainder',()=>{
  for (const [text,prompt] of [
    ['新建线程：整理最近的文档','整理最近的文档'],
    ['新开线程，问问它进度（有条件再发）','进度（有条件再发）'],
    ['Create a thread and ask for an update but show me first','for an update but show me first'],
    ['新建线程，发送消息你好','你好'],
    ['Create a thread: summarize this project','summarize this project'],
    ['Create a thread and send a message hello','hello'],
    ['创建一个线程，问它有没有副作用是对的吗？','有没有副作用是对的吗？'],
    ['帮我在项目下新建一个独立线程',''],
    ['Create a new conversation in this project.',''],
    ['新建聊天，发送“”',''],
    ['请创建一个线程问它是谁好吗？','它是谁好吗？'],
    ['新建一个线程，问问他是谁，再做些别的','他是谁，再做些别的'],
    ['新建一个线程，发“你好”，并让它写一个方案','“你好”，并让它写一个方案'],
    ['新建一个线程，发“你好','“你好'],
    ['Create a new chat and send "hello", then ask a second question.','"hello", then ask a second question.'],
    ['创建一个线程，发送：消息一\n消息二','消息一\n消息二'],
  ]) assert.deepEqual(parse(text),create(prompt,{confirm:true}),text);
});

test('threading examples remain ordinary questions unless explicitly forwarded to a chat',()=>{
  for (const text of [
    '新建线程：每隔一秒写一次文件','创建一个线程：读取 socket 数据再写文件',
    '新建线程，发送消息时发生死锁该怎么办？','创建一个线程，发送消息失败的原因是什么？',
    '创建一个线程，发送消息为什么会阻塞？','创建一个线程，发送消息后退出',
    '新建线程：如何在 Java 中实现？','新建线程：循环检查任务队列',
    'Create a thread and send a message when the socket closes',
    'Create a thread: read the socket and write to stdout',
    'Create a thread: how can I do this in Python?',
    'Start a new thread and send a message if the queue is empty.',
  ]) assert.equal(parse(text),null,text);
  for (const text of [
    '新建一个线程，发消息给它：为什么会死锁？','新建一个线程，问问它为什么会死锁？',
    '新建线程，发送消息“为什么会死锁？”','请在本项目中新建一个线程，逐字发送为什么会死锁？',
  ]) assert.deepEqual(parse(text),create('为什么会死锁？'),text);
  assert.deepEqual(parse('Create a new thread and ask it "Why is the socket closed?"'),
    create('Why is the socket closed?'));
});

test('discussions, quoted examples, other projects, programming threads and agent tasks never launch a conversation',()=>{
  for (const text of [
    null, true, 3, {}, '', '   ', '/goal create a thread',
    '你能在这个项目下新建一个线程，问问他是谁吗？','不要新建一个线程，问问他是谁',
    '如何创建一个独立线程，问问他是谁？','比如说新建一个线程，问问他是谁',
    '帮我解释下面的这句话：帮我在这个项目下新建一个线程，问问他是谁',
    '> 帮我在这个项目下新建一个线程，问问他是谁',
    '“新建一个线程，问问他是谁”','[资料]\n新建一个线程，问问他是谁',
    '请新建线程，问问他是谁，这句话怎么翻译？','新建线程，问问他是谁，先别发',
    'Create a thread and send "hello", but do not send it yet.',
    'Can you open a new thread and send "hi"?','\x60\x60\x60js\nCreate a thread and ask it who it is.\n\x60\x60\x60',
    '在另一个项目下新建一个线程，问问他是谁','新建一个线程到其他项目，问问他是谁',
    'Create a thread in another project and ask it who it is.',
    '在当前项目实现一个新线程，问问他是谁','开一个子代理并行处理','创建一个子线程执行任务',
    '创建一个线程，发消息给消息队列','创建一个线程：console.log("ok")',
    '创建一个线程，发送消息给其他人','Create a new thread, send message to Jane.',
    '创建一个线程，发起请求','创建一个线程，发送 HTTP 请求','创建一个线程，向主线程发送信号',
    '创建一个线程，发布消息给主线程','创建一个线程，问题是如何保证线程安全？',
    'Create a thread and send a signal to the main thread.',
    'Open a thread and send a POST request.','Create a thread and wait for it to finish.',
    'Create an agent and ask it who it is.', 'Launch two subagents in parallel.',
  ]) assert.equal(parse(text),null,String(text));
});

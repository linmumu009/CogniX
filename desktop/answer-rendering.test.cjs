'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Record the DOM built by the renderer without an Electron process or a real shell action.
function element(tag, className, text) {
  return {tag, className, children:[], dataset:{},
    get textContent() {
      return (text ?? '') + this.children.map(node => typeof node === 'string' ? node : node?.textContent ?? '').join('');
    },
    set textContent(value) { text = value; this.children = []; },
    append(...children) { this.children.push(...children); },
    prepend(...children) { this.children.unshift(...children); },
    replaceChildren(...children) { text=undefined; this.children = children; },
    setAttribute(key,value) { this[key] = value; },
    addEventListener(key,listener) { this[key] = listener; },
    focus() {},
    remove() {},
  };
}
function all(root, property, value) {
  if (!root || typeof root !== 'object') return [];
  const matches = property === 'className' ? root.className?.split(/\s+/).includes(value) : root[property] === value;
  return [...(matches ? [root] : []), ...root.children.flatMap(node => all(node,property,value))];
}
function setup() {
  const window = {}, formulas = [], viewed = [];
  const document = {createElement:element, createDocumentFragment:() => element('fragment'),getElementById:()=>null};
  const button = (label,cls,click) => Object.assign(element('button',cls,label),{click});
  const thread = {contains:()=>false,getBoundingClientRect:()=>({top:0,bottom:0})};
  window.CognixMath = {render(tex, display) {formulas.push({tex,display}); return element('math','',tex);}};
  const api = {window,document,element,button,CognixIcon:() => element('svg'),materialKind:()=>({icon:'file'}),
    $:() => thread,iconButton:(_icon,label,cls,click) => button(label,cls,click),CognixThreadView:{capture:()=>null},
    CognixWorkspace:{mountPreview(_chat,pane) {viewed.push(all(pane,'id','answerPreviewTitle')[0].textContent);},showOutputs() {}},
    URL,queueMicrotask};
  for (const name of ['conversation-turn.js','markdown.js','answer-results.js']) {
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../renderer',name),'utf8'),api);
  }
  return {window,formulas,viewed,globals:api};
}

test('cross-CLI history keeps original citations and scopes file menus to the saved source turn', async () => {
  const {window,viewed,globals} = setup();
  const {displayOrigin,displayConversationPath,linkDisplayHistory,recentExchanges,inheritExchanges} = require('../renderer/conversation.js');
  const source = {id:'source',harness:'codex',title:'Original',cwd:'project',projectId:'team',headId:'reply',messages:[
    {id:'q',parentId:null,role:'user',text:'Q',attachments:[{name:'old.txt'}]},
    {id:'reply',parentId:'q',role:'assistant',harness:'codex',status:'done',text:'[1] [Report](report.txt)',
      citationScheme:1,reviewId:'run',artifacts:[{id:'file',name:'report.txt',path:'report.txt'}]},
  ]};
  const branch = {...source,id:'branch',headId:null,harness:'claude',messages:[]};
  let i=0;
  inheritExchanges(branch,recentExchanges(source.messages),()=>String(++i),source);
  linkDisplayHistory(branch,source,source.headId);
  const actions=[], display = () => displayConversationPath(branch,[branch,source]);
  window.displayOrigin = displayOrigin;
  Object.assign(globals,{displayConversationPath:display,displayOrigin,selected:()=>branch,
    api:{artifactAction:async (request,action)=>actions.push({...request,action})}});
  const content=element('div'), row=display().at(-1), results=window.CognixAnswerResults;
  results.render(content,branch,row);
  all(content,'className','answer-citation')[0].click();
  assert.deepEqual(viewed,['old.txt']);
  const menu = item => item.contextmenu({preventDefault(){},stopPropagation(){}});
  const panel=element('div');
  panel.querySelector=()=>panel.children[0];
  results.renderOutputs(panel,branch);
  const [card]=all(panel,'className','wb-output-item');
  await menu(all(content,'className','answer-artifact')[0]);
  await menu(results.changeLink(branch,row,{path:'abc.docx'},2));
  await menu(card);
  const req={chatId:'source',replyId:'reply',cwd:'project',projectId:'team',action:'menu'};
  assert.deepEqual(actions,[{...req,artifactId:'file'},{...req,runId:'run',index:2},{...req,artifactId:'file'}]);
  let closed=0;
  globals.CognixWorkspace.showOutputs=()=>closed++;
  results.sync(branch,display());
  assert.equal(closed,0);
  source.sealed=true;
  assert.equal(display().at(-1).id,row.id);
  assert.equal(display().at(-1).reviewId,undefined);
  results.sync(branch,display());
  assert.equal(closed,1);
  results.renderOutputs(panel,branch);
  assert.equal(all(panel,'className','wb-output-item').length,0);
  await menu(card);
  assert.equal(actions.length,3);
});

test('citations resolve against their own question and leave code, legacy numbering and invented references inert', () => {
  const {window,viewed} = setup();
  const chat = {messages:[
    {id:'q1',role:'user',attachments:[{name:'old.txt'}]},
    {id:'q2',role:'user',attachments:[{name:'current.txt'},{name:'uncited.txt'}]},
  ]};
  const reply = {parentId:'q2',citationScheme:1,text:'**见[1]** 与[来源 1]。[3]。 `[2]`\n\n```txt\n[2]\n```'};
  const content = element('div'), sourceArea = element('div');
  window.CognixAnswerResults.render(content,chat,reply,sourceArea);
  const citations = all(content,'className','answer-citation');
  assert.deepEqual(citations.map(b => b.textContent),['[1]','[来源 1]']);
  citations[0].click();
  assert.deepEqual(viewed,['current.txt']);
  assert.equal(all(content,'className','answer-source').length,0);
  const [source] = all(sourceArea,'className','answer-source');
  assert.equal(source.textContent,'[1] current.txt');
  source.click();
  assert.deepEqual(viewed,['current.txt','current.txt']);
  for (const changes of [{citationScheme:undefined},{inherited:true},{parentId:'absent'}]) {
    window.CognixAnswerResults.render(content,chat,{...reply,...changes});
    assert.equal(all(content,'className','answer-citation').length,0);
  }
});

test('only declared artifacts and HTTP(S) addresses become actionable Markdown links', () => {
  const {window} = setup();
  const content = element('div');
  window.CognixAnswerResults.render(content,{messages:[]},{
    text:'[报告](./out/%E6%8A%A5%E5%91%8A.md) [原文](https://example.org/doc_(A)) [密码](https://x:y@example.org/) ' +
      '[配置](../config.json) [命令](cmd:bad) [文件](file:///d:/other) [伪协议](javascript:alert(1))',
    artifacts:[{id:'id',name:'报告.md',path:'out/报告.md'}],
  });
  assert.deepEqual(all(content,'className','answer-link').map(b => b.textContent),['报告','原文']);
  assert.deepEqual(all(content,'className','answer-source').map(b => b.textContent),['https://example.org/doc_(A)']);
  assert.equal(all(content,'className','answer-artifact')[0].dataset.artifactId,'id');
});

test('artifact aliases match registered links and unambiguous paths inside the delivery folder', () => {
  const {window} = setup();
  const content = element('div');
  const folder = '.cognix-output/412aeb40-8963-4cac-9cc5-e2b882208b01/';
  const reply = {text:'[报告](reports/100%.txt) [原路径](D:/docs/output.md) [同名](other.md)',artifacts:[
    {id:'nested',path:folder+'reports/100%.txt',name:'100%.txt'},
    {id:'outside',path:'output.md',name:'output.md',links:['D:/docs/output.md']},
    {id:'duplicate',path:folder+'other.md',name:'other.md'},
    {id:'original',path:'other.md',name:'other.md'},
  ]};
  window.CognixAnswerResults.render(content,{messages:[]},reply);
  assert.deepEqual(all(content,'className','answer-link').map(b => b.textContent),['报告','原路径']);
});

test('only a registered image artifact in the current turn gets an inline preview', () => {
  const {window} = setup();
  const content = element('div');
  window.CognixAnswerResults.render(content,{messages:[]},{
    text:'![Local](chart.png)\n![Remote](https://example.org/chart.png)\n![Unregistered](other.png)\n![Text](notes.md)',
    artifacts:[{id:'one',name:'chart.png',path:'chart.png'},{id:'two',name:'notes.md',path:'notes.md'}],
  });
  assert.deepEqual(all(content,'className','answer-inline-image').length,1);
  assert.deepEqual(all(content,'className','answer-link').map(b => b.textContent),['Remote','Text']);
});

test('Markdown math is isolated from source numbers, code and link targets', () => {
  const {window,formulas} = setup();
  const text = [
    '价格 $5 到 $10。 公式 $x_1 + x_2$，以及 \\(a^2\\)。', '用 `$skip$` 与 ``$a$ `code` $b$``。',
    '[目标](https://example.org/$skip$)', '```tex', '$code$', '```',
    '\\[','a + b = c','\\]', '$$x$$', '$$', 'q^2', '$$',
  ].join('\n');
  window.CognixMarkdown.render(text);
  assert.deepEqual(formulas,[
    {tex:'x_1 + x_2',display:false}, {tex:'a^2',display:false},
    {tex:'a + b = c',display:true}, {tex:'x',display:true}, {tex:'q^2',display:true},
  ]);
});

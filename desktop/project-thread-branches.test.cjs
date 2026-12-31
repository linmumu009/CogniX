'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const graph = require('../renderer/project-thread-state.js');
const intent = require('../renderer/project-thread-intent.js');
const {selectVersion} = require('../renderer/conversation.js');
const {approvalFor,verifiedVersions} = require('./approval-modes.cjs');

const question = (id,parentId=null) => ({id,parentId,role:'user',text:id});
const answer = (id,parentId) => ({id,parentId,role:'assistant',text:id,status:'done'});
const chat = id => ({id,projectId:'work',cwd:'/project',messages:[],headId:null,harness:'qwen'});

function pair() {
  const source = chat('source'), target = chat('target'), chats = [source,target];
  function link(n) {
    const parent = answer('summary'+n,'send'+n), child = answer('reply'+n,'task'+n);
    parent.threadLinks = [{chatId:target.id,replyId:child.id}];
    const task = question(child.parentId,target.headId);
    task.threadSource = {chatId:source.id,replyId:parent.id};
    source.messages.push(question(parent.parentId,source.headId),parent);
    target.messages.push(task,child);
    source.headId=parent.id;
    target.headId=child.id;
    return {parent,child,task};
  }
  const first = link(1);
  return {source,target,chats,first,link,canFollow:()=>graph.canFollow(chats,source,target)};
}

test('delegation respects both sides of the approval boundary on all agents and the Qwen channel change',()=>{
  const availability = new Map();
  const window={};
  vm.runInNewContext(fs.readFileSync(require.resolve('../renderer/project-threads.js'),'utf8'),{
    window,availability,CognixProjectThreadState:graph,CognixApproval:{composerMode:c=>({mode:c.mode})},
  });
  const check=(harness,mode,source,version=verifiedVersions[harness],providerId='api')=>{
    availability.set(harness,{version,approval:approvalFor(harness,version)});
    return window.CognixProjectThreads.approval({harness,mode,providerId},source && {mode:source});
  };
  for (const harness of Object.keys(verifiedVersions)) {
    const result=check(harness,harness==='stepcode'?'step-full-access':harness+'-full-access');
    assert.equal(result.invalid,false,harness);
    assert.equal(result.mode,harness==='stepcode'?'confirm':'ask',harness);
    assert.equal(result.version,verifiedVersions[harness]);
  }
  for (const version of ['0.28.6','1.0.0-preview.2']) {
    const result=check('qwen','default','ask',version);
    assert.equal(result.invalid,false);
    assert.equal(result.mode,'default');
    assert.equal(check('qwen','auto','default',version).mode,'default');
  }
  assert.equal(check('qwen','ask','ask','0.28.6','qwen:subscription').mode,'default');
  assert.equal(check('gemini','default','ask').mode,'default');
  assert.equal(check('codex','codex-custom').invalid,true);
  assert.equal(check('codex','never').mode,'never');
  assert.equal(check('deepseek','ask','plan').mode,'deepseek-read-only');
  assert.equal(check('claude','auto-edit','deepseek-read-only').mode,'plan');
  assert.equal(check('stepcode','confirm','plan').invalid,true);
  assert.equal(check('qwen','default','plan').invalid,true);
  assert.equal(check('gemini','plan','default').invalid,true);
  assert.equal(check('deepseek','never','plan').invalid,true);
});

test('an exact result remains readable but cannot receive a follow-up from a sibling source branch',()=>{
  const {source,target,chats,first,canFollow}=pair();
  source.messages.push(question('unrelated'),answer('sibling','unrelated'));
  selectVersion(source,'sibling');
  assert.equal(canFollow(),false);
  assert.equal(graph.describe(chats,source,first.parent)[0].reply,first.child);
  assert.equal(graph.origin(chats,target)?.chat,source);
  selectVersion(source,'summary1');
  assert.equal(canFollow(),true);
});

test('retrying the target or editing its first prompt does not silently change the delegated version',()=>{
  const {source,target,chats,first,canFollow}=pair();
  target.messages.push(answer('retry',first.task.id),question('edit'),answer('changed','edit'));
  for (const id of ['retry','changed']) {
    selectVersion(target,id);
    assert.equal(canFollow(),false,id);
    assert.equal(graph.describe(chats,source,first.parent)[0].reply.id,'reply1');
  }
  selectVersion(target,'reply1');
  assert.equal(canFollow(),true);
});

test('only the newest visible reference to this target counts, even when an older pair still matches',()=>{
  const {source,target,link,canFollow}=pair();
  const {parent,child,task}=link(2);
  target.messages.push(answer('retry',task.id),question('later',child.id),answer('ordinary','later'));
  selectVersion(target,'ordinary');
  assert.equal(canFollow(),true);
  selectVersion(target,'retry');
  assert.equal(canFollow(),false);
  selectVersion(target,'ordinary');
  source.messages.push(question('new',parent.id),{...answer('other','new'),threadLinks:[{chatId:'elsewhere',replyId:'a'}]});
  source.headId='other';
  assert.equal(canFollow(),true);
  parent.threadLinks[0].replyId='missing';
  assert.equal(canFollow(),false);
  parent.threadLinks[0].replyId=child.id;
  task.threadSource.replyId='summary1';
  assert.equal(canFollow(),false);
  task.threadSource.replyId=parent.id;
  parent.threadLinks.push({...parent.threadLinks[0]});
  assert.equal(canFollow(),false);
});

test('archived, protected, migrated or unrelated chats cannot be followed',()=>{
  for (const side of ['source','target']) {
    for (const patch of [{archived:true},{sealed:true},{historyOnly:true},{temporary:true},{sideChat:{}},
      {projectId:'other'},{cwd:'/other'},{contextStart:2}]) {
      const group=pair();
      Object.assign(group[side],patch);
      assert.equal(group.canFollow(),false,side+' '+JSON.stringify(patch));
    }
  }
  const {source,target,chats,canFollow}=pair();
  source.messages[1].inherited=true;
  assert.equal(canFollow(),false);
  delete source.messages[1].inherited;
  assert.equal(graph.canFollow(chats,source,structuredClone(target)),false);
});

test('natural-language follow-ups cannot auto-select a hidden branch or the lone remaining target',()=>{
  const {source,target,chats}=pair();
  const reviews=[];
  const window={CognixPrivacy:{settings:{historyEnabled:true}},
    CognixProjectThreadUI:{compose:(_chat,_id,data)=>reviews.push(data.action)}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../renderer/project-threads.js'),'utf8'),{
    window,state:{chats},ready:true,api:{},reservations:new Set(),files:()=>[],
    projectFor:()=>true,activeIn:()=>false,CognixProjectThreadState:graph,CognixProjectThreadIntent:intent,
  });
  const {targets,intercept}=window.CognixProjectThreads;
  const text='继续问刚才那个线程：“还能做什么？”';
  assert.equal(targets(source)[0],target);
  source.messages.push(question('alternate'),answer('other','alternate'));
  source.headId='other';
  assert.equal(targets(source).length,0);
  assert.equal(intercept(source,text),true);
  source.headId='summary1';
  source.messages[1].threadLinks.push({chatId:'unavailable',replyId:'lost'});
  assert.equal(targets(source)[0],target);
  assert.equal(intercept(source,text),true);
  assert.deepEqual(reviews,['followup','followup']);
});

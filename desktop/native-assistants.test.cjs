'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const YAML = require('yaml');
const {nativeAssistants,changeNativeAssistant} = require('./native-assistants.cjs');

async function fixture(t,h) {
  const temp=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(temp,'cognix-assistant-'));
  const cwd=path.join(root,'workspace'),home=path.join(root,'home');
  await Promise.all([fs.mkdir(cwd),fs.mkdir(home)]);
  t.after(async ()=>{
    if (path.dirname(root)===temp && path.basename(root).startsWith('cognix-assistant-'))
      await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  });
  const env={USERPROFILE:home,HOME:home,GEMINI_CLI_HOME:home,QWEN_HOME:path.join(home,'.qwen')};
  const dir=path.join(cwd,'.'+h,'agents');
  const list=()=>nativeAssistants(h,env,cwd);
  const change=op=>changeNativeAssistant(h,env,cwd,{kind:'agent',...op});
  return {root,cwd,dir,home,env,list,change};
}
const form={name:'note-review',description:'Reviews local notes.',prompt:'Read the provided notes and report inconsistencies.',tools:['read_file']};
const action=(row,type,fields={})=>({type,id:row.id,revision:row.revision,...fields});

for (const h of ['gemini','qwen']) test(h+' writes a native workspace declaration, preserves edits across reads and removes it from native discovery on disable',async t=>{
  const {dir,list,change}=await fixture(t,h);
  const concurrent=await Promise.allSettled([change({type:'add',...form}),change({type:'add',...form})]);
  assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1);
  let row=(await list()).items[0];
  if (h==='gemini') {
    assert.equal(row.acknowledged,false);assert.equal(row.enabled,false);assert.equal(row.insertText,undefined);
    await change(action(row,'acknowledge'));
    row=(await list()).items[0];
    assert.equal(row.acknowledged,true);
  }
  assert.deepEqual(row.definition,form);assert.equal(row.scope,'workspace');assert.equal(row.enabled,true);
  assert.ok(row.insertText.includes(form.name));
  const file=path.join(dir,form.name+'.md');
  const raw=await fs.readFile(file,'utf8');
  const yaml=YAML.parse(raw.split('---\n')[1]);
  assert.deepEqual(yaml,{name:form.name,description:form.description,tools:form.tools});
  await change(action(row,'disable'));
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  let hidden=(await list()).items[0];
  assert.equal(hidden.id,row.id);assert.equal(hidden.enabled,false);assert.equal(hidden.insertText,undefined);
  assert.notEqual(row.revision,hidden.revision);
  await assert.rejects(change(action(row,'edit',form)),/已变化/);
  await change(action(hidden,'edit',{...form,tools:[]}));
  hidden=(await list()).items[0];
  assert.match(hidden.permissions.join(''),h==='gemini'?/清单为空/:/继承/);
  await change(action(hidden,'enable'));
  let restored=(await list()).items[0];
  if (h==='gemini') {
    assert.equal(restored.acknowledged,false);assert.equal(restored.insertText,undefined);
    await change(action(restored,'acknowledge'));restored=(await list()).items[0];
  }
  assert.equal(restored.enabled,true);
  await change(action(restored,'edit',{...form,tools:null}));
  assert.equal((await list()).items[0].definition.tools,null);
  assert.doesNotMatch(await fs.readFile(file,'utf8'),/^tools:/m);
});

test('manual frontmatter, advanced native settings, comments and current user content survive a selective edit',async t=>{
  const {dir,list,change}=await fixture(t,'qwen');
  await fs.mkdir(dir,{recursive:true});
  const file=path.join(dir,'hand-authored.md');
  const raw='\uFEFF---\r\n# hand-authored\r\nname: review-notes\r\ndescription: Review supplied notes.\r\n'+
    'tools: [read_file]\r\ndisallowedTools: [write_file]\r\napprovalMode: plan\r\n'+
    'custom:\r\n  nested: true # keep this setting\r\n---\r\n\r\nRead supplied notes.\r\n';
  await fs.writeFile(file,raw);
  const named=async ()=>(await list()).items.find(i=>i.name==='review-notes');
  let row=await named();assert.equal(row.enabled,null);assert.ok(row.permissions.join(' ').includes('write_file'));
  await change(action(row,'edit',{...row.definition,prompt:'Examine the recent notes.'}));
  assert.equal(await fs.readFile(file,'utf8'),raw.replace('Read supplied notes.','Examine the recent notes.'));
  row=await named();
  await change(action(row,'edit',{...row.definition,description:'Read the revised notes.',tools:['grep_search']}));
  const edited=await fs.readFile(file,'utf8');
  assert.ok(edited.startsWith('\uFEFF---\r\n'));assert.ok(edited.includes('# hand-authored'));assert.ok(edited.includes('# keep this setting'));
  const meta=YAML.parse(edited.split('---\r\n')[1]);assert.deepEqual(meta.custom,{nested:true});
  assert.equal(meta.approvalMode,'plan');assert.deepEqual(meta.disallowedTools,['write_file']);
  row=await named();
  await fs.appendFile(file,'Another editor changed this.\n');
  await assert.rejects(change(action(row,'edit',row.definition)),/已变化/);
  assert.ok((await fs.readFile(file,'utf8')).includes('Another editor changed this.'));
});

test('user and external executor declarations stay read-only and invalid or redirected targets never receive writes',async t=>{
  const {dir,cwd,home,env,list,change}=await fixture(t,'qwen');
  const userDir=path.join(home,'.qwen','agents');await fs.mkdir(userDir,{recursive:true});
  const raw='---\nname: notes-private\ndescription: Private helper\n---\nRead the local notes.\n';
  const original=path.join(userDir,'notes-private.md');await fs.writeFile(original,raw);
  await fs.symlink(path.dirname(userDir),path.join(cwd,'.qwen'),'junction');
  const inspected=await list();
  assert.ok(inspected.notices.length);assert.equal(inspected.items.length,1);
  const user=inspected.items[0];assert.equal(user.scope,'user');assert.deepEqual(user.actions,[]);
  await assert.rejects(change(action(user,'disable')));
  await assert.rejects(change({type:'add',...form}));
  assert.equal(await fs.readFile(original,'utf8'),raw);
  await fs.unlink(path.join(cwd,'.qwen'));await fs.mkdir(dir,{recursive:true});
  const hard=path.join(dir,form.name+'.md');await fs.link(original,hard);
  await assert.rejects(change({type:'add',...form}));assert.equal(await fs.readFile(original,'utf8'),raw);
  await fs.unlink(hard);
  const external=raw.replace('name: notes-private','executor: { kind: acp, command: local-bin }\nname: external-notes');
  await fs.writeFile(path.join(dir,'external.md'),external);
  const row=(await list()).items.find(i=>i.name==='external-notes');assert.deepEqual(row.actions,[]);assert.equal(row.definition,undefined);
  for (const name of ['../escape','a','COM1','main','bad/agent','bad-']) await assert.rejects(change({type:'add',...form,name}));
  await assert.rejects(changeNativeAssistant('qwen',env,home,{type:'add',kind:'agent',...form}));
});

test('an interrupted transfer can be retried without overwriting a different parked definition',async t=>{
  const {list,change}=await fixture(t,'gemini');
  await change({type:'add',...form});
  const row=(await list()).items[0],parked=row.source+'.cognix-disabled';
  const raw=await fs.readFile(row.source,'utf8');
  await fs.writeFile(parked,raw.replace(form.prompt,'A separately edited prompt.'));
  await assert.rejects(change(action(row,'disable')),/同名/);
  assert.ok((await fs.readFile(parked,'utf8')).includes('A separately edited prompt.'));
  assert.equal(await fs.readFile(row.source,'utf8'),raw);
  await fs.writeFile(parked,raw);
  await change(action(row,'disable'));
  assert.equal((await list()).items[0].enabled,false);
  await assert.rejects(fs.stat(row.source),{code:'ENOENT'});
});

test('Gemini acknowledges the exact Markdown bytes for one connection and workspace while preserving native records and folder trust',async t=>{
  const {dir,cwd,home,root,env,list,change}=await fixture(t,'gemini');
  await fs.mkdir(dir,{recursive:true});
  const raw='\uFEFF---\r\nkind: local\r\nname: note-review\r\ndescription: Review.\r\ntools: []\r\n---\r\n'+
    'Review the note. '.repeat(210)+' Complete.\r\n';
  const source=path.join(dir,'review.md');
  await fs.writeFile(source,raw);
  const acknowledgments=path.join(home,'.gemini','acknowledgments'),file=path.join(acknowledgments,'agents.json');
  const trust=path.join(home,'.gemini','trustedFolders.json');
  await fs.mkdir(acknowledgments,{recursive:true});
  const original={[cwd]:{sibling:'unchanged'},another:{original:'keep'}};
  await fs.writeFile(file,JSON.stringify(original));await fs.writeFile(trust,'{}');
  let row=(await list()).items[0];
  assert.ok(row.actions.includes('acknowledge'));assert.ok(row.definition.prompt.length>row.promptPreview.length);
  assert.equal(row.enabled,false);assert.equal(row.insertText,undefined);
  await change(action(row,'acknowledge'));
  const hash=createHash('sha256').update(raw).digest('hex');
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),{...original,[cwd]:{sibling:'unchanged','note-review':hash}});
  assert.equal(await fs.readFile(trust,'utf8'),'{}');
  row=(await list()).items[0];assert.equal(row.insertText,'@note-review');
  await change(action(row,'disable'));await change(action((await list()).items[0],'enable'));
  assert.equal((await list()).items[0].acknowledged,true);
  const other=path.join(root,'another-home');await fs.mkdir(other);
  const foreign=await nativeAssistants('gemini',{...env,GEMINI_CLI_HOME:other},cwd);
  assert.equal(foreign.items[0].insertText,undefined);assert.ok(foreign.items[0].actions.includes('acknowledge'));
  await fs.appendFile(source,'One more instruction.\r\n');
  row=(await list()).items[0];assert.equal(row.acknowledged,false);assert.equal(row.insertText,undefined);
  await fs.writeFile(path.join(cwd,'.gemini','settings.json'),JSON.stringify({agents:{overrides:{'note-review':{enabled:false}}}}));
  assert.ok(!(await list()).items[0].actions.includes('acknowledge'));
});

test('Gemini requires official CLI review for complex and ambiguous declarations and rejects redirected acknowledgement storage',async t=>{
  const {dir,home,list,change}=await fixture(t,'gemini');
  await change({type:'add',...form});
  const source=path.join(dir,form.name+'.md');
  const raw=await fs.readFile(source,'utf8');
  for (const field of ['mcp_servers: {example: {command: example}}','executor: {kind: acp}','unknown: true']) {
    await fs.writeFile(source,raw.replace('name:',field+'\nname:'));
    const row=(await list()).items[0];
    assert.equal(row.insertText,undefined);assert.ok(!row.actions.includes('acknowledge'));
    await assert.rejects(change(action(row,'acknowledge')));
  }
  await fs.writeFile(source,raw);
  const duplicate=path.join(dir,'another.md');await fs.writeFile(duplicate,raw);
  assert.ok((await list()).items.every(i=>!i.actions.includes('acknowledge')));
  await fs.unlink(duplicate);
  const config=path.join(home,'.gemini'),linked=path.join(home,'other');
  await fs.mkdir(config);await fs.mkdir(linked);
  const acknowledgments=path.join(config,'acknowledgments');
  await fs.symlink(linked,acknowledgments,'junction');
  let inspected=await list();
  assert.ok(inspected.notices.length);assert.ok(!inspected.items[0].actions.includes('acknowledge'));
  await assert.rejects(change(action(inspected.items[0],'acknowledge')));
  assert.deepEqual(await fs.readdir(linked),[]);
  await fs.unlink(acknowledgments);await fs.mkdir(acknowledgments);
  const external=path.join(linked,'outside.json');await fs.writeFile(external,'{}');
  await fs.link(external,path.join(acknowledgments,'agents.json'));
  inspected=await list();assert.ok(!inspected.items[0].actions.includes('acknowledge'));
  await assert.rejects(change(action(inspected.items[0],'acknowledge')));assert.equal(await fs.readFile(external,'utf8'),'{}');
});

for (const h of ['gemini','qwen']) test(h+' suppresses ambiguous launch references for all active declarations, including acknowledged ones',async t=>{
  const {home,list,change}=await fixture(t,h);
  await change({type:'add',...form});
  let row=(await list()).items[0];
  if (h==='gemini') await change(action(row,'acknowledge'));
  const local=path.join(home,'.'+h,'agents');
  await fs.mkdir(local,{recursive:true});
  await fs.copyFile(row.source,path.join(local,'different-filename.md'));
  const rows=(await list()).items;
  assert.equal(rows.length,2);
  for (const candidate of rows) {
    assert.equal(candidate.insertText,undefined);assert.match(candidate.status,/同名/);
    assert.ok(!candidate.actions.includes('acknowledge'));
  }
  row=rows.find(i=>i.scope==='workspace');await change(action(row,'disable'));
  assert.ok((await list()).items.find(i=>i.scope==='user').insertText.includes(form.name));
});

test('Gemini accepts native tool selectors and assistant slugs while rejecting unusable tool names',async t=>{
  const {list,change}=await fixture(t,'gemini');
  for (const tool of ['ReadFile','not_a_gemini_tool','mcp__bad','mcp_bad___'])
    await assert.rejects(change({type:'add',...form,tools:[tool]}),/Gemini/);
  await change({type:'add',...form,name:'_project-review',tools:['search_file_content','mcp_*','mcp_files_list','mcp_files_*','*']});
  const row=(await list()).items[0];assert.equal(row.name,'_project-review');assert.equal(path.basename(row.source),'agent._project-review.md');
  assert.ok(row.actions.includes('acknowledge'));
});

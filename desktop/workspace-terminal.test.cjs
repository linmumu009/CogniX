'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {WorkspaceTerminals}=require('./workspace-terminal.cjs');
const bridge=path.resolve(__dirname,'../native/target/release/cognix-bridge.exe');

async function until(fn) {
  for(let attempt=0;attempt<120;attempt++){const result=await fn();if(result)return result;await delay(90);}
  throw new Error('等待终端结果超时');
}

test('a real Windows PTY shares live input and output, separates projects, and restores exit status',{skip:process.platform!=='win32'},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-terminal-'));
  const project=path.join(dir,'中文 工程'),other=path.join(dir,'other');
  await fs.mkdir(project);await fs.mkdir(other);
  let terminals=new WorkspaceTerminals(dir,bridge);
  t.after(async()=>{
    await terminals.close();
    if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('cognix-terminal-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120});
  });
  const call=op=>terminals.action(project,op);
  await fs.writeFile(path.join(project,'env.cmd'),'@set "COGNIX_LOCAL_FLAG=project-ready"\r\n');
  await fs.writeFile(path.join(project,'package.json'),JSON.stringify({scripts:{'test:unit':'node test.js'}}));
  const def=await call({type:'saveCommand',shell:'cmd',title:'验证环境',setup:'env.cmd',command:'echo %COGNIX_LOCAL_FLAG%'});
  const commands=await call({type:'commands'});assert.equal(commands.saved[0].id,def.id);
  assert.equal(commands.scripts[0].command,'npm.cmd run test:unit');
  const savedRun=await call({type:'start',...def});
  const savedOutput=await until(async()=>{const r=await call({type:'read',id:savedRun.id});return r.info.status!=='running' && r;});
  assert.equal(savedOutput.info.exitCode,0);
  assert.match(savedOutput.text,/project-ready/);
  await assert.rejects(call({type:'start',shell:'cmd',setup:'../other/env.cmd'}),/相对路径/);
  const session=await call({type:'start',shell:'cmd',setup:'env.cmd'});
  const read=()=>call({type:'read',id:session.id});
  await call({type:'input',id:session.id,data:'echo MARK-%COGNIX_LOCAL_FLAG%\r'});
  await until(async()=>(await read()).text.includes('MARK-project-ready'));
  assert.equal((await call({type:'list'}))[0].id,session.id);
  await assert.rejects(terminals.action(other,{type:'read',id:session.id}),/工作区/);
  const first=await read();
  await call({type:'resize',id:session.id,cols:86,rows:18});
  await call({type:'input',id:session.id,data:'exit 7\r'});
  await until(async()=>(await read()).info.status==='failed');
  assert.equal((await read()).info.exitCode,7);
  assert.ok((await call({type:'read',id:session.id,offset:first.offset})).text.length<=(await read()).text.length);
  const ps=await call({type:'start',shell:'powershell',command:"Write-Output ('PTY-' + 'OK')"});
  const done=await until(async()=>{
    const r=await call({type:'read',id:ps.id});
    if (r.info.status!=='running') return r;
    // ConPTY drains output after the child exits. A window can still report
    // a resize in that interval before Electron receives the exit event.
    await call({type:'resize',id:ps.id,cols:80,rows:24}).catch(()=>{});
    return false;
  });
  assert.equal(done.info.status,'done',done.info.error);
  assert.match(done.text,/PTY-OK/);
  await terminals.close();terminals=new WorkspaceTerminals(dir,bridge);
  const restored=await read();assert.equal(restored.info.exitCode,7);assert.equal(restored.restored,true);
  assert.equal((await call({type:'commands'})).saved[0].setup,'env.cmd');
  await call({type:'remove',id:session.id});assert.equal((await call({type:'list'})).length,2);
});

test('stopping a background terminal terminates its detached Windows descendants',{skip:process.platform!=='win32'},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-term-job-'));
  const terminals=new WorkspaceTerminals(dir,bridge);
  t.after(async()=>{
    await terminals.close();
    if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('cognix-term-job-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120});
  });
  await fs.writeFile(path.join(dir,'parent.cjs'),[
    "const {spawn}=require('node:child_process');",
    "const child=spawn(process.execPath,['-e','setInterval(()=>{},10000)'],{detached:true,stdio:'ignore',windowsHide:true});",
    "require('node:fs').writeFileSync('child.pid',String(child.pid));setInterval(()=>{},10000);",
  ].join('\n'));
  const call=op=>terminals.action(dir,op);
  const session=await call({type:'start',shell:'cmd',command:'"'+process.execPath+'" parent.cjs'});
  const pid=Number(await until(()=>fs.readFile(path.join(dir,'child.pid'),'utf8').catch(()=>null)));
  assert.doesNotThrow(()=>process.kill(pid,0));
  await call({type:'stop',id:session.id});await until(()=>{try{process.kill(pid,0);return false;}catch(e){return e.code==='ESRCH';}});
  assert.equal((await call({type:'list'}))[0].status,'stopped');
});

test('host loss ends the terminal job and restores an interrupted record without replay',{skip:process.platform!=='win32'},async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'cognix-term-interrupt-'));
  const moduleFile=require.resolve('./workspace-terminal.cjs');
  await fs.writeFile(path.join(dir,'child.cjs'),"require('node:fs').writeFileSync('active.pid',String(process.pid));setInterval(()=>{},10000);");
  const fixture=[
    'const [src,dir,bridge]=process.argv.slice(1);',
    'const store=new (require(src).WorkspaceTerminals)(dir,bridge);',
    'const quote=String.fromCharCode(34),command=quote+process.execPath+quote+" child.cjs";',
    'store.action(dir,{type:"start",shell:"cmd",command}).catch(error=>{console.error(error);process.exit(1);});',
  ];
  const owner=spawn(process.execPath,['-e',fixture.join('\n'),moduleFile,dir,bridge],{cwd:dir,windowsHide:true,stdio:'ignore'});
  const closed=new Promise(resolve=>owner.once('close',resolve));
  const recovered=new WorkspaceTerminals(dir,bridge);
  t.after(async()=>{
    owner.kill();await closed;await recovered.close();
    if(path.dirname(dir)===os.tmpdir() && path.basename(dir).startsWith('cognix-term-interrupt-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120});
  });
  const pid=Number(await until(()=>fs.readFile(path.join(dir,'active.pid'),'utf8').catch(()=>null)));
  owner.kill();await closed;
  await until(()=>{try{process.kill(pid,0);return false;}catch(e){return e.code==='ESRCH';}});
  const [row]=await recovered.action(dir,{type:'list'});
  assert.equal(row.status,'interrupted');
  await assert.rejects(recovered.action(dir,{type:'input',id:row.id,data:'ignored\r'}),/已经结束/);
});

'use strict';

// Use a disposable desktop profile and simulate an agent on the process
// boundary. No tools run and no real permission grants leave the fixture.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname,'..');
const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

async function verify() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'cx-approval-ui-'));
  const electron = process.platform === 'darwin' ?
    'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';
  let app;
  const errors = [];
  try {
    const chat = {id:'qa',harness:'claude',title:'批准范围验收',draft:'',updated:1,headId:'a',
      messages:[{role:'user',id:'q',parentId:null,text:'测试脚本'},{role:'assistant',id:'a',parentId:'q',status:'done',text:'测试'}]};
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:chat.id,chats:[chat]}));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      language:'zh-CN',hotkey:'',notifications:false,tray:false,theme:'light'}));
    app = await _electron.launch({executablePath:path.join(root,'build',electron),args:[root,'--user-data-dir='+profile]});
    const win = await app.firstWindow();
    win.on('pageerror',e=>errors.push(e.message));
    await expect(win.locator('#startup')).toBeHidden({timeout:40000});
    await expect(win.locator('#messages')).toContainText('测试脚本');
    await app.evaluate(({ipcMain})=>{
      global.testControls = [];
      ipcMain.removeHandler('run:control');
      ipcMain.handle('run:control',(_event,runId,action)=>{
        global.testControls.push({runId,...action});
        return {ok:true,value:undefined};
      });
    });
    await win.evaluate(async()=>{
      await detect();
      const chat = selected(), reply = chat.messages.at(-1);
      chat.harness = 'claude';
      availability.set('claude',{id:'claude',version:'2.1.345',available:true,
        approval:{modes:{text:['ask','auto-edit','claude-full-access','plan']}}});
      Object.assign(reply,{status:'pending',harness:'claude',pendingRunId:'run',timeline:[]});
      const current = {id:'run',chatId:chat.id,reply};
      runningTurns.set('run',current);
      CognixConversationTurn.apply(chat,current,{runId:'run',type:'capabilities',liveModes:['ask','auto-edit'],activeMode:'ask'});
      CognixConversationTurn.apply(chat,current,{runId:'run',type:'request',kind:'approval',title:'终端',requestId:'permit',
        detail:'npm run build',decisions:['allow','deny','allowRule'],rule:{scope:'run',text:'Bash(npm run *)'}});
      window.confirm = text=>{window.lastApproval=text;return window.allowApproval===true;};
      syncSend();
    });
    const trigger = win.locator('#composerApproval');
    const row = name => win.locator('.surface-menu-item').filter({hasText:name});
    const controls = ()=>app.evaluate(()=>global.testControls);
    await trigger.click();
    await row('本轮 · 自动批准编辑').click();
    await expect.poll(controls).toEqual([{runId:'run',replyId:'a',type:'setApprovalMode',mode:'auto-edit'}]);
    await expect(trigger).toContainText('请求批准');
    await win.evaluate(()=>{
      CognixConversationTurn.apply(selected(),runningTurns.get('run'),{type:'capabilities',activeMode:'auto-edit',runId:'run'});
      syncSend();
    });
    await expect(trigger).toContainText('自动批准编辑');
    await trigger.click();
    await row('下次发送 · 计划模式').click();
    await expect(trigger).toContainText('自动批准编辑');
    assert.equal(await win.evaluate(()=>CognixApproval.composerMode(selected(),[]).mode),'plan');
    const more = win.locator('#composerApprovalCards .request-more');
    await more.click();
    await row('本轮允许匹配操作').click();
    assert.match(await win.evaluate(()=>window.lastApproval),/Bash\(npm run \*\)/);
    assert.equal((await controls()).length,1);
    await win.evaluate(()=>{window.allowApproval=true;});
    await more.click();
    await row('本轮允许匹配操作').click();
    await expect.poll(async()=>(await controls()).at(-1)).toEqual({type:'respond',runId:'run',replyId:'a',requestId:'permit',decision:'allowRule'});
    await win.evaluate(()=>{
      CognixConversationTurn.apply(selected(),runningTurns.get('run'),{type:'done',runId:'run'});
      runningTurns.delete('run');
      syncSend();
    });
    await expect(trigger).toContainText('计划模式');
    // Qwen native replay also selects its transport from the composer.
    // Stub the start boundary so this cannot launch a CLI or contact a provider.
    await app.evaluate(({ipcMain})=>{
      ipcMain.removeHandler('run:start');
      ipcMain.handle('run:start',(_event,request)=>{
        global.testReplay=request;
        return {ok:true,value:undefined};
      });
    });
    await win.evaluate(async()=>{
      const c=selected();
      availability.set('qwen',{id:'qwen',available:true,version:'0.30.5',
        approval:{modes:{text:['ask','default','auto-edit','auto','plan']}}});
      c.harness='qwen';
      c.messages=[
        {role:'user',id:'first',parentId:null,text:'第一轮'},
        {role:'assistant',id:'answer',parentId:'first',text:'回复',harness:'qwen',status:'done',forkSessionId:'session',nativeTurnId:'native'},
        {role:'user',id:'second',parentId:'answer',text:'第二轮'},
        {role:'assistant',id:'last',parentId:'second',text:'回复',harness:'qwen',status:'done',sessionId:'session'},
      ];
      c.headId='last';
      render();
      await save(true);
    });
    await trigger.click();
    await row('自动批准编辑').click();
    const replay=await win.evaluate(async()=>{
      const c=selected(), failures=[];
      const send = id => startTurn(c,{text:'修改问题',attachments:[],previousId:'answer',replay:true,
        replayRef:{chatId:c.id,replyId:'answer',replayQuestionId:id},onError:message=>failures.push(message)});
      await send('outdated');
      const retained=CognixApproval.composerMode(c,[]).override;
      await send('second');
      return {retained,failures,after:CognixApproval.composerMode(c,[]).override};
    });
    assert.equal(replay.failures.length,1,JSON.stringify(replay));
    assert.equal(replay.retained,'auto-edit');
    assert.equal((await app.evaluate(()=>global.testReplay))?.approvalMode,'auto-edit');
    assert.equal(replay.after,'');
    assert.deepEqual(errors,[]);
    console.log('PASS: acknowledged live changes, independent next send, scope confirmation, cancellation and one-shot Qwen replay.');
  } finally {
    await app?.close();
    await fs.rm(profile,{recursive:true,force:true,maxRetries:4});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

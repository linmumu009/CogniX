'use strict';

// Exercise real textarea navigation, routing, draft storage and temporary
// windows. Replace process entry points so no agent or model receives input.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname,'..');
const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

async function verify() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'cx-prompt-history-'));
  const binary = process.platform === 'darwin' ?
    'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';
  let app;
  const errors = [];
  try {
    const question = (id,parentId,text) => ({id,parentId,text,role:'user'});
    const answer = (id,parentId) => ({id,parentId,role:'assistant',status:'done',text:'回复'});
    const older = '第一行\n第二行', latest = '上一轮输入', draft = '保留我的草稿';
    const chat = {id:'chat',harness:'codex',title:'输入历史',draft,updated:5,headId:'b',messages:[
      question('q',null,older),answer('a','q'),question('second','a',latest),answer('b','second'),
      question('edited','a','另一条编辑分支'),answer('other','edited'),
    ]};
    const second = {id:'separate',harness:'codex',title:'另一对话',draft:'',updated:1,headId:'x',
      messages:[question('u',null,'另一个问题'),answer('x','u')]};
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:chat.id,chats:[chat,second]}));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      language:'zh-CN',hotkey:'',notifications:false,tray:false}));
    app = await _electron.launch({executablePath:path.join(root,'build',binary),args:[root,'--user-data-dir='+profile]});
    const win = await app.firstWindow();
    win.on('pageerror',e=>errors.push(e.message));
    await expect(win.locator('#startup')).toBeHidden({timeout:40000});
    await app.evaluate(({ipcMain,app})=>{
      global.historyRequests=[];
      // Keep the actual draft handoff and shared queue. Only the running
      // transport and its acknowledgment are simulated.
      const loadApp=process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
      const proto=loadApp('./desktop/shared-conversations.cjs').SharedConversations.prototype;
      const {reserve,steerQueued,queue}=proto;
      proto.reserve=async function(request,owner) {
        const result=await reserve.call(this,request,owner);
        Object.assign(this.leases.get(request.chatId),{canSteer:true,desktopQueue:true});
        return result;
      };
      proto.steerQueued=function(request) {
        return steerQueued.call(this,request,async(runId,action)=>{
          global.historyRequests.push([request.action,runId,action]);
        });
      };
      proto.queue=async function(request,...args) {
        const result=await queue.call(this,request,...args);
        global.historyRequests.push(['run:queue',request]);
        return result;
      };
      for (const name of ['run:start','run:control','temporary:start']) {
        ipcMain.removeHandler(name);
        ipcMain.handle(name,(_event,...args)=>{
          global.historyRequests.push([name,...args]);
          return {ok:true,value:undefined};
        });
      }
    });
    const requests = () => app.evaluate(()=>global.historyRequests);
    const input = win.locator('#prompt');
    const press = async (key,expected,field=input) => {
      await field.press(key);
      await expect(field).toHaveValue(expected);
    };
    await expect(input).toHaveValue(draft);
    await input.focus();
    await input.evaluate(el=>el.setSelectionRange(2,2));
    await press('ArrowUp',latest);
    await win.evaluate(async()=>{await save(true);render();});
    await expect(input).toHaveValue(latest);
    assert.equal(await win.evaluate(()=>selected().draft),draft);
    await press('ArrowUp',older);
    await press('ArrowUp',older);
    await press('ArrowDown',latest);
    await press('ArrowDown',draft);
    assert.equal(await input.evaluate(el=>el.selectionStart),2);
    await press('ArrowUp',latest);
    await press('Escape',draft);
    await press('ArrowUp',latest);
    await win.evaluate(()=>openChat('separate'));
    await expect(input).toHaveValue('');
    await press('ArrowUp','另一个问题');
    await expect(win.locator('#send')).toBeEnabled();
    await press('ArrowDown','');
    await expect(win.locator('#send')).toBeDisabled();
    await win.evaluate(()=>openChat('chat'));
    await expect(input).toHaveValue(draft);
    await input.fill('编辑第一行\n编辑第二行');
    await press('ArrowUp','编辑第一行\n编辑第二行');
    const wrapped = '自动换行'.repeat(100);
    await input.fill(wrapped);
    await press('ArrowUp',wrapped);
    await input.fill('/');
    await expect(win.locator('#mentions')).toBeVisible();
    await press('ArrowUp','/');
    await press('Escape','/');
    await input.fill('');
    await input.dispatchEvent('keydown',{key:'ArrowUp',isComposing:true});
    await expect(input).toHaveValue('');
    await press('ArrowUp',latest);
    await input.pressSequentially('!');
    await press('ArrowUp',latest);
    await press('ArrowDown',latest+'!');
    assert.deepEqual(await requests(),[]);

    await win.evaluate(async()=>{
      await detect();
      availability.set('codex',{id:'codex',version:'0.178.0',available:true});
      await api.providers.save({id:'fixture',name:'本机测试',protocol:'openai-responses',
        apiKey:'isolated',baseUrl:'http://127.0.0.1:32123/v1',models:[{id:'sample-model'}]});
      await refreshProviderConnections();
      await CognixTemporary.open();
    });
    const temp = win.locator('#temporaryPrompt');
    await temp.fill('仅临时对话');
    await win.locator('#temporarySend').click();
    await expect(temp).toHaveValue('');
    await press('ArrowUp','仅临时对话',temp);
    await press('Escape','',temp);
    await expect(win.locator('#temporaryDialog')).toBeVisible();
    await win.evaluate(()=>{CognixTemporary.end();return CognixTemporary.open();});
    await press('ArrowUp','',temp);
    await win.evaluate(()=>CognixTemporary.end());
    await expect(input).toHaveValue(latest+'!');

    await input.fill('');
    await press('ArrowUp',latest);
    await press('ArrowUp',older);
    await input.press('Enter');
    await expect.poll(async()=>(await requests()).at(-1)?.[0]).toBe('run:start');
    assert.equal(await win.evaluate(()=>selected().messages.at(-2).text),older);
    await expect(input).toHaveValue('');
    await win.evaluate(()=>{
      const current=activeIn(selected().id);
      current.reply.canSteer=true;
      syncSend();
    });
    await press('ArrowUp',older);
    await press('ArrowUp',latest);
    await win.locator('#steerTurn').click();
    await expect.poll(async()=>(await requests()).at(-1)?.[0]).toBe('steerDraft');
    const guidance=(await requests()).at(-1)[2];
    assert.equal(guidance.type,'steer');
    assert.equal(guidance.text,latest);
    await expect(input).toHaveValue('');
    await win.evaluate(()=>{
      activeIn(selected().id).reply.desktopQueue=true;
      syncSend();
    });
    await press('ArrowUp',older);
    await expect(win.locator('#queueFollowup')).toBeEnabled();
    await win.locator('#queueFollowup').click();
    await expect.poll(async()=>(await requests()).at(-1)?.[0]).toBe('run:queue');
    const queued = (await requests()).at(-1)[1];
    assert.equal(queued.text,older);
    assert.equal(queued.draft.text,older);
    await expect(input).toHaveValue('');
    await expect(win.locator('#composerQueue .queue-row')).toHaveCount(1);
    assert.deepEqual(errors,[]);
    console.log('PASS: branch history, multiline and soft wraps, draft restoration, IME, mentions, temporary chat, send, steering and queue.');
  } finally {
    await app?.close();
    await fs.rm(profile,{recursive:true,force:true,maxRetries:4});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

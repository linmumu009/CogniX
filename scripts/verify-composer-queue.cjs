'use strict';

// Use the real queue, draft storage and IPC. Only transport readiness, agent
// completion and steer receipts are simulated. No API key or CLI is needed.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const load=require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=load('playwright');
const {expect}=load('playwright/test');
const binary=process.platform==='darwin' ?
  'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';

async function verify() {
  const temp=await fs.realpath(os.tmpdir());
  const profile=await fs.mkdtemp(path.join(temp,'cognix-queue-'));
  const errors=[];
  let app,win;
  const find=selector=>win.locator(selector);
  const prompt=()=>find('#prompt');
  const rows=()=>find('#composerQueue .queue-row');
  const list=()=>rows().locator('.queue-summary');
  const starts=()=>app.evaluate(()=>globalThis.testStarts);
  async function launch() {
    app=await _electron.launch({executablePath:path.join(root,'build',binary),args:[root,'--user-data-dir='+profile],
      env:{...process.env,CODEX_HOME:path.join(profile,'cli')}});
    win=await app.firstWindow();
    win.on('pageerror',e=>errors.push(e.message));
    await expect(find('#startup')).toBeHidden({timeout:40000});
    await app.evaluate(({app,ipcMain})=>{
      const appRequire=process.getBuiltinModule('node:module').createRequire(app.getAppPath()+'/package.json');
      const proto=appRequire('./desktop/shared-conversations.cjs').SharedConversations.prototype;
      const {reserve,steerQueued}=proto;
      globalThis.testStarts=[];globalThis.testControls=[];
      proto.reserve=async function(request,owner) {
        const result=await reserve.call(this,request,owner);
        Object.assign(this.leases.get(request.chatId),{desktopQueue:true,canSteer:true});
        return result;
      };
      proto.steerQueued=function(request) {
        return steerQueued.call(this,request,async(_runId,action)=>{
          globalThis.testControls.push(action.text);
          if (action.text==='lost receipt') throw Object.assign(new Error('missing receipt'),{deliveryUncertain:true});
          if (action.text==='deferred') await new Promise(resolve=>{globalThis.releaseGuidance=resolve});
          if (action.text==='no tool') throw Object.assign(new Error('No tool call'),{deliveryNotSent:true});
        });
      };
      ipcMain.removeHandler('run:start');
      ipcMain.handle('run:start',(_event,request)=>{
        globalThis.testStarts.push(request.prompt);
        return {ok:true,value:undefined};
      });
    });
    await win.evaluate(async()=>{
      await detect();
      availability.set('codex',{id:'codex',version:'0.178.0',available:true});
      await refreshProviderConnections();
    });
  }
  async function change(type,fields={}) {
    await win.evaluate(([type,fields])=>{
      onEvent({type,...fields,runId:activeIn(selected().id).id});
      return save(true);
    },[type,fields]);
  }
  async function queue(text) {
    await prompt().fill(text);
    await expect(find('#queueFollowup')).toBeEnabled();
    await prompt().press('Enter');
    await expect(prompt()).toHaveValue('');
  }
  async function shot(name) {
    if (!process.env.COGNIX_TASK_SCREENSHOTS) return;
    const dir=process.env.COGNIX_TASK_SCREENSHOTS;
    await fs.mkdir(dir,{recursive:true});
    await win.screenshot({path:path.join(dir,name+'.png')});
  }
  try {
    const chat={id:'demo',title:'整理项目资料',harness:'codex',draft:'',updated:5,headId:'reply',messages:[
      {id:'q',role:'user',parentId:null,text:'整理本周项目进度和测试记录。'},
      {id:'reply',parentId:'q',role:'assistant',status:'done',text:'已整理项目资料，接下来可以核对发布说明。'},
    ]};
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:chat.id,chats:[chat]}));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({language:'zh-CN',firstConnectionConfigured:true,
      hotkey:'',notifications:false,tray:false,theme:'light',motion:'reduced'}));
    await launch();
    await win.evaluate(async()=>{
      await api.providers.save({id:'fixture',name:'本地测试',protocol:'openai-responses',
        apiKey:'isolated',baseUrl:'http://127.0.0.1:32123/v1',models:[{id:'sample'}]});
      await refreshProviderConnections();
    });
    await prompt().fill('核对这次的更新说明。');
    await prompt().press('Enter');
    await expect.poll(starts).toHaveLength(1);
    await change('capabilities',{desktopQueue:true,steer:true});
    const hints=await win.evaluate(()=>{
      const reply=selected().messages.at(-1);
      const {harness,canSteer}=reply;
      try {
        return ['deepseek','antigravity','gemini'].map(id=>{
          reply.harness=id;
          reply.canSteer=id!=='gemini';
          syncSend();
          return [$('steerTurn').hidden,$('steerTurn').title,$('queueFollowup').title];
        });
      } finally {
        Object.assign(reply,{harness,canSteer});
        syncSend();
      }
    });
    assert.deepEqual(hints.map(([hidden])=>hidden),[false,false,true]);
    assert.match(hints[0][1],/DeepSeek/);
    assert.match(hints[1][1],/Antigravity/);
    assert.match(hints[2][2],/Gemini CLI/);
    await prompt().fill('deferred');
    await find('#steerTurn').click();
    await expect(rows()).toHaveCount(1);
    await expect(rows().first()).toHaveAttribute('data-delivery','sending');
    await expect(prompt()).toHaveValue('');
    await prompt().fill('independent draft');
    await expect(find('#steerTurn')).toBeDisabled();
    await expect(find('#queueFollowup')).toBeEnabled();
    await app.evaluate(()=>globalThis.releaseGuidance());
    await expect(rows()).toHaveCount(0);
    await expect(prompt()).toHaveValue('independent draft');
    await prompt().fill('no tool');
    await find('#steerTurn').click();
    await expect(rows().first()).toHaveAttribute('data-delivery','notSent');
    await expect(find('#composerQueueState')).toContainText('引导未送达');
    await rows().first().locator('.queue-more').click();
    await win.getByRole('menuitem',{name:'改为追问'}).click();
    await expect(rows().first()).toHaveAttribute('data-delivery','desktop');
    await rows().first().locator('.queue-remove').click();
    await expect(rows()).toHaveCount(0);
    await queue('no tool');
    await rows().first().locator('.queue-guide').click();
    await expect(rows().first()).toHaveAttribute('data-delivery','notSent');
    await rows().first().locator('.queue-more').click();
    await win.getByRole('menuitem',{name:'取回草稿'}).click();
    await expect(prompt()).toHaveValue('no tool');
    await expect(rows()).toHaveCount(0);
    await prompt().fill('');
    await find('#fileInput').setInputFiles({name:'外观.png',mimeType:'image/png',
      buffer:Buffer.from(require('./attachment-fixtures.cjs').png,'base64')});
    await expect(find('#attachments')).toContainText('外观.png');
    await queue('先整理两份截图中的外观选项');
    await expect(rows().first().locator('.material-thumbnail')).toBeVisible();
    await expect(rows().first().locator('.queue-guide')).toHaveCount(0);
    await queue('然后看一下排队样式');
    await queue('保留现有设置');
    await expect(rows()).toHaveCount(3);
    await shot('queue');
    await prompt().fill('已有草稿');
    await rows().nth(1).locator('.queue-more').press('Enter');
    await win.getByRole('menuitem',{name:'上移'}).press('Enter');
    await expect(list()).toHaveText(['然后看一下排队样式','先整理两份截图中的外观选项','保留现有设置']);
    await list().first().click();
    await find('.queue-editor').fill('检查 Windows 和 Mac 的队列样式');
    await find('.queue-editor').press('Control+Enter');
    await expect(list().first()).toHaveText('检查 Windows 和 Mac 的队列样式');
    await expect(prompt()).toHaveValue('已有草稿');
    await rows().last().locator('.queue-guide').click();
    await expect(rows()).toHaveCount(2);
    assert.deepEqual(await app.evaluate(()=>globalThis.testControls),['deferred','no tool','no tool','保留现有设置']);
    await change('capabilities',{steer:false});
    await expect(find('#composerQueue .queue-guide')).toHaveCount(0);
    await change('capabilities',{steer:true});
    await expect(find('#composerQueue .queue-guide')).toHaveCount(1);
    await shot('queue-light');
    await win.evaluate(()=>api.desktop.update({theme:'dark'}));
    const handle=await app.browserWindow(win);
    await handle.evaluate(w=>{w.setMinimumSize(320,300);w.setContentSize(420,660)});
    await handle.dispose();
    await expect.poll(()=>win.evaluate(()=>innerWidth)).toBe(420);
    assert.ok(await rows().evaluateAll(nodes=>nodes.every(n=>n.scrollWidth<=n.clientWidth+1)));
    await shot('queue-dark');
    await change('error',{message:'暂停测试'});
    await expect(find('#composerQueueState')).toContainText('队列已暂停');
    await expect.poll(starts).toHaveLength(1);
    await app.close();app=null;
    await launch();
    await expect(list()).toHaveText(['检查 Windows 和 Mac 的队列样式','先整理两份截图中的外观选项']);
    await expect(rows().last().locator('.material-thumbnail')).toBeVisible();
    await expect(prompt()).toHaveValue('已有草稿');
    await find('#composerQueueState button').click();
    await expect.poll(starts).toHaveLength(1);
    assert.match((await starts())[0],/检查 Windows 和 Mac 的队列样式/);
    await change('capabilities',{desktopQueue:true,steer:true});
    await expect(list()).toHaveText(['先整理两份截图中的外观选项']);
    await change('done');
    await expect.poll(starts).toHaveLength(2);
    assert.match((await starts())[1],/先整理两份截图中的外观选项/);
    await change('capabilities',{desktopQueue:true,steer:true});
    await expect(find('#composerQueue')).toBeHidden();
    await expect(prompt()).toHaveValue('已有草稿');
    await queue('取消的追问');
    await queue('lost receipt');
    await rows().last().locator('.queue-guide').click();
    await expect(rows().last()).toHaveAttribute('data-delivery','uncertain');
    await expect(rows().last().locator('.queue-guide')).toHaveCount(0);
    await expect(find('#composerQueueState')).toContainText('已暂停自动发送');
    await change('done');
    await expect(find('#composerQueueState')).toContainText('请核对后取回或移除');
    await expect(find('#composerQueueState button')).toHaveCount(0);
    await rows().first().locator('.queue-remove').click();
    await expect(rows()).toHaveCount(1);
    await rows().first().locator('.queue-more').click();
    await win.getByRole('menuitem',{name:'取回草稿'}).click();
    await expect(prompt()).toHaveValue('lost receipt');
    await expect(find('#composerQueue')).toBeHidden();
    assert.equal((await starts()).length,2);
    assert.deepEqual(errors,[]);
    console.log('PASS: queue, edit, move, guide, remove, pause, restart, resume, draft isolation, ambiguous delivery, narrow layout.');
  } catch(error) {
    console.error(errors,await win?.locator('#notice').textContent({timeout:1000}).catch(()=>null));
    await shot('queue-failure').catch(()=>{});
    throw error;
  } finally {
    await app?.close();
    if (path.dirname(profile)===temp && path.basename(profile).startsWith('cognix-queue-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:6});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1});

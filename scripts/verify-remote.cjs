'use strict';
const {revealSidebarActions}=require('./sidebar-actions-fixture.cjs');

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const net=require('node:net');
const path=require('node:path');
const {createRequire}=require('node:module');
const {startProviderFixture}=require('./provider-fixture.cjs');
const {appearance,capture}=require('./visual-v19-fixture.cjs');

const root=path.resolve(__dirname,'..'),exe=process.env.COGNIX_REVIEW_EXE;
const fromTests=createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=fromTests('playwright');
const {expect}=fromTests('playwright/test');
const wait={timeout:30000};
const png='iVBORw0KGgoAAAANSUhEUgAAAAYAAAAGCAIAAABvrngfAAAAFElEQVR4nGNkaGhgQAVMaHwqCwEAcp4BDHQCol8AAAAASUVORK5CYII=';

async function freePort() {
  const server=net.createServer();
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;
}

async function verify() {
  const base=await fs.realpath(os.tmpdir()),dir=await fs.mkdtemp(path.join(base,'cognix-remote-e2e-'));
  const apps=new Set(),errors=[];
  let release,releaseRevocation;
  const gate=new Promise(resolve=>{release=resolve;});
  const holdRevocation=new Promise(resolve=>{releaseRevocation=resolve;});
  const provider=await startProviderFixture('openai-responses','v1',gate);
  const revokeProvider=await startProviderFixture('openai-responses','v1',holdRevocation);
  const port=await freePort(),address='http://127.0.0.1:'+port;
  let stage='startup';
  async function launch(name,worker=false) {
    const profile=path.join(dir,name),home=path.join(profile,'codex-home');
    await fs.mkdir(home,{recursive:true});
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:false,pet:false,notifications:false,theme:'light',language:'zh-CN'}));
    const app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile,...(worker ? ['--remote-worker'] : [])],
      env:{...process.env,CODEX_HOME:home},timeout:30000});
    apps.add(app);
    if (worker) return {app,profile};
    const win=await app.firstWindow();win.on('pageerror',e=>errors.push(e.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
    return {app,win,profile};
  }
  const modal=win=>win.locator('#remoteDialog');
  const button=(win,name)=>modal(win).getByRole('button',{name,exact:true});
  const connection=win=>win.locator('#remoteConnectionState .remote-badge');
  const open=async win=>{
    await revealSidebarActions(win);
    await win.locator('#openRemote').click();await expect(modal(win)).toBeVisible();
  };
  const close=win=>win.locator('#closeRemote').click();
  const peers=win=>win.evaluate(async()=> (await window.cognix.remote.info()).peers);
  const hostView=async win=>{await button(win,'本机作为主机').click();await expect(modal(win)).toContainText('在此设备开放主机',wait);};
  async function code(win) {
    await button(win,'生成一次性配对码').click();return modal(win).locator('#remoteInvite').inputValue(wait);
  }
  async function pair(profile,token,label,execution=true) {
    const {win}=profile;
    await win.locator('#remotePairLabel').fill(execution?'自托管验收主机':'历史验收主机');
    await win.locator('#remoteAddress').fill(address);
    await win.locator('#remoteDeviceLabel').fill(label);
    if (execution) await win.locator('#remoteKind').selectOption('cloud');
    if (execution) {
      await win.locator('#remotePairCode').fill('invalid-fixture-code');
      await button(win,'预览配对权限').press('Enter');
      await expect(win.locator('#remoteStatus')).toHaveAttribute('data-state','error',wait);
      await expect(modal(win).locator('.remote-wizard-state .remote-badge')).toHaveAttribute('data-state','waiting');
      await expect(win.locator('#remoteDeviceLabel')).toHaveValue(label);
      await expect(button(win,'预览配对权限')).toBeFocused();
    }
    await win.locator('#remotePairCode').fill(token);
    await button(win,'预览配对权限').press('Enter');
    await expect(modal(win).locator('.remote-wizard-state .remote-badge')).toHaveAttribute('data-state','confirm');
    await expect(win.locator('#remotePairAccessrun')).toBeFocused();
    if (execution) await capture(profile,'#remoteDialog','07-pair-confirm-narrow-dark');
    if (!execution) await win.locator('#remotePairAccessrun').uncheck();
    await button(win,'确认配对').click();
    await expect(button(win,'刷新主机状态')).toBeVisible(wait);
    await expect(connection(win)).toHaveAttribute('data-state','connected');
    if (execution) await expect(modal(win)).toContainText('自托管云主机',wait);
    else await expect(button(win,'提交远程任务')).toHaveCount(0);
  }
  const snapshot=win=>win.evaluate(()=>window.cognix.loadState());
  const saveDraft=async(win,value)=>{await win.locator('#prompt').fill(value);await win.evaluate(()=>save(true));};
  try {
    let host=await launch('host'), client=await launch('client');
    await host.win.evaluate(d=>window.cognix.providers.save(d),{id:'worker-provider',name:'主机模型',protocol:'openai-responses',
      baseUrl:provider.baseUrl,apiKey:provider.apiKey,models:[{id:provider.model,name:provider.model}]});
    stage='configure, preview and pair';
    await open(host.win);await hostView(host.win);
    await host.win.locator('#remoteHostPort').fill(String(port));
    await host.win.locator('#remoteHostConnection').selectOption('worker-provider');
    await button(host.win,'启用此主机').click();await expect(modal(host.win)).toContainText('监听中',wait);
    const firstCode=await code(host.win);
    await appearance(client,{theme:'dark',fontSize:'extra-large'},[720,640]);
    await open(client.win);
    await expect(client.win.locator('html')).toHaveAttribute('data-font-size','extra-large',wait);
    await expect(modal(client.win).locator('.remote-wizard-state .remote-badge')).toHaveAttribute('data-state','waiting');
    await capture(client,'#remoteDialog','06-pair-waiting-narrow-dark');
    await pair(client,firstCode,'第二个客户端');
    await expect(client.win.locator('#remotePeer')).toBeFocused();
    await expect(modal(client.win)).toContainText('从本机发起，由所选主机执行。');
    await capture(client,'#remoteDialog','08-device-connected');
    await appearance(client,{theme:'light',fontSize:'standard'},[1190,800]);
    assert.equal((await peers(client.win))[0].access.run,true);
    stage='run, disconnect, restart client and reconnect';
    await client.win.locator('#remotePrompt').fill('REMOTE_RUN_ON_HOST 请只输出测试文本');
    await button(client.win,'提交远程任务').click();
    await expect.poll(()=>provider.requests.length,wait).toBe(1);
    await expect(button(client.win,'停止主机任务')).toBeVisible(wait);
    await expect(client.win.locator('#remoteJobDetail .remote-job-origin')).toHaveText('执行主机 · 自托管验收主机');
    await expect(connection(client.win)).toHaveAttribute('data-state','working');
    await capture(client,'#remoteDialog','09-device-busy');
    await button(client.win,'断开连接').click();await expect(modal(client.win)).toContainText('主机已接受的任务会继续');
    await expect(connection(client.win)).toHaveAttribute('data-state','disconnected');
    await expect(button(client.win,'重新连接')).toBeFocused();
    await capture(client,'#remoteDialog','10-device-disconnected');
    await client.app.close();apps.delete(client.app);
    release();
    client=await launch('client');await open(client.win);
    await expect(connection(client.win)).toHaveAttribute('data-state','disconnected');
    await client.win.evaluate(()=>{
      window.connectionSteps=[];
      const observer=new MutationObserver(()=>{
        const state=document.querySelector('#remoteConnectionState .remote-badge')?.dataset.state;
        if (state && !window.connectionSteps.includes(state)) window.connectionSteps.push(state);
        if (state==='connected') observer.disconnect();
      });
      observer.observe(document.getElementById('remoteBody'),{childList:true,subtree:true});
    });
    await button(client.win,'重新连接').press('Enter');
    await expect(connection(client.win)).toHaveAttribute('data-state','connected',wait);
    await expect(client.win.locator('#remoteStatus')).toHaveText('已重新连接主机。');
    assert.ok(await client.win.evaluate(()=>window.connectionSteps.includes('reconnecting')));
    await expect(button(client.win,'刷新主机状态')).toBeFocused();
    await capture(client,'#remoteDialog','11-device-reconnected');
    await button(client.win,'查看任务').first().click();
    await expect(modal(client.win)).toContainText('COGNIX-OK-1',wait);
    const workspace=await fs.readdir(path.join(host.profile,'remote-host','workspaces'));
    assert.equal(workspace.length,1);
    await button(client.win,'保存并打开本机对话').click();
    await expect(client.win.locator('#messages')).toContainText('COGNIX-OK-1',wait);
    await client.win.locator('#messages .reply-meta-toggle').press('Enter');
    await expect(client.win.locator('#messages .reply-meta [data-kind=origin] dd')).toHaveText('执行主机 · 自托管验收主机');
    await capture(client,'#threadPane','13-imported-host-origin');
    const resultId=await client.win.evaluate(()=>selected().id);
    assert.equal((await snapshot(client.win)).chats.find(c=>c.id===resultId).messages[1].sessionId,undefined);
    stage='unattended host startup and durable result';
    await host.app.close();apps.delete(host.app);
    await open(client.win);
    const peer=(await peers(client.win))[0];
    await assert.rejects(client.win.evaluate(id=>window.cognix.remote.status(id),peer.id),/暂时不可达/);
    assert.equal((await peers(client.win))[0].connected,true);
    await expect(connection(client.win)).toHaveAttribute('data-state','unavailable',wait);
    await expect(client.win.locator('#remoteStatus')).toHaveAttribute('data-state','error');
    await capture(client,'#remoteDialog','12-device-unreachable');
    const worker=await launch('host',true);
    await expect.poll(()=>client.win.evaluate(id=>window.cognix.remote.status(id).then(()=>true,()=>false),peer.id),wait).toBe(true);
    assert.equal(await worker.app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),0);
    await button(client.win,'重新连接').click();await expect(button(client.win,'查看任务').first()).toBeVisible(wait);
    await worker.app.close();apps.delete(worker.app);
    host=await launch('host');
    stage='explicit sync, image, limited access and conflict';
    await close(client.win);await saveDraft(client.win,'客户端原稿');
    await client.win.locator('#fileInput').setInputFiles({name:'draft.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
    await expect(client.win.locator('#attachments')).toContainText('draft');
    await open(client.win);await button(client.win,'同步当前对话').click();
    await expect(client.win.locator('#remoteStatus')).toContainText('同步完成',wait);
    await open(host.win);await hostView(host.win);
    const limited=await code(host.win);await button(host.win,'连接到主机').click();await pair(host,limited,'主机上的同步测试设备',false);
    const historyPeer=(await peers(host.win))[0];
    await assert.rejects(host.win.evaluate(id=>window.cognix.remote.jobs(id),historyPeer.id),/没有远程执行/);
    await button(host.win,'取回此对话').click();
    await expect(host.win.locator('#prompt')).toHaveValue('客户端原稿',wait);
    const hostChat=await host.win.evaluate(()=>selected().id);
    const copied=(await snapshot(host.win)).chats.find(c=>c.id===hostChat);
    assert.equal((await host.win.evaluate(a=>window.cognix.loadImage(a),copied.draftFiles[0])).dataUrl.split(',')[1],png);
    await close(client.win);await saveDraft(client.win,'客户端冲突版本');
    await saveDraft(host.win,'另一实例冲突版本');await open(host.win);await button(host.win,'同步当前对话').click();
    await expect(host.win.locator('#remoteStatus')).toContainText('同步完成',wait);
    await open(client.win);await button(client.win,'同步当前对话').click();
    await expect(client.win.locator('#remoteStatus')).toContainText('两边都有修改',wait);
    const drafts=(await snapshot(client.win)).chats.map(c=>c.draft);
    assert.ok(drafts.includes('客户端冲突版本') && drafts.includes('另一实例冲突版本'));
    stage='handoff and revoke';
    await button(client.win,'准备交接当前对话').click();
    const preview=await client.win.locator('#remotePrompt').inputValue();
    assert.match(preview,/COGNIX-OK-1/);assert.doesNotMatch(preview,/客户端冲突版本|draft\.png/);
    await client.win.locator('#remotePrompt').fill(preview+'REMOTE_HANDOFF_NEW_RUN');
    await button(client.win,'提交远程任务').click();
    await expect(modal(client.win)).toContainText('COGNIX-OK-2',wait);
    await expect(client.win.locator('#remoteJobDetail')).toContainText('已完成',wait);
    assert.match(JSON.stringify(provider.requests[1]),/REMOTE_HANDOFF_NEW_RUN/);
    assert.match(JSON.stringify(provider.requests[1]),/COGNIX-OK-1/);
    await hostView(host.win);
    await host.win.evaluate(d=>window.cognix.providers.save(d),{id:'revocation-provider',name:'撤销运行模型',protocol:'openai-responses',
      baseUrl:revokeProvider.baseUrl,apiKey:revokeProvider.apiKey,models:[{id:revokeProvider.model,name:revokeProvider.model}]});
    await close(host.win);await open(host.win);
    await host.win.locator('#remoteHostConnection').selectOption('revocation-provider');
    await button(host.win,'保存主机设置').click();
    await expect.poll(async()=> {
      const current=await host.win.evaluate(async()=> (await window.cognix.remote.info()).host.providerId);
      const notice=await host.win.locator('#remoteStatus').textContent();
      return notice || current;
    },wait).toBe('revocation-provider');
    await client.win.locator('#remotePrompt').fill('REMOTE_VERIFY_ACTIVE_REVOCATION');
    await button(client.win,'提交远程任务').click();
    await expect.poll(()=>revokeProvider.requests.length,wait).toBe(1);
    await expect(button(client.win,'停止主机任务')).toBeVisible(wait);
    await host.win.locator('.remote-device-row').filter({hasText:'第二个客户端'}).getByRole('button',{name:'撤销',exact:true}).click();
    await button(host.win,'确认撤销').click();
    await expect(host.win.locator('.remote-device-row').filter({hasText:'第二个客户端'})).toHaveCount(0,wait);
    await expect.poll(()=>host.win.evaluate(async()=> (await window.cognix.remote.info()).host.jobs[0].status),wait).toBe('cancelled');
    await button(client.win,'刷新主机状态').or(button(client.win,'重新连接')).click();
    await expect(client.win.locator('#remoteStatus')).toContainText('已撤销',wait);
    assert.deepEqual(errors,[]);
    console.log('PASS: Windows dual-profile permission preview/pair, real Codex on worker, disconnect/restart/reconnect, persistent headless host, image sync/conflict, reviewed text handoff and revocation.');
  } catch(error) {console.error('Stage:',stage);throw error;}
  finally {
    release();releaseRevocation();
    for (const app of [...apps].reverse()) await app.close().catch(()=>{});
    await Promise.all([provider.close(),revokeProvider.close()]);
    if (path.dirname(dir)===base && path.basename(dir).startsWith('cognix-remote-e2e-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

'use strict';
const {revealSidebarActions}=require('./sidebar-actions-fixture.cjs');

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {once}=require('node:events');
const {createRequire}=require('node:module');
const {ConversationFile}=require('../desktop/storage.cjs');
const {request,parseLink}=require('../desktop/collaboration-wire.cjs');
const {png}=require('./backup-fixture.cjs');
const {appearance,capture}=require('./visual-v19-fixture.cjs');

const root=path.resolve(__dirname,'..'),exe=process.env.COGNIX_REVIEW_EXE;
const fromTests=createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=fromTests('playwright');
const {expect}=fromTests('playwright/test');
const wait={timeout:15000};

async function freePort() {
  const server=net.createServer().listen(0,'127.0.0.1');await once(server,'listening');
  const result=server.address().port;await new Promise(resolve=>server.close(resolve));return result;
}

async function verify() {
  const base=await fs.realpath(os.tmpdir()),dir=await fs.mkdtemp(path.join(base,'cognix-collab-e2e-'));
  const apps=new Set(),errors=[];let stage='startup';
  const port=await freePort(),remotePort=await freePort();
  const box=profile=>profile.win.locator('#collaborationDialog');
  const btn=(profile,name)=>box(profile).getByRole('button',{name,exact:true});
  const body=profile=>box(profile).locator('.share-object');
  const status=profile=>box(profile).getByRole('status');
  const use=(profile,method,...args)=>profile.win.evaluate(({method,args})=>window.cognix.collaboration[method](...args),{method,args});
  const manage=(profile,action,input)=>use(profile,'host',action,input);
  const info=profile=>use(profile,'info');
  const close=profile=>btn(profile,'关闭分享与协作').click();
  const fresh=(profile)=>btn(profile,'刷新共享内容').click();
  function nameLabels(profile,label) {return box(profile).getByLabel(label,{exact:true});}
  async function open(profile) {
    if (await box(profile).count()) await close(profile);
    await revealSidebarActions(profile.win);
    await profile.win.locator('#openCollaboration').click();await expect(box(profile)).toBeVisible(wait);
  }
  async function syncLink(profile,link) {
    await open(profile);await btn(profile,'打开链接或邀请').click();
    await nameLabels(profile,'完整的 CogniX 链接').fill(link);await btn(profile,'打开链接').click();
  }
  async function launch(name,worker=false) {
    const data=path.join(dir,name);
    await fs.mkdir(path.join(data,'codex-home'),{recursive:true});
    await fs.writeFile(path.join(data,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:false,pet:false,notifications:false,theme:'light',language:'zh-CN'}));
    const app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+data,...(worker ? ['--collaboration-worker'] : [])],
      env:{...process.env,CODEX_HOME:path.join(data,'codex-home')},timeout:30000});
    apps.add(app);
    if (worker) return {app,data};
    const win=await app.firstWindow();win.on('pageerror',error=>errors.push(error.message));
    win.on('dialog',prompt=>prompt.accept());
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main',wait);
    return {app,win,data};
  }
  async function stop(profile) {await profile.app.close();apps.delete(profile.app);}
  async function published(profile,title) {return (await info(profile)).host.objects.find(row=>row.title===title);}
  async function grant(host,row,member,role) {
    const {policyRevision}=await manage(host,'get',{id:row.id});
    return manage(host,'grant',{id:row.id,member,role,policyRevision});
  }

  try {
    const hostPath=path.join(dir,'owner');await fs.mkdir(hostPath);
    const history=new ConversationFile(path.join(hostPath,'conversations.json'));
    await history.write({version:2,selected:'old-chat',chats:[{id:'old-chat',title:'本机聊天标题',headId:'answer-new',updated:10,
      harness:'codex',draft:'PRIVATE UNSENT DRAFT',cwd:'C:\\private\\workspace',messages:[
        {id:'question',role:'user',parentId:null,text:'PRIVATE QUESTION',attachments:[png,
          {kind:'text',name:'选择这条引用',format:'chat',sourceChatId:'OTHER-PRIVATE-CHAT',text:'SELECTED REFERENCE'},
          {kind:'text',name:'排除文本.txt',format:'txt',text:'EXCLUDED ATTACHMENT'}]},
        {id:'answer-old',role:'assistant',parentId:'question',text:'OLD-ANSWER-ONLY',status:'done',sessionId:'native-to-exclude'},
        {id:'answer-new',role:'assistant',parentId:'question',text:'NEW-ANSWER-EXCLUDED',status:'done'},
      ]}]});
    let A=await launch('owner'),B=await launch('guest');
    await appearance(A,{theme:'light',fontSize:'standard'},[1200,810]);
    stage='host configuration and exact answer preview';
    await open(A);await nameLabels(A,'回环端口').fill(String(port));
    await nameLabels(A,'启用协作主机').check();await nameLabels(A,'允许持链接者在浏览器查看').check();
    await btn(A,'保存协作设置').click();await expect(box(A)).toContainText('主机在线',wait);
    await close(A);
    await A.win.locator('[data-id=answer-new]').getByRole('button',{name:'上一版本'}).click();
    await A.win.locator('[data-id=answer-old]').getByRole('button',{name:'更多回复操作',exact:true}).click();
    await A.win.getByRole('menuitem',{name:'分享此回答',exact:true}).click();
    await expect(box(A)).toContainText('OLD-ANSWER-ONLY',wait);
    await expect(box(A)).not.toContainText('NEW-ANSWER-EXCLUDED');
    await nameLabels(A,'共享标题').fill('旧回答分享');
    await nameLabels(A,'附件 · 图.png').check();await nameLabels(A,'引用 · 选择这条引用').check();
    await capture(A,'#collaborationDialog','01-share-preview');
    await btn(A,'发布所选内容').click();await expect(body(A)).toContainText('SELECTED REFERENCE',wait);
    const answer=await published(A,'旧回答分享');assert.ok(answer);
    await btn(A,'生成浏览器查看链接').click();
    const publicLink=await nameLabels(A,'生成的分享链接').inputValue(wait);
    await expect(btn(A,'复制链接')).toBeFocused();
    await A.win.evaluate(()=>{
      Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async text=>{window.copiedV19Link=text;}});
    });
    await btn(A,'复制链接').press('Enter');
    await expect(status(A)).toHaveAttribute('data-state','success');
    assert.equal(await A.win.evaluate(()=>window.copiedV19Link),publicLink);
    await capture(A,'#collaborationDialog','02-link-copied');
    await A.win.evaluate(()=>{
      Object.defineProperty(navigator.clipboard,'writeText',{configurable:true,value:async()=>{throw new Error('test clipboard unavailable');}});
    });
    await btn(A,'复制链接').press('Enter');
    await expect(status(A)).toHaveAttribute('data-state','error');
    await expect(status(A)).toContainText('Ctrl+C');
    await expect(nameLabels(A,'生成的分享链接')).toBeFocused();
    await capture(A,'#collaborationDialog','03-copy-recovery');
    await A.win.evaluate(()=>{delete navigator.clipboard.writeText;delete window.copiedV19Link;});
    const browserPage=B.app.waitForEvent('window');
    const viewerId=await B.app.evaluate(({BrowserWindow},url)=>{
      const browser=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true}});
      void browser.loadURL(url);return browser.id;
    },publicLink);
    const viewer=await browserPage;
    await expect(viewer.locator('#content')).toContainText('OLD-ANSWER-ONLY',wait);
    await expect(viewer.locator('#content')).toContainText('SELECTED REFERENCE');
    assert.equal(await viewer.locator('#content img').getAttribute('src'),png.dataUrl);
    await expect(viewer.locator('#content')).not.toContainText(/PRIVATE|EXCLUDED|native-to-exclude/);

    stage='project inheritance and independent source';
    const projectId=await A.win.evaluate(async()=>{
      const result=await window.cognix.projectsChange({type:'create',name:'验收项目'});
      const id=result.projects.find(row=>row.name==='验收项目').id;
      await window.cognix.projectsChange({type:'savePage',projectId:id,title:'验收页面',text:'PAGE-ORIGINAL'});return id;
    });
    await close(A);await require('./sidebar-actions-fixture.cjs').revealSidebarActions(A.win);
    await A.win.locator('#openProjects').click();
    await A.win.locator('#projectPicker').selectOption(projectId);
    await A.win.getByRole('button',{name:'分享项目',exact:true}).click();
    await btn(A,'发布所选内容').click();
    await expect.poll(()=>published(A,'验收项目'),wait).toBeTruthy();
    const project=await published(A,'验收项目');
    await close(A);await A.win.getByRole('button',{name:/Space 页面/}).click();
    await A.win.getByRole('button',{name:'分享页面',exact:true}).click();
    await nameLabels(A,'从共享项目继承权限').selectOption(project.id);
    await nameLabels(A,'关联已发布来源（单独判断访问权限）').selectOption(answer.id);
    await btn(A,'发布所选内容').click();await expect(body(A)).toContainText('PAGE-ORIGINAL',wait);
    const page=await published(A,'验收页面');assert.equal(page.parent,project.id);
    await btn(A,'项目 · 验收项目').click();
    await nameLabels(A,'邀请角色').selectOption('edit');await btn(A,'生成一次性邀请').click();
    const invite=await nameLabels(A,'生成的分享链接').inputValue(wait);
    await syncLink(B,invite);await nameLabels(B,'成员显示名称').fill('验收成员');
    await btn(B,'接受邀请').click();await btn(B,'Space 页面 · 验收页面').click();
    await expect(body(B)).toContainText('PAGE-ORIGINAL',wait);
    await expect(btn(B,'打开来源 · 旧回答分享')).toHaveCount(0);
    const member=(await info(A)).host.members[0].id,peer=(await info(B)).peers[0].id;
    await assert.rejects(use(B,'object',peer,answer.id,'get'),/无权|撤销/);
    await close(A);
    await expect(box(A)).toHaveCount(0,wait);
    for (let i=0;i<3 && await A.win.locator('dialog[open]').count();i++) await A.win.keyboard.press('Escape');
    await expect(A.win.locator('dialog[open]')).toHaveCount(0,wait);
    await open(A);
    await btn(A,'回答版本 · 旧回答分享').click();
    await appearance(A,{theme:'dark',fontSize:'extra-large'},[720,640]);
    await expect(A.win.locator('html')).toHaveAttribute('data-color-theme','dark',wait);
    await expect(A.win.locator('html')).toHaveAttribute('data-font-size','13.5',wait);
    const role=nameLabels(A,'调整 验收成员 的角色');
    await role.selectOption('view');
    await btn(A,'保存成员权限 · 验收成员').press('Enter');
    await expect(status(A)).toHaveAttribute('data-state','success');
    await expect(role).toBeFocused();
    await expect(box(A).locator('.share-member')).toContainText('当前权限 · 查看');
    await capture(A,'#collaborationDialog','04-member-role-narrow-dark');
    await fresh(B);
    await btn(B,'打开来源 · 旧回答分享').click();
    await expect(body(B)).toContainText('SELECTED REFERENCE',wait);
    await expect(body(B)).not.toContainText(/PRIVATE|EXCLUDED/);
    await expect(btn(B,'发送评论')).toHaveCount(0);
    await grant(A,answer,member,'deny');
    await role.selectOption('chat');
    await btn(A,'保存成员权限 · 验收成员').press('Enter');
    await expect(status(A)).toHaveAttribute('data-state','error');
    await expect(status(A)).toContainText('请刷新');
    await expect(role).toHaveValue('chat');
    await expect(btn(A,'保存成员权限 · 验收成员')).toBeFocused();
    await capture(A,'#collaborationDialog','05-role-conflict');
    await fresh(A);
    await expect(role).toHaveValue('deny');
    await A.win.keyboard.press('Escape');
    await expect(A.win.locator('#toggleSidebar')).toBeFocused();
    await fresh(B);await expect(status(B)).toContainText(/无权|撤销/);

    stage='server-side downgrade, comments and private continuation';
    const memberPage=(await manage(A,'get',{id:page.id})).link;
    await syncLink(B,memberPage);
    await box(B).getByText('编辑共享副本',{exact:true}).click();
    const editor=nameLabels(B,'共享页面正文');await editor.fill('EDITED BY TEAM');
    await btn(B,'保存共享编辑').click();await expect(status(B)).toContainText('共享副本已保存');
    await nameLabels(B,'写评论').fill('COMMENT-ONLY-ON-HOST');await btn(B,'发送评论').click();
    await expect(body(B)).toContainText('COMMENT-ONLY-ON-HOST');
    await box(B).getByText('编辑共享副本',{exact:true}).click();await editor.fill('STALE AFTER DOWNGRADE');
    await grant(A,page,member,'view');
    await btn(B,'保存共享编辑').click();await expect(status(B)).toContainText('当前角色没有此操作权限');
    await expect(body(B)).toContainText('EDITED BY TEAM');await expect(body(B)).not.toContainText('STALE AFTER DOWNGRADE');
    await expect(btn(B,'带入本机聊天')).toHaveCount(0);
    await grant(A,page,member,'chat');await fresh(B);
    await btn(B,'带入本机聊天').click();
    await expect(B.win.locator('#attachments')).toContainText('共享内容',wait);
    assert.match(await B.win.evaluate(()=>files(selected())[0].text),/EDITED BY TEAM/);
    assert.doesNotMatch(await B.win.evaluate(()=>files(selected())[0].text),/COMMENT-ONLY-ON-HOST|STALE/);
    assert.equal(await A.win.evaluate(async id=>(await window.cognix.projectsList()).projects.find(row=>row.id===id).pages[0].text,projectId),'PAGE-ORIGINAL');

    stage='unrelated remote credentials, link revoke and real host restart';
    await A.win.evaluate(port=>window.cognix.remote.host('configure',{enabled:true,port,harness:'codex'}),remotePort);
    const remote=await A.win.evaluate(()=>window.cognix.remote.host('invite',{run:true,history:true}));
    await B.win.evaluate(async data=>{
      const api=window.cognix.remote,preview=await api.preview({address:data.address,code:data.token});
      await api.pair({...preview,code:data.token,label:'Remote host',device:'Paired but independent'});
    },remote);
    const remoteToken=await B.app.evaluate(async ({safeStorage,app})=>{
      const {readFile}=process.getBuiltinModule('node:fs/promises'),path=process.getBuiltinModule('node:path');
      const [row]=JSON.parse(await readFile(path.join(app.getPath('userData'),'remote-devices.json'),'utf8'));
      return safeStorage.decryptString(Buffer.from(row.secret,'base64'));
    });
    const view=parseLink(publicLink);
    await assert.rejects(request(view.address,view.host,'/objects',{token:remoteToken}),{status:401});
    await manage(A,'link',{id:answer.id,active:false});
    await expect(viewer.locator('#status')).toContainText('链接已撤销',wait);
    await expect(viewer.locator('#content')).toBeHidden();
    await B.app.evaluate(({BrowserWindow},id)=>BrowserWindow.fromId(id)?.destroy(),viewerId);
    await syncLink(B,memberPage);await expect(body(B)).toContainText('EDITED BY TEAM',wait);
    await manage(A,'removeMember',{member});await fresh(B);await expect(status(B)).toContainText(/无权|撤销/);

    stage='ordinary export and restore exclude collaboration grants';
    const backup=path.join(dir,'ordinary-backup.cognix.json');
    await A.app.evaluate(({dialog},filename)=>{dialog.showSaveDialog=async()=>({filePath:filename,canceled:false});},backup);
    await A.win.evaluate(()=>window.cognix.privacy.export({}));
    const exported=await fs.readFile(backup,'utf8');assert.match(exported,/PAGE-ORIGINAL/);
    assert.doesNotMatch(exported,/COMMENT-ONLY-ON-HOST|EDITED BY TEAM|collaboration-host|collaboration-identities/);
    assert.ok(!exported.includes(answer.id) && !exported.includes(view.view));
    const restored=await launch('restore-only');
    await restored.app.evaluate(({dialog},filename)=>{dialog.showOpenDialog=async()=>({filePaths:[filename],canceled:false});},backup);
    await restored.win.evaluate(async()=>{
      const preview=await window.cognix.privacy.previewImport();
      return window.cognix.privacy.restore({token:preview.token,conflicts:'skip'});
    });
    const afterRestore=await info(restored);assert.deepEqual(afterRestore.host.objects,[]);assert.deepEqual(afterRestore.peers,[]);
    assert.equal(afterRestore.host.online,false);await stop(restored);

    await stop(B);await stop(A);
    A=await launch('owner',true);B=await launch('guest');
    await expect.poll(async()=>{try {await fetch(view.address+'/cognix/share');return true;} catch {return false;}},wait).toBe(true);
    assert.equal(A.app.windows().length,0);
    await assert.rejects(use(B,'link',publicLink),/无权|撤销/);
    await assert.rejects(use(B,'link',memberPage),/无权|撤销/);
    await assert.rejects(use(B,'link',invite),/失效|撤销/);
    assert.deepEqual(errors,[]);
    console.log('PASS: historical answer, exact attachments and excerpts, Chromium browser link, independent source authorization, inherited roles, stale editor downgrade, comments, local chat draft, isolated remote credentials, revocation and worker restart, ordinary backup restore.');
  } catch (error) {
    console.error('Stage:',stage);
    for (const app of apps) for (const window of app.windows()) {
      const visible=window.locator('#collaborationDialog[open]');
      if (await visible.count().catch(()=>0) === 1) console.error((await visible.innerText().catch(()=>'' )).slice(0,1200));
    }
    throw error;
  }
  finally {
    for (const app of apps) await app.close().catch(()=>{});
    if (path.dirname(dir)===base && path.basename(dir).startsWith('cognix-collab-e2e-'))
      await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

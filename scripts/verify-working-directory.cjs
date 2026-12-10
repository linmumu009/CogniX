'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {createHash} = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const output = process.env.COGNIX_WORKING_DIRECTORY_OUTPUT || path.join(root,'build','ui-refinement-0.27','04');
const before = process.argv.includes('--before');
const beforeRoadmap = process.argv.includes('--before-roadmap');
const clearFolder = process.argv.includes('--clear-folder');
const beforeCompact = process.argv.includes('--before-compact-strip');
const compactStrip = beforeCompact || process.argv.includes('--compact-strip');
const phase = before || beforeRoadmap || beforeCompact ? 'before' : 'after';
const wait = {timeout:20000};

async function installHarness(profile,log,release) {
  const harnesses = path.join(profile,'harnesses');
  const codex = path.join(harnesses,'codex');
  await fs.mkdir(codex,{recursive:true});
  await fs.copyFile(process.execPath,path.join(harnesses,'node.exe'));
  await fs.writeFile(path.join(codex,'launch.cjs'),harness.toString() + '\nharness(' +
    [log,release].map(value => JSON.stringify(value)).join(',') + ');');

  function harness(log,release) {
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    if (args.includes('--version')) {console.log('codex-cli 0.26.0');return;}
    const sessionId = args[1] === 'resume' ? args.at(-2) : 'fixture-session';
    let prompt = '';
    process.stdin.setEncoding('utf8').on('data',chunk => {prompt += chunk;}).on('end',() => {
      fs.appendFileSync(log,JSON.stringify({cwd:process.cwd(),args,prompt})+'\n');
      const waiting = setInterval(() => {
        if (!fs.existsSync(release)) return;
        clearInterval(waiting);
        console.log(JSON.stringify({type:'thread.started',thread_id:sessionId}));
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'已核对工作目录。'}}));
      },30);
    });
  }
}

function transcript(scene,projectId) {
  const messages = [];
  let parentId = null;
  for (let i = 1; i <= 10; i++) {
    messages.push({id:`${scene}-question-${i}`,parentId,role:'user',text:'整理发布记录，列出验收时要检查的事项。'});
    parentId = `${scene}-reply-${i}`;
    messages.push({id:parentId,parentId:`${scene}-question-${i}`,role:'assistant',status:'done',harness:'codex',
      sessionId:'historical-session',text:'### 发布验收记录\n\n核对本轮工作目录、交付文件和运行结果。将更换目录前的问答保留在原会话中。'});
  }
  return {scene,projectId,id:`${scene}-history`,title:'有消息的 '+scene+' 对话',headId:parentId,messages,
    draft:'',harness:'codex',providerId:'',providerRevision:'',model:'',updated:Date.now()};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-composer-folder-'));
  const projectFolder = path.join(profile,'发布工作区');
  const otherFolder = path.join(profile,'Release workspace with a long folder name for narrow windows');
  const defaultFolder = path.join(profile,'workspace');
  const log = path.join(profile,'calls.jsonl');
  const release = path.join(profile,'finish-reply');
  const errors = [];
  const exe = process.env.COGNIX_REVIEW_EXE;
  const launch = () => _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
    args:[...(exe ? [] : [root]),'--user-data-dir='+profile],cwd:profile,timeout:30000});
  let app;
  try {
    await fs.mkdir(projectFolder);
    await fs.mkdir(otherFolder);
    await fs.mkdir(output,{recursive:true});
    if (!before) await installHarness(profile,log,release);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      theme:clearFolder ? 'dark' : 'light',language:'zh-CN',hotkey:'',tray:false,pet:false,notifications:false,
    }));
    app = await launch();
    const page = await app.firstWindow();
    page.on('pageerror',error => errors.push(error.message));
    const win = await app.browserWindow(page);
    const prompt = page.locator('#prompt');
    const folder = page.locator('#pickFolder');
    const projectControl = page.locator('#composerProject');
    const resize = async (width,height) => {
      await win.evaluate((window,size) => window.setContentSize(...size),[width,height]);
      await expect.poll(async () => Math.abs(await page.evaluate(() => innerWidth) - width)).toBeLessThanOrEqual(1);
    };
    const shot = async name => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await win.evaluate(async (window,filename) => {
        const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty screenshot: '+filename);
        await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
      },path.join(output,phase+'-'+name+'.png'));
    };
    const chooseScene = scene => require('./sidebar-actions-fixture.cjs').chooseChatPreset(page,scene);
    const button = name => page.getByRole('button',{name,exact:true});
    const form = page.locator('#composer');
    const modal = page.locator('#modal');
    const openTurnContext = async () => {
      const turnContext = page.locator('#pickProjectContext');
      if (await turnContext.isVisible()) await turnContext.press('Enter');
      else {
        await projectControl.press('Enter');
        await modal.getByRole('button',{name:'选择本轮上下文',exact:true}).press('Enter');
      }
    };
    const chooseProject = async name => {
      const dialog = page.locator('#projectsDialog');
      await dialog.locator('#projectPicker').selectOption({label:name});
      await dialog.getByRole('button',{name:'进入项目对话',exact:true}).click();
      await expect(dialog).toBeHidden();
    };
    const seed = (scene,projectId,cwd='') => page.evaluate(async chat => {
      if (!state.chats.some(existing => existing.id === chat.id)) state.chats.unshift(chat);
      openChat(chat.id);
      await save(true);
    },{...transcript(scene,projectId),cwd});
    await expect(page.locator('#startup')).toBeHidden();
    await resize(1240,810);
    await expect(folder).toBeVisible();
    if (before) await expect(page.locator('#workspaceHeader #pickFolder')).toHaveCount(1);
    else {
      await expect(folder).toHaveAccessibleName('选择工作目录 · 本机工作目录 · '+defaultFolder);
      await expect(page.locator('#workspaceHeader #pickFolder')).toHaveCount(0);
    }
    await prompt.blur();
    await shot('chat-no-folder');

    await app.evaluate(({dialog}) => {
      dialog.fixtureFolder = null;
      dialog.folderRequests = [];
      dialog.showOpenDialog = async (owner,options) => {
        dialog.folderRequests.push({owner:owner.id,...options});
        return {canceled:!dialog.fixtureFolder,filePaths:dialog.fixtureFolder ? [dialog.fixtureFolder] : []};
      };
    });
    const nextFolder = directory => app.evaluate(({dialog},value) => {dialog.fixtureFolder = value;},directory);
    const requests = () => app.evaluate(({dialog}) => dialog.folderRequests);
    if (clearFolder) {
      await verifyClearFolder();
      return;
    }
    await nextFolder(projectFolder);
    const projectId = await page.evaluate(async () => {
      const api = window.cognix;
      const directory = await api.chooseDirectory();
      const result = await api.projectsChange({type:'create',name:'发布验收项目',directory,instructions:'核对提交和便携版。'});
      state.projectCatalog = result;
      render();
      return result.projects[0].id;
    });
    if (compactStrip) {
      await verifyCompactStrip();
      return;
    }
    if (!before && !beforeRoadmap && !process.argv.includes('--project-detach')) {
      await prompt.fill('先写草稿，再选项目。');
      const draftId = await page.evaluate(() => selected().id);
      await page.locator('#composerProject').press('Enter');
      await modal.getByRole('button',{name:'发布验收项目',exact:true}).press('Enter');
      await expect(page.locator('#composerProject')).toHaveText('发布验收项目');
      await expect(prompt).toHaveValue('先写草稿，再选项目。');
      assert.equal(await page.evaluate(() => selected().id),draftId);
      await page.locator('#detachComposerProject').press('Enter');
      await expect(page.locator('#composerProject')).toHaveText('选择项目');
      await expect(prompt).toHaveValue('先写草稿，再选项目。');
      assert.equal(await page.evaluate(() => selected().id),draftId);
    }
    await chooseScene('work');
    await chooseProject('发布验收项目');
    await expect(page.locator('#folderName')).toHaveText(path.basename(projectFolder));
    if (beforeRoadmap) {
      await seed('codex',projectId,projectFolder);
      await prompt.fill('继续核对发布产物。');
      await prompt.blur();
      await shot('history-draft-before-folder');
      await nextFolder(otherFolder);
      await folder.press('Enter');
      await expect(folder).toHaveAttribute('title',otherFolder);
      await expect(modal).toBeHidden();
      assert.equal(await page.evaluate(() => selected().id),'codex-history');
      await shot('history-folder-replaced');
      console.log('BASELINE: choosing a different folder overwrote the historical chat in place.');
      return;
    }
    if (process.argv.includes('--project-detach')) {
      await verifyProjectDetach(projectId);
      return;
    }
    if (!before) {
      await expect(page.locator('#composerProject')).toHaveText('发布验收项目');
      await page.locator('#composerProject').press('Enter');
      await expect(page.locator('#modalTitle')).toHaveText('选择草稿的项目');
      await page.keyboard.press('Escape');
      await expect(page.locator('#composerProject')).toBeFocused();
      await openTurnContext();
      await expect(modal).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(projectControl).toBeFocused();
    }
    await prompt.blur();
    await shot('work-selected-folder');
    await chooseScene('codex');
    await expect(page.locator('#folderName')).toHaveText(path.basename(projectFolder));
    await prompt.blur();
    await shot('codex-selected-folder');
    await seed('chat',null);
    await expect(page.locator('#messages .assistant')).toHaveCount(10);
    await prompt.blur();
    await shot('chat-with-messages');

    if (before) {
      await page.evaluate(() => window.cognix.desktop.update({theme:'dark',language:'en'}));
      await expect(page.locator('html')).toHaveAttribute('lang','en');
      await resize(735,550);
      await shot('narrow-with-messages');
      assert.deepEqual(errors,[]);
      console.log('PASS: captured the shared 0.26.0 renderer after item 03 and before any item 04 changes.');
      return;
    }

    async function chooseDirectory(directory,key,expectedDefault) {
      const count = (await requests()).length;
      await nextFolder(directory);
      let trigger = folder;
      if (!await folder.isVisible()) {
        await projectControl.press('Enter');
        trigger = modal.getByRole('button',{name:/^选择工作目录/});
      }
      if (key) await trigger.press(key);
      else await trigger.click();
      await expect.poll(async () => (await requests()).length).toBe(count + 1);
      assert.deepEqual((await requests()).at(-1),{
        owner:await win.evaluate(window => window.id),title:'选择工作目录',
        properties:['openDirectory','createDirectory'],defaultPath:expectedDefault,
      });
    }

    await chooseScene('chat');
    await expect(folder).toHaveAccessibleName('选择工作目录 · 本机工作目录 · '+defaultFolder);
    await prompt.fill('换目录时保留这段草稿。');
    await prompt.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(folder).toBeFocused();
    const original = await page.evaluate(() => selected().id);
    await chooseDirectory(null,'Enter',defaultFolder);
    await expect(folder).toBeFocused();
    assert.equal(await page.evaluate(() => selected().id),original);
    await chooseDirectory(projectFolder,'Space',defaultFolder);
    await expect(folder).toHaveAttribute('title',projectFolder);
    await chooseDirectory(otherFolder,null,projectFolder);
    await expect(folder).toHaveAttribute('title',otherFolder);
    await expect(prompt).toHaveValue('换目录时保留这段草稿。');
    assert.equal(await page.evaluate(() => selected().id),original);
    assert.equal(await page.evaluate(async id => {
      await save(true);
      return (await window.cognix.loadState()).chats.find(chat => chat.id === id).cwd;
    },original),otherFolder);

    const projectFallback = path.join(profile,'project-workspaces',projectId);
    for (const scene of ['chat','work','codex']) {
      const inProject = scene !== 'chat';
      await seed(scene,inProject ? projectId : null,scene === 'codex' ? projectFolder : '');
      const expectedDefault = scene === 'codex' ? projectFolder : inProject ? projectFallback : defaultFolder;
      await expect(folder).toHaveAttribute('aria-label','选择工作目录 · 本机工作目录 · '+expectedDefault);
      await chooseDirectory(otherFolder,'Enter',expectedDefault);
      await expect(page.locator('#modalTitle')).toHaveText('在新目录续聊');
      await expect(modal).toContainText(otherFolder);
      await page.keyboard.press('Escape');
      await expect(modal).toBeHidden();
      await expect(inProject ? projectControl : folder).toBeFocused();
      assert.equal(await page.evaluate(() => selected().id),scene+'-history');
      await expect(folder).toHaveAttribute('aria-label','选择工作目录 · 本机工作目录 · '+expectedDefault);
      if (scene === 'codex') await shot('codex-with-messages');
    }
    await assert.rejects(fs.stat(projectFallback),{code:'ENOENT'});

    await page.locator('#openSideChat').click();
    await button('打开空白旁聊').click();
    const sideId = await page.evaluate(() => selected().id);
    const sideFolder = path.join(profile,'side-chat-workspaces',createHash('sha256').update(sideId).digest('hex'));
    await expect(folder).toHaveAccessibleName('选择工作目录 · 本机工作目录 · '+sideFolder);
    await assert.rejects(fs.stat(sideFolder),{code:'ENOENT'});
    await page.getByRole('button',{name:/返回原对话/}).click();
    await expect(page.locator('#messages .assistant')).toHaveCount(10);
    await prompt.fill('继续核对发布产物。');
    await page.locator('#fileInput').setInputFiles({name:'留在草稿的材料.txt',mimeType:'text/plain',buffer:Buffer.from('只在发送时传递此草稿附件。')});
    await expect(page.locator('#attachments .draft-material')).toHaveCount(1);
    await prompt.blur();
    await shot('history-draft-before-folder');
    await openTurnContext();
    await expect(page.locator('#modalTitle')).toHaveText('选择本轮上下文');
    await page.keyboard.press('Escape');
    await chooseDirectory(otherFolder,'Enter',projectFolder);
    await expect(page.locator('#modalTitle')).toHaveText('在新目录续聊');
    await expect(modal).toContainText('原对话保留目录、消息和原生会话');
    await modal.locator('summary').press('Enter');
    await expect(modal.locator('.context-preview')).toBeVisible();
    await shot('history-change-folder');
    await button('带上文字继续').click();
    await expect(folder).toHaveAttribute('title',otherFolder);
    await expect(prompt).toHaveValue('继续核对发布产物。');
    await expect(page.locator('#attachments .draft-material')).toContainText('留在草稿的材料.txt');
    const branchId = await page.evaluate(() => selected().id);
    assert.notEqual(branchId,'codex-history');
    assert.deepEqual(await page.evaluate(() => {
      const original = state.chats.find(chat => chat.id === 'codex-history');
      return {cwd:original.cwd,session:original.messages.at(-1).sessionId,project:selected().projectId};
    }),{cwd:projectFolder,session:'historical-session',project:projectId});
    await expect(page.locator('#messages .assistant').first()).toBeVisible();
    await expect(page.locator('#currentHarness')).toHaveText('Codex');
    await expect(page.locator('#pickHarness')).toBeEnabled();
    await expect(page.locator('#pickModel')).toBeEnabled();
    await prompt.press('Enter');
    await expect(form).toHaveAttribute('data-running','true');
    await expect(folder).toBeDisabled();
    await expect(folder).toHaveAttribute('title',otherFolder);
    await expect(page.locator('#pickHarness')).toBeDisabled();
    await expect(page.locator('#pickModel')).toBeDisabled();
    const requestCount = (await requests()).length;
    await folder.evaluate(control => control.click());
    assert.equal((await requests()).length,requestCount);
    await expect.poll(async () => fs.readFile(log,'utf8').then(raw => raw.trim(),() => ''),wait).toBeTruthy();
    const launched = JSON.parse((await fs.readFile(log,'utf8')).trim());
    assert.equal(launched.cwd,otherFolder);
    assert.ok(!launched.args.includes('resume') && !launched.args.includes('historical-session'));
    assert.ok(launched.prompt.includes('将更换目录前的问答保留在原会话中') && launched.prompt.includes('只在发送时传递此草稿附件。'));
    await shot('codex-running-folder-locked');
    await fs.writeFile(release,'finish');
    await expect(page.locator('#messages .assistant .message-content').last()).toHaveText('已核对工作目录。',wait);
    await expect(folder).toBeEnabled(wait);

    await seed('chat',null);
    await page.evaluate(() => window.cognix.desktop.update({theme:'dark',language:'en'}));
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    await resize(735,550);
    await shot('narrow-with-messages');
    await page.evaluate(id => openChat(id),branchId);
    await page.evaluate(() => window.cognix.desktop.update({fontSize:'extra-large'}));
    await expect.poll(() => win.evaluate(window => window.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
    await expect(folder).toHaveAttribute('aria-label','Choose working folder · Local working folder · '+otherFolder);
    const dimensions = await page.evaluate(() => {
      const rect = id => document.getElementById(id).getBoundingClientRect();
      const row = document.querySelector('.compose-context');
      const bounds = row.getBoundingClientRect();
      const visible = [...row.querySelectorAll('button')].filter(control => control.getClientRects().length);
      const controls = visible.map(control => control.getBoundingClientRect());
      return {bottom:rect('canvas').bottom - rect('composer').bottom,viewport:innerWidth,
        rowHeight:bounds.height,atComposer:Math.abs(bounds.bottom - rect('composer').top),
        oneRow:controls.every(control => control.top === controls[0].top && control.right <= bounds.right),
        projectOnly:visible.map(control => control.id).join(',') === 'composerProject,detachComposerProject',
        toolsFit:['pickHarness','pickModel','send'].every(id => rect(id).right <= innerWidth)};
    });
    assert.ok(dimensions.viewport < 680 && dimensions.oneRow && dimensions.projectOnly && dimensions.toolsFit,JSON.stringify(dimensions));
    assert.ok(dimensions.bottom >= 14 && dimensions.bottom <= 18 && dimensions.atComposer <= 1,JSON.stringify(dimensions));
    await shot('narrow-long-folder-130-percent');
    await fs.writeFile(path.join(output,'layout.json'),JSON.stringify(dimensions,null,2)+'\n');
    assert.deepEqual(errors,[]);
    console.log('PASS: Chat, Work and Codex blank and active conversations; working-folder defaults, select, switch and cancel; keyboard and focus; approved native picker arguments; project and side-chat isolation; branch starts a fresh CLI in the chosen directory; active run locks the control; long names at 130% fit above the docked composer.');

    async function verifyCompactStrip() {
      const strip = page.locator('.compose-context');
      const scope = page.locator('#folderScope');
      const clear = page.locator('#clearComposerFolder');
      await prompt.blur();
      await shot('strip-home');
      await page.locator('#composerProject').press('Enter');
      await modal.getByRole('button',{name:'发布验收项目',exact:true}).press('Enter');
      await expect(page.locator('#folderName')).toHaveText(path.basename(projectFolder));
      await expect(clear).toBeHidden();
      if (!beforeCompact) await expect(scope).toHaveText('项目默认');
      await prompt.blur();
      await shot('strip-project-default');

      await seed('codex',projectId,projectFolder);
      await prompt.fill('使用单独目录验证发布草稿。');
      await page.locator('#fileInput').setInputFiles({name:'发布草稿.txt',mimeType:'text/plain',buffer:Buffer.from('用于校验草稿随目录保留。')});
      await expect(page.locator('#attachments .draft-material')).toHaveCount(1);
      await chooseDirectory(otherFolder,'Enter',projectFolder);
      await expect(modal).toContainText('原对话保留目录、消息和原生会话');
      await button('只带草稿').click();
      await expect(page.locator('#folderName')).toHaveText(path.basename(otherFolder));
      await expect(prompt).toHaveValue('使用单独目录验证发布草稿。');
      await expect(page.locator('#attachments .draft-material')).toContainText('发布草稿.txt');
      await expect(projectControl).toBeEnabled(wait);
      if (!beforeCompact) await expect(folder).toBeHidden();
      if (!beforeCompact) await expect(scope).toHaveText('临时目录');

      await win.evaluate(window => window.setMinimumSize(400,400));
      await resize(650,580);
      await page.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large'}));
      await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
      await expect.poll(() => win.evaluate(window => window.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
      await prompt.blur();
      await shot('strip-temporary-narrow');
      const measures = await strip.evaluate(row => {
        const bounds = row.getBoundingClientRect();
        const form = document.getElementById('composer').getBoundingClientRect();
        const canvas = document.getElementById('canvas').getBoundingClientRect();
        const clear = document.getElementById('detachComposerProject').getBoundingClientRect();
        const project = document.getElementById('composerProject').getBoundingClientRect();
        return {height:bounds.height,bottom:canvas.bottom-form.bottom,attached:Math.abs(bounds.bottom-form.top),
          oneRow:[...row.querySelectorAll('button')].filter(el=>el.getClientRects().length).every(el => {
            const button = el.getBoundingClientRect();
            return button.top >= bounds.top && button.bottom <= bounds.bottom && button.right <= bounds.right+1;
          }), clearBesideName:clear.width > 0 && project.right <= clear.left+1};
      });
      await fs.writeFile(path.join(output,phase+'-strip-layout.json'),JSON.stringify(measures,null,2)+'\n');
      if (!beforeCompact) {
        assert.ok(measures.height <= 29 && measures.attached <= 1 && measures.bottom >= 14 && measures.bottom <= 18 &&
          measures.oneRow && measures.clearBesideName,JSON.stringify(measures));
        await projectControl.press('Enter');
        await modal.getByRole('button',{name:'恢复项目默认目录',exact:true}).press('Enter');
        await expect(page.locator('#folderName')).toHaveText(path.basename(projectFolder));
        await expect(scope).toHaveText('项目默认');
        await expect(clear).toBeHidden();
        await expect(prompt).toHaveValue('使用单独目录验证发布草稿。');
        await expect(page.locator('#attachments .draft-material')).toContainText('发布草稿.txt');
        const original = await page.evaluate(() => {
          const chat = state.chats.find(row => row.id === 'codex-history');
          return {cwd:chat.cwd,session:chat.messages.at(-1).sessionId,project:projectFor(selected()).directory};
        });
        assert.deepEqual(original,{cwd:projectFolder,session:'historical-session',project:projectFolder});

        await page.keyboard.press('Control+Shift+O');
        await expect(prompt).toHaveValue('');
        const draftId = await page.evaluate(() => selected().id);
        await chooseDirectory(otherFolder,'Enter',projectFolder);
        await expect(scope).toHaveText('临时目录');
        await page.keyboard.press('Control+Shift+O');
        await expect(page.locator('#folderName')).toHaveText(path.basename(projectFolder));
        assert.notEqual(await page.evaluate(() => selected().id),draftId);

        await page.evaluate(() => openChat('codex-history'));
        await expect(prompt).toHaveValue('使用单独目录验证发布草稿。');
        await expect(page.locator('#attachments .draft-material')).toContainText('发布草稿.txt');
        await expect(folder).toHaveAttribute('title',projectFolder);
        await fs.writeFile(release,'finish');
        await prompt.press('Enter');
        await expect.poll(() => fs.readFile(log,'utf8').then(raw => raw.trim(),() => ''),wait).toBeTruthy();
        const resumed = JSON.parse((await fs.readFile(log,'utf8')).trim());
        assert.equal(resumed.cwd,projectFolder);
        assert.ok(resumed.args.includes('resume') && resumed.args.includes('historical-session'),JSON.stringify(resumed.args));
        await expect(page.locator('#messages .assistant .message-content').last()).toHaveText('已核对工作目录。',wait);
      }
      assert.deepEqual(errors,[]);
      console.log('PASS: compact composer strip, explicit temporary folder and project default, retained draft and attachment.');
    }

    async function verifyClearFolder() {
      const manualFolder = path.join(profile,'manual','workspace');
      const clear = page.getByRole('button',{name:'取消选择工作目录',exact:true});
      const id = await page.evaluate(() => selected().id);
      await fs.mkdir(manualFolder,{recursive:true});
      await nextFolder(manualFolder);
      await expect(clear).toBeHidden();
      await folder.click();
      await expect(folder).toHaveAttribute('title',manualFolder);
      await expect(folder).toHaveText('workspace');
      await expect(page.locator('#detachComposerProject')).toBeHidden();
      const clearBounds = await clear.boundingBox();
      const folderBounds = await folder.boundingBox();
      assert.ok(clearBounds && folderBounds && clearBounds.x < folderBounds.x);
      await shot('standalone-workspace');
      await page.locator('.compose-area').screenshot({path:path.join(output,'workspace-close-button.png'),animations:'disabled'});
      await clear.click();
      await expect(clear).toBeHidden();
      await expect(folder).toHaveText('选择工作目录');
      await expect(prompt).toBeFocused();
      await shot('standalone-workspace-cleared');

      await folder.click();
      await expect(clear).toBeEnabled();
      await prompt.fill('手动工作目录');
      await prompt.press('Enter');
      await expect(form).toHaveAttribute('data-running','true',wait);
      await expect(clear).toBeDisabled();
      await expect.poll(() => fs.readFile(log,'utf8').then(raw => raw.trim(),() => ''),wait).toBeTruthy();
      await fs.writeFile(release,'finish');
      await expect(page.locator('#messages .assistant .message-content').last()).toHaveText('已核对工作目录。',wait);
      await expect(clear).toBeEnabled(wait);
      await prompt.fill('切回默认目录后的草稿');
      await clear.press('Enter');
      await expect(page.locator('#modalTitle')).toHaveText('在新目录续聊');
      await button('带上文字继续').click();
      await expect(prompt).toHaveValue('切回默认目录后的草稿');
      await expect(page.locator('#messages .assistant')).toHaveCount(1);
      const newId = await page.evaluate(() => selected().id);
      assert.notEqual(newId,id);
      await prompt.press('Enter');
      await expect.poll(() => fs.readFile(log,'utf8').then(raw => raw.trim().split('\n').length),wait).toBe(2);
      const [beforeClear,afterClear] = (await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(beforeClear.cwd,manualFolder);
      assert.equal(afterClear.cwd,defaultFolder);
      assert.ok(!afterClear.args.includes('resume') && !afterClear.args.includes('fixture-session'));
      await expect(page.locator('#messages .assistant .message-content').last()).toHaveText('已核对工作目录。',wait);
      await expect(folder).toBeEnabled(wait);
      await page.evaluate(() => save(true));
      await win.dispose();
      await app.close();
      app = null;
      app = await launch();
      const restored = await app.firstWindow();
      await expect(restored.locator('#startup')).toBeHidden();
      await expect(restored.locator('#folderName')).toHaveText('选择工作目录');
      await expect(restored.locator('#clearComposerFolder')).toBeHidden();
      assert.deepEqual(await restored.evaluate(original => ({id:selected().id,cwd:selected().cwd,
        original:state.chats.find(chat => chat.id === original)?.cwd}),id),{id:newId,cwd:'',original:manualFolder});
      assert.deepEqual(errors,[]);
      console.log('PASS: one-click clearing for an empty draft, history branches to the default folder and a new CLI session, active-run lock, and both folders persist after restart.');
    }

    async function verifyProjectDetach(projectId) {
      const detach = page.locator('#detachComposerProject');
      await expect(detach).toBeEnabled();
      await expect(projectControl.locator('[data-icon="folder"]')).toBeVisible();
      await expect(folder).toBeHidden();
      await expect(page.locator('#pickProjectContext')).toBeHidden();
      const draftId = await page.evaluate(() => selected().id);
      await prompt.fill('在普通对话继续这份草稿。');
      await shot('project-detach-before');
      await detach.click();
      await expect(detach).toBeHidden();
      await expect(page.locator('#projectsDialog')).toBeHidden();
      await expect(prompt).toHaveValue('在普通对话继续这份草稿。');
      await expect(prompt).toBeFocused();
      await expect(folder).toHaveAccessibleName('选择工作目录 · 本机工作目录 · '+defaultFolder);
      await expect.poll(() => page.evaluate(() => ({id:selected().id,projectId:selected().projectId}))).toEqual({id:draftId,projectId:null});
      await shot('project-detach-after');

      await seed('codex',projectId);
      const historyId = await page.evaluate(() => selected().id);
      await prompt.fill('在项目中核对发布产物。');
      await prompt.press('Enter');
      await expect(form).toHaveAttribute('data-running','true',wait);
      await expect(detach).toBeDisabled();
      await expect.poll(() => fs.readFile(log,'utf8').then(raw => raw.trim(),() => ''),wait).toBeTruthy();
      await fs.writeFile(release,'finish');
      await expect(page.locator('#messages .assistant .message-content').last()).toHaveText('已核对工作目录。',wait);
      await expect(detach).toBeEnabled(wait);
      await prompt.fill('在普通目录继续核对。');
      await page.evaluate(() => {
        pendingFiles.set(selected().id,[{kind:'text',name:'手动备注.txt',format:'txt',text:'手动备注'}]);
        render();
      });
      await openTurnContext();
      await page.getByRole('checkbox',{name:'项目指令',exact:true}).check();
      await button('应用到本轮').click();
      await expect(page.locator('#attachments .file-chip')).toHaveCount(2);
      await detach.press('Enter');
      await expect(page.locator('#attachments .file-chip')).toHaveCount(1);
      await expect(page.locator('#attachments')).toContainText('手动备注.txt');
      await expect(page.locator('#pickProjectContext')).toBeHidden();
      await expect(page.locator('#messages .assistant')).toHaveCount(0);
      await expect(folder).toHaveAccessibleName('选择工作目录 · 本机工作目录 · '+defaultFolder);
      await expect(page.locator('#sessions .session-row.selected')).toBeVisible();
      const newId = await page.evaluate(() => selected().id);
      assert.notEqual(newId,historyId);
      await prompt.press('Enter');
      await expect.poll(() => fs.readFile(log,'utf8').then(raw => raw.trim().split('\n').length),wait).toBe(2);
      const ordinaryRun = JSON.parse((await fs.readFile(log,'utf8')).trim().split('\n').at(-1));
      assert.equal(ordinaryRun.cwd,defaultFolder);
      assert.ok(!ordinaryRun.args.includes('resume') && !ordinaryRun.args.includes('fixture-session'));
      await expect(page.locator('#messages .assistant .message-content').last()).toHaveText('已核对工作目录。',wait);
      await expect(folder).toBeEnabled(wait);
      await page.evaluate(() => save(true));
      await win.dispose();
      await app.close();
      app = null;
      app = await launch();
      const restored = await app.firstWindow();
      await expect(restored.locator('#startup')).toBeHidden();
      const afterRestart = await restored.evaluate(ids => ids.map(id => {
        const chat = state.chats.find(item => item.id === id);
        return {id:chat.id,projectId:chat.projectId,cwd:chat.cwd,draft:chat.draft};
      }),[draftId,historyId,newId]);
      assert.deepEqual(afterRestart,[
        {id:draftId,projectId:null,cwd:'',draft:'在普通对话继续这份草稿。'},
        {id:historyId,projectId,cwd:'',draft:'在普通目录继续核对。'},
        {id:newId,projectId:null,cwd:'',draft:''},
      ]);
      await expect(restored.locator('#detachComposerProject')).toBeHidden();
      assert.deepEqual(errors,[]);
      console.log('PASS: one-click project detachment, active-run lock, draft and attachment retention, new CLI session in ordinary folder, and restart persistence.');
    }
  } finally {
    if (app) await app.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-composer-folder-')) {
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
    }
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

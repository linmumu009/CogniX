'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');
const {stepGateway} = require('./step-interaction-fixture.cjs');
const {bridgePaths} = require('../desktop/bridge.cjs');
const {providerEnvironment} = require('../desktop/provider-runtime.cjs');
const Turn = require('../renderer/conversation-turn.js');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const baseline = process.argv.includes('--baseline');
const recorded = process.argv.includes('--recorded-turn');
const toolbarBefore = process.argv.includes('--toolbar-before');
const toolbar = toolbarBefore || process.argv.includes('--toolbar-layout');
const upgraded = process.env.COGNIX_REVIEW_CODEX_LIBRARY;
const out = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,toolbar ? 'build/qa-composer-layout-07' : 'build/input-refinement-0.28/01'));
const exe = process.env.COGNIX_REVIEW_EXE || (baseline ? path.join(root,'dist/CogniX-0.27.0-win-x64/CogniX.exe') : undefined);
const windowExe = exe || process.env.COGNIX_TEST_ELECTRON_EXE || path.join(root,'build/electron-45.6.0/electron.exe');
const wait = {timeout:45000};

async function verify() {
  await fs.mkdir(out,{recursive:true});
  const profile = await fs.mkdtemp(path.join(out,'profile-'));
  const codexHome = path.join(profile,'codex-home');
  const stepHome = path.join(profile,'step-home');
  const work = path.join(profile,'workspace');
  const marker = path.join(work,'cognix-approval-test.txt');
  const stepReceipts = path.join(profile,'step-decisions.json');
  const gateway = await taskProvider({planBeforeApproval:!upgraded,gateApprovedReply:recorded});
  const step = await stepGateway();
  const errors = [];
  let app, page;
  const panel = target => target.locator('#composerApprovalRequests');
  const cards = target => panel(target).locator('.composer-approval-card');
  const action = (card,decision) => card.locator('[data-decision='+decision+']');
  const selectChat = async (title,target = page) => {
    await target.locator('#sessions').getByRole('button',{name:title,exact:true}).click();
    await expect(target.locator('#pageTitle')).toHaveText(title);
  };
  const send = async (prompt,target = page) => {
    await target.locator('#prompt').fill(prompt);
    await target.locator('#send').click();
  };
  const idle = (target = page) => expect(target.locator('#composer')).toHaveAttribute('data-running','false',wait);
  const output = scenario => gateway.calls.filter(row => row.scenario === scenario).at(-1)?.outputs.at(-1)?.output;
  const proof = (scenario,pattern) => expect.poll(() => output(scenario),wait).toMatch(pattern);
  const receipt = target => target.evaluate(() => {
    const reply = activeIn(selected().id).reply;
    return {runId:reply.pendingRunId,replyId:reply.id,requestId:CognixTasks.waiting(reply)[0].requestId};
  });
  const sendReceipt = (target,ticket,decision) => target.evaluate(async ({runId,replyId,requestId,decision}) => {
    try {await window.cognix.controlRun(runId,{type:'respond',replyId,requestId,decision});return true;}
    catch {return false;}
  },{...ticket,decision});
  async function capture(name,target = page,size) {
    const win = await app.browserWindow(target);
    try {
      if (size) await win.evaluate((window,{size,toolbar}) => {
        if (toolbar) window.setMinimumSize(300,300);
        window.setContentSize(...size);
      },{size,toolbar});
      if (size && toolbar) await expect.poll(() => target.evaluate(() => innerWidth)).toBe(size[0]);
      await target.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await win.evaluate(async (window,destination) => {
        const frame = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (frame.isEmpty()) throw new Error('Empty Electron capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(destination,frame.toPNG());
      },path.join(out,name+'.png'));
    } finally {await win.dispose();}
  }
  const launch = () => _electron.launch({executablePath:windowExe,
    args:[...(exe ? [] : [root]),...(toolbar ? [] : ['--headless']),'--force-device-scale-factor=1','--user-data-dir='+profile],
    timeout:45000,env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codexHome,STEP_CODING_AGENT_DIR:stepHome,
      NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}});
  async function open() {
    app = await launch();
    app.on('window',target => target.on('pageerror',error => errors.push(error.message)));
    page = await app.firstWindow();
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
    await expect(page.locator('#send')).toBeVisible(wait);
  }
  try {
    await Promise.all([codexHome,stepHome,work].map(directory => fs.mkdir(directory)));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      firstConnectionConfigured:true,theme:'light',language:'zh-CN',hotkey:'',tray:false,notifications:false,pet:false,
      ...(toolbar && {motion:'reduced'}),
    }));
    await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([work]));
    await open();
    const saveProvider = (id,g,protocol) => page.evaluate(draft=>window.cognix.providers.save(draft),{
      id,name:toolbar ? '本地测试供应商 · 长名称布局验收' : id,protocol,baseUrl:g.baseUrl,apiKey:g.apiKey,
      models:[{id:g.model,name:toolbar ? '超长模型名称 / Enterprise reasoning and multimodal preview 2026-12-08' : g.model,
        ...(toolbar ? {reasoningLevels:['low','medium','high']} : {})}],
    });
    const connection = await saveProvider('local-codex',gateway,'openai-responses');
    const stepConnection = baseline || upgraded || toolbar ? null : await saveProvider('local-step',step,'openai-chat');
    await app.close();app = null;
    if (stepConnection) {
      const resources = exe ? path.join(path.dirname(path.resolve(exe)),'resources') : '';
      const bridge = bridgePaths(root,Boolean(exe),resources,profile);
      Object.assign(bridge.env,{HOME:profile,USERPROFILE:profile,STEP_CODING_AGENT_DIR:stepHome});
      const provider = {...stepConnection,apiKey:step.apiKey};
      const env = providerEnvironment(bridge,'stepcode',step.model,provider);
      const extensions = path.join(env.STEP_CODING_AGENT_DIR,'extensions');
      await fs.mkdir(extensions,{recursive:true});
      await fs.writeFile(path.join(extensions,'approval-qa.ts'),`
import {writeFileSync} from 'node:fs';
export default function (pi) {
  pi.on('input',async (event,ctx) => {
    if (!event.text.includes('STEPCASE_MULTIPLE')) return;
    const results = await Promise.all([
      ctx.ui.confirm('核对测试记录 A','本地验收标记 A'),
      ctx.ui.confirm('核对测试记录 B','本地验收标记 B'),
      ctx.ui.input('验收附言','填入文字')
    ]);
    writeFileSync(${JSON.stringify(stepReceipts)},JSON.stringify(results));
  });
}`);
    }
    const chats = [['codex-qa','审批验收','codex',connection,gateway.model],['other','其他对话','codex',connection,gateway.model]];
    if (stepConnection) chats.push(['step-qa','扩展确认验收','stepcode',stepConnection,step.model]);
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'codex-qa',
      chats:chats.map(([id,title,harness,c,model])=>({id,title,harness,model,cwd:work,
        providerId:c.id,providerRevision:c.revision,updated:Date.now(),messages:[],draft:''}))}));
    await open();
    const win = await app.browserWindow(page);
    try {await win.evaluate(window=>window.setContentSize(1080,740));}
    finally {await win.dispose();}
    await expect(page.locator('#composerApproval')).toHaveAccessibleName(/请求批准/,wait);
    if (upgraded) {
      const trigger = page.locator('#composerApproval');
      const menu = page.locator('#workspaceMenu');
      const codexInfo = () => page.evaluate(async () => (await window.cognix.listHarnesses()).find(item => item.id === 'codex'));
      assert.equal((await codexInfo()).version,'0.117.0');
      await trigger.click();
      await menu.getByRole('menuitemradio',{name:'帮我批准'}).click();
      await fs.cp(path.join(path.resolve(upgraded),'codex'),path.join(profile,'harnesses','codex'),{recursive:true});
      await page.evaluate(()=>detect());
      await expect(trigger).toHaveAccessibleName(/帮我批准/);
      const codex = await codexInfo();
      assert.equal(codex.version,'0.173.0');
      assert.equal(codex.versionVerified,false,'Approval support must leave extension verification unchanged');
      assert.deepEqual(codex.approval.modes.text,['ask','guardian','codex-full-access','codex-custom']);
      await trigger.click();
      await expect(menu.getByRole('menuitemradio')).toHaveCount(4);
      await capture('00-upgraded-codex-menu');
      await menu.getByRole('menuitemradio',{name:'请求批准'}).click();
    }
    if (recorded) await page.evaluate(() => {
      window.recordedTurn = [];
      window.cognix.onRunEvent(event => window.recordedTurn.push({event,at:Date.now()}));
    });
    await send('TASKCASE_ALLOW');
    await expect.poll(() => gateway.counts.get('ALLOW'),wait).toBe(upgraded ? 1 : 2);
    gateway.release('ALLOW');
    await expect(page.locator('#turnProgress')).toContainText('待处理',wait);
    await assert.rejects(fs.access(marker),{code:'ENOENT'});
    if (baseline) {
      await expect(panel(page)).toHaveCount(0);
      await capture('01-before-input');
      await page.locator('#turnProgress').click();
      await capture('02-before-task-runs');
      await page.locator('#taskDialog').getByRole('button',{name:'允许本次',exact:true}).click();
      await proof('ALLOW',/COGNIX_SAFE_APPROVAL/);
      console.log('PASS baseline: same real command required Task Runs to approve.');
      return;
    }

    const card = cards(page).first();
    const taskDialog = page.locator('#taskDialog');
    await expect(panel(page)).toBeVisible(wait);
    if (toolbar) {
      const prefix = toolbarBefore ? 'before' : 'after';
      const files = Array.from({length:4},(_,index) => ({name:`桌面验收附件-${index+1}-中文长文件名.txt`,
        mimeType:'text/plain',buffer:Buffer.from(`toolbar-attachment-${index+1}`)}));
      await page.locator('#fileInput').setInputFiles(files);
      await expect(page.locator('#attachments .draft-material')).toHaveCount(files.length,wait);
      await page.locator('#prompt').click();
      await page.locator('#prompt').press('End');
      await page.keyboard.insertText('TASKCASE_TOOLBAR');
      assert.equal(await page.locator('#composer').evaluate(node => getComputedStyle(node).outlineStyle),'none');
      await page.locator('#prompt').blur();
      for (const [theme,width,height] of [['light',1240,820],['dark',1240,820],['light',390,630],['dark',390,630],['dark',306,510]]) {
        await page.evaluate(theme => window.cognix.desktop.update({theme}),theme);
        await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
        await capture(`${prefix}-${theme}-${width}`,page,[width,height]);
        if (toolbarBefore) continue;
        await expect(page.locator('#pickHarness')).toHaveAccessibleName(/Codex/);
        await expect(page.locator('#pickModel')).toHaveAccessibleName(/Enterprise reasoning/);
        await expect(page.locator('#researchOptions')).toHaveAccessibleName('本轮网页工具');
        await expect(page.locator('#openMedia')).toHaveAccessibleName('图像与语音');
        await expect(page.locator('#researchOptions,#openMedia').filter({hasText:/\S/})).toHaveCount(0);
        await expect(action(card,'allow')).toBeInViewport({ratio:.99});
        await expect(page.locator('#send')).toBeInViewport({ratio:.99});
        for (const label of ['#currentEffort','#currentHarness','#composerApproval span'])
          await expect(page.locator(label)).toBeVisible();
        await expect(page.locator('#currentProvider')).toBeHidden();
        const layout = await page.locator('.compose-tools').evaluate(row => ({
          model:row.querySelector('#currentModelName').getBoundingClientRect().width,
          actionsBelow:row.querySelector('.compose-actions').getBoundingClientRect().top >
            row.querySelector('.compose-utilities').getBoundingClientRect().bottom,
          tools: [...row.querySelectorAll('button:not([hidden])')].map(button => button.id),
        }));
        assert.ok(layout.model>=90,`model label loses its space at ${width}px`);
        assert.equal(layout.actionsBelow,width!==1240);
        assert.deepEqual(layout.tools,['pickFiles','composerApproval','researchOptions','openMedia','pickHarness','pickModel','send']);
        assert.ok(await page.locator('.compose-tools').evaluate(row => {
          const bounds = row.getBoundingClientRect();
          const boxes = [...row.querySelectorAll('button:not([hidden])')].map(button => button.getBoundingClientRect());
          return boxes.every((box,index) => box.width >= 27 && box.left >= bounds.left-1 && box.right <= bounds.right+1 &&
            boxes.slice(index+1).every(other => box.right <= other.left || other.right <= box.left ||
              box.bottom <= other.top || other.bottom <= box.top));
        }),`toolbar buttons overlap or overflow at ${width}px`);
      }
      await action(card,'allow').click();
      await proof('ALLOW',/COGNIX_SAFE_APPROVAL/);
      await idle();
      await expect(panel(page)).toBeHidden();
      await expect(page.locator('#send')).toBeEnabled();
      await page.locator('#send').click();
      await expect.poll(() => gateway.calls.find(call => call.scenario==='TOOLBAR')?.userText,wait).toContain('toolbar-attachment-4');
      const received = gateway.calls.find(call => call.scenario==='TOOLBAR').userText;
      for (const [i,file] of files.entries()) {
        assert.ok(received.includes(file.name));
        assert.ok(received.includes(`toolbar-attachment-${i+1}`));
      }
      await idle();
      await expect(page.locator('#attachments')).toBeHidden();
      await page.keyboard.press('Shift+F6');
      await expect(page.locator('#prompt')).toBeFocused();
      await expect(page.locator('#composer')).toHaveCSS('outline-width','2px');
      const harness = page.locator('#pickHarness');
      await harness.press('Enter');
      await expect(page.locator('#modal .harness-options')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(harness).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.locator('#pickModel')).toBeFocused();
      await expect(page.locator('#pickModel')).toHaveCSS('outline-width','2px');
      assert.deepEqual(errors,[]);
      assert.deepEqual(gateway.errors,[]);
      console.log('PASS: long model, pending approval, 4 attachments, one-click decision and real follow-up send across Windows widths.');
      return;
    }
    await expect(card.locator('.composer-approval-preview')).toHaveText(/^Set-Content -LiteralPath.*cognix-approval-test.txt/s);
    await expect(taskDialog).toBeHidden();
    await expect(action(card,'allowSession')).toHaveCount(0);
    const initial = await receipt(page);
    assert.equal(await sendReceipt(page,initial,'allowSession'),false);
    assert.equal(await sendReceipt(page,{...initial,replyId:'wrong-reply'},'allow'),false);
    await assert.rejects(fs.access(marker),{code:'ENOENT'});
    await capture('03-after-input-light-zh');
    const toggle = card.getByRole('button',{name:'详情',exact:true});
    await toggle.press('Enter');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    await expect(card.locator('.composer-approval-detail')).toContainText(work);
    await capture('04-after-details-light-zh');
    await toggle.press('Enter');

    if (recorded) {
      const row = page.locator('#sessions [data-chat-id="codex-qa"]');
      const reply = page.locator('#message-'+initial.replyId);
      await expect(row.locator('.session-indicator')).toHaveAttribute('data-status','waiting',wait);
      await expect(reply.locator('.run-fold-toggle')).toHaveAttribute('data-state','waiting',wait);
      await action(card,'allow').click();
      await proof('ALLOW',/COGNIX_SAFE_APPROVAL/);
      await expect(panel(page)).toBeHidden(wait);
      await expect.poll(() => gateway.counts.get('ALLOW'),wait).toBe(upgraded ? 2 : 3);
      await selectChat('其他对话');
      await expect(row.locator('.session-indicator')).toHaveAttribute('data-status','running');
      gateway.release('ALLOW');
      await expect(row.locator('.session-indicator')).toHaveAttribute('data-status','unread',wait);
      await capture('07-background-unread');

      const frames = await page.evaluate(() => window.recordedTurn);
      const kinds = new Set(frames.map(({event}) => event.type));
      for (const type of ['delta','step','request','requestResolved','done']) assert.ok(kinds.has(type),type);
      const terminal = frames.find(({event}) => event.type === 'done').event;
      const owner = await app.browserWindow(page);
      try {
        await owner.evaluate((window,event) => window.webContents.send('run:event',event),terminal);
      } finally {await owner.dispose();}
      await expect.poll(() => page.evaluate(() => window.recordedTurn.filter(row=>row.event.type === 'done').length),wait).toBe(2);

      await selectChat('审批验收');
      await expect(row.locator('.session-indicator')).toHaveCount(0,wait);
      await expect(reply.locator('.message-content')).toHaveText('ALLOW_FINISHED');
      await expect(reply.locator('.run-fold-toggle')).toHaveAttribute('data-state','done');
      const snapshot = () => page.evaluate(async () => {
        if (!await save(true)) throw new Error('Failed to persist test conversation.');
        return (await window.cognix.loadState()).chats.find(chat=>chat.id === 'codex-qa');
      });
      const saved = await snapshot();
      assert.equal(saved.unread,false);
      assert.equal(saved.messages.filter(message=>message.role==='assistant').length,1);
      const actual = saved.messages.at(-1);
      const projected = {id:actual.id,parentId:actual.parentId,role:'assistant',status:'pending',text:'',timeline:[],startedAt:actual.startedAt};
      const replay = {id:initial.runId,reply:projected};
      for (const {event,at} of [...frames,{event:terminal,at:Date.now()}]) Turn.apply({harness:'codex'},replay,event,at);
      const summary = reply => [reply.text,reply.status,reply.note,reply.sessionId,
        reply.timeline.map(({id,kind,title,detail,status,outcome,requestId})=>[id,kind,title,detail,status,outcome,requestId])];
      assert.deepEqual(summary(projected),summary(actual));
      await capture('08-final-reply');
      await app.close(); app = null;
      await open();
      await selectChat('审批验收');
      const reopenedReply = page.locator('#message-'+initial.replyId);
      await expect(reopenedReply.locator('.message-content')).toHaveText('ALLOW_FINISHED',wait);
      await expect(reopenedReply.locator('.run-fold-toggle')).toHaveAttribute('data-state','done');
      const reopened = await snapshot();
      assert.equal(reopened.unread,false);
      assert.deepEqual(summary(reopened.messages.at(-1)),summary(actual));
      await capture('09-reopened-reply');
      await fs.writeFile(path.join(out,'recorded-turn.json'),JSON.stringify({frames,final:summary(actual)},null,2)+'\n');
      assert.deepEqual(gateway.errors,[]);
      assert.deepEqual(errors,[]);
      console.log('PASS: official CLI tool and approval recording, live/durable/reopened reply agreement, background unread and duplicate terminal.');
      return;
    }

    await selectChat('其他对话');
    await expect(panel(page)).toBeHidden();
    await selectChat('审批验收');
    await expect(panel(page)).toBeVisible();
    const peerOpening = app.waitForEvent('window');
    await page.evaluate(() => window.cognix.desktop.action({type:'window',chatId:'codex-qa'}));
    const peer = await peerOpening;
    await expect(cards(peer)).toHaveCount(1,wait);
    await peer.evaluate(() => window.cognix.desktop.update({theme:'dark',language:'en'}));
    await expect(peer.locator('html')).toHaveAttribute('data-color-theme','dark',wait);
    await expect(action(cards(peer).first(),'allow')).toHaveAccessibleName('Allow once');
    await capture('05-after-narrow-dark-en',peer,[560,630]);
    assert.ok(await panel(peer).evaluate(section => {
      const bounds = section.getBoundingClientRect();
      return innerWidth <= 720 && bounds.left >= 0 && bounds.right <= innerWidth &&
        bounds.bottom <= document.querySelector('#prompt').getBoundingClientRect().top;
    }));
    await action(cards(peer).first(),'allow').press('Enter');
    await proof('ALLOW',/COGNIX_SAFE_APPROVAL/);
    assert.match(await fs.readFile(marker,'utf8'),/COGNIX_SAFE_APPROVAL/);
    await expect(panel(page)).toBeHidden(wait);
    await expect(panel(peer)).toBeHidden(wait);
    await expect(peer.locator('#prompt')).toBeFocused();
    assert.equal(await sendReceipt(page,initial,'deny'),false);
    await idle(page);
    await fs.unlink(marker);
    console.log('PASS current chat, keyboard, details, themes, locales, same-run peers, original Codex request and duplicate protection.');

    await send('TASKCASE_DENYAGAIN');
    await expect(card).toBeVisible(wait);
    const secondRequest = await receipt(page);
    assert.notEqual(secondRequest.requestId,initial.requestId);
    assert.equal(await sendReceipt(peer,initial,'allow'),false);
    // Same command and cwd, resumed chat, a new approval is still required.
    await assert.rejects(fs.access(marker),{code:'ENOENT'});
    if (upgraded) await capture('06-upgraded-request-to-deny');
    await expect(action(card,'deny')).toHaveCount(0);
    assert.equal(await sendReceipt(page,secondRequest,'deny'),false);
    await expect(action(card,'cancel')).toHaveAccessibleName('Deny and stop this turn');
    await action(card,'cancel').evaluate(button => {button.click();button.click();});
    await idle(page);
    await expect(page.locator('#message-'+secondRequest.replyId)).toHaveAttribute('data-state','cancelled');
    const decision = await page.evaluate(id => selected().messages.flatMap(reply=>reply.timeline || [])
      .filter(item=>item.requestId === id).map(item=>({outcome:item.outcome,status:item.status})),secondRequest.requestId);
    assert.deepEqual(decision,[{outcome:'cancel',status:'done'}]);
    await assert.rejects(fs.access(marker),{code:'ENOENT'});
    await send('TASKCASE_EXPIRE');
    await expect(card).toBeVisible(wait);
    const expire = await receipt(page);
    await page.locator('#send').click();
    await idle(page);
    await expect(panel(page)).toBeHidden();
    assert.equal(await sendReceipt(peer,expire,'allow'),false);
    await assert.rejects(fs.access(marker),{code:'ENOENT'});
    console.log('PASS once-only scope, repeated cancellation, rejection of an action absent from the CLI choices, and stopping a pending request.');

    await page.locator('#newTemporaryChat').click();
    const temporary = page.locator('#temporaryDialog');
    await expect(temporary).toBeVisible();
    await page.locator('#temporaryProvider').selectOption(connection.id);
    await page.locator('#temporaryPrompt').fill('TASKCASE_TEMPORARYAPPROVAL');
    await page.locator('#temporarySend').click();
    await proof('TEMPORARYAPPROVAL',/approval policy|never|reject/i);
    await expect(page.locator('#temporaryStatus')).toContainText('Reply complete.',wait);
    await expect(panel(page)).toBeHidden();
    await expect(temporary.locator('[data-decision]')).toHaveCount(0);
    await capture('06-temporary-dark-en');
    await page.locator('#endTemporary').click();
    console.log('PASS Temporary Chat rejects escalation without offering interactive grants.');

    if (upgraded) {
      const trigger = page.locator('#composerApproval');
      await trigger.click();
      await page.locator('#workspaceMenu').getByRole('menuitemradio',{name:'Deny extra permissions'}).click();
      await expect(trigger).toHaveAccessibleName(/Deny extra permissions/);
      await send('TASKCASE_NEVER');
      await proof('NEVER',/approval policy|never|reject/i);
      await expect(panel(page)).toBeHidden(wait);
      await idle(page);
      await assert.rejects(fs.access(marker),{code:'ENOENT'});
      assert.equal(gateway.calls.some(call => call.tools.includes('cognix_read_page')),false);
      assert.deepEqual(gateway.errors,[]);
      assert.deepEqual(errors,[]);
      return;
    }

    await selectChat('扩展确认验收');
    await send('STEPCASE_MULTIPLE');
    await expect(cards(page)).toHaveCount(2,wait);
    const other = page.locator('#composerOtherRequests');
    await expect(other).toHaveText('View 1 other request');
    const [first,second] = ['核对测试记录 A','核对测试记录 B'].map(name => cards(page).filter({hasText:name}));
    await expect(action(first,'allow')).toHaveAccessibleName('Confirm');
    await expect(action(second,'deny')).toHaveAccessibleName('No');
    await expect(panel(page).locator('[data-decision=allowSession]')).toHaveCount(0);
    await capture('07-multiple-step-dark-en');
    await other.click();
    await expect(taskDialog.locator('.task-step[data-kind=question] summary')).toBeFocused();
    await page.locator('#closeTasks').click();
    await expect(other).toBeFocused();
    await action(first,'allow').click();
    await expect(first).toHaveCount(0,wait);
    await expect(second).toBeVisible();
    await action(second,'deny').click();
    const question = panel(page).locator('.composer-question-card');
    await expect(question).toBeVisible(wait);
    await question.getByRole('textbox',{name:'验收附言'}).fill('hello');
    await question.getByRole('button',{name:'Send',exact:true}).click();
    await expect(panel(page)).toBeHidden(wait);
    await expect.poll(() => fs.readFile(stepReceipts,'utf8').catch(() => ''),wait).toBe('[true,false,"hello"]');
    await idle(page);
    assert.deepEqual(step.errors,[]);
    assert.deepEqual(gateway.errors,[]);
    assert.deepEqual(errors,[]);
    console.log('PASS simultaneous Step confirmations and remaining Task Runs question returned to the original extension.');
  } catch (error) {
    if (page && !page.isClosed()) await capture(baseline ? 'baseline-failure':'failure').catch(() => {});
    throw error;
  } finally {
    await app?.close().catch(() => {});
    await Promise.all([gateway.close(),step.close()]);
    if (path.dirname(profile) === out && path.basename(profile).startsWith('profile-')) {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:6,retryDelay:120});
    }
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

'use strict';

// Render real request cards with an isolated event stream, including protocol
// choices that are not offered by every installed CLI build.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const {createInteractions} = require('../desktop/codex-interaction.cjs');

async function verify() {
  const out = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || 'build/approval-381');
  await fs.mkdir(out,{recursive:true});
  const profile = await fs.mkdtemp(path.join(out,'cards-'));
  let app;
  try {
    const exe = process.env.COGNIX_REVIEW_EXE;
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      firstConnectionConfigured:true,theme:'dark',language:'zh-CN',hotkey:'',tray:false,notifications:false,pet:false,motion:'reduced',
    }));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'demo',
      chats:[{id:'demo',title:'查看当前工作目录',scene:'chat',harness:'codex',updated:Date.now(),messages:[],draft:''}]}));
    app = await _electron.launch({executablePath:exe || process.env.COGNIX_TEST_ELECTRON_EXE ||
      path.join(root,'build/electron-45.6.0/electron.exe'),args:[...(exe ? [] : [root]),'--headless','--force-device-scale-factor=1','--user-data-dir='+profile],
      timeout:45000,env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:path.join(profile,'codex'),
        HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}});
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    page.on('console',msg => {if (msg.type() === 'error') errors.push(msg.text());});
    await expect(page.locator('#startup')).toBeHidden({timeout:45000});
    const win = await app.browserWindow(page);
    const resize = async (w,h) => {
      await win.evaluate((win,size) => {win.setMinimumSize(300,300);win.setContentSize(...size);},[w,h]);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(w);
    };
    await resize(1650,900);
    const capture = async name => {
      await page.waitForTimeout(180);
      await page.screenshot({path:path.join(out,name+'.png')});
    };
    await page.evaluate(() => {
      const chat = selected();
      chat.headId = 'reply';
      const reply = {id:'reply',parentId:'start',role:'assistant',harness:'codex',runApprovalMode:'ask',
        status:'pending',text:'我会先查看当前工作目录。',startedAt:Date.now(),pendingRunId:'run',timeline:[]};
      chat.messages = [{id:'start',role:'user',text:'帮我看看当前的工作目录。',at:Date.now()},reply];
      runningTurns.set('run',{id:'run',reply,chatId:chat.id});
      window.decisions = [];
      CognixTasks.respond = async (chatId,replyId,runId,requestId,decision,answers) => {
        window.decisions.push({requestId,decision,answers});
        reply.timeline = [];
        syncSend();
      };
      render();
    });
    let id = 0;
    const show = async (params,method='item/commandExecution/requestApproval') => {
      let event;
      const api = createInteractions({emit:value => {event = value;},send:() => {}});
      api.request({id:++id,method,params},true);
      assert.equal(event.type,'request');
      await page.evaluate(item => {
        const reply = activeIn(selected().id).reply;
        reply.timeline = [{...item,id:'request:'+item.requestId,status:'waiting'}];
        render();
      },event);
      return event.requestId;
    };
    const request = page.locator('#composerApprovalRequests');
    const command = {command:'Get-Location',cwd:'D:\\Projects',reason:'是否允许我在沙箱外运行 Get-Location，查看当前工作目录？该命令不会修改任何文件。',
      availableDecisions:['accept','acceptForSession','decline']};
    const last = () => page.evaluate(() => window.decisions.at(-1));
    const more = request.locator('.request-more');
    const menu = page.locator('#workspaceMenu');
    const question = {header:'',question:'是否允许我在聊天中显示当前工作目录？此选择仅对本次操作生效。',id:'show',isOther:true,
      options:[{label:'批准',description:''},{label:'拒绝',description:''}]};
    const ask = (questions=[question]) => show({questions},'item/tool/requestUserInput');
    const initial = await show(command);
    await expect(request).toBeVisible();
    await page.locator('#prompt').press('Enter');
    await expect(request).toBeVisible();
    assert.equal(await last(),undefined);
    await page.locator('#prompt').blur();
    await capture('terminal');
    await more.click();
    await expect(menu.getByRole('menuitem')).toHaveCount(2);
    await menu.getByText('允许类似命令').hover();
    await expect(page.locator('#surfaceTooltip')).toContainText('当前');
    await capture('menu');
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    assert.equal(await last(),undefined);
    await more.click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.deepEqual(await last(),{requestId:initial,decision:'allowSession',answers:undefined});
    await show(command);
    await more.click();
    await show({...command,availableDecisions:['accept','decline']});
    await expect(menu).toHaveCount(0);
    await expect(more).toHaveCount(0);
    await request.locator('[data-decision=allow]').press('Escape');
    assert.equal((await last()).decision,'deny');
    await show({...command,networkApprovalContext:{host:'example.org'}});
    await more.click();
    await expect(menu.getByText('本轮允许此主机')).toBeVisible();
    await page.keyboard.press('Escape');
    await show({...command,availableDecisions:['acceptForSession','cancel']});
    await expect(request.locator('[data-decision=allow]')).toHaveCount(0);
    await expect(request.locator('.composer-approval-scope')).toBeVisible();
    await ask();
    const send = request.locator('[data-decision=answer]');
    await expect(send).toBeDisabled();
    await page.mouse.move(20,150);
    await page.locator('#prompt').blur();
    await capture('question');
    await request.locator('.request-choice').first().press('2');
    await expect(send).toBeEnabled();
    await capture('selected');
    await send.click();
    assert.deepEqual((await last()).answers,{show:'拒绝'});
    await ask();
    await request.getByRole('textbox').fill('只显示文件夹名称');
    await request.getByRole('button',{name:'收起问题'}).click();
    await request.getByRole('button',{name:'展开问题'}).click();
    await send.click();
    assert.deepEqual((await last()).answers,{show:'只显示文件夹名称'});
    await ask([question,{id:'key',header:'',question:'输入测试值',isSecret:true}]);
    await request.locator('.request-choice').first().click();
    await send.click();
    await request.locator('input[type=password]').fill('fixture-only');
    await request.getByText('上一题').click();
    await expect(request.locator('.request-choice').first()).toHaveAttribute('aria-pressed','true');
    await send.click();
    await send.click();
    assert.deepEqual((await last()).answers,{show:'批准',key:'fixture-only'});
    await ask();
    await request.getByText('跳过').click();
    assert.equal((await last()).decision,'cancel');
    await page.evaluate(() => window.cognix.desktop.update({theme:'light'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','light');
    await show(command);
    await capture('light');
    await resize(390,610);
    await show({...command,command:'Get-Location '+('very-long-path-'.repeat(100))});
    await expect(request.locator('[data-decision=allow]')).toBeInViewport({ratio:.99});
    await more.click();
    await menu.getByText('允许类似命令').hover();
    await expect(page.locator('#surfaceTooltip')).toBeVisible();
    await capture('narrow');
    await page.keyboard.press('Escape');
    await ask();
    await capture('narrow-question');
    await expect(send).toBeInViewport({ratio:.99});
    assert.deepEqual(errors,[]);
    await page.evaluate(() => {runningTurns.clear();selected().messages = [];delete selected().headId;});
    console.log('PASS split menu, scope, stale requests, keyboard, questions, pre-submit, custom/secret replies, skip and narrow windows.');
  } finally {
    await app?.close();
    if (path.dirname(profile) === out && path.basename(profile).startsWith('cards-')) await fs.rm(profile,{recursive:true,force:true,maxRetries:6});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

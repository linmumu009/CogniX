'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const output = path.join(root,'build','qa-reply-disclosure');
const sample = path.join(output,'completed-replies.json');
const before = process.argv.includes('--before');
const wait = {timeout:45000};
const providerName = '本地验收 · Windows 桌面验证模型供应商';
const model = 'gpt-5.4';

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-reply-header-'));
  const workspace = path.join(profile,'workspace');
  const codexHome = path.join(profile,'codex-home');
  const file = path.join(profile,'conversations.json');
  const gateway = before && await taskProvider();
  let app, win, page;
  const errors = [];
  async function open() {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000,
      env:{...process.env,CODEX_HOME:codexHome}});
    page = await app.firstWindow();
    win = await app.browserWindow(page);
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
  }
  async function close() {
    await win?.dispose();win=null;
    await app?.close();app=null;
  }
  const replies = () => page.locator('#messages .message.assistant');
  const readSnapshot = () => page.evaluate(async () => {
    await save(true);
    return window.cognix.loadState();
  });
  const capture = async name => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await win.evaluate(async (window,destination) => {
      const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('No Electron frame to capture');
      await process.getBuiltinModule('node:fs/promises').writeFile(destination,image.toPNG());
    },path.join(output,(before ? 'before-' : 'after-')+name+'.png'));
  };
  const recordButton = reply => reply.locator('.run-activity-actions .run-record');
  const summaryButton = reply => reply.locator('.run-summary-trigger');

  try {
    await Promise.all([workspace,codexHome,output].map(dir=>fs.mkdir(dir,{recursive:true})));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
      language:'zh-CN',theme:'dark',hotkey:'',notifications:false,tray:false,pet:false,motion:'reduced'}));

    if (gateway) {
      await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([workspace]));
      await open();
      const connection=await page.evaluate(draft=>window.cognix.providers.save(draft),{
        id:'reply-layout-fixture',name:providerName,protocol:'openai-responses',baseUrl:gateway.baseUrl,
        apiKey:gateway.apiKey,models:[{id:model,name:model,reasoningLevels:['high']}],
      });
      await close();
      await fs.writeFile(file,JSON.stringify({version:2,selected:'reply-header',chats:[{
        id:'reply-header',title:'回复头部实机验收',scene:'chat',harness:'codex',cwd:workspace,model,
        providerId:connection.id,providerRevision:connection.revision,reasoningEffort:'high',messages:[],draft:'',updated:Date.now(),
      }]}));
      await open();
      await expect.poll(()=>page.evaluate(()=>availability.get('codex')?.available),wait).toBe(true);
      for (const [index,prompt] of ['给出本轮简短核对结果。 TASKCASE_HEADERZERO','记录核对计划并报告结果。 TASKCASE_HEADERPLAN'].entries()) {
        await page.locator('#prompt').fill(prompt);
        await page.locator('#send').click();
        await expect(replies()).toHaveCount(index+1,wait);
        await expect(replies().nth(index)).toHaveAttribute('data-state','done',wait);
      }
      assert.ok(gateway.calls.some(call=>call.scenario==='HEADERPLAN' && call.outputs.length));
      assert.deepEqual(gateway.errors,[]);
      const state = await readSnapshot();
      const recorded = state.chats.find(chat=>chat.id===state.selected);
      await fs.writeFile(sample,JSON.stringify({version:2,selected:recorded.id,chats:[{...recorded,cwd:''}]}));
    } else {
      const replay = JSON.parse(await fs.readFile(sample,'utf8'));
      // Provider details on the recorded replies are independent of the next draft's route.
      Object.assign(replay.chats[0],{providerId:'',providerRevision:'',model:''});
      await fs.writeFile(file,JSON.stringify(replay));
      await open();
    }

    await expect(replies()).toHaveCount(2);
    const saved = JSON.parse(await fs.readFile(sample,'utf8')).chats[0].messages.filter(reply=>reply.role==='assistant');
    assert.equal(saved[0].timeline.length,0);
    assert.ok(saved[1].timeline.length>0);
    for (const [index,expected] of saved.entries()) {
      const reply = replies().nth(index);
      for (const name of ['Codex',providerName,model]) await expect(reply.locator(before ? '.message-label' : '.reply-route')).toContainText(name);
      await expect(reply.locator('.run-fold .task-pill')).toHaveText('已完成');
      await expect(reply.locator('.run-fold .run-step-count')).toHaveText(`${expected.timeline.length} 个步骤`);
      await expect(reply.locator('.run-fold .task-elapsed')).toHaveText(/\d/);
      await expect(recordButton(reply)).toHaveText('运行记录');
      await expect(summaryButton(reply)).toHaveText('摘要');
      if (!before) {
        const route = reply.locator('.reply-route');
        if (expected.reasoningEffort) await expect(route).toContainText(expected.reasoningEffort);
        await expect(reply.locator('.run-fold-toggle')).toHaveText(/^用时\s*\d.*秒$/,{useInnerText:true});
        await expect(recordButton(reply)).toBeHidden();
        await expect(summaryButton(reply)).toBeHidden();
      }
    }

    for (const [width,height] of [[1360,1000],[420,1000]]) {
      await win.evaluate((window,size)=>{window.setMinimumSize(300,300);window.setContentSize(...size);},[width,height]);
      await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(width);
      for (const theme of ['dark','light']) {
        await page.evaluate(theme=>window.cognix.desktop.update({theme}),theme);
        await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
        await page.locator('#thread').evaluate(thread=>{document.activeElement.blur();thread.scrollTop=0;});
        await page.mouse.move(width-4,12);
        await capture(`${theme}-${width}`);
        if (!before) {
          const first = replies().first(), footer = first.locator('.reply-footer');
          await expect(footer).toHaveCSS('opacity','0');
          const closedHeight = (await first.boundingBox()).height;
          await first.locator('.message-content').hover();
          await expect(footer).toHaveCSS('opacity','1');
          assert.equal((await first.boundingBox()).height,closedHeight,'hover should not move other replies');
          await capture(`${theme}-${width}-hover`);
        }
      }
    }

    const first = replies().first();
    const fold = first.locator('.run-fold-toggle');
    const record = recordButton(first);
    const summary = summaryButton(first);
    const fits = await first.evaluate(article => [...article.querySelectorAll('.message-label,.run-fold-toggle,.reply-footer')]
      .every(row=>row.scrollWidth<=row.clientWidth+1));
    assert.ok(fits,'reply heading overflows its column');
    await fold.press('Enter');
    await expect(first.locator('.run-recent')).toHaveText('暂无步骤记录');
    if (before) await fold.press('Enter');
    await page.keyboard.press('Tab');
    await expect(record).toBeFocused();
    await record.press('Enter');
    await expect(page.locator('#taskDialog')).toBeVisible();
    await page.locator('#closeTasks').click();
    await expect(record).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(summary).toBeFocused();
    await expect(summary).toHaveCSS('outline-style','solid');
    await capture('keyboard');
    await summary.press('Enter');
    await expect(page.locator('#runSummary')).toBeVisible();
    await page.locator('.run-summary-close').press('Enter');
    await expect(summary).toBeFocused();
    await replies().last().locator('.run-fold-toggle').press('Enter');
    await expect(replies().last().locator('.run-recent-item').first()).toBeVisible();

    if (!before) {
      const second = replies().last();
      await capture('expanded-process');
      await win.evaluate(window=>window.setContentSize(320,1000));
      await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(320);
      await second.locator('.message-content').hover();
      const aligned = await second.evaluate(article => {
        const center = el => (el.top+el.bottom)/2;
        const more = article.querySelector('.reply-more').getBoundingClientRect();
        const time = article.querySelector('.reply-meta-time').getBoundingClientRect();
        const route = article.querySelector('.reply-route').getBoundingClientRect();
        const footer = article.querySelector('.reply-footer');
        return time.left>=more.right && route.left>=time.right && route.width>0 &&
          Math.abs(center(more)-center(time))<2 && Math.abs(center(time)-center(route))<2 &&
          footer.scrollWidth<=footer.clientWidth+1;
      });
      assert.ok(aligned,'reply actions, date and route should share one line in the smallest window');
      await capture('footer-320');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: recorded Codex replies with zero and nonzero steps, full names and elapsed time, two themes and widths, keyboard disclosure, run record and summary.');
  } finally {
    await close();
    if (gateway) await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-reply-header-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

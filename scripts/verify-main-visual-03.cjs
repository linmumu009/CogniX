'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const output = path.join(root,'build','qa-main-visual-03');
const before = process.argv.includes('--before');
const wait = {timeout:45000};
const longReply = [
  '先检查已确认的部分，再记录仍需复核的细节。这样下次打开历史对话时，可以直接找到上次的结论。',
  '### 已确认\n\n- 提问、用时和回答在同一轮中清楚相连。\n- 日期依照本地时间分组，同一天的多轮问答共用一个日期。\n- 经过多轮讨论后，仍可从消息下方打开操作。',
  '如果下一步需要继续整理，先核对原来的记录，再补上最新结果。',
].join('\n\n');

function chat(id,title,turns) {
  const messages = [];
  let headId = null;
  for (const [index,[day,question,text]] of turns.entries()) {
    const startedAt = new Date(2026,11,day,10,index).getTime();
    const user = id+'-q-'+index;
    messages.push({id:user,parentId:headId,role:'user',startedAt,text:question});
    headId = id+'-a-'+index;
    messages.push({id:headId,parentId:user,role:'assistant',harness:'codex',status:'done',text,startedAt,
      finishedAt:startedAt+3400,timeline:[{step:true,type:'status',text:'整理结果',at:startedAt+1000}]});
  }
  return {id,title,harness:'codex',headId,messages,draft:'',updated:Date.now()};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-main-visual-03-'));
  let release, app, window;
  const pending = new Promise(resolve => {release=resolve;});
  const gateway = await startProviderFixture('openai-responses','v1',pending,'已完成本轮复核。');
  try {
    const short = chat('short','问候',[[8,'你好','你好！我可以帮你梳理资料或继续上次的工作。']]);
    const days = chat('days','跨日讨论',[
      [7,'先记录今天的计划。','计划已整理，下次可以从这里继续。'],
      [8,'昨天的计划已经确认。接下来请列出正式发布前要核对的内容。',longReply],
      [8,'最后还有什么需要补充？','把仍需复核的细节保存在同一份记录里。'],
    ]);
    const history = chat('history','历史讨论',Array.from({length:27},(_,i) =>
      [i<6 ? 6 : 7,'工作记录第 '+(i+1)+' 轮','第 '+(i+1)+' 轮已确认。']));
    const codexHome = path.join(profile,'codex-home');
    await Promise.all([fs.mkdir(output,{recursive:true}),fs.mkdir(codexHome)]);
    await Promise.all([
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:short.id,chats:[short,days,history]})),
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
        language:'zh-CN',theme:'light',hotkey:'',notifications:false,tray:false,pet:false,motion:'reduced'})),
      fs.writeFile(path.join(codexHome,'config.toml'),[
        `model = "${gateway.model}"`,'model_provider = "fixture"','[model_providers.fixture]',
        'name = "Transcript fixture"',`base_url = "${gateway.baseUrl}"`,'env_key = "COGNIX_FIXTURE_TOKEN"','wire_api = "responses"','',
      ].join('\n')),
    ]);
    app = await _electron.launch({executablePath:path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[root,'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000,
      env:{...process.env,CODEX_HOME:codexHome,COGNIX_FIXTURE_TOKEN:gateway.apiKey,NO_PROXY:'127.0.0.1,localhost,::1'}});
    const page = await app.firstWindow();
    window = await app.browserWindow(page);
    const thread = page.locator('#thread');
    const dates = thread.locator('.thread-date time');
    const first = thread.locator('#message-short-a-0');
    const disclosure = first.locator('.run-fold-toggle');
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    await window.evaluate(win => win.setContentSize(1290,990));
    await expect(page.locator('#startup')).toBeHidden(wait);
    await expect.poll(() => page.evaluate(() => availability.get('codex')?.available),wait).toBe(true);
    const select = id => page.locator(`#sessions [data-chat-id="${id}"] .session-open`).click();
    const away = () => page.locator('#findInChat').hover();
    async function theme(value) {
      await page.evaluate(theme => window.cognix.desktop.update({theme}),value);
      await expect(page.locator('html')).toHaveAttribute('data-color-theme',value);
    }
    async function shot(name) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await window.evaluate(async (win,file) => {
        const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(output,(before ? 'before-' : 'after-')+name+'.png'));
    }

    await expect(first.locator('.message-content')).toContainText('你好！');
    await expect(dates).toHaveCount(1);
    await page.evaluate(() => document.activeElement.blur());
    await away();
    await shot('light-greeting');
    await theme('dark');
    await shot('dark-greeting');
    const spacing = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      const date = document.querySelector('.thread-date');
      return {
        questionToDuration:rect('.run-fold-time').top-rect('.message.user .bubble').bottom,
        durationToBody:rect('.message-content').top-rect('.run-fold-time').bottom,
        dateFont:getComputedStyle(date).fontSize,
        dateRule:getComputedStyle(date,'::before').content,
      };
    });
    const trace = {spacing};
    if (!before) {
      assert.equal(spacing.dateRule,'none');
      assert.ok(spacing.questionToDuration<=48 && spacing.durationToBody<=14,
        'Unexpected short reply spacing: '+JSON.stringify(spacing));
      await expect(first.locator('.reply-footer')).toHaveCSS('opacity','0');
      await first.locator('.message-content').hover();
      await expect(first.locator('.reply-footer')).toHaveCSS('opacity','1');
      await expect(first.locator('.reply-footer time')).toHaveAttribute('datetime',/2026-12/);
      await expect(first.getByRole('button',{name:'复制回复',exact:true})).toBeVisible();
      await disclosure.press('Enter');
      await expect(first.locator('.run-fold')).toHaveAttribute('open','');
      await expect(first.getByRole('button',{name:'运行记录',exact:true})).toBeVisible();
      await shot('dark-expanded');
      await disclosure.press('Enter');
      await expect(first.locator('.run-fold')).not.toHaveAttribute('open','');
    }

    await select('days');
    await expect(dates).toHaveCount(2);
    await expect(dates).toHaveText(['2026年12月7日','2026年12月8日']);
    await thread.evaluate(node => {node.scrollTop=0;});
    await away();
    await shot('dark-cross-day');
    await theme('light');
    await shot('light-cross-day');
    trace.turnSpacing = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      return rect('#message-days-q-2 .bubble').top-rect('#message-days-a-1 .message-content').bottom;
    });
    if (!before) assert.ok(trace.turnSpacing>spacing.questionToDuration,'Turns need more space than items in one turn');

    await select('history');
    await expect(thread.locator('.message')).toHaveCount(48);
    await thread.locator('[data-direction=older]').click();
    await expect(thread.locator('#message-history-q-0')).toContainText('第 1 轮');
    await expect(dates).toHaveText(['2026年12月6日','2026年12月7日']);
    await thread.evaluate(node => {node.scrollTop=0;});
    await away();
    await shot('light-earlier-history');
    await thread.locator('[data-direction=newer]').click();
    await expect(thread.locator('#message-history-a-26')).toBeAttached();

    await select('short');
    const input = page.locator('#prompt');
    await input.fill('请复核刚才的记录。');
    await input.press('Enter');
    const live = thread.locator('.message.assistant').last();
    await expect(live).toHaveAttribute('data-state','pending',wait);
    await expect(live.locator('.run-fold-hint')).toBeVisible();
    await expect(live.locator('.task-elapsed')).not.toHaveText('');
    await expect.poll(() => gateway.requests.length,wait).toBe(1);
    await shot('light-running');
    await theme('dark');
    await shot('dark-running');
    release();
    await expect(live).toHaveAttribute('data-state','done',wait);
    await expect(live.locator('.message-content')).toContainText('已完成本轮复核。');
    await fs.writeFile(path.join(output,(before ? 'before-' : 'after-')+'spacing.json'),JSON.stringify(trace,null,2));
    assert.deepEqual(errors,[]);
    console.log('PASS: greetings, long reply across two dates, earlier and newer history, and a real pending-to-done CLI reply.');
  } finally {
    release();
    await window?.dispose();
    await app?.close();
    await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-main-visual-03-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

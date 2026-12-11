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
const wait = {timeout:30000};
const shots = path.join(root,'build','visual-v07');

function seededThread() {
  const messages = [];
  const notes = [
    '先记录读者正在看的旧段落。确认有新内容到达时，视口仍保留这一段。',
    '比较按日期分隔的两个工作阶段。旧记录来自测试夹具，新的回复由本机 CLI 流式接收。',
    '从旁聊返回时，应能找到原回答，即使后续还有其他问答。',
  ];
  let parent = null;
  for (let i=1;i<=12;i++) {
    const day = new Date();
    day.setDate(day.getDate() - (i <= 6 ? 3 : 2));
    day.setHours(9,i,0,0);
    const q = 'history-q-'+i, a = 'history-a-'+i;
    const startedAt = day.getTime();
    messages.push({id:q,parentId:parent,role:'user',text:'整理工作日志第 '+i+' 轮，列出需要核对的事项。'});
    messages.push({id:a,parentId:q,role:'assistant',harness:'codex',status:'done',startedAt,
      text:'### 第 '+i+' 轮工作记录\n\n'+notes.join('\n\n')});
    parent = a;
  }
  return {id:'long',title:'桌面发布工作日志',harness:'codex',draft:'',headId:parent,messages,updated:Date.now()-1000};
}

async function output(app,page,name) {
  if (!process.argv.includes('--screenshots')) return;
  await fs.mkdir(shots,{recursive:true});
  const window = await app.browserWindow(page);
  try {
    await window.evaluate(async (win,file) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty renderer screenshot');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(shots,name+'.png'));
  } finally {await window.dispose();}
}

const offset = row => row.evaluate(el => el.getBoundingClientRect().top - document.getElementById('thread').getBoundingClientRect().top);
const distance = page => page.locator('#thread').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
const isVisible = row => row.evaluate(el => {
  const box = el.getBoundingClientRect(), view = document.getElementById('thread').getBoundingClientRect();
  return box.top >= view.top - 1 && box.top < view.bottom && box.bottom > view.top;
});

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-transcript-'));
  let proceed, finish;
  const nextFragment = new Promise(resolve => {proceed=resolve;});
  const complete = new Promise(resolve => {finish=resolve;});
  const gateway = await startProviderFixture('openai-responses','v1',async (progress,count) => {
    if (count !== 2) return;
    progress('第一段：正在核对发布记录。');
    await nextFragment;
    progress('第二段：资料已经整理，可以逐项核对。\n'+
      '核对项目目录、分支与变更说明，再确认预览和验收范围。\n'.repeat(12));
    await complete;
  },'已完成检查。建议先复核草稿与测试结果，再记录发布范围。');
  let app;
  try {
    const old = seededThread();
    const fresh={id:'fresh',title:'新对话',harness:'codex',draft:'',headId:null,messages:[],updated:Date.now()};
    await fs.writeFile(path.join(profile,'conversations.json'),
      JSON.stringify({version:2,selected:fresh.id,chats:[fresh,old]}));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),
      JSON.stringify({theme:'light',language:'zh-CN',hotkey:'',notifications:false,tray:false,pet:false}));
    const exe = process.env.COGNIX_REVIEW_EXE;
    const codexHome = path.join(profile,'codex-home');
    await fs.mkdir(codexHome);
    await fs.writeFile(path.join(codexHome,'config.toml'),[
      'model = "'+gateway.model+'"','model_provider = "fixture"',
      '[model_providers.fixture]','name = "Transcript fixture"','base_url = "'+gateway.baseUrl+'"',
      'env_key = "COGNIX_FIXTURE_TOKEN"','wire_api = "responses"','',
    ].join('\n'));
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:40000,
      env:{...process.env,CODEX_HOME:codexHome,COGNIX_FIXTURE_TOKEN:gateway.apiKey}});
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror',error=>errors.push(error.message));
    const button = (name,area=page) => area.getByRole('button',{name,exact:true});
    const thread = page.locator('#thread');
    const latest = page.locator('#messages .assistant').last();
    const bottom = page.locator('#threadBottom');
    const modal = page.locator('#modal');
    const send = async text => {await page.locator('#prompt').fill(text);await page.locator('#prompt').press('Enter');};
    const assertTail = () => expect.poll(() => distance(page)).toBeLessThan(3);
    const select = id => page.locator('#sessions [data-chat-id="'+id+'"] .session-open').click();
    await expect(page.locator('#threadPane')).toBeHidden();
    await expect.poll(() => page.evaluate(() => availability.get('codex')?.available),wait).toBe(true);

    await send('这是这段对话的第一条消息。');
    await expect(latest).toHaveAttribute('data-state','done',wait);
    await expect(page.locator('#messages .thread-date time')).toHaveCount(1);
    await expect(bottom).toBeHidden();
    const userBox = await page.locator('#messages .user .bubble').boundingBox();
    const answerBox = await latest.boundingBox();
    assert.ok(userBox.x > answerBox.x && userBox.x+userBox.width <= answerBox.x+answerBox.width+1);
    await output(app,page,'first-message');

    await select('long');
    await expect(page.locator('#messages .message')).toHaveCount(24);
    await expect(page.locator('#messages .thread-date time')).toHaveCount(2);
    await assertTail();
    await send('请复核上述工作日志的发布信息。');
    await expect(latest).toContainText('第一段',wait);
    await expect(page.locator('#messages .thread-date time')).toHaveCount(3);
    await assertTail();
    await output(app,page,'following-live');
    const oldReply = page.locator('#message-history-a-3');
    await thread.hover();
    await page.mouse.wheel(0,-1400);
    await expect(bottom).toBeVisible();
    await oldReply.evaluate(el => el.scrollIntoView({block:'start'}));
    await expect(bottom).toBeVisible();
    const before = await offset(oldReply);
    proceed();
    await expect(latest).toContainText('第二段',wait);
    assert.ok(Math.abs((await offset(oldReply))-before) <= 2,'stream moved the reading position');
    await output(app,page,'reading-while-streaming');

    await bottom.focus();
    await bottom.press('Enter');
    await expect(thread).toBeFocused();
    await expect(bottom).toBeHidden();
    await assertTail();
    await oldReply.evaluate(el => el.scrollIntoView({block:'start'}));
    await expect(bottom).toBeVisible();
    const reading = await offset(oldReply);
    await page.locator('#send').click();
    await expect(latest).toHaveAttribute('data-state','cancelled',wait);
    await expect.poll(async () => Math.abs((await offset(oldReply))-reading), {
      message:'stopping preserves the reading position',
    }).toBeLessThanOrEqual(2);
    finish();
    await select('fresh');
    await expect(page.locator('#messages .message')).toHaveCount(2);
    await select('long');
    assert.ok(Math.abs((await offset(oldReply))-reading) <= 2,'switching away lost the reading position');
    await expect(bottom).toBeVisible();

    await bottom.click();
    const previous = await latest.getAttribute('id');
    await button('重试回复',latest).click();
    await button('重试',modal).click();
    await expect(latest).toHaveAttribute('data-state','done',wait);
    await expect(latest.locator('.version-count')).toHaveText('2 / 2');
    await button('上一版本',latest).press('Enter');
    await expect(latest).toHaveAttribute('id',previous);
    await expect(button('下一版本',latest)).toBeFocused();
    await button('下一版本',latest).press('Enter');
    await expect(latest).toHaveAttribute('data-state','done');
    await output(app,page,'answer-versions');
    const question = page.locator('#messages .user').last();
    const beforeEdit = await latest.getAttribute('id');
    await question.hover();
    await expect(question.locator('.message-actions')).toHaveCSS('opacity','1');
    await button('编辑消息',question).click();
    await modal.getByLabel('修改消息').fill('重新整理发布信息，并把未验收项列在最后。');
    await button('发送修改',modal).click();
    await expect(latest).not.toHaveAttribute('id',beforeEdit,wait);
    await expect(latest).toHaveAttribute('data-state','done',wait);
    await expect(question.locator('.version-count')).toHaveText('2 / 2');

    await button('从这里继续',oldReply).click();
    await expect(modal).toBeHidden();
    await expect(page.locator('#pageTitle')).toHaveText('新分支 · '+old.title);
    await expect(page.locator('#messages')).toContainText('第 3 轮工作记录');
    await page.getByRole('tab',{name:old.title,exact:true}).click();
    await button('更多回复操作',oldReply).click();
    await page.getByRole('menuitem',{name:'从此回答开旁聊',exact:true}).click();
    await button('打开空白旁聊',modal).click();
    await expect(page.locator('#sideChatSource button')).toBeVisible();
    await page.locator('#sideChatSource button').click();
    await expect(oldReply).toHaveClass(/message-source-target/);
    await expect(oldReply).toBeFocused();
    assert.ok(await isVisible(oldReply));
    assert.ok(Math.abs(await offset(oldReply)) < 350);
    await output(app,page,'return-highlight');

    const window = await app.browserWindow(page);
    try {await window.evaluate(win => win.setContentSize(760,600));}
    finally {await window.dispose();}
    await page.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large',motion:'reduced'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect(page.locator('html')).toHaveAttribute('data-font-size','13.5');
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(680);
    await expect(bottom).toBeVisible();
    const fits = await bottom.evaluate(el => {
      const b=el.getBoundingClientRect(), pane=el.parentElement.getBoundingClientRect();
      return b.left >= pane.left && b.right <= pane.right && b.bottom <= pane.bottom;
    });
    assert.ok(fits,'back-to-bottom control overflows the narrow transcript');
    await output(app,page,'dark-narrow');
    await thread.focus();
    await page.keyboard.press('Control+End');
    await assertTail();
    await expect(bottom).toBeHidden();
    assert.deepEqual(errors,[]);
    console.log('PASS: first send, date groups, held live fragments while reading history, bottom jump, stop, retry, edit, versions, original-answer focus, dark narrow zoom.');
  } finally {
    proceed();finish();
    if (app) await app.close();
    await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-transcript-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode = 1;});

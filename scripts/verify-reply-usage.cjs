'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const out = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build','qa-reply-usage'));
const before = process.argv.includes('--before');
const wait = {timeout:45000};

async function verify() {
  await fs.mkdir(out,{recursive:true});
  const profile = await fs.mkdtemp(path.join(out,'profile-'));
  const work = path.join(profile,'workspace');
  const codexHome = path.join(profile,'codex');
  const geminiHome = path.join(profile,'gemini');
  const names = before || process.argv.includes('--codex-only') ? ['codex'] : ['codex','gemini','qwen','stepcode'];
  const gates = new Map();
  const errors = [];
  let app,page;
  const replies = () => page.locator('#messages .message.assistant');

  async function open() {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000,
      env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codexHome,GEMINI_CLI_HOME:geminiHome,
        GEMINI_CLI_NO_RELAUNCH:'true',QWEN_HOME:profile,STEP_CODING_AGENT_DIR:path.join(profile,'step'),
        NO_PROXY:'127.0.0.1,localhost,::1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'}});
    page = await app.firstWindow();
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
    page.on('pageerror',error=>errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
  }

  async function capture(name,width,height) {
    const win = await app.browserWindow(page);
    try {
      await win.evaluate((window,size) => {window.setMinimumSize(300,300);window.setContentSize(...size);},[width,height]);
      await expect.poll(() => page.evaluate(() => innerWidth),wait).toBe(width);
      await page.locator('#thread').evaluate(async node => {
        node.scrollTop=node.scrollHeight;
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      });
      await win.evaluate(async (window,file) => {
        const image=await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty reply screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(out,name+'.png'));
    } finally {await win.dispose();}
  }

  async function send(harness,prompt) {
    const count = await replies().count();
    await expect.poll(() => page.evaluate(harness=>availability.get(harness)?.available,harness),wait).toBe(true);
    await page.locator('#prompt').fill(prompt);
    await page.locator('#send').click();
    await expect(replies()).toHaveCount(count+1,wait);
    const latest = replies().last();
    await expect(latest).toHaveAttribute('data-state','done',wait);
    await expect(latest).toContainText('验收通过');
    return latest;
  }

  try {
    await Promise.all([work,codexHome,geminiHome].map(directory=>fs.mkdir(directory)));
    await fs.mkdir(path.join(geminiHome,'.gemini'));
    await Promise.all([
      fs.writeFile(path.join(geminiHome,'.gemini','trustedFolders.json'),JSON.stringify({[work]:'TRUST_FOLDER'})),
      fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([work])),
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
        language:'zh-CN',theme:'light',hotkey:'',notifications:false,tray:false,pet:false,motion:'reduced'})),
    ]);
    for (const harness of names) gates.set(harness,await startProviderFixture(harness==='gemini'?'gemini':'openai-responses',undefined,
      undefined,'验收通过。这里只使用本机测试网关报告的 token。',harness==='gemini'?{id:'gemini-3-flash-preview'}:{}));
    if (process.env.COGNIX_VERIFY_CODEX_DIR) {
      await fs.mkdir(path.join(profile,'harnesses'));
      await fs.cp(path.join(process.env.COGNIX_VERIFY_CODEX_DIR,'codex'),path.join(profile,'harnesses','codex'),{recursive:true});
    }
    await open();
    await expect.poll(() => page.evaluate(() => availability.get('codex')?.version),wait)
      .toBe(process.env.COGNIX_VERIFY_CODEX_DIR ? '0.173.0' : '0.117.0');
    const chats = [];
    for (const [harness,gate] of gates) {
      const provider = await page.evaluate(config=>window.cognix.providers.save(config),{id:'usage-'+harness,
        name:'本地验收 '+harness,baseUrl:gate.baseUrl,apiKey:gate.apiKey,protocol:harness==='gemini'?'gemini':'openai-responses',
        models:[{id:gate.model}]});
      chats.push({id:harness,title:'用量验收 '+harness,harness,providerId:provider.id,
        providerRevision:provider.revision,model:gate.model,cwd:work,updated:Date.now(),headId:null,draft:'',messages:[]});
    }
    chats.push({id:'legacy',title:'旧记忆',harness:'codex',updated:1,headId:'old-answer',draft:'',messages:[
      {id:'old-prompt',parentId:null,role:'user',text:'历史提问'},
      {id:'old-answer',parentId:'old-prompt',role:'assistant',harness:'codex',status:'done',text:'缺少用量的历史回复。',
        startedAt:Date.UTC(2026,11,8,1,20,33),usage:{turn:{total:-12,output:'4'}}},
    ]});
    await app.close();app=null;
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'codex',chats}));
    await open();
    const lookup = name => page.evaluate(async name => (await window.cognix.loadState()).chats.find(c=>c.id===name)
      ?.messages.filter(m=>m.role==='assistant').map(({usage,finishedAt,sessionId})=>({usage,finishedAt,sessionId})),name);
    const select = id => page.locator('#sessions').getByRole('button',
      {name:id==='legacy'?'旧记忆':'用量验收 '+id,exact:true}).click();
    const first = await send('codex','请直接回复验收短句，无需运行工具。');
    if (before) {
      await expect(first.locator('.reply-meta')).toHaveCount(0);
      await capture('before-codex-wide',1280,820);
      return;
    }
    await expect(first.locator('.reply-turn-total')).toHaveText('本轮 16 token');
    await capture('after-codex-wide',1280,820);
    await expect.poll(async ()=>(await lookup('codex'))?.[0]?.usage?.session?.total,wait).toBe(16);
    await app.close();app=null;
    await open();
    await expect(replies().last().locator('.reply-turn-total')).toHaveText('本轮 16 token');
    const resumed = await send('codex','继续同一会话，仍只回复验收短句。');
    await expect(resumed.locator('.reply-turn-total')).toHaveText('本轮 16 token');
    const toggle = resumed.locator('.reply-meta-toggle');
    await toggle.press('Enter');
    await expect(toggle).toBeFocused();
    await expect(resumed.locator('[data-kind=session]')).toContainText('合计 32');
    await expect(resumed.locator('[data-kind=limit]')).toBeVisible();
    await expect(resumed.locator('[data-kind=context]')).toHaveCount(0);
    await expect(resumed.locator('[data-kind=time]')).toContainText('完成时间');
    await expect(resumed.locator('time')).toHaveAttribute('datetime',/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    await expect(resumed.locator('.reply-route')).toContainText('本地验收 codex');
    await resumed.locator('.run-fold-toggle').press('Enter');
    await expect(resumed.getByRole('button',{name:'运行记录',exact:true})).toBeVisible();
    await expect(resumed.getByRole('button',{name:'运行摘要',exact:true})).toBeVisible();
    await page.evaluate(()=>window.cognix.desktop.update({language:'en',theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    if (await resumed.locator('details.reply-meta-details').getAttribute('open') === null) await toggle.press('Enter');
    await expect(resumed.locator('[data-kind=session]')).toContainText('Session cumulative');
    await capture('after-resumed-dark-narrow',440,820);
    await capture('after-resumed-dark-wide',1280,820);
    const persisted = {};
    for (const harness of names) {
      if (harness!=='codex') {
        await select(harness);
        const reply=await send(harness,'Return the brief local verification reply without tools.');
        await expect(reply.locator('.reply-turn-total')).toContainText('16 token');
        if (harness==='qwen') {
          const continuation = await send(harness,'Continue this Qwen session with the same brief reply.');
          await expect(continuation.locator('.reply-turn-total')).toContainText('16 token');
          await continuation.locator('.reply-meta-toggle').press('Enter');
          await expect(continuation.locator('[data-kind=session]')).toContainText(/total (32|48)/);
        }
      }
      await expect.poll(async ()=>(await lookup(harness))?.at(-1)?.usage?.turn?.total,wait).toBe(16);
      persisted[harness]=(await lookup(harness)).map(({usage,finishedAt})=>({usage,finishedAt}));
    }
    await select('legacy');
    await expect(replies().last().locator('.reply-turn-total')).toHaveCount(0);
    await replies().last().locator('.reply-meta-toggle').press('Space');
    await expect(replies().last().locator('[data-kind=time]')).toContainText('Started at');
    await app.close();app=null;
    await open();
    for (const harness of names) {
      await select(harness);
      await expect(replies().last().locator('.reply-turn-total')).toContainText('16 token');
    }
    assert.deepEqual(errors,[]);
    await fs.writeFile(path.join(out,'electron-persisted-usage.json'),JSON.stringify(persisted,null,2));
    console.log('PASS Windows Electron: persisted usage for '+names.join('/')+', native resume, keyboard, legacy, and wide/narrow screenshots.');
  } finally {
    await app?.close();
    await Promise.all(Array.from(gates.values(),gate=>gate.close()));
    if (path.dirname(profile)===out && path.basename(profile).startsWith('profile-')) await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

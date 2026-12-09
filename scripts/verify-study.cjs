'use strict';
const {chooseChatModel} = require('./model-picker-fixture.cjs');
const {revealSidebarActions} = require('./sidebar-actions-fixture.cjs');

const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const baseline = process.argv.includes('--baseline');
const visual = baseline || process.argv.includes('--visual');
const screenshots = path.join(root,'build','visual-v21');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-study-'));
  const reply = [
    '**问：甲如何判断？**','**答：** 甲的答案。','',
    '**问：乙如何判断？**','**答：** 乙的答案。','',
    '**问：丙如何判断？**','**答：** 丙的答案。',
  ].join('\n');
  const gateway = await startProviderFixture('openai-responses','v1',null,reply);
  const exe = process.env.COGNIX_REVIEW_EXE;
  const dbFile = path.join(profile,'library','materials.sqlite');
  const errors = [];
  let app, win;

  async function viewport(width,height,zoom) {
    const window = await app.browserWindow(win);
    try {
      await window.evaluate((native,[w,h]) => native.setContentSize(w,h),[width,height]);
      await expect.poll(() => window.evaluate(native => native.webContents.getZoomFactor())).toBe(zoom);
    } finally {await window.dispose();}
  }

  async function shot(name) {
    if (!visual) return;
    await fs.mkdir(screenshots,{recursive:true});
    await win.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const window = await app.browserWindow(win);
    try {
      await window.evaluate(async (native,file) => {
        const image = await native.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty study screenshot: '+file);
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(screenshots,(baseline?'before-':'')+name+'.png'));
    } finally {await window.dispose();}
  }

  async function fits(dialog) {
    assert.ok(await dialog.evaluate(node => {
      const bounds = node.getBoundingClientRect();
      return bounds.left >= 0 && bounds.top >= 0 && bounds.right <= innerWidth+1 &&
        bounds.bottom <= innerHeight+1 && node.scrollWidth <= node.clientWidth+1;
    }),'Study dialog overflows');
  }

  async function verifyConditionalSamples() {
    const html = await fs.readFile(path.join(__dirname,'study-special-fixture.html'));
    const site = http.createServer((req,res) => {
      if (req.url !== '/') return res.writeHead(404).end();
      res.writeHead(200,{'content-type':'text/html; charset=utf-8'}).end(html);
    });
    await new Promise(resolve => site.listen(0,'127.0.0.1',resolve));
    const url = 'http://127.0.0.1:'+site.address().port+'/';
    let shell;
    try {
      const chatId = await win.evaluate(async () => {await save(true);return selected().id;});
      await win.evaluate(options => window.cognix.browser.open(options),{chatId,url});
      await expect.poll(() => app.windows().some(page => page.url().endsWith('/browser-shell.html'))).toBe(true);
      shell = app.windows().find(page => page.url().endsWith('/browser-shell.html'));
      await expect(shell.locator('#referencePage')).toBeEnabled();
      const result = await app.evaluate(async ({webContents},{url,file}) => {
        const page = webContents.getAllWebContents().find(contents => contents.getURL() === url);
        const result = await page.executeJavaScript(`(() => {
          const get = selector => document.querySelector(selector);
          const states = {sample:get('main > p').textContent.includes('本机验收素材')};
          states.edges = get('#product-prev').disabled && !get('#product-next').disabled;
          get('#product-next').click();
          states.edges &&= !get('#product-prev').disabled && get('#product-next').disabled;
          states.next = get('#product-name').textContent + ' · ' + document.activeElement.id;
          get('#product-prev').click();
          states.previous = get('#product-name').textContent;
          get('#week').click();
          states.empty = get('#chart').style.display === 'none' && get('#chart-status').textContent.includes('暂无');
          get('#day').click();
          states.restored = get('#day').getAttribute('aria-pressed') === 'true' && get('#chart').style.display !== 'none';
          get('#flight summary').click();
          states.flight = get('#flight').open && get('#flight').textContent.includes('暂无实时航班数据');
          get('#health summary').click();
          states.device = get('#health').open && get('#device').disabled;
          return states;
        })()`);
        if (file) {
          await page.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
          const image = await page.capturePage(undefined,{stayHidden:true,stayAwake:true});
          if (image.isEmpty()) throw new Error('Empty local conditional sample capture');
          await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
        }
        return result;
      },{url,file:visual ? path.join(screenshots,'conditional-samples.png') : null});
      assert.deepEqual(result,{sample:true,edges:true,next:'样品 B · 2 / 2 · product-prev',previous:'样品 A · 1 / 2',
        empty:true,restored:true,flight:true,device:true});
      await shell.close();
      await expect.poll(() => app.windows().some(page => page.url().endsWith('/browser-shell.html'))).toBe(false);
      assert.equal(await win.evaluate(() => selected().id),chatId);
    } finally {
      if (shell && !shell.isClosed()) await shell.close().catch(() => {});
      await new Promise(resolve => {site.closeAllConnections();site.close(resolve);});
    }
  }

  async function launch() {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    win = await app.firstWindow();
    win.on('pageerror',error => errors.push(error.message));
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main');
  }
  const dialog = () => win.locator('#flashcardsDialog');
  const card = () => dialog().locator('#flashcardText');
  const status = () => dialog().getByRole('status');
  const press = name => dialog().getByRole('button',{name,exact:true}).click();
  const round = id => win.evaluate(id => window.cognix.study.open('flashcards',id),id);
  async function openDeck() {
    await revealSidebarActions(win);
    await win.locator('#openLibrary').click();
    await win.locator('#libraryDialog').getByRole('button',{name:'练习闪卡'}).click();
    await expect(dialog()).toBeVisible();
  }
  function alter(sql) {
    const db = new DatabaseSync(dbFile);
    try {db.exec(sql);} finally {db.close();}
  }

  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      tray:false,pet:false,hotkey:'',theme:'light',language:'zh-CN',notifications:false,motion:'reduced',
    }));
    await launch();
    await win.evaluate(draft => window.cognix.providers.save(draft),{
      id:'flashcards-local',name:'Flashcards',baseUrl:gateway.baseUrl,protocol:'openai-responses',
      apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}],
    });
    await app.close();await launch();
    await viewport(1160,780,1);
    await chooseChatModel(win,'flashcards-local');
    await win.locator('#prompt').fill('给出三组练习用问答');
    await win.locator('#send').click();
    const moreReplyActions = () => win.getByRole('button',{name:'更多回复操作',exact:true}).last();
    async function openStudyAction(name) {
      if (baseline) await win.getByRole('button',{name,exact:true}).click({timeout:45000});
      else {
        await moreReplyActions().press('Enter',{timeout:45000});
        await win.getByRole('menuitem',{name,exact:true}).press('Enter');
      }
    }
    await openStudyAction('制作闪卡');
    assert.equal(gateway.requests.length,1);
    await expect(dialog().getByLabel('问题',{exact:true}).first()).toHaveValue('甲如何判断？');
    await expect(dialog().getByLabel('答案',{exact:true}).nth(1)).toHaveValue('乙的答案。');
    await dialog().getByLabel('卡组名称').fill('我的练习');
    await dialog().getByLabel('答案',{exact:true}).first().fill('甲的答案已复核。');
    await press('添加卡片');
    await press('开始自测');
    await expect(dialog().getByLabel('问题',{exact:true}).last()).toBeFocused();
    await dialog().getByRole('button',{name:'移除卡片',exact:true}).last().click();
    await press('开始自测');
    await expect(card()).toHaveText('甲如何判断？');
    await expect(dialog()).not.toContainText('甲的答案已复核。');
    if (!baseline) {
      await fits(dialog());
      await expect(dialog().locator('.flashcard-face')).toHaveAttribute('data-side','question');
      await expect(dialog().getByRole('progressbar')).toHaveJSProperty('value',0);
      await expect(dialog().getByRole('heading',{name:'问题',exact:true})).toBeFocused();
    }
    await shot('flashcard-question');
    await dialog().getByRole('button',{name:'翻面看答案',exact:true}).press('Enter');
    await expect(card()).toHaveText('甲的答案已复核。');
    if (!baseline) {
      await expect(dialog().getByRole('heading',{name:'答案',exact:true})).toBeFocused();
      await expect(dialog().locator('.flashcard-face')).toHaveAttribute('data-side','answer');
      await expect(dialog().getByRole('progressbar')).toHaveJSProperty('value',0);
      await dialog().getByRole('button',{name:'看问题',exact:true}).press('Enter');
      await expect(card()).toHaveText('甲如何判断？');
      await dialog().getByRole('button',{name:'翻面看答案',exact:true}).press('Enter');
    }
    await shot('flashcard-answer');
    await press('没记住');
    await expect(card()).toHaveText('乙如何判断？');
    if (!baseline) await expect(dialog().getByRole('progressbar')).toHaveJSProperty('value',1);
    await press('洗牌');
    await expect(card()).toHaveText('丙如何判断？');
    await press('翻面看答案');await press('记住了');
    await expect(card()).toHaveText('乙如何判断？');
    await press('翻面看答案');await press('记住了');
    await expect(dialog()).toContainText('记住 2 / 3 张');
    await press('重试未记住');
    await expect(card()).toHaveText('甲如何判断？');
    await expect(dialog()).toContainText('1 / 1');
    await press('翻面看答案');

    alter("CREATE TRIGGER deny_flashcards BEFORE INSERT ON study_progress BEGIN SELECT RAISE(ABORT,'review test rejected'); END");
    await press('保存到资料库');
    await expect(status()).toContainText('review test rejected');
    if (!baseline) await expect(status()).toBeFocused();
    assert.equal((await win.evaluate(() => window.cognix.libraryList())).items.length,0);
    alter('DROP TRIGGER deny_flashcards');
    await press('保存到资料库');
    await expect(status()).toContainText('已保存');
    const [{id}] = (await win.evaluate(() => window.cognix.libraryList())).items;
    assert.deepEqual((await round(id)).round,{order:[0],results:[],revealed:true});

    await app.close();await gateway.close();await launch();
    const independent = app.waitForEvent('window');
    await win.evaluate(() => window.cognix.desktop.action({type:'window'}));
    const peer = await independent;
    await expect(peer.locator('html')).toHaveAttribute('data-window-kind','window');
    await openDeck();
    await expect(card()).toHaveText('甲的答案已复核。');
    const previous = await round(id);
    const concurrent = await peer.evaluate(data => window.cognix.study.update('flashcards',data.id,data.revision,
      {order:[1,2,0],results:[false],revealed:false}),previous);
    assert.equal(concurrent.revision,previous.revision+1);
    await press('记住了');
    await expect(status()).toContainText('另一窗口');
    await expect(card()).toHaveText('丙如何判断？');
    await win.keyboard.press('Escape');
    await expect(win.locator('#libraryDialog')).toBeVisible();
    await expect(win.locator('#libraryDialog').getByRole('button',{name:'练习闪卡'})).toBeFocused();
    await win.locator('#libraryDialog').getByRole('button',{name:/预览与整理/}).click();
    await win.locator('#libraryDialog').getByRole('button',{name:'移入回收站'}).click();
    await expect(win.locator('#libraryDialog').getByRole('button',{name:'练习闪卡'})).toHaveCount(0);
    await win.locator('#libraryDialog').getByRole('button',{name:'回收站'}).click();
    await win.locator('#libraryDialog').getByRole('button',{name:'恢复',exact:true}).click();
    await win.locator('#libraryDialog').getByRole('button',{name:'全部',exact:true}).click();
    await win.locator('#libraryDialog').getByRole('button',{name:'练习闪卡'}).click();
    await expect(card()).toHaveText('丙如何判断？');
    await press('关闭');
    await win.locator('#libraryDialog').getByRole('button',{name:'关闭资料库'}).click();

    await openStudyAction('制作测验');
    const quiz = () => win.locator('#quizDialog');
    const quizButton = name => quiz().getByRole('button',{name,exact:true});
    if (!baseline) {
      await win.keyboard.press('Escape');
      await expect(quiz().getByRole('status')).toContainText('再次关闭');
      await expect(quiz().getByRole('status')).toBeFocused();
      await win.keyboard.press('Escape');
      await expect(moreReplyActions()).toBeFocused();
      await openStudyAction('制作测验');
    }
    const select = value => quiz().getByRole('radio',{name:value}).check();
    const submit = () => quizButton('提交答案').press('Enter');
    const next = () => quizButton('下一题').press('Enter');
    const score = () => quizButton('查看成绩').press('Enter');
    await quiz().getByLabel('测验名称').fill('三题测验');
    await quizButton('添加选项').first().click();
    await quiz().getByLabel('选项 D',{exact:true}).fill('额外干扰项');
    await quizButton('开始答题').click();
    await expect(quizButton('提交答案')).toBeDisabled();
    await expect(quiz()).toContainText('甲如何判断？');
    if (!baseline) {
      await expect(quiz().locator('legend')).toBeFocused();
      await fits(quiz());
    }
    await shot('quiz-question');
    if (baseline) await select(/额外干扰项/);
    else {
      const radio = quiz().getByRole('radio',{name:/额外干扰项/});
      await radio.press('Space');
      await expect(radio).toBeChecked();
      await expect(radio).toBeFocused();
      assert.ok(await radio.evaluate(node => {
        const style = getComputedStyle(node.closest('label'));
        return style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1.5;
      }),'keyboard-selected option displays an outline');
    }
    await submit();
    if (!baseline) {
      await expect(quiz().getByRole('heading',{name:'答错了'})).toBeFocused();
      await expect(quiz().locator('.quiz-option[data-result=incorrect]')).toContainText('你的选择');
      await expect(quiz().locator('.quiz-option[data-result=correct]')).toContainText('甲的答案。');
      await expect(quiz()).not.toContainText('乙如何判断？');
      await shot('quiz-feedback');
      await next();
    }
    await expect(quiz()).toContainText('乙如何判断？');
    await select(/乙的答案/);await submit();
    if (!baseline) {
      await expect(quiz().getByRole('heading',{name:'答对了'})).toBeFocused();
      await next();
    }
    await expect(quiz()).toContainText('丙如何判断？');
    await quizButton('保存到资料库').click();
    await expect(quiz().getByRole('status')).toContainText('已保存');

    await app.close();await launch();
    if (!baseline) {
      await win.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large'}));
      await viewport(748,580,1.3);
      await expect(win.locator('html')).toHaveAttribute('data-color-theme','dark');
    }
    await revealSidebarActions(win);
    await win.locator('#openLibrary').click();
    await win.locator('#libraryDialog').getByRole('button',{name:'继续测验'}).click();
    await expect(quiz()).toContainText('第 3 / 3 题');
    if (!baseline) await fits(quiz());
    await select(/丙的答案/);await submit();
    if (!baseline) await score();
    await expect(quiz()).toContainText('答对 2 / 3 题');
    await shot('quiz-results');
    await expect(quiz().locator('.quiz-result').first()).toContainText('你选了 额外干扰项');
    await expect(quiz().locator('.quiz-result').first()).toContainText('正确答案 甲的答案。');
    if (!baseline) await fits(quiz());
    await quizButton('只重做错题').click();
    await expect(quiz()).toContainText('第 1 / 1 题');
    await expect(quiz()).toContainText('甲如何判断？');
    await select(/甲的答案/);await submit();
    if (!baseline) await score();
    await expect(quiz()).toContainText('答对 1 / 1 题');
    await win.keyboard.press('Escape');
    await expect(win.locator('#libraryDialog').getByRole('button',{name:'继续测验'})).toBeFocused();
    if (!baseline) {
      await win.locator('#libraryDialog').getByRole('button',{name:'关闭资料库'}).click();
      await viewport(1160,780,1.3);
      await verifyConditionalSamples();
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: official Codex reply via loopback; flashcard editing, flip, shuffle, retry, save rollback, cross-window conflict and trash/restore; separate quiz editing, scoring and answer review, wrong-only retry and offline restart for both.');
    if (!baseline) console.log('PASS: practice and score screens on both sizes, keyboard and focus return, plus conditional samples opened and closed through the built-in browser.');
  } finally {
    if (app) await app.close().catch(() => {});
    await gateway.close();
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-study-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

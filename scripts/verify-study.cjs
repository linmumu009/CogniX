'use strict';

const assert = require('node:assert/strict');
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
    await win.locator('#openLibrary').click();
    await win.locator('#libraryDialog').getByRole('button',{name:'练习闪卡'}).click();
    await expect(dialog()).toBeVisible();
  }
  function alter(sql) {
    const db = new DatabaseSync(dbFile);
    try {db.exec(sql);} finally {db.close();}
  }

  try {
    await launch();
    await win.evaluate(draft => window.cognix.providers.save(draft),{
      id:'flashcards-local',name:'Flashcards',baseUrl:gateway.baseUrl,protocol:'openai-responses',
      apiKey:gateway.apiKey,models:[{id:gateway.model,name:gateway.model}],
    });
    await app.close();await launch();
    await win.locator('#pickModel').click();
    await win.getByLabel('模型连接',{exact:true}).selectOption('flashcards-local');
    await win.getByRole('button',{name:'应用',exact:true}).click();
    await win.locator('#prompt').fill('给出三组练习用问答');
    await win.locator('#send').click();
    await win.getByRole('button',{name:'制作闪卡',exact:true}).click({timeout:45000});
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
    await dialog().getByRole('button',{name:'翻面看答案',exact:true}).press('Enter');
    await expect(card()).toHaveText('甲的答案已复核。');
    await press('没记住');
    await expect(card()).toHaveText('乙如何判断？');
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
    await press('关闭');
    await expect(win.locator('#libraryDialog')).toBeVisible();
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

    await win.getByRole('button',{name:'制作测验',exact:true}).click();
    const quiz = () => win.locator('#quizDialog');
    const quizButton = name => quiz().getByRole('button',{name,exact:true});
    const select = value => quiz().getByRole('radio',{name:value}).check();
    const submit = () => quizButton('提交答案').click();
    await quiz().getByLabel('测验名称').fill('三题测验');
    await quizButton('添加选项').first().click();
    await quiz().getByLabel('选项 D',{exact:true}).fill('额外干扰项');
    await quizButton('开始答题').click();
    await expect(quizButton('提交答案')).toBeDisabled();
    await expect(quiz()).toContainText('甲如何判断？');
    await select(/额外干扰项/);await submit();
    await expect(quiz()).toContainText('乙如何判断？');
    await select(/乙的答案/);await submit();
    await expect(quiz()).toContainText('丙如何判断？');
    await quizButton('保存到资料库').click();
    await expect(quiz().getByRole('status')).toContainText('已保存');

    await app.close();await launch();
    await win.locator('#openLibrary').click();
    await win.locator('#libraryDialog').getByRole('button',{name:'继续测验'}).click();
    await expect(quiz()).toContainText('第 3 / 3 题');
    await select(/丙的答案/);await submit();
    await expect(quiz()).toContainText('答对 2 / 3 题');
    await expect(quiz().locator('.quiz-result').first()).toContainText('你选了 额外干扰项');
    await expect(quiz().locator('.quiz-result').first()).toContainText('正确答案 甲的答案。');
    await quizButton('只重做错题').click();
    await expect(quiz()).toContainText('第 1 / 1 题');
    await expect(quiz()).toContainText('甲如何判断？');
    await select(/甲的答案/);await submit();
    await expect(quiz()).toContainText('答对 1 / 1 题');
    assert.deepEqual(errors,[]);
    console.log('PASS: official Codex reply via loopback; flashcard editing, flip, shuffle, retry, save rollback, cross-window conflict and trash/restore; separate quiz editing, scoring and answer review, wrong-only retry and offline restart for both.');
  } finally {
    if (app) await app.close().catch(() => {});
    await gateway.close();
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-study-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

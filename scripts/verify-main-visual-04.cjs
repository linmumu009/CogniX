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
const palette = process.argv.includes('--palette');
const output = path.join(root,'build',palette ? 'qa-main-visual-07' : 'qa-main-visual-04');
const before = process.argv.includes('--before');
const wait = {timeout:45000};

function color(value) {
  const parts = value.match(/[\d.]+(?=[,\s)])/g).map(Number).slice(0,3);
  return value.startsWith('color(srgb') ? parts.map(part => Math.round(part*255)) : parts;
}

function contrast(foreground,background) {
  const luminance = value => color(value).map(channel => {
    const encoded = channel/255;
    return encoded<=.04045 ? encoded/12.92 : ((encoded+.055)/1.055)**2.4;
  }).reduce((total,channel,index) => total+channel*[.2126,.7152,.0722][index],0);
  const levels = [luminance(foreground),luminance(background)].sort((a,b) => b-a);
  return (levels[0]+.05)/(levels[1]+.05);
}

function neutral(value) {
  const channels = color(value);
  return Math.max(...channels)-Math.min(...channels)<=1;
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-main-visual-04-'));
  let app, window, finish;
  const pending = new Promise(resolve => {finish=resolve;});
  const gateway = await startProviderFixture('openai-responses','v1',pending,'已核对工作区。');
  try {
    const startedAt = Date.now()-50000;
    const active = {id:'active',title:'发布资料复核',harness:'codex',headId:'a',draft:'',updated:startedAt,messages:[
      {id:'q',parentId:null,role:'user',text:'核对 Windows 的发布资料，并整理需要跟进的事项。',startedAt},
      {id:'a',parentId:'q',role:'assistant',harness:'codex',status:'done',startedAt,finishedAt:startedAt+42000,
        text:'### 复核结果\n\n已核对发布清单和工作区记录。\n\n- 对照浅色、深色和窄窗。\n- 检查 `release-notes.md` 与发送状态。\n\n```text\nCogniX / Windows release\n```',timeline:[]},
    ]};
    const previous = {...active,id:'previous',title:'上一次发布的交接记录',updated:startedAt-3000,unread:true};
    const codexHome = path.join(profile,'codex-home');
    await Promise.all([fs.mkdir(output,{recursive:true}),fs.mkdir(codexHome)]);
    await Promise.all([
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:active.id,chats:[active,previous]})),
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
        language:'zh-CN',theme:'light',hotkey:'',notifications:false,tray:false,pet:false,motion:'reduced'})),
      fs.writeFile(path.join(codexHome,'config.toml'),[
        `model = "${gateway.model}"`,'model_provider = "fixture"','[model_providers.fixture]',
        'name = "Visual fixture"',`base_url = "${gateway.baseUrl}"`,'env_key = "COGNIX_FIXTURE_TOKEN"','wire_api = "responses"','',
      ].join('\n')),
    ]);
    app = await _electron.launch({executablePath:path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[root,'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000,
      env:{...process.env,CODEX_HOME:codexHome,COGNIX_FIXTURE_TOKEN:gateway.apiKey,NO_PROXY:'127.0.0.1,localhost,::1'}});
    const page = await app.firstWindow();
    window = await app.browserWindow(page);
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    await window.evaluate(win => win.setContentSize(1320,880));
    await expect(page.locator('#startup')).toBeHidden(wait);
    await expect.poll(() => page.evaluate(() => availability.get('codex')?.available),wait).toBe(true);
    const row = page.locator('[data-chat-id="active"] .session-open');
    const prompt = page.locator('#prompt');
    const send = page.locator('#send');
    const composer = page.locator('#composer');
    async function theme(value,contrast='standard') {
      await page.evaluate(settings => window.cognix.desktop.update(settings),{theme:value,contrast});
      await expect(page.locator('html')).toHaveAttribute('data-color-theme',value);
      await expect(page.locator('html')).toHaveAttribute('data-high-contrast',String(contrast==='high'));
    }
    async function shot(name) {
      await page.evaluate(async () => {
        document.activeElement.blur();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await window.evaluate(async (win,file) => {
        const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(output,(before ? 'before-' : 'after-')+name+'.png'));
    }
    async function paints() {
      return page.evaluate(() => {
        const selectors = {canvas:'#canvas',side:'#sidebar',header:'#workspaceHeader',selected:'.session-row.selected',
          composer:'#composer',context:'.compose-context',brand:'.brand-logo',
          welcome:'.welcome-mark',bubble:'.message.user .bubble',send:'#send',
          inlineCode:'.cx-md-inline',codeBlock:'.cx-md-codeblock',harness:'#currentMark',
          harnessMenu:'#modal[open] .harness-options',settings:'#modal[open] .desktop-preferences'};
        const result = {};
        for (const [id,selector] of Object.entries(selectors)) {
          const node = document.querySelector(selector);
          if (!node) continue;
          const style = getComputedStyle(node);
          result[id] = {bg:style.backgroundColor,fg:style.color,border:style.borderTopColor};
          if (id==='harnessMenu' || id==='settings') result[id].panel = getComputedStyle(node.closest('dialog')).backgroundColor;
          if (id==='selected') {
            result.marker = getComputedStyle(node,'::before').borderInlineStartColor;
            result.title = getComputedStyle(node.querySelector('.session-title')).color;
          }
        }
        result.placeholder = getComputedStyle(document.querySelector('#prompt'),'::placeholder').color;
        result.input = getComputedStyle(document.querySelector('#prompt')).color;
        return result;
      });
    }

    const harness = page.locator('#pickHarness');
    const modal = page.locator('#modal');
    const picker = modal.locator('.harness-options');
    const harnessNames = [['Codex','C'],['Gemini CLI','✦'],['Qwen Code','Q'],['Step Code','S']];
    async function verifyHarnessMenu(mode, switchHarnesses) {
      for (const [name,mark] of switchHarnesses ? harnessNames.slice(1).concat([harnessNames[0]]) : [harnessNames[0]]) {
        await harness.press('Enter');
        await expect(picker).toBeVisible();
        await expect(picker.locator('.provider-mark')).toHaveText(harnessNames.map(row => row[1]));
        for (const badge of await picker.locator('.provider-mark').all()) {
          await expect(badge).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
          assert.ok(neutral(await badge.evaluate(node => getComputedStyle(node).color)));
        }
        if (name==='Codex') {
          results[mode].harnessMenu = (await paints()).harnessMenu;
          await shot(mode+'-harness-menu');
        }
        await picker.getByRole('button',{name:new RegExp(name)}).click();
        await expect(modal).toBeHidden();
        await expect(harness).toHaveAccessibleName(new RegExp(name));
        await expect(page.locator('#currentMark')).toHaveText(mark);
        await expect(page.locator('#currentMark')).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      }
    }

    const results = {};
    for (const mode of ['light','dark']) {
      await theme(mode);
      await row.click();
      await expect(row).toHaveAttribute('aria-current','page');
      await expect(page.locator('#message-a .message-content')).toContainText('已核对发布清单');
      await expect(send).toBeDisabled();
      await page.locator('#findInChat').hover();
      results[mode] = await paints();
      await shot(mode+'-chat');
      await page.locator('#newChat').click();
      await expect(page.locator('#welcome')).toBeVisible();
      await expect(send).toBeDisabled();
      await shot(mode+'-empty');
      await prompt.click();
      await expect(composer).toHaveCSS('outline-style','none');
      await page.keyboard.press('Shift+F6');
      await expect(prompt).toBeFocused();
      await expect(composer).toHaveCSS('outline-style','solid');
      await prompt.fill('请继续核对发布资料。');
      await expect(send).toBeEnabled();
      results[mode].enabled = (await paints()).send;
      await shot(mode+'-ready');
      await prompt.clear();
      if (palette && !before) {
        await verifyHarnessMenu(mode, mode==='light');
        await page.locator('#desktopSettings').click();
        await expect(modal.locator('.desktop-preferences')).toBeVisible();
        results[mode].settings = (await paints()).settings;
        await shot(mode+'-settings');
        await page.keyboard.press('Escape');
        await expect(modal).toBeHidden();
      }
    }
    await row.click();
    await prompt.fill('用这条消息核对运行中状态。');
    await send.click();
    await expect(send).toHaveAttribute('data-mode','stop',wait);
    await expect(send).toBeEnabled();
    results.running = (await paints()).send;
    await shot('dark-running');
    finish();
    await expect(send).toHaveAttribute('data-mode','send',wait);
    await expect(send).toBeDisabled();

    await theme('dark','high');
    results.highContrast = await paints();
    await shot('dark-high-contrast');
    await theme('dark');
    await window.evaluate(win => {win.setMinimumSize(320,320);win.setContentSize(460,770);});
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(460);
    await shot('dark-narrow');
    await fs.writeFile(path.join(output,(before ? 'before' : 'after')+'-colors.json'),JSON.stringify(results,null,2)+'\n');

    if (!before) {
      for (const mode of ['light','dark']) {
        const sample = results[mode];
        for (const name of ['canvas','side','header','selected','context','composer','welcome','bubble','send'])
          assert.ok(neutral(sample[name].bg),`${mode} ${name} should be neutral, got ${sample[name].bg}`);
        assert.ok(!neutral(sample.enabled.bg) && !neutral(sample.brand.bg),`${mode} brand and ready Send retain their accents`);
        assert.ok(neutral(sample.marker),`${mode} session marker should be neutral`);
        assert.notEqual(sample.side.bg,sample.selected.bg);
        assert.notEqual(sample.canvas.bg,sample.composer.bg);
        for (const [text,bg] of [[sample.title,sample.selected.bg],[sample.placeholder,sample.composer.bg],
          [sample.input,sample.composer.bg],[sample.bubble.fg,sample.bubble.bg]])
          assert.ok(contrast(text,bg)>=4.5,`${mode} text contrast ${text} on ${bg}`);
        assert.ok(contrast(sample.enabled.fg,sample.enabled.bg)>=4.5,`${mode} ready Send contrast`);
        if (palette) {
          for (const name of ['inlineCode','codeBlock']) assert.ok(neutral(sample[name].bg),`${mode} ${name} should be neutral`);
          assert.ok(neutral(sample.harnessMenu.panel) && neutral(sample.settings.panel),`${mode} panels should be neutral`);
          assert.ok(neutral(sample.harness.fg) && contrast(sample.harness.fg,sample.composer.bg)>=4.5,`${mode} harness mark contrast`);
        }
      }
      if (palette) {
        assert.deepEqual(color(results.light.canvas.bg),[255,255,255]);
        assert.deepEqual(color(results.light.side.bg),[247,247,248]);
        assert.notEqual(results.dark.settings.panel,results.dark.canvas.bg);
        assert.notEqual(results.dark.harnessMenu.panel,results.dark.canvas.bg);
      }
      assert.ok(neutral(results.running.bg),'Stop should not use the send accent');
      assert.notEqual(results.highContrast.composer.border,results.dark.composer.border);
      assert.notEqual(results.highContrast.composer.border,results.highContrast.composer.bg);
      assert.deepEqual(errors,[]);
      console.log('PASS: neutral chat surfaces and selection, text contrast, ready/disabled/running controls, high contrast and narrow window.');
    }
  } finally {
    finish();
    await window?.dispose();
    await app?.close();
    await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target)===temp && path.basename(target).startsWith('cognix-main-visual-04-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

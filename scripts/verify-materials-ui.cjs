'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const output = path.join(root,'build','visual-v06');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-material-ui-'));
  let app, native;
  const history = (id,title,updated) => ({
    id,title,updated,harness:'codex',scene:'chat',headId:id+'-a',
    messages:[
      {id:id+'-q',role:'user',text:'这一轮要确认文稿的章节。',parentId:null},
      {id:id+'-a',role:'assistant',text:'先核对三部分结构，再完成摘录。',status:'done',harness:'codex',parentId:id+'-q'},
    ],
  });
  try {
    const codexHome = path.join(profile,'codex');
    await fs.mkdir(codexHome);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      theme:'light',language:'zh-CN',tray:false,pet:false,hotkey:'',notifications:false,firstConnectionConfigured:true,
    }));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({
      version:2,selected:'draft',chats:[{id:'draft',title:'新对话',harness:'codex',scene:'chat',draft:'',messages:[],updated:Date.now()},
        history('notes','读书笔记 · 第一章',1000),history('outline','读书笔记 · 章节目录',2000)],
    }));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({
      executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:45000,
      env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codexHome,QWEN_HOME:path.join(profile,'qwen'),
        COGNIX_USER_HARNESS_DIR:path.join(profile,'harnesses')},
    });
    const page = await app.firstWindow();
    native = await app.browserWindow(page);
    const issues = [];
    page.on('pageerror',error => issues.push(error.message));
    const prompt = page.locator('#prompt'), list = page.locator('#mentions'), status = page.locator('#mentionStatus');
    const panel = page.locator('#mentionPanel'), options = list.getByRole('option'), chips = page.locator('#attachments .draft-material');
    async function resize(width,height) {
      await native.evaluate((win,size) => win.setContentSize(...size),[width,height]);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    }
    async function shot(name) {
      if (!process.argv.includes('--screenshots')) return;
      await fs.mkdir(output,{recursive:true});
      await native.evaluate(async (win,file) => {
        const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Electron returned an empty capture');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(output,name+'.png'));
    }
    await expect(page.locator('#layout')).not.toHaveAttribute('inert','');
    await resize(1240,820);
    await prompt.evaluate(input => {
      window.mentionStates = [];
      const status = document.getElementById('mentionStatus');
      new MutationObserver(() => {if (!status.hidden) window.mentionStates.push(status.dataset.state);})
        .observe(status,{attributes:true,childList:true});
      input.value = '@无匹配结果';
      input.setSelectionRange(input.value.length,input.value.length);
      input.focus();
      input.dispatchEvent(new Event('input'));
      const enter = new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true});
      input.dispatchEvent(enter);
      if (!enter.defaultPrevented) throw new Error('Enter must not send the query while candidates are loading');
    });
    await expect(status).toHaveText('没有匹配的聊天。');
    assert.deepEqual(await page.evaluate(() => [...new Set(window.mentionStates)]),['loading','empty']);
    await expect(options).toHaveCount(1);
    await shot('mention-empty');
    await prompt.fill('参考 @读书');
    await expect(options).toHaveCount(3);
    await expect(options.first()).toHaveAttribute('aria-selected','true');
    await prompt.press('ArrowDown');
    await expect(options.nth(1)).toHaveAttribute('aria-selected','true');
    await expect(prompt).toBeFocused();
    await shot('mention-groups');
    await prompt.press('Enter');
    await expect(panel).toBeHidden();
    await expect(prompt).toHaveValue('参考 ');
    const chip = chips.filter({hasText:'第一章'});
    await expect(chip).toContainText('线程引用');
    await chip.locator('.attachment-name').click();
    await expect(page.locator('.attachment-text')).toContainText('先核对三部分结构');
    await shot('reference-preview');
    await page.keyboard.press('Escape');
    await expect(chip.locator('.attachment-name')).toBeFocused();
    await chip.locator('.material-remove').press('Enter');
    await expect(chips).toHaveCount(0);
    await expect(prompt).toBeFocused();
    await prompt.fill('@');
    const addButton = page.locator('#pickFiles');
    const sources = ['选择本机文件…','添加 PDF 原件…','截取屏幕或应用窗口…','引用文件夹清单…','引用浏览器标签页…'];
    for (const name of sources) await expect(options.filter({hasText:name})).toHaveCount(1);
    await prompt.press('Escape');
    await expect(panel).toBeHidden();
    await expect(prompt).toHaveValue('@');
    await prompt.fill('@读书');
    await expect(options).toHaveCount(3);
    await page.locator('#welcome h1').click();
    await expect(panel).toBeHidden();
    await expect(prompt).toHaveValue('@读书');

    await prompt.fill('保留这行');
    await addButton.press('Enter');
    for (const name of sources) await expect(page.locator('#modal').getByRole('button',{name,exact:true})).toBeVisible();
    await page.locator('#modal').getByRole('button',{name:'查找命令…',exact:true}).press('Enter');
    await expect(prompt).toHaveValue('保留这行\n/');
    await expect(list.getByRole('group',{name:'应用命令'})).toBeVisible();
    await prompt.press('Escape');

    await prompt.fill('@');
    const chooseFile = page.waitForEvent('filechooser');
    await options.filter({hasText:'选择本机文件…'}).click();
    await (await chooseFile).setFiles({name:'从引用候选添加.txt',mimeType:'text/plain',buffer:Buffer.from('引用候选与附件入口共用检查。')});
    const file = chips.filter({hasText:'从引用候选添加.txt'});
    await file.locator('.attachment-name').press('Enter');
    await expect(page.locator('#modal .attachment-text')).toHaveText('引用候选与附件入口共用检查。');
    await page.keyboard.press('Escape');
    await file.locator('.material-remove').press('Enter');
    await expect(chips).toHaveCount(0);

    await prompt.fill('');
    await prompt.evaluate(async input => {
      const canvas = document.createElement('canvas');
      canvas.width = 112;canvas.height = 72;
      const drawing = canvas.getContext('2d');
      drawing.fillStyle = '#d3e8db';drawing.fillRect(0,0,112,72);
      drawing.fillStyle = '#256b56';drawing.fillRect(14,16,74,40);
      drawing.fillStyle = '#d4ae61';drawing.beginPath();drawing.arc(79,35,18,0,Math.PI*2);drawing.fill();
      const png = await new Promise(resolve => canvas.toBlob(resolve));
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([png],'示例画板.png',{type:'image/png'}));
      input.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
    });
    const thumbnail = page.locator('.material-thumbnail');
    await expect(thumbnail).toBeVisible();
    await expect.poll(() => thumbnail.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await chips.first().locator('.attachment-name').click();
    await expect(page.locator('.attachment-image')).toBeVisible();
    await page.keyboard.press('Escape');

    // Inject a one-time file read failure, then retry through the actual file import IPC.
    const composer = page.locator('#composer');
    await composer.evaluate(form => {
      const data = new DataTransfer();
      const note = new File(['材料夹具 · 章节索引'],'章节清单.txt',{type:'text/plain'});
      const interrupted = new File(['重试后保留原始内容。'],'可重试的资料.txt',{type:'text/plain'});
      const read = interrupted.arrayBuffer.bind(interrupted);
      let attempts = 0;
      interrupted.arrayBuffer = async () => {
        if (!attempts++) {await new Promise(resolve => {window.showImportError = resolve;});throw new Error('示例：文件读取被中断');}
        return read();
      };
      data.items.add(note);data.items.add(interrupted);
      window.visualDrop = type => form.dispatchEvent(new DragEvent(type,{dataTransfer:data,bubbles:true,cancelable:true}));
      // DataTransfer returns the same file object through the file list.
      if (data.files[1] !== interrupted) throw new Error('Unexpected file identity in the test drop');
      window.visualDrop('dragover');
    });
    await expect(page.locator('#materialDrop')).toContainText('松开以添加附件');
    await shot('drop-overlay');
    await page.evaluate(() => window.visualDrop('dragleave'));
    await expect(page.locator('#materialDrop')).toBeHidden();
    await page.evaluate(() => {window.visualDrop('dragover');window.visualDrop('drop');});
    await expect(page.locator('#materialDrop')).toBeHidden();
    const job = page.locator('.import-row').filter({hasText:'可重试的资料'});
    await expect(job).toHaveAttribute('data-state','loading');
    await expect(chips).toHaveCount(2);
    await shot('material-loading');
    await page.evaluate(() => window.showImportError());
    await expect(job).toHaveAttribute('data-state','error');
    await shot('material-retry');
    await job.getByRole('button',{name:'重试',exact:true}).press('Enter');
    await expect(job).toHaveCount(0);
    await expect(chips).toHaveCount(3);
    await expect(prompt).toBeFocused();
    await chips.filter({hasText:'可重试的资料'}).locator('.attachment-name').click();
    await expect(page.locator('.attachment-text')).toHaveText('重试后保留原始内容。');
    await page.keyboard.press('Escape');
    await shot('material-cards');
    await page.evaluate(() => save(true));
    await page.reload();
    await expect(chips).toHaveCount(3);
    await expect.poll(() => thumbnail.evaluate(img => img.naturalWidth)).toBe(112);

    // Stretch the response time only for the loading sample, then allow normal suggestions IPC.
    await page.evaluate(() => {
      const suggest = window.CognixExtensions.suggestions;
      window.CognixExtensions.suggestions = async (...args) => {
        await new Promise(resolve => {window.finishSuggestions = resolve;});
        window.CognixExtensions.suggestions = suggest;
        return suggest(...args);
      };
    });
    await prompt.fill('/');
    await expect(status).toHaveText('正在查找工具与预设…');
    await expect(list.getByRole('group',{name:'应用命令'})).toBeVisible();
    await prompt.press('ArrowDown');
    const active = await prompt.getAttribute('aria-activedescendant');
    await shot('slash-loading');
    await page.evaluate(() => window.finishSuggestions());
    await expect(list.getByRole('group',{name:'扩展目录'})).toBeVisible();
    await expect(prompt).toHaveAttribute('aria-activedescendant',active);
    await prompt.fill('/不匹配的命令');
    await expect(status).toHaveText('没有匹配的命令。');
    await prompt.fill('/asi');
    await expect(options.first()).toContainText('/aside');
    await prompt.press('Enter');
    await expect(page.locator('#modal')).toContainText('开启旁聊');
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveValue('');

    await page.locator('#desktopSettings').click();
    await page.locator('#pref-theme').selectOption('dark');
    await page.locator('#preference-category-input').click();
    await page.locator('#pref-fontSize').selectOption('13.5');
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect(page.locator('html')).toHaveAttribute('data-font-size','13.5');
    await page.keyboard.press('Escape');
    await native.evaluate(win => win.setContentSize(760,585));
    await expect.poll(() => native.evaluate(win => win.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
    await prompt.fill('@读书');
    await expect(options).toHaveCount(3);
    await prompt.press('ArrowUp');
    await expect(options.last()).toHaveAttribute('aria-selected','true');
    const fit = await panel.evaluate(el => {
      const r = el.getBoundingClientRect(), p = document.querySelector('#prompt').getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth &&
        (r.bottom <= p.top || r.top >= p.bottom);
    });
    assert.ok(fit,'candidate panel must fit without covering the draft field');
    await shot('dark-narrow');
    await prompt.press('Escape');
    await expect(panel).toBeHidden();
    assert.deepEqual(issues,[]);
    console.log('PASS: @ loading and empty, keyboard groups, snapshot preview and removal, paste, multiple drop, real import retry, slash and 130% narrow dark layout.');
  } finally {
    await native?.dispose();
    if (app) await app.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-material-ui-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}
verify().catch(error => {console.error(error);process.exitCode = 1;});

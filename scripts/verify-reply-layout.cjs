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
const transcriptEdge = process.argv.includes('--transcript-edge');
const output = path.join(root,'build',transcriptEdge ? 'qa-main-visual-10' : 'qa-reply-layout');
const before = process.argv.includes('--before');
const file = 'release/win-x64/桌面工作区_中文阅读样式与长文件名换行验收_2026年12月08日_最终版本_测试记录.md';
const command = 'Get-ChildItem -LiteralPath "'+file+'" | Select-Object Name, Length, LastWriteTime';
const answer = [
  '已经核对桌面工作区的发布资料。**本轮共检查 3 项内容**，回复里保留清单、校验结果和可复用的检查命令。',
  '复核记录保存在 `'+file+'`。其中 `layout_metrics.json` 记录正文宽度与字号，`fixtures/reader/sample-conversation.json` 保存浅色和深色都使用的示例。',
  '## 交付内容\n\n- **可访问性**：校验原生链接、键盘焦点和复制。\n  - 浅色：检查正文与辅助信息的层次。\n  - 深色：检查行内代码、文件名和引用。\n    1. 用键盘打开代码复制。\n    2. 在窄窗验证表格可滚动。\n- **发布说明**：确认常规窗口与窄窗口使用同一份内容。',
  '### 显示检查\n\n| 项目 | 浅色 | 深色 | 备注 |\n| --- | :---: | :---: | --- |\n| 正文 | 通过 | 通过 | 长文件名在列内换行 |\n| `layout_metrics.json` | 通过 | 通过 | 数字按列独立对齐 |\n| `conversation-layout-very-long-unbroken-identifier-20261208.json` | 通过 | 通过 | 窄窗可滚动表格 |',
  '> 整理完成后保留原始 Markdown 和可验证的命令，便于下个版本复核。详见 [工作区规范](https://cognix.example/review).',
  '```powershell\n'+command+'\n```',
  ...(transcriptEdge ? ['最后一行：完成CogniX 0.34.0发版核对。'] : []),
].join('\n\n');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-reply-layout-'));
  let app, window;
  try {
    const startedAt = Date.now()-54000;
    const review = {id:'reading',title:'桌面回复阅读验收',harness:'codex',headId:'a',draft:'',messages:[
      {id:'q',parentId:null,role:'user',text:'核对这次 Windows 版本的发布资料。请把校验结果、交付文件和复核命令列出来，方便我留档。'},
      {id:'a',parentId:'q',role:'assistant',harness:'codex',status:'done',startedAt,finishedAt:startedAt+49000,
        timeline:[{at:startedAt+2500,type:'status',text:'读取发布资料'}],text:answer},
    ]};
    const short = {id:'short',title:'短回复对照',harness:'codex',headId:'short-a',draft:'',messages:[
      {id:'short-q',parentId:null,role:'user',text:'先检查这个短回复。'},
      {id:'short-a',parentId:'short-q',role:'assistant',harness:'codex',status:'done',text:'短回复完整在屏内。'},
    ]};
    await fs.mkdir(output,{recursive:true});
    await Promise.all([
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:review.id,chats:[review,short]})),
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
        language:'zh-CN',theme:'dark',hotkey:'',notifications:false,tray:false,pet:false,motion:'reduced'})),
    ]);
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000});
    const page = await app.firstWindow();
    window = await app.browserWindow(page);
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    const reply = page.locator('#message-a');
    const prose = reply.locator('.cx-md');
    const thread = page.locator('#thread');
    await expect(prose).toBeVisible({timeout:45000});
    if (transcriptEdge && exe)
      await expect.poll(() => page.evaluate(() => availability.get('codex')?.available),{timeout:45000}).toBe(true);

    async function screenshot(name) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await window.evaluate(async (win,filename) => {
        const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty renderer screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
      },path.join(output,(before ? 'before-' : 'after-')+name+'.png'));
    }

    async function capture(name,width,height,theme,end=false) {
      await window.evaluate((win,size) => {win.setMinimumSize(300,300);win.setContentSize(...size);},[width,height]);
      await page.evaluate(theme => window.cognix.desktop.update({theme}),theme);
      await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await thread.evaluate((node,bottom) => {
        document.activeElement.blur();
        node.scrollTop = bottom ? node.scrollHeight : 0;
      },end);
      await screenshot(name);
    }

    await capture('dark',1360,1000,'dark');
    await capture('light',1360,1000,'light',true);
    await capture('narrow',440,920,'dark');
    await capture('narrow-end',440,920,'dark',true);
    if (before) {
      await expect(prose.locator('ul ul')).toHaveCount(0);
      return;
    }

    if (transcriptEdge) {
      const clipped = page.locator('#threadPane[data-bottom-clipped]');
      const jump = page.locator('#threadBottom');
      const lastLine = prose.locator(':scope > p').last();
      const footer = reply.locator('.reply-footer');
      await page.mouse.move(10,40);
      await capture('light-clipped',1240,740,'light');
      await expect(clipped).toHaveCount(1);
      await expect(jump).toBeVisible();
      const style = await clipped.evaluate(pane => {
        const fade = getComputedStyle(pane,'::after');
        const prose = pane.querySelector('.message-content');
        const code = prose.querySelector('.cx-md-inline');
        const jump = pane.querySelector('#threadBottom').getBoundingClientRect();
        const sample = document.createElement('span');
        sample.style.cssText = 'display:inline-block;white-space:nowrap';
        sample.textContent = '完成CogniX3次';
        prose.append(sample);
        const spaced = sample.getBoundingClientRect().width;
        sample.style.textAutospace = 'no-autospace';
        const extraSpace = spaced-sample.getBoundingClientRect().width;
        sample.remove();
        return {height:fade.height,paint:fade.backgroundImage,hits:fade.pointerEvents,
          lineRatio:parseFloat(getComputedStyle(prose).lineHeight)/parseFloat(getComputedStyle(prose).fontSize),
          extraSpace,codeSpacing:getComputedStyle(code).textAutospace,
          codeRadius:getComputedStyle(code).borderRadius,codeBorder:getComputedStyle(code).boxShadow,
          jumpToComposer:document.querySelector('#composer').getBoundingClientRect().top-jump.bottom};
      });
      assert.equal(style.height,'36px');
      assert.match(style.paint,/linear-gradient/);
      assert.equal(style.hits,'none');
      assert.ok(Math.abs(style.lineRatio-1.7)<.015);
      assert.ok(style.extraSpace>0,'Chinese text next to Latin letters and numbers should receive visual spacing');
      assert.equal(style.codeSpacing,'no-autospace');
      assert.equal(style.codeRadius,'4px');
      assert.notEqual(style.codeBorder,'none');
      assert.ok(style.jumpToComposer>=4);

      await capture('dark-clipped',1240,740,'dark');
      await page.locator('#pickFiles').click();
      await expect(page.locator('#modal')).toBeVisible();
      await screenshot('dark-composer-menu');
      await page.keyboard.press('Escape');
      await expect(page.locator('#pickFiles')).toBeFocused();

      const selection = await prose.locator('blockquote').evaluate(quote => {
        const view = document.querySelector('#thread');
        view.scrollTop += quote.getBoundingClientRect().top-view.getBoundingClientRect().bottom+31;
        const range = document.createRange();
        range.setStart(quote.firstChild,0);
        range.setEnd(quote.firstChild,8);
        const rect = range.getBoundingClientRect();
        return {from:rect.left+1,to:rect.right,y:(rect.top+rect.bottom)/2};
      });
      await expect(clipped).toHaveCount(1);
      await page.mouse.move(selection.from,selection.y);
      await page.mouse.down();
      await page.mouse.move(selection.to,selection.y,{steps:8});
      await page.mouse.up();
      assert.match(await page.evaluate(() => getSelection().toString()),/整理完成/);
      await page.evaluate(() => getSelection().removeAllRanges());

      const edgeLink = prose.getByRole('button',{name:'工作区规范',exact:true});
      const point = await edgeLink.evaluate(link => {
        const view = document.querySelector('#thread');
        view.scrollTop += link.getBoundingClientRect().top-view.getBoundingClientRect().bottom+27;
        const r = link.getBoundingClientRect();
        return {x:r.left+r.width/2,y:r.top+r.height/2};
      });
      await expect(clipped).toHaveCount(1);
      assert.ok(await edgeLink.evaluate((link,{x,y}) => link.contains(document.elementFromPoint(x,y)),point),
        'The fade or jump control intercepted the link');
      await page.mouse.click(point.x,point.y);
      await expect(page.locator('#answerPreview .answer-preview-path')).toHaveText('https://cognix.example/review');
      await expect(page.locator('#canvas')).toHaveAttribute('data-preview-mode','split');
      await thread.evaluate(node => {node.scrollTop=0;});
      await expect(clipped).toHaveCount(1);
      await screenshot('dark-split');
      await page.keyboard.press('Escape');
      await expect(edgeLink).toBeFocused();

      await thread.evaluate(node => {node.scrollTop=0;});
      await jump.press('Enter');
      await expect(thread).toBeFocused();
      await expect(jump).toBeHidden();
      await expect(clipped).toHaveCount(0);
      await thread.evaluate(node => node.blur());
      await lastLine.hover();
      await expect(footer).toHaveCSS('opacity','1');
      assert.ok(await footer.evaluate(node => node.getBoundingClientRect().bottom <=
        document.querySelector('#thread').getBoundingClientRect().bottom-2),'The last reply footer is clipped');
      await screenshot('dark-tail');
      await thread.evaluate(node => {node.scrollTop -= 2;});
      await expect(clipped).toHaveCount(0);

      await page.evaluate(() => window.cognix.desktop.update({theme:'light'}));
      await expect(page.locator('html')).toHaveAttribute('data-color-theme','light');
      await lastLine.hover();
      await screenshot('light-tail');
      await page.locator('#sessions [data-chat-id="short"] .session-open').click();
      await expect(page.locator('#message-short-a')).toBeVisible();
      await expect(clipped).toHaveCount(0);
      await expect(jump).toBeHidden();
      await page.locator('#newChat').click();
      await expect(page.locator('#threadPane')).toBeHidden();
      await screenshot('light-home');
      await page.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
      await expect(page.locator('html')).toHaveAttribute('data-color-theme','dark');
      await screenshot('dark-home');
      await page.locator('#sessions [data-chat-id="reading"] .session-open').click();
      await capture('narrow-edge',440,700,'dark');
      await expect(clipped).toHaveCount(1);
      await thread.press('Control+End');
      await expect(jump).toBeHidden();
      await expect(clipped).toHaveCount(0);
      await thread.evaluate(node => node.blur());
      await lastLine.hover();
      await expect(footer).toHaveCSS('opacity','1');
      await screenshot('narrow-tail');
    }

    await expect(prose.locator(':scope > ul > li')).toHaveCount(2);
    await expect(prose.locator('ul ul > li')).toHaveCount(2);
    await expect(prose.locator('ul ul ol > li')).toHaveCount(2);
    await expect(prose.locator('th[data-align=center]')).toHaveCount(2);
    await expect(prose.locator('p code').first()).toHaveText(file);
    const link = prose.getByRole('button',{name:'工作区规范',exact:true});
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('data-answer-anchor',/cognix\.example/);
    await link.click();
    await expect(page.locator('#answerPreview .answer-preview-path')).toHaveText('https://cognix.example/review');
    await page.keyboard.press('Escape');
    await expect(link).toBeFocused();

    const widths = await prose.evaluate(node => {
      const table = node.querySelector('.cx-md-table'), code = node.querySelector('pre');
      return {reply:node.scrollWidth-node.clientWidth, table:table.scrollWidth-table.clientWidth,
        code:code.scrollWidth-code.clientWidth};
    });
    assert.ok(widths.reply<=1,'Markdown overflows the reading column');
    assert.ok(widths.code>0,'Long code lines should scroll inside the code block');
    assert.ok(widths.table>0,'The wide table should scroll inside its own region');

    const elapsed = reply.locator('.task-elapsed');
    await expect(elapsed).toContainText('49');
    const fold = reply.locator('.run-fold');
    await fold.locator('summary').press('Enter');
    await expect(fold).toHaveAttribute('open','');
    await fold.locator('summary').press('Enter');
    await expect(fold).not.toHaveAttribute('open','');

    await page.evaluate(() => {
      navigator.clipboard.writeText = async value => {window.cognixLayoutCopied = value;};
    });
    await prose.getByRole('button',{name:'复制代码',exact:true}).click();
    await expect.poll(() => page.evaluate(() => window.cognixLayoutCopied)).toBe(command);
    await reply.getByRole('button',{name:'复制回复',exact:true}).click();
    await expect.poll(() => page.evaluate(() => window.cognixLayoutCopied)).toBe(answer);
    assert.deepEqual(errors,[]);
    console.log('PASS: nested lists, table and code scrolling, reference, run disclosure, code copy and full Markdown copy.');
  } finally {
    await window?.dispose();
    await app?.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === temp && path.basename(target).startsWith('cognix-reply-layout-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

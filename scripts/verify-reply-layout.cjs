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
const output = path.join(root,'build','qa-reply-layout');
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
    await fs.mkdir(output,{recursive:true});
    await Promise.all([
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:review.id,chats:[review]})),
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

    async function capture(name,width,height,theme,end=false) {
      await window.evaluate((win,size) => {win.setMinimumSize(300,300);win.setContentSize(...size);},[width,height]);
      await page.evaluate(theme => window.cognix.desktop.update({theme}),theme);
      await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      await thread.evaluate(async (node,bottom) => {
        document.activeElement.blur();
        node.scrollTop = bottom ? node.scrollHeight : 0;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      },end);
      await window.evaluate(async (win,filename) => {
        const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty renderer screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
      },path.join(output,(before ? 'before-' : 'after-')+name+'.png'));
    }

    await capture('dark',1360,1000,'dark');
    await capture('light',1360,1000,'light',true);
    await capture('narrow',440,920,'dark');
    await capture('narrow-end',440,920,'dark',true);
    if (before) {
      await expect(prose.locator('ul ul')).toHaveCount(0);
      return;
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

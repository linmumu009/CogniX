'use strict';

const assert = require('node:assert/strict');
const {zip} = require('./office-fixtures.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname, '..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root, 'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');
const baseline = process.argv.includes('--baseline');
const visual = baseline || process.argv.includes('--visual');
const documentWorkspace = process.argv.includes('--document-workspace');
const beforeCards = process.argv.includes('--file-cards-before');
const fileCards = beforeCards || process.argv.includes('--file-cards');
const screenshotDir = process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build',fileCards ? 'qa-artifact-cards' :
  documentWorkspace ? 'visual-v11' : 'visual-v08');

// Runs as a child of the Rust bridge, in the workspace selected in the app.
function codex(log, sample, cardFiles) {
  const fs = require('node:fs'), path = require('node:path');
  if (process.argv.includes('--version')) { console.log('codex 1.0.0'); return; }
  let prompt = '';
  process.stdin.setEncoding('utf8').on('data', text => { prompt += text; }).on('end', () => {
    const version = fs.existsSync(log) ? 2 : 1;
    fs.appendFileSync(log, JSON.stringify({prompt, cwd:process.cwd()}) + '\n');
    const report = 'report-' + version + '.md';
    fs.writeFileSync(report, '# 报告 ' + version + '\n\n实验公式 $a^2+b^2=c^2$');
    const out = process.env.COGNIX_OUTPUT_DIR;
    fs.mkdirSync(out, {recursive:true});
    fs.writeFileSync(path.join(out,'site-' + version + '.html'),
      '<h1>网站预览 ' + version + '</h1><p>结论已经核对。</p><button>站内按钮</button>');
    if (sample && fs.existsSync(path.join(path.dirname(log),'diagram-fixture.png')))
      fs.copyFileSync(path.join(path.dirname(log),'diagram-fixture.png'),path.join(out,'diagram.png'));
    const record = value => console.log(JSON.stringify(value));
    record({type:'thread.started', thread_id:'answer-test-' + version});
    if (cardFiles.length) {
      for (const name of cardFiles) {
        fs.mkdirSync(path.dirname(name),{recursive:true});
        fs.copyFileSync(path.join(path.dirname(log),'fixtures',name),name);
      }
      record({type:'item.completed',item:{type:'file_change',status:'completed',changes:cardFiles.map(path=>({path,kind:'add'}))}});
    }
    // The retry models a shell-written report, discovered by its Markdown
    // link and the directory notification without a structured file change.
    if (version === 1) record({type:'item.completed',item:{type:'file_change',status:'completed',changes:[{path:report,kind:'add'}]}});
    record({type:'item.completed',item:{type:'agent_message',text:'结果版本 ' + version +
      '，依据材料 [1]。参见[网页出处](https://example.org/answer-test) 和[下载报告](' + report + ')。\n\n$$x^2$$' + sample}});
  });
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-answer-test-'));
  const workspace = path.join(profile,'output-workspace');
  const log = path.join(profile,'requests.jsonl');
  const copy = path.join(profile,'copy.md');
  const website = 'https://example.org/answer-test';
  const published = 'https://example.org/published-07/';
  const cardFiles = ['north/results.csv','south/results.csv','交付说明.docx','交付资料.zip'];
  const executable = process.env.COGNIX_REVIEW_EXE;
  const binary = process.platform==='darwin' ?
    'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';
  let app,win;
  const errors = [];
  const button = name => win.getByRole('button',{name,exact:true});
  const preview = selector => win.locator('#answerPreview '+selector);
  const previewTab = title => win.locator('[data-workspace-tab^="preview-"]').filter({hasText:title});
  async function openTool(name) {
    if (await win.locator('#workspaceDialog').isHidden()) await win.locator('#openWorkbench').click();
    await win.locator('#workbenchAdd').click();
    await win.locator('#wbTool-'+name).click();
  }
  const card = name => win.locator('.answer-artifact').filter({hasText:name});
  const sample = [
    '', '', '# 发布评审 · 工作台',
    '先核对内容层次，再验证这份结果的导航。结论引用讨论 [2]。', '',
    '## 本次核对', '- **导航**。可回到引用的位置。', '- **排版**。横向内容保留可读宽度。', '',
    '> 图表只包含这次验收的示例数据。', '', '## 数据对照',
    '| 指标 | 问题描述 | 做法 | 截止 | 当前状态 | 验证路径 | 深色主题 | 缩放 | 备注 |',
    '| --- | --- | --- | --- | ---: | --- | --- | --- | --- |',
    '| 阅读位置 | 缩窄窗口仍能阅读首列 | 左右键滚动 | 本轮 | 通过 | 键盘和鼠标 | 对照 | 130% | 示例 |', '',
    '## 复现片段', '```javascript', 'const checked = ["正文", "来源", "成果"];',
    'console.log(checked.join(" / "));', '```', '',
    '行内验证 $s = vt$。', '![趋势示意图](diagram.png)', '',
    ...Array.from({length:8},(_,i) => `### 复查记录 ${i+1}\n记录首列、链接位置和文件预览。\n`),
  ].join('\n');

  async function nativeWindow(action,value) {
    const handle = await app.browserWindow(win);
    try {
      return await handle.evaluate(action,value);
    } finally {await handle.dispose();}
  }
  async function shot(name) {
    if (!visual && !documentWorkspace && !fileCards) return;
    await fs.mkdir(screenshotDir,{recursive:true});
    await win.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await nativeWindow(async (window,file) => {
      const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty Electron capture');
      await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
    },path.join(screenshotDir,name+'.png'));
  }

  async function scrollAnswer(locator,center = false) {
    await locator.evaluate((node,center) => {
      const thread = document.getElementById('thread');
      const section = node.getBoundingClientRect();
      const viewport = thread.getBoundingClientRect();
      const inset = center ? Math.max(14,(viewport.height-section.height)/2) : 14;
      thread.scrollTop += section.top-viewport.top-inset;
    },center);
  }

  async function launch() {
    app = await _electron.launch({executablePath:executable || process.env.COGNIX_ELECTRON || path.join(root,'build',binary),
      args:[...(executable ? [] : [root]),'--user-data-dir='+profile],timeout:30000,
      env:{...process.env,CODEX_HOME:path.join(profile,'cli-home')}});
    win = await app.firstWindow();
    win.on('pageerror',error => errors.push(error.message));
    if (visual || documentWorkspace || fileCards) await nativeWindow(window => window.setContentSize(1240,820));
    else await win.setViewportSize({width:1240,height:820});
    // Capture only the OS boundary. The renderer, IPC, file store, byte copy and Rust child are real.
    await app.evaluate(({shell,dialog}, {workspace,copy}) => {
      globalThis.recordedAnswerActions = [];
      dialog.showOpenDialog = async () => ({canceled:false,filePaths:[workspace]});
      dialog.showSaveDialog = async (_window,options) => {
        globalThis.recordedAnswerActions.push(['saveAs',options.defaultPath]);
        return {canceled:false,filePath:copy};
      };
      shell.openExternal = async url => { globalThis.recordedAnswerActions.push(['web',url]); };
      shell.openPath = async file => { globalThis.recordedAnswerActions.push(['open',file]); return ''; };
      shell.showItemInFolder = file => { globalThis.recordedAnswerActions.push(['reveal',file]); };
    },{workspace,copy});
    await expect(win.locator('#canvas')).toBeVisible();
  }
  async function checkCards(version) {
    await expect(card('report-'+version+'.md')).toHaveCount(1,{timeout:20000});
    await expect(card('site-'+version+'.html')).toHaveCount(1);
    await expect(win.locator('.answer-artifact')).toHaveCount(visual && !baseline ? 3 : 2);
    await expect(win.locator('.message-content .math-display math')).toHaveCount(1);
  }
  async function checkSnapshot() {
    await win.locator('.answer-citation').first().click();
    await expect(win.locator('#answerPreviewTitle')).toHaveText('材料.txt');
    await expect(win.locator('#answerPreview .attachment-text')).toHaveText('本轮核对的原始材料。');
    await button('关闭预览').click();
  }

  async function prepareCardFiles() {
    const fixture = path.join(profile,'fixtures');
    const csv = {'north/results.csv':'地区,件数\r\n北区,12\r\n','south/results.csv':'地区,件数\r\n南区,8\r\n'};
    for (const [name,text] of Object.entries(csv)) {
      await fs.mkdir(path.dirname(path.join(fixture,name)),{recursive:true});
      await fs.writeFile(path.join(fixture,name),text);
    }
    const word = '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>确认本轮交付说明。</w:t></w:r></w:p></w:body></w:document>';
    await fs.writeFile(path.join(fixture,'交付说明.docx'),zip({'word/document.xml':word}));
    await fs.writeFile(path.join(fixture,'交付资料.zip'),zip(csv));
    await fs.writeFile(path.join(workspace,'notes.txt'),'Title\nSelected line\n');
  }

  async function verifyCards() {
    const pane = win.locator('#answerPreview');
    const find = (name,folder) => card(name).filter({hasText:folder});
    const north = find('results.csv','north'), south = find('results.csv','south');
    const doc = card('交付说明.docx'), archive = card('交付资料.zip');
    const prefix = beforeCards ? 'before' : 'after';
    const returnToMessage = pane.getByRole('button',{name:'返回原消息',exact:true});
    const beforeAfter = label => shot(prefix+'-'+label);
    await expect(win.locator('.answer-artifacts .answer-artifact')).toHaveCount(6,{timeout:30000});
    await nativeWindow(window => window.setContentSize(1450,940));
    await scrollAnswer(win.locator('.answer-artifacts'));
    await beforeAfter('01-file-cards-light');
    await north.press('Enter');
    await expect(pane.locator('.answer-preview-text')).toContainText('北区,12');
    if (!beforeCards) {
      await expect(pane.locator('.delivery-info summary')).toContainText('工具报告写入');
      await expect(pane.locator('.delivery-tab')).toHaveCount(0);
    }
    await expect(win.locator('#canvas')).toHaveAttribute('data-preview-mode','split');
    await beforeAfter('02-csv-split');
    await returnToMessage.press('Enter');
    await expect(north).toBeFocused();
    if (beforeCards) return;

    await expect(north.locator('.artifact-format')).toHaveText('CSV 表格');
    await expect(north.locator('.artifact-evidence')).toHaveText('工具报告写入');
    await expect(card('site-1.html').locator('.artifact-evidence')).toHaveText('本轮输出目录');
    await expect(south.locator('.artifact-card-location')).toHaveText('south');
    await expect(doc.locator('.artifact-format')).toHaveText('DOCX 文件');
    await expect(archive.locator('.artifact-format')).toHaveText('ZIP 压缩包');
    // The existing line link still opens the file viewer at its exact line.
    const notesLink = button('工作说明第 2 行');
    await notesLink.press('Enter');
    await expect(win.locator('.wb-code-line[aria-current=location]')).toHaveAttribute('data-line','2');
    await button('返回原消息').press('Enter');
    await expect(notesLink).toBeFocused();

    await openTool('outputs');
    const outputSouth = win.locator('.wb-output-item').filter({hasText:'south'});
    await expect(outputSouth.locator('.artifact-format')).toHaveText('CSV 表格');
    await outputSouth.press('Enter');
    await expect(pane.locator('.answer-preview-text')).toContainText('南区,8');
    await expect(pane.locator('.artifact-preview-meta .artifact-card-location')).toHaveText('south');
    await button('关闭预览').press('Enter');
    await expect(outputSouth).toBeFocused();
    await beforeAfter('03-workbench-list');
    await win.locator('#openWorkbench').click();

    await doc.press('Enter');
    await expect(pane.locator('[data-content=office]')).toContainText('确认本轮交付说明。');
    await expect(pane.locator('.artifact-format')).toHaveText('DOCX 文件');
    const open = pane.getByRole('button',{name:'打开原件',exact:true});
    await open.press('Enter');
    await expect(open).toBeFocused();
    await expect.poll(() => app.evaluate(() => globalThis.recordedAnswerActions.at(-1)))
      .toEqual(['open',path.join(workspace,'交付说明.docx')]);
    await beforeAfter('04-document-original');
    await returnToMessage.press('Enter');

    await win.evaluate(() => window.cognix.desktop.update({theme:'dark'}));
    await expect(win.locator('html')).toHaveAttribute('data-color-theme','dark');
    await nativeWindow(window => window.setContentSize(760,660));
    await archive.press('Enter');
    await expect(win.locator('#canvas')).toHaveAttribute('data-preview-mode','compact');
    await expect(pane.locator('.artifact-status')).toHaveText('仅原件');
    await expect(pane.locator('.answer-preview-placeholder')).toContainText('可在文件夹中找到原件，或另存副本。');
    await expect(open).toHaveCount(0);
    const reveal = pane.getByRole('button',{name:'在文件夹中显示',exact:true});
    await reveal.press('Enter');
    await expect.poll(() => app.evaluate(() => globalThis.recordedAnswerActions.at(-1)))
      .toEqual(['reveal',path.join(workspace,'交付资料.zip')]);
    await beforeAfter('05-archive-narrow');
    await fs.rename(path.join(workspace,'交付资料.zip'),path.join(workspace,'已移走的资料.zip'));
    await pane.getByRole('button',{name:'刷新',exact:true}).press('Enter');
    await expect(pane.locator('.artifact-status')).toHaveText('原文件缺失');
    await expect(pane.locator('.answer-preview-status')).toContainText('可能已移动或删除');
    await expect(reveal).toHaveCount(0);
    await beforeAfter('06-moved');
    await returnToMessage.press('Enter');
    await expect(archive).toBeFocused();
    await expect(archive.locator('.artifact-status')).toHaveText('原文件缺失');
    await beforeAfter('07-moved-card');
    await fs.writeFile(path.join(workspace,'交付资料.zip'),'different file at the old path');
    await archive.press('Enter');
    await expect(pane.locator('.artifact-status')).toHaveText('无法访问');
    await expect(pane.locator('.answer-preview-status')).toContainText('无法确认原成果');
    await expect(reveal).toHaveCount(0);
    await returnToMessage.press('Enter');
    await expect(archive).toBeFocused();
    assert.deepEqual(errors,[]);
    console.log('PASS: standard cards, same-name CSVs, document, ZIP, file line, source focus, missing/replaced original, native open/reveal boundary.');
  }
  async function verifyVisual() {
    const heading = win.getByRole('heading',{name:'发布评审 · 工作台'});
    const cite = win.locator('.answer-citation').nth(1);
    const image = win.locator('.answer-inline-open img');
    const sent = win.locator('.sent-material').filter({hasText:'发布讨论'});
    await expect(sent).toContainText('请检查文档来源');
    await sent.focus();
    await sent.press('Enter');
    await expect(preview('.attachment-text')).toContainText('发布时要再核对什么');
    await button('返回原消息').press('Enter');
    await expect(sent).toBeFocused();
    await shot('sent-thread');

    await scrollAnswer(heading);
    assert.ok((await win.locator('#workspaceHeader').boundingBox()).y >= 0);
    await cite.hover();
    const hint = win.getByRole('tooltip');
    await expect(hint).toContainText('发布讨论');
    await hint.hover();
    await expect(hint).toBeVisible();
    await cite.focus();
    await expect(cite).toHaveAttribute('aria-describedby','answerSourceHint');
    await shot('light-answer');
    await cite.press('Escape');
    await expect(hint).toHaveCount(0);
    await cite.press('Enter');
    await expect(win.locator('#answerPreviewTitle')).toContainText('发布讨论');
    await expect(button('查看来源聊天')).toBeVisible();
    await button('返回原消息').press('Enter');
    await expect(cite).toBeFocused();

    const code = win.locator('.cx-md-codeblock');
    await code.getByRole('button',{name:'复制代码'}).press('Enter');
    await expect(code.getByRole('status')).toHaveText('已复制');
    const copied = await app.evaluate(({clipboard}) => clipboard.readText());
    assert.equal(copied.replace(/\r\n/g,'\n'),'const checked = ["正文", "来源", "成果"];\nconsole.log(checked.join(" / "));');
    await scrollAnswer(win.locator('.answer-inline-open'),true);
    await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBe(520);
    await shot('inline-image');

    await app.evaluate(({ipcMain}) => {
      const channel='artifact:action';
      const original = ipcMain._invokeHandlers.get(channel);
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel,async (...args) => {
        if (args[2]!=='preview') return original(...args);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel,original);
        await new Promise(resolve => {globalThis.releaseV08Preview = resolve;});
        return original(...args);
      });
    });
    const opener = win.getByRole('button',{name:'预览图片 · 趋势示意图'});
    await scrollAnswer(opener,true);
    const offset = () => opener.evaluate(el => el.getBoundingClientRect().top - document.getElementById('thread').getBoundingClientRect().top);
    await opener.evaluate(el => el.focus({preventScroll:true}));
    const before = await offset();
    await win.keyboard.press('Enter');
    await expect(preview('.answer-preview-body')).toHaveAttribute('aria-busy','true');
    await expect(preview('.answer-preview-placeholder')).toHaveText('正在读取文件…');
    await shot('preview-loading');
    await app.evaluate(() => globalThis.releaseV08Preview());
    await expect(preview('.answer-preview-image')).toBeVisible();
    const fitted = (await preview('.answer-preview-image').boundingBox()).width;
    const zoom = win.getByLabel('预览缩放',{exact:true});
    await zoom.selectOption('150');
    await expect.poll(async () => (await preview('.answer-preview-image').boundingBox()).width).toBeGreaterThan(fitted);
    await zoom.selectOption('100');
    await shot('preview-split');
    await win.evaluate(() => render());
    await button('返回原消息').press('Enter');
    await expect(opener).toBeFocused();
    assert.ok(Math.abs((await offset())-before)<=3,'closing a split preview preserves the image anchor');

    await win.evaluate(() => window.cognix.desktop.update({theme:'dark',fontSize:'extra-large',motion:'reduced'}));
    await expect(win.locator('html')).toHaveAttribute('data-font-size','13.5');
    await expect(win.locator('html')).toHaveAttribute('data-color-theme','dark');
    await expect.poll(() => nativeWindow(window => window.webContents.getZoomFactor())).toBeCloseTo(13.5/10.5,5);
    await nativeWindow(window => window.setContentSize(760,600));
    const table = win.locator('.cx-md-table');
    await table.evaluate(el => {el.scrollLeft = 0;});
    await scrollAnswer(table,true);
    await table.focus();
    await table.press('ArrowRight');
    await expect.poll(() => table.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    const afterKey = await table.evaluate(el => el.scrollLeft);
    await table.hover();
    await win.mouse.wheel(110,0);
    await expect.poll(() => table.evaluate(el => el.scrollLeft)).toBeGreaterThan(afterKey);
    assert.ok(await table.evaluate(el => el.scrollWidth > el.clientWidth &&
      document.getElementById('thread').scrollWidth === document.getElementById('thread').clientWidth));
    await shot('dark-wide-table');

    await scrollAnswer(opener,true);
    await opener.evaluate(el => el.focus({preventScroll:true}));
    const beforeCompact = await offset();
    await win.keyboard.press('Enter');
    await expect(win.locator('#canvas')).toHaveAttribute('data-preview-mode','compact');
    await expect(preview('.answer-preview-image')).toBeVisible();
    await shot('preview-compact');
    await button('返回原消息').press('Enter');
    await expect(opener).toBeFocused();
    const afterCompact = await offset();
    assert.ok(Math.abs(afterCompact-beforeCompact)<=3,
      'closing a compact preview preserves the image anchor: '+beforeCompact+' → '+afterCompact);
    await win.evaluate(() => window.cognix.desktop.update({theme:'light',fontSize:'standard',motion:'system'}));
    await expect.poll(() => nativeWindow(window => window.webContents.getZoomFactor())).toBe(1);
    await nativeWindow(window => window.setContentSize(1240,820));
  }
  try {
    await fs.mkdir(workspace);
    if (fileCards) await prepareCardFiles();
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({theme:'light',language:'zh-CN',tray:false,notifications:false,pet:false,hotkey:'',firstConnectionConfigured:true}));
    if (visual && !baseline) {
      const history = {id:'v08-notes',title:'发布讨论',harness:'codex',scene:'chat',headId:'v08-a',updated:Date.now(),messages:[
        {id:'v08-q',role:'user',text:'发布时要再核对什么？',parentId:null},
        {id:'v08-a',role:'assistant',text:'请检查文档来源、图表数据和关闭预览后的位置。',status:'done',harness:'codex',parentId:'v08-q'},
      ]};
      await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,chats:[history],selected:history.id}));
    }
    const cli = path.join(profile,'harnesses','codex');
    await fs.mkdir(cli,{recursive:true});
    await fs.copyFile(process.execPath,path.join(cli,'..',process.platform==='win32' ? 'node.exe' : 'node'));
    const extraReply = fileCards ? '\n\n[工作说明第 2 行](notes.txt#L2)' : visual ? sample : '';
    await fs.writeFile(path.join(cli,'launch.cjs'),'('+codex.toString()+')(...'+JSON.stringify([log,extraReply,fileCards ? cardFiles : []])+');');
    await launch();
    if (visual && !baseline) {
      await win.locator('#newChat').click();
      const diagram = await win.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 520;canvas.height = 200;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle='#edf3ee';ctx.fillRect(0,0,520,200);
        const heights = [72,105,135,161];
        heights.forEach((h,i) => {ctx.fillStyle=i%2 ? '#315f50' : '#739c89';ctx.fillRect(80+100*i,174-h,62,h);});
        ctx.fillStyle='#51675d';ctx.fillRect(65,173,400,2);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      await fs.writeFile(path.join(profile,'diagram-fixture.png'),Buffer.from(diagram,'base64'));
    }
    await win.locator('#pickFolder').click();
    await expect(win.locator('#folderName')).toHaveText(path.basename(workspace));
    await win.locator('#fileInput').setInputFiles({name:'材料.txt',mimeType:'text/plain',buffer:Buffer.from('本轮核对的原始材料。')});
    await expect(win.locator('#attachments')).toContainText('材料.txt');
    if (visual && !baseline) {
      await win.locator('#prompt').fill('@发布讨论');
      await expect(win.locator('#mentions').getByRole('option').first()).toContainText('发布讨论');
      await win.locator('#prompt').press('Enter');
      await expect(win.locator('#handoffPreview')).toContainText('发布时要再核对什么');
      await win.locator('#modalBody .dialog-btn.primary').click();
      await expect(win.locator('#attachments')).toContainText('发布讨论');
    }
    await win.locator('#prompt').fill('请基于附件生成报告和网页。');
    await button('发送消息').click();
    if (fileCards) {await verifyCards();return;}
    await checkCards(1);
    if (baseline) {
      await scrollAnswer(win.getByRole('heading',{name:'发布评审 · 工作台'}));
      await shot('before-answer');
      return;
    }
    if (visual) await verifyVisual();
    await checkSnapshot();

    if (await win.locator('#workspaceDialog').isHidden()) await win.locator('#openWorkbench').click();
    await win.locator('#wbTabSummary').click();
    const material=win.locator('.wb-summary-sources .answer-source').filter({hasText:'材料.txt'});
    await expect(win.locator('.wb-summary .message-review-path').first()).toBeVisible();
    await shot('summary');
    await win.locator('#workbenchAdd').click();
    await expect(win.locator('#wbTool-files')).toBeVisible();
    await shot('tools');
    await win.keyboard.press('Escape');
    await material.click();
    await expect(preview('.attachment-text')).toHaveText('本轮核对的原始材料。');
    await button('关闭预览').click();
    await expect(material).toBeFocused();
    await win.locator('.wb-summary-files button').filter({hasText:'report-1.md'}).click();
    await expect(preview('.answer-preview-body h2')).toHaveText('报告 1');
    await shot('markdown');
    await button('返回原消息').click();
    await expect(win.locator('#messages .assistant').last()).toBeFocused();

    await button('网页出处').click();
    await expect(win.locator('#answerPreview .answer-preview-path')).toHaveText(website);
    await shot('web-source');
    assert.deepEqual(await app.evaluate(() => globalThis.recordedAnswerActions),[]);
    await button('打开网页').click();
    await expect(win.locator('#answerPreview')).toBeVisible();
    await button('返回原消息').press('Enter');
    await expect(button('网页出处')).toBeFocused();
    await button('下载报告').click();
    await expect(preview('.answer-preview-body h2')).toHaveText('报告 1');
    await expect(preview('.answer-preview-body .math-inline math')).toHaveCount(1);
    const thread = await win.locator('#thread').boundingBox(), pane = await win.locator('#answerPreview').boundingBox();
    assert.ok(thread.width > 200 && pane.width > 200 && thread.x + thread.width <= pane.x + 1);
    const filename = path.join(workspace,'report-1.md');
    await expect(preview('.answer-preview-path')).toHaveText(filename);
    if (!baseline) {
      const reportTab=previewTab('report-1.md');
      await expect(reportTab).toHaveAttribute('aria-selected','true');
      await button('查看源码').click();
      await expect(preview('.answer-preview-text')).toContainText('# 报告 1');
      await button('返回预览').click();
      await expect(preview('.answer-preview-body h2')).toHaveText('报告 1');
      await win.getByLabel('预览缩放',{exact:true}).selectOption('125');
      await button('网页出处').click();
      await expect(win.locator('#answerPreviewTitle')).toHaveText('网页出处');
      await expect(reportTab).toHaveAttribute('aria-selected','false');
      await button('下载报告').click();
      await expect(reportTab).toHaveCount(1);
      await expect(reportTab).toHaveAttribute('aria-selected','true');
      await expect(win.getByLabel('预览缩放',{exact:true})).toHaveValue('125');
      await win.getByLabel('预览缩放',{exact:true}).selectOption('100');
      await openTool('files');
      await expect(win.locator('#answerPreview')).toBeHidden();
      await reportTab.click();
      await expect(preview('.answer-preview-body h2')).toHaveText('报告 1');
      await button('返回原消息').click();
      await expect(win.locator('#workspaceDialog')).toBeHidden();
      await expect(button('下载报告')).toBeFocused();
      await openTool('outputs');
      await win.locator('.wb-output-item').filter({hasText:'report-1.md'}).click();
      await expect(preview('.answer-preview-body h2')).toHaveText('报告 1');
      await button('关闭预览').click();
      const output=win.locator('.wb-output-item').filter({hasText:'report-1.md'});
      await expect(output).toBeFocused();
      await output.press('Enter');
      await button('返回原消息').press('Enter');
      await expect(win.locator('#messages .assistant').last()).toBeFocused();
      await button('下载报告').click();
      await expect(preview('.answer-preview-body h2')).toHaveText('报告 1');
    }
    await preview('.artifact-comments summary').click();
    await win.getByLabel('评论内容').fill('请复核公式符号。');
    await button('添加评论').click();
    await expect(preview('.artifact-comments li')).toContainText('请复核公式符号。');
    if (documentWorkspace) {
      await shot('artifact-split-comments');
      const zoom = win.getByLabel('预览缩放',{exact:true});
      await zoom.selectOption('150');
      await expect.poll(() => preview('.answer-preview-sheet > .cx-md').evaluate(el => getComputedStyle(el).zoom)).toBe('1.5');
      await button('展开为全宽').press('Enter');
      await expect(win.locator('#canvas')).toHaveAttribute('data-preview-mode','full');
      await expect(win.locator('#thread')).not.toBeVisible();
      await shot('artifact-full-zoom');
      await button('还原分屏').press('Enter');
      await expect(win.locator('#canvas')).toHaveAttribute('data-preview-mode','split');
      await expect(zoom).toHaveValue('150');
    }
    await preview('.artifact-comments summary').click();
    await button('打开原件').click();
    await button('在文件夹中显示').click();
    await button('另存为…').click();
    await expect(preview('.answer-preview-status')).toHaveText('已另存副本。');
    assert.deepEqual(await fs.readFile(copy),await fs.readFile(filename));
    assert.deepEqual(await app.evaluate(() => globalThis.recordedAnswerActions),[
      ['web',website],['open',filename],['reveal',filename],['saveAs','report-1.md']]);
    await button('在 Space 中编辑副本').click();
    await win.getByLabel('项目名称',{exact:true}).fill('文稿');
    await button('创建项目').click();
    const draft = win.getByLabel('页面正文',{exact:true});
    const reportText = await fs.readFile(filename,'utf8');
    await expect(draft).toHaveValue(reportText);
    await draft.fill('仅编辑副本。');
    await button('保存页面').click();
    await expect(win.locator('.project-pane')).toContainText('report-1.md');
    await button('关闭项目与 Space').click();
    assert.equal(await fs.readFile(filename,'utf8'),reportText);
    if (documentWorkspace) {
      const editCopy = button('在 Space 中编辑副本');
      await editCopy.click();
      await expect(draft).toHaveValue(reportText);
      await draft.fill('这段只用于检查撤销。');
      await button('返回成果预览').press('Enter');
      await expect(win.locator('.document-discard')).toBeVisible();
      await button('继续编辑').press('Enter');
      await button('撤销编辑').press('Enter');
      await expect(draft).toHaveValue(reportText);
      await button('返回成果预览').press('Enter');
      await expect(editCopy).toBeFocused();
      await win.keyboard.press('Escape');
      await expect(previewTab('report-1.md')).toHaveCount(0);
      await expect(win.locator('[data-workspace-tab][aria-selected=true]')).toBeFocused();
    }
    await win.evaluate(async () => { await window.cognix.projectsChange({type:'create',name:'站点'}); });
    await card('site-1.html').click();
    await expect(win.getByLabel('网页静态预览')).toContainText('网站预览 1');
    await expect(win.getByLabel('网页静态预览').locator('button')).toHaveCount(0);
    const html = await preview('.answer-preview-path').textContent();
    await button('发布网站…').click();
    await expect(win.locator('#modal')).toContainText(path.dirname(html));
    await expect(win.locator('#modal')).toContainText('只包含公开文件');
    await button('定位源文件').click();
    await button('打开 Netlify Drop').click();
    await expect(win.locator('#modal')).toContainText('本机尚未登记');
    assert.deepEqual((await app.evaluate(() => globalThis.recordedAnswerActions)).slice(-2),
      [['reveal',html],['web','https://app.netlify.com/drop']]);
    await win.getByLabel('托管服务提供的发布网址').fill('file:///local/test.html');
    await button('保存网址').click();
    await expect(win.locator('#modal')).toContainText('请输入完整的 HTTP 或 HTTPS');
    await win.getByLabel('托管服务提供的发布网址').fill(published);
    await button('保存网址').click();
    await expect(win.locator('#modal')).toContainText('已在本机保存网址');
    await win.locator('#closeModal').click();
    await button('在 Space 中编辑副本').click();
    await win.getByLabel('保存到项目',{exact:true}).selectOption({label:'站点'});
    await expect(draft).toHaveValue(/结论已经核对/);
    await button('保存页面').click();
    await expect(win.locator('.project-pane')).toContainText('site-1.html');
    const pages = await win.evaluate(async () => (await window.cognix.projectsList()).projects.map(p => p.pages));
    assert.equal(pages[0][0].text,'仅编辑副本。');
    assert.doesNotMatch(pages[1][0].text,/<h1>|站内按钮/);
    await button('关闭项目与 Space').click();
    await button('关闭预览').click();

    await button('重试回复').click();
    await button('重试').click();
    await checkCards(2);
    await card('report-2.md').click();
    await expect(preview('.answer-preview-body h2')).toHaveText('报告 2');
    await preview('.artifact-comments summary').click();
    await expect(preview('.artifact-comments')).toContainText('暂无评论。');
    await button('上一版本').click();
    await checkCards(1);
    await expect(win.locator('#answerPreview')).toHaveCount(0);
    await app.close(); app = null;
    await launch();
    await checkCards(1);
    await checkSnapshot();
    await fs.rename(html,html+'.moved');
    await card('site-1.html').click();
    await expect(preview('.answer-preview-status')).toContainText('可能已移动或删除');
    await button('发布网站…').click();
    await expect(button('定位源文件')).toBeDisabled();
    await expect(win.getByLabel('托管服务提供的发布网址')).toHaveValue(published);
    await button('打开登记的网址').click();
    assert.deepEqual(await app.evaluate(() => globalThis.recordedAnswerActions),[['web',published]]);
    await win.locator('#closeModal').click();
    await card('report-1.md').click();
    await expect(preview('.answer-preview-body h2')).toHaveText('报告 1');
    await fs.rename(filename,path.join(workspace,'moved.md'));
    await button('刷新').click();
    await expect(preview('.answer-preview-status')).toContainText('可能已移动或删除');
    await expect(preview('.answer-preview-placeholder[data-state=error]')).toContainText('无法预览文件');
    await shot('preview-error');
    await expect(preview('.answer-preview-actions button')).toHaveCount(0);
    await preview('.artifact-comments summary').click();
    await expect(preview('.artifact-comments li')).toContainText('请复核公式符号。');
    await button('删除评论').click();
    await button('确认删除').click();
    await expect(preview('.artifact-comments li')).toHaveCount(0);
    await button('下一版本').click();
    await checkCards(2);
    await card('site-2.html').click();
    await button('发布网站…').click();
    await expect(win.getByLabel('托管服务提供的发布网址')).toHaveValue('');
    await expect(button('打开登记的网址')).toHaveCount(0);
    const calls = (await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(calls.length,2);
    for (const call of calls) {
      assert.equal(call.cwd,workspace);
      assert.match(call.prompt,/本轮核对的原始材料/);
      assert.match(call.prompt,/本轮来源编号/);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: cited attachment and URL, two real CLI outputs per reply version, side-by-side Markdown/math and static HTML, manual hosting handoff and persisted per-artifact site URL, open/reveal/save-as, byte-for-byte copy, restart and moved file.');
  } finally {
    if (app) await app.close().catch(() => {});
    const resolved = await fs.realpath(profile);
    if (path.dirname(resolved) === temp && path.basename(resolved).startsWith('cognix-answer-test-')) {
      await fs.rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });

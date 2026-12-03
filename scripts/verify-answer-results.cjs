'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname, '..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root, 'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

// Runs as a child of the Rust bridge, in the workspace selected in the app.
function codex(log) {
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
    const record = value => console.log(JSON.stringify(value));
    record({type:'thread.started', thread_id:'answer-test-' + version});
    // The retry models a shell-written report, discovered by its Markdown
    // link and the directory notification without a structured file change.
    if (version === 1) record({type:'item.completed',item:{type:'file_change',status:'completed',changes:[{path:report,kind:'add'}]}});
    record({type:'item.completed',item:{type:'agent_message',text:'结果版本 ' + version +
      '，依据材料 [1]。参见[网页出处](https://example.org/answer-test) 和[下载报告](' + report + ')。\n\n$$x^2$$'}});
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
  const executable = process.env.COGNIX_REVIEW_EXE;
  let app,win;
  const errors = [];
  const button = name => win.getByRole('button',{name,exact:true});
  const card = name => win.locator('.answer-artifact').filter({hasText:name});

  async function launch() {
    app = await _electron.launch({executablePath:executable || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(executable ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    win = await app.firstWindow();
    win.on('pageerror',error => errors.push(error.message));
    await win.setViewportSize({width:1240,height:820});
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
    await expect(win.locator('.answer-artifact')).toHaveCount(2);
    await expect(win.locator('.message-content .math-display math')).toHaveCount(1);
  }
  async function checkSnapshot() {
    await win.locator('.answer-citation').click();
    await expect(win.locator('#modalTitle')).toHaveText('材料.txt');
    await expect(win.locator('.attachment-text')).toHaveText('本轮核对的原始材料。');
    await button('关闭预览').click();
  }
  try {
    await fs.mkdir(workspace);
    const cli = path.join(profile,'harnesses','codex');
    await fs.mkdir(cli,{recursive:true});
    await fs.copyFile(process.execPath,path.join(cli,'..','node.exe'));
    await fs.writeFile(path.join(cli,'launch.cjs'),'('+codex.toString()+')('+JSON.stringify(log)+');');
    await launch();
    await win.locator('#pickFolder').click();
    await expect(win.locator('#folderName')).toHaveText(path.basename(workspace));
    await win.locator('#fileInput').setInputFiles({name:'材料.txt',mimeType:'text/plain',buffer:Buffer.from('本轮核对的原始材料。')});
    await expect(win.locator('#attachments')).toContainText('材料.txt');
    await win.locator('#prompt').fill('请基于附件生成报告和网页。');
    await button('发送消息').click();
    await checkCards(1);
    await checkSnapshot();

    await button('网页出处').click();
    await expect(win.locator('#modal')).toContainText(website);
    assert.deepEqual(await app.evaluate(() => globalThis.recordedAnswerActions),[]);
    await button('打开网页').click();
    await expect(win.locator('#modal')).toHaveJSProperty('open',false);
    await button('下载报告').click();
    await expect(win.locator('.answer-preview-body h2')).toHaveText('报告 1');
    await expect(win.locator('.answer-preview-body .math-inline math')).toHaveCount(1);
    const thread = await win.locator('#thread').boundingBox(), pane = await win.locator('#answerPreview').boundingBox();
    assert.ok(thread.width > 200 && pane.width > 200 && thread.x + thread.width <= pane.x + 1);
    const filename = path.join(workspace,'report-1.md');
    await expect(win.locator('.answer-preview-path')).toHaveText(filename);
    await win.locator('.artifact-comments summary').click();
    await win.getByLabel('评论内容').fill('请复核公式符号。');
    await button('添加评论').click();
    await expect(win.locator('.artifact-comments li')).toContainText('请复核公式符号。');
    await win.locator('.artifact-comments summary').click();
    await button('用默认应用打开').click();
    await button('在文件夹中显示').click();
    await button('另存为…').click();
    await expect(win.locator('.answer-preview-status')).toHaveText('已另存副本。');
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
    await win.evaluate(async () => { await window.cognix.projectsChange({type:'create',name:'站点'}); });
    await card('site-1.html').click();
    await expect(win.getByLabel('网页静态预览')).toContainText('网站预览 1');
    await expect(win.getByLabel('网页静态预览').locator('button')).toHaveCount(0);
    const html = await win.locator('.answer-preview-path').textContent();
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
    await expect(win.locator('.answer-preview-body h2')).toHaveText('报告 2');
    await win.locator('.artifact-comments summary').click();
    await expect(win.locator('.artifact-comments')).toContainText('暂无评论。');
    await button('上一版本').click();
    await checkCards(1);
    await expect(win.locator('#answerPreview')).toHaveCount(0);
    await app.close(); app = null;
    await launch();
    await checkCards(1);
    await checkSnapshot();
    await fs.rename(html,html+'.moved');
    await card('site-1.html').click();
    await expect(win.locator('.answer-preview-status')).toContainText('可能已移动或删除');
    await button('发布网站…').click();
    await expect(button('定位源文件')).toBeDisabled();
    await expect(win.getByLabel('托管服务提供的发布网址')).toHaveValue(published);
    await button('打开登记的网址').click();
    assert.deepEqual(await app.evaluate(() => globalThis.recordedAnswerActions),[['web',published]]);
    await win.locator('#closeModal').click();
    await card('report-1.md').click();
    await expect(win.locator('.answer-preview-body h2')).toHaveText('报告 1');
    await fs.rename(filename,path.join(workspace,'moved.md'));
    await button('刷新').click();
    await expect(win.locator('.answer-preview-status')).toContainText('可能已移动或删除');
    await expect(win.locator('.answer-preview-actions button')).toHaveCount(0);
    await win.locator('.artifact-comments summary').click();
    await expect(win.locator('.artifact-comments li')).toContainText('请复核公式符号。');
    await button('删除评论').click();
    await button('确认删除').click();
    await expect(win.locator('.artifact-comments li')).toHaveCount(0);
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

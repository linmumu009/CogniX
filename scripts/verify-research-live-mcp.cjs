'use strict';
const {openAdvancedModelPicker} = require('./model-picker-fixture.cjs');

// The model endpoint is deterministic and local. Only the public MCP index
// supplies search results and document text. No personal login is required.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {bridgePaths,launchTurn} = require('../desktop/bridge.cjs');
const {providerEnvironment} = require('../desktop/provider-runtime.cjs');
const {researchProvider} = require('./research-provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const exe = process.env.COGNIX_REVIEW_EXE;
const query = 'Codex configuration web search mode cached live disabled settings';
const question = '在 OpenAI 官方文档中搜索 Codex 网页检索配置，打开一条匹配的文档，将实际读到的章节标题和来源链接列入报告。';
const hosts = new Set(['developers.openai.com','platform.openai.com','learn.chatgpt.com']);

function officialUrl(value) {
  try {const u = new URL(value);return u.protocol === 'https:' && hosts.has(u.hostname) && !u.username && !u.password;}
  catch {return false;}
}

function outputText(body) {
  const output = body.input.filter(item => item.type === 'function_call_output').at(-1)?.output;
  if (Array.isArray(output)) return output.map(item => item.text || '').join('\n');
  if (typeof output !== 'string') throw new Error('Codex did not return the MCP result to the model.');
  try {
    const blocks = JSON.parse(output);
    if (Array.isArray(blocks)) return blocks.map(item => item.text || '').join('\n');
  } catch { /* MCP result may already be plain Markdown. */ }
  return output;
}

async function prepare(profile,provider,gateway) {
  const packaged = Boolean(exe);
  const paths = bridgePaths(root,packaged,packaged ? path.join(path.dirname(exe),'resources') : '',profile);
  const env = providerEnvironment(paths,'codex',gateway.model,provider);
  await fs.writeFile(path.join(env.CODEX_HOME,'config.toml'),[
    'mcp_oauth_credentials_store="file"',
    '[mcp_servers.openaiDeveloperDocs]',
    'url="https://developers.openai.com/mcp"',
    'startup_timeout_sec=25','tool_timeout_sec=45',
  ].join('\n'));
  const report = {};
  const tool = (body,name) => {
    const fn = body.tools.find(item => item.name?.startsWith('mcp__') && item.name.endsWith('__'+name));
    if (!fn) throw new Error('Public OpenAI Docs MCP tool unavailable: '+name);
    return fn.name;
  };
  gateway.enqueue(body => ({type:'tool',name:tool(body,'search_openai_docs'),args:{query,limit:3}}),
    body => {
      const result = JSON.parse(outputText(body));
      const hit = result.hits?.find(hit => officialUrl(hit.url) && /config-basic/.test(hit.url)) ||
        result.hits?.find(hit => officialUrl(hit.url));
      if (!hit) throw new Error('The public index did not return a valid official document.');
      report.url = hit.url;
      return {type:'tool',name:tool(body,'fetch_openai_doc'),args:{url:hit.url}};
    },body => {
      const markdown = outputText(body);
      if (markdown.length < 100 || /failed to fetch|tool call error/i.test(markdown.slice(0,100))) throw new Error('The public MCP document could not be read.');
      const heading = markdown.match(/^#{1,6}\s+(.+)$/m)?.[1];
      if (!heading) throw new Error('No document heading received from the public MCP.');
      report.heading = heading.replace(/[#\[\]]/g,'').trim().slice(0,100);
      return {type:'answer',text:'通过 OpenAI 开发文档检索并读到的章节为「'+report.heading+'」。[文档来源]('+report.url+')'};
    });
  return {paths,report};
}

async function verify() {
  const base = await fs.realpath(os.tmpdir()),profile = await fs.mkdtemp(path.join(base,'cognix-mcp-research-'));
  const gateway = await researchProvider();
  const provider = {id:'docs-fixture',name:'MCP 研究验收',revision:'test',protocol:'openai-responses',
    model:gateway.model,baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,models:[{id:gateway.model}]};
  let app;
  try {
    if (process.argv.includes('--bridge')) {
      const {paths,report} = await prepare(profile,provider,gateway), events = [];
      const proc = launchTurn({...paths,interactiveCodex:true},{runId:'mcp-research',harness:'codex',model:gateway.model,
        prompt:question,researchMode:'live'},profile,event => events.push(event),provider);
      const timeout = setTimeout(() => proc.stop().catch(() => {}),115000);
      try {await proc.closed;} finally {clearTimeout(timeout);}
      assert.deepEqual(gateway.errors,[]);
      assert.equal(events.at(-1)?.type,'done',JSON.stringify(events.filter(e => ['error','request'].includes(e.type))));
      assert.ok(events.some(e => e.type === 'research' && e.via === 'mcp' && e.status === 'done' &&
        e.queries.includes(query) && e.sources?.includes(report.url)));
      assert.ok(events.some(e => e.type === 'research' && e.action === 'open' && e.status === 'done' && e.url === report.url));
      assert.ok(events.some(e => e.type === 'delta' && e.text.includes(report.heading)));
      console.log('PASS: official Codex searched the public OpenAI Docs MCP and fetched '+report.url);
      return;
    }
    const loader = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
    const {_electron} = loader('playwright'),{expect} = loader('playwright/test');
    const start = async () => {
      app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
        args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:35000});
      const page = await app.firstWindow();
      await expect(page.locator('html')).toHaveAttribute('data-window-kind','main',{timeout:20000});
      return page;
    };
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',notifications:false}));
    let page = await start();
    const info = await page.evaluate(data => window.cognix.providers.save(data),provider);
    const {report} = await prepare(profile,{...provider,revision:info.revision},gateway);
    await app.close();app=null;
    page = await start();
    await openAdvancedModelPicker(page);
    await page.getByLabel('模型连接',{exact:true}).selectOption(provider.id);
    await page.getByRole('button',{name:'应用',exact:true}).click();
    await page.locator('#researchOptions').click();await page.selectOption('#researchMode','report');await page.click('#applyResearch');
    await page.fill('#prompt',question);await page.click('#send');
    await expect.poll(async () => {
      if (gateway.errors.length) throw new Error(gateway.errors[0]);
      const reply = await page.evaluate(async () => {
        const data = await window.cognix.loadState();
        return data.chats.find(chat => chat.id === data.selected)?.messages.at(-1);
      });
      if (reply?.status === 'error') throw new Error('Research run failed: '+reply.note);
      return reply?.status;
    },{timeout:115000}).toBe('done');
    await page.locator('.research-record').last().click();
    const panel = page.locator('#researchReport');
    await expect(panel).toContainText(query);await expect(panel).toContainText(report.heading);
    await expect(panel).toContainText('search_openai_docs');await expect(panel).toContainText('fetch_openai_doc');
    await panel.locator('.research-report-sources li button').first().click();
    await page.locator('#openLiveSource').click();
    await expect.poll(() => app.evaluate(async ({webContents},value) => {
      const target = new URL(value);
      for (const wc of webContents.getAllWebContents()) {
        const url = wc.getURL();
        if (!url) continue;
        const actual = new URL(url);
        if (actual.origin !== target.origin || actual.pathname !== target.pathname) continue;
        const present = await wc.executeJavaScript("document.body?.innerText?.length > 150 && !!document.querySelector('h1,h2') && !document.querySelector('#main-frame-error')").catch(() => false);
        if (present) return true;
      }
      return false;
    },report.url),{timeout:45000}).toBe(true);
    console.log('PASS: Electron research report recorded real public MCP query, search hits and fetched source. Opened '+report.url+' in Chromium.');
  } finally {
    if (app) await app.close().catch(() => {});
    await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target) === base && path.basename(target).startsWith('cognix-mcp-research-')) {
      await fs.rm(target,{recursive:true,force:true,maxRetries:6,retryDelay:180});
    }
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

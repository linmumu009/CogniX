'use strict';

const {spawnSync} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const exe = process.env.COGNIX_REVIEW_EXE;
const resources = exe ? path.join(path.dirname(exe),'resources') : path.join(root,'build');
const publicPage = 'https://www.rfc-editor.org/rfc/rfc2606.html';
const allowedHosts = ['www.rfc-editor.org','rfc-editor.org','www.iana.org','iana.org','datatracker.ietf.org'];
const wait = ms => new Promise(resolve => setTimeout(resolve,ms));

async function loginStatus() {
  const cli = path.join(resources,'harnesses','codex','node_modules','@openai','codex','bin','codex.js');
  try {await fs.access(cli);} catch {return 'missing';}
  const binary = path.resolve(path.dirname(cli),'..','node_modules','@openai','codex-win32-x64','vendor','x86_64-pc-windows-msvc','codex','codex.exe');
  let command = process.execPath, args = [cli,'login','status'];
  try {await fs.access(binary);command=binary;args=['login','status'];} catch { /* Use the official launcher. */ }
  // The official CLI inspects its own login. Do not display its output, which
  // can include an account identifier or a fragment of an API key.
  const probe = spawnSync(command,args,{
    cwd:os.tmpdir(),windowsHide:true,timeout:15000,encoding:'utf8',maxBuffer:32768,
  });
  if (probe.status === 0) return 'ready';
  return /not logged in|not signed in/i.test(probe.stderr+' '+probe.stdout) ? 'signed-out' : 'unavailable';
}

async function live(mode) {
  if (mode !== '--page-only') {
    const status = await loginStatus();
    if (status !== 'ready') {
      console.log(status === 'signed-out' ? 'SKIP: bundled Codex is not signed in; no model request was made.' :
        'SKIP: bundled Codex login status could not be verified; no model request was made.');
      return 2;
    }
    if (mode !== '--live') {
      console.log('READY: Codex reports an existing login. Run with --live to send one public research question.');return 0;
    }
  }
  const loader = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
  const {_electron} = loader('playwright');
  const base = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(base,'cognix-live-research-'));
  let app,stage = 'launch';
  // Verify document text on an official host, including after a redirect.
  // A failed load may still retain its requested URL in Electron.
  async function waitForPublicPage() {
    const until = Date.now()+45000;
    do {
      const found = await app.evaluate(async ({webContents},hosts) => {
        for (const wc of webContents.getAllWebContents()) {
          let url;
          try {url = new URL(wc.getURL());} catch {continue;}
          if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || wc.isLoadingMainFrame()) continue;
          try {
            if (await wc.executeJavaScript(
              "['.test','.example','.invalid','.localhost'].every(domain => document.body?.innerText?.toLowerCase().includes(domain))")) return true;
          } catch { /* Navigation may have replaced the document. */ }
        }
        return false;
      },allowedHosts);
      if (found) return true;
      await wait(400);
    } while (Date.now()<until);
    return false;
  }
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:false,notifications:false,pet:false}));
    app = await _electron.launch({executablePath:exe || path.join(root,'build','electron-45.6.0','electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
    const win = await app.firstWindow();
    await win.locator('#openWorkbench').waitFor();
    if (mode === '--page-only') {
      stage = 'open public page';
      await win.waitForFunction(() => document.documentElement.dataset.windowKind === 'main');
      await require('./sidebar-actions-fixture.cjs').openBrowser(win);
      for (let i=0;i<80;i++) {
        if (await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().some(w => w.isVisible() && w.webContents.getURL().endsWith('/browser-shell.html')))) break;
        await wait(120);
      }
      await app.evaluate(async ({BrowserWindow},url) => {
        const shell = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/browser-shell.html'));
        if (!shell) throw new Error('Missing browser window.');
        await shell.webContents.executeJavaScript(`document.getElementById('address').value=${JSON.stringify(url)};document.getElementById('addressForm').requestSubmit()`);
      },publicPage);
      if (!await waitForPublicPage()) throw new Error();
      console.log('PASS: the built-in Chromium browser loaded the public RFC 2606 document and displayed all four reserved TLDs. No model request was made.');
      return 0;
    }
    stage = 'configure research';
    await win.locator('#pickFiles').click();await win.locator('#researchOptions').click();
    await win.locator('#researchMode').selectOption('report');
    await win.locator('#applyResearch').click();
    await win.locator('#prompt').fill('Use live web search to verify the four reserved top-level DNS names listed in RFC 2606 section 2. Compare the RFC with IANA’s register. Give all four names and cite official RFC Editor and IANA page URLs as Markdown links. Use only web search for this public factual question.');
    await win.locator('#send').click();
    stage = 'await upstream reply';
    const readReply = () => win.evaluate(async () => {
      const data = await window.cognix.loadState();
      const m = data?.chats?.find(c => c.id === data.selected)?.messages.at(-1);
      if (!m?.research) return null;
      return {status:m.status,completeSearch:m.research.actions.some(a => a.action === 'search' && a.status === 'done'),
        correct:['.test','.example','.invalid','.localhost'].every(d => m.text.toLowerCase().includes(d)),
        accessDenied:/401|403|429|quota|authenticat|rate limit|unauthori[sz]ed|permission denied|insufficient|额度|认证|未授权/i.test(m.note || '')};
    });
    let reply;
    const until = Date.now()+180000;
    do {await wait(500);reply = await readReply();} while ((!reply || reply.status === 'pending') && Date.now()<until);
    if (reply?.status === 'error') {
      console.log(reply.accessDenied ? 'BLOCKED: the upstream rejected account access, quota or authorization for this request.' :
        'BLOCKED: the configured harness or upstream returned an error before research completed.');
      return 3;
    }
    if (reply?.status !== 'done' || !reply.completeSearch || !reply.correct) {
      console.log('UNVERIFIED: an observed completed search and an answer containing the four requested names are required.');
      return 3;
    }
    stage = 'open cited report source';
    await win.locator('.research-record').last().click();
    const sources = win.locator('#researchReport .research-report-sources li');
    for (let i=0; i<await sources.count(); i++) {
      const row = sources.nth(i);
      const parts = (await row.innerText()).split(/\r?\n/);
      if (!parts.some(s => {try {const u=new URL(s);return u.protocol==='https:' && allowedHosts.includes(u.hostname);} catch {return false;}})) continue;
      await row.locator('button').click();
      await win.locator('#openLiveSource').click();
      if (await waitForPublicPage()) {
        console.log('PASS: signed-in official Codex completed live search, returned the four RFC 2606 names, and a cited official document opened in the built-in browser.');
        return 0;
      }
      await win.locator('.research-record').last().click();
    }
    console.log('UNVERIFIED: research returned a reply, but an official report source could not be verified in Chromium.');
    return 3;
  } catch {
    console.log('UNVERIFIED: '+stage+' did not complete.');
    return 3;
  } finally {
    if (app) await app.close().catch(() => {});
    const target = await fs.realpath(profile);
    if (path.dirname(target)===base && path.basename(target).startsWith('cognix-live-research-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:250});
  }
}

const mode = process.argv[2] || '--status';
if (['--status','--live','--page-only'].includes(mode)) {
  live(mode).then(code => {process.exitCode=code;}).catch(() => {console.log('UNVERIFIED: research verification could not finish.');process.exitCode=3;});
} else {console.log('Usage: node scripts/verify-research-live.cjs [--status|--live|--page-only]');process.exitCode=1;}

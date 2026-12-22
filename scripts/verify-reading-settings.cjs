'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const output = path.join(root,'build','qa-reading');
const binary = process.platform === 'darwin' ?
  'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-reading-'));
  let app, page;
  const errors = [];
  const pref = key => page.locator('#pref-'+key);
  const links = () => page.locator('#messages .message-content .answer-link');
  const dark = 'rgb(51, 156, 255)', light = 'rgb(1, 105, 204)';
  async function start() {
    app = await _electron.launch({executablePath:process.env.COGNIX_ELECTRON || path.join(root,'build',binary),
      args:[root,'--user-data-dir='+profile,'--force-device-scale-factor=1'],env:{...process.env,CODEX_HOME:path.join(profile,'cli')}});
    page = await app.firstWindow();
    page.on('pageerror',e=>errors.push(e.message));
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
    await expect(page.locator('#startup')).toBeHidden({timeout:35000});
    await expect(links()).toHaveCount(2);
  }
  async function capture(name) {
    if (!process.env.COGNIX_READING_SHOTS) return;
    await fs.mkdir(output,{recursive:true});
    await page.screenshot({path:path.join(output,name+'.png')});
  }
  async function color(value) {
    for (const link of await links().all()) await expect(link).toHaveCSS('color',value);
  }
  async function spacing(ratio,letters) {
    for (const selector of ['.user-text','.message-content p']) {
      const prose = page.locator('#messages '+selector).first();
      await expect(prose).toHaveCSS('letter-spacing',letters);
      await expect.poll(()=>prose.evaluate(node=>{
        const style=getComputedStyle(node);
        return parseFloat(style.lineHeight)/parseFloat(style.fontSize);
      })).toBeCloseTo(ratio,2);
    }
    await expect(page.locator('#messages pre code')).toHaveCSS('letter-spacing','normal');
  }
  async function enter(key,text) {
    await pref(key).fill(text);
    await pref(key).press('Enter');
  }
  async function reset(key) {
    await pref(key).locator('xpath=ancestor::div[contains(@class,"reading-setting")]').locator('.reading-reset').click();
  }
  try {
    const answer = ['## 项目进展','已整理本周的项目资料，并把讨论结果和待办事项汇总到同一份文档里。下一步可以对照清单，确认每项任务的负责人和完成时间。',
      '[查看项目说明](README.md)　·　[GitHub 开发分支](https://github.com/linmumu009/CogniX/tree/codex/branch-display)',
      '```text\nREADME.md\n```'].join('\n\n');
    const chat = {id:'sample',title:'整理项目资料',harness:'codex',draft:'',headId:'reply',updated:Date.now(),messages:[
      {id:'question',parentId:null,role:'user',text:'帮我整理一下这周的项目资料。'},
      {id:'reply',parentId:'question',role:'assistant',harness:'codex',status:'done',text:answer},
    ]};
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:chat.id,chats:[chat]}));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
      language:'zh-CN',theme:'light',contrast:'standard',motion:'reduced',hotkey:'',notifications:false,tray:false,pet:false}));
    await start();
    await page.evaluate(async()=>{
      for (const name of ['项目资料','CogniX']) await api.projectsChange({type:'create',name});
      state.projectCatalog=await api.projectsList();
      selected().projectId=state.projectCatalog.projects.find(p=>p.name==='CogniX').id;
      render();
      await save(true);
    });
    const projects = page.locator('.history-project .history-disclosure-label');
    await expect(projects).toHaveCount(2);
    await expect(page.locator('.history-project-current')).toHaveCount(1);
    for (const item of await projects.all()) await expect(item).toHaveCSS('font-weight','400');
    await color(light);
    await spacing(1.5,'normal');
    await capture('light');
    const settings = page.locator('#desktopSettings');
    await settings.click();
    await expect(pref('linkColorLight')).toHaveValue('#0169CC');
    await expect(pref('linkColorDark')).toHaveValue('#339CFF');
    await capture('appearance');
    await pref('theme').selectOption('dark');
    await color(dark);
    await page.keyboard.press('Escape');
    await capture('dark');
    await settings.click();
    await enter('linkColorLight','AB1234');
    await expect(pref('linkColorLight-picker')).toHaveValue('#ab1234');
    await color(dark);
    await pref('linkColorDark-picker').evaluate(node=>{
      node.value='#99ccdd';node.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await color('rgb(153, 204, 221)');
    await enter('linkColorDark','invalid');
    await expect(pref('linkColorDark')).toHaveValue('#99CCDD');
    await pref('contrast').selectOption('high');
    await expect(page.locator('.reading-contrast-note')).toBeVisible();
    await expect(links().first()).not.toHaveCSS('color','rgb(153, 204, 221)');
    await pref('contrast').selectOption('standard');
    await color('rgb(153, 204, 221)');
    await page.locator('#preference-category-input').click();
    await capture('typography');
    await pref('letterSpacing').fill('2');
    await expect(page.locator('.preference-font-sample-text')).toHaveCSS('letter-spacing','2px');
    await pref('letterSpacing').press('Escape');
    await expect(pref('letterSpacing')).toHaveValue('0');
    await expect(page.locator('.preference-font-sample-text')).toHaveCSS('letter-spacing','normal');
    await enter('letterSpacing','0.8');
    await enter('lineHeight','1.85');
    await spacing(1.85,'0.8px');
    await expect(page.locator('.preference-font-sample-text')).toHaveCSS('letter-spacing','0.8px');
    await app.close(); app=null;
    await start();
    await spacing(1.85,'0.8px');
    await color('rgb(153, 204, 221)');
    await settingsAfterRestart();
    assert.deepEqual(errors,[]);
    console.log('PASS: light and dark links, project weights, custom spacing, search, persistence, reset and system theme.');
  } finally {
    await app?.close();
    if (path.dirname(profile)===temp && path.basename(profile).startsWith('cognix-reading-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
  }

  async function settingsAfterRestart() {
    await page.locator('#desktopSettings').click();
    await pref('theme').selectOption('light');
    await color('rgb(171, 18, 52)');
    await reset('linkColorLight');
    await color(light);
    await reset('linkColorDark');
    await expect(pref('linkColorDark')).toHaveValue('#339CFF');
    await pref('theme').selectOption('system');
    await page.emulateMedia({colorScheme:'dark'});
    await color(dark);
    await page.emulateMedia({colorScheme:'light'});
    await color(light);
    await page.locator('#settingsSearch').fill('行间距');
    await page.locator('#settings-search-results').getByRole('button',{name:/正文行间距/}).click();
    await expect(pref('lineHeight')).toBeFocused();
    await reset('lineHeight');
    await reset('letterSpacing');
    await spacing(1.5,'normal');
    await pref('language').selectOption('en');
    await expect(page.getByLabel('Chat line spacing',{exact:true})).toHaveValue('1.5');
    await page.locator('#preference-category-appearance').click();
    await expect(page.getByLabel('Link color · Light',{exact:true})).toHaveValue('#0169CC');
    const win = await app.browserWindow(page);
    await win.evaluate(window=>{window.setMinimumSize(320,300);window.setContentSize(420,680);});
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(420);
    for (const category of ['appearance','input']) {
      await page.locator('#preference-category-'+category).click();
      const rows=page.locator('.reading-setting:visible');
      await expect(rows).toHaveCount(2);
      assert.ok(await rows.evaluateAll(items=>items.every(item=>item.scrollWidth<=item.clientWidth+1)));
    }
    await win.dispose();
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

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
  async function projectHover(theme) {
    await expect(page.locator('.history-project .history-chevron')).toHaveCount(0);
    await expect(page.locator('.history-group > .history-section-heading .history-chevron')).toHaveCount(3);
    for (const heading of await page.locator('.history-project > .history-section-heading').all()) {
      const name = heading.locator('.history-disclosure');
      await name.hover();
      await expect(name).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      await expect(heading.locator('.project-history-new')).toHaveCSS('opacity','1');
      await expect(heading.locator('.project-history-menu')).toHaveCSS('opacity','1');
    }
    await capture(theme+'-project-hover');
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
    await projectHover('light');
    const settings = page.locator('#desktopSettings');
    await settings.click();
    await expect(pref('linkColorLight')).toHaveValue('#0169CC');
    await expect(pref('linkColorDark')).toHaveValue('#339CFF');
    await capture('appearance');
    await checkAppearance();
    await pref('theme').selectOption('dark');
    await color(dark);
    await page.keyboard.press('Escape');
    await capture('dark');
    await projectHover('dark');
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

  async function checkAppearance() {
    const root=page.locator('html');
    const prose=page.locator('#messages .message-content p').first();
    const code=page.locator('#messages pre code');
    const choose=async mode=>{
      const sample=page.locator('.theme-thumbnail[data-mode='+mode+']');
      await sample.click();
      await expect(sample).toHaveAttribute('aria-pressed','true');
      await expect(root).toHaveAttribute('data-color-theme',mode);
    };
    await pref('palette').selectOption('ocean');
    await expect(pref('background')).toHaveValue('#F6FAFF');
    await expect(page.locator('#canvas')).toHaveCSS('background-color','rgb(246, 250, 255)');
    await color('rgb(0, 93, 184)');
    await enter('accent','#543210');
    await expect(pref('palette')).toHaveValue('custom');
    await expect(root).toHaveCSS('--action-bg','#543210');
    await enter('foreground','#F6FAFF');
    await expect(page.locator('.appearance-warning')).toBeVisible();
    await expect(page.locator('#canvas')).toHaveCSS('background-color','rgb(255, 255, 255)');
    await pref('palette').selectOption('ocean');
    await expect(page.locator('.appearance-warning')).toBeHidden();
    await choose('dark');
    await expect(pref('palette')).toHaveValue('cognix');
    await color(dark);
    await pref('separateTypography').check();
    await expect(page.locator('.preference-typography .appearance-heading')).toContainText('深色模式');
    await enter('bodySize','19');
    await enter('codeSize','12');
    await expect(prose).toHaveCSS('font-size','19px');
    await expect(code).toHaveCSS('font-size','12px');
    await pref('bodyPreset').selectOption('serif');
    await expect(prose).toHaveCSS('font-family',/Georgia/);
    await pref('bodyStyle').selectOption('italic');
    await expect(prose).toHaveCSS('font-style','italic');
    await expect(code).toHaveCSS('font-style','normal');
    await pref('codeStyle').selectOption('medium');
    await expect(code).toHaveCSS('font-weight','500');
    await pref('fontStyle').selectOption('italic');
    await expect(pref('fontStyle')).toHaveCSS('font-style','italic');
    await pref('codePreset').selectOption('custom');
    await expect(pref('codeFamily')).toBeVisible();
    await expect(pref('codeFamily')).toBeEnabled({timeout:20000});
    assert.ok(await pref('codeFamily').locator('option').count()>5);
    const installed=await pref('codeFamily').locator('option').allTextContents();
    const local=installed.includes('Arial') ? 'Arial' : installed.slice(1).find(name=>/^[\w ]+$/.test(name));
    assert.ok(local);
    await pref('codeFamily').selectOption(local);
    await expect.poll(()=>code.evaluate(e=>getComputedStyle(e).fontFamily)).toContain(local);
    await pref('fontSize').selectOption('12');
    await expect(root).toHaveAttribute('data-font-size','12');
    await expect.poll(()=>prose.evaluate(e=>parseFloat(getComputedStyle(e).fontSize)*12/10.5)).toBeCloseTo(19,2);
    await choose('light');
    await expect(pref('bodySize')).toHaveValue('16');
    await expect(pref('fontSize')).toHaveValue('10.5');
    await expect(prose).toHaveCSS('font-style','normal');
    await expect(code).toHaveCSS('font-weight','400');
    await expect(pref('fontStyle')).toHaveCSS('font-style','normal');
    await expect(pref('palette')).toHaveValue('ocean');
    await expect(prose).toHaveCSS('font-size','16px');
    const width=selector=>page.locator(selector).evaluate(node=>node.getBoundingClientRect().width);
    const before=await width('#messages');
    await pref('fullWidth').check();
    await expect(root).toHaveAttribute('data-full-width','true');
    assert.ok(await width('#messages')>=before);
    assert.ok(Math.abs(await width('#messages')-await width('.compose-area'))<1);
    await pref('contrastLevel').focus();
    await pref('contrastLevel').press('ArrowRight');
    await expect(root).toHaveAttribute('data-tuned-contrast','true');
    await expect(pref('contrastLevel')).toHaveValue('46');
    await pref('translucentSidebar').check();
    await expect(page.locator('#sidebar')).toHaveCSS('backdrop-filter','blur(20px)');
    await page.locator('.theme-transfer summary').click();
    await page.evaluate(()=>{navigator.clipboard.writeText=async value=>{window.themeClipboard=value}});
    await pref('exportTheme').click();
    const json=page.locator('.theme-transfer textarea');
    assert.equal(await page.evaluate(()=>window.themeClipboard),await json.inputValue());
    const saved=JSON.parse(await json.inputValue());
    assert.equal(saved.values.bodySizeDark,19);
    assert.equal(saved.values.smartPunctuation,undefined);
    const destination=path.join(profile,'saved.theme.json');
    await app.evaluate(({dialog},filePath)=>{
      dialog.showSaveDialog=async()=>({canceled:false,filePath});
    },destination);
    await pref('saveTheme').click();
    await expect(page.locator('.settings-feedback')).toHaveText('主题已导出。');
    assert.deepEqual(JSON.parse(await fs.readFile(destination,'utf8')),saved);
    await json.fill('');
    await page.locator('.theme-transfer input[type=file]').setInputFiles(destination);
    await expect(json).toHaveValue(JSON.stringify(saved,null,2));
    await json.fill(JSON.stringify({...saved,values:{...saved.values,hotkey:'Ctrl+Y'}}));
    await pref('importTheme').click();
    await expect(page.locator('.settings-feedback')).toHaveAttribute('data-state','error');
    await page.locator('.theme-transfer .context-link').click();
    await expect(pref('fullWidth')).not.toBeChecked();
    await expect(pref('palette')).toHaveValue('cognix');
    await json.fill(JSON.stringify(saved));
    await pref('importTheme').click();
    await expect(pref('palette')).toHaveValue('ocean');
    await choose('dark');
    await expect(pref('bodySize')).toHaveValue('19');
    await expect(pref('codeFamily')).toHaveValue(local);
    await page.locator('.theme-transfer .context-link').click();
    await expect(pref('fontSize')).toHaveValue('10.5');
    await pref('palette').selectOption('ocean');
    await expect(pref('background')).toHaveValue('#111D2C');
    await page.locator('.preference-content').evaluate(el=>{el.scrollTop=0});
    await capture('custom-dark');
    await pref('palette').selectOption('cognix');
    await expect(pref('background')).toHaveValue('#191919');
    await choose('light');
    await expect(pref('palette')).toHaveValue('cognix');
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
      if(category==='appearance'){
        await expect(page.locator('.theme-thumbnails')).toBeHidden();
        await expect(pref('theme')).toBeVisible();
        await capture('narrow');
      }
      const rows=page.locator('.reading-setting:visible');
      await expect(rows).toHaveCount(category==='input'?4:9);
      assert.ok(await page.locator('.preference-content').evaluate(item=>item.scrollWidth<=item.clientWidth+1));
      assert.ok(await rows.evaluateAll(items=>items.every(item=>item.scrollWidth<=item.clientWidth+1)));
    }
    await win.dispose();
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

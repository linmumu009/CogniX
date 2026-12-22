'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const load = require('node:module').createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const binary = process.platform === 'darwin' ?
  'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';

async function run() {
  const temp=await fs.realpath(os.tmpdir());
  const profile=await fs.mkdtemp(path.join(temp,'cognix-display-'));
  const errors=[];
  let app;
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      firstConnectionConfigured:true,language:'zh-CN',theme:'light',motion:'reduced',hotkey:'',notifications:false,tray:false,pet:false}));
    app=await _electron.launch({executablePath:process.env.COGNIX_ELECTRON || path.join(root,'build',binary),
      args:[root,'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:path.join(profile,'cli')}});
    const page=await app.firstWindow();
    page.on('pageerror',e=>errors.push(e.message));
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
    await expect(page.locator('#startup')).toBeHidden({timeout:35000});
    const prompt=page.locator('#prompt');
    const options=['smartPunctuation','spellCheck','diffSigns','streamerMode'];
    async function toggle(enabled) {
      await page.locator('#desktopSettings').click();
      for(const key of options) {
        const field=page.locator('#pref-'+key);
        await field.click();
        await expect.poll(()=>page.evaluate(k=>document.documentElement.dataset[k],key)).toBe(String(enabled));
      }
      await page.keyboard.press('Escape');
    }
    await toggle(true);
    await expect(prompt).toHaveJSProperty('spellcheck',true);
    await expect(page.locator('#temporaryPrompt')).toHaveJSProperty('spellcheck',true);
    await prompt.fill('进度');
    await prompt.pressSequentially('...');
    await expect(prompt).toHaveValue('进度……');
    await prompt.fill('git status -- ');
    await expect(prompt).toHaveValue('git status -- ');
    await prompt.fill('sample@example.org');
    await expect(prompt).toHaveCSS('-webkit-text-security','disc');
    const fixture=await page.evaluateHandle(()=>{
      const demo=document.createElement('div');
      demo.className='git-line added';
      const code=document.createElement('code');
      code.textContent='sample@example.org';
      code.title=code.textContent;
      demo.append(code);
      document.body.append(demo);
      return code;
    });
    const observed=()=>fixture.evaluate(el=>({
      text:el.textContent,sign:getComputedStyle(el,'::before').content,
      masked:Array.from(CSS.highlights.get('cx-private') || []).some(range=>el.contains(range.startContainer))
    }));
    await expect.poll(observed).toMatchObject({text:'sample@example.org',masked:true,sign:'"+"'});
    assert.equal(await fixture.evaluate(el=>el.title),'');
    await fixture.evaluate(el=>{el.firstChild.data='192.0.2.17'});
    await expect.poll(observed).toMatchObject({text:'192.0.2.17',masked:true});
    await toggle(false);
    await expect.poll(observed).toMatchObject({text:'192.0.2.17',masked:false,sign:'none'});
    assert.equal(await fixture.evaluate(el=>el.title),'sample@example.org');
    await expect(prompt).toHaveValue('sample@example.org');
    await expect(prompt).toHaveJSProperty('spellcheck',false);
    assert.deepEqual(errors,[]);
    console.log('PASS: display masks, live updates, punctuation, spelling and diff signs.');
  } finally {
    await app?.close();
    if (path.dirname(profile)===temp && path.basename(profile).startsWith('cognix-display-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1});

'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {createRequire}=require('node:module');
const {startProviderFixture}=require('./provider-fixture.cjs');

const root=path.resolve(__dirname,'..');
const load=createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=load('playwright');
const {expect}=load('playwright/test');
const baseline=process.argv.includes('--baseline');
const output=path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build/input-refinement-0.28/03'));
const exe=process.env.COGNIX_REVIEW_EXE ? path.resolve(process.env.COGNIX_REVIEW_EXE) :
  baseline ? path.join(root,'dist/CogniX-0.27.0-win-x64/CogniX.exe') : '';
const prefix=baseline ? 'before' : 'after';
const wait={timeout:45000};

async function verify() {
  await fs.mkdir(output,{recursive:true});
  const profile=await fs.mkdtemp(path.join(output,'reasoning-profile-'));
  const work=path.join(profile,'workspace'), codex=path.join(profile,'codex');
  const gateway=await startProviderFixture();
  const unknown=await startProviderFixture('openai-responses',undefined,undefined,undefined,{id:'unknown-6-9000'});
  let app,win,page;
  const errors=[];
  const loc=id=>page.locator('#'+id);
  const modal=()=>loc('modal');
  const effort=()=>modal().getByRole('combobox',{name:/思考强度|推理强度|Reasoning effort/});
  const apply=()=>modal().getByRole('button',{name:/^应用$|^Apply$/});
  const model=()=>modal().getByRole('combobox',{name:/连接中的模型|Connection model/});
  const source=()=>modal().getByRole('combobox').first();
  async function open() {
    app=await _electron.launch({
      executablePath:exe || process.env.COGNIX_TEST_ELECTRON_EXE || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--headless','--force-device-scale-factor=1','--user-data-dir='+profile],
      env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codex,NO_PROXY:'127.0.0.1,localhost,::1',
        HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'},
      timeout:45000,
    });
    page=await app.firstWindow();win=await app.browserWindow(page);
    page.on('pageerror',error=>errors.push(error.message));
    await expect(loc('startup')).toBeHidden(wait);
    await expect(loc('send')).toBeVisible(wait);
  }
  async function close() {await win?.dispose();win=null;await app?.close();app=null;}
  async function resize(width,height) {
    await win.evaluate((window,size)=>{window.setMinimumSize(300,300);window.setContentSize(...size);},[width,height]);
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(width);
  }
  async function shot(name) {
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await win.evaluate(async (window,file)=>{
      const frame=await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      assertImage(frame);
      await process.getBuiltinModule('node:fs/promises').writeFile(file,frame.toPNG());
      function assertImage(value) {if (value.isEmpty()) throw new Error('Empty Electron capture');}
    },path.join(output,prefix+'-'+name+'.png'));
  }
  async function picker() {await loc('pickModel').press('Enter');await expect(modal()).toBeVisible();}
  async function send(prompt) {
    const count=gateway.requests.length;
    await loc('prompt').fill(prompt);
    await loc('send').click();
    await expect.poll(()=>gateway.requests.length,wait).toBeGreaterThan(count);
    await expect(loc('composer')).toHaveAttribute('data-running','false',wait);
    const payload=gateway.requests.slice(count).filter(body=>JSON.stringify(body.input).includes(prompt)).at(-1);
    assert.ok(payload,prompt);
    return payload.reasoning?.effort ?? null;
  }
  try {
    await Promise.all([work,codex].map(dir=>fs.mkdir(dir)));
    await fs.writeFile(path.join(codex,'models_cache.json'),JSON.stringify({models:[
      {slug:'gpt-6.2-sol',supported_reasoning_levels:[{effort:'low'},{effort:'high'}]},
    ]}));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      firstConnectionConfigured:true,theme:'light',language:'zh-CN',motion:'reduced',hotkey:'',tray:false,notifications:false,pet:false,
    }));
    await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([work]));
    await open();
    const save=draft=>page.evaluate(draft=>window.cognix.providers.save(draft),draft);
    const connection=await save({id:'reasoning-a',name:'思考强度验收',baseUrl:gateway.baseUrl,
      protocol:'openai-responses',apiKey:gateway.apiKey,models:[
        {id:gateway.model,name:'对话模型 · 已声明思考强度',reasoningLevels:['low','high','max'],contextWindow:32000},
        {id:'unknown-7-9000',name:'未声明能力的模型'},
      ]});
    await save({id:'reasoning-b',name:'Independent gateway',baseUrl:unknown.baseUrl,
      protocol:'openai-responses',apiKey:unknown.apiKey,models:[{id:gateway.model,name:'Same ID · Different provider'}]});
    await close();
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'review-reasoning',chats:[{
      id:'review-reasoning',title:'思考强度验收',scene:'chat',harness:'codex',model:gateway.model,
      providerId:connection.id,providerRevision:connection.revision,cwd:work,updated:Date.now(),messages:[],draft:'',
    }]}));
    await open();
    await resize(1240,820);
    await picker();
    await expect(effort()).toHaveValue('',wait);
    await shot('wide-zh');
    if (!baseline) {
      const modelBox=await modal().getByRole('combobox',{name:'连接中的模型'}).boundingBox();
      const effortBox=await effort().boundingBox();
      assert.ok(effortBox.y>=modelBox.y+modelBox.height && effortBox.y-modelBox.y-modelBox.height<60);
      await expect(effort().locator('option')).toHaveText(['沿用智能体默认值','低','高']);
      await effort().selectOption('high');
      await modal().getByRole('combobox',{name:'连接中的模型'}).selectOption('unknown-7-9000');
      await expect(effort()).toBeHidden();
      await shot('unsupported-zh');
      await modal().getByRole('combobox',{name:'连接中的模型'}).selectOption(gateway.model);
      await expect(effort()).toHaveValue('');
      await effort().selectOption('high');
      await source().selectOption('reasoning-b');
      await expect(effort()).toBeHidden();
      await source().selectOption('reasoning-a');
      await expect(effort()).toHaveValue('');
      await source().selectOption('');
      await modal().getByRole('button',{name:'gpt-6.2-sol'}).click();
      await expect(loc('modelInput')).toHaveValue('gpt-6.2-sol');
      await expect(effort().locator('option')).toHaveText(['沿用智能体默认值','低','高']);
      await loc('modelInput').fill('unknown-6-9000');
      await expect(effort()).toBeHidden();
      await shot('native-unknown-zh');
    }
    await page.keyboard.press('Escape');
    await expect(modal()).toBeHidden();
    await expect(loc('pickModel')).toBeFocused();
    await page.evaluate(()=>window.cognix.desktop.update({language:'en',theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    await resize(385,610);
    await picker();
    await shot('narrow-en');
    if (!baseline) {
      assert.ok(await modal().evaluate(node=>{
        const rect=node.getBoundingClientRect();
        return rect.left>=0 && rect.right<=innerWidth+1 && rect.top>=0 && rect.bottom<=innerHeight+1;
      }));
      await expect(effort().locator('option')).toHaveText(['Harness default','Low','High']);
      await source().focus();
      await page.keyboard.press('Tab');
      await expect(model()).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(effort()).toBeFocused();
      await page.keyboard.press('End');
      await expect(effort()).toHaveValue('high');
      await shot('narrow-focused-en');
      await page.keyboard.press('Escape');
      const first=await send('Effort verifier first turn. Reply OK.');
      await picker();
      await effort().selectOption('high');
      await apply().press('Enter');
      await expect(modal()).toBeHidden();
      const explicit=await send('Effort verifier continuation. Reply OK.');
      assert.equal(explicit,'high');
      await close();
      await open();
      await picker();
      await expect(effort()).toHaveValue('high',wait);
      await page.keyboard.press('Escape');
      const previous=gateway.requests.length;
      await page.getByRole('button',{name:'Retry reply',exact:true}).last().press('Enter');
      await expect(modal()).toBeVisible();
      await modal().getByRole('button',{name:/^重试$|^Retry$/}).press('Enter');
      await expect.poll(()=>gateway.requests.length,wait).toBeGreaterThan(previous);
      await expect(loc('composer')).toHaveAttribute('data-running','false',wait);
      const retry=gateway.requests.at(-1).reasoning?.effort;
      assert.equal(retry,'high');
      await picker();
      await effort().selectOption('');
      await apply().press('Enter');
      const reset=await send('Effort verifier reset. Reply OK.');
      assert.equal(reset,first);
      const loaded=await page.evaluate(()=>window.cognix.loadState());
      const chat=loaded.chats.find(c=>c.id==='review-reasoning');
      assert.equal(chat.reasoningEffort,'');
      assert.deepEqual(chat.messages.filter(m=>m.role==='assistant').map(m=>m.reasoningEffort || ''),['','high','high','']);
      await picker();
      await effort().selectOption('low');
      await modal().getByRole('checkbox',{name:'Use for new Codex chats'}).check();
      await apply().press('Enter');
      await resize(1240,820);
      if (!await loc('newChat').isVisible()) await loc('toggleSidebar').click();
      await loc('newChat').click();
      await picker();
      await expect(effort()).toHaveValue('low');
      await page.keyboard.press('Escape');
      await loc('pickHarness').press('Enter');
      await modal().getByRole('button',{name:/Gemini CLI/}).press('Enter');
      await picker();
      await expect(effort()).toBeHidden();
      await page.keyboard.press('Escape');
      assert.deepEqual(errors,[]);
      await fs.writeFile(path.join(output,'electron-wire.json'),JSON.stringify({first,explicit,retry,reset},null,2)+'\n');
    }
  } finally {
    await close();
    await Promise.all([gateway.close(),unknown.close()]);
    await fs.rm(profile,{recursive:true,force:true,maxRetries:4});
  }
  console.log(prefix+' Electron reasoning verification passed');
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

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
const compactPicker=process.argv.includes('--compact-picker');
const previousPicker=process.argv.includes('--previous-picker');
const codexLibrary=process.env.COGNIX_REVIEW_CODEX_LIBRARY;
const output=path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build/desktop-fixes-0.29/04'));
const exe=process.env.COGNIX_REVIEW_EXE ? path.resolve(process.env.COGNIX_REVIEW_EXE) :
  baseline ? path.join(root,'dist/CogniX-0.28.0-win-x64/CogniX.exe') : '';
const prefix=baseline ? 'before' : 'after';
const wait={timeout:45000};

async function verify() {
  await fs.mkdir(output,{recursive:true});
  const profile=await fs.mkdtemp(path.join(output,'reasoning-profile-'));
  const work=path.join(profile,'workspace'), codex=path.join(profile,'codex');
  const gateway=compactPicker
    ? await startProviderFixture('openai-responses','v1',undefined,undefined,{
      name:'Atlas',effort:{supported_levels:['low','medium','high'],default_level:'medium'},context_window:32000})
    : await startProviderFixture();
  const unknown=await startProviderFixture('openai-responses',undefined,undefined,undefined,{id:'unknown-6-9000'});
  const emptyAccount='chatgpt:00000000-0000-4000-8000-000000000004';
  let app,win,page;
  const errors=[];
  const loc=id=>page.locator('#'+id);
  const modal=()=>loc('modal');
  const effort=(picker=modal())=>picker.getByRole('combobox',{name:/思考强度|推理强度|Reasoning effort/});
  const effortStatus=(picker=modal())=>picker.locator('.model-effort-status');
  const apply=()=>modal().getByRole('button',{name:/^应用$|^Apply$/});
  const model=()=>modal().getByRole('combobox',{name:/连接中的模型|Connection model/});
  const source=()=>modal().getByRole('combobox').first();
  async function open() {
    app=await _electron.launch({
      executablePath:exe || process.env.COGNIX_TEST_ELECTRON_EXE || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],
      env:{...process.env,HOME:profile,USERPROFILE:profile,CODEX_HOME:codex,NO_PROXY:'127.0.0.1,localhost,::1',
        OPENAI_API_KEY:gateway.apiKey,OPENAI_BASE_URL:gateway.baseUrl,
        HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'},
      timeout:45000,
    });
    page=await app.firstWindow();win=await app.browserWindow(page);
    assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile);
    page.on('pageerror',error=>errors.push(error.message));
    try {await expect(loc('startup')).toBeHidden(wait);}
    catch (error) {console.error(await loc('startup').innerText(),errors);throw error;}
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
  async function openPicker() {await loc('pickModel').press('Enter');await expect(modal()).toBeVisible();}
  async function picker() {
    await openPicker();
    if (!baseline) await require('./model-picker-fixture.cjs').enterAdvancedModelSettings(page);
  }
  async function firstScreen(dialog,modelField,row) {
    await expect(row).toBeVisible(wait);
    const visible=await dialog.evaluate(node=>{
      const frame=node.getBoundingClientRect(), effort=node.querySelector('.model-effort-field').getBoundingClientRect();
      return effort.top>=Math.max(frame.top,0) && effort.bottom<=Math.min(frame.bottom,innerHeight) && node.scrollTop===0;
    });
    assert.equal(visible,true,'Effort row is clipped on opening');
    const [model,field]=await Promise.all([modelField.boundingBox(),row.boundingBox()]);
    assert.ok(field.y>=model.y && field.y-model.y-model.height<35,'Effort must be adjacent to the current model');
  }
  async function tempOpen() {
    if (!await loc('newTemporaryChat').isVisible()) await loc('toggleSidebar').click();
    await loc('newTemporaryChat').click();
    await expect(loc('temporaryModel')).not.toHaveValue('',wait);
    return loc('temporaryDialog');
  }
  async function send(prompt) {
    const count=gateway.requests.length;
    await loc('prompt').fill(prompt);
    await loc('send').click();
    try {await expect.poll(()=>gateway.requests.length,wait).toBeGreaterThan(count);}
    catch (error) {
      const state=await page.locator('#messages .assistant').last().locator('.message-state').textContent({timeout:2000}).catch(()=>null);
      const notice=await loc('notice').textContent();
      throw new Error(`${prompt} ${state || notice || 'No reply received'} ${JSON.stringify(gateway.routes.slice(-4))}`,{cause:error});
    }
    await expect(loc('composer')).toHaveAttribute('data-running','false',wait);
    const payload=gateway.requests.slice(count).filter(body=>JSON.stringify(body.input).includes(prompt)).at(-1);
    assert.ok(payload,prompt);
    return {model:payload.model,effort:payload.reasoning?.effort ?? null};
  }
  try {
    await Promise.all([work,codex].map(dir=>fs.mkdir(dir)));
    if (codexLibrary) {
      await fs.mkdir(path.join(profile,'harnesses'));
      await fs.symlink(path.resolve(codexLibrary,'codex'),path.join(profile,'harnesses','codex'),'junction');
    }
    await fs.writeFile(path.join(codex,'auth.json'),JSON.stringify({auth_mode:'apikey',OPENAI_API_KEY:gateway.apiKey}));
    await fs.writeFile(path.join(codex,'models_cache.json'),JSON.stringify({models:[
      {slug:'gpt-6.2-sol',supported_reasoning_levels:[{effort:'low'},{effort:'high'}]},
    ]}));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      firstConnectionConfigured:true,theme:'light',language:'zh-CN',motion:'reduced',hotkey:'',tray:false,notifications:false,pet:false,
    }));
    await fs.writeFile(path.join(profile,'approved-folders.json'),JSON.stringify([work]));
    await open();
    const save=draft=>page.evaluate(draft=>window.cognix.providers.save(draft),draft);
    if (compactPicker) await save({id:'aliyun',name:'aliyun',baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',
      protocol:'openai-responses',models:['qwen4-max','glm-5.4','deepseek-v4.1-flash-1017','stepfun/step-5','kimi/kimi-k3.1-pro'].map(id=>({id}))});
    const primary={id:'reasoning-a',name:compactPicker ? '开发网关' : '思考强度验收',
      baseUrl:gateway.baseUrl,protocol:'openai-responses',apiKey:gateway.apiKey};
    const [firstModel]=compactPicker
      ? await page.evaluate(draft=>window.cognix.providers.discover(draft),primary)
      : [{id:gateway.model,name:'对话模型 · 已声明思考强度',reasoningLevels:['low','high','max'],contextWindow:32000}];
    if (compactPicker) assert.equal(firstModel.defaultReasoningEffort,'medium');
    const connection=await save({...primary,models:[
        firstModel,
        {id:'unknown-7-9000',name:'未声明能力的模型'},
        {id:'no-reasoning-fixture',name:'不支持思考强度',reasoningLevels:[]},
      ]});
    if (compactPicker) await save({...primary,id:'reasoning-none',name:'无档位网关',models:[{id:gateway.model}]});
    await save({id:'reasoning-b',name:compactPicker ? '实验网关' : 'Independent gateway',baseUrl:unknown.baseUrl,
      protocol:'openai-responses',apiKey:unknown.apiKey,models:[{id:gateway.model,name:compactPicker ? 'Atlas' : 'Same ID · Different provider',
        ...(compactPicker && {reasoningLevels:['minimal','low','medium','high']})},
        ...(compactPicker ? [{id:'atlas-long',name:'Atlas Long',reasoningLevels:['minimal','low','medium','high','xhigh']}] : [])]});
    await close();
    await fs.writeFile(path.join(profile,'chatgpt-accounts.json'),JSON.stringify({hostId:'fixture',accounts:[{
      id:emptyAccount,models:[],revision:'empty-catalog',secret:'placeholder-never-used-for-inference',
    }]}));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:'review-reasoning',chats:[{
      id:'review-reasoning',title:'思考强度验收',scene:'chat',harness:'codex',model:gateway.model,
      providerId:connection.id,providerRevision:connection.revision,cwd:work,updated:Date.now(),messages:[],draft:'',
    }]}));
    await open();
    await resize(1240,820);
    if (previousPicker) {
      await openPicker();
      await expect(effort()).toBeVisible(wait);
      await shot('previous-picker');
      return;
    }
    if (compactPicker) {
      const cli=await page.evaluate(async () => (await window.cognix.listHarnesses()).find(item=>item.id==='codex').version);
      const wire=await require('./verify-chat-model-picker.cjs')({page,openPicker,shot,resize,send,model:gateway.model,expect,cli});
      await fs.writeFile(path.join(output,'compact-wire.json'),JSON.stringify({cli,...wire},null,2)+'\n');
      assert.deepEqual(errors,[]);
      return;
    }
    await picker();
    await expect(effort()).toHaveValue('',wait);
    await shot('wide-zh');
    if (!baseline) {
      await firstScreen(modal(),model(),effort());
      await expect(effort().locator('option')).toHaveText(['自动 · 高','低','高']);
      await effort().selectOption('high');
      await modal().getByRole('combobox',{name:'连接中的模型'}).selectOption('unknown-7-9000');
      await expect(effort()).toBeHidden();
      await expect(effortStatus()).toHaveText('模型未声明可用档位',wait);
      await firstScreen(modal(),model(),effortStatus());
      await shot('undeclared-zh');
      await model().selectOption('no-reasoning-fixture');
      await expect(effortStatus()).toHaveText('当前模型没有可调档位');
      await shot('unsupported-zh');
      await modal().getByRole('combobox',{name:'连接中的模型'}).selectOption(gateway.model);
      await expect(effort()).toHaveValue('');
      await effort().selectOption('high');
      await source().selectOption('reasoning-b');
      await expect(effort()).toBeHidden();
      await expect(effortStatus()).toHaveText('模型未声明可用档位');
      await source().selectOption(emptyAccount);
      await expect(effortStatus()).toHaveText('连接未加载模型目录');
      await shot('catalog-missing-zh');
      await source().selectOption('reasoning-a');
      await expect(effort()).toHaveValue('');
      await source().selectOption('');
      await expect(loc('modelInput')).toHaveAttribute('placeholder',/沿用 CLI 默认模型 · [\w.-]+/,wait);
      await expect(effort().locator('option').first()).toHaveText(/自动 · /);
      await firstScreen(modal(),loc('modelInput'),effort());
      await shot('native-default-zh');
      await modal().getByRole('button',{name:'gpt-6.2-sol'}).click();
      await expect(loc('modelInput')).toHaveValue('gpt-6.2-sol');
      await expect(effort().locator('option')).toHaveText(['自动 · 高','低','高']);
      await loc('modelInput').fill('unknown-6-9000');
      await expect(effort()).toBeHidden();
      await expect(effortStatus()).toHaveText('模型未声明可用档位');
      await shot('native-unknown-zh');
    } else {
      await model().selectOption('unknown-7-9000');
      await expect(effort()).toBeHidden();
      await shot('undeclared-zh');
      await source().selectOption('');
      await expect(effort()).toBeHidden();
      await shot('native-default-zh');
    }
    await page.keyboard.press('Escape');
    await expect(modal()).toBeHidden();
    await expect(loc('pickModel')).toBeFocused();
    await page.evaluate(()=>window.cognix.desktop.update({language:'en',theme:'dark'}));
    await expect(page.locator('html')).toHaveAttribute('lang','en');
    await resize(385,610);
    await picker();
    await shot('narrow-en');
    if (baseline) {
      await page.keyboard.press('Escape');
      await resize(1240,820);
      await tempOpen();
      await shot('temporary-en');
    }
    if (!baseline) {
      assert.ok(await modal().evaluate(node=>{
        const rect=node.getBoundingClientRect();
        return rect.left>=0 && rect.right<=innerWidth+1 && rect.top>=0 && rect.bottom<=innerHeight+1;
      }));
      await expect(effort().locator('option')).toHaveText(['Auto · High','Low','High']);
      await firstScreen(modal(),model(),effort());
      await source().focus();
      await page.keyboard.press('Tab');
      await expect(model()).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(effort()).toBeFocused();
      await page.keyboard.press('End');
      await expect(effort()).toHaveValue('high');
      await shot('narrow-focused-en');
      await page.keyboard.press('Escape');
      await resize(385,324);
      await picker();
      await firstScreen(modal(),model(),effort());
      await shot('compact-en');
      await page.keyboard.press('Escape');
      await resize(385,610);
      const first=await send('Effort verifier first turn. Reply OK.');
      assert.deepEqual(first,{model:gateway.model,effort:'high'});
      await picker();
      await effort().selectOption('high');
      await apply().press('Enter');
      await expect(modal()).toBeHidden();
      const explicit=await send('Effort verifier continuation. Reply OK.');
      assert.deepEqual(explicit,{model:gateway.model,effort:'high'});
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
      assert.deepEqual(reset,first);
      const loaded=await page.evaluate(()=>window.cognix.loadState());
      const chat=loaded.chats.find(c=>c.id==='review-reasoning');
      assert.equal(chat.reasoningEffort,'');
      assert.deepEqual(chat.messages.filter(m=>m.role==='assistant').map(m=>m.reasoningEffort),['high','high','high','high']);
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
      const temp=await tempOpen();
      await expect(effort(temp)).toHaveValue('low',wait);
      await loc('temporaryModel').selectOption('unknown-7-9000');
      await expect(effortStatus(temp)).toHaveText('The model has no declared reasoning levels');
      await loc('temporaryModel').selectOption(gateway.model);
      await expect(effort(temp)).toHaveValue('');
      await effort(temp).selectOption('high');
      await firstScreen(temp,loc('temporaryModel'),effort(temp));
      await shot('temporary-en');
      async function sendTemporary(prompt) {
        const count=gateway.requests.length;
        await loc('temporaryPrompt').fill(prompt);
        await loc('temporarySend').click();
        await expect(loc('temporaryStatus')).toHaveText('Reply complete.',wait);
        const payload=gateway.requests.slice(count).find(body=>JSON.stringify(body.input).includes(prompt));
        assert.ok(payload);
        return {model:payload.model,effort:payload.reasoning?.effort ?? null};
      }
      const temporary=await sendTemporary('Temporary explicit effort. Reply OK.');
      assert.deepEqual(temporary,{model:gateway.model,effort:'high'});
      await effort(temp).selectOption('');
      const temporaryReset=await sendTemporary('Temporary inherited effort. Reply OK.');
      assert.deepEqual(temporaryReset,first);
      await loc('endTemporary').click();

      await fs.writeFile(path.join(codex,'config.toml'),
        `model = "gpt-6.2-sol"\nmodel_reasoning_effort = "low"\n[projects.${JSON.stringify(work)}]\ntrust_level = "trusted"\n`);
      await picker();
      await source().selectOption('');
      await expect(loc('modelInput')).toHaveAttribute('placeholder',/CLI default model · gpt-6.2-sol/,wait);
      await expect(effort().locator('option')).toHaveText(['Auto · High','Low','High']);
      await shot('native-configured-en');
      await apply().click();
      await expect(modal()).toBeHidden();
      await fs.mkdir(path.join(work,'.codex'));
      await fs.writeFile(path.join(work,'.codex/config.toml'),`model = "${gateway.model}"\nmodel_reasoning_effort = "medium"\n`);
      await picker();
      await expect(loc('modelInput')).toHaveAttribute('placeholder',new RegExp('CLI default model · '+gateway.model),wait);
      await expect(effort().locator('option').first()).toHaveText('Auto · Medium');
      await firstScreen(modal(),loc('modelInput'),effort());
      await shot('native-project-en');
      await page.keyboard.press('Escape');
      const nativeDefault=await send('Native project default. Reply OK.');
      assert.deepEqual(nativeDefault,{model:gateway.model,effort:'medium'});
      await picker();
      await effort().selectOption('high');
      await apply().click();
      await expect(modal()).toBeHidden();
      await expect(loc('currentModelName')).toHaveText(gateway.model);
      const nativeExplicit=await send('Native project explicit effort in the existing chat. Reply OK.');
      assert.deepEqual(nativeExplicit,{model:gateway.model,effort:'high'});
      await picker();
      await modal().getByRole('button',{name:'Use default model'}).click();
      await expect(modal()).toBeHidden(wait);
      const nativeReset=await send('Native project reset. Reply OK.');
      assert.deepEqual(nativeReset,nativeDefault);
      await loc('newChat').click();
      await loc('pickHarness').press('Enter');
      await modal().getByRole('button',{name:/Gemini CLI/}).press('Enter');
      await picker();
      await expect(effort()).toBeHidden();
      await expect(effortStatus()).toHaveText(/Uses CLI settings|CLI unavailable/,wait);
      await shot('native-cli-en');
      await page.keyboard.press('Escape');

      await page.evaluate(()=>window.CognixFirstConnection.open({harness:'codex',providerId:'',model:''}));
      await expect(loc('setupNativeModel')).toHaveAttribute('placeholder',new RegExp('CLI default model · '+gateway.model),wait);
      await expect(effort().locator('option').first()).toHaveText('Auto · Medium');
      await shot('connection-setup-en');
      await loc('setupHarness').selectOption('stepcode');
      await expect(loc('setupNativeModel')).toHaveAttribute('placeholder','Use CLI default model');
      await expect(effort()).toBeHidden();
      await expect(effortStatus()).toHaveText(/Uses CLI settings|CLI unavailable/,wait);
      await page.keyboard.press('Escape');
      assert.deepEqual(errors,[]);
      await fs.writeFile(path.join(output,'electron-wire.json'),JSON.stringify({first,explicit,retry,reset,
        temporary,temporaryReset,nativeDefault,nativeExplicit,nativeReset},null,2)+'\n');
    }
  } finally {
    await close();
    await Promise.all([gateway.close(),unknown.close()]);
    await fs.rm(profile,{recursive:true,force:true,maxRetries:4});
  }
  console.log(prefix+' Electron reasoning verification passed');
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

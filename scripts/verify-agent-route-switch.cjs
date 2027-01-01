'use strict';

// Source Electron, isolated conversations and real provider storage. The CLI
// availability feed is stubbed. Optional managed Google CLIs can exercise
// the Test model buttons against a local fixture without a paid account.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const dependencies = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = dependencies('playwright');
const {expect} = dependencies('playwright/test');

async function checkAgentIcons(win) {
  const agents = {Codex:'codex','Gemini CLI':'gemini','Qwen Code':'qwen','Step Code':'stepcode',
    Antigravity:'antigravity',ZCode:'zcode','DeepSeek Harness':'deepseek','Claude Code':'claude'};
  const trigger = win.locator('#pickHarness');
  const modal = win.locator('#modal');
  const output = path.join(root,'build','qa-agent-icons');
  await fs.mkdir(output,{recursive:true});
  async function checkImages(container,size) {
    const icons = container.locator('img.provider-mark');
    await expect(icons).toHaveCount(Object.keys(agents).length);
    const names = await icons.evaluateAll(async (images,size) => Promise.all(images.map(async image => {
      await image.decode();
      const {width,height} = image.getBoundingClientRect();
      const url = new URL(image.src);
      if (!image.naturalWidth || width !== size || height !== size || image.alt || image.draggable ||
          url.protocol !== 'app:' || url.host !== 'cognix' || !url.pathname.startsWith('/agent-icons/'))
        throw new Error('Invalid agent icon '+image.src);
      return [image.closest('.provider-row').querySelector('.provider-info b').textContent,
        url.pathname.split('/').pop().split('.')[0]];
    })),size);
    assert.deepEqual(Object.fromEntries(names),agents);
  }
  for (const theme of ['dark','light']) {
    await win.evaluate(theme => window.cognix.desktop.update({theme}),theme);
    await expect(win.locator('html')).toHaveAttribute('data-color-theme',theme);
    await trigger.click();
    const picker = modal.locator('.harness-options');
    await expect.poll(() => win.evaluate(() => availability.size),{timeout:35000}).toBe(Object.keys(agents).length);
    await checkImages(picker,16);
    await expect(picker.locator('[aria-pressed=true] img')).toHaveAttribute('src','./agent-icons/claude.svg');
    await win.mouse.move(0,0);
    await modal.screenshot({path:path.join(output,theme+'.png')});
    await win.keyboard.press('Escape');
    await expect(modal).toBeHidden();
  }
  await trigger.click();
  await modal.locator('.picker-advanced').click();
  await checkImages(win.locator('#settings-section-agents'),24);
  await win.keyboard.press('Escape');
  await expect(modal).toBeHidden();
}

async function checkMenuDensity(win) {
  const html = win.locator('html');
  const coarse = await win.evaluate(() => matchMedia('(any-pointer: coarse)').matches);
  async function setDensity(density) {
    await win.locator('#desktopSettings').click();
    const select = win.locator('#pref-menuDensity');
    await select.selectOption(density);
    await expect(html).toHaveAttribute('data-menu-density',density);
    await win.keyboard.press('Escape');
    await expect(win.locator('#modal')).toBeHidden();
  }
  async function measure(trigger,layer,selector) {
    await win.locator(trigger).click();
    const panel = win.locator(layer);
    const row = panel.locator(selector).first();
    await expect(row).toBeVisible();
    const metrics = await row.evaluate(el => {
      const style = getComputedStyle(el);
      const {fontSize,fontWeight,padding,gap,borderRadius,minHeight} = style;
      const icon = el.querySelector('img,svg');
      return {style:{fontSize,fontWeight,padding,gap,borderRadius},minHeight:parseFloat(minHeight),
        icon:icon?.getBoundingClientRect().width};
    });
    assert.ok(await panel.evaluate(node => {
      const box = node.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight + 1 &&
        node.scrollWidth <= node.clientWidth + 1;
    }),trigger+' menu overflow');
    if (trigger === '#pickHarness') {
      const active = panel.locator('[aria-pressed=true]');
      await expect(active).toHaveCSS('box-shadow','none');
      await expect(active.locator('b')).toHaveCSS('font-weight',metrics.style.fontWeight);
      await expect(active.locator('svg')).toHaveCount(1);
      await win.keyboard.press('Home');
      await expect(row).toBeFocused();
      await expect(row).toHaveCSS('outline-style','solid');
    }
    await win.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    return metrics;
  }
  await expect(html).toHaveAttribute('data-menu-density','standard');
  for (const [density,size,choice,action] of [['standard',16,38,33],['compact',15,30,28],['comfortable',18,46,40]]) {
    if (density !== 'standard') await setDensity(density);
    const approval = await measure('#composerApproval','#workspaceMenu','[role=menuitemradio]');
    const agent = await measure('#pickHarness','#modal','.harness-options button');
    const model = await measure('#pickModel','#modal','.picker-row');
    const attachment = await measure('#pickFiles','#modal','.material-entry');
    for (const item of [agent,model,attachment]) assert.deepEqual(item.style,approval.style);
    for (const item of [agent,approval,attachment]) assert.equal(item.icon,size);
    for (const item of [agent,approval]) assert.equal(item.minHeight,Math.max(coarse ? 44 : 0,choice));
    for (const item of [model,attachment]) assert.equal(item.minHeight,Math.max(coarse ? 44 : 0,action));
  }
  await setDensity('standard');
}

async function checkStreamingAndUsage(win) {
  const result = await win.evaluate(() => {
    const chat = selected(), original = chat.messages.at(-1);
    const row = document.getElementById('message-'+original.id);
    const body = row.querySelector('.message-content');
    const pending = {...original,harness:'zcode',status:'pending',text:''};
    const current = {id:'fixture',reply:pending};
    const chunks = ['## Report\r\n\r\n**bo','ld**\n\n- one\n- two\n\nA | B\n','---|---\n1|2\n\n',
      '\x60\x60\x60js\nconst a = 1;','\n\x60\x60\x60\n\n<img onerror=bad>'];
    let text = '', heading;
    for (const chunk of chunks) {
      text += chunk;
      CognixConversationTurn.apply(chat,current,{runId:current.id,type:'previewDelta',text:chunk});
      updateAssistant(row,chat,pending);
      const expected = CognixMarkdown.render(text).firstChild;
      if (!expected.isEqualNode(body.firstChild)) return 'partial render mismatch';
      if (heading && body.querySelector('h3') !== heading) return 'completed heading replaced';
      heading = body.querySelector('h3');
    }
    if (!heading || !body.querySelector('table') || !body.querySelector('pre') || !body.querySelector('strong') ||
        body.querySelector('img') || pending.text) return 'missing or unsafe preview';
    CognixConversationTurn.apply(chat,current,{runId:current.id,type:'delta',text});
    updateAssistant(row,chat,pending);
    if (body.querySelectorAll('table').length !== 1) return 'duplicate result';
    Object.assign(original,{harness:'zcode',providerId:'copy',model:'same-model',finishedAt:Date.now(),
      usage:{turn:{input:12,output:4,total:16},session:{total:210},contextUsed:4200}});
    CognixAccountUsage.open({harness:'zcode',providerId:'copy',chatId:chat.id});
    return 'ok';
  });
  assert.equal(result,'ok');
  const usage = win.locator('#modal .local-usage');
  await expect(usage.locator('strong')).toHaveText('16 Token');
  await expect(usage.locator('tbody td')).toHaveText(['ZCodesame-model','12','4','16']);
  await usage.locator('select').selectOption('1');
  await expect(usage.locator('strong')).toHaveText('16 Token');
  await win.keyboard.press('Escape');
  await win.evaluate(()=>{
    const reply = selected().messages.at(-1);
    for (const key of ['providerId','model','finishedAt','usage']) delete reply[key];
    reply.harness = 'claude';
    render();
  });
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-agent-switch-'));
  const electron = process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron.exe';
  const executablePath = process.env.COGNIX_ELECTRON || path.join(root,'build',process.platform === 'darwin' ? 'electron-45.6.0-darwin-'+process.arch : 'electron-45.6.0',electron);
  const errors = [];
  let app,gateway;
  try {
    const googleCLIs={gemini:process.env.COGNIX_QA_GEMINI,antigravity:process.env.COGNIX_QA_AGY};
    for (const [id,library] of Object.entries(googleCLIs)) if (library)
      await fs.cp(path.join(library,id),path.join(profile,'harnesses',id),{recursive:true});
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      language:'zh-CN',tray:false,theme:'light',contrast:'standard',hotkey:'',notifications:false,
    }));
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({
      version:2,selected:'source',chats:[{id:'source',title:'模型切换',draft:'保留草稿',harness:'claude',headId:'a',updated:100,
        messages:[{id:'q',parentId:null,role:'user',text:'旧问题'},{id:'a',parentId:'q',role:'assistant',status:'done',text:'保留回复'}]}],
    }));
    app = await _electron.launch({executablePath,args:[root,'--user-data-dir='+profile],timeout:38000});
    const win = await app.firstWindow();
    win.on('pageerror',error => errors.push(error.message));
    const modal=win.locator('#modal'), agent=win.locator('#branchHarness');
    const source=modal.locator('.branch-form .connection-picker select').first();
    const model=modal.locator('.branch-form .connection-picker select').last();
    const switchTo = async name => {
      await win.locator('#pickHarness').click();
      await modal.locator('.provider-row').filter({hasText:name}).first().click();
    };
    // The explicit history action still offers a route form and a blank branch.
    const choose = name => win.evaluate(name => {
      const chat=selected(), target=providers.find(item=>item.name===name);
      chooseBranch(chat,chat.headId,suggestedAgentRoute(chat,target.id));
    },name);
    const button = name => modal.getByRole('button',{name,exact:true});
    const field = name => modal.getByLabel(name,{exact:true});
    const snapshot = () => win.evaluate(() => {
      const c=selected();
      return [c.id,c.harness,c.providerId,c.model,c.draft,c.messages.length,files(c).map(f => f.name),state.chats.length];
    });
    async function checkUnavailableAgents() {
      const initial = await snapshot(), connections = await win.evaluate(() => api.providers.list());
      await win.evaluate(() => {
        window.savedCatalog = availability;
        availability = new Map([
          ['codex',{available:true,cognixInstalled:false}],['qwen',{available:true}],['claude',{available:true}],
          ['gemini',{available:false,update:{state:'missing'}}],['stepcode',{available:false,update:{state:'incompatible'}}],
        ]);
      });
      const picker = modal.locator('.harness-options');
      const row = name => picker.locator('button').filter({hasText:name});
      await win.locator('#pickHarness').click();
      await expect(row('Claude Code')).toBeFocused();
      await expect(row('Gemini CLI')).toBeDisabled();
      await expect(row('Gemini CLI')).toContainText('未下载');
      await expect(row('Step Code')).toBeDisabled();
      await expect(row('ZCode')).toBeDisabled();
      await row('Gemini CLI').click({force:true});
      await expect(picker).toBeVisible();
      await row('Codex').press('ArrowDown');
      await expect(row('Qwen Code')).toBeFocused();
      await win.keyboard.press('ArrowUp');
      await expect(row('Codex')).toBeFocused();
      // Block programmatic switches and a disappearance during provider lookup.
      await picker.evaluate(async list => {
        await switchAgent('gemini',list);
        await switchAgent('antigravity',list);
        const switching = switchAgent('codex',list);
        availability.clear();
        list.dispatchEvent(new Event('cognix:harness-catalog'));
        await switching;
      });
      await expect(picker.locator('button:disabled')).toHaveCount(8);
      await expect(modal.locator('.picker-advanced')).toBeFocused();
      await expect(picker).not.toHaveAttribute('aria-busy','true');
      assert.deepEqual(await snapshot(),initial);
      assert.deepEqual(await win.evaluate(() => api.providers.list()),connections);
      await picker.evaluate(list => {
        availability = window.savedCatalog;
        delete window.savedCatalog;
        list.dispatchEvent(new Event('cognix:harness-catalog'));
      });
      await expect(row('Codex')).toBeEnabled();
      await expect(row('Claude Code')).toBeFocused();
      await win.keyboard.press('Escape');
      await expect(modal).toBeHidden();
    }
    await expect(win.locator('#startup')).toBeHidden({timeout:35000});
    await expect(win.locator('#messages')).toContainText('保留回复');
    await expect(win.locator('#prompt')).toBeFocused();
    await expect(win.locator('#composer')).toHaveCSS('outline-style','none');
    await checkAgentIcons(win);
    await win.evaluate(()=>{
      availability.set('claude',{id:'claude',available:true,version:'2.1.345'});
      availability.set('codex',{id:'codex',available:true,version:'0.178.0'});
    });
    await checkUnavailableAgents();
    await switchTo('Codex');
    await expect(field('API 协议')).toHaveValue('openai-responses');
    await expect(agent).toHaveCount(0);
    await win.keyboard.press('Escape');
    assert.equal((await snapshot())[1],'claude');
    await switchTo('Codex');
    await field('供应商 ID').fill('first');
    await field('显示名称').fill('首次设置');
    await field('API 地址').fill('http://127.0.0.1:32123/v1');
    await field('API 密钥').fill('isolated-test-value');
    await field('手动添加模型 ID').fill('qwen4-max');
    await button('添加模型').click();
    await button('保存供应商').click();
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,5),['codex','first','qwen4-max','保留草稿']);
    await switchTo('Claude Code');
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,5),['claude','api:first:anthropic-messages','qwen4-max','保留草稿']);
    await expect(win.locator('#pickModel')).toContainText('qwen4-max');
    await require('./model-picker-fixture.cjs').showChatModelList(win);
    await expect(modal.locator('[data-provider="api:first:anthropic-messages"][data-model="qwen4-max"]')).toHaveAttribute('aria-pressed','true');
    await win.keyboard.press('Escape');
    await win.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await win.evaluate(async()=>{
      await api.providers.remove('first');
      openChat('source');
      state.chats=[selected()];
      recentAgentRoutes.clear();
    });
    await win.evaluate(async () => {
      await detect();
      for (const [id,protocol] of [['original','openai-responses'],['copy','anthropic-messages'],['preferred','openai-responses']]) {
        await api.providers.save({id,name:'同名供应商',protocol,apiKey:'isolated-test-value',baseUrl:'http://127.0.0.1:32123/v1',
          models:[{id:'same-model'},{id:'alt-model'}]});
      }
      await refreshProviderConnections();
      for (const [id,version] of [['claude','2.1.345'],['codex','0.178.0'],['qwen','1.0.0-preview.2'],['gemini','0.71.1'],
          ['stepcode',''],['antigravity','']])
        availability.set(id,{id,available:true,version});
      availability.set('zcode',{id:'zcode',available:false,update:{state:'missing'}});
      availability.get('claude').approval = {modes:{text:['ask','auto-edit','claude-full-access','plan']}};
      Object.assign(selected(),{harness:'claude',providerId:'copy',providerRevision:chatConnection('copy').revision,model:'same-model'});
      state.modelDefaults.codex={providerId:'preferred',providerRevision:chatConnection('preferred').revision,model:'alt-model',reasoningEffort:''};
      render();
      await save(true);
    });
    await checkStreamingAndUsage(win);
    await checkMenuDensity(win);
    await win.evaluate(()=>pendingFiles.set(selected().id,[{name:'保留附件.md',type:'text/plain',size:1}]));
    await checkUnavailableAgents();
    await switchTo('Codex');
    await expect(modal).toBeHidden();
    await expect(agent).toHaveCount(0);
    assert.deepEqual((await snapshot()).slice(1),['codex','api:copy:openai-responses','same-model','保留草稿',2,['保留附件.md'],2]);
    await expect(win.locator('#messages')).toContainText('保留回复');
    await expect(win.locator('#pickModel')).toContainText('same-model');
    await switchTo('Claude Code');
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,4),['claude','copy','same-model']);
    await switchTo('Codex');
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,4),['codex','api:copy:openai-responses','same-model']);
    assert.equal(await win.evaluate(()=>chatConnection('copy').routes.length),1);
    await switchTo('Step Code');
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,4),['stepcode','api:copy:openai-responses','same-model']);
    assert.equal((await snapshot()).at(-1),2,'repeated switching before sending must reuse the continuation');
    await switchTo('Antigravity');
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,4),['antigravity','api:copy:openai-chat','same-model']);
    await switchTo('Claude Code');
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,4),['claude','copy','same-model']);
    await switchTo('Antigravity');
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,4),['antigravity','api:copy:openai-chat','same-model']);
    assert.equal(await win.evaluate(()=>chatConnection('copy').routes.length),2);
    await win.evaluate(()=>{openChat('source');selected().providerRevision='stale';});
    await switchTo('Codex');
    await expect(modal.locator('.chat-model-picker[data-page=models]')).toBeVisible();
    await expect(agent).toHaveCount(0);
    assert.equal((await snapshot())[1],'claude');
    await win.keyboard.press('Escape');
    await win.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await win.evaluate(async()=>{
      openChat('source');
      selected().providerRevision=chatConnection('copy').revision;
      pendingFiles.clear();
      recentAgentRoutes.clear();
      state.chats=[selected()];
      await api.providers.save({id:'copy',name:'同名供应商',protocol:'anthropic-messages',baseUrl:'http://127.0.0.1:32123/v1',
        models:[{id:'same-model'},{id:'alt-model'}]},'copy');
      await refreshProviderConnections();
      render();
      await save(true);
    });
    const before=await snapshot();
    assert.deepEqual(before,['source','claude','copy','same-model','保留草稿',2,[],1]);
    await choose('Codex');
    await expect(agent).toHaveValue('codex');
    await expect(agent.locator('[value="zcode"]')).toBeDisabled();
    await expect(source).toHaveValue('preferred');
    await expect(model).toHaveValue('alt-model');
    await expect(source.locator('[value="copy"]')).toHaveJSProperty('disabled',true);
    await expect(source.locator('[value="copy"]')).toContainText('需要 Responses');
    await expect(source.locator('[value="original"]')).toContainText('original');
    await source.selectOption('original');
    await agent.selectOption('claude');
    await expect(source).toHaveValue('copy');
    await agent.selectOption('codex');
    await expect(source).toHaveValue('original');
    await win.keyboard.press('Escape');
    assert.deepEqual(await snapshot(),before);

    // A second window can move the chat while the switch dialog is open,
    // even without changing the head or the model.
    await choose('Codex');
    await win.evaluate(() => { selected().cwd = 'moved'; });
    await button('带上文字继续').click();
    await expect(modal).toContainText('原对话已变化');
    await win.evaluate(() => { delete selected().cwd; });
    await win.keyboard.press('Escape');
    assert.deepEqual(await snapshot(),before);

    await choose('Codex');
    await expect(source).toHaveValue('preferred');
    await source.selectOption('original');
    await button('带上文字继续').click();
    await expect(modal).not.toBeVisible();
    const continued=await snapshot();
    await expect(win.locator('#currentMark')).toHaveAttribute('src','./agent-icons/codex.svg');
    await expect(win.locator('#currentMark')).toHaveCSS('width','16px');
    assert.notEqual(continued[0],'source');
    assert.deepEqual(continued.slice(1),['codex','original','same-model','保留草稿',2,[],2]);
    assert.deepEqual(await win.evaluate(() => {
      const original=state.chats.find(c => c.id==='source');
      return [original.harness,original.providerId,original.draft,state.modelDefaults.codex.providerId];
    }),['claude','copy','保留草稿','preferred']);

    await choose('Claude Code');
    await expect(source).toHaveValue('copy');
    await button('打开空白对话').click();
    await expect(modal).not.toBeVisible();
    await win.evaluate(() => pendingFiles.set(selected().id,[{name:'保留附件.md',type:'text/plain',size:1}]));
    const blank=await snapshot();
    await expect(win.locator('#currentMark')).toHaveAttribute('src','./agent-icons/claude.svg');
    assert.deepEqual(blank.slice(1),['claude','copy','same-model','保留草稿',0,['保留附件.md'],3]);
    await choose('Codex');
    await expect(source).toHaveValue('original');
    await button('取消').click();
    assert.deepEqual(await snapshot(),blank);
    await choose('Codex');
    await button('确认切换').click();
    await expect(modal).not.toBeVisible();
    assert.deepEqual(await snapshot(),[blank[0],'codex','original','same-model','保留草稿',0,['保留附件.md'],3]);

    await choose('Gemini CLI');
    await expect(modal).toContainText('没有可用的模型连接');
    await win.locator('#branchAddProvider').click();
    await expect(field('API 协议')).toHaveValue('gemini');
    const protocolHint=modal.locator('.connection-protocol-hint');
    await expect(protocolHint).toContainText('Google 提供 Gemini API');
    await expect(field('API 协议')).toHaveAccessibleDescription(/百炼和 DeepSeek/);
    await field('供应商预设').selectOption('google');
    await expect(protocolHint).toContainText('Google 提供原生 Gemini API');
    await field('API 地址').fill('https://api.deepseek.com/v1beta');
    await expect(protocolHint).toContainText('DeepSeek 官方文档暂未列出 Gemini API');
    await expect(protocolHint).toContainText('暂未列出 Gemini API');
    await expect(modal.locator('.connection-protocols').getByText(/兼容的智能体/)).toBeHidden();
    await field('API 地址').fill('https://gateway.example/team/v1beta');
    await expect(protocolHint).toContainText('streamGenerateContent');
    await expect(protocolHint).not.toContainText('DeepSeek');
    await modal.locator('.settings-back').click();
    await expect(agent).toHaveValue('gemini');
    await win.locator('#branchAddProvider').click();
    await field('供应商 ID').fill('added');
    await field('显示名称').fill('新供应商');
    await field('API 地址').fill('http://127.0.0.1:32124/v1beta');
    await field('API 密钥').fill('isolated-test-value');
    await field('手动添加模型 ID').fill('added-model');
    await button('添加模型').click();
    await button('保存供应商').click();
    await expect(agent).toHaveValue('gemini');
    await expect(source).toHaveValue('added');
    await expect(model).toHaveValue('added-model');
    assert.equal((await snapshot())[2],'original');
    await button('确认切换').click();
    await expect(modal).not.toBeVisible();
    assert.deepEqual(await snapshot(),[blank[0],'gemini','added','added-model','保留草稿',0,['保留附件.md'],3]);
    // Protocol capability tests, not launches of the native binaries. Use a
    // synthetic prerelease where a separate channel is unavailable.
    const checks=await win.evaluate(async () => {
      const messages='anthropic-messages', chat='openai-chat', responses='openai-responses', gemini='gemini';
      const matrix=[
        ['codex','0.178.0','0.180.0-alpha.2',[responses]],
        ['claude','2.1.345','2.1.352',[messages]],
        ['qwen','0.30.5','1.0.0-preview.2',[chat,responses,messages,gemini],[chat,responses]],
        ['deepseek','0.2.3-alpha.3','0.3.0-rc.4',[messages,chat,responses,gemini]],
        ['gemini','0.74.0','0.75.0-preview.0',[gemini]],
        ['stepcode','0.2.1','0.2.1-preview.test',[chat,responses,messages]],
        ['zcode','0.18.0','0.18.0-preview.test',[chat,responses,messages]],
        ['antigravity','1.5.31','1.5.31-preview.test',[gemini,chat]],
      ];
      const fixtures=[messages,chat,responses,gemini].map(protocol => ({
        id:protocol,name:'Fixture',kind:'api',protocol,revision:'1',ownerId:messages,
        baseUrl:'https://fixture.invalid/'+(protocol === gemini ? 'v1beta' : 'v1'),
        models:[{id:'not-enabled',enabled:false},{id:'gemini-3.1-pro-preview'},{id:'other-protocol',protocols:['another-protocol']}],
      }));
      const previous=connectionCatalog.providers;
      const installed=availability;
      const results=[];
      try {
        connectionCatalog.providers=fixtures;
        availability=new Map(availability);
        const incoming={harness:'claude',providerId:messages,providerRevision:'1',model:'gemini-3.1-pro-preview'};
        for (const [id,stable,preview,normal,experimental=normal] of matrix) {
          for (const [version,supported] of [[stable,normal],[preview,experimental]]) {
            availability.set(id,{id,version,available:true});
            const direct=await directAgentRoute(incoming,id);
            const route=suggestedAgentRoute(incoming,id);
            const {container}=connectionPicker(id,route.providerId,route.model,undefined,route.providerRevision,{switching:true});
            const [provider,model]=container.querySelectorAll('select');
            const enabled=[...provider.options].filter(opt => opt.value && !opt.disabled).map(opt => opt.value);
            results.push({id,version,actual:enabled.sort(),expected:[...supported].sort(),
              direct:direct?.harness===id && (supported.length ?
                supported.includes(direct.providerId) && direct.model===incoming.model : !direct.providerId && !direct.model),
              selected:supported.length ? supported.includes(provider.value) && model.value===incoming.model &&
                [...model.options].some(opt => opt.value==='other-protocol' && opt.disabled) : !provider.value && model.disabled});
          }
        }
      } finally {
        availability=installed;
        connectionCatalog.providers=previous;
      }
      return results;
    });
    assert.equal(checks.length,16);
    for (const row of checks) {
      assert.deepEqual(row.actual,row.expected,row.id+' '+row.version);
      assert.ok(row.direct,'direct switch '+row.id+' '+row.version);
      assert.ok(row.selected,row.id+' '+row.version);
    }

    // A changed revision or a removed connection cannot silently apply.
    await choose('Codex');
    await expect(source).toHaveValue('original');
    await win.evaluate(() => {
      chatConnection('original').revision='changed';
      document.querySelector('.branch-form .connection-picker').dispatchEvent(new Event('cognix-providers-changed'));
    });
    await expect(model).toHaveValue('');
    await button('确认切换').click();
    await expect(modal).toBeVisible();
    assert.equal((await snapshot())[2],'added');
    await button('取消').click();
    await choose('Codex');
    await expect(source).toHaveValue('preferred');
    await button('取消').click();
    await win.evaluate(() => {
      CognixI18n.setLanguage('en');
      availability.set('zcode',{id:'zcode',available:true,version:'0.18.0'});
      availability.set('deepseek',{id:'deepseek',available:true,version:'0.3.0-rc.4'});
    });
    assert.match(await win.evaluate(()=>providerProtocolHint('DeepSeek',false)),/DeepSeek lists Chat, Responses and Messages/);
    await choose('ZCode');
    await expect(modal).toHaveAccessibleName('Switch agent');
    await expect(modal.locator('#branchAddProvider')).toBeVisible();
    await expect(source.locator('[value="copy"]')).toBeEnabled();
    await source.selectOption('copy');
    await expect(model).toBeVisible();
    await expect(model).toHaveValue('same-model');
    await button('Cancel').click();
    await win.evaluate(() => {connectionCatalog.providers=[];});
    await choose('DeepSeek Harness');
    await expect(modal).toContainText('No compatible connection');
    await expect(button('Add API provider')).toBeVisible();
    await button('Confirm switch').click();
    await expect(modal).toContainText('Choose an API connection and model');
    await button('Cancel').click();
    assert.equal((await snapshot())[2],'added');
    // A Responses provider without a Google route should work whichever
    // Google CLI is picked first, even when a different Gemini provider exists.
    const googleModel='gemini-3.1-pro-preview';
    gateway=await require('./provider-fixture.cjs').startProviderFixture('gemini',undefined,undefined,'OK',{id:googleModel});
    for (const first of ['antigravity','gemini']) {
      const owner='test-'+first;
      const revision=await win.evaluate(async ({owner,key,url,model})=>{
        CognixI18n.setLanguage('zh-CN');
        const row=await api.providers.save({id:owner,name:owner,apiKey:key,protocol:'openai-responses',
          baseUrl:url,models:[{id:'other-model',protocols:['openai-responses']},{id:'gemini-2.5-flash'},{id:model}]});
        await refreshProviderConnections();
        for (const [id,version] of [['codex','0.178.0'],['gemini','0.74.1'],['antigravity','1.6.1']])
          availability.set(id,{id,available:true,version});
        Object.assign(selected(),{harness:'codex',providerId:owner,providerRevision:row.revision,model});
        render();
        await save(true);
        return row.revision;
      },{owner,key:gateway.apiKey,url:new URL('/v1/responses',gateway.baseUrl).href,model:googleModel});
      const before=await snapshot();
      let googleRevision;
      for (const harness of [first,first==='gemini'?'antigravity':'gemini']) {
        const calls=gateway.requests.length;
        await switchTo(harness==='gemini'?'Gemini CLI':'Antigravity');
        await expect(modal).toBeHidden();
        const current=await snapshot();
        assert.deepEqual(current.slice(1,4),[harness,'api:'+owner+':gemini',googleModel]);
        assert.deepEqual(current.slice(4),before.slice(4));
        const route=await win.evaluate(()=>chatConnection(selected().providerId));
        assert.equal(route.baseUrl,gateway.baseUrl);
        googleRevision ??= route.revision;
        assert.equal(route.revision,googleRevision);
        assert.equal(gateway.requests.length,calls,'switching must not send paid requests');
        await win.evaluate(()=>openProviderSettings({selectedId:selected().providerId}));
        const test=modal.locator('.connection-test');
        await expect(test.locator('select').nth(0)).toHaveValue(googleModel);
        await expect(test.locator('select').nth(1)).toHaveValue(harness);
        await expect(test.locator('select').nth(2)).toHaveValue('gemini');
        await expect(button('测试模型')).toBeEnabled();
        if (first===harness && googleCLIs[harness]) {
          await button('测试模型').click();
          await expect(test.locator('.connection-status')).toHaveAttribute('data-state','success',{timeout:65000});
          assert.ok(gateway.requests.length>calls && gateway.routes.every(row=>row.authorized));
          console.log('PASS Test model via '+harness+' and loopback Gemini API');
        }
        await win.locator('#closeModal').click();
        await switchTo('Codex');
        await expect(modal).toBeHidden();
        assert.deepEqual(await snapshot(),before);
        assert.equal(await win.evaluate(()=>selected().providerRevision),revision);
        assert.equal(await win.evaluate(()=>chatConnection(selected().providerId).routes.length),1);
      }
    }
    // Do not substitute another billable model if the active one cannot
    // be used by Antigravity. Cancelling keeps the source chat unchanged.
    await win.evaluate(()=>{selected().model='other-model';render();});
    const incompatible=await snapshot();
    await switchTo('Antigravity');
    await expect(modal.locator('.chat-model-picker[data-page=models]')).toBeVisible();
    await win.keyboard.press('Escape');
    await expect(modal.locator('.harness-options')).toBeVisible();
    await win.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    assert.deepEqual(await snapshot(),incompatible);
    // Native Antigravity users can pick a model from a Responses-only row.
    // Browsing the menu must neither persist an endpoint nor send a request.
    await gateway.close();
    gateway=await require('./provider-fixture.cjs').startProviderFixture('openai-chat',undefined,undefined,'OK',{id:'qwen4-max'});
    await win.evaluate(async ({baseUrl,apiKey})=>{
      await api.providers.save({id:'bailian',name:'Chat fixture',protocol:'openai-responses',baseUrl,apiKey,
        models:[{id:'qwen4-max'},{id:'restricted',protocols:['openai-responses']}]});
      await refreshProviderConnections();
      Object.assign(selected(),{harness:'antigravity',providerId:'',providerRevision:'',model:'',messages:[],headId:''});
      render();
      await save(true);
    },{baseUrl:gateway.baseUrl,apiKey:gateway.apiKey});
    const models=await require('./model-picker-fixture.cjs').showChatModelList(win);
    await expect(models.locator('[data-provider="bailian"][data-model="restricted"]')).toBeDisabled();
    assert.equal(await win.evaluate(()=>chatConnection('bailian').routes?.length || 0),0);
    await models.locator('[data-provider="bailian"][data-model="qwen4-max"]').click();
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,4),['antigravity','api:bailian:openai-chat','qwen4-max']);
    await switchTo('Codex');
    await expect(modal).toBeHidden();
    assert.deepEqual((await snapshot()).slice(1,4),['codex','bailian','qwen4-max']);
    await switchTo('Antigravity');
    await expect(modal).toBeHidden();
    assert.equal(await win.evaluate(()=>chatConnection('bailian').routes.length),1);
    assert.equal(gateway.requests.length,0);
    await win.evaluate(()=>openProviderSettings({selectedId:selected().providerId}));
    const test=modal.locator('.connection-test');
    for (const [index,value] of ['qwen4-max','antigravity','openai-chat'].entries())
      await expect(test.locator('select').nth(index)).toHaveValue(value);
    if (googleCLIs.antigravity) {
      await button('测试模型').click();
      await expect(test.locator('.connection-status')).toHaveAttribute('data-state','success',{timeout:65000});
      assert.ok(gateway.requests.length && gateway.routes.every(row=>row.authorized));
      console.log('PASS Test model via Antigravity and loopback Chat Completions');
    }
    assert.deepEqual(errors,[]);
    console.log('Agent switch verified in Electron');
  } finally {
    await gateway?.close();
    await app?.close();
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('cognix-agent-switch-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
  }
}

verify().catch(error => {console.error(error.stack);process.exitCode=1;});

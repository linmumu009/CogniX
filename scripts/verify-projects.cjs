'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const fromTestProject = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTestProject('playwright');
const {expect} = fromTestProject('playwright/test');
const before = process.argv.includes('--before');
const replySourceOnly = process.argv.includes('--reply-source-only');
async function main() {
  const temporaryDirectory = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temporaryDirectory,'cognix-section05-'));
  const log = path.join(profile,'calls.jsonl');
  await fs.mkdir(path.join(profile,'harnesses'));
  await fs.copyFile(process.execPath,path.join(profile,'harnesses','node.exe'));
  for (const harness of ['codex','qwen']) {
    const dir = path.join(profile,'harnesses',harness);
    await fs.mkdir(dir);
    const source = fixture.toString()+'\nfixture('+JSON.stringify(harness)+','+JSON.stringify(log)+');';
    await fs.writeFile(path.join(dir,'launch.cjs'),source);
  }
  function fixture(harness,log) {
    const fs = require('node:fs'),args = process.argv.slice(2);
    if (args.includes('--version')) {console.log(harness+(harness==='qwen' ? ' 0.28.6' : ' 1.0.0')); return;}
    let prompt = '';
    process.stdin.setEncoding('utf8').on('data',s => prompt += s).on('end',() => {
      const n = !fs.existsSync(log) ? 1 : fs.readFileSync(log,'utf8').trim().split('\n').length+1;
      fs.appendFileSync(log,JSON.stringify({harness,prompt,args,cwd:process.cwd()})+'\n');
      const text = 'QA_REPLY_'+n;
      if (harness==='codex') {
        console.log(JSON.stringify({type:'thread.started',thread_id:'session-'+n}));
        console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));
      } else {
        const resume = args.indexOf('--resume');
        const session = resume === -1 ? 'session-'+n : args[resume+1];
        console.log(JSON.stringify({type:'assistant',session_id:session,message:{content:[{type:'text',text}]}}));
        console.log(JSON.stringify({type:'result',subtype:'success',result:text}));
      }
    });
  }
  const packaged = process.env.COGNIX_REVIEW_EXE;
  const launch = () => _electron.launch({executablePath:packaged || path.join(root,'build/electron-45.6.0/electron.exe'),
    args:[...(packaged ? [] : [root]),'--user-data-dir='+profile],timeout:30000});
  let app,win;
  const errors = [];
  const btn = (label) => win.getByRole('button',{name:label,exact:true});
  async function open() {
    app = await launch();
    win = await app.firstWindow();
    win.on('pageerror', e => errors.push(String(e)));
    await expect(win.locator('#toggleSidebarTools')).toBeVisible();
  }
  async function enter(name) {
    await require('./sidebar-actions-fixture.cjs').revealSidebarActions(win);
    await win.locator('#openProjects').click();
    await win.locator('#projectPicker').selectOption({label:name});
    await btn('进入项目对话').click();
    await expect(win.locator('#composerProject span')).toHaveText(name);
    await expect(win.locator('#projectsDialog')).toHaveCount(0);
  }
  async function openContext(checkEmpty = false) {
    const oldControl = win.locator('#pickProjectContext');
    if (await oldControl.isVisible()) {
      if (checkEmpty) await expect(oldControl).toHaveAccessibleName(/未选择/);
      await oldControl.click();
    } else {
      await win.locator('#composerProject').click();
      const entry = btn('选择本轮上下文');
      if (checkEmpty) await expect(entry).toHaveAttribute('title',/未选择/);
      await entry.click();
    }
  }
  async function chooseBoth(checkEmpty) {
    await openContext(checkEmpty);
    await btn('预览共享资料 · brief.txt').click();
    await expect(win.locator('.project-context-preview')).toContainText('SHARED_FILE_05');
    for (const name of ['项目指令','共享资料 · brief.txt']) await win.getByRole('checkbox',{name,exact:true}).check();
    await btn('应用到本轮').click();
    await expect(win.locator('#attachments .file-chip')).toHaveCount(2);
  }
  async function send(q,n) {
    await win.locator('#prompt').fill(q);
    await btn('发送消息').click();
    await expect(win.locator('.message.assistant .message-content').last()).toHaveText('QA_REPLY_'+n,{timeout:18000});
    // Text can arrive before the bridge exits and the desktop records outputs.
    await expect(win.locator('#composer')).toHaveAttribute('data-running','false');
    await expect(win.locator('.message.assistant .message-content').last()).not.toHaveClass(/\blive\b/);
  }
  try {
    await open();
    const ids = await win.evaluate(async() => {
      const api = window.cognix;
      let s = await api.projectsChange({type:'create',name:'研究组',instructions:'ONLY_A_RULE',memory:'PRIVATE_A_MEMORY'});
      const a = s.projects[0].id;
      const file = await api.librarySave({kind:'text',format:'txt',name:'brief.txt',text:'SHARED_FILE_05'});
      await api.projectsChange({type:'linkMaterial',projectId:a,materialId:file.id});
      await api.projectsChange({type:'personalMemory',text:'PERSONAL_05'});
      s = await api.projectsChange({type:'create',name:'归档组',instructions:'ONLY_B_RULE'});
      return {a,b:s.projects[1].id};
    });
    await enter('研究组');
    await chooseBoth(); await send('first 05',1);
    if (before) await btn('保存为项目来源').click();
    else {
      await btn('更多回复操作').click();
      await win.getByRole('menuitem',{name:'保存为项目来源',exact:true}).click();
    }
    await expect(win.locator('#notice')).toContainText('保存到');
    await btn('重试回复').click(); await btn('重试').click();
    await expect(win.locator('.message.assistant .message-content').last()).toHaveText('QA_REPLY_2');
    await expect(win.locator('.message.assistant .message-content').last()).not.toHaveClass(/\blive\b/);
    await win.locator('#newChat').click();
    await win.locator('#pickHarness').click();
    await win.locator('.provider-row').filter({hasText:'Qwen Code'}).click();
    await win.locator('#modal .switch-native').click();
    await chooseBoth(true); await send('second 05',3);
    await openContext();
    await win.getByRole('checkbox',{name:/回答来源/}).check();
    await btn('应用到本轮').click();
    await send('use saved answer',4);
    await enter('归档组');
    await openContext();
    await expect(win.getByRole('checkbox')).toHaveCount(2);
    await expect(win.getByRole('checkbox',{checked:true})).toHaveCount(0);
    await btn('取消').click();
    await send('clean B',5);
    await app.close(); app=null; await open();
    await expect(win.locator('#composerProject span')).toHaveText('归档组');
    await enter('研究组');
    const snap = win.locator('.message.user').last().getByRole('button',{name:/回答来源/});
    await snap.click(); await expect(win.locator('.attachment-text')).toHaveText('QA_REPLY_1');
    await btn('查看来源回答').click();
    await expect(win.locator('#answerPreview')).toBeHidden();
    await expect(win.locator('.message.assistant .message-content')).toHaveText('QA_REPLY_1');
    await expect(win.locator('#messages .message-source-target')).toBeFocused();
    if (replySourceOnly) {
      const calls = (await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
      assert.match(calls[3].prompt,/QA_REPLY_1/);
      assert.deepEqual(errors,[]);
      console.log('PASS: save the reply as a project source, attach it in a new turn, restart and return to the original reply.');
      return;
    }
    const selectedRow = win.locator('#sessions .session-row:has(.session-open[aria-current=page])');
    await expect(selectedRow).toHaveAttribute('data-project-id',ids.a);
    const sourceId = await selectedRow.getAttribute('data-chat-id');
    await selectedRow.locator('.session-menu').click();
    const move = win.locator('#workspaceMenu').getByRole('menuitem',{name:'移动到项目…',exact:true});
    await expect(move).toBeVisible();
    await win.evaluate(() => renderSidebar());
    await expect(move).toBeVisible();
    await move.click();
    await win.locator('#modal').getByRole('button',{name:'归档组',exact:true}).click();
    await expect(win.locator('#sessions .session-row[data-chat-id="'+sourceId+'"][data-project-id="'+ids.b+'"] .session-open'))
      .toHaveAttribute('aria-current','page');
    await send('first after move',6);
    await btn('重试回复').first().click();
    await expect(win.getByRole('checkbox',{name:/研究组/})).toBeVisible();
    await btn('重试').click();
    await expect(win.locator('#modal')).toHaveJSProperty('open',true);
    await btn('取消').click();
    const calls = (await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(calls.length,6);
    for(const call of calls.slice(0,3)) {
      assert.match(call.prompt,/ONLY_A_RULE/); assert.match(call.prompt,/SHARED_FILE_05/);
      assert.doesNotMatch(call.prompt,/PRIVATE_A_MEMORY|PERSONAL_05|ONLY_B_RULE/);
      assert.equal(path.basename(call.cwd),ids.a);
    }
    assert.equal(calls[0].harness,'codex'); assert.equal(calls[2].harness,'qwen');
    assert.match(calls[3].prompt,/QA_REPLY_1/);
    assert.equal(calls[4].cwd,calls[5].cwd); assert.equal(path.basename(calls[4].cwd),ids.b);
    assert.equal(calls[4].prompt,'clean B'); assert.equal(calls[5].prompt,'first after move');
    assert.ok(!calls[5].args.some(s=>s==='resume' || s.includes('session-')));
    assert.deepEqual(errors,[]);
    console.log('PASS: two harnesses, six captured CLI requests, shared material/instructions, project and personal opt-in, answer version recall after restart, distinct working directories, move and retry confirmation.');
  } catch (error) {
    if (errors.length) console.error('Renderer errors:',errors);
    throw error;
  } finally {
    if (app) await app.close().catch(()=>{});
    if (path.dirname(await fs.realpath(profile))===temporaryDirectory && path.basename(profile).startsWith('cognix-section05-')) {
      await fs.rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}
main().catch(e => {console.error(e);process.exitCode=1;});

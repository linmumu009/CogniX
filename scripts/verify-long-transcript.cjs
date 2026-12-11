'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {startProviderFixture} = require('./provider-fixture.cjs');
const {png} = require('./attachment-fixtures.cjs');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const baseline = process.argv.includes('--before');
const output = path.join(root,'build','qa-long-transcript');
const prefix = baseline ? 'before' : 'after';
const wait = {timeout:45000};
const rounds = 360;

function history() {
  const messages = [];
  let parentId = null;
  for (let i=1;i<=rounds;i++) {
    const id = 'q-'+i, reply = 'a-'+i, at = Date.UTC(2026,10,3+Math.floor(i/40),2);
    const code = 'delivery/report_'+i+'_version_with_a_long_identifier_2026_12_08_windows_x64.json';
    const text = [
      '## 复核记录 '+i,
      '检查窗口边界、目录与来源。样本仅用于读取性能验证。'.repeat(3),
      '- 第一步：读取清单。\n  - 保留待复核事项。\n- 第二步：核对表格。',
      '| 文件 | 状态 | 记录 |\n| --- | --- | --- |\n| `'+code+'` | 已核对 | W'+i+' |',
      '```text\n'+(code+' '.repeat(2)).repeat(3)+'\n'+(code+'\n').repeat(3)+'```',
      ...(i===19 ? ['![延迟读取图](timeline-preview.png)\n\nLAZY-IMAGE-019'] : []),
      i===7 ? '很早的精确命中 READ-ANCHOR-007' : '本轮结果已汇总。',
    ].join('\n\n');
    messages.push({id,parentId,role:'user',text:'检查工作记录 '+i,startedAt:at},
      {id:reply,parentId:id,role:'assistant',text,status:'done',harness:'codex',startedAt:at,finishedAt:at+3400,
        timeline:[{type:'status',text:'已读取测试清单',at:at+500}],
        ...(i===19 && {artifacts:[{id:'report-image',name:'timeline-preview.png',path:'timeline-preview.png'}]})});
    parentId=reply;
  }
  messages.push({id:'a-7-other',parentId:'q-7',role:'assistant',harness:'codex',status:'done',text:'保留的旧分支 READ-ANCHOR-ALT'});
  return {id:'long',title:'长对话基准档案',harness:'codex',model:'',draft:'',headId:parentId,messages,updated:Date.now()-60000};
}

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-long-read-'));
  let app, window, release;
  const stream = new Promise(resolve => {release=resolve;});
  const gateway = await startProviderFixture('openai-responses','v1',async progress => {
    progress('LIVE-BEGIN');
    await stream;
    for(let i=1;i<=30;i++) {
      progress(' LIVE-FRAGMENT-'+i+'：正在核对同一组工作记录。'.repeat(6));
      await new Promise(resolve => setTimeout(resolve,24));
    }
  },'LIVE-COMPLETE，流式验收完成。');
  try {
    const old = history(), codex = path.join(profile,'codex');
    const fresh = {id:'fresh',title:'空白基准',harness:'codex',draft:'',headId:null,messages:[],updated:Date.now()};
    await Promise.all([fs.mkdir(output,{recursive:true}),fs.mkdir(codex),
      fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:fresh.id,chats:[fresh,old]})),
      fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({firstConnectionConfigured:true,
        language:'zh-CN',theme:'dark',hotkey:'',notifications:false,tray:false,pet:false,motion:'reduced'}))]);
    await fs.writeFile(path.join(codex,'config.toml'),[
      'model = "'+gateway.model+'"','model_provider = "fixture"','[model_providers.fixture]',
      'name = "Long transcript fixture"','base_url = "'+gateway.baseUrl+'"',
      'env_key = "COGNIX_LONG_TOKEN"','wire_api = "responses"','',
    ].join('\n'));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [process.env.COGNIX_REVIEW_APP || root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:45000,
      env:{...process.env,CODEX_HOME:codex,COGNIX_LONG_TOKEN:gateway.apiKey}});
    const page = await app.firstWindow();
    window = await app.browserWindow(page);
    await window.evaluate(win => win.setContentSize(1280,910));
    const errors = [];
    page.on('pageerror',error => errors.push(error.message));
    const open = id => page.locator('#sessions [data-chat-id="'+id+'"] .session-open').click();
    const frame = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const shot = name => window.evaluate(async (win,filename) => {
      const image = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      if (image.isEmpty()) throw new Error('Empty renderer screenshot');
      await process.getBuiltinModule('node:fs/promises').writeFile(filename,image.toPNG());
    },path.join(output,prefix+'-'+name+'.png'));
    const stats = {rounds,openedMs:[],searchMs:[]};
    const prompt = page.locator('#prompt'), finder = page.locator('#chatFindInput');
    const historical = page.locator('#message-a-7');
    const thread = page.locator('#thread');
    const offset = () => historical.evaluate(el => el.getBoundingClientRect().top-document.getElementById('thread').getBoundingClientRect().top);
    const time = async work => {const start=performance.now();await work();await frame();return Math.round(performance.now()-start);};
    await expect(page.locator('#startup')).toBeHidden(wait);
    await expect.poll(() => page.evaluate(() => typeof availability !== 'undefined' && availability.get('codex')?.available),wait).toBe(true);
    for (let i=0;i<3;i++) {
      await open('fresh');
      stats.openedMs.push(await time(async () => {
        await open('long');await expect(thread.locator('.message').last()).toBeVisible(wait);
      }));
      await thread.focus();await page.keyboard.press('Control+End');
      if (!i) await shot('recent');
      if (!i && !baseline) {
        const rail = page.getByRole('navigation',{name:'对话轮次'});
        const markers = rail.getByRole('button');
        const preview = rail.getByRole('tooltip');
        const current = rail.locator('[aria-current=true]');
        await expect(markers).toHaveCount(rounds);
        await expect(current).toHaveAccessibleName(/跳到第 360 轮/);
        await expect(preview).toBeHidden();
        await shot('turn-nav');
        await current.hover();
        await expect(preview).toContainText('检查工作记录 360');
        await expect(preview).toContainText('复核记录 360');
        await shot('turn-nav-preview');
        await page.mouse.move(680,90);
        await expect(preview).toBeHidden();
        assert.equal(await page.locator('#message-q-1').count(),0,'hovering mounted a transcript segment');

        await current.focus();
        await current.press('Home');
        await expect(markers.first()).toBeFocused();
        await expect(preview).toContainText('检查工作记录 1');
        await markers.first().press('ArrowDown');
        await expect(markers.nth(1)).toBeFocused();
        await expect(preview).toContainText('检查工作记录 2');
        await page.keyboard.press('Escape');
        await expect(preview).toBeHidden();
        await markers.nth(1).press('Enter');
        await expect(page.locator('#message-q-2')).toBeFocused();
        await expect(current).toHaveAccessibleName(/跳到第 2 轮/);
        assert.ok(await thread.locator('.message').count()<=48,'jumping mounted more than one segment');
        await markers.nth(3).click();
        await expect(page.locator('#message-q-4')).toBeFocused();
        await expect(current).toHaveAccessibleName(/跳到第 4 轮/);
        await thread.focus();await page.keyboard.press('Control+End');
      }
      await page.keyboard.press('Control+f');
      stats.searchMs.push(await time(async () => {
        await finder.fill('READ-ANCHOR-007');
        await expect(historical.locator('mark')).toBeVisible(wait);
      }));
      if (!i) await shot('search');
      await finder.press('Escape');
    }
    stats.mountedOnSearch=await page.locator('#messages .message').count();
    await thread.focus();await page.keyboard.press('Control+End');
    stats.mountedOnOpen=await page.locator('#messages .message').count();

    await prompt.fill('请生成一份用于验证的连续回复。');await prompt.press('Enter');
    const running = page.locator('#messages .assistant[data-state=pending]');
    await expect(running).toContainText('LIVE-BEGIN',wait);
    await page.keyboard.press('Control+f');
    await finder.fill('READ-ANCHOR-007');
    await expect(historical.locator('mark')).toBeVisible(wait);
    await finder.press('Escape');await frame();
    const reading = await offset();
    await page.evaluate(() => {
      window.measureStream = true;
      window.measuredFrameGaps=[];
      let previous=performance.now();
      const tick = time => {
        window.measuredFrameGaps.push(Math.max(0,time-previous));previous=time;
        if (window.measureStream) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const start = performance.now();release();
    await expect(page.locator('#composer')).toHaveAttribute('data-running','false',wait);
    stats.streamMs=Math.round(performance.now()-start);
    await frame();
    stats.streamFrames=await page.evaluate(() => {
      window.measureStream=false;
      return window.measuredFrameGaps.map(x=>Math.round(x)).sort((a,b)=>a-b);
    });
    stats.readingDriftPx=Math.round(Math.abs((await offset())-reading)*100)/100;
    await shot('stream-while-reading');
    await thread.focus();await page.keyboard.press('Control+End');
    await expect(page.locator('#messages .assistant').last()).toContainText('LIVE-COMPLETE',wait);
    await expect(page.locator('#threadBottom')).toBeHidden();
    if (!baseline) {
      const older = page.locator('[data-direction=older].thread-history-page');
      const newer = page.locator('[data-direction=newer].thread-history-page');
      const find = async (query,row) => {
        await page.keyboard.press('Control+f');await finder.fill(query);
        await expect(row.locator('mark')).toBeVisible(wait);
        await finder.press('Escape');
      };
      assert.ok(stats.mountedOnOpen<=48 && stats.mountedOnSearch<=48,'Long history mounted more than one segment');
      await older.press('Enter');
      await expect(thread.locator('.message:focus')).toHaveCount(1);
      await newer.press('Enter');
      await expect(thread.locator('.message:focus')).toHaveCount(1);
      await find('READ-ANCHOR-ALT',page.locator('#message-a-7-other'));
      const turnNav = page.getByRole('navigation',{name:'对话轮次'});
      const seventh = turnNav.getByRole('button',{name:/跳到第 7 轮/});
      await seventh.hover();
      await expect(turnNav.getByRole('tooltip')).toContainText('保留的旧分支');
      await page.locator('#message-a-7-other').getByRole('button',{name:'上一版本'}).press('Enter');
      await expect(historical.getByRole('button',{name:'下一版本'})).toBeFocused();
      await seventh.hover();
      await expect(turnNav.getByRole('tooltip')).toContainText('复核记录 7');
      await page.mouse.move(680,90);
      await page.keyboard.press('F6');
      await expect(thread.locator('.assistant').last()).toBeFocused();
      await expect(thread.locator('.assistant').last()).toContainText('LIVE-COMPLETE');

      const imageReply = page.locator('#message-a-19');
      await app.evaluate(({ipcMain}) => {
        globalThis.layoutPreviewCalls=0;
        const imageReady=new Promise(resolve => {globalThis.releaseLayoutPreview=resolve;});
        ipcMain.removeHandler('artifact:preview');
        ipcMain.handle('artifact:preview',(_event,id) => {
          if (id!=='report-image') return {};
          globalThis.layoutPreviewCalls++;
          return imageReady;
        });
      });
      await find('LAZY-IMAGE-019',imageReply);
      const image = imageReply.getByRole('button',{name:/延迟读取图/});
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => app.evaluate(() => globalThis.layoutPreviewCalls),wait).toBe(1);
      await expect(image).toContainText('正在读取图片');
      const imageOffset = () => image.evaluate(el=>el.getBoundingClientRect().top);
      await frame();const beforeImage=await imageOffset();
      await app.evaluate((_electron,base64) => globalThis.releaseLayoutPreview({preview:{kind:'image',dataUrl:'data:image/png;base64,'+base64}}),png);
      await expect(image.locator('img')).toBeVisible(wait);
      await frame();stats.imageDriftPx=Math.abs((await imageOffset())-beforeImage);
      assert.ok(stats.imageDriftPx<=2,'Delayed image moved the reading position');
      await shot('loaded-image');
      const rich = imageReply.getByRole('region',{name:'text',exact:true});
      const code = await rich.evaluate(node => {node.scrollLeft=120;return node.scrollLeft;});
      assert.ok(code>0,'Wide code did not scroll within the reply');
      await expect(imageReply.getByRole('table')).toBeVisible();

      await page.locator('#message-a-19').getByRole('button',{name:'重试回复'}).click();
      await page.locator('#modal').getByRole('button',{name:'重试',exact:true}).click();
      await expect(thread.locator('.assistant').last()).not.toHaveAttribute('data-id','a-19',wait);
      await expect(thread.locator('.assistant').last()).toHaveAttribute('data-state','done',wait);
      await thread.locator('.assistant').last().getByRole('button',{name:'上一版本'}).press('Enter');
      await expect(imageReply.getByRole('button',{name:'下一版本'})).toBeFocused();
    }
    stats.pageErrors=errors;
    await fs.writeFile(path.join(output,prefix+'-metrics.json'),JSON.stringify(stats,null,2));
    console.log(JSON.stringify({...stats,streamFrames:stats.streamFrames.length,slowestFrame:stats.streamFrames.at(-1)}));
    assert.deepEqual(errors,[]);
    assert.ok(stats.readingDriftPx<=2,'Live output changed the reading position');
  } finally {
    release();await window?.dispose();await app?.close();await gateway.close();
    const target = await fs.realpath(profile);
    if (path.dirname(target)===temp && path.basename(target).startsWith('cognix-long-read-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:5});
  }
}

verify().catch(error => {console.error(error);process.exitCode=1;});

'use strict';
const {revealSidebarActions} = require('./sidebar-actions-fixture.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {taskProvider} = require('./task-provider-fixture.cjs');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const baseline = process.argv.includes('--baseline');
const visual = baseline || process.argv.includes('--visual');
const wait = {timeout:35000};

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-v17-'));
  const home = path.join(profile,'codex-home');
  const gateway = await taskProvider();
  let app,page;
  const task = () => page.locator('#taskDialog');
  const schedules = () => page.locator('#scheduleDialog');
  const btn = (name,where) => where.getByRole('button',{name,exact:true});
  const field = name => schedules().getByLabel(name,{exact:true});
  const modelCall = name => expect.poll(() => gateway.counts.get(name) || 0,wait);
  async function viewport(theme,fontSize,width,height) {
    await page.evaluate(prefs => window.cognix.desktop.update(prefs),{theme,fontSize});
    await expect(page.locator('html')).toHaveAttribute('data-color-theme',theme);
    const window = await app.browserWindow(page);
    try {
      await window.evaluate((win,args) => win.setContentSize(...args),[width,height]);
      await expect.poll(() => window.evaluate(win => win.webContents.getZoomFactor())).toBeCloseTo(fontSize==='extra-large' ? 13.5/10.5 : 1,5);
    } finally {await window.dispose();}
  }
  async function shot(name) {
    if (!visual) return;
    const output = path.join(root,'build','visual-v17');
    await fs.mkdir(output,{recursive:true});
    const window = await app.browserWindow(page);
    try {
      await window.evaluate(async (win,filename) => {
        const img = await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (img.isEmpty()) throw new Error('No visible frame');
        await process.getBuiltinModule('node:fs/promises').writeFile(filename,img.toPNG());
      },path.join(output,(baseline?'before-':'')+name+'.png'));
    } finally {await window.dispose();}
  }
  async function createWeekly() {
    await btn('新建计划任务',schedules()).click();
    await field('任务名称').fill('每周整理项目进度');
    await field('任务指令').fill(baseline?'TASKCASE_BRIEF':'TASKCASE_SCHEDULE');
    await field('频率').selectOption('weekly');
    await field('星期').selectOption('4');
    await field('当地时间').fill('09:30');
    await field('时区').fill('UTC');
    await field('模型连接').selectOption('v17-local');
    await field('连接中的模型').selectOption(gateway.model);
  }
  try {
    await fs.mkdir(home);
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      theme:'light',language:'zh-CN',motion:'reduced',fontSize:'standard',tray:false,pet:false,hotkey:'',notifications:false}));
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe?[]:[root]),'--user-data-dir='+profile],env:{...process.env,CODEX_HOME:home},timeout:35000});
    page = await app.firstWindow();
    const errors=[];
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('html')).toHaveAttribute('data-window-kind','main',wait);
    await viewport('light','standard',1240,820);
    await page.evaluate(data => window.cognix.providers.save(data),{
      id:'v17-local',name:'本机验收连接',protocol:'openai-responses',baseUrl:gateway.baseUrl,apiKey:gateway.apiKey,
      models:[{id:gateway.model,name:gateway.model}]});
    await revealSidebarActions(page);
    await page.locator('#openTasks').click();
    await expect(task()).toBeVisible();
    if (!baseline) {
      await task().locator('.task-filter[data-filter=waiting]').press('Enter');
      await expect(task().locator('.task-center-empty')).toContainText('暂无运行记录');
    }
    await shot('01-inbox-empty');
    await page.keyboard.press('Escape');
    await page.locator('#openSchedules').click();
    await createWeekly();
    await shot('02-weekly-editor');
    await btn('创建并启用',schedules()).click();
    await expect(schedules().getByRole('heading',{name:'每周整理项目进度',exact:true})).toBeVisible(wait);
    await shot('03-schedule-details');
    if (baseline) {
      console.log('Captured current CogniX inbox, weekly editor and plan details.');
      return;
    }
    await verifyV17({page,task,schedules,btn,field,viewport,shot,modelCall,errors});
  } finally {
    try {await app?.close();} finally {await gateway.close();}
    const directory = await fs.realpath(profile);
    if (path.dirname(directory)===temp && path.basename(directory).startsWith('cognix-v17-'))
      await fs.rm(directory,{recursive:true,force:true,maxRetries:5});
  }
}

async function verifyV17({page,task,schedules,btn,field,viewport,shot,modelCall,errors}) {
  const taskFilter = name => task().locator('.task-filter[data-filter='+name+']');
  const next = () => schedules().locator('.schedule-next').filter({hasText:'下次执行'});
  const history = () => schedules().locator('.schedule-history');
  const edit = () => btn('编辑',schedules());
  await expect(next()).toContainText('09:30');
  await expect(next()).toContainText('UTC');
  await expect(history()).toContainText('尚无运行记录');
  const search = field('搜索计划任务');
  await search.fill('找不到的计划');
  await expect(schedules().locator('.schedule-empty')).toContainText('没有符合条件的计划');
  await expect(search).toBeFocused();
  await search.fill('每周');
  await expect(schedules().locator('.schedule-item[aria-current=true]')).toContainText('每周整理项目进度');

  await edit().press('Enter');
  await expect(field('任务名称')).toBeFocused();
  await viewport('dark','extra-large',740,610);
  await field('频率').selectOption('once');
  await expect(field('日期')).toBeVisible();
  await expect(field('星期')).toBeHidden();
  await field('频率').selectOption('weekly');
  await expect(field('星期')).toHaveValue('4');
  await field('当地时间').fill('10:00');
  await field('时区').fill('Region/Test');
  await btn('保存更改',schedules()).press('Enter');
  const error = schedules().locator('#scheduleFormError');
  await expect(error).toContainText('无法识别该时区',wait);
  await expect(error).toBeFocused();
  await expect(btn('保存更改',schedules())).toBeInViewport({ratio:1});
  await expect(field('时区')).toHaveValue('Region/Test');
  await expect(field('当地时间')).toHaveValue('10:00');
  await shot('04-save-error-dark-130');
  await field('时区').fill('UTC');
  await btn('保存更改',schedules()).press('Enter');
  await expect(next()).toContainText('10:00',wait);
  await expect(search).toHaveValue('每周');
  await expect(edit()).toBeFocused();

  await field('筛选计划任务').selectOption('active');
  await btn('暂停',schedules()).press('Enter');
  await expect(next()).toContainText('暂停期间不执行',wait);
  await expect(field('筛选计划任务')).toHaveValue('paused');
  await expect(btn('立即运行',schedules())).toBeDisabled();
  await expect(btn('启用任务',schedules())).toBeFocused();
  await shot('05-paused-dark-130');
  await btn('启用任务',schedules()).press('Enter');
  await expect(next()).toContainText('10:00',wait);
  await viewport('light','standard',1240,820);
  await btn('立即运行',schedules()).click();
  await modelCall('SCHEDULE').toBe(2);
  await expect(history()).toContainText('运行中',wait);
  await expect(btn('查看进度',schedules())).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('#openSchedules')).toBeFocused();

  await expect(page.locator('#taskCount')).toContainText('1 待处理',wait);
  await page.locator('#openTasks').click();
  await expect(taskFilter('waiting')).toHaveAttribute('aria-pressed','true');
  const row = task().locator('.task-list-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('1 项待处理');
  await shot('06-inbox-attention');
  await row.press('Enter');
  await expect(task().locator('.task-step[data-state=waiting] summary')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await expect(taskFilter('waiting')).toHaveAttribute('aria-pressed','true');
  await row.press('Enter');
  await btn('允许本次',task()).press('Enter');
  await expect(task().locator('.task-meta')).toHaveAttribute('data-state','done',wait);
  await viewport('dark','extra-large',740,610);
  await btn('返回任务列表',task()).press('Enter');
  await expect(taskFilter('waiting')).toBeFocused();
  await expect(task().locator('.task-center-empty')).toContainText('没有待处理的请求');
  await taskFilter('finished').press('Enter');
  await expect(row).toContainText('已完成');
  await shot('07-inbox-finished-dark-130');
  await viewport('light','standard',1240,820);
  await page.keyboard.press('Escape');
  await expect(page.locator('#openTasks')).toBeFocused();

  await page.locator('#openSchedules').click();
  await expect(history()).toContainText('已完成');
  await expect(search).toHaveValue('每周');
  await shot('08-run-history');
  await btn('打开结果',schedules()).press('Enter');
  await expect(schedules()).toBeHidden();
  await expect(page.locator('#messages')).toContainText('SCHEDULE_FINISHED',wait);
  await page.locator('#messages .run-fold-toggle').press('Enter');
  await expect(page.locator('#messages').getByRole('button',{name:'运行记录',exact:true})).toBeVisible();
  expect(errors).toEqual([]);
  console.log('PASS: empty inbox, real pending approval, filtered detail return, schedule search and status, preserved edit on save error, next run, pause, and run result.');
}

verify().catch(error => {console.error(error);process.exitCode=1;});

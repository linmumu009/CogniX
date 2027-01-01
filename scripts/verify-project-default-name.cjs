'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {createRequire} = require('node:module');

const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');
const output = path.resolve(process.env.COGNIX_REVIEW_OUTPUT || path.join(root,'build/desktop-fixes-0.29/01'));
const executable = process.env.COGNIX_REVIEW_EXE && path.resolve(process.env.COGNIX_REVIEW_EXE);
const wait = {timeout:15000};

async function verify() {
  await fs.mkdir(output,{recursive:true});
  const outputDirectory = await fs.realpath(output);
  const profile = await fs.realpath(await fs.mkdtemp(path.join(outputDirectory,'profile-')));
  const errors = [];
  const checks = [];
  const screenshots = [];
  let app, page;
  const button = (target,name) => target.getByRole('button',{name,exact:true});
  const add = () => button(page,'添加项目');
  const manager = () => page.locator('#projectsDialog');
  const editor = title => page.getByRole('dialog',{name:title,exact:true});
  const nameField = target => target.getByRole('textbox',{name:'项目名称',exact:true});
  const projectPath = target => target.locator('.project-path');
  const projects = () => page.evaluate(async () => (await window.cognix.projectsList()).projects);

  async function open() {
    app = await _electron.launch({executablePath:executable || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(executable ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+profile],timeout:30000});
    page = await app.firstWindow();
    page.on('pageerror',error => errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden(wait);
    await expect(add()).toBeVisible(wait);
    assert.equal(await app.evaluate(({app}) => app.getPath('userData')),profile);
    await app.evaluate(({BrowserWindow}) => {
      const [window] = BrowserWindow.getAllWindows();
      window.unmaximize();
      window.setContentSize(1200,760);
    });
  }

  async function choose(target,folder) {
    // Substitute the native picker response. Real-path resolution, approval and saving use the desktop IPC handlers.
    await app.evaluate(({dialog},folder) => {
      dialog.showOpenDialog = async (_window,options) => {
        if (!options.properties.includes('openDirectory')) throw new Error('Expected a directory picker');
        dialog.showOpenDialog.called = true;
        return {canceled:folder === null,filePaths:folder === null ? [] : [folder]};
      };
    },folder);
    await button(target,'选择目录…').click();
    await expect.poll(() => app.evaluate(({dialog}) => dialog.showOpenDialog.called),wait).toBe(true);
  }

  async function shot(name) {
    const destination = path.join(outputDirectory,name+'.png');
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const window = await app.browserWindow(page);
    try {
      await window.evaluate(async (window,file) => {
        const image = await window.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty Electron capture: '+file);
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },destination);
    } finally { await window.dispose(); }
    screenshots.push(path.basename(destination));
  }

  try {
    const chineseName = '研究 项目';
    const otherName = '评审 资料.v2';
    const longName = '长'.repeat(79) + '😀资料';
    const work = path.join(profile,'测试目录');
    const first = path.join(work,chineseName);
    const second = path.join(first,otherName);
    const long = path.join(work,longName);
    const unapproved = path.join(work,'未选择');
    await Promise.all([second,long,unapproved].map(folder => fs.mkdir(folder,{recursive:true})));
    const [firstPath,secondPath,longPath,driveRoot] = await Promise.all([
      first,second,long,path.parse(profile).root,
    ].map(folder => fs.realpath(folder)));
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      firstConnectionConfigured:true,theme:'light',language:'zh-CN',motion:'reduced',hotkey:'',tray:false,pet:false,notifications:false,
    }));
    await open();

    const create = editor('新建项目');
    const name = nameField(create);
    const submit = button(create,'创建项目');
    await add().click();
    await expect(name).toBeFocused();
    await expect(submit).toBeDisabled();
    await name.fill(' \u3000 ');
    await expect(submit).toBeDisabled();
    await name.press('Enter');
    await expect(create).toBeVisible();
    await choose(create,null);
    await expect(name).toHaveValue(' \u3000 ');
    await expect(projectPath(create)).toHaveText('尚未选择');
    await expect(submit).toBeDisabled();
    assert.deepEqual(await projects(),[]);
    await button(create,'取消').click();
    await expect(add()).toBeFocused();
    checks.push('Empty or whitespace-only name without directory stays blocked; picker and form cancellation do not create a project.');

    await add().click();
    await choose(create,first + path.sep);
    await expect(projectPath(create)).toHaveText(firstPath);
    await expect(name).toHaveValue(chineseName);
    await expect(submit).toBeEnabled();
    await shot('01-sidebar-default-name');
    await submit.click();
    const created = button(page.locator('#history-projects'),chineseName);
    await expect(create).toBeHidden();
    await expect(created).toBeFocused();
    await shot('02-sidebar-created');
    const [sidebarProject] = await projects();
    assert.equal(sidebarProject.name,chineseName);
    assert.equal(sidebarProject.directory,firstPath);
    checks.push('Sidebar creates with the Chinese folder name and canonical directory while preserving interior spaces and handling a trailing separator.');

    const management = manager();
    await require('./sidebar-actions-fixture.cjs').revealSidebarActions(page);
    await page.locator('#openProjects').click();
    await button(management,'新建项目').click();
    await name.fill(' \u3000 ');
    await choose(create,first);
    await expect(name).toHaveValue(chineseName);
    await choose(create,second);
    await expect(projectPath(create)).toHaveText(secondPath);
    await expect(name).toHaveValue(otherName);
    await shot('03-management-updated-name');
    await choose(create,null);
    await expect(projectPath(create)).toHaveText(secondPath);
    await expect(name).toHaveValue(otherName);
    await button(create,'清除目录').click();
    await expect(name).toHaveValue('');
    await expect(submit).toBeDisabled();
    checks.push('In management, a whitespace-only name becomes the folder name; replacing a folder updates the suggestion, cancelling preserves it, and clearing removes it.');

    const manual = '手动命名';
    await name.fill(' ' + manual + ' ');
    await choose(create,first);
    await expect(projectPath(create)).toHaveText(firstPath);
    await expect(name).toHaveValue(' ' + manual + ' ');
    await name.fill('');
    await expect(submit).toBeDisabled();
    await choose(create,second);
    await expect(name).toHaveValue(otherName);
    await name.fill(' ' + manual + ' ');
    await choose(create,first);
    await expect(projectPath(create)).toHaveText(firstPath);
    await expect(name).toHaveValue(' ' + manual + ' ');
    await shot('04-management-custom-name');
    await button(create,'清除目录').click();
    await expect(name).toHaveValue(' ' + manual + ' ');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(management.locator('.project-overview h3')).toHaveText(manual);
    const manualProject = (await projects()).find(project => project.name === manual);
    assert.equal(manualProject.directory,'');
    checks.push('An explicitly filled or edited name survives directory replacement and clearing; manual creation without a directory still works.');

    await button(management,'新建项目').click();
    await choose(create,driveRoot);
    await expect(projectPath(create)).toHaveText(driveRoot);
    await expect(name).toHaveValue('');
    await expect(submit).toBeDisabled();
    await shot('05-drive-root');
    await choose(create,long);
    await expect(projectPath(create)).toHaveText(longPath);
    await expect(name).toHaveValue('长'.repeat(79));
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(management.locator('.project-overview h3')).toHaveText('长'.repeat(79));
    const longProject = (await projects()).find(project => project.directory === longPath);
    assert.equal(longProject.name,'长'.repeat(79));
    checks.push('A Windows drive root has no suggested name; an overlong folder suggestion is truncated without saving a partial Unicode character.');

    await management.locator('#projectPicker').selectOption(sidebarProject.id);
    await button(management,'项目设置').click();
    const settings = editor('项目设置');
    const savedName = nameField(settings);
    const save = button(settings,'保存项目设置');
    await choose(settings,second);
    await expect(projectPath(settings)).toHaveText(secondPath);
    await expect(savedName).toHaveValue(chineseName);
    await shot('06-edit-keeps-name');
    await savedName.fill(' \u3000 ');
    await choose(settings,first);
    await expect(projectPath(settings)).toHaveText(firstPath);
    await expect(savedName).toHaveValue(' \u3000 ');
    await expect(save).toBeDisabled();
    await savedName.fill(chineseName);
    await choose(settings,second);
    await expect(projectPath(settings)).toHaveText(secondPath);
    await save.click();
    await expect(settings).toBeHidden();
    await expect(management.locator('.project-overview .project-path')).toHaveText(secondPath);
    await assert.rejects(page.evaluate(directory => window.cognix.projectsChange({type:'create',name:'未获授权',directory}),unapproved),/文件夹选择器/);
    await assert.rejects(page.evaluate(() => window.cognix.projectsChange({type:'create',name:'  '})),/请输入有效的项目名称/);
    checks.push('Editing a saved project never autofills its name; the existing name and directory approval rules remain active.');

    await button(management,'关闭项目与 Space').click();
    const chatFolder = page.locator('#pickFolder');
    await chatFolder.click();
    await expect(chatFolder).toHaveAttribute('title',secondPath);
    await expect(chatFolder.locator('#folderName')).toHaveText(otherName);
    checks.push('The existing chat folder picker still receives and applies a directory path.');

    await app.close();
    app = null;
    await open();
    const persisted = await projects();
    assert.equal(persisted.length,3);
    assert.deepEqual(persisted.find(project => project.id === sidebarProject.id),{...sidebarProject,directory:secondPath});
    assert.deepEqual(persisted.find(project => project.id === manualProject.id),manualProject);
    assert.deepEqual(persisted.find(project => project.id === longProject.id),longProject);
    assert.deepEqual(errors,[]);
    checks.push('All three projects and their directory bindings persist after a full app restart; no renderer errors.');
    const runtime = await app.evaluate(({app}) => ({version:app.getVersion(),electron:process.versions.electron,platform:process.platform}));
    const result = {build:executable ? 'portable' : 'source',...runtime,checks,screenshots};
    await fs.writeFile(path.join(outputDirectory,'results.json'),JSON.stringify(result,null,2)+'\n');
    console.log('PASS: '+checks.length+' checks, '+screenshots.length+' Windows Electron screenshots in '+outputDirectory);
  } finally {
    if (app) await app.close().catch(() => {});
    const target = await fs.realpath(profile);
    if (path.dirname(target) === outputDirectory && path.basename(target).startsWith('profile-')) {
      await fs.rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:200});
    }
  }
}

verify().catch(error => {console.error(error);process.exitCode = 1;});

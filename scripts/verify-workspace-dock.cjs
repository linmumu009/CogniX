'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
const root=path.resolve(__dirname,'..');
const load=createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=load('playwright');
const {expect}=load('playwright/test');
const output=path.join(root,'build','qa-workspace-dock');
const draft='切换工作区时保留的草稿\n第二行也要保留。';

function seed(id,name,projectId,cwd) {
  const messages=[];
  for (let i=1;i<=16;i++) {
    messages.push({id:id+'q'+i,parentId:messages.at(-1)?.id || null,role:'user',text:'核对项目记录第 '+i+' 轮。'});
    const text=i===7 ? '查看 [打开主要文件](src/shared.txt#L37) 或 [打开备份文件](backup/shared.txt)，或查看 [项目源码目录](src/)。' :
      '记录第 '+i+' 轮。\n\n这段回复用于验证文件栏缩放时的阅读停留位置。打开差异或终端后，可以回到原有段落。'.repeat(2);
    messages.push({id:id+'a'+i,parentId:messages.at(-1).id,role:'assistant',harness:'codex',status:'done',text});
  }
  return {id,title:name,harness:'codex',scene:'work',projectId,cwd,headId:messages.at(-1).id,updated:Date.now(),messages,draft};
}

async function verify() {
  const temp=await fs.realpath(os.tmpdir());
  const profile=await fs.mkdtemp(path.join(temp,'cognix-dock-'));
  const data=path.join(profile,'data');
  const projects=[path.join(profile,'Project-A'),path.join(profile,'Project-B')];
  let app,window;
  try {
    await fs.mkdir(data);await fs.mkdir(output,{recursive:true});
    for (const [index,cwd] of projects.entries()) {
      await fs.mkdir(path.join(cwd,'src'),{recursive:true});await fs.mkdir(path.join(cwd,'backup'));
      const git=(...args)=>execFileSync('git',args,{cwd,windowsHide:true});
      git('init','-q','-b','main');
      const original=Array.from({length:160},(_,line)=>`Project ${index+1} · original · ${line+1}`);
      const filename=path.join(cwd,'src','shared.txt');
      await fs.writeFile(filename,original.join('\n')+'\n');
      await fs.writeFile(path.join(cwd,'backup','shared.txt'),`Project ${index+1} · backup copy\n`);
      git('add','.');git('-c','user.name=QA','-c','user.email=qa@localhost','commit','-qm','initial');
      original[36]=`Project ${index+1} · changed line 37`;
      await fs.writeFile(filename,original.join('\n')+'\n');
    }
    await fs.writeFile(path.join(data,'desktop-navigation.json'),JSON.stringify({language:'zh-CN',theme:'dark',tray:false,
      notifications:false,pet:false,hotkey:'',motion:'reduced',firstConnectionConfigured:true}));
    const exe=process.env.COGNIX_REVIEW_EXE;
    const runtime=process.platform==='darwin' ?
      'electron-45.6.0-darwin-'+process.arch+'/Electron.app/Contents/MacOS/Electron' : 'electron-45.6.0/electron.exe';
    app=await _electron.launch({executablePath:exe || path.join(root,'build',runtime),
      args:[...(exe ? [] : [root]),'--force-device-scale-factor=1','--user-data-dir='+data],timeout:45000,
      env:{...process.env,CODEX_HOME:path.join(profile,'codex')}});
    const page=await app.firstWindow();window=await app.browserWindow(page);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await expect(page.locator('#startup')).toBeHidden({timeout:45000});
    const makeProject=async (directory,name) => {
      await app.evaluate(({dialog},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});},directory);
      return page.evaluate(async name=>{
        const folder=await window.cognix.chooseDirectory();
        state.projectCatalog=await window.cognix.projectsChange({type:'create',name,directory:folder});
        return state.projectCatalog.projects.find(row=>row.name===name).id;
      },name);
    };
    const chats=[];
    for (const [i,cwd] of projects.entries()) chats.push(seed('dock-'+i,'验收项目 '+(i+1),await makeProject(cwd,'项目 '+(i+1)),cwd));
    await page.evaluate(async chats=>{state.chats.unshift(...chats);openChat(chats[0].id);await save(true);},chats);
    const dock=page.locator('#workspaceDialog'), canvas=page.locator('#canvas'), prompt=page.locator('#prompt');
    const separator=page.locator('#previewDivider'), code=dock.locator('.wb-code:visible');
    const control=id=>page.locator('#'+id);
    const tab=(id)=>dock.locator('[data-workspace-tab="'+id+'"]');
    const message=id=>page.locator('#message-'+id+'a7');
    const jump=async id=>message(id).evaluate(el=>el.scrollIntoView({block:'start'}));
    const offset=id=>message(id).evaluate(el=>el.getBoundingClientRect().top-document.getElementById('thread').getBoundingClientRect().top);
    const width=()=>separator.getAttribute('aria-valuenow').then(Number);

    async function resize(w,h) {
      await window.evaluate((win,size)=>{win.setMinimumSize(360,360);win.setContentSize(...size);},[w,h]);
      await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(w);
    }
    async function shot(name) {
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await window.evaluate(async (win,file)=>{
        const image=await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
        if (image.isEmpty()) throw new Error('Empty workbench screenshot');
        await process.getBuiltinModule('node:fs/promises').writeFile(file,image.toPNG());
      },path.join(output,name+'.png'));
    }

    await resize(1410,960);
    const tool=async id=>{await control('workbenchAdd').click();await control('wbTool-'+id).click();};
    const first=tab('file:src/shared.txt');
    await control('openWorkbench').click();
    await expect(tab('summary')).toHaveAttribute('aria-selected','true');
    await expect(dock.getByRole('tab')).toHaveCount(1);
    await expect(dock.locator('.wb-summary')).toContainText('子智能体');
    await shot('00-summary');
    await control('closeWorkbench').click();
    await jump('dock-0');
    const at=await offset('dock-0');
    const source=message('dock-0').getByRole('button',{name:'打开主要文件'});
    await source.press('Enter');
    await expect(dock).toBeVisible();
    await expect(canvas).toHaveAttribute('data-preview-mode','split');
    await expect(first).toHaveAttribute('aria-selected','true');
    await expect(code.locator('[aria-current=location]')).toContainText('Project 1 · changed line 37');
    await expect(code).toBeFocused();
    await expect(first).toHaveAttribute('title',new RegExp('Project-A/src/shared.txt'));
    await expect(prompt).toHaveValue(draft);
    await shot('01-file-from-reply');

    const from=await width();
    await separator.press('ArrowLeft');
    assert.ok(await width()>from);
    const box=await separator.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+100);await page.mouse.down();
    await page.mouse.move(box.x-70,box.y+100,{steps:8});await page.mouse.up();
    await expect.poll(width).toBeGreaterThan(from+50);
    await expect.poll(async()=>Math.abs((await offset('dock-0'))-at)).toBeLessThanOrEqual(2);
    await expect(prompt).toHaveValue(draft);

    await message('dock-0').getByRole('button',{name:'打开备份文件'}).click();
    await expect(code).toContainText('Project 1 · backup copy');
    await expect(dock.locator('.wb-file-tab')).toHaveCount(2);
    await first.click();
    await expect(code.locator('[aria-current=location]')).toContainText('changed line 37');
    await code.evaluate(el=>{el.scrollTop=el.scrollHeight/2;});
    const codeScroll=await code.evaluate(el=>el.scrollTop);
    assert.ok(codeScroll>0);
    await first.press('ArrowRight');
    await expect(tab('file:backup/shared.txt')).toBeFocused();
    await first.click();
    await expect.poll(()=>code.evaluate(el=>el.scrollTop)).toBe(codeScroll);
    const second=tab('file:backup/shared.txt');
    const order=()=>dock.getByRole('tab').evaluateAll(nodes=>nodes.map(n=>n.dataset.workspaceTab));
    const primary=['summary','file:src/shared.txt','file:backup/shared.txt'];
    await expect.poll(order).toEqual(primary);
    await first.dragTo(second);
    await expect.poll(order).toEqual([primary[0],primary[2],primary[1]]);
    await first.press((process.platform==='darwin' ? 'Meta' : 'Control')+'+Shift+ArrowLeft');
    await expect.poll(order).toEqual(primary);
    await tab('summary').click();await first.click();
    await expect.poll(()=>code.evaluate(el=>el.scrollTop)).toBe(codeScroll);
    await control('closeWorkbench').click();await control('openWorkbench').click();
    await expect(first).toHaveAttribute('aria-selected','true');
    await expect.poll(()=>code.evaluate(el=>el.scrollTop)).toBe(codeScroll);
    const switchChat=id=>page.evaluate(id=>openChat(id),id);
    await switchChat('dock-1');
    await expect(dock).toBeHidden();
    await expect(dock.locator('.wb-file-tab')).toHaveCount(0);
    await switchChat('dock-0');
    await expect(first).toHaveAttribute('aria-selected','true');
    await expect.poll(order).toEqual(primary);
    await expect.poll(()=>code.evaluate(el=>el.scrollTop)).toBe(codeScroll);
    await second.press('Delete');
    await expect.poll(order).toEqual(primary.slice(0,2));
    await jump('dock-0');
    await source.click();
    await expect.poll(order).toEqual(primary.slice(0,2));
    await expect(code.locator('[aria-current=location]')).toHaveAttribute('data-line','37');
    await dock.locator('.wb-file-preview:visible .wb-file-more summary').click();
    await dock.getByRole('button',{name:'在 Git 查看差异',exact:true}).click();
    await expect(tab('git')).toHaveAttribute('aria-selected','true');
    await expect(dock.locator('.git-line.added')).toContainText('Project 1 · changed line 37');
    await shot('02-git-diff');

    await control('expandAnswerPreview').click();
    await expect(canvas).toHaveAttribute('data-preview-mode','full');
    await expect(prompt).toBeHidden();
    await expect(dock.locator('.git-line.added')).toBeVisible();
    await shot('03-full-width');
    await control('expandAnswerPreview').click();
    await expect(canvas).toHaveAttribute('data-preview-mode','split');
    await expect(prompt).toHaveValue(draft);
    await tool('terminal');
    await expect(dock.getByRole('button',{name:'新建终端'})).toBeVisible();
    await tool('outputs');
    await expect(dock.locator('.wb-output-list')).toContainText('暂无成果');
    await control('closeWorkbench').click();
    await expect(dock).toBeHidden();
    await expect(prompt).toHaveValue(draft);

    const project=page.locator(`[data-history-key="project:${chats[1].projectId}"]`);
    if (await project.getAttribute('aria-expanded')==='false') await project.click();
    await page.locator('#sessions [data-chat-id="dock-1"] .session-open').click();
    await expect(dock).toBeHidden();
    await jump('dock-1');
    await message('dock-1').getByRole('button',{name:'打开主要文件'}).click();
    await expect(first).toHaveAttribute('title',new RegExp('Project-B/src/shared.txt'));
    await expect(code).toContainText('Project 2 · changed line 37');
    await expect(code).not.toContainText('Project 1');
    await expect(dock.locator('.wb-file-tab')).toHaveCount(1);
    await page.evaluate(()=>window.cognix.desktop.update({theme:'light'}));
    await expect(page.locator('html')).toHaveAttribute('data-color-theme','light');
    await resize(570,880);
    await expect(canvas).toHaveAttribute('data-preview-mode','compact');
    await expect(separator).toBeHidden();
    await shot('04-narrow-project-b');
    await first.press('Escape');
    await expect(dock).toBeHidden();
    await expect(prompt).toHaveValue(draft);
    await expect(message('dock-1').getByRole('button',{name:'打开主要文件'})).toBeFocused();
    await resize(1410,960);
    await message('dock-1').getByRole('button',{name:'项目源码目录'}).click();
    await expect(tab('files')).toHaveAttribute('aria-selected','true');
    await expect(dock.locator('[data-file-path="src"]')).toHaveAttribute('aria-expanded','true');
    await expect(dock.locator('[data-file-path="src/shared.txt"]')).toBeVisible();
    await expect(dock.locator('.wb-file-tab')).toHaveCount(1);
    assert.deepEqual(errors,[]);
    console.log('PASS: dock and keyboard/pointer resize, reply file line, same-name paths and project isolation, diff, terminal and outputs, full and narrow modes, preserved draft/read position.');
  } finally {
    await window?.dispose();await app?.close();
    const target=await fs.realpath(profile);
    if (path.dirname(target)===temp && path.basename(target).startsWith('cognix-dock-'))
      await fs.rm(target,{recursive:true,force:true,maxRetries:6});
  }
}

verify().catch(error=>{console.error(error);process.exitCode=1;});

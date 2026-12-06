'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createRequire}=require('node:module');
const root=path.resolve(__dirname,'..');
const req=createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron}=req('playwright'),{expect}=req('playwright/test');

async function verify() {
  const base=await fs.realpath(os.tmpdir());
  const profile=await fs.mkdtemp(path.join(base,'cognix-vault-view-'));
  const exe=process.env.COGNIX_REVIEW_EXE;
  const secret='COGNIX_PRIVATE_VIEW_17';
  const password='钥匙🔥Aa Bb ';
  let app;
  try {
    const original={id:'protected-fixture',title:'机密 A',draft:'',harness:'codex',headId:'reply2',messages:[
      {id:'q',parentId:null,role:'user',text:secret},
      {id:'reply1',parentId:'q',role:'assistant',status:'done',text:'First private branch'},
      {id:'reply2',parentId:'q',role:'assistant',status:'done',text:'Second private branch'},
    ]};
    const side={id:'side-fixture',title:'旁聊 B',draft:'',harness:'codex',headId:null,sideChat:{chatId:original.id,replyId:'reply2'},messages:[]};
    await fs.writeFile(path.join(profile,'conversations.json'),JSON.stringify({version:2,selected:side.id,chats:[original,side]}));
    app=await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe?[]:[root]),'--user-data-dir='+profile],timeout:30000});
    const win=await app.firstWindow(), errors=[];
    win.on('pageerror',e=>errors.push(e.message));
    const read=win.locator('#vaultReadOnly');
    const pass=win.locator('#vaultPassword'),confirm=win.locator('#vaultConfirmPassword'),submit=win.locator('#vaultSubmit');
    const row=id=>win.locator('.session-row[data-chat-id="'+id+'"]');
    async function view() {
      await win.locator('#desktopSettings').click();await win.locator('#preference-category-data').click();
      await win.locator('#preferencesPrivacy').click();
      await win.locator('#privacyVault').click();await win.locator('#vaultList [data-action=view]').click();
    }
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main');
    await row(original.id).locator('.session-menu').click();await win.locator('#vaultLockChat').click();
    await pass.fill('🔥'.repeat(7));await confirm.fill('🔥'.repeat(7));await submit.click();
    await expect(win.locator('#vaultBody [role=alert]')).toContainText('至少 8');
    await pass.fill(password);await confirm.fill(password.trim());await submit.click();
    await expect(win.locator('#vaultBody [role=alert]')).toContainText('不同');
    await confirm.fill(password);await submit.click();
    await expect.poll(async () => {
      try {return await win.evaluate(() => window.CognixVault.has('protected-fixture') && !document.documentElement.style.visibility);}catch {return false;}
    },{timeout:20000}).toBe(true);
    await expect(row(original.id)).toHaveCount(0);
    await row(side.id).locator('.session-open').click();
    await expect(win.locator('#sideChatSource')).toContainText('受保护');
    await expect(win.locator('#sideChatSource button')).toHaveCount(0);
    await win.locator('#prompt').fill('@机密');
    await expect(win.locator('#mentions')).not.toContainText(original.title);
    await win.locator('#prompt').fill('');
    await win.locator('#searchChats').click();await win.locator('#globalSearchInput').fill(secret);
    await expect(win.locator('#modalBody .session-search-result')).toHaveCount(0);
    await win.locator('#closeModal').click();
    await view();
    await pass.fill(password.toLowerCase());await submit.click();
    await expect(win.locator('#vaultBody [role=alert]')).not.toBeEmpty({timeout:10000});
    await expect(read).toHaveCount(0);
    await pass.fill(password);await submit.click();await expect(read).toContainText(secret);
    await expect(read).toContainText('Second private branch');
    await read.locator('[data-direction="-1"]').click();await expect(read).toContainText('First private branch');
    const main=await app.browserWindow(win);
    await main.evaluate(browser=>browser.hide());
    await expect(read).toHaveCount(0);await expect(win.locator('#vaultBody')).not.toContainText(secret);
    await main.evaluate(browser=>browser.show());
    await view();await pass.fill(password);await submit.click();await expect(read).toContainText(secret);
    await main.evaluate(browser=>browser.minimize());
    await expect(read).toHaveCount(0);
    await main.evaluate(browser=>browser.restore());await main.dispose();
    for (const notification of ['lock-screen','suspend']) {
      await view();await pass.fill(password);await submit.click();await expect(read).toContainText(secret);
      await app.evaluate(({powerMonitor},event)=>powerMonitor.emit(event),notification);
      await expect(read).toHaveCount(0);
    }
    await view();await pass.fill(password);await submit.click();await expect(read).toContainText('Second private branch');
    await win.locator('#vaultClose').click();
    await expect(read).toHaveCount(0);await expect(win.locator('#vaultBody')).not.toContainText(secret);
    assert.deepEqual(errors,[]);
    console.log('PASS: Unicode and case-sensitive passphrases, protected mentions/search/side-chat, branch selection, native hide/minimize, close and simulated power lock/suspend notifications.');
  } finally {
    await app?.close().catch(()=>{});
    if (path.dirname(profile)===base && path.basename(profile).startsWith('cognix-vault-view-'))
      await fs.rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:100});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

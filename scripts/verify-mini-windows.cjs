'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname,'..');
const load = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = load('playwright');
const {expect} = load('playwright/test');

// Exit 1 reports a product assertion. Exit 2 reports missing interactive
// desktop evidence; such a run can never label focus or occlusion verified.
async function verify() {
  assert.equal(process.platform,'win32');
  const exe = process.env.COGNIX_REVIEW_EXE || path.join(root,'build/electron-45.6.0/electron.exe');
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp,'cognix-mini-'));
  const args = [...(process.env.COGNIX_REVIEW_EXE ? [] : [root]),'--user-data-dir='+profile];
  const failed = new Set(), limited = new Set(), retainedForeground = [];
  let app, mini, main, peer, probeStarted=false;
  const handles={main:'0',peer:'0',mini:'0'};
  const action=(page,type)=>page.evaluate(type=>window.cognix.desktop.action({type}),type);
  const kind=(page,name)=>expect(page.locator('html')).toHaveAttribute('data-window-kind',name,{timeout:15000});
  async function native(page,cb,arg) {
    const win = await app.browserWindow(page);
    try {return await win.evaluate(cb,arg);}
    finally {await win.dispose();}
  }
  async function identify(page,role) {
    handles[role]=await native(page,win=>win.getNativeWindowHandle().readBigUInt64LE().toString());
    if (probeStarted) await command('handles '+[handles.main,handles.peer,handles.mini].join(' '));
  }
  const command=line=>app.evaluate((_electron,input)=>globalThis.miniFixture.send(input),line);
  async function sample(stage,against='external') {
    const receipt=await command('sample '+against);
    const data=Object.fromEntries(receipt.split(' ').map(item=>item.split('=')));
    console.log(stage,receipt);
    return data;
  }
  async function acquire(stage) {
    const request=await command('external');
    console.log(stage,request);await delay(160);
    const s=await sample(stage+' before');
    if (s.input!=='1' || s.fg!=='external') {
      limited.add(stage+' lacked a foreground owned by the external test form (input='+s.input+', foreground='+s.fg+')');
      return false;
    }
    return true;
  }
  async function passive(stage,fn) {
    const owned=await acquire(stage);
    await command('arm');await fn();await delay(550);
    const s=await sample(stage+' after');
    if (owned && (s.stole==='1' || s.fg==='mini')) failed.add(stage+' activated Mini over the external foreground');
    if (owned && s.fg!=='external' && s.fg!=='mini') limited.add(stage+' foreground changed to '+s.fg);
    if (s.input==='1' && s.startForeign==='1' && s.sameForeground==='1' && s.switched==='0' && s.stole==='0')
      retainedForeground.push(stage+' (ordinary='+s.startOrdinary+')');
    else if (!owned) limited.add(stage+' could not confirm retention of the same foreign foreground');
  }
  async function stacking(stage,against) {
    const s=await sample(stage,against);
    assert.equal(s.visible,'1',stage+' must show Mini');assert.equal(s.iconic,'0',stage+' must restore Mini');
    assert.equal(s.normalTop,'0',stage+' control must be an ordinary window');
    assert.equal(s.overlap,'1',stage+' needs an actual overlap');
    if (s.top!=='1') {
      failed.add(stage+' lacks native WS_EX_TOPMOST');
      console.log('Win32 positive control',await command('control'));
    }
    if (s.enumerated!=='1') limited.add(stage+' Win32 did not enumerate both windows');
    else if (s.above!=='1') failed.add(stage+' normal window is above Mini in EnumWindows');
    if (s.hit===against) failed.add(stage+' normal window covers Mini at their shared center');
    else if (s.input!=='1' || s.hit!=='mini' || s.cloaked!=='0' || s.normalCloaked!=='0')
      limited.add(stage+' cannot observe unobstructed shared point (input='+s.input+', hit='+s.hit+', cloaked='+s.cloaked+'/'+s.normalCloaked+')');
  }
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({
      hotkey:'',tray:false,pet:false,notifications:false,windowsIntegration:false,
    }));
    app=await _electron.launch({executablePath:exe,args,timeout:30000});
    main=await app.firstWindow();await kind(main,'main');await identify(main,'main');
    const opened=app.waitForEvent('window');
    await action(main,'window');peer=await opened;await kind(peer,'window');await identify(peer,'peer');
    await app.evaluate(async (_electron,params)=>{
      const {spawn}=process.getBuiltinModule('node:child_process');
      const child=spawn('powershell.exe',['-NoProfile','-STA','-ExecutionPolicy','Bypass','-File',params.script,
        '-TestExecutable',params.exe,'-LaunchArgs',params.args],{windowsHide:true,stdio:['pipe','pipe','pipe']});
      const lines=process.getBuiltinModule('node:readline').createInterface({input:child.stdout});
      const output=lines[Symbol.asyncIterator]();
      let errors='';
      child.stderr.setEncoding('utf8').on('data',text=>{errors+=text;});
      async function read() {
        let timer;
        try {
          const reply=await Promise.race([output.next(),new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(new Error('Win32 observer timeout '+errors.slice(-600))),16000);
          })]);
          if (reply.done || reply.value?.startsWith('ERROR ')) throw new Error(reply.value || errors || 'Win32 observer exited');
          return reply.value;
        } finally {clearTimeout(timer);}
      }
      globalThis.miniFixture={child,send(line){child.stdin.write(line+'\n');return read();}};
      if (await read()!=='ready') throw new Error('Win32 observer failed to start');
    },{exe,args:args.map(arg=>'"'+arg+'"').join(' '),script:path.join(__dirname,'verify-mini-native.ps1')});
    probeStarted=true;await identify(peer,'peer');await command('align');
    await passive('first Mini from external process',async()=>{
      const pending=app.waitForEvent('window');
      await command('launch mini');mini=await pending;await kind(mini,'mini');await identify(mini,'mini');
    });
    await command('align');
    await stacking('Mini vs external normal window','external');
    const compactBounds=await native(mini,win=>win.getBounds());
    await native(peer,(win,bounds)=>win.setBounds({...win.getBounds(),x:bounds.x,y:bounds.y}),compactBounds);
    const beforePeer=await sample('before activating independent CogniX window','peer');
    const canActivatePeer=['main','peer','mini','external'].includes(beforePeer.fg) && beforePeer.input==='1';
    if (canActivatePeer)
      await native(peer,win=>win.focus());
    await delay(300);
    const afterPeer=await sample('after activating independent CogniX window','peer');
    if (afterPeer.fg!=='peer') limited.add(canActivatePeer ? 'independent CogniX window could not obtain foreground' :
      'independent CogniX activation skipped because no test window owned foreground');
    await stacking('Mini vs independent CogniX window','peer');
    await passive('while Mini remains visible',async()=>{});

    await native(mini,win=>win.close());
    await expect.poll(async()=>/visible=0/.test(await command('sample external'))).toBe(true);
    await passive('reopen hidden Mini',async()=>{
      await command('launch mini');
      await expect.poll(async()=>/visible=1/.test(await command('sample external'))).toBe(true);
    });
    await stacking('after hidden restore','external');
    await native(mini,win=>win.minimize());
    await expect.poll(async()=>/iconic=1/.test(await command('sample external'))).toBe(true);
    await passive('restore minimized Mini',async()=>{
      await command('launch mini');
      await expect.poll(async()=>/iconic=0/.test(await command('sample external'))).toBe(true);
    });
    await stacking('after minimized restore','external');
    const quickOwned=await acquire('explicit Quick Chat');
    await command('arm');
    await command('launch quick-chat');await kind(mini,'quick');await delay(350);
    const quick=await sample('explicit Quick Chat after');
    if (quickOwned && quick.fg!=='mini') failed.add('explicit Quick Chat failed to acquire foreground');
    if (quickOwned && quick.fg==='mini' && !await mini.evaluate(()=>document.activeElement?.id==='prompt'))
      failed.add('explicit Quick Chat failed to focus the composer');
    await command('align');
    await passive('Quick to Mini from external process',async()=>{
      await command('launch mini');await kind(mini,'mini');
    });
    await stacking('after Quick to Mini','external');
    console.log('Stable foreign foreground during passive Mini actions:',retainedForeground.length+'/5',retainedForeground.join('; '));
    if (limited.size) console.log('LIMITED:',[...limited].join('; '));
    if (failed.size) throw new Error([...failed].join('; '));
    if (limited.size) process.exitCode=2;
    else console.log('PASS: Native topmost, overlapping hit tests, foreground ownership/events, hide/minimize restores and Quick-to-Mini.');
  } finally {
    if (app) {
      if (probeStarted) await command('quit').catch(()=>{});
      await app.evaluate(()=>globalThis.miniFixture?.child.kill()).catch(()=>{});
      await app.close().catch(()=>{});
    }
    const resolved=await fs.realpath(profile);
    if (path.dirname(resolved)===temp && path.basename(resolved).startsWith('cognix-mini-'))
      await fs.rm(resolved,{recursive:true,force:true,maxRetries:6,retryDelay:100});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});

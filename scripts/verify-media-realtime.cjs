'use strict';

const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createRequire} = require('node:module');
const {snapshot,layout,fits,visual} = require('./media-visual-fixture.cjs');

const root = path.resolve(__dirname,'..');
const tests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = tests('playwright');
const {expect} = tests('playwright/test');

async function verify() {
  const base = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(base,'cognix-realtime-'));
  let app, page, mode = 'unsupported';
  const sessions = [];
  // The peer supplies synthesized audio and a deterministic model event stream.
  // Both peers negotiate real ICE/DTLS, RTP and a bidirectional data channel.
  const server = createServer(async (req,res) => {
    try {
      if (req.method === 'GET') {
        res.writeHead(200,{'content-type':'text/html'});res.end('<!doctype html><title>Audio isolation test</title>');return;
      }
      assert.equal(req.url,'/v1/realtime/calls');
      assert.equal(req.headers.authorization,'Bearer isolated-voice-test');
      const fields = await new Response(req,{headers:req.headers}).formData();
      sessions.push(JSON.parse(fields.get('session')));
      if (mode === 'unsupported') {res.writeHead(404);res.end();return;}
      if (mode === 'pending') return;
      const answer = await page.evaluate(async sdp => {
        const pc = new RTCPeerConnection();
        const ctx = new AudioContext();
        const oscillator = ctx.createOscillator();
        const dest = ctx.createMediaStreamDestination();
        oscillator.frequency.value = 440; oscillator.connect(dest); oscillator.start();
        await ctx.resume();
        window.voicePeer = {pc,events:[],ctx,oscillator};
        pc.addTrack(dest.stream.getAudioTracks()[0],dest.stream);
        pc.ondatachannel = e => {
          window.voicePeer.dc = e.channel;
          e.channel.onmessage = ev => window.voicePeer.events.push(JSON.parse(ev.data));
        };
        await pc.setRemoteDescription({type:'offer',sdp});
        const gathered = new Promise(resolve => {
          pc.addEventListener('icegatheringstatechange',() => {if (pc.iceGatheringState === 'complete') resolve();});
        });
        await pc.setLocalDescription(await pc.createAnswer());
        await Promise.race([gathered,new Promise(resolve => setTimeout(resolve,2500))]);
        return pc.localDescription.sdp;
      },fields.get('sdp'));
      res.writeHead(201,{'content-type':'application/sdp'});res.end(answer);
    } catch (error) {console.error(error);res.writeHead(500);res.end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const exe = process.env.COGNIX_REVIEW_EXE;
  const launch = async () => {
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile,'--use-fake-device-for-media-stream','--mute-audio'],timeout:30000});
    page = await app.firstWindow();
    await expect(page.locator('html')).toHaveAttribute('data-window-kind','main');
  };
  try {
    await fs.writeFile(path.join(profile,'desktop-navigation.json'),JSON.stringify({hotkey:'',tray:false}));
    await launch();
    await layout(app,page,{width:1240,height:820,theme:'light'});
    await app.evaluate(({dialog}) => {
      const original = dialog.showMessageBox.bind(dialog);
      globalThis.voiceConsent = [];
      dialog.showMessageBox = async (win,options) => {
        if (options?.title !== 'CogniX · 麦克风') return original(win,options);
        globalThis.voiceConsent.push(true);
        if (globalThis.holdDeviceConsent) {
          globalThis.holdDeviceConsent = false;
          return new Promise(resolve => {globalThis.finishDeviceConsent = () => resolve({response:0});});
        }
        return {response:globalThis.voiceConsent.length === 1 ? 1 : 0};
      };
    });
    await page.evaluate(route => window.cognix.providers.save(route),{id:'voice-test',name:'Realtime fixture',
      baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',model:'rtc-test',protocol:'openai-responses',
      apiKey:'isolated-voice-test',models:[{id:'rtc-test',name:'rtc-test'}]});
    await page.evaluate(() => {
      // Observe real capture tracks for the release assertion without replacing the media device.
      const acquire = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.voiceTracks = [];
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (window.noVoiceDevice) throw new DOMException('No fixture microphone','NotFoundError');
        const stream = await acquire(constraints);window.voiceTracks.push(...stream.getAudioTracks());return stream;
      };
    });
    const webURL = 'http://127.0.0.1:'+server.address().port+'/isolation';
    await page.evaluate(async url => {await save(true);await window.cognix.browser.open({chatId:selected().id,url});},webURL);
    await expect.poll(() => app.evaluate(({webContents},url) =>
      webContents.getAllWebContents().some(contents => contents.getURL() === url),webURL)).toBe(true);
    await page.bringToFront();
    await page.locator('#prompt').fill('仍可编辑的原文字草稿');
    await page.locator('#pickFiles').click();await page.locator('#openMedia').click();await page.locator('#openMediaRealtime').click();
    const pane = page.locator('#realtimeDialog'), button = name => pane.getByRole('button',{name,exact:true});
    await pane.locator('[data-media-provider]').selectOption('voice-test');
    await pane.locator('[data-media-model]').selectOption('rtc-test');
    await pane.getByLabel('通话音色').selectOption('cedar');
    await snapshot(app,page,'voice-ready');
    const noMic = () => page.evaluate(() => voiceTracks.every(track => track.readyState === 'ended'));
    await button('开始通话').click();
    await expect.poll(() => app.evaluate(() => voiceConsent.length)).toBe(1);
    await expect(button('开始通话')).toBeVisible();assert.equal(sessions.length,0);assert.ok(await noMic());
    if (visual) {
      await page.evaluate(() => {window.noVoiceDevice = true;});
      await button('开始通话').click();
      await expect(pane.locator('#realtimeStatus')).toContainText('找不到所选麦克风');
      await expect(pane.locator('.audio-activity')).toHaveAttribute('data-phase','error');
      await expect(button('开始通话')).toBeFocused();
      assert.equal(sessions.length,0);
      await snapshot(app,page,'voice-device-unavailable');
      await page.evaluate(() => {window.noVoiceDevice = false;});
    }
    // Close device identification before the consent decision returns. A
    // fresh identification must succeed even while the old approval is held.
    await app.evaluate(() => {globalThis.holdDeviceConsent = true;});
    const pendingButton = await button('识别音频设备').elementHandle();
    await button('识别音频设备').click();
    await expect.poll(() => app.evaluate(() => typeof globalThis.finishDeviceConsent)).toBe('function');
    await button('关闭').click();await expect(pane).toHaveCount(0);
    await expect(page.locator('#prompt')).toHaveValue('仍可编辑的原文字草稿');
    await page.locator('#pickFiles').click();await page.locator('#openMedia').click();await page.locator('#openMediaRealtime').click();
    await pane.getByLabel('通话音色').selectOption('cedar');
    await button('识别音频设备').click();
    const microphone = pane.locator('[data-media-input]');
    await expect.poll(() => microphone.locator('option').count()).toBeGreaterThan(1);
    await expect.poll(noMic).toBe(true);
    await expect.poll(() => page.evaluate(() => voiceTracks.length)).toBe(1);
    await app.evaluate(() => globalThis.finishDeviceConsent());
    await expect.poll(() => pendingButton.evaluate(button => button.disabled)).toBe(false);
    await pendingButton.dispose();
    assert.equal(await page.evaluate(() => voiceTracks.length),1);
    assert.ok(await noMic()); assert.equal(sessions.length,0);
    const deviceId = await microphone.locator('option').nth(1).getAttribute('value');
    await microphone.selectOption(deviceId);
    await expect(pane.locator('[data-media-output]')).toBeVisible();
    await button('开始通话').click();
    await expect(pane.locator('#realtimeStatus')).toContainText('HTTP 404');assert.ok(await noMic());
    mode = 'peer';await button('开始通话').click();
    await expect(pane.locator('#realtimeStatus')).toContainText('可以开始说话',{timeout:20000});
    if (visual) await expect(pane.locator('.audio-activity')).toHaveAttribute('data-phase','listening');
    await snapshot(app,page,'voice-listening');
    assert.equal(sessions.at(-1).audio.output.voice,'cedar');
    assert.equal(sessions.at(-1).audio.input.turn_detection.interrupt_response,true);
    assert.equal(sessions.at(-1).model,'rtc-test');
    assert.equal(await page.evaluate(() => voiceTracks.at(-1).getSettings().deviceId),deviceId);
    await expect.poll(() => page.evaluate(async () => {
      const stats = await voicePeer.pc.getStats();
      return [...stats.values()].some(stat => stat.type === 'inbound-rtp' && stat.kind === 'audio' && stat.packetsReceived > 0);
    })).toBe(true);
    await expect.poll(() => page.evaluate(() => {
      const audio = document.querySelector('#realtimeDialog audio');
      return Boolean(audio.srcObject?.getAudioTracks().length) && !audio.paused && audio.currentTime > 0;
    })).toBe(true);
    // A live microphone grant in the workbench must not grant the site in
    // the separate browser partition access to the same virtual device.
    const remotePermission = await app.evaluate(async ({webContents},url) => {
      const contents = webContents.getAllWebContents().find(w => w.getURL() === url);
      return contents.executeJavaScript(`(async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({audio:true});
          stream.getTracks().forEach(track => track.stop());return 'granted';
        } catch (error) {return error.name;}
      })()`,true);
    },webURL);
    assert.equal(remotePermission,'NotAllowedError');
    assert.equal(await page.evaluate(() => voiceTracks.at(-1).readyState),'live');
    if (visual) await layout(app,page,{width:740,height:610,theme:'dark',fontSize:'extra-large'});
    await button('静音麦克风').click();
    assert.equal(await page.evaluate(() => voiceTracks.at(-1).enabled),false);
    if (visual) {
      await expect(button('恢复麦克风')).toHaveAttribute('aria-pressed','true');
      await expect(pane.locator('.audio-activity')).toHaveAttribute('data-muted','true');
      await expect(pane.locator('.audio-activity')).toHaveAttribute('data-phase','muted');
      assert.ok(await fits(page,'#realtimeDialog .media-dock'));
      await snapshot(app,page,'voice-muted-dark');
    }
    await button('恢复麦克风').click();
    assert.equal(await page.evaluate(() => voiceTracks.at(-1).enabled),true);
    const emit = data => page.evaluate(event => voicePeer.dc.send(JSON.stringify(event)),data);
    const begin = async id => {
      await emit({type:'response.created',response:{id}});
      await emit({type:'output_audio_buffer.started',response_id:id});
      await expect(button('打断回答')).toBeEnabled();
    };
    await begin('turn-one');
    if (visual) {
      await expect(pane.locator('.audio-activity')).toHaveAttribute('data-phase','playing');
      await snapshot(app,page,'voice-reply-dark');
    }
    await button('打断回答').click();
    if (visual) {
      await expect(pane.locator('.audio-activity')).toHaveAttribute('data-phase','interrupted');
      await expect(button('结束通话')).toBeFocused();
      await snapshot(app,page,'voice-interrupted-dark');
    }
    await expect.poll(() => page.evaluate(() => voicePeer.events)).toEqual([
      {type:'response.cancel',response_id:'turn-one'},{type:'output_audio_buffer.clear'}]);
    await expect.poll(() => pane.locator('audio').evaluate(el => el.muted)).toBe(true);
    await begin('turn-two');
    await expect.poll(() => pane.locator('audio').evaluate(el => el.muted)).toBe(false);
    await emit({type:'input_audio_buffer.speech_started'});
    await expect(button('打断回答')).toBeDisabled();
    assert.equal(await pane.locator('audio').evaluate(el => el.muted),true);
    if (visual) {
      await expect(pane.locator('.audio-activity')).toHaveAttribute('data-phase','speaking');
      await snapshot(app,page,'voice-speaking-dark');
      await emit({type:'input_audio_buffer.speech_stopped'});
      await expect(pane.locator('.audio-activity')).toHaveAttribute('data-phase','listening');
    }
    await begin('turn-three');
    await emit({type:'response.output_audio_transcript.done',response_id:'turn-three',transcript:'实时语音本轮回复'});
    await expect(pane).toContainText('实时语音本轮回复');
    await button('结束通话').click();
    await expect.poll(noMic).toBe(true);
    if (visual) {
      await expect(pane.locator('.audio-activity')).toHaveAttribute('data-phase','ended');
      await expect(button('开始通话')).toBeFocused();
      await snapshot(app,page,'voice-ended-dark');
    }
    assert.equal(await pane.locator('audio').evaluate(el => el.srcObject),null);
    await page.evaluate(async () => {voicePeer.pc.close();voicePeer.oscillator.stop();await voicePeer.ctx.close();});
    mode = 'pending';await button('开始通话').click();
    await expect.poll(() => sessions.length).toBe(3);
    if (visual) {
      await expect(pane.locator('.audio-activity')).toHaveAttribute('data-phase','connecting');
      await snapshot(app,page,'voice-connecting-dark');
      await page.keyboard.press('Escape');
      await expect(page.locator('#pickFiles')).toBeFocused();
    } else await button('关闭').click();
    await expect.poll(noMic).toBe(true);
    await expect(page.locator('#prompt')).toHaveValue('仍可编辑的原文字草稿');
    await page.locator('#prompt').fill('通话结束后仍可输入');
    await app.close();app = null;await launch();
    await expect(page.locator('#prompt')).toHaveValue('通话结束后仍可输入');
    await expect(page.locator('#realtimeDialog')).toHaveCount(0);
    if (visual) {
      const opened = app.waitForEvent('window');
      await page.evaluate(() => window.cognix.desktop.action({type:'mini'}));
      const mini = await opened;
      await expect(mini.locator('html')).toHaveAttribute('data-window-kind','mini');
      await layout(app,mini,{width:360,height:310,theme:'dark',fontSize:'extra-large'});
      const trigger = mini.locator('#pickFiles');
      await trigger.focus();
      await mini.keyboard.press('Enter');
      await mini.locator('#openMedia').press('Enter');
      await expect(mini.locator('#openMediaRealtime')).toBeVisible();
      await mini.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await mini.keyboard.press('Enter');
      await mini.locator('#openMedia').press('Enter');
      await mini.locator('#openMediaRealtime').press('Enter');
      await expect(mini.getByRole('button',{name:'开始通话'})).toBeEnabled();
      assert.ok(await fits(mini,'#realtimeDialog .media-dock'));
      await snapshot(app,mini,'voice-mini-dark');
      await mini.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
    }
    console.log('PASS: consent denial and retry; closing pending device identification releases its grant and ignores late approval; fake microphone RTP, synthetic WebRTC audio, web tab denied microphone during the call, mute, manual cancel/clear and VAD interrupt, release on hangup/pending close, text draft after restart.');
  } finally {
    if (app) await app.close().catch(() => {});
    server.closeAllConnections();await new Promise(resolve => server.close(resolve));
    const target = await fs.realpath(profile);
    if (path.dirname(target) === base && path.basename(target).startsWith('cognix-realtime-')) {
      await fs.rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:150});
    }
  }
}
verify().catch(error => {console.error(error);process.exitCode = 1;});

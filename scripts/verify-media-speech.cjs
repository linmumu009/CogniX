'use strict';
const {chooseChatModel} = require('./model-picker-fixture.cjs');

const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const http = require('node:http');
const {once} = require('node:events');
const {createRequire} = require('node:module');
const {listVoices,synthesize} = require('../desktop/media-speech.cjs');
const {startProviderFixture} = require('./provider-fixture.cjs');
const {snapshot,layout,fits,visual} = require('./media-visual-fixture.cjs');
const root = path.resolve(__dirname,'..');
const fromTests = createRequire(path.resolve(process.env.COGNIX_PLAYWRIGHT_ROOT || root,'package.json'));
const {_electron} = fromTests('playwright');
const {expect} = fromTests('playwright/test');

async function verify() {
  const temp = await fs.realpath(os.tmpdir());
  const scratch = await fs.mkdtemp(path.join(temp,'cognix-speech-'));
  const profile = path.join(scratch,'profile');
  const phrase = '这是来自虚拟麦克风的一段录音。';
  const revised = '这段文字已经由用户修改，确认后才发送。';
  const voices = await listVoices();
  assert.ok(voices.length,'Install a Windows speech voice for this acceptance test');
  const chosen = voices.find(v => v.lang.startsWith('zh')) || voices[0];
  const fakeMic = path.join(scratch,'synthetic.wav');
  await fs.writeFile(fakeMic,await synthesize({voice:chosen.name,text:phrase.repeat(3)}));
  const transcriptRequests = [];
  let held = false, disconnected = false;
  const server = http.createServer(async (req,res) => {
    try {
      assert.equal(req.url,'/v1/audio/transcriptions');
      assert.equal(req.headers.authorization,'Bearer dictation-test-key');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const form = await new Response(Buffer.concat(chunks),{headers:{'content-type':req.headers['content-type']}}).formData();
      assert.equal(form.get('model'),'gpt-transcribe');
      const recorded = Buffer.from(await form.get('file').arrayBuffer());
      assert.equal(recorded.readUInt32BE(),0x1a45dfa3,'MediaRecorder should produce a WebM clip');
      transcriptRequests.push(recorded);
      if (held) {res.on('close',() => {disconnected = true;});return;}
      if (transcriptRequests.length === 1) {res.writeHead(503).end();return;}
      res.end(JSON.stringify({text:phrase}));
    } catch (error) {res.writeHead(500).end();console.error(error);}
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const chat = await startProviderFixture();
  let app,win;
  async function launch() {
    const exe = process.env.COGNIX_REVIEW_EXE;
    app = await _electron.launch({executablePath:exe || path.join(root,'build/electron-45.6.0/electron.exe'),
      args:[...(exe ? [] : [root]),'--user-data-dir='+profile,'--use-fake-device-for-media-stream',
        '--use-file-for-fake-audio-capture='+fakeMic],timeout:30000});
    win = await app.firstWindow();
    await expect(win.locator('html')).toHaveAttribute('data-window-kind','main');
  }
  async function openDictation() {
    await win.locator('#pickFiles').click();await win.locator('#openMedia').click();
    await win.locator('#openMediaDictation').click();
    await win.locator('[data-media-provider]').selectOption('dictation-test');
    await win.locator('[data-media-model]').selectOption('gpt-transcribe');
    await expect(win.locator('#dictationStart')).toBeEnabled();
  }
  const liveTracks = () => win.evaluate(() => window.clipTracks.filter(t => t.readyState === 'live').length);
  try {
    await launch();
    for (const draft of [
      {id:'dictation-test',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',apiKey:'dictation-test-key',model:'gpt-transcribe'},
      {id:'chat-test',baseUrl:chat.baseUrl,apiKey:chat.apiKey,model:chat.model},
    ]) {
      await win.evaluate(d => window.cognix.providers.save({...d,protocol:'openai-responses',models:[{id:d.model}]}),draft);
    }
    await app.close(); await launch();
    await layout(app,win,{width:1240,height:820,theme:'light'});
    await app.evaluate(({dialog}) => {
      const real = dialog.showMessageBox.bind(dialog);
      globalThis.dictationDecisions = [1,0,0,0,0,0];
      dialog.showMessageBox = async (owner,options) => {
        if (options?.title !== 'CogniX · 麦克风') return real(owner,options);
        return {response:globalThis.dictationDecisions.shift() ?? 1};
      };
    });
    await win.evaluate(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.clipTracks = [];
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (window.noTestMicrophone) throw new DOMException('No fixture microphone','NotFoundError');
        const stream = await original(constraints);
        window.clipTracks.push(...stream.getTracks());
        return stream;
      };
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        window.lastSpeechPlayer = this;
        return play.call(this);
      };
    });
    await chooseChatModel(win,'chat-test');
    await win.locator('#prompt').fill('既有文字。');
    await openDictation();
    await win.locator('#dictationStart').click();
    await expect(win.locator('#dictationStart')).toBeVisible();
    await expect(win.locator('#speechStatus')).toContainText(/麦克风|拒绝|取消/);
    await win.locator('#dictationCancel').click();
    assert.equal(await liveTracks(),0);assert.equal(transcriptRequests.length,0);
    await expect(win.locator('#prompt')).toHaveValue('既有文字。');
    await win.locator('#prompt').fill('可以继续打字。');
    await win.evaluate(() => {window.noTestMicrophone = true;});
    await openDictation();await win.locator('#dictationStart').click();
    await expect(win.locator('#speechStatus')).toContainText('找不到所选麦克风');
    if (visual) {
      await expect(win.locator('.audio-activity')).toHaveAttribute('data-phase','error');
      await snapshot(app,win,'dictation-device-unavailable');
    }
    await win.locator('#dictationCancel').click();
    await expect(win.locator('#prompt')).toHaveValue('可以继续打字。');
    assert.equal(transcriptRequests.length,0);
    await win.evaluate(() => {window.noTestMicrophone = false;});
    await openDictation();await win.locator('#dictationStart').click();
    await expect(win.locator('#dictationFinish')).toBeVisible();
    await expect(win.locator('#speechDialog')).toHaveCount(0);
    await expect(win.locator('#composer #dictationBar canvas')).toBeVisible();
    if (visual) await expect(win.locator('#dictationFinish')).toBeFocused();
    await expect.poll(liveTracks).toBe(1);
    await win.waitForTimeout(1300); // Record an actual interval from the virtual audio device.
    if (visual) {
      await expect(win.locator('.audio-clock')).toHaveText('0:01');
      await expect(win.locator('#dictationBar')).toHaveAttribute('data-phase','recording');
      await win.waitForTimeout(2500); // Capture a few seconds of synthesized speech in the meter.
    }
    await snapshot(app,win,'dictation-recording');
    await win.locator('#dictationFinish').click();
    await expect(win.locator('#dictationRetry')).toBeVisible();
    await expect(win.locator('#speechStatus')).toContainText('503');
    if (visual) {
      await layout(app,win,{width:740,height:610,theme:'dark',fontSize:'extra-large'});
      await expect(win.locator('#dictationRetry')).toBeFocused();
      assert.ok(await fits(win,'#dictationBar'));
      await snapshot(app,win,'dictation-retry-dark');
    }
    await expect.poll(liveTracks).toBe(0);
    await win.locator('#dictationRetry').click();
    await expect(win.locator('#prompt')).toHaveValue('可以继续打字。\n'+phrase);
    assert.equal(transcriptRequests.length,2);
    assert.ok(transcriptRequests[0].equals(transcriptRequests[1]),'Retry should submit the original recording');
    const audioEvidence = await win.evaluate(async raw => {
      const context = new OfflineAudioContext(1,16000,16000);
      const audio = await context.decodeAudioData(Uint8Array.from(raw).buffer);
      return {duration:audio.duration,nonSilent:audio.getChannelData(0).some(n => Math.abs(n)>0.005)};
    },Array.from(transcriptRequests[0]));
    assert.ok(audioEvidence.duration > 0.5 && audioEvidence.nonSilent,'The virtual microphone must carry synthetic speech');
    assert.equal(chat.requests.length,0,'Transcription must not send a chat message');
    await win.locator('#prompt').fill(revised);
    await win.locator('#send').click();
    await expect(win.locator('#messages')).toContainText('COGNIX-OK-1',{timeout:30000});
    assert.match(JSON.stringify(chat.requests[0].input),new RegExp(revised));
    assert.ok(!JSON.stringify(chat.requests[0].input).includes(phrase));

    await win.getByRole('button',{name:'更多回复操作',exact:true}).click();
    await win.getByRole('menuitem',{name:'朗读回答',exact:true}).click();
    await win.locator('#readAloudVoice').selectOption(chosen.name);
    await win.locator('#readAloudStart').click();
    await expect.poll(() => win.evaluate(() => (window.lastSpeechPlayer?.currentTime || 0)>0)).toBe(true);
    if (visual) {
      await expect(win.locator('.audio-activity')).toHaveAttribute('data-phase','playing');
      await snapshot(app,win,'read-aloud-dark');
    }
    await win.locator('#readAloudStop').click();
    assert.equal(await win.evaluate(() => window.lastSpeechPlayer.paused),true);
    await expect(win.locator('#prompt')).toBeEditable();

    await openDictation();await win.locator('#dictationStart').click();
    await expect(win.locator('#dictationFinish')).toBeVisible();
    if (visual) {
      await win.waitForTimeout(3900);
      await snapshot(app,win,'dictation-recording-dark');
      // Capture the bar at normal zoom too. Locator screenshots use unscaled CSS coordinates.
      await layout(app,win,{width:1240,height:820,theme:'dark'});
      await win.locator('#composer').screenshot({path:path.join(root,'build','qa-dictation-waveform.png')});
    }
    await win.locator('#dictationCancel').click();
    await expect.poll(liveTracks).toBe(0);
    assert.equal(transcriptRequests.length,2);
    held = true;
    await openDictation();await win.locator('#dictationStart').click();
    await expect(win.locator('#dictationFinish')).toBeVisible();
    await win.waitForTimeout(600);
    await win.locator('#dictationFinish').click();
    await expect.poll(() => transcriptRequests.length).toBe(3);
    await win.locator('#dictationCancel').click();
    await expect.poll(() => disconnected).toBe(true);
    await expect.poll(liveTracks).toBe(0);
    held = false;
    await win.locator('#prompt').fill('原草稿。');
    await openDictation();await win.locator('#dictationStart').click();
    await expect(win.locator('#dictationSend')).toBeEnabled();
    await win.waitForTimeout(800);
    await win.locator('#dictationSend').click();
    await expect(win.locator('#messages')).toContainText('COGNIX-OK-2',{timeout:30000});
    assert.equal(transcriptRequests.length,4);
    assert.ok(JSON.stringify(chat.requests[1].input).includes('原草稿。\\n'+phrase));
    await expect.poll(liveTracks).toBe(0);
    await win.locator('#prompt').fill('取消后留下的文字草稿。');
    await app.close();await launch();
    await expect(win.locator('#prompt')).toHaveValue('取消后留下的文字草稿。');
    await expect(win.locator('#speechDialog')).toHaveCount(0);
    assert.equal(chat.requests.length,2);
    console.log('PASS: denied microphone keeps draft editable; Windows-synthesized voice -> virtual Chromium microphone -> WebM -> controlled transcription; track release, same-audio retry, edit before real bundled Codex sends; native Windows voice WAV plays, stops, recording and pending upload cancel; inline send includes the draft and transcript once; restart preserves text.');
  } finally {
    if (app) await app.close().catch(() => {});
    await chat.close();
    await new Promise(resolve => {server.close(resolve);server.closeAllConnections();});
    const owned = await fs.realpath(scratch);
    if (path.dirname(owned) === temp && path.basename(owned).startsWith('cognix-speech-'))
      await fs.rm(owned,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
verify().catch(error => {console.error(error);process.exitCode=1;});

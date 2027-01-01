'use strict';

(() => {
  const t = (zh,en) => uiText(zh,en);
  const speechErrors = new Map([
    ['请选择支持录音转写的 OpenAI 兼容供应商和模型。','Select a compatible transcription provider and model.'],
    ['录音为空、格式不支持或超过 25 MB。','The clip is empty, unsupported, or larger than 25 MB.'],
    ['听写连接已变化，请重新选择。','The dictation connection changed. Select it again in Model settings.'],
    ['听写已取消。','Dictation was cancelled.'],['朗读已取消。','Read-aloud was cancelled.'],
    ['转写超时，可重试本次录音。','Transcription timed out. You can retry this recording.'],
    ['无法连接转写服务，请检查供应商地址和网络。','Check the transcription provider address and network connection.'],
    ['转写鉴权失败，请检查所选连接的密钥与模型权限。','Check the connection key and transcription model permissions.'],
    ['此连接或模型不支持录音转写，请选择支持 /audio/transcriptions 的模型。','Choose a model on a connection supporting /audio/transcriptions.'],
    ['转写结果过长。','The transcript is too long.'],
    ['服务没有返回文字，可重录或重试。','The service returned no text. Retry or record again.'],
    ['Windows 未能合成语音，请检查已安装的语音包或选择其他音色。','Windows could not synthesize speech. Check installed speech packs or select another voice.'],
    ['当前系统没有 Windows 本机朗读服务。','Windows speech synthesis is unavailable on this system.'],
    ['所选音色没有生成有效音频，可更换 Windows 音色重试。','The voice returned no usable audio. Try another Windows voice.'],
  ]);
  function errorText(error) {
    const message = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    const http = /^转写服务请求失败（HTTP (\d{3})）。$/.exec(message);
    if (http) return t(message,'The transcription service returned HTTP '+http[1]+'.');
    return speechErrors.has(message) ? t(message,speechErrors.get(message)) : CognixI18n.errorMessage(message);
  }
  let current;

  function stop(restoreFocus = false) {
    const s = current;
    if (!s) return;
    current = null;
    clearTimeout(s.timer);
    clearInterval(s.ticker);
    if (s.recorder?.state === 'recording') s.recorder.stop();
    if (s.kind === 'transcribe') window.CognixMedia.release('dictation');
    window.CognixMedia.release('devices');
    s.stopPlayback?.();
    if (s.requesting) window.cognix.media.cancel(s.requesting).catch(() => {});
    if (s.dialog.open) s.dialog.close();
    s.dialog.remove();
    if (restoreFocus && s.opener?.isConnected && !document.querySelector('dialog[open]')) s.opener.focus();
  }

  function panel(kind,title) {
    stop();
    if ($('modal').open) closeModal();
    const dialog = element('dialog',kind === 'transcribe' ? 'speech-dialog dictation-dialog' : 'speech-dialog');
    dialog.id = 'speechDialog';
    dialog.setAttribute('aria-labelledby','speechTitle');
    const head = element('div','modal-head');
    const heading = element('h2','',title);
    heading.id = 'speechTitle';
    head.append(heading,iconButton('x',t('关闭','Close'),'icon-btn',() => stop(true)));
    const body = element('div','speech-panel');
    const fields = element('fieldset');
    const activity = window.CognixMedia.activity('speechStatus');
    const actions = element('div','dialog-actions media-dock audio-dock');
    body.append(activity.panel,fields);
    dialog.append(head,body,actions);
    const opener = kind === 'transcribe' ? $('pickFiles') : document.activeElement;
    const s = {kind,dialog,fields,activity,actions,opener,requesting:false};
    current = s;
    dialog.addEventListener('cancel',event => {event.preventDefault();stop(true);});
    dialog.addEventListener('close',() => {if (current === s) stop(true);});
    document.body.append(dialog);
    dialog.showModal();
    return s;
  }

  function control(s,id,zh,en,action,primary = false,icon) {
    const el = button(t(zh,en),'dialog-btn'+(primary ? ' primary' : ''),action);
    if (icon) el.prepend(CognixIcon(icon));
    el.id = id;
    s.actions.append(el);
    return el;
  }

  function settings() {
    openProviderSettings({selectedId:'media:dictation'});
  }

  async function dictate(quick = false) {
    const chat = selected();
    if (!chat || window.CognixPrivacy?.settings.historyEnabled === false) {
      notice(t('请在可编辑的聊天草稿中开始听写。','Open an editable chat draft to dictate.'));
      return;
    }
    const s = panel('transcribe',t('听写','Dictation'));
    let selection, devices, recording, route;
    if (quick) {
      s.opener = $('dictate');
      s.dialog.classList.add('quick-dictation');
    }
    const cancel = control(s,'dictationCancel','取消','Cancel',() => stop(true));
    const record = control(s,'dictationStart','开始录音','Record',start,true,'microphone');
    const finish = control(s,'dictationFinish','结束并转写','Finish and transcribe',finishRecording,true,'stop');
    const retry = control(s,'dictationRetry','转写这段录音','Transcribe this recording',upload,true,'refresh');
    const configure = quick && control(s,'dictationSettings','听写设置','Dictation settings',() => {
      stop();
      settings();
    });
    const clock = element('time','audio-clock');
    clock.setAttribute('aria-hidden','true');
    s.activity.panel.append(clock);
    const labels = {
      loading:['正在准备','Getting ready','waveform'],
      idle:['准备录音','Ready to record','microphone'],
      opening:['麦克风授权','Microphone permission','microphone'],
      recording:['录音中','Recording','microphone'],
      stopping:['正在结束录音','Finishing the recording','stop'],
      uploading:['正在转写','Transcribing','waveform'],
      recorded:['录音已保留','Recording retained','check'],
      unavailable:['录音未能继续','Recording unavailable','alert'],
    };

    function stage(name,text,failed = false) {
      const focused = document.activeElement;
      s.stage = name;
      record.hidden = !['idle','recorded'].includes(name);
      record.disabled = !selection?.available();
      record.classList.toggle('primary',name !== 'recorded');
      finish.hidden = name !== 'recording';
      retry.hidden = name !== 'recorded';
      s.fields.disabled = !['idle','recorded'].includes(name);
      s.fields.hidden = quick || (s.fields.disabled && name !== 'loading');
      if (quick) configure.hidden = !failed && name !== 'recorded';
      const [zh,en,icon] = labels[failed && name === 'idle' ? 'unavailable' : name];
      s.activity.set(failed ? 'error' : name,t(zh,en),text,failed ? 'alert' : icon);
      clock.hidden = name !== 'recording';
      clearInterval(s.ticker);
      if (name === 'recording') {
        const started = performance.now();
        function tick() {
          const seconds = Math.floor((performance.now() - started)/1000);
          clock.textContent = Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
        }
        tick();s.ticker = setInterval(tick,250);
      }
      if ([record,finish,retry].includes(focused) || (focused === cancel && ['idle','recording','recorded'].includes(name)))
        (name === 'recording' ? finish : name === 'recorded' ? retry : name === 'idle' && !record.disabled ? record : cancel).focus();
    }

    async function start() {
      if (!['idle','recorded'].includes(s.stage)) return;
      let stream;
      try {
        route = selection.value();
        if (!route?.providerId || !route.model) throw new Error(t('请选择转写服务和模型。','Choose a transcription connection and model.'));
        stage('opening',t('正在请求麦克风…','Requesting microphone…'));
        stream = await window.CognixMedia.capture('dictation',devices?.input() || '',quick);
        if (current !== s) {stream.getTracks().forEach(track => track.stop());return;}
        const mimeType = ['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'].find(type => MediaRecorder.isTypeSupported(type));
        if (!mimeType) throw new Error(t('此设备没有可用的录音格式。','No supported recording format is available.'));
        const recorder = new MediaRecorder(stream,{mimeType,audioBitsPerSecond:64000});
        s.recorder = recorder;
        const chunks = [];
        let uploadWhenStopped = false;
        s.finish = submit => {
          if (recorder.state !== 'recording') return;
          uploadWhenStopped = submit;
          clearTimeout(s.timer);
          recorder.stop();
          window.CognixMedia.release('dictation');
          stage('stopping',t('正在结束录音…','Finishing the recording…'));
        };
        recorder.ondataavailable = event => {if (event.data.size) chunks.push(event.data);};
        recorder.onerror = () => {
          if (current === s) {
            uploadWhenStopped = false;
            if (recorder.state === 'recording') s.finish(false);
          }
        };
        recorder.onstop = async () => {
          if (current !== s) return;
          clearTimeout(s.timer);
          window.CognixMedia.release('dictation');
          recording = new Blob(chunks,{type:recorder.mimeType});
          if (!recording.size || recording.size > 25000000) {
            recording = null;
            stage('idle',t('没有取得有效录音，请重试。','No usable recording was captured. Try again.'));
          } else if (uploadWhenStopped) await upload();
          else stage('recorded',t('录音已停止，可以转写或重新录制。','Recording stopped. Transcribe it or record again.'));
        };
        stream.getAudioTracks()[0]?.addEventListener('ended',() => {
          if (current === s && recorder.state === 'recording') s.finish(false);
        });
        recorder.start(400);
        recording = null;
        s.timer = setTimeout(() => s.finish(false),5*60*1000);
        stage('recording',quick ? t('最长 5 分钟。结束后发送至 ','Up to 5 minutes. Finish to send to ')+route.name+' · '+route.model :
          t('单次最长五分钟。','Up to five minutes per clip.'));
        if (quick) finish.focus();
      } catch (error) {
        if (current !== s) return;
        window.CognixMedia.release('dictation');
        stage(recording ? 'recorded':'idle',errorText(error),true);
      }
    }
    function finishRecording() {
      if (s.stage === 'recording') s.finish(true);
    }
    async function upload() {
      if (!recording || s.requesting) return;
      s.requesting = 'transcribe';
      try {
        if (s.stage === 'recorded') route = selection.value();
        stage('uploading',t('正在转写…','Transcribing…'));
        const audio = new Uint8Array(await recording.arrayBuffer());
        if (current !== s) return;
        const result = await window.cognix.media.run('transcribe',{providerId:route.providerId,providerRevision:route.providerRevision,model:route.model,
          chatId:chat.id,quick,audio,mimeType:recording.type});
        s.requesting = false;
        if (current !== s) return;
        if (selected()?.id !== chat.id || window.CognixPrivacy?.settings.historyEnabled === false) {
          stop();return;
        }
        const prompt = $('prompt');
        prompt.value = prompt.value + (prompt.value && !/\s$/.test(prompt.value) ? '\n' : '') + result;
        prompt.dispatchEvent(new Event('input',{bubbles:true}));
        stop();
        prompt.focus();prompt.setSelectionRange(prompt.value.length,prompt.value.length);
      } catch (error) {
        if (current === s) stage('recorded',errorText(error),true);
      } finally {s.requesting = false;}
    }
    stage('loading',t('正在读取设备和连接…','Loading devices and connections…'));
    try {
      if (quick) {
        const saved = await window.cognix.media.dictation();
        if (current !== s) return;
        if (!saved) {stop();settings();return;}
        selection = {value:() => saved,available:() => true};
        s.stage = 'idle';
        await start();
        return;
      }
      selection = await window.CognixMedia.connectionControls(s.fields,{kind:'transcribe',providerId:chat.providerId});
      if (current !== s) return;
      devices = await window.CognixMedia.devices(s.fields,{input:true});
      if (current !== s) return;
      stage('idle',t('结束录音后，音频会发给所选供应商。文字将加入当前草稿。','Finishing sends the recording to the selected provider. The transcript is added to this draft.'));
      s.fields.addEventListener('change',() => {record.disabled = !selection.available();});
    } catch (error) {if (current === s) stage('unavailable',errorText(error));}
  }

  // Limit each native synthesis job while keeping surrogate pairs and short
  // sentences together. Every chunk plays before the next one starts.
  function* passages(text) {
    for (let i = 0; i < text.length;) {
      let end = Math.min(i+260,text.length);
      if (end < text.length) {
        const recent = text.slice(i+100,end);
        const punctuation = [...recent.matchAll(/[。！？.!?\n；;]/g)].at(-1);
        if (punctuation) end = i+100+punctuation.index+1;
        if (/[\uD800-\uDBFF]/.test(text[end-1])) end--;
      }
      const value = text.slice(i,end).trim();
      if (value) yield value;
      i = end;
    }
  }

  async function play(s,bytes,output) {
    const url = URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));
    const audio = new Audio(url);
    const ended = new Promise((resolve,reject) => {
      audio.onended = resolve;
      audio.onerror = () => reject(new Error(t('无法播放音频，请检查输出设备。','Audio playback failed. Check the output device.')));
      s.stopPlayback = () => {audio.pause();resolve();};
    });
    // Device failures and early media errors can arrive in either order.
    ended.catch(() => {});
    try {
      await window.CognixMedia.setOutput(audio,output);
      if (current !== s) return;
      await audio.play();
      s.activity.set('playing',t('正在朗读','Reading aloud'),'','speaker');
      await ended;
    } finally {
      audio.onended = audio.onerror = null;
      audio.pause();audio.removeAttribute('src');audio.load();URL.revokeObjectURL(url);
      s.stopPlayback = null;
    }
  }

  async function read(chat,message) {
    if (!message?.text?.trim() || message.status === 'pending') return;
    const s = panel('speech',t('朗读回答','Read aloud'));
    const row = element('label','',t('Windows 音色','Windows voice'));
    const voice = element('select','modal-input speech-voice');
    voice.id = 'readAloudVoice';
    row.append(voice);s.fields.append(row);
    let devices;
    const begin = control(s,'readAloudStart','开始朗读','Start reading',start,true,'speaker');
    const cancel = control(s,'readAloudStop','停止并关闭','Stop and close',() => stop(true),'stop');
    begin.disabled = true;
    async function start() {
      if (!devices || begin.disabled) return;
      begin.disabled = true;s.fields.disabled = true;
      cancel.focus();
      try {
        for (const text of passages(message.text)) {
          s.requesting = 'speech';
          s.activity.set('thinking',t('正在合成本机语音','Synthesizing local speech'),'','speaker');
          const wave = await window.cognix.media.run('speech',{text,voice:voice.value});
          s.requesting = false;
          if (current !== s) return;
          await play(s,wave,devices.output());
          if (current !== s) return;
        }
        s.activity.set('ended',t('朗读结束','Finished reading'),'','check');
      } catch (error) {
        if (current === s) s.activity.set('error',t('无法朗读','Reading unavailable'),errorText(error),'alert');
      } finally {
        s.requesting = false;
        if (current === s) {s.fields.disabled = false; begin.disabled = false;}
      }
    }
    s.activity.set('loading',t('正在读取本机音色','Loading installed voices'),'','speaker');
    try {
      s.requesting = 'voices';
      const voices = await window.cognix.media.voices();
      s.requesting = false;
      if (current !== s) return;
      if (!voices.length) throw new Error(t('Windows 尚未安装朗读音色。可在系统语言设置安装语音包。','Install a speech voice in Windows language settings.'));
      for (const item of voices) voice.add(new Option(item.name+' · '+item.lang,item.name));
      const lang = (document.documentElement.lang || navigator.language).split('-')[0];
      const preferred = voices.find(v => v.lang.split('-')[0] === lang);
      if (preferred) voice.value = preferred.name;
      devices = await window.CognixMedia.devices(s.fields,{output:true});
      if (current !== s) return;
      begin.disabled = false;
      s.activity.set('ready',t('准备朗读','Ready to read'),t('所选音色将在本机合成回答。','The selected voice reads this answer locally.'),'speaker');
    } catch (error) {if (current === s) s.activity.set('error',t('无法朗读','Reading unavailable'),errorText(error),'alert');}
    finally {s.requesting = false;}
  }
  window.CognixSpeech = {dictate,quick:() => dictate(true),read,stop};
})();

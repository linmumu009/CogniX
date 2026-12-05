'use strict';

window.CognixRealtime = (() => {
  const t = (zh,en) => window.CognixI18n.t(zh,en);
  let view, call;
  const phases = {
    loading:['正在准备','Getting ready','waveform'],
    ready:['准备通话','Ready to call','microphone'],
    opening:['麦克风授权','Microphone permission','microphone'],
    connecting:['正在连接','Connecting','waveform'],
    listening:['正在聆听','Listening','microphone'],
    speaking:['检测到你在说话','Speech detected','microphone'],
    thinking:['正在生成语音','Preparing a reply','waveform'],
    playing:['正在播放回答','Playing a reply','speaker'],
    interrupted:['已打断回答','Reply interrupted','stop'],
    muted:['麦克风已静音','Microphone muted','microphone-off'],
    ended:['通话结束','Call ended','end-call'],
    error:['无法继续通话','Call unavailable','alert'],
  };

  function status(ui,phase,text) {
    ui.phase = phase;
    ui.detail = text;
    drawStatus(ui);
  }
  function drawStatus(ui) {
    const muted = call?.muted && ['listening','speaking','interrupted'].includes(ui.phase);
    const phase = muted ? 'muted' : ui.phase;
    const [zh,en,icon] = phases[phase];
    ui.activity.set(phase,t(zh,en),muted ?
      t('恢复麦克风后可以继续说话。','Unmute to speak again.') : ui.detail,icon);
  }

  function message(error) {
    return String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  function controls() {
    if (!view) return;
    const focused = view.dialog.contains(document.activeElement) ? document.activeElement : null;
    view.options.disabled = Boolean(call);
    view.options.hidden = Boolean(call);
    view.start.hidden = Boolean(call);
    view.end.hidden = !call;
    view.mute.hidden = !call?.stream;
    view.mute.setAttribute('aria-pressed',String(Boolean(call?.muted)));
    view.mute.replaceChildren(CognixIcon(call?.muted ? 'microphone-off' : 'microphone'),
      element('span','',call?.muted ? t('恢复麦克风','Unmute microphone') : t('静音麦克风','Mute microphone')));
    view.activity.panel.dataset.muted = String(Boolean(call?.muted));
    view.interrupt.hidden = !call?.connected;
    view.interrupt.disabled = !call || !(call.responding || call.playing);
    if (focused && (focused.hidden || focused.disabled)) (call ? view.end : view.start).focus();
  }

  function hangUp(text,phase = 'error') {
    const ended = call;
    if (ended) {
      call = null; // Ignore late SDP, VAD, error and close events from this peer.
      clearTimeout(ended.timeout);
      clearTimeout(ended.disconnected);
      ended.channel?.close();
      ended.peer?.close();
      ended.audio.pause();
      ended.audio.srcObject = null;
      ended.stream?.getTracks().forEach(track => track.stop());
      window.CognixMedia.release('realtime');
      window.cognix.media.cancel('realtime').catch(() => {});
    }
    if (view) {
      view.resume.hidden = true;
      if (text) status(view,phase,text);
      controls();
    }
  }

  function stop() {
    hangUp();
    if (view?.dialog.open) view.dialog.close();
  }

  function mute() {
    if (!call?.stream) return;
    call.muted = !call.muted;
    for (const track of call.stream.getAudioTracks()) track.enabled = !call.muted;
    controls();
    drawStatus(view);
  }

  function interrupt() {
    const active = call;
    if (!active || active.channel?.readyState !== 'open') return;
    // Mute locally before waiting for the server to discard unheard audio.
    active.audio.muted = true;
    active.interrupted = active.responseId;
    if (active.responding) active.channel.send(JSON.stringify({type:'response.cancel',response_id:active.responseId}));
    active.channel.send(JSON.stringify({type:'output_audio_buffer.clear'}));
    active.responding = active.playing = false;
    status(view,'interrupted',t('已打断，可以继续说话。','Interrupted. You can keep speaking.'));
    controls();
  }

  function receive(active,data) {
    if (call !== active || typeof data !== 'string' || data.length > 262144) return;
    let event;
    try {event = JSON.parse(data);} catch {return;}
    switch (event?.type) {
      case 'response.created':
        active.responseId = event.response?.id;
        active.interrupted = null;
        active.responding = true;
        active.audio.muted = false;
        status(view,'thinking',t('收到回答后会自动播放。','The reply will play when it is ready.'));
        view.transcript.textContent = '';
        break;
      case 'output_audio_buffer.started':
        if (event.response_id && event.response_id === active.interrupted) return;
        active.playing = true;
        status(view,'playing',t('可以说话或点击打断。','Speak or press Interrupt.'));
        break;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared':
        if (event.response_id && event.response_id !== active.responseId) return;
        active.playing = false;
        break;
      case 'response.done':
        if (event.response?.id && event.response.id !== active.responseId) return;
        active.responding = false;
        if (event.response?.status === 'failed') {
          hangUp(t('供应商未能完成语音回答，请检查模型与额度后重连。','The provider could not complete the response. Check the model and quota, then reconnect.')); return;
        }
        break;
      case 'input_audio_buffer.speech_started':
        // Server VAD also cancels generation and truncates unplayed audio.
        active.audio.muted = true;
        active.interrupted = active.responseId;
        active.responding = active.playing = false;
        status(view,'speaking',t('停止说话后，将等待模型回答。','The model can respond when you stop speaking.'));
        break;
      case 'input_audio_buffer.speech_stopped':
        if (!active.responding && !active.playing) status(view,'listening',t('通话中，可以继续说话。','Connected. You can keep speaking.'));
        break;
      case 'response.output_audio_transcript.done':
        if (typeof event.transcript === 'string' && event.response_id !== active.interrupted &&
            (!event.response_id || event.response_id === active.responseId)) {
          view.transcript.textContent = event.transcript.slice(0,16000);
        }
        return;
      case 'error':
        // VAD and a manual interrupt can race to cancel the same response.
        if (event.error?.code === 'response_cancel_not_active') return;
        hangUp(t('供应商报告通话错误，请检查所选实时模型后重试。','The provider reported a call error. Check the selected realtime model and retry.')); return;
      default: return;
    }
    if (!active.responding && !active.playing && /^(response.done|output_audio_buffer.stopped)$/.test(event.type) &&
        !['interrupted','speaking'].includes(view.phase)) {
      status(view,'listening',t('通话中，可以继续说话。','Connected. You can keep speaking.'));
    }
    controls();
  }

  async function play(active) {
    try {await active.audio.play(); if (call === active) view.resume.hidden = true;}
    catch {if (call === active) view.resume.hidden = false;}
  }

  async function start() {
    if (!view || call) return;
    const ui = view;
    let selection;
    try {selection = ui.connection.value();}
    catch (error) {status(ui,'error',message(error));return;}
    const active = {audio:ui.audio,muted:false};
    call = active;
    ui.audio.muted = false;
    ui.transcript.textContent = '';
    controls();
    status(ui,'opening',t('正在请求麦克风…','Requesting microphone…'));
    try {
      const stream = await window.CognixMedia.capture('realtime',ui.devices.input());
      if (call !== active) {stream.getTracks().forEach(track => track.stop());return;}
      active.stream = stream;
      controls();
      active.timeout = setTimeout(() => {
        if (call === active) hangUp(t('语音连接超时，麦克风已停止。','Connection timed out. Microphone stopped.'));
      },35000);
      await window.CognixMedia.setOutput(active.audio,ui.devices.output());
      if (call !== active) return;
      const peer = new RTCPeerConnection();
      active.peer = peer;
      peer.ontrack = event => {
        if (call !== active) return;
        active.audio.srcObject = event.streams[0] || new MediaStream([event.track]);
        void play(active);
      };
      peer.onconnectionstatechange = () => {
        if (call !== active) return;
        clearTimeout(active.disconnected);
        const failure = () => {
          if (call === active) hangUp(t('语音连接已断开，麦克风已停止。','Voice disconnected. Microphone stopped.'));
        };
        if (peer.connectionState === 'failed' || peer.connectionState === 'closed') failure();
        else if (peer.connectionState === 'disconnected') active.disconnected = setTimeout(failure,5000);
      };
      for (const track of stream.getAudioTracks()) {
        track.onended = () => {
          if (call === active) hangUp(t('麦克风已断开，请重新选择设备。','Microphone disconnected. Choose a device and retry.'));
        };
        peer.addTrack(track,stream);
      }
      const channel = peer.createDataChannel('oai-events');
      active.channel = channel;
      channel.onmessage = event => receive(active,event.data);
      channel.onopen = () => {
        if (call !== active) return;
        clearTimeout(active.timeout);
        active.connected = true;
        status(ui,'listening',t('通话中，可以开始说话。','Connected. Start speaking.'));
        controls();
      };
      channel.onclose = channel.onerror = () => {
        if (call === active) hangUp(t('通话已断开，麦克风已停止。','Call disconnected. Microphone stopped.'));
      };
      status(ui,'connecting',t('正在连接语音服务…','Connecting to the voice service…'));
      await peer.setLocalDescription(await peer.createOffer());
      if (call !== active) return;
      const answer = await window.cognix.media.run('realtime',{...selection,sdp:peer.localDescription.sdp,voice:ui.voice.value});
      if (call === active) await peer.setRemoteDescription({type:'answer',sdp:answer});
    } catch (error) {
      if (call === active) hangUp(message(error));
    }
  }

  async function open() {
    if (view?.dialog.open) return;
    const dialog = element('dialog','realtime-dialog');
    dialog.id = 'realtimeDialog';
    dialog.setAttribute('aria-labelledby','realtimeHeading');
    const header = element('div','modal-head');
    const heading = element('h2','',t('实时语音','Realtime voice')); heading.id = 'realtimeHeading';
    const close = iconButton('x',t('关闭','Close'),'icon-btn',() => dialog.close());
    header.append(heading,close);
    const body = element('div','realtime-body');
    const options = element('fieldset','realtime-options');
    const voice = element('select','modal-input');
    for (const name of ['marin','cedar','alloy','ash','ballad','coral','echo','sage','shimmer','verse']) voice.add(new Option(name,name));
    const voiceLabel = element('label','realtime-voice');
    voiceLabel.append(element('span','',t('通话音色','Voice')),voice);
    const activity = window.CognixMedia.activity('realtimeStatus');
    const transcript = element('p','realtime-transcript');
    const audio = element('audio');audio.autoplay = true;
    const actions = element('div','dialog-actions media-dock audio-dock');
    const ui = {dialog,options,voice,activity,transcript,audio,
      start:button(t('开始通话','Start call'),'dialog-btn primary',start),
      mute:button('','dialog-btn',mute),
      interrupt:button(t('打断回答','Interrupt reply'),'dialog-btn',interrupt),
      resume:button(t('播放语音','Play audio'),'dialog-btn',() => {if (call) void play(call);}),
      end:button(t('结束通话','End call'),'dialog-btn danger',() => hangUp(t('通话已结束，麦克风已停止。','Call ended. Microphone stopped.'),'ended'))};
    for (const [control,icon] of [[ui.start,'waveform'],[ui.interrupt,'stop'],[ui.resume,'speaker'],[ui.end,'end-call']])
      control.prepend(CognixIcon(icon));
    ui.start.disabled = true;ui.resume.hidden = true;
    view = ui;
    controls();
    status(ui,'loading',t('正在读取设备与模型连接…','Loading audio devices and model connections…'));
    actions.append(ui.start,ui.mute,ui.interrupt,ui.resume,ui.end);
    body.append(activity.panel,options,transcript,audio);dialog.append(header,body,actions);
    dialog.addEventListener('close',() => {
      if (view === ui) {
        hangUp();
        window.CognixMedia.release('devices');
        view = null;
      }
      dialog.remove();
      if (!document.querySelector('dialog[open]')) $('openMedia')?.focus();
    },{once:true});
    document.body.append(dialog);dialog.showModal();close.focus();
    try {
      ui.connection = await window.CognixMedia.connectionControls(options,{kind:'realtime'});
      if (view !== ui || !dialog.open) return;
      ui.devices = await window.CognixMedia.devices(options,{input:true,output:true});
      if (view !== ui || !dialog.open) return;
      options.append(voiceLabel);
      const route = () => {
        ui.start.disabled = !ui.connection.available();
        status(ui,'ready',ui.start.disabled ?
          t('请选择支持实时语音的模型连接。','Choose a connection with a realtime model.') : '');
      };
      options.addEventListener('change',event => {
        if (event.target.matches('[data-media-provider],[data-media-model]')) route();
      });
      route();
    } catch (error) {if (view === ui) status(ui,'error',message(error));}
  }
  return {open,stop};
})();

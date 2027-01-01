'use strict';

window.CognixMedia = (() => {
  const t = (zh,en) => uiText(zh,en);
  const bridge = () => window.cognix.media;
  const refreshDevices = new WeakMap();
  const preferred = {input:'',output:''};
  const routes = new Map();
  let microphone, lastChat;

  function field(container,label,attribute) {
    const wrap = element('label','media-field');
    const select = element('select','modal-input');
    select.setAttribute(attribute,'');
    wrap.append(element('span','',label),select);container.append(wrap);
    return select;
  }

  async function connectionControls(container,{kind,providerId,model}) {
    const records = (await window.cognix.providers.list()).filter(record =>
      record.kind !== 'qwen-subscription' && ['openai-chat','openai-responses'].includes(record.protocol) && enabledModels(record).length);
    const saved = routes.get(kind);
    const fields = element('div','media-connection-fields');
    const service = field(fields,t('媒体供应商','Media provider'),'data-media-provider');
    const models = field(fields,t('媒体模型','Media model'),'data-media-model');
    const description = element('p','modal-note media-connection-note');
    fields.append(description);container.append(fields);
    const pattern = {image:/image/i,transcribe:/transcri|whisper/i,realtime:/realtime/i}[kind];
    for (const r of records) service.add(new Option(r.name,r.id));
    const preselect = [model && providerId,saved?.providerId,providerId,selected()?.providerId].find(id => records.some(r => r.id === id));
    if (preselect) service.value = preselect;
    function value() {
      const r = records.find(r => r.id === service.value);
      if (!r || !models.value) throw new Error(t('请在模型设置中添加支持此媒体服务的连接和模型。','Add a compatible connection and model in Model settings.'));
      return {providerId:r.id,providerRevision:r.revision,model:models.value};
    }
    function fill() {
      const r = records.find(r => r.id === service.value);
      models.replaceChildren();
      const candidates = enabledModels(r);
      for (const m of candidates) models.add(new Option(m.name || m.id,m.id));
      const id = candidates.find(m => r.id === providerId && m.id === model)?.id ||
        candidates.find(m => r.id === saved?.providerId && m.id === saved.model)?.id ||
        candidates.find(m => pattern?.test(m.id))?.id;
      if (id) models.value = id;
      service.disabled = models.disabled = !r;
      description.textContent = r ? r.baseUrl+' · '+t('请求发往此供应商，媒体能力、费用与额度由该服务决定。','Requests go to this provider. Media support, prices and limits depend on its service.') :
        t('请在「桌面设置 → 模型设置」中添加支持相应媒体 API 的连接和模型。','Add a connection and model supporting this media API in Desktop settings → Model settings.');
    }
    service.onchange = () => {fill();routes.set(kind,value());};
    models.onchange = () => routes.set(kind,value());
    fill();
    return {value,available:() => Boolean(service.value && models.value)};
  }

  function activity(statusId) {
    const panel = element('div','audio-activity');
    const signal = element('div','audio-signal');
    signal.setAttribute('aria-hidden','true');
    const emblem = element('span','audio-emblem');
    const bars = element('span','audio-bars');
    for (let i = 0; i < 5; i++) bars.append(element('span'));
    signal.append(emblem,bars);
    const copy = element('div','audio-copy');
    copy.setAttribute('role','status');
    copy.setAttribute('aria-atomic','true');
    const label = element('strong');
    const detail = element('p','modal-note');
    detail.id = statusId;
    copy.append(label,detail);panel.append(signal,copy);
    return {panel,set(phase,title,text,icon = 'waveform') {
      panel.dataset.phase = phase;
      emblem.replaceChildren(CognixIcon(icon));
      label.textContent = title;
      detail.textContent = text || '';
    }};
  }

  async function updateDevices() {
    const items = await navigator.mediaDevices?.enumerateDevices() || [];
    for (const group of document.querySelectorAll('[data-media-devices]')) refreshDevices.get(group)?.(items);
    return items;
  }

  async function devices(container,{input=false,output=false}) {
    const group = element('div','media-devices');
    group.dataset.mediaDevices = '';
    container.append(group);
    const mic = input && field(group,t('麦克风','Microphone'),'data-media-input');
    const speaker = output && field(group,t('播放设备','Audio output'),'data-media-output');
    function populate(control,type,items) {
      if (!control) return;
      const current = control.value || preferred[type];
      const label = type === 'input' ? t('麦克风','Microphone') : t('播放设备','Audio output');
      control.replaceChildren(new Option(t('系统默认设备','System default'),''));
      for (const d of items.filter(d => d.kind === 'audio'+type && d.deviceId && d.deviceId !== 'default')) {
        control.add(new Option(d.label || label+' '+control.options.length,d.deviceId));
      }
      if ([...control.options].some(o => o.value === current)) control.value = current;
      control.onchange = () => {preferred[type] = control.value;};
    }
    const fill = items => {populate(mic,'input',items);populate(speaker,'output',items);};
    refreshDevices.set(group,fill);
    let items = [];
    try {items = await updateDevices();} catch {}
    fill(items);
    if (input || output) {
      const refresh = button(t('识别音频设备','Identify audio devices'),'message-action',async () => {
        refresh.disabled = true;
        try {
          // Chromium can hide device labels until the user grants microphone access.
          if (microphone) await updateDevices();
          else {await capture('devices','');release('devices');}
        } catch (error) {feedback.textContent = error.message;}
        finally {refresh.disabled = false;}
      });
      const feedback = element('span','modal-note media-device-feedback');feedback.setAttribute('role','status');
      group.append(refresh,feedback);
    }
    return {input:() => mic?.value || '',output:() => speaker?.value || ''};
  }

  async function capture(purpose,deviceId,quick = false) {
    if (microphone) throw new Error(t('请先停止当前的麦克风操作。','Stop the current microphone session first.'));
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(t('本机无法访问麦克风。','Microphone access is unavailable.'));
    const current = {purpose,token:crypto.randomUUID(),stream:null};
    microphone = current;
    try {
      if (!await bridge().requestMic(purpose,current.token,quick) || microphone !== current)
        throw new Error(t('本次麦克风授权已取消。','Microphone access was declined or cancelled.'));
      const stream = await navigator.mediaDevices.getUserMedia({audio:deviceId ? {deviceId:{exact:deviceId}} : true,video:false});
      if (microphone !== current) {
        stream.getTracks().forEach(track => track.stop());
        throw new Error(t('已停止使用麦克风。','Microphone session ended.'));
      }
      current.stream = stream;
      await updateDevices().catch(() => {});
      if (microphone !== current) throw new Error(t('已停止使用麦克风。','Microphone session ended.'));
      return stream;
    } catch (error) {
      if (microphone === current) release(purpose);
      if (error.name === 'NotAllowedError') throw new Error(t('系统拒绝麦克风访问。请检查系统的麦克风隐私设置。','Microphone access was denied. Check your system microphone privacy settings.'));
      if (['NotFoundError','OverconstrainedError'].includes(error.name)) throw new Error(t('找不到所选麦克风，可改用系统默认设备。','The selected microphone is unavailable. Try the system default.'));
      throw error;
    }
  }

  function release(purpose) {
    if (!microphone || microphone.purpose !== purpose) return;
    const current = microphone;
    microphone = null;
    current.stream?.getTracks().forEach(track => track.stop());
    void bridge().releaseMic(current.token).catch(() => {});
  }
  async function setOutput(audio,id) {
    if (id && typeof audio.setSinkId !== 'function')
      throw new Error(t('此设备仅支持系统默认播放设备。','Only the system default output is available.'));
    if (audio.setSinkId && (id || audio.sinkId)) await audio.setSinkId(id || '');
  }

  function stopAudio() {
    window.CognixRealtime?.stop();
    window.CognixSpeech?.stop();
    if (microphone) release(microphone.purpose);
  }
  function syncChat(id) {
    if (lastChat && lastChat !== id) stopAudio();
    lastChat = id;
  }
  function show() {
    const chat = selected();
    openModal(t('图像与语音','Images and voice'),body => {
      const items = [
        ['openMediaImages','image',t('生成或编辑图片','Generate or edit an image'),() => window.CognixMediaImages.open(chat)],
        ['openMediaDictation','microphone',t('听写到草稿','Dictate into draft'),() => window.CognixSpeech.dictate()],
        ['openMediaRealtime','waveform',t('实时语音对话','Realtime voice conversation'),() => window.CognixRealtime.open()],
      ];
      for (const [id,icon,label,action] of items) {
        const control = button('','dialog-option media-menu-item',() => {
          closeModal();
          Promise.resolve().then(action).catch(error => notice(error.message));
        });
        control.append(CognixIcon(icon),element('span','',label));
        control.id = id;body.append(control);
      }
    },{anchor:$('pickFiles')});
  }
  function wire() {
    const control = $('dictate'), media = window.cognix?.media;
    if (!media) return;
    control.hidden = false;
    const hint = () => {control.dataset.surfaceHint = t('听写','Dictate');control.setAttribute('aria-label',control.dataset.surfaceHint);};
    hint();
    document.addEventListener('cognix:language',hint);
    control.onclick = () => window.CognixSpeech.quick();
    media.onStop(stopAudio);
    window.addEventListener('pagehide',stopAudio);
    document.addEventListener('visibilitychange',() => {if (document.hidden) stopAudio();});
    navigator.mediaDevices?.addEventListener('devicechange',() => {
      if (document.querySelector('[data-media-devices]')) void updateDevices().catch(() => {});
    });
  }
  return {show,connectionControls,activity,devices,capture,release,setOutput,syncChat,wire};
})();

'use strict';

window.CognixHarnessUpdates = (() => {
  const pending = new Map();
  let initialized = false;
  const busyRow = id => pending.has(id) || maintenance.activeId==='storage' || maintenance.activeIds?.includes(id);
  let maintenance = {revision:-1,operations:[]};
  const requestErrors = new Map();
  const officialChecks = new Map();
  const channels = new Map();
  const states = {
    missing:['尚未检测到可用 CLI','No working CLI detected'],
    incompatible:['已找到 CLI，启动或兼容检查未通过','CLI found, startup or compatibility check failed'],
    current:['已安装此版本','This version is installed'],
    update:['可更新','Update available'],
    newer:['现用版本较新','The installed version is newer'],
    unknown:['现用版本未知','Installed version unknown'],
  };
  function refreshRows() {
    for (const row of document.querySelectorAll('[data-harness-maintenance]'))
      row.dispatchEvent(new Event('harness-maintenance-change'));
  }
  function accept(state) {
    if (state.revision<=maintenance.revision) return;
    const previous=maintenance.activeIds || [];
    const activeIds=state.activeIds || (state.activeId ? [state.activeId] : []);
    maintenance={...state,activeIds};
    if (api?.harnessStorage && (previous.length!==activeIds.length || previous.some(id=>!activeIds.includes(id)))) {
      if (state.activeId==='storage') officialChecks.clear();
      document.getElementById('pref-harness-storage')?.dispatchEvent(new Event('harness-maintenance-change'));
    }
    for (const id of activeIds) {
      requestErrors.delete(id);
      officialChecks.delete(id);
      if (pending.has(id)) pending.set(id,null);
    }
    refreshRows();
  }
  function phaseText(operation) {
    switch (operation?.phase) {
    case 'preparing': return uiText('正在准备下载…','Preparing the download…');
    case 'download': return uiText('正在下载官方 CLI…','Downloading the official CLI…');
    case 'verifying': return uiText('正在校验下载文件…','Verifying the downloaded file…');
    case 'installing': return uiText('正在安装 CLI…','Installing the CLI…');
    case 'starting': return uiText('正在检查 CLI 能否启动…','Checking that the CLI starts…');
    case 'restoring': return uiText('正在验证并恢复原版本…','Checking and restoring the previous CLI…');
    case 'done': return operation.action==='rollback' ? uiText('已恢复原版本。','Previous CLI restored.') :
      uiText('已安装官方 CLI，启动检查通过。','Official CLI installed and startup check passed.');
    case 'failed': return uiText('操作未完成。','Operation incomplete. ')+providerError(operation.error);
    default: return '';
    }
  }
  function officialMessage(result) {
    const {id,state,latestVersion,releaseVersion,channel} = result;
    if (state==='unavailable' && channel==='stable') return uiText('当前平台暂未发布稳定版。请选择预览版。','No stable release for this platform yet. Select Preview.');
    if (state==='unavailable') return uiText('暂未找到适用于当前平台的官方预览版。','No official preview is available for this platform yet.');
    const parts = [];
    if (id==='zcode' && releaseVersion) parts.push(uiText('ZCode 产品发行版','ZCode product release')+' '+releaseVersion);
    if (latestVersion) parts.push((channel==='preview' ? (id==='claude'?uiText('官方最新版','Official latest'):uiText('官方预览版','Official preview')) : uiText('官方稳定版','Official stable release'))+' '+latestVersion);
    if (state==='current') parts.push(uiText('已安装此版本。','Already installed.'));
    if (state==='unverified') parts.push(uiText('CogniX 尚未验证此版本。对话、续聊或部分工具可能无法使用。','Untested with CogniX. Chat, resume or some tools may not work.'));
    if (state==='available') parts.push(uiText('已验证普通对话和续聊。','Chat and resume have been tested.'));
    const capabilities = CognixModelCapabilities.cliCapabilities(id,latestVersion);
    if (result.targetVersion) {
      if (capabilities.approval === 'ask') parts.push(uiText(
        '仅提供「{mode}」，发送前由 CLI 确认是否支持。','Only “{mode}” is offered. The CLI must confirm it before sending.',
        {mode:window.CognixApproval.modeLabel('ask',id)}));
      else if (capabilities.approval === 'cli') parts.push(uiText(
        '此版本仅使用 CLI 默认权限。','This version uses CLI default permissions only.'));
      else parts.push(uiText('批准方式按版本保存，切回原版本可恢复。','Approval preferences are saved separately for each version.'));
      if (!capabilities.reasoning)
        parts.push(uiText('思考强度将沿用 CLI 默认值。','Reasoning will use the CLI default.'));
    }
    if (capabilities.prediction) parts.push(uiText('可在快捷键与系统入口开启下一步建议。','Enable next message suggestions in Shortcuts and desktop.'));
    if (capabilities.qwenV1 && !capabilities.prediction) parts.push(uiText('此版本暂不提供下一步建议。','Next message suggestions are unavailable in this version.'));
    if (capabilities.fork === 'turn') parts.push(uiText('支持从指定回复创建原生分支。','Native forks at a specific reply.'));
    if (capabilities.fork === 'tip') parts.push(uiText('仅可从最新回复尝试原生分支。','Native forks can be requested at the latest reply only.'));
    if (capabilities.compact) parts.push(uiText('支持原生上下文压缩。','Native context compaction available.'));
    if (capabilities.geminiPlan) parts.push(uiText('计划模式需由当前会话确认。','Plan mode requires confirmation by the session.'));
    if (capabilities.questions && id==='claude') parts.push(uiText('模型连接可开启更多内置工具与交互问答。','Enable extra built-in tools and questions in the connection.'));
    if (capabilities.qwenV1) {
      parts.push(uiText(
        '原有 0.x 会话、千问订阅和 PDF 原件请切回兼容的 0.x 版本。',
        'Switch back to a compatible 0.x release for 0.x sessions, subscriptions or original PDFs.'));
      if (capabilities.media) parts.push(uiText(
        '通过 OpenAI Chat 或 OpenAI Responses 连接支持图片的模型，可在普通聊天中发送图片。',
        'Send images in regular chats using a vision model over OpenAI Chat or OpenAI Responses.'));
      else parts.push(uiText('请通过 OpenAI Chat 或 OpenAI Responses 连接新建文本对话。',
        'Start a new text chat with OpenAI Chat or OpenAI Responses.'));
    }
    return parts.join(' ').replace(/。 /g,'。');
  }
  function append(container, harness, detected, refresh) {
    const update = detected?.update;
    if (!update || !api?.installHarness) return;
    if (!initialized) {
      initialized=true;
      api.onHarnessMaintenance(accept);
      api.harnessMaintenanceState().then(accept).catch(()=>{});
    }
    const previewLabel=harness.id==='claude'?uiText('最新版','Latest'):uiText('预览版','Preview');
    const note = element('p','provider-detail',detected.available && detected.version
      ? uiText('已安装','Installed')+' '+detected.version+' · '+(update.channel==='preview' ? previewLabel : uiText('稳定版','Stable'))
      : uiText('推荐版本','Recommended version')+' '+update.targetVersion+' · '+uiText(...states[update.state]));
    if (harness.id==='qwen' && detected.version?.startsWith('1.')) {
      note.append(document.createTextNode(' · '+uiText('请选择 OpenAI Chat 或 OpenAI Responses 连接。','Choose an OpenAI Chat or OpenAI Responses connection.')));
    } else if (harness.id === 'codex' && update.targetVersion === '0.173.0' && update.state !== 'newer') {
      note.append(document.createTextNode(' · '+uiText(
        '0.173.0 支持对话、会话恢复和操作批准。扩展仅供查看，内置标签读取仍使用 0.117.0。',
        'Codex 0.173.0 supports chat, resume and approvals. Extensions are read-only. In-app tab access requires 0.117.0.')));
    } else if (detected.available && !detected.versionVerified) {
      note.append(document.createTextNode(' · '+uiText(
        '尚未验证现用版本的供应商协议兼容性。','Provider protocol compatibility has not been verified on the installed version.')));
    }
    if (detected.previewVersion) {
      note.append(element('span','provider-detail',' · '+uiText(
        '文本新对话（OpenAI Chat 或 OpenAI Responses）使用 Qwen Code ',
        'New OpenAI Chat or OpenAI Responses text conversations use Qwen Code ')+detected.previewVersion));
    }
    if (detected.available && detected.version) {
      const capabilities = CognixModelCapabilities.cliCapabilities(harness.id,detected.version);
      const features = [
        capabilities.approval === 'configured' ? uiText('操作批准','Approvals') :
          capabilities.approval === 'ask' ? uiText('{mode}（发送前确认支持）','{mode} (checked at send)',
            {mode:window.CognixApproval.modeLabel('ask',harness.id)}) : uiText('CLI 默认权限','CLI permissions'),
        capabilities.questions && (harness.id==='claude'
          ? uiText('交互问答（内置工具增强）','Questions with enhanced tools')
          : uiText('交互问答','Questions')),
        capabilities.extensionQuestions && uiText('扩展问答','Extension questions'),
        capabilities.prediction && uiText('下一步建议（可选）','Next message suggestions (optional)'),
        capabilities.fork === 'turn' && uiText('原生分支','Native fork'),
        capabilities.fork === 'tip' && uiText('最新回复分支','Latest reply fork'),
        capabilities.compact && uiText('上下文压缩','Compact context'),
        capabilities.geminiPlan && uiText('计划模式（会话确认）','Plan mode after session confirmation'),
        harness.id==='deepseek' && capabilities.known && uiText('模型窗口与输出上限','Context and output limits'),
        capabilities.reasoning && uiText('思考强度','Reasoning'),
        capabilities.media && (capabilities.qwenV1 ? uiText('图片','Images') : uiText('原始附件','Attachments')),
        capabilities.temporary && uiText('临时聊天','Temporary chats'),
        capabilities.goals && uiText('持续目标','Goals'),
      ].filter(Boolean);
      note.append(element('span','provider-detail',' · '+uiText('可用功能依模型和连接而定','Subject to model and connection')+' · '+features.join(' / ')));
    }
    if (update.unconfirmedExternal) {
      note.append(document.createTextNode(' · '+uiText(
        '安装记录未能确认原 CLI 的来源和版本，无法自动回退。',
        'The original CLI source and version were not confirmed in the installation record. Automatic rollback is unavailable.')));
    }
    container.dataset.harnessMaintenance=harness.id;
    const actions = element('div','dialog-actions harness-maintenance-actions');
    const progress = element('div','harness-download-progress');
    const ring = element('span','harness-download-ring');
    const value = element('span','harness-download-value');
    const feedback = element('p','provider-detail harness-maintenance-feedback');
    feedback.setAttribute('role','status');
    progress.setAttribute('role','progressbar');
    progress.setAttribute('aria-label',uiText('CLI 下载进度','CLI download progress'));
    progress.setAttribute('aria-valuemin','0');
    progress.setAttribute('aria-valuemax','100');
    ring.append(value);
    progress.append(ring);
    const operate = async (action,version) => {
      if (busyRow(harness.id)) return;
      pending.set(harness.id,{id:harness.id,phase:action==='rollback' ? 'restoring' : 'preparing'});
      requestErrors.delete(harness.id);
      officialChecks.delete(harness.id);
      refreshRows();
      try {
        if (action==='official-update') await api.installHarness(harness.id,action,version);
        else await api.installHarness(harness.id,action);
      } catch (error) {
        requestErrors.set(harness.id,{id:harness.id,phase:'failed',error});
      } finally {
        channels.delete(harness.id);
        try { await refresh(); } finally { pending.delete(harness.id); refreshRows(); }
      }
    };
    const add = (title,action) => {
      const control = button(title,'login-btn',() => operate(action));
      control.dataset.operation = action;
      control.dataset.harness = harness.id;
      control.id = 'harness-'+action+'-'+harness.id;
      actions.append(control);
      return control;
    };
    const signature = JSON.stringify([detected.available,detected.version,detected.source,update.channel,update.releaseVersion]);
    const selected = () => channels.get(harness.id) || update.channel || (update.targetVersion?.includes('-')?'preview':'stable');
    const query = () => {
      const entry = officialChecks.get(harness.id);
      return entry?.signature === signature && entry.channel===selected() ? entry : undefined;
    };
    let catalogInstall, renderOfficial = () => {};
    container.append(note);
    if (api.checkHarnessUpdate) {
      const status = element('p','provider-detail harness-release-status');
      status.id = 'harness-release-status-'+harness.id;
      status.setAttribute('role','status');
      const selector = element('select','login-btn harness-channel');
      selector.dataset.operation='channel';
      selector.setAttribute('aria-label',(harness.name || harness.id)+' '+uiText('发行渠道','release channel'));
      for (const [key,label] of [['stable',uiText('稳定版','Stable')],['preview',previewLabel]]) {
        const option=element('option','',label);
        option.value=key;
        selector.append(option);
      }
      const lookup = async () => {
        if (busyRow(harness.id) || query()?.checking) return;
        const entry = {signature,channel:selected(),checking:true};
        officialChecks.set(harness.id,entry);
        refreshRows();
        try { entry.result = await api.checkHarnessUpdate(harness.id,entry.channel); }
        catch (error) { entry.error = providerError(error); }
        finally { entry.checking=false; refreshRows(); }
      };
      selector.addEventListener('change',() => {
        channels.set(harness.id,selector.value);
        officialChecks.delete(harness.id);
        void lookup();
      });
      const check = button(uiText('检查官方更新','Check official releases'),'login-btn',lookup);
      check.id = 'harness-check-'+harness.id;
      check.dataset.operation = 'check-official';
      check.setAttribute('aria-describedby',status.id);
      const install = button('','login-btn',() => {
        const result=query()?.result;
        if (result?.targetVersion) return operate('official-update',{version:result.targetVersion,channel:result.channel,token:result.token});
      });
      install.id = 'harness-official-update-'+harness.id;
      install.dataset.operation = 'official-update';
      const source = button(uiText('查看官方发行来源','View official release source'),'login-btn',async () => {
        const url = query()?.result?.source;
        if (!url) return;
        try { await api.openSource(url); } catch (error) { notice(providerError(error)); }
      });
      source.dataset.operation = 'release-source';
      renderOfficial = busy => {
        const {checking,result,error} = query() || {};
        const message = checking ? uiText('正在查询官方发行信息…','Checking official releases…') : error ?
          uiText('未能完成检查。','Check failed. ')+error : result ? officialMessage(result) : '';
        if (status.textContent !== message) status.textContent = message;
        status.hidden = !message;
        selector.value=selected();
        selector.disabled=Boolean(busy);
        check.disabled = Boolean(busy || checking);
        install.hidden = !result?.targetVersion;
        if (!install.hidden) {
          install.textContent=(result.channel==='preview'?(harness.id==='claude'?uiText('安装最新版 ','Install latest '):uiText('安装预览版 ','Install preview ')):uiText('安装稳定版 ','Install stable '))+result.targetVersion;
          install.setAttribute('aria-describedby',status.id);
        }
        if (catalogInstall) catalogInstall.hidden = selected()!==(update.targetVersion.includes('-')?'preview':'stable') || result?.targetVersion===update.targetVersion;
        source.hidden = !(result?.source && api.openSource);
        if (!source.hidden) source.title = result.source;
      };
      actions.append(selector,check,install,source);
      container.append(status);
    }
    if (update.state === 'update') catalogInstall = add(uiText('更新至维护版本 ','Update to catalog version ')+update.targetVersion,'update');
    if (['missing','incompatible','unknown'].includes(update.state)) catalogInstall = add(uiText('下载并安装 ','Download and install ')+update.targetVersion,'install');
    if (update.state === 'current') catalogInstall = add(uiText('重新安装此版本','Reinstall this version'),'install');
    if (update.state==='newer' && detected.cognixInstalled && detected.source!=='随应用安装' && update.previousVersion!==update.targetVersion)
      catalogInstall = add(uiText('安装推荐版 ','Install recommended ')+update.targetVersion,'recommended');
    if (update.canRollback) {
      const source = {bundle:['随包 CLI','bundled CLI'],npm:['系统 npm CLI','system npm CLI'],path:['系统 PATH CLI','system PATH CLI']};
      const target = update.previousVersion || (update.external && uiText(...source[update.external.kind])+' '+update.external.version);
      add(uiText('恢复 ','Restore ')+(target || uiText('原 CLI','previous CLI')),'rollback');
    }
    function renderProgress() {
      const reported=maintenance.operations.find(record=>record.id===harness.id);
      const operation=requestErrors.get(harness.id) || pending.get(harness.id) || reported;
      progress.hidden=operation?.phase!=='download';
      const percent=!progress.hidden && operation.total ? Math.floor(100*operation.received/operation.total) : null;
      if (percent===null) progress.removeAttribute('aria-valuenow');
      else progress.setAttribute('aria-valuenow',String(percent));
      ring.dataset.indeterminate=String(percent===null);
      ring.style.setProperty('--download-fill',(percent ?? 0)+'%');
      value.textContent=percent===null ? '' : percent+'%';
      const message=phaseText(operation);
      if (feedback.textContent!==message) feedback.textContent=message;
      feedback.dataset.phase=operation?.phase || '';
      const busy=Boolean(busyRow(harness.id));
      for (const control of actions.querySelectorAll('button')) control.disabled=busy;
      renderOfficial(busy);
    }
    container.addEventListener('harness-maintenance-change',renderProgress);
    actions.prepend(progress);
    container.append(actions,feedback);
    renderProgress();
  }
  function storagePanel() {
    const panel=element('section','agent-storage');
    panel.id='pref-harness-storage';
    panel.tabIndex=-1;
    const title=element('strong','',uiText('智能体安装位置','Agent installation folder'));
    title.id='agent-storage-title';
    panel.setAttribute('aria-labelledby',title.id);
    const folder=element('div','agent-storage-path');
    const usage=element('span','preference-scope',uiText('正在计算占用空间…','Calculating storage…'));
    const status=element('div','agent-storage-status');
    status.setAttribute('role','status');
    const description=element('div','agent-storage-description');
    description.append(title,folder,usage);
    const actions=element('div','agent-storage-actions');
    const open=button(uiText('打开文件夹','Open folder'),'login-btn',()=>run('open'));
    const choose=button(uiText('更改位置','Change folder'),'login-btn',()=>run('choose'));
    const reset=button(uiText('恢复默认','Restore default'),'login-btn',()=>run('restore'));
    reset.hidden=true;
    actions.append(open,choose,reset);
    panel.append(description,actions,status);

    let info,working=false,sequence=0;
    function sync() {
      const busy=working || !!maintenance.activeId;
      open.disabled=busy || !info || info.offline;
      choose.disabled=busy || !info || info.offline;
      reset.disabled=busy || !info;
      reset.hidden=!info?.custom;
      panel.setAttribute('aria-busy',String(working || maintenance.activeId==='storage'));
    }
    async function refresh() {
      const request=++sequence;
      try {
        const next=await api.harnessStorage('info');
        if (request!==sequence) return;
        info=next;
        folder.textContent=info.directory;
        const {count,bytes}=info;
        const size=bytes>=1024**3 ? (bytes/1024**3).toFixed(2)+' GB' :
          bytes>=1024**2 ? (bytes/1024**2).toFixed(1)+' MB' : bytes ? Math.ceil(bytes/1024)+' KB' : '0 B';
        usage.textContent=info.error ? providerError(info.error) :
          uiText('已安装 '+count+' 个智能体 · 占用 '+size+'（含回滚版本）',
            count+' installed · '+size+' used including rollback versions');
      } catch (error) { usage.textContent=providerError(error); }
      sync();
    }
    async function run(action) {
      if (working) return;
      working=true; sync();
      status.textContent='';
      try {
        const result=await api.harnessStorage(action);
        if (action==='open' || result.cancelled) return;
        await refresh();
        await detect();
        if (panel.isConnected) refreshAgentSettings();
        status.textContent=result.cleanupFailed ? uiText('已切换位置。旧目录中的部分副本未能清理。',
          'Folder changed. Some old copies could not be removed.') : result.reset ?
          uiText('已恢复默认位置，原目录的文件已保留。','Default restored. The old files were kept.') :
          uiText('已更新安装位置。','Installation folder updated.');
      } catch (error) {status.textContent=providerError(error);}
      finally {working=false;sync();}
    }
    panel.addEventListener('harness-maintenance-change',()=>{
      sync();
      if (maintenance.activeId==='storage') status.textContent=uiText('正在迁移并校验智能体…','Moving and verifying agents…');
      else if (!maintenance.activeId) {
        status.textContent='';
        void refresh();
      }
    });
    sync();
    void refresh();
    return panel;
  }
  return {append,storagePanel};
})();

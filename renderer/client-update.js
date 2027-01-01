'use strict';

window.CognixClientUpdate = (() => {
  // The main process owns the transfer. All surfaces here render its last snapshot.
  const client = () => window.cognix.maintenance;
  const dialog = () => $('clientUpdateDialog');
  const t = (...args) => window.CognixI18n.t(...args);
  let state = {phase:'idle'};
  let sequence = 0, pending = '', settings;
  const amount = bytes => bytes>0 && bytes<1000 ? bytes+' B' : bytes>0 && bytes<1e6 ?
    (bytes / 1e3).toFixed(1)+' KB' : (bytes / 1e6).toFixed(1)+' MB';
  const percent = () => state.size ? Math.min(100,Math.floor((state.received || 0) / state.size * 100))+'%' : '';
  const visible = () => !state.skipped && (['available','downloading','migrating','verifying','ready','installing'].includes(state.phase) ||
    state.phase === 'error' && (state.reason==='install' || ['download','install'].includes(state.retry)));

  function edition() {
    return {
      installer:t('Windows 安装版','Windows installer'),portable:t('Windows 便携版','Windows portable'),
      arm64:t('macOS · Apple 芯片','macOS · Apple silicon'),x64:'macOS · Intel',
    }[state.kind] || '';
  }

  function errorText() {
    const errors = {
      offline:t('无法连接 GitHub 或其他可用更新源，请检查网络。','Could not reach GitHub or another update source. Check your connection.'),
      limited:t('GitHub 请求已限流，请稍后重试。','GitHub rate-limited this request. Try again later.'),
      unavailable:t('更新服务暂时不可用，请稍后重试。','Update service unavailable. Try again later.'),
      invalid:t('发布信息不完整，请查看发布页。','Incomplete release information. Check the releases page.'),
      signature:t('更新清单签名未通过验证，已停止更新。','The update signature could not be verified. Update stopped.'),
      expired:t('更新清单已过期，请确认系统时间或稍后重试。','The update manifest has expired. Check the system clock or try again later.'),
      conflict:t('发布版本或文件校验信息不一致，已停止更新。','Release versions or file digests disagree. Update stopped.'),
      rollback:t('收到较早的发布版本，已停止更新。','An older release was returned. Update stopped.'),
      unsupported:t('此设备暂不支持应用内更新。','In-app updates are unavailable on this device.'),
      'missing-asset':t('此版本暂无适用于本机的安装包。','This release has no matching package for this device.'),
      integrity:t('文件校验失败，请重新下载。','The package failed verification. Download it again.'),
      download:t('下载失败，请检查网络后重试。','Download failed. Check your connection and try again.'),
      disk:t('无法保存更新，请检查磁盘空间和写入权限。','Could not save the update. Check disk space and write permissions.'),
      install:t('未能安装新版，请重试或前往发布页手动更新。','Installation failed. Retry or update manually from the releases page.'),
      manual:t('请从发布页下载适用于本机的版本并手动安装。','Download and install the matching package from the releases page.'),
      busy:t('仍有任务需要处理，请稍后重试。','Tasks are still active. Try again later.'),
    };
    return errors[state.reason] || t('更新失败，请重试。','Update failed. Try again.');
  }

  function sourceText() {
    if (state.phase==='checking' || state.phase==='error' && state.retry==='check') return '';
    const names={github:'GitHub','github-web':t('GitHub 发布页','GitHub Releases'),
      site:t('CogniX 官网','CogniX website'),both:t('GitHub 与官网','GitHub and CogniX website')};
    const source=names[state.releaseSource],download=names[state.downloadSource];
    return [source && t('版本来源 ','Release source ')+source,
      state.releaseSigned && t('已验证签名','Signature verified'),
      download && download!==source && t('下载来源 ','Download source ')+download].filter(Boolean).join(' · ');
  }

  function headline() {
    switch (state.phase) {
      case 'checking': return t('正在检查更新…','Checking for updates…');
      case 'current': return t('已是最新版本','You’re up to date');
      case 'available': return t('发现新版本','Update available')+' '+state.version;
      case 'downloading': return t('正在下载','Downloading');
      case 'migrating': return t('正在转换本地更新缓存…','Converting the cached update…');
      case 'verifying': return t('正在验证更新…','Verifying update…');
      case 'ready': return t('重启以更新','Restart to update');
      case 'installing': return t('正在准备重启…','Preparing to restart…');
      case 'error': return t('更新失败','Update failed');
      case 'unsupported': return t('手动更新','Manual update');
      default: return t('检查更新','Check for updates');
    }
  }

  function transferSummary() {
    const {phase,transferMode,size,downloadedBytes,downloadSize,resumedBytes=0} = state;
    if (!transferMode || !['downloading','migrating','verifying','ready'].includes(phase) ||
        !size || !Number.isSafeInteger(downloadedBytes)) return null;
    const delta = transferMode==='delta';
    const mode = delta ? t('增量下载','Delta download') : t('下载量','Downloaded');
    const bytes = mode+' '+amount(downloadedBytes)+(phase==='downloading' && downloadSize>0 ? ' / '+amount(downloadSize) : '');
    // A resumed prefix already cost bandwidth on a previous attempt. Only
    // bytes avoided across the whole transfer count as savings.
    const done = phase==='ready';
    const saved = size - (done ? downloadedBytes : downloadSize) - resumedBytes;
    const fraction = Math.round(saved/size*1000)/10;
    const savings = delta && saved>0 ?
      (done ? t('已节省','Saved') : t('预计节省','Est. savings'))+' '+amount(saved)+(fraction>0 ? ' ('+fraction+'%)' : '') : '';
    const detail = [
      transferMode==='fallback' && t('已改用完整包，下载量包含之前的增量尝试。','Switched to the full package. The total includes the delta attempt.'),
      resumedBytes>0 && t('从 '+amount(resumedBytes)+' 处续传。','Resumed from '+amount(resumedBytes)+'.'),
    ].filter(Boolean).join(' ');
    return {bytes,savings,detail};
  }

  function drawSidebar(summary) {
    const trigger = $('clientUpdateButton');
    trigger.hidden = !visible();
    $('toggleSidebar').toggleAttribute('data-client-update',!trigger.hidden);
    if (trigger.hidden) return;
    const {phase,notes} = state;
    if (trigger.dataset.phase !== phase) {
      trigger.dataset.phase = phase;
      $('clientUpdateIcon').replaceChildren(CognixIcon(['available','downloading'].includes(phase) ? 'arrow-down' : 'refresh'));
    }
    const label = phase==='error' ? t('更新失败，点击重试','Update failed · Retry') :
      [headline(),phase==='downloading' && percent()].filter(Boolean).join(' ');
    $('clientUpdateLabel').textContent = label;
    trigger.title = phase==='error' ? errorText() :
      [label,summary?.bytes,summary?.savings,summary?.detail,notes?.slice(0,320)].filter(Boolean).join('\n');
  }

  function drawSettings() {
    if (!settings) return;
    const {check,status,toggle,caption,hint} = settings;
    if (!check.isConnected) { settings = null; return; }
    const {phase,autoDownload,skipped} = state;
    toggle.checked = !!autoDownload;
    toggle.disabled = !!pending || ['installing','unsupported'].includes(phase);
    caption.textContent = t('自动下载客户端更新','Automatically download app updates');
    hint.textContent = t('后台检查新版，重启前征求确认。智能体 CLI 单独更新。',
      'Checks in the background and asks before restarting. Agent CLIs update separately.');
    check.disabled = !!pending || ['checking','installing'].includes(phase);
    check.textContent = visible() ? t('查看更新','View update') : phase==='error' ? t('重新检查','Check again') : t('检查更新','Check for updates');
    status.dataset.state = ['error','unsupported'].includes(phase) ? 'error' :
      ['checking','downloading','migrating','verifying','installing'].includes(phase) ? 'busy' : 'info';
    status.textContent = skipped ? t('已跳过此版本','Skipped this version')+' · '+state.version :
      ['error','unsupported'].includes(phase) ? errorText() :
      phase==='idle' ? '' : [headline(),edition(),sourceText()].filter(Boolean).join(' · ');
  }

  function drawDialog(summary) {
    const panel = dialog();
    const {phase,notes,version,currentVersion,received,size} = state;
    const migrating = phase==='migrating';
    const transfer = phase==='downloading' || migrating;
    const error = ['error','unsupported'].includes(phase);
    const title = headline();
    if ($('clientUpdateTitle').textContent !== title) $('clientUpdateTitle').textContent = title;
    const versions = [currentVersion,version!==currentVersion && version].filter(Boolean).join(' → ');
    const packageSize = summary ? t('完整包','Full package')+' '+amount(size) : !transfer && size && amount(size);
    const packageInfo = [edition(),packageSize].filter(Boolean).join(' · ');
    const info=['CogniX '+versions,packageInfo].filter(Boolean).join(summary ? '\n' : ' · ');
    $('clientUpdateMeta').textContent = [info,sourceText()].filter(Boolean).join('\n');
    const details = $('clientUpdateNotes');
    details.hidden = !notes;
    // Release notes come from the network. Do not parse them as HTML or actionable links.
    if (details.textContent !== (notes || '')) details.textContent = notes || '';
    $('clientUpdateTransfer').hidden = !transfer && !summary;
    $('clientUpdateProgressRow').hidden = !transfer || migrating;
    $('clientUpdateBytes').textContent = summary?.bytes || (transfer ? [amount(received || 0),size && amount(size)].filter(Boolean).join(' / ') : '');
    $('clientUpdateSavings').textContent = summary?.savings || '';
    $('clientUpdateResume').textContent = summary?.detail || '';
    if (transfer && !migrating) {
      const progress = $('clientUpdateProgress');
      const progressLabel = t('更新进度','Update progress');
      progress.setAttribute('aria-label',progressLabel);
      if (size) {progress.max=size; progress.value=received || 0;}
      else progress.removeAttribute('value');
      $('clientUpdatePercent').textContent = size ? progressLabel+' '+percent() : '';
    }
    const hint = $('clientUpdateHint');
    hint.textContent = error ? errorText() :
      migrating ? t('正在用旧版安装包准备增量更新。关闭窗口后将继续转换。','Preparing a delta update from the old disk image. Conversion continues in the background.') :
      phase==='ready' ? t('更新将关闭并重新打开 CogniX。','CogniX will close and reopen to finish updating.') :
      transfer ? t('关闭窗口后将继续下载。','Closing this window keeps the download running.') : '';
    const actions = $('clientUpdateActions');
    const layout = [phase,version,state.retry,state.reason,document.documentElement.lang].join(':');
    if (actions.dataset.layout !== layout) {
      actions.dataset.layout = layout;
      const focused = actions.contains(document.activeElement);
      actions.replaceChildren();
      const add = (action,label,primary=false) => {
        const item = button(label,'dialog-btn'+(primary?' primary':''),() => {
          if (action==='later') panel.close();
          else if (action==='manual') window.cognix.openSource('https://github.com/linmumu009/CogniX/releases')
            .catch(()=>notice(t('无法打开系统浏览器。','Could not open your browser.')));
          else void run(action);
        });
        item.dataset.action = action;
        actions.append(item);
      };
      if (phase==='available' || phase==='ready') add('check',t('重新检查','Check again'));
      if (phase==='available') add('skip',t('跳过此版本','Skip version'));
      if (transfer) add('cancel',migrating ? t('取消更新','Cancel update') : t('取消下载','Cancel download'));
      add('later',migrating ? t('后台继续','Continue in background') :
        transfer ? t('后台下载','Keep downloading') : t('稍后','Later'),transfer);
      if (phase==='available') add('download',t('下载更新','Download update'),true);
      if (phase==='ready') add('install',t('重启以更新','Restart to update'),true);
      if (error) {
        add('manual',t('查看发布页','View releases'));
        if (state.retry) add('retry',state.retry==='install' ? t('重试并重启','Retry and restart') : t('重试','Retry'),true);
      }
      if (focused) $('clientUpdateClose').focus();
    }
    for (const item of actions.children) item.disabled = !!pending && item.dataset.action!=='later';
    panel.dataset.phase = phase;
  }

  function draw() {
    const summary = transferSummary();
    drawSidebar(summary);
    drawSettings();
    if (dialog().open) {
      if (state.skipped || state.phase==='idle') dialog().close();
      else drawDialog(summary);
    }
  }

  function show() {
    drawDialog(transferSummary());
    if (!dialog().open) dialog().showModal();
  }

  async function run(action) {
    if (pending && action!=='status') return;
    const request = ++sequence;
    if (action!=='status') pending=action;
    draw();
    try {
      const target = ['download','cancel','skip','install','retry'].includes(action) ? state.version : undefined;
      const result = await client().update(action,target);
      // A progress event or newer request may have superseded this response.
      if (sequence===request) state = result;
    } catch {
      if (sequence===request) state = {...state,phase:'error',reason:'unavailable',retry:'check'};
    } finally {
      if (sequence===request) {pending=''; draw();}
    }
  }

  async function check(control) {
    if (!visible()) await run('check');
    if (visible() && control.isConnected && control.getClientRects().length && !dialog().open) show();
  }

  function mount(about,check,status) {
    const row = element('label','desktop-option'), copy = element('span');
    const caption = element('strong'),hint = element('small'),toggle = element('input','settings-switch');
    toggle.id = 'clientUpdateAuto';
    toggle.type = 'checkbox';
    toggle.setAttribute('role','switch');
    toggle.onchange = () => run(toggle.checked ? 'enable-auto' : 'disable-auto');
    copy.append(caption,hint);row.append(copy,toggle);about.append(row);
    settings = {check,status,toggle,caption,hint};
    drawSettings();
  }

  function start() {
    if (!window.cognix?.maintenance?.update) return;
    $('clientUpdateButton').onclick = show;
    $('clientUpdateClose').onclick = () => dialog().close();
    document.addEventListener('cognix:language',draw);
    client().onUpdate(result => {
      // The intermediate checking event may arrive before the IPC reply,
      // with the matching available event still queued behind the reply.
      if (pending!=='check' || result.phase!=='checking') {
        sequence++;
        pending='';
      }
      state=result;
      draw();
    });
    void run('status');
  }

  return {start,mount,check};
})();

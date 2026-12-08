'use strict';

window.CognixHarnessUpdates = (() => {
  let pending, initialized = false;
  let maintenance = {revision:-1,operations:[]};
  const requestErrors = new Map();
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
    maintenance=state;
    if (state.activeId) requestErrors.delete(state.activeId);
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
  function append(container, harness, detected, refresh) {
    const update = detected?.update;
    if (!update || !api?.installHarness || !/^win/i.test(navigator.platform)) return;
    if (!initialized) {
      initialized=true;
      api.onHarnessMaintenance(accept);
      api.harnessMaintenanceState().then(accept).catch(()=>{});
    }
    const note = element('p','provider-detail',
      uiText('官方维护版本','Pinned official release')+' '+update.targetVersion+' · '+uiText(...states[update.state]));
    if (harness.id === 'codex' && update.targetVersion === '0.173.0' && update.state !== 'newer') {
      note.append(document.createTextNode(' · '+uiText(
        '0.173.0 支持对话、会话恢复和操作批准。内置标签读取及扩展管理仍使用 0.117.0。',
        'Codex 0.173.0 supports chat, session resume and approvals. In-app tab access and extension management use 0.117.0.')));
    } else if (detected.available && !detected.versionVerified) {
      note.append(document.createTextNode(' · '+uiText(
        '尚未验证现用版本的供应商协议兼容性。','Provider protocol compatibility has not been verified on the installed version.')));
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
    const add = (title,action) => {
      const control = button(title,'login-btn',async () => {
        if (pending || maintenance.activeId) return;
        pending={id:harness.id,phase:action==='rollback' ? 'restoring' : 'preparing',revision:maintenance.revision};
        requestErrors.delete(harness.id);
        refreshRows();
        try {
          await api.installHarness(harness.id,action);
        } catch (error) {
          requestErrors.set(harness.id,{id:harness.id,phase:'failed',error});
        } finally {
          try { await refresh(); } finally { pending=undefined; refreshRows(); }
        }
      });
      control.dataset.operation = action;
      control.dataset.harness = harness.id;
      actions.append(control);
    };
    if (update.state === 'update') add(uiText('更新官方 CLI','Update official CLI'),'update');
    if (['missing','incompatible','unknown'].includes(update.state)) add(uiText('安装官方维护版本','Install pinned official release'),'install');
    if (update.state === 'current') add(uiText('重新安装此版本','Reinstall this version'),'install');
    if (update.canRollback) {
      const source = {bundle:['随包 CLI','bundled CLI'],npm:['系统 npm CLI','system npm CLI'],path:['系统 PATH CLI','system PATH CLI']};
      const target = update.previousVersion || (update.external && uiText(...source[update.external.kind])+' '+update.external.version);
      add(uiText('恢复 ','Restore ')+(target || uiText('原 CLI','previous CLI')),'rollback');
    }
    function renderProgress() {
      const reported=maintenance.operations.find(record=>record.id===harness.id);
      const starting=pending?.id===harness.id && pending.revision===maintenance.revision;
      const operation=requestErrors.get(harness.id) || (starting ? pending : reported);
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
      for (const control of actions.querySelectorAll('button')) control.disabled=Boolean(pending || maintenance.activeId);
    }
    container.addEventListener('harness-maintenance-change',renderProgress);
    actions.prepend(progress);
    container.append(note,actions,feedback);
    renderProgress();
  }
  return {append};
})();

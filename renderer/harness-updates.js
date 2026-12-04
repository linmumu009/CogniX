'use strict';

window.CognixHarnessUpdates = (() => {
  let pending;
  const messages = new Map();
  const states = {
    missing:['尚未检测到可用 CLI','No working CLI detected'],
    incompatible:['已找到 CLI，启动或兼容检查未通过','CLI found, startup or compatibility check failed'],
    current:['已安装此版本','This version is installed'],
    update:['可更新','Update available'],
    newer:['现用版本较新','The installed version is newer'],
    unknown:['现用版本未知','Installed version unknown'],
  };
  function append(container, harness, detected, refresh) {
    const update = detected?.update;
    if (!update || !api?.installHarness || !/^win/i.test(navigator.platform)) return;
    const note = element('p','provider-detail',
      uiText('官方维护版本','Pinned official release')+' '+update.targetVersion+' · '+uiText(...states[update.state]));
    if (harness.id === 'codex' && update.targetVersion === '0.173.0' && update.state !== 'newer') {
      note.append(document.createTextNode(' · '+uiText(
        '0.173.0 已验证普通对话和会话恢复。内置标签读取及交互请求目前使用 0.117.0。',
        'Chat and session resume have been verified on 0.173.0. In-app tab access and interactive requests currently use 0.117.0.')));
    } else if (detected.available && !detected.versionVerified) {
      note.append(document.createTextNode(' · '+uiText(
        '尚未验证现用版本的供应商协议兼容性。','Provider protocol compatibility has not been verified on the installed version.')));
    }
    if (update.unconfirmedExternal) {
      note.append(document.createTextNode(' · '+uiText(
        '安装记录未能确认原 CLI 的来源和版本，无法自动回退。',
        'The original CLI source and version were not confirmed in the installation record. Automatic rollback is unavailable.')));
    }
    const actions = element('div','dialog-actions'), feedback = element('p','provider-detail');
    feedback.setAttribute('role','status');
    feedback.textContent = messages.get(harness.id) || '';
    const add = (title,action) => {
      const control = button(title,'login-btn',async () => {
        if (pending) return;
        pending = harness.id;
        for (const child of actions.children) child.disabled = true;
        feedback.textContent = action === 'rollback'
          ? uiText('正在验证并恢复原版本…','Checking and restoring the previous CLI…')
          : uiText('正在下载并校验官方 CLI…','Downloading and verifying the official CLI…');
        messages.set(harness.id,feedback.textContent);
        try {
          await api.installHarness(harness.id,action);
          messages.set(harness.id,action === 'rollback'
            ? uiText('已恢复原版本。','Previous CLI restored.')
            : uiText('已安装官方 CLI，启动检查通过。','Official CLI installed and startup check passed.'));
        } catch (error) {
          messages.set(harness.id,uiText('操作未完成。','Operation incomplete. ')+providerError(error));
        } finally {
          pending = undefined; feedback.textContent = messages.get(harness.id);
          try { await refresh(); } finally { for (const child of actions.children) child.disabled = false; }
        }
      });
      control.disabled = Boolean(pending);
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
    container.append(note,actions,feedback);
  }
  return {append};
})();

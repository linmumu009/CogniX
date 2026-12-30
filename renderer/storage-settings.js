'use strict';

(() => {
  const folders = {
    root:['统一数据目录','Main data folder','存储管理 数据位置 迁移 占用 磁盘空间 disk space usage'],
    chats:['聊天记录','Chat history','对话 会话 conversations'],
    attachments:['附件','Attachments','文件 图片 files images'],
    library:['资料库','Library','文档 资料 documents'],
    cache:['缓存','Cache','更新包 增量更新 断点续传 临时文件 downloads incremental updates resume temporary files'],
  };
  const search = [
    ...Object.entries(folders).map(([id,[zh,en,aliases]]) => ['storage','#storage-'+id,zh,en,
      aliases+' 存储 目录 位置 路径 更改 迁移 恢复 storage folder location path move reset']),
    ['storage','#storage-cleanup','自动清理缓存','Automatic cache cleanup','清除 释放空间 周期 浏览器 HTTP browser clear schedule interval'],
  ];

  const errors = {
    '存储位置包含链接、无效目录或无法确认的文件，请检查文件夹。':'Check the storage folder for links, invalid directories or unrecognized files.',
    '迁移期间数据或目标目录发生变化，已保留原位置。':'The data or destination changed during the move. The original location was kept.',
    '找不到原存储位置或目录标记。请重新连接原磁盘并检查目录。':'The original storage folder or its marker is missing. Reconnect the drive and check the folder.',
    '目标位置已有同类数据，无法覆盖。请选择其他空文件夹。':'That folder already contains data of this type. Choose another empty folder.',
    '请选择本机可写的空文件夹。':'Choose a writable, empty folder on this device.',
    '存储位置不能与应用、用户档案、CLI 或已选目录重叠。':'Storage folders cannot overlap with the app, profile, CLI or other selected folders.',
    '目标目录已有文件，请选择空文件夹。':'The destination contains files. Choose an empty folder.',
    '无法更改此存储位置。':'This storage location cannot be changed.',
    '目标磁盘可用空间不足，已保留原位置。':'Insufficient free space on the destination drive. The original location was kept.',
    '目标磁盘的可用空间不足。':'Insufficient free space on the destination drive.',
    '迁移文件校验失败。':'File verification failed during the move.',
    '存储位置已切换。旧位置仍有部分副本，请确认后再清理。':'Storage moved. Some copies remain in the previous folder. Check them before deleting.',
    '缓存目录发生变化，请重新检查存储位置。':'The cache folder changed. Check your storage locations.',
    '请选择有效的缓存清理周期。':'Choose a valid cleanup interval.',
    '正在运行任务或更新客户端，请稍后清理缓存。':'Wait for the task or app update to finish before clearing the cache.',
  };
  function displayError(error) {
    const message = providerError(error);
    const prefix = '存储迁移未完成，已保留原位置。';
    const suffix = ' 请检查目标目录中的副本。';
    if (message.startsWith(prefix)) {
      const remaining = message.endsWith(suffix);
      return uiText(prefix,'Storage could not be moved. The original location was kept. ')+
        displayError(message.slice(prefix.length,remaining ? -suffix.length : undefined))+
        (remaining ? uiText(suffix,' Check for copies in the destination folder.') : '');
    }
    const [first] = message.split('\n',1);
    return Object.hasOwn(errors,first) ? uiText(first,errors[first])+message.slice(first.length) : message;
  }

  function size(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    const units = ['B','KB','MB','GB','TB'];
    let unit = 0;
    while (bytes >= 1024 && unit < units.length-1) {bytes /= 1024;unit++;}
    return Number(bytes.toFixed(unit > 2 ? 2 : 1))+' '+units[unit];
  }

  function mount(slot,feedback) {
    const warning = element('p','settings-feedback');
    warning.dataset.state = 'error';
    warning.setAttribute('role','alert');
    const summary = element('div','storage-summary');
    const total = element('strong');
    const refresh = button(uiText('刷新','Refresh'),'login-btn',() => run('info'));
    refresh.id = 'storage-refresh';
    summary.append(total,refresh);
    slot.append(summary,warning,element('p','preference-scope',uiText(
      '更改统一目录后，CogniX 会在重启时迁移下方四类数据。已单独设置的目录会保留，选择「跟随统一目录」可将该类数据迁回。账号凭据、密钥和工作目录保持不变，智能体安装位置单独管理。',
      'Changing the main folder moves the four categories below on restart. Custom folders stay in place until you choose “Use main folder”. Accounts, keys and working directories stay where they are. Agent installations are managed separately.')));

    let info, busy = false;
    const rows = new Map();
    for (const [id,[zh,en]] of Object.entries(folders)) {
      const row = element('section','agent-storage storage-folder');
      row.id = 'storage-'+id;
      row.tabIndex = -1;
      const name = uiText(zh,en);
      const title = element('strong','',name);
      title.id = row.id+'-title';
      row.setAttribute('aria-labelledby',title.id);
      const location = element('span','storage-location');
      const path = element('div','agent-storage-path');
      const usage = element('span','preference-scope');
      const description = element('div','agent-storage-description');
      description.append(title,location,path,usage);
      const actions = element('div','agent-storage-actions');
      function control(action,label) {
        const item = button(label,'login-btn',() => run(action,id));
        item.dataset.action = action;
        item.setAttribute('aria-label',name+' · '+label);
        actions.append(item);
        return item;
      }
      const open = control('open',uiText('打开文件夹','Open folder'));
      const choose = control('choose',uiText('更改位置','Change folder'));
      const reset = control('reset',id === 'root' ? uiText('恢复默认','Restore default') : uiText('跟随统一目录','Use main folder'));
      const error = element('p','settings-feedback');
      error.dataset.state = 'error';
      row.append(description,actions,error);
      slot.append(row);
      rows.set(id,{location,path,usage,open,choose,reset,error});
    }

    const cleanup = element('section','storage-cleanup');
    cleanup.id = 'storage-cleanup';
    cleanup.tabIndex = -1;
    const clean = button(uiText('清理缓存','Clear cache'),'login-btn',() => run('clean'));
    clean.id = 'storage-clean';
    const cleanable = element('strong');
    const manual = element('div','storage-line');
    manual.append(cleanable,clean);
    const detail = element('p','preference-scope');
    const automatic = element('div','storage-line');
    const schedule = element('select','preference-select');
    schedule.id = 'storage-schedule';
    const label = element('label','',uiText('自动清理缓存','Automatic cache cleanup'));
    label.htmlFor = schedule.id;
    schedule.append(new Option(uiText('关闭','Off'),'0'),new Option(uiText('每 7 天','Every 7 days'),'7'),
      new Option(uiText('每 30 天','Every 30 days'),'30'));
    schedule.onchange = () => run('schedule',Number(schedule.value));
    automatic.append(label,schedule);
    const last = element('p','preference-scope');
    cleanup.append(manual,detail,automatic,last);
    slot.append(cleanup);

    function sync() {
      refresh.disabled = busy;
      schedule.disabled = busy || !info;
      clean.disabled = busy || !info?.cache.cleanable;
      if (!busy) schedule.value = String(info?.cache.days ?? 0);
      for (const [id,row] of rows) {
        const folder = id === 'root' ? info?.root : info?.categories.find(item => item.id === id);
        row.open.disabled = row.choose.disabled = row.reset.disabled = busy || !folder;
        row.reset.hidden = !folder?.custom;
        if (!folder) continue;
        row.location.textContent = folder.custom ? uiText('自定义','Custom') :
          id === 'root' ? uiText('默认','Default') : uiText('跟随统一目录','Uses main folder');
        row.path.textContent = folder.path;
        const used = id === 'root' ? '' : uiText('占用 '+size(folder.bytes),size(folder.bytes)+' used')+' · ';
        row.usage.textContent = used+uiText('磁盘可用 '+size(folder.free),size(folder.free)+' free on disk');
        if (id === 'cache') {
          const {baseBytes,resumeBytes} = info.cache;
          if (baseBytes) row.usage.textContent += uiText(' · 当前安装包 '+size(baseBytes),' · Current package '+size(baseBytes));
          if (resumeBytes) row.usage.textContent += uiText(' · 可续传 '+size(resumeBytes),' · Resumable downloads '+size(resumeBytes));
        }
        row.error.textContent = folder.error ? displayError(folder.error) : '';
      }
      if (!info) return;
      warning.textContent = info.warning ? displayError(info.warning) : '';
      const bytes = size(info.root.bytes);
      total.textContent = uiText('四类数据共占用 '+bytes,'Total across four categories · '+bytes);
      const cache = info.cache;
      cleanable.textContent = uiText('可清理 '+size(cache.cleanable),size(cache.cleanable)+' available to clear');
      detail.textContent = uiText(
        '清理旧更新包、临时文件和浏览器 HTTP 缓存，不影响登录。保留待安装更新、用于增量更新的当前版本安装包和最近 7 天的续传数据。缓存占用含系统管理的 HTTP 缓存（'+size(cache.webBytes)+'）。',
        'Clears old updates, temporary files and browser HTTP cache without signing you out. Keeps pending updates, the current package for incremental updates and the last 7 days of resumable downloads. The total includes '+size(cache.webBytes)+' of HTTP cache managed by the system.');
      const when = cache.lastClean ? new Date(cache.lastClean).toLocaleString(document.documentElement.lang) : uiText('尚未清理','Never');
      last.textContent = uiText('上次清理 · ','Last cleanup · ')+when;
    }

    async function run(action,value) {
      if (busy) return;
      busy = true;
      sync();
      let restarting = false;
      try {
        const storage = window.cognix.storage;
        if (action === 'clean') feedback('busy',uiText('正在清理缓存…','Clearing cache…'));
        const request = action === 'info' ? null : await storage(action,value);
        if (request?.restarting) {
          restarting = true;
          feedback('busy',uiText('正在重启 CogniX 以迁移数据…','Restarting CogniX to move data…'));
          return;
        }
        feedback('busy',uiText('正在计算占用空间…','Calculating storage…'));
        info = await storage('info');
        let message = '';
        if (request?.cancelled) message = uiText('已取消。','Cancelled.');
        else if (action === 'clean') message = uiText('已释放 '+size(request.cleared)+'。','Freed '+size(request.cleared)+'.');
        else if (action === 'schedule') message = uiText('已保存自动清理设置。','Cleanup schedule saved.');
        else if (action === 'choose' || action === 'reset') message = uiText('已更新存储位置。','Storage location updated.');
        feedback('success',message);
      } catch (error) {feedback('error',displayError(error));}
      finally {
        busy = restarting;
        sync();
      }
    }
    const reload = () => run('info');
    void reload();
    return reload;
  }

  window.CognixStorage = {search,mount};
})();

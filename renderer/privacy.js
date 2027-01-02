'use strict';

window.CognixPrivacy = (() => {
  const client = window.cognix?.privacy;
  const labels = new WeakMap();
  let settings = {historyEnabled:false,memoryEnabled:false,storagePath:'',counts:{}};
  let received = 0;

  function apply(info) {
    if (!info || typeof info.historyEnabled !== 'boolean' || typeof info.memoryEnabled !== 'boolean') return;
    const historyChanged = received === 0 || info.historyEnabled !== settings.historyEnabled;
    settings = {...settings,...info};
    received++;
    if (historyChanged) window.CognixTemporary?.applyHistory(info.historyEnabled);
    document.dispatchEvent(new CustomEvent('cognix:privacy',{detail:settings}));
  }
  async function read() {
    if (!client) throw new Error(uiText('请在 CogniX 桌面端打开隐私设置。','Open privacy settings in the CogniX desktop app.'));
    const before = received;
    const info = await client.info();
    if (received === before) apply(info);
    return settings;
  }
  client?.onChanged(info => {
    if (typeof info?.historyEnabled === 'boolean') apply(info);
    else read().catch(() => {});
  });
  const ready = read().catch(() => {});

  function label(node,zh,en,values) {
    labels.set(node,[zh,en,values]);
    node.textContent = uiText(zh,en,values);
    return node;
  }
  document.addEventListener('cognix:language',() => {
    const panel = document.querySelector('#modal[open] .privacy-panel');
    if (!panel) return;
    const nodes = [...panel.querySelectorAll('*')];
    if (panel.parentElement === $('modalBody')) nodes.unshift($('modalTitle'));
    for (const node of nodes) {
      const pair = labels.get(node);
      if (pair) node.textContent=uiText(...pair);
    }
  });
  function report(node,error) {
    const message = String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');
    labels.delete(node);
    node.dataset.error='true';
    node.textContent=uiText(message);
  }
  function panel(zh,en,build) {
    openModal(uiText(zh,en),body => {
      label($('modalTitle'),zh,en);
      build(attachPanel(body,'h3'));
    },{surface:'settings'});
  }
  function attachPanel(body,heading) {
    const root = element('div','privacy-panel');
    const status = element('p','privacy-status settings-feedback');
    status.setAttribute('role','status');
    status.setAttribute('aria-live','polite');
    root.append(status); body.append(root);
    let pending = false;
    function busy(fn) {
      return async () => {
        if (pending) return;
        const focused = document.activeElement;
        pending=true;root.inert=true;root.setAttribute('aria-busy','true');
        labels.delete(status); status.dataset.error='false'; status.textContent='';
        try {await fn();}
        catch (error) {report(status,error);}
        finally {
          pending=false;root.inert=false;root.removeAttribute('aria-busy');
          if (root.isConnected && root.contains(focused) && document.activeElement === document.body)
            focused.focus();
        }
      };
    }
    function group(title,english) {
      const part = element('section');
      if (title) part.append(label(element(heading),title,english));
      root.insertBefore(part,status); return part;
    }
    return {root,status,busy,group};
  }
  const note = (zh,en) => label(element('p','modal-note'),zh,en);
  function whileOpen(root,event,update) {
    // Our shared dialog can replace its contents without a close event.
    const abort=new AbortController();
    const replaced=new MutationObserver(() => {if (!root.isConnected) abort.abort();});
    replaced.observe($('modalBody'),{childList:true,subtree:true});
    abort.signal.addEventListener('abort',() => replaced.disconnect(),{once:true});
    document.addEventListener(event,update,{signal:abort.signal});
    $('modal').addEventListener('close',() => {if (!$('modal').open) abort.abort();},{signal:abort.signal});
  }
  function action(zh,en,fn,id,style = '') {
    const control = label(button('','dialog-btn '+style,fn),zh,en);
    if (id) control.id=id;
    return control;
  }
  function actions(...controls) {
    const box = element('div','privacy-actions');
    box.append(...controls);return box;
  }
  function startTemporary() {
    if ($('modal').open) closeModal();
    window.CognixTemporary.open();
  }
  // This is an application-owned button in the static, already-parsed shell.
  document.getElementById('newTemporaryChat').onclick = startTemporary;

  async function exportData(chatId,status) {
    if (!await save(true)) throw new Error(uiText('请先保存当前草稿，再导出。','Save your draft before exporting.'));
    const result = await client.export(chatId ? {chatId} : {});
    if (result && status.isConnected) {
      label(status,'已导出到 {file}。','Exported to {file}.',{file:result.fileName});
    }
  }
  function exportChat(id,back = closeModal) {
    const chat = state.chats.find(item => item.id === id);
    if (!chat) return;
    panel('导出这段对话','Export this chat',({status,busy,group}) => {
      const part=group();
      part.append(element('strong','',chat.title),
        note('将保存所有消息版本、附件快照和图片、PDF 原件。导出文件可恢复到另一份 CogniX 档案，请妥善保管其中的明文内容。',
          'Saves all message versions, attachment snapshots, and original images and PDFs. You can restore this plaintext export into another CogniX profile.'),
        actions(action('取消','Cancel',back),action('选择保存位置…','Choose where to save…',busy(() => exportData(id,status)),'privacyExportOne','primary')));
    });
  }
  function entries(catalog) {
    const rows = catalog.personalMemory ? [{projectId:null,previous:catalog.personalMemory}] : [];
    for (const project of catalog.projects) {
      if (project.memory) rows.push({projectId:project.id,previous:project.memory,name:project.name});
    }
    return rows;
  }
  function memoryPanel() {
    panel('已保存的记忆','Saved memories',({root,status,busy,group}) => {
      const part=group();
      const rows=element('div');
      const checked = new Map();
      const clear = action('清除所选记忆…','Clear selected memories…',() => confirmMemory([...checked.values()]),'privacyClearMemories','danger');
      const all = action('全选','Select all',() => {
        for (const field of rows.querySelectorAll('input:not(:checked)')) field.click();
      },'privacySelectMemories');
      part.append(note('展开名称查看原文。选择要清除的个人或项目记忆。','Expand a name to read its contents. Select the personal or project memories you want to clear.'),rows,
        actions(all,clear,action('返回隐私与数据','Back to privacy and data',() => open('privacyMemories'))));
      let generation=0;
      async function load(catalog) {
        const version=++generation;
        clear.disabled = all.disabled = true;
        const items = entries(catalog || await window.cognix.projectsList());
        if (!rows.isConnected || version !== generation) return;
        checked.clear(); rows.replaceChildren();
        all.disabled=!items.length;
        if (!items.length) rows.append(note('没有已保存的记忆。','No memories are saved.'));
        for (const [index,item] of items.entries()) {
          const name = uiText(item.projectId ? '项目 · {name}' : '个人记忆',item.projectId ? 'Project · {name}' : 'Personal memory',{name:item.name});
          const row = element('div','privacy-memory');
          const field = element('input'); field.type='checkbox'; field.setAttribute('aria-label',name);
          field.onchange=() => {
            if (field.checked) checked.set(index,item);else checked.delete(index);
            clear.disabled=!checked.size;
          };
          const details=element('details');const summary=element('summary');
          if (item.projectId) label(summary,'项目 · {name}','Project · {name}',{name:item.name});
          else label(summary,'个人记忆','Personal memory');
          field.setAttribute('aria-labelledby','memory-label-'+index);summary.id='memory-label-'+index;
          const text=element('pre','',item.previous);text.tabIndex=0;
          details.append(summary,text);row.append(field,details);rows.append(row);
        }
      }
      const reload = action('刷新','Refresh',busy(load),'privacyRefreshMemories');
      rows.after(reload);
      whileOpen(root,'cognix-projects-changed',event => {load(event.detail).catch(error => report(status,error));});
      load().catch(error => report(status,error));
    });
  }
  function confirmMemory(items) {
    panel('清除所选记忆？','Clear the selected memories?',({status,busy,group}) => {
      const part=group();
      part.append(label(element('p'),'将清除 {n} 项已保存的记忆。','This will clear {n} saved memories.',{n:items.length}),
        note('已经复制到草稿、旧消息或备份中的快照仍可查看。可另行移除草稿附件、清除聊天历史，或删除导出的备份。CLI 和提供方保存的内容由其各自管理。',
          'Copies in drafts, earlier messages and backups remain readable. Remove draft attachments, clear history, or delete exported backups separately. CLI and provider records are managed by their respective providers.'),
        actions(action('返回记忆列表','Back to saved memories',memoryPanel),
          action('确认清除所选记忆','Clear these memories',busy(async () => {
            const next=await window.cognix.projectsChange({type:'clearMemory',items:items.map(({projectId,previous}) => ({projectId,previous}))});
            state.projectCatalog=next;
            document.dispatchEvent(new CustomEvent('cognix-projects-changed',{detail:next}));
            if (selected()) renderProjectContext(selected());
            memoryPanel();
            notice(uiText('已清除所选记忆。','Selected memories cleared.'));
          }),'privacyConfirmMemories','danger')));
    });
  }
  function previewImport(preview) {
    panel('还原备份','Restore backup',({status,busy,group}) => {
      const part=group();
      if (preview.sourceFormat === 'foreign') part.append(note('已识别第三方聊天文本。','Recognized a third-party text chat export.'));
      else if (preview.sourceFormat === 'legacy') part.append(note('已识别旧版 CogniX 聊天文件。','Recognized a legacy CogniX chat file.'));
      else part.append(note(preview.kind==='chat' ? 'CogniX 单聊备份' : 'CogniX 全量备份',preview.kind==='chat' ? 'CogniX single-chat backup' : 'CogniX full backup'));
      const stats=element('dl','privacy-summary');
      for (const [key,zh,en] of [['chats','对话','Chats'],['sealedChats','受保护的对话','Protected chats'],['images','可直接读取的原件（图片和 PDF，已去重）','Readable originals (unique images and PDFs)'],['projects','项目','Projects'],
        ['materials','资料库条目','Library items'],['schedules','计划任务（恢复后暂停）','Schedules (paused on import)'],['conflicts','与本机重复的对话','Conflicting chats']]) {
        if (Number.isSafeInteger(preview[key])) stats.append(label(element('dt'),zh,en),element('dd','',String(preview[key])));
      }
      part.append(stats);
      const conflict = element('select','preference-select');conflict.id='privacyConflict';
      const options=[['skip','使用已有项，跳过重复内容','Use existing items and skip duplicates'],['copy','保留两份副本','Keep both copies']];
      for (const [value,zh,en] of options) {const option = label(element('option'),zh,en);option.value=value;conflict.append(option);}
      const row=element('div','preference-row');
      const caption=label(element('label'),'对话或项目编号重复时','On matching chat or project IDs');caption.htmlFor=conflict.id;
      row.append(caption,conflict);part.append(row);
      part.append(note('还原后使用本机默认 CLI 配置和工作区，也可以重新选择供应商或授权目录。历史审批已失效，未发追问和终端命令由你决定是否执行。',
        'Restored chats use local CLI defaults and a local workspace. You can select a provider or authorize a folder again. Previous approvals expire. You choose whether to send queued follow-ups or run saved commands.'),
        actions(action('返回','Back',() => open('privacyImport')),action('还原到此设备','Restore to this device',busy(async () => {
          const result=await client.restore({token:preview.token,conflicts:conflict.value});
          if (!result) return;
          await window.CognixShared.refresh();
          rootSuccess(result);
        }),'privacyRestore','primary')));
    });
  }
  function rootSuccess(result) {
    panel('备份已还原','Backup restored',({group}) => {
      const part=group();
      part.append(label(element('p'),'已导入 {imported} 段对话，跳过 {skipped} 段。','Imported {imported} chats and skipped {skipped}.',result));
      const controls=actions(action('返回隐私与数据','Back to privacy and data',() => open('privacyImport')));
      if (result.firstChatId && state.chats.some(item => item.id===result.firstChatId)) {
        controls.append(action('打开已还原的对话','Open restored chat',() => {closeModal();openChat(result.firstChatId);},'privacyOpenRestored','primary'));
      } else if (result.sealedChats) {
        controls.append(action('查看受保护的对话','View protected chats',() => window.CognixVault.list(),'privacyOpenRestored'));
      }
      part.append(controls);
    });
  }
  function deliveryCopies() {
    panel('交付副本','Delivery copies',({root,status,busy,group})=>{
      const section=group();
      const usage=element('p','modal-note');
      const items=element('div','delivery-management');
      const {date,bytes}=window.CognixArtifactDelivery;
      async function load() {
        const {copies,limits,usage:totals}=await window.cognix.artifactDelivery('manage');
        if (!root.isConnected) return;
        label(usage,'已保留 {count} 份 · {used} / {limit}。每段对话最多 {chat}。','{count} saved · {used} / {limit}. Limit per chat {chat}.',
          {count:totals.count,used:bytes(totals.bytes),limit:bytes(limits.total),chat:bytes(limits.chat)});
        items.replaceChildren();
        for (const item of copies) {
          const row=element('div','delivery-management-item');
          const detail=element('span');
          detail.append(element('strong','',item.name),element('small','',[item.title,date(item.deliveredAt),bytes(item.size)].join(' · ')));
          detail.title=item.path;
          const remove=action('删除副本','Delete copy',()=>{
            if (!remove.dataset.confirm) {
              remove.dataset.confirm='true';label(remove,'确认删除副本','Confirm deletion');return;
            }
            void busy(async()=>{
              await window.cognix.artifactDelivery('forget',item);
              await load();
              label(status,'副本已删除，当前文件保持原样。','Copy deleted. The current file is unchanged.');
            })();
          },null,'danger');
          remove.onblur=()=>{delete remove.dataset.confirm;label(remove,'删除副本','Delete copy');};
          row.append(detail,remove);items.append(row);
        }
        if (!copies.length) items.append(note('没有可清理的交付副本。','No delivery copies to remove.'));
      }
      section.append(usage,note('仅列出普通对话保留的本机副本。受保护的对话需先解除保护。删除后可能无法再查看交付时版本。',
        'Only local copies from unlocked chats are shown. Unlock a protected chat to manage its copies. Deleting a copy can make the delivered version unavailable.'),
        items,actions(action('返回数据控制','Back to Data controls',()=>open('privacyDeliveries')),action('刷新','Refresh',busy(load))));
      void busy(load)();
    });
  }
  function clearPanel(scope) {
    const full=scope==='all-content';
    const returnTo = full ? 'privacyClearAll' : 'privacyClearHistory';
    panel(full?'清除全部本机内容？':'清除聊天历史？',full?'Clear all local content?':'Clear chat history?',({status,busy,group}) => {
      const part=group();
      part.append(note('将删除此档案中的全部对话、回答版本、草稿、对话内的图片和 PDF 原件，以及对应的交付副本、成果评论和评审。','Deletes every chat, reply version, draft, original chat image or PDF, and associated delivery copy, artifact comment and review in this profile.'));
      if (full) part.append(note('还将删除资料库、项目、Space 页面与版本、白板、已保存记忆和终端历史。','Also deletes the library, projects, Space pages and versions, whiteboards, saved memories and terminal history.'));
      else part.append(note('资料库、项目、Space 和独立保存的记忆保留在本机。','The library, projects, Spaces and separately saved memories stay on this device.'));
      part.append(note('工作目录里的文件、已导出的备份、已批准目录、模型连接、账号凭据和桌面设置会保留。CLI 与服务端的记录需在对应服务中管理。','Working-folder files, exported backups, approved folders, model connections, credentials and desktop settings are retained. Manage CLI and service records with their respective providers.'),
        actions(action('取消','Cancel',() => open(returnTo)),action('继续清除…','Continue clearing…',busy(async () => {
          const result=await client.clear({scope});
          if (!result || result.cancelled) {label(status,'已取消。','Cancelled.');return;}
          await window.CognixShared.refresh();
          open(returnTo,['所选范围已清除。','The selected data has been cleared.']);
        }),'privacyConfirmClear','danger')));
    });
  }
  function open(returnTo = null,privacyMessage) {
    window.CognixPreferences.open(returnTo,{page:'data',privacyMessage});
  }
  function mount(body,message) {
    const {root,status,busy,group} = attachPanel(body,'h5');
    root.prepend(label(element('h4','privacy-panel-title'),'隐私与数据','Privacy and data'));
    const scope=group('聊天与记忆','Chats and memory');
    const switches={};
    const path=element('code','privacy-path');path.id='privacyStoragePath';
    const totals=element('p','modal-note');
    function sync() {
      if (!root.isConnected) return;
      for (const [key,field] of Object.entries(switches)) {field.checked=settings[key];field.disabled=!received;}
      path.textContent=settings.storagePath || '—';
      const counts=settings.counts;
      if (counts && Number.isInteger(counts.chats))
        label(totals,'{chats} 段对话 · {projects} 个项目 · {materials} 份资料','{chats} chats · {projects} projects · {materials} library items',counts);
    }
    function toggle(key,zh,en,description,english,section=scope) {
      const row=element('label','desktop-option');const copy=element('span');const field=element('input','settings-switch');
      field.type='checkbox';field.id='privacy-'+key;row.htmlFor=field.id;
      field.setAttribute('role','switch');
      const title=label(element('strong'),zh,en);title.id=field.id+'-label';
      const hint=label(element('small'),description,english);hint.id=field.id+'-hint';
      field.setAttribute('aria-labelledby',title.id);field.setAttribute('aria-describedby',hint.id);
      field.onchange=busy(async () => {
        try {apply(await client.update({[key]:field.checked}));label(status,'已保存。','Saved.');}
        finally {sync();}
      });
      switches[key]=field;copy.append(title,hint);row.append(copy,field);section.append(row);
    }
    toggle('historyEnabled','保存聊天历史','Save chat history','关闭后，新提问使用临时聊天。已有历史可以继续查看。','Turn off to use temporary chats for new messages. Your saved history remains available to read.');
    toggle('memoryEnabled','允许选用已保存的记忆','Use saved memories','可逐轮勾选个人和项目记忆。关闭后，草稿或重试中的记忆快照也会暂停发送。CLI 和提供方可能保有此前收到的内容。','Choose personal or project memories for individual turns. Turning this off also excludes memory snapshots from drafts and retries. CLIs and providers may retain previously sent content.');
    scope.append(actions(action('查看与清理记忆','Review saved memories',memoryPanel,'privacyMemories'),
      action('新建临时聊天','Start a temporary chat',startTemporary,'privacyTemporary'),
      action('受保护的对话','Protected chats',() => window.CognixVault.list(),'privacyVault')));
    const security=group('权限与安全','Permissions and security');
    toggle('fileRewindEnabled','保留项目文件撤销副本','Keep local undo copies',
      '运行前在内存中读取部分小文件，仅为有写入记录的文件保留原件。限本机 7 天、总计 32 MiB，不随备份导出。关闭会清除可用副本。',
      'Reads a limited set of small project files into memory. Only files with recorded edits retain undo copies, locally for 7 days and up to 32 MiB. Excluded from exports. Turning off clears available copies.',security);
    toggle('internalThreads','项目线程协作','Project thread collaboration',
      '仅使用已安装到 CogniX 的智能体。每个线程单独使用模型额度，不自动查找外部程序。',
      'Only use agents installed in CogniX. Each thread uses model quota separately. No external discovery.',security);
    toggle('externalAgentRequests','允许请求调用外部智能体','Allow requests to use external agents',
      '明确指定外部智能体时，每轮先询问。关闭后拒绝此类请求。此项不限制普通开发工具，也不能隔离完全访问权限下的任意终端命令。',
      'Ask before each explicit external agent request. Turn off to deny these requests. This does not restrict development tools or sandbox arbitrary shell commands with full access.',security);
    security.append(note('不会为协作自动导入系统环境中的 API 密钥或外部登录信息。外部程序可能使用它自己的登录状态。',
      'Collaboration does not import system API keys or external sign-ins. External programs may use their own accounts.'));
    const backups=group('导出与迁移','Export and migration');
    backups.append(note('备份保留消息版本和附件。受保护的对话以密文迁移，其他内容可直接读取。全量备份还包括资料库、项目与记忆。导入后需要重新连接账号，工作目录中的文件另行迁移。',
      'Backups preserve message versions and attachments. Protected chats remain encrypted. Other content is readable. Full backups include the library, projects and memories. Reconnect accounts after import and move working-folder files separately.'),
      actions(action('导出当前对话…','Export current chat…',() => exportChat(selected()?.id,() => open('privacyExportChat')),'privacyExportChat'),
        action('全量备份…','Back up all content…',busy(() => exportData(null,status)),'privacyBackup'),
        action('导入或还原…','Import or restore…',busy(async () => {const preview=await client.previewImport();if (preview && root.isConnected && $('modal').open) previewImport(preview); }),'privacyImport')),
      note('也可导入 ChatGPT 导出的 conversations.json，或按 role、content 排列的文本消息。文件含图片、工具消息或缺失节点时，会在预览前提示原因。',
        'You can also import a ChatGPT conversations.json export or text messages with role and content fields. Files with images, tool messages or missing nodes will show an error before preview.'));
    const native = group('智能体原生会话','Native agent sessions');
    native.append(note('从 CogniX 管理的 CLI 目录预览并导入问答，或将不再使用的会话移入回收区。不会删除 CogniX 聊天。',
      'Preview and import messages from managed CLI profiles, or move unused sessions to recovery. Your CogniX chats stay intact.'),
      actions(action('导入原生会话…','Import native sessions…',() => window.CognixNativeHistory.open(),'nativeHistoryImport'),
        action('清理与恢复…','Clean up or restore…',() => window.CognixNativeCleanup.open(),'nativeHistoryCleanup')));
    const storage=group('本机档案','Local profile');
    const controls=actions(action('打开档案目录','Open profile folder',busy(() => client.openStorage()),'privacyOpenStorage'));
    if (window.cognix?.storage) {
      const manage=label(element('button','dialog-btn'),'管理存储位置','Manage storage');
      manage.type='button';
      manage.dataset.settingsPage='storage';
      controls.append(manage);
    }
    if (window.cognix?.artifactDelivery) controls.append(action('管理交付副本…','Manage delivery copies…',deliveryCopies,'privacyDeliveries'));
    storage.append(path,totals,controls);
    const cleanup=group('清理','Clear data');
    cleanup.append(actions(action('清除聊天历史…','Clear chat history…',() => clearPanel('history'),'privacyClearHistory','danger'),
      action('清除全部本机内容…','Clear all local content…',() => clearPanel('all-content'),'privacyClearAll','danger')));
    whileOpen(root,'cognix:privacy',sync);
    if (message) label(status,...message);
    sync();
    read().catch(error => {report(status,error);storage.append(action('重试','Retry',busy(read)));});
  }
  return {ready,open,mount,exportChat,get settings() {return settings;}};
})();

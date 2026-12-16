'use strict';

window.CognixMaintenance = (() => {
  const project = 'https://github.com/linmumu009/CogniX';
  const client = () => window.cognix.maintenance;
  const labels = new Map();
  const redrawValues = new WeakMap();
  function t(zh,en) {
    const pair = [zh,en];
    labels.set(zh,pair);labels.set(en,pair);
    return window.CognixI18n?.t(zh,en) ?? zh;
  }
  // Translate in place so a language change preserves focus and pending tests.
  document.addEventListener('cognix:language',() => {
    const root = document.querySelector('#modal[open] .maintenance');
    if (!root) return;
    const title = $('modalTitle');
    if (labels.has(title.textContent)) title.textContent=t(...labels.get(title.textContent));
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
    for (let node; (node=walker.nextNode());) {
      if (!node.parentElement.closest('select,textarea') && labels.has(node.data)) node.data=t(...labels.get(node.data));
    }
    for (const el of root.querySelectorAll('[aria-label]')) {
      const pair=labels.get(el.getAttribute('aria-label'));if (pair) el.setAttribute('aria-label',t(...pair));
    }
    redrawValues.get(root)?.();
  });
  const desc = text => element('p','modal-note',text);
  const action = (label,fn,id) => {
    const control = button(label,'dialog-btn',fn);
    if (id) control.id = id;
    return control;
  };
  function section(parent,title,heading = 'h3') {
    const group = element('section','maintenance-section');
    group.append(element(heading,'',title)); parent.append(group);
    return group;
  }
  function outcomes(parent) {
    const status = element('p','maintenance-status');
    status.setAttribute('role','status'); parent.append(status);
    return status;
  }
  function external(url) {
    return window.cognix.openSource(url).catch(() => notice(t('无法打开系统浏览器。','Could not open the system browser.')));
  }
  function welcome(back = () => open()) {
    openModal(t('入门指南','Getting started'),body => {
      const content = element('div','maintenance');body.append(content);
      const chat = section(content,t('开始第一段对话','Start your first chat'));
      const steps = element('ol','maintenance-steps');
      steps.append(
        element('li','',t('在「桌面设置 → 智能体管理」检查已安装的 CLI，在「模型设置」配置供应商。','Check installed CLIs in Desktop settings → Agent manager and configure providers in Model settings.')),
        element('li','',t('新建对话，在输入框下选择智能体、连接和模型。','Start a chat, then select an agent, connection, and model below the message box.')),
        element('li','',t('输入问题并发送。在桌面设置里可以更改发送键、外观和通知。','Type a question and send it. Desktop settings let you change the send key, appearance, and notifications.')),
      );
      chat.append(steps,action(t('配置聊天连接','Set up a chat connection'),() => CognixFirstConnection.open()),
        action(t('打开智能体管理','Open agent manager'),showManager),action(t('开始聊天','Start chatting'),() => {
        closeModal();newChat();$('prompt').focus();
      }));
      const help = section(content,t('键盘操作','Keyboard navigation'));
      help.append(desc(t('Ctrl+Shift+O 新建对话，F6 阅读最新回复，Shift+F6 返回输入框。Ctrl+Shift+P 打开命令面板，Ctrl+, 打开桌面设置。','Ctrl+Shift+O starts a chat, F6 reads the latest reply, and Shift+F6 returns to the composer. Ctrl+Shift+P opens commands and Ctrl+, opens desktop settings.')));
      help.append(action(t('打开桌面设置','Open desktop settings'),() => $('desktopSettings').click()),
        action(t('帮助与诊断','Help and diagnostics'),back));
    });
  }

  function updateLabel(status,channel) {
    const source = channel === 'source';
    const labels = {
      empty:t('尚未发布稳定的桌面版本。','No stable desktop release has been published.'),
      newer:source ? t('main 有较新的源码版本。','The main branch has a newer source version.') : t('有适用于本机的新版，可前往发布页下载。','A newer build for this computer is available on the releases page.'),
      current:source ? t('与当前客户端版本相同。','The version matches this client.') : t('已是最新的稳定版本。','This is the latest stable release.'),
      older:source ? t('当前客户端版本高于 main 标注的版本。','This client is ahead of the version on main.') : t('当前客户端版本高于已发布的稳定版本。','This client is ahead of the stable release.'),
      'source-only':t('最新稳定发行未提供适用于本机的安装包。','The latest stable release has no download for this computer.'),
      'not-found':t('公开渠道未返回此记录。','No public record was returned.'),
      limited:t('GitHub 请求已限流，请稍后重试。','GitHub rate-limited this request. Try again later.'),
      offline:t('无法连接 GitHub，请检查网络后重试。','Could not reach GitHub. Check the network and retry.'),
      invalid:t('版本信息格式异常，请查看项目页面。','The version metadata is invalid. Check the project page.'),
      unavailable:t('GitHub 暂时不可用，请稍后重试。','GitHub is unavailable. Try again later.'),
    };
    return [status.version,status.status ? 'HTTP '+status.status : '',labels[status.state]].filter(Boolean).join(' · ');
  }

  function formatReport(data) {
    const {desktop:info} = data;
    const reason = {
      ok:t('成功','OK'), auth:t('鉴权或账号权限失败，检查密钥或重新授权','Authentication or account access failed. Check the key or reconnect.'),
      vault:t('系统凭据无法解锁','Credential store is locked'),quota:t('达到限流或额度限制','Rate limit or quota reached'),
      timeout:t('请求超时','Request timed out'), 'workspace-trust':t('工作目录尚未受信任','Workspace trust is required'),
      bridge:t('Rust 桥接程序不可用','Rust bridge unavailable'),'missing-cli':t('找不到 CLI','CLI missing'),
      route:t('端点、协议、模型或 CLI 版本不匹配','Endpoint, protocol, model or CLI capabilities do not match'),
      network:t('无法连接到端点','Could not reach endpoint'),cancelled:t('操作已取消','Cancelled'),
      upstream:t('上游服务错误','Upstream service error'),probe:t('CLI 检测未完成','CLI probe incomplete'),
      failed:t('操作失败，未获得可识别的原因','Failed without a recognized cause'),
    };
    const stages = {catalog:t('模型目录','Model catalog'),model:t('单次推理测试','Model test'),
      turn:t('实际对话','Chat turn'),account:t('账号模型目录','Account catalog')};
    const kind = {provider:t('自定义连接','Custom connection'),chatgpt:'ChatGPT','qwen-subscription':t('Qwen 订阅','Qwen subscription'),
      'cli-default':t('CLI 配置','CLI configuration')};
    const lines = [
      'CogniX '+info.version+' · '+(info.packaged ? t('桌面发行版','Desktop release') : t('开发版','Development')),
      'Electron '+info.electron+' · '+info.platform+' '+info.arch,
      t('Rust 桥接程序','Rust bridge')+' · '+(info.bridge ? t('已找到','Present') : reason.bridge),'',
      t('本机 CLI','Local CLIs'),
      ...data.harnesses.map(row => [row.id,row.version || t('版本未知','Version unknown'),reason[row.result]].join(' · ')),
      '',t('连接与模型目录','Connections and catalogs'),
    ];
    if (data.connections) {
      for (const row of data.connections) lines.push([row.protocol,String(row.count)+' '+t('个连接','connections'),String(row.models)+' '+t('个模型','models')].join(' · '));
    } else lines.push(t('无法读取本机供应商配置。','Could not read local provider configuration.'));
    lines.push(data.accounts ? 'ChatGPT · '+data.accounts.connected+' / '+data.accounts.registered+' '+t('已连接','connected') :
      t('无法读取本机账号配置。','Could not read local account configuration.'));
    lines.push('',t('本次启动以来的最近连接结果','Recent connection results since startup'));
    if (!data.recent.length) lines.push(t('尚无目录查询或推理结果。','No catalog or inference results yet.'));
    for (const event of data.recent) lines.push([stages[event.stage],event.harness,kind[event.connectionType],
      event.protocol,reason[event.result]].filter(Boolean).join(' · '));
    return lines.join('\n');
  }

  function connectionRepair(root,refreshPreview,returnTo,repairConnectionId) {
    const group = section(root,t('连接修复','Connection repair'),'h4');
    const controls = element('div','maintenance-controls');
    const routes = element('div','maintenance-routes');
    const status = outcomes(group);
    group.append(routes,controls);
    const agents = action(t('管理 CLI','Manage CLIs'),undefined,'repairManageClis');
    agents.dataset.settingsPage = 'agents';
    const providers = action(t('模型设置','Model settings'),undefined,'repairModelSettings');
    providers.dataset.settingsPage = 'providers';
    const retry = action(t('重试读取连接','Retry loading connections'),load);
    retry.hidden = true;
    controls.append(agents,providers,retry);
    let loadSequence = 0;
    async function load() {
      const generation = ++loadSequence;
      const current = selected();
      retry.hidden = true;
      status.textContent = t('正在读取连接。','Loading connections.');
      try {
        const rows = await window.cognix.providers.list();
        if (!root.isConnected || generation !== loadSequence) return;
        const previous = routes.querySelector('#repairConnection')?.value || repairConnectionId;
        const previousHarness = routes.querySelector('#repairHarness')?.value;
        const previousModel = routes.querySelector('#repairModel')?.value;
        const focusId = routes.contains(document.activeElement) ? document.activeElement.id : '';
        status.textContent = '';
        if (!rows.length) {
          routes.replaceChildren();
          if (focusId) providers.focus({preventScroll:true});
          status.textContent = t('尚未保存供应商或账号连接。可配置新连接，或在智能体管理中检查 CLI。','No provider or account connections saved. Configure a connection or check the CLI in Agent manager.');
          return;
        }
        const connection = element('select','modal-input'), harness = element('select','modal-input'), model = element('select','modal-input');
        connection.id = 'repairConnection';harness.id = 'repairHarness';model.id = 'repairModel';
        for (const row of rows) connection.append(optionFor(row.id,connectionLabel(row)));
        for (const id of [previous,current?.providerId]) {
          if (rows.some(row => row.id === id)) {connection.value = id;break;}
        }
        const source = () => rows.find(row => row.id === connection.value);
        const repair = action(t('编辑所选连接','Edit selected connection'),() => {
          repair.dataset.settingsProviderId = connection.value;
        },'repairEdit');
        repair.dataset.settingsPage = 'providers';
        const test = action(t('发送测试请求','Send test request'),async () => {
          const request = {harness:harness.value,model:model.value,providerId:connection.value};
          connection.disabled = harness.disabled = model.disabled = test.disabled = true;
          status.textContent = t('正在等待所选模型回复。','Waiting for the selected model.');
          const attached = () => generation === loadSequence && root.isConnected;
          try {
            await window.cognix.providers.test(request);
            if (attached()) status.textContent = t('所选模型已返回测试回复。','The selected model returned a test reply.');
          } catch {
            if (attached()) status.textContent = t('测试失败。打开诊断预览查看原因，编辑连接后可重新测试。','Test failed. Preview diagnostics for the cause, edit the connection, then retry.');
          } finally {
            if (attached()) {
              connection.disabled = harness.disabled = model.disabled = test.disabled = false;
              refreshPreview();
            }
          }
        },'repairTest');
        const choose = () => {
          const row = source();
          const agents = (row.harnesses || []).filter(id => canUseConnection(id,row));
          harness.replaceChildren(...agents.map(id => optionFor(id,provider(id).name)));
          model.replaceChildren(...enabledModels(row).map(m=>optionFor(m.id,m.name || m.id)));
          if (agents.includes(current?.harness)) harness.value=current.harness;
          if (row.id === current?.providerId && enabledModels(row).some(m => m.id === current.model)) model.value=current.model;
          test.disabled=!harness.value || !model.value;
        };
        connection.onchange=choose;choose();
        if (connection.value === previous) {
          if ([...harness.options].some(option => option.value === previousHarness)) harness.value = previousHarness;
          if ([...model.options].some(option => option.value === previousModel)) model.value = previousModel;
        }
        routes.replaceChildren(providerField(t('要修复的连接','Connection to repair'),connection),
          providerField(t('测试用 CLI','Test CLI'),harness),providerField(t('测试模型','Test model'),model),
          desc(t('发送测试请求将通过官方 CLI 请求所选模型，可能消耗账号额度。','The test sends one request through the official CLI and may use account credit.')),repair,test);
        if (focusId) ($(focusId)?.matches(':enabled') ? $(focusId) : repair).focus({preventScroll:true});
        else if (generation === 1 && returnTo === repair.id && document.activeElement === $('settings-section-support-title')) repair.focus();
      } catch {
        if (!root.isConnected || generation !== loadSequence) return;
        status.textContent=t('读取连接失败。请检查本机配置后重试。','Could not read connections. Check local configuration and retry.');
        retry.hidden = false;
      }
    }
    void load();
    return load;
  }

  function open(returnTo = null,repairConnectionId) {
    window.CognixPreferences.open(returnTo,{page:'support',repairConnectionId});
  }
  function mount(body,returnTo,repairConnectionId) {
    const root = element('div','maintenance settings-maintenance');body.append(root);
    const about = section(root,t('客户端与更新','Client and updates'),'h4');
    const identity = desc('');identity.id='clientVersion';about.append(identity);
    about.append(desc(/^mac/i.test(navigator.platform) ?
      t('升级前先退出 CogniX，再从发布页下载与芯片匹配的 DMG。将新版拖入 Applications 后，会继续使用当前 macOS 用户的原档案。',
        'Quit CogniX before downloading the DMG for this Mac. Drag the new app into Applications to keep using the same profile.') :
      t('升级前先退出 CogniX，再运行发布页的 Windows 安装包。便携版可将新版 ZIP 解压到新目录后启动。同一 Windows 用户会沿用原有设置、聊天、资料库和单独安装的 CLI。若曾指定用户数据目录，启动新版时请沿用该目录。','Quit CogniX before running the new Windows installer. For the portable build, extract the new ZIP into a new folder and launch CogniX.exe. The same Windows user keeps their preferences, chats, library and separately installed CLIs. If you chose a custom user data folder, use it when starting the new version.')));
    let desktop,checked,previewed;
    const drawIdentity = info => {
      identity.textContent=['CogniX '+info.version,'Electron '+info.electron,info.platform+' '+info.arch,
        info.packaged ? t('桌面发行版','Desktop release') : t('开发版','Development')].join(' · ');
    };
    client().info().then(info => {
      desktop=info;drawIdentity(info);
    }).catch(()=>{identity.textContent=t('无法读取当前版本。','Could not read the client version.');});
    const update = outcomes(about);
    update.classList.add('settings-feedback');
    const drawCheck = result => {
      const failed = ['offline','unavailable','invalid','limited'];
      update.dataset.state=[result.release,result.source].every(item => failed.includes(item.state)) ? 'error' : 'info';
      update.replaceChildren(element('span','',t('GitHub 稳定发布','GitHub stable release')+' · '+updateLabel(result.release,'release')),
        element('span','',t('main 源码','Source on main')+' · '+updateLabel(result.source,'source')));
    };
    const check = action(t('检查更新','Check for updates'),async () => {
      check.disabled=true;checked=null;update.dataset.state='busy';update.textContent=t('正在检查 GitHub。','Checking GitHub.');
      try {
        checked=await client().check();drawCheck(checked);
      } catch {update.dataset.state='error';update.textContent=t('检查更新失败，请重试。','Update check failed. Try again.');}
      finally {check.disabled=false;}
    },'checkClientUpdate');
    about.append(check,action(t('查看发布页','View releases'),()=>external(project+'/releases')),
      action(t('打开使用文档','Open user guide'),()=>external(project+'/blob/main/README.md')));
    const help = section(root,t('帮助与反馈','Help and feedback'),'h4');
    help.append(action(t('入门指南','Getting started'),() => welcome(() => open('maintenanceGuide')),'maintenanceGuide'),
      action(t('在 GitHub 填写反馈','Write feedback on GitHub'),()=>external(project+'/issues/new')),
      desc(t('反馈将在浏览器中由你填写和提交。如需附上诊断，可先预览并复制。','Write and submit feedback in your browser. To attach diagnostics, preview and copy the report first.')));
    const diagnostics = section(root,t('本机诊断','Local diagnostics'),'h4');
    diagnostics.append(desc(t('预览会重新检测本机 CLI，列出匿名的连接数量和最近结果。','Preview checks local CLIs and lists anonymous connection counts and recent outcomes.')));
    const report = element('textarea','modal-input maintenance-report');
    report.id='diagnosticPreview';report.readOnly=true;report.hidden=true;
    report.setAttribute('aria-label',t('诊断预览','Diagnostic preview'));report.spellcheck=false;
    const feedback = outcomes(diagnostics);
    feedback.classList.add('settings-feedback');
    let generation = 0;
    const preview = action(t('预览或刷新诊断','Preview or refresh diagnostics'),async () => {
      const sequence=++generation;
      preview.disabled=true;copy.disabled=true;
      feedback.dataset.state='busy';feedback.textContent=t('正在检测本机 CLI。','Checking local CLIs.');
      try {
        const data=await client().report();
        if (sequence !== generation || !root.isConnected) return;
        previewed=data;report.value=formatReport(data);report.hidden=false;copy.disabled=false;
        feedback.dataset.state='success';feedback.textContent=t('诊断预览已就绪。','Diagnostic preview ready.');
      } catch {feedback.dataset.state='error';feedback.textContent=t('诊断读取失败，请重试。','Could not read diagnostics. Try again.');}
      finally {if (sequence===generation) preview.disabled=false;}
    },'previewDiagnostics');
    const copy = action(t('复制已预览的诊断','Copy previewed diagnostics'),async () => {
      try {await navigator.clipboard.writeText(report.value);feedback.textContent=t('诊断已复制。','Diagnostics copied.');}
      catch {report.focus();report.select();feedback.textContent=t('请按 Ctrl+C 复制所选预览。','Press Ctrl+C to copy the selected preview.');}
    },'copyDiagnostics');
    copy.disabled=true;
    diagnostics.append(preview,copy,report);
    redrawValues.set(root,() => {
      if (desktop) drawIdentity(desktop);
      if (checked) drawCheck(checked);
      if (previewed) report.value=formatReport(previewed);
    });
    return connectionRepair(root,()=>{if (!report.hidden && root.isConnected) preview.click();},returnTo,repairConnectionId);
  }
  return {open,mount,welcome};
})();

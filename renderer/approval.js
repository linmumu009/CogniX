'use strict';

window.CognixApproval = (() => {
  const displayed = new WeakMap();
  const requestCards = new Map();
  let requestTurn;
  const pendingChanges = new Set();
  let draftChoice, temporaryChoice;
  const policies = {
    unknown: ['待检测','Checking CLI','检测到本机智能体后，这里会显示它的批准方式。','The approval policy will appear after CLI detection.'],
    missing: ['不可用','Unavailable','尚未检测到此智能体。可在桌面设置的智能体管理中检查安装状态。','This CLI was not detected. Check its installation in Desktop Settings under Agent Manager.'],
    ask: ['请求批准','Ask for approval','需要额外权限时先问你。','Ask you before granting extra permissions.'],
    extension: ['扩展确认','Extension prompts','扩展需要确认时会问你。','Extensions ask you when they need confirmation.'],
    cli: ['CLI 默认','CLI default','按 CLI 设置处理，桌面无需确认。','Follow CLI settings without desktop approval prompts.'],
    fallback: ['CLI 默认','CLI default','当前版本按 CLI 设置处理批准。','This version handles approvals according to its CLI settings.'],
    media: ['CLI 默认','CLI default','发送附件时按 CLI 设置处理，额外权限请求会交给你确认。','Follow CLI settings and review permission requests for attachments.'],
    readonly: ['只读','Read-only','使用只读沙箱，拒绝交互授权。','Uses a read-only sandbox and denies approval requests.'],
    isolated: ['临时会话','Temporary session','使用独立配置，拒绝交互授权。','Uses isolated settings and denies approval requests.'],
    unrecorded: ['方式未记录','Mode not recorded','共享的运行记录没有提供本轮批准方式。','The shared run record did not include an approval mode.'],
    invalid: ['批准方式不可用','Approval mode unavailable','发送前选择可用的批准方式，或使用 CLI 默认。','Choose an available approval mode or use the CLI default before sending.'],
    'codex-ask': ['请求批准','Ask for approval','修改工作区外文件或联网前询问','Ask before editing files outside the workspace or using the internet.'],
    guardian: ['帮我批准','Approve for me','Codex 按风险自动批准或拒绝。','Codex assesses risk and automatically approves or denies requests.'],
    'codex-full-access': ['完全访问权限','Full access','可自由访问本机文件和互联网。','Allows unrestricted access to local files and the internet.'],
    'qwen-full-access': ['完全访问权限','Full access','跳过 Qwen 的常规批准，可运行命令和修改文件。','Skip routine Qwen approvals for commands and file changes.'],
    'deepseek-ask': ['工作区内修改','Workspace write','需要额外权限时询问你。','Edit files in the workspace and ask for extra permissions.'],
    'deepseek-read-only': ['仅可查看','Read only','禁止写入，拒绝额外权限请求。','Block file writes and decline extra permission requests.'],
    'deepseek-workspace': ['仅限工作区','Workspace only','可写入工作区和指定临时目录。自动拒绝额外权限请求。','Write only in the workspace and allowed temporary folders. Deny extra permission requests.'],
    'deepseek-full-access': ['完全权限','Full access','可直接执行命令和修改任意文件。','Run commands and change files outside the workspace without asking.'],
    'claude-full-access':['跳过权限确认','Bypass permissions','使用 Claude 的 bypassPermissions，可直接执行命令、修改文件。','Use Claude bypassPermissions to run commands and edit files without routine prompts.'],
    'qwen-yolo':['跳过批准（YOLO）','Skip prompts (YOLO)','由 Qwen 直接执行工具，现有沙箱限制仍适用。','Run Qwen tools without prompts. Existing sandbox restrictions still apply.'],
    'gemini-full-access':['跳过批准（YOLO）','Skip prompts (YOLO)','自动批准 Gemini 工具请求，仍受原生策略限制。','Automatically approve Gemini tools within native policy limits.'],
    'zcode-ask':['变更前确认','Ask before changes','修改文件前先询问你。','Ask before changing files.'],
    'zcode-edit':['自动编辑','Auto edit','自动修改文件，其他操作可能需确认。','Edit files automatically. Other actions may still require approval.'],
    'zcode-full-access':['完全访问','Full access','可直接执行命令和修改文件。','Run commands and edit files without routine prompts.'],
    'zcode-guarded':['自主模式','Autonomous mode','遇到有风险的操作时可能询问你。','Handle routine actions automatically. Risky actions may still prompt.'],
    'step-full-access':['完全访问权限','Full access','允许 Step Code 使用完全访问权限，需要额外确认。','Give Step Code full access. Additional confirmation is required.'],
    'antigravity-full-access':['跳过批准','Skip approvals','跳过逐项批准。终端沙箱仍由 Antigravity 管理。','Skip tool approval prompts. Antigravity still controls its terminal sandbox.'],
    'qwen-edit': ['自动批准编辑','Auto-approve edits','自动允许常规编辑，其他需要批准的操作会问你。','Allow routine edits and ask when other actions require approval.'],
    'codex-custom': ['自定义（config.toml）','Custom (config.toml)','按 CogniX 的 config.toml 授权。','Use the permissions in CogniX’s config.toml.'],
    never: ['拒绝额外权限','Deny extra permissions','需要额外权限的操作会被拦下。','Block actions that need extra permissions.'],
    default: ['拒绝权限请求','Deny permission requests','需要确认的操作会被拦下。','Block actions that need confirmation.'],
    edit: ['自动批准编辑','Auto-approve edits','自动允许常规编辑，其他操作可能仍需确认。','Allow routine edits. Other actions may still need confirmation.'],
    auto: ['自动审核','Review automatically','由 Qwen 判断哪些操作可以执行。','Let Qwen decide which actions can proceed.'],
    'antigravity-auto': ['自动批准','Auto-approve','按 Antigravity 的规则批准常规操作。','Let Antigravity approve routine actions under its rules.'],
    plan: ['计划模式','Plan mode','先做计划，限制文件修改和命令执行。','Plan first and restrict edits and commands.'],
    confirm: ['请求批准','Ask for approval','工具需要批准时先问你。','Ask you when a tool needs approval.'],
    'temporary-confirm': ['拒绝权限请求','Deny permission requests','需要你确认的操作会被自动拒绝。','Automatically deny actions that need your confirmation.'],
    'step-auto': ['自动批准','Auto-approve','按 Step Code 的规则批准常规操作。','Let Step Code approve routine actions under its rules.'],
  };
  const policyIcons = {ask:'task-approval',guardian:'spark',never:'lock',default:'lock','codex-full-access':'lock','qwen-full-access':'lock','qwen-edit':'edit','codex-custom':'settings',
    'claude-full-access':'lock','qwen-yolo':'lock','gemini-full-access':'lock','zcode-full-access':'lock',
    'codex-ask':'task-approval','deepseek-ask':'task-approval','zcode-ask':'task-approval','zcode-edit':'edit',
    'zcode-guarded':'task-approval','antigravity-full-access':'lock','step-full-access':'lock',
    'deepseek-read-only':'file','deepseek-workspace':'lock','deepseek-full-access':'lock',
    edit:'edit',auto:'spark','antigravity-auto':'spark',plan:'file',confirm:'task-approval','temporary-confirm':'task-approval','step-auto':'spark'};

  const requestTitles = {
    terminal:['终端','Terminal'],command:['执行命令','Run command'],file:['修改文件','Modify files'],permissions:['授予本轮权限','Grant permissions for this turn'],
  };
  const fieldLabels = {
    command:['命令','Command'],cwd:['工作目录','Working folder'],network:['网络访问','Network access'],
    read:['读取','Read'],write:['写入','Write'],add:['新增','Add'],update:['修改','Modify'],delete:['删除','Delete'],
    reason:['原因','Reason'],
  };
  const decisionOutcomes = {
    expired:['请求已失效。','The request expired.'],
    answer:['已发送答复。','Answer sent.'],
    deny:['已拒绝本次请求。','The request was denied.'],
    allow:['已确认本次请求。','The request was confirmed.'],
    allowRule:['已提交匹配规则。','Matching rule submitted.'],
    allowSession:['已在本会话允许。','Allowed for this session.'],
    cancel:['已取消请求。','The request was cancelled.'],
  };
  function requestTitle(item) {
    const operation = item.approval?.operation;
    const label = Object.hasOwn(requestTitles,operation) && requestTitles[operation];
    return label ? uiText(...label) : item.title;
  }
  function fieldText(field) {
    const label = Object.hasOwn(fieldLabels,field.kind) ? uiText(...fieldLabels[field.kind]) : '';
    if (!label) return field.text || '';
    return field.text ? label + ' · ' + field.text : label;
  }
  function requestDetail(item) {
    if (!Array.isArray(item.approval?.fields)) return item.detail;
    const lines = item.approval.fields.map(field => fieldText(field)+(field.detail ? '\n'+field.detail : ''));
    if (item.approval.operation === 'permissions') lines.push(
      uiText('仅本轮有效，停止运行即结束授权。','Applies to this turn only and ends when the run stops.'));
    return lines.join('\n');
  }
  function commandPreview(command) {
    // The full invocation remains in Details. Lead with the script when Codex
    // supplies the standard Windows PowerShell launcher and a quoted script.
    const wrapper = /^(?:"[^"\r\n]*[\\/](?:pwsh|powershell)\.exe"|(?:pwsh|powershell)(?:\.exe)?) +(?:(?:-NoLogo|-NoProfile|-NonInteractive) +)*-Command +"([\s\S]*)"$/i;
    return wrapper.exec(command)?.[1] || command;
  }
  function sessionScope(item) {
    if (item.rule && item.decisions?.includes('allowRule')) {
      const scope = item.rule.scope === 'project' ?
        uiText('ZCode 会保存当前项目的规则，后续匹配操作也可执行。','ZCode will save a rule for matching actions in this project, including future runs.') :
        uiText('Claude Code 仅在本轮使用此规则，部分操作仍可能询问。','Claude Code will apply this rule for this run only. Some actions can still prompt.');
      return scope+'\n'+item.rule.text;
    }
    const scope = item.approval?.session;
    if (scope === 'network') return uiText(
      '允许访问此主机，仅在当前 Codex 运行期间有效。',
      'Allow network access to this host for the current Codex run.');
    if (scope === 'command') return uiText(
      '允许此命令和 Codex 判定的类似命令，仅在当前运行期间有效。',
      'Allow this command and matching commands for the current Codex run.');
    return '';
  }

  function approvalActions(item) {
    return ['cancel','allowSession','allowRule','deny','allow'].filter(decision =>
      item.decisions?.includes(decision) && (decision !== 'allowRule' || item.rule?.text));
  }
  function decisionLabel(item,decision) {
    if (decision === 'allow') return item.extensionMethod ? uiText('确认','Confirm') : uiText('允许本次');
    if (decision === 'deny') return item.extensionMethod ? uiText('否','No') : uiText('拒绝本次');
    if (decision === 'allowRule') return item.rule?.scope === 'project' ?
      uiText('在此项目始终允许匹配操作','Always allow matches in project') : uiText('本轮允许匹配操作','Allow matches this run');
    if (decision === 'allowSession') return uiText('本会话允许','Allow for session');
    if (item.approval?.operation === 'command') return uiText('拒绝并停止本轮','Deny and stop this turn');
    return uiText('取消请求','Cancel request');
  }

  function requestCard(chatId,replyId,runId,item,prefill) {
    const question = item.kind === 'question';
    const card = element('article',question ? 'composer-question-card' : 'composer-approval-card');
    card.dataset.requestId = item.requestId;
    const header = element('div','request-header');
    const title = element('h3','composer-approval-title');
    title.tabIndex = -1;title.id = 'approval-title-'+item.requestId;
    card.setAttribute('aria-labelledby',title.id);
    const body = element('div','request-body');
    const actions = element('div','composer-approval-actions');
    const feedback = element('p','composer-approval-feedback');
    feedback.setAttribute('role','status');
    feedback.hidden = true;
    header.append(title);
    card.append(header,body,actions,feedback);

    async function submit(decision,answers) {
      const active = activeIn(chatId), chat = selected();
      if (!card.isConnected || chat?.id !== chatId || chat.headId !== replyId ||
          active?.id !== runId || active.reply.id !== replyId || stoppingRuns.has(runId) ||
          CognixTasks.responseState(active.reply,item)) return;
      feedback.hidden = true;
      try {await CognixTasks.respond(chatId,replyId,runId,item.requestId,decision,answers);}
      catch {
        if (card.isConnected) {
          feedback.hidden = false;
          feedback.textContent = uiText('提交失败，请检查请求是否仍有效。','Could not submit. Check whether the request is still pending.');
        }
      }
    }
    if (question) {
      CognixRequestQuestions.render({item,prefill,card,header,title,body,actions,submit});
      return card;
    }

    const rawDetail = requestDetail(item);
    const fields = item.approval?.fields || [];
    const reason = fields.find(field => field.kind === 'reason')?.text;
    const command = fields.find(field => field.kind === 'command')?.text;
    const network = fields.find(field => field.kind === 'network');
    const operation = item.approval?.operation;
    const terminal = operation === 'command' || operation === 'terminal' ||
      (rawDetail && !item.extensionMethod && /^(?:ZCode · )?(?:PowerShell|Bash|Shell|run_shell_command)$/i.test(item.title));
    const kind = terminal ? 'terminal' : operation === 'file' ? 'file' : 'task-approval';
    const tool = terminal && /^(?:ZCode · )?(?:PowerShell|Bash|Shell)$/i.test(item.title) ? ' · '+item.title : '';
    title.append(CognixIcon(kind),element('span','',terminal ? uiText('终端','Terminal')+tool :
      operation ? requestTitle(item) : uiText('操作确认','Confirmation')));
    let prompt = item.title;
    if (terminal) prompt = uiText('是否允许运行以下命令？','Allow this command to run?');
    else if (operation === 'file') prompt = uiText('是否允许修改以下文件？','Allow these file changes?');
    else if (operation === 'permissions') prompt = uiText('是否允许在本轮使用以下权限？','Grant these permissions for this turn?');
    body.append(element('p','request-prompt',reason || prompt));
    const preview = command ? [network && fieldText(network),commandPreview(command)].filter(Boolean).join('\n') :
      fields.length ? fields.filter(field => field.kind !== 'reason').map(fieldText).join('\n') : rawDetail;
    if (preview) body.append(element(item.extensionMethod ? 'p' : 'pre','composer-approval-preview',preview));
    if (operation === 'permissions')
      body.append(element('p','composer-approval-scope',uiText('仅本轮有效。','Applies to this turn only.')));
    if (rawDetail && rawDetail !== preview && !(operation === 'terminal' && command === preview)) {
      const details = element('pre','composer-approval-detail',rawDetail);
      details.id = 'approval-details-'+item.requestId;
      details.tabIndex = 0;details.hidden = true;
      const toggle = button(uiText('详情','Details'),'request-details-toggle',() => {
        details.hidden = !details.hidden;
        body.scrollTop = 0;
        toggle.setAttribute('aria-expanded',String(!details.hidden));
      });
      toggle.append(CognixIcon('chevron-down'));
      details.setAttribute('aria-label',uiText('请求详情','Request details'));
      toggle.setAttribute('aria-controls',details.id);
      toggle.setAttribute('aria-expanded','false');
      header.append(toggle);body.append(details);
    }

    const offered = approvalActions(item);
    function action(decision,label,key) {
      const control = button(label,'request-action',() => submit(decision));
      control.dataset.decision = decision;
      if (key) {
        const badge = element('kbd','',key);
        badge.setAttribute('aria-hidden','true');
        control.append(badge);
        control.setAttribute('aria-keyshortcuts',key === 'Esc' ? 'Escape' : 'Enter');
      }
      return control;
    }
    const deny = offered.includes('deny'), cancel = offered.includes('cancel');
    if (deny && cancel) {
      const close = operation === 'command' ? action('cancel',decisionLabel(item,'cancel')) :
        iconButton('x',decisionLabel(item,'cancel'),'request-close',() => submit('cancel'));
      close.dataset.decision = 'cancel';
      header.append(close);
    }
    if (deny || cancel) {
      const negative = deny ? 'deny' : 'cancel';
      const label = deny && !item.extensionMethod ? uiText('拒绝','Deny') : decisionLabel(item,negative);
      const reject = action(negative,label,'Esc');
      actions.append(reject);
      card.addEventListener('keydown',event => {
        if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented || event.repeat) return;
        event.preventDefault();event.stopPropagation();reject.click();
      });
    }
    const once = offered.includes('allow'), broad = offered.includes('allowRule') ? 'allowRule' : 'allowSession';
    const session = offered.includes(broad);
    const singleLabel = item.extensionMethod ? decisionLabel(item,'allow') : uiText('允许一次','Allow once');
    const broadLabel = broad === 'allowRule' ? decisionLabel(item,broad) : item.approval?.session === 'command' ? uiText('允许类似命令','Allow similar commands') :
      uiText('本轮允许此主机','Allow host for this run');
    if (once && session) {
      const split = element('div','request-split');
      const moreLabel = uiText('更多允许选项','More approval options');
      const more = iconButton('chevron-down',moreLabel,'request-more',() => {
        if (more.getAttribute('aria-disabled') === 'true') return;
        CognixSurfaces.open(more,moreLabel,[
          {label:singleLabel,action:() => submit('allow')},
          {label:broadLabel,hint:sessionScope(item),action:() => submit(broad)},
        ],{topEnd:true});
      });
      more.setAttribute('aria-haspopup','menu');
      more.setAttribute('aria-expanded','false');
      split.append(action('allow',singleLabel,'Enter'),more);
      actions.append(split);
    } else if (once) actions.append(action('allow',singleLabel,'Enter'));
    else if (session) {
      body.append(element('p','composer-approval-scope',sessionScope(item)));
      actions.append(action(broad,broadLabel));
    }
    return card;
  }

  function requests(chat,running) {
    const surface = $('composerApprovalRequests'), cards = $('composerApprovalCards');
    const menu = requestCards.size && surface.querySelector('.request-more[aria-expanded=true]');
    const activeElement = document.activeElement, hadFocus = surface.contains(activeElement) || Boolean(menu);
    const reply = running?.reply;
    const pending = reply && chat.headId === reply.id ? CognixTasks.waiting(reply) : [];
    const approvals = pending.filter(item => item.kind === 'approval' && item.requestId);
    const questions = pending.filter(item => item.kind === 'question' && item.requestId &&
      item.decisions?.includes('answer') && item.questions?.length);
    const visible = [...approvals,...questions];
    const turn = chat.id+':'+chat.headId+':'+(running?.id || '');
    const turnChanged = turn !== requestTurn;
    if (turnChanged) {
      cards.replaceChildren();requestCards.clear();requestTurn = turn;
    }
    surface.hidden = visible.length === 0;
    const heading = $('composerApprovalsHeading').querySelector('span');
    heading.textContent = visible.length > 1 ?
      uiText('{n} 项待处理','{n} pending requests',{n:visible.length}) :
      questions.length ? uiText('等待答复','Answer needed') : uiText('等待批准','Approval needed');
    const other = $('composerOtherRequests');
    const others = pending.filter(item => !(approvals.length ? approvals : questions).includes(item));
    const otherCount = others.length;
    $('composerRequestsHeader').hidden = visible.length < 2 && !otherCount;
    other.hidden = otherCount === 0;
    other.textContent = uiText('查看其他 {n} 项请求',otherCount === 1 ? 'View 1 other request' : 'View {n} other requests',{n:otherCount});
    other.onclick = otherCount ? () => CognixTasks.open(chat.id,reply.id,other,false,others[0].id) : null;
    const retained = new Set();
    for (const item of visible) {
      retained.add(item.requestId);
      const prefill = CognixTasks.requestPrefill(reply,item);
      const signature = JSON.stringify([document.documentElement.lang,item.title,item.detail,item.approval,item.rule,item.decisions,item.questions,Boolean(prefill)]);
      let entry = requestCards.get(item.requestId);
      if (entry?.signature !== signature) {
        const card = requestCard(chat.id,reply.id,running.id,item,prefill);
        if (entry) entry.card.replaceWith(card);
        else cards.append(card);
        entry = {card,signature};requestCards.set(item.requestId,entry);
      }
      const response = CognixTasks.responseState(reply,item);
      const disabled = Boolean(response || stoppingRuns.has(running.id));
      if (response === 'sending') entry.card.setAttribute('aria-busy','true');
      else entry.card.removeAttribute('aria-busy');
      for (const action of entry.card.querySelectorAll('[data-decision],.request-more')) action.setAttribute('aria-disabled',String(disabled));
    }
    let lastOutcome;
    const timeline = reply?.timeline || (requestCards.size && chat.messages.find(message => message.id === chat.headId)?.timeline);
    for (const [id,{card}] of requestCards) if (!retained.has(id)) {
      card.remove();requestCards.delete(id);
      lastOutcome = timeline?.find(item => item.requestId === id)?.outcome;
    }
    if (menu && (!menu.isConnected || menu.getAttribute('aria-disabled') === 'true')) CognixSurfaces.dismiss(false);
    if (hadFocus && (!activeElement.isConnected || surface.hidden || activeElement.hidden)) {
      (cards.querySelector('.composer-approval-title') || $('prompt')).focus({preventScroll:true});
    }
    const announcement = $('composerApprovalAnnouncement');
    const message = visible.length ? heading.textContent :
      decisionOutcomes[lastOutcome] ? uiText(...decisionOutcomes[lastOutcome]) : turnChanged ? '' : announcement.textContent;
    if (announcement.textContent !== message) announcement.textContent = message;
  }

  function policyFor(harness,installed,temporary,media) {
    if (!installed) return 'unknown';
    if (!installed.available) return 'missing';
    if (temporary) return harness === 'codex' ? 'readonly' : 'isolated';
    if (harness === 'qwen' && installed.approval?.modes[media ? 'media' : 'text']?.includes('qwen-full-access')) return 'ask';
    if (harness === 'gemini' || harness === 'qwen') return media ? 'media' : 'cli';
    if (!installed.approval?.modes[media ? 'media' : 'text']?.length) return 'fallback';
    if (['codex','antigravity','zcode','claude','deepseek'].includes(harness)) return policyKey('ask',false,harness);
    return harness === 'stepcode' ? 'extension' : 'unknown';
  }

  const elevated = mode => mode?.endsWith('-full-access') || mode === 'qwen-yolo' || mode === 'zcode-guarded';
  function confirmMode(mode,persistent = false) {
    if (mode === 'deepseek-full-access') {
      const question = persistent ?
        uiText('将「完全权限」设为 DeepSeek Harness 的默认方式？','Make full access the default for DeepSeek Harness?') :
        uiText('下次发送时为 DeepSeek Harness 启用「完全权限」？','Give DeepSeek Harness full access for the next send?');
      return window.confirm(question+'\n\n'+uiText(
        'DeepSeek 可直接运行命令，修改或删除工作区以外的文件。请仅在信任任务和工作目录时继续。',
        'DeepSeek can run commands and change or delete files outside the workspace. Continue only for trusted tasks and folders.'));
    }
    if (mode !== 'qwen-full-access') {
      if (!elevated(mode)) return true;
      const name = {codex:'Codex',claude:'Claude Code',qwen:'Qwen Code',gemini:'Gemini CLI',
        zcode:'ZCode',step:'Step Code',antigravity:'Antigravity'}[mode.split('-')[0]];
      const label = uiText(...policies[mode].slice(0,2));
      const prompt = persistent ? uiText('将 {name} 的默认方式设为「{label}」？','Use “{label}” by default for {name}?',{name,label}) :
        uiText('下次发送时为 {name} 启用「{label}」？','Use “{label}” for the next send to {name}?',{name,label});
      const projectNote = name === 'ZCode' ? uiText(
        'ZCode 可能把模式写入其项目偏好。CogniX 下次发送时会重新指定权限。\n',
        'ZCode may save this mode as a project preference. CogniX sets permissions again on the next send.\n') : '';
      return window.confirm(prompt+'\n\n'+uiText(...policies[mode].slice(2))+'\n'+projectNote+uiText(
        '智能体可能不经询问就执行命令、修改或删除文件。仅在信任当前任务和目录时继续。',
        'The agent may execute commands, change or delete files without asking. Continue only for trusted tasks and folders.'));
    }
    return window.confirm((persistent ? uiText('将完全访问权限设为 Qwen Code 的默认方式？','Make full access the default for Qwen Code?') :
      uiText('允许 Qwen Code 在下一次发送时完全访问？','Give Qwen Code full access for the next send?'))+'\n\n'+
      uiText('Qwen 可直接运行命令、修改或删除文件，也可能访问项目外的数据和网络。仅在信任任务和工作目录时继续。',
        'Qwen can run commands, change or delete files, and may access data outside the project and the network. Continue only for trusted tasks and folders.'));
  }

  function policyKey(mode,temporary,harness) {
    if (mode === 'ask' && ['codex','deepseek','zcode'].includes(harness)) return harness+'-ask';
    if (harness === 'zcode' && ['auto_edit','auto-edit'].includes(mode)) return 'zcode-edit';
    if (harness === 'qwen' && mode === 'auto-edit' && availability.get(harness)?.approval?.modes.text?.includes('qwen-full-access')) return 'qwen-edit';
    if (harness === 'deepseek' && mode === 'never') return 'deepseek-workspace';
    if (temporary && mode === 'confirm') return 'temporary-confirm';
    if (harness === 'antigravity' && mode === 'auto') return 'antigravity-auto';
    return ['auto_edit','auto-edit'].includes(mode) ? 'edit' : mode;
  }

  function sync(trigger,harness,policy,{run,live,mode,nextMode = mode,choices = [],apply,busy,scope,owner,invalid,defaultMode} = {}) {
    trigger.hidden = !harness;
    if (!harness) {
      if (trigger.getAttribute('aria-expanded') === 'true') CognixSurfaces.dismiss();
      displayed.delete(trigger);
      return;
    }
    const [zh,en,detailZh,detailEn] = policies[invalid && !busy ? 'invalid' : mode ? policyKey(mode,owner,harness) : policy];
    const label = uiText(zh,en), detail = uiText(detailZh,detailEn);
    const title = uiText('操作批准','Operation approval')+' · '+provider(harness).name;
    const accessible = title+' · '+label;
    if (trigger.getAttribute('aria-label') !== accessible) {
      trigger.setAttribute('aria-label',accessible);
      trigger.title = accessible;
      trigger.querySelector('span').textContent = label;
    }
    const key = JSON.stringify([accessible,detail,mode,nextMode,choices,busy,scope,invalid,defaultMode,run?.chatId,run?.replyId,live]);
    const previous = displayed.get(trigger);
    displayed.set(trigger,{key,apply,owner});
    if (previous?.key === key && previous?.owner === owner) return;
    if (trigger.getAttribute('aria-expanded') === 'true') CognixSurfaces.dismiss();
    trigger.onclick = () => {
      const entries = [];
      const selectable = choices.length > 0 || invalid || defaultMode;
      const heading = selectable ? uiText('应如何批准 {name} 的操作？','How should {name} actions be approved?',{name:provider(harness).name}) : label;
      let note = selectable ? uiText('更改仅对下次发送生效。','Changes apply to the next send only.') : detail;
      if (busy && live) {
        note = live.changing ? uiText('正在等待智能体确认…','Waiting for the agent to confirm…') :
          uiText('仅影响本轮后续请求，待批准的操作仍需单独处理。','Changes apply to new requests in this run. Pending requests still need a decision.');
        for (const value of live.modes) {
          const policyId = policyKey(value,false,harness);
          entries.push({
            label:uiText('本轮 · ','This run · ')+modeLabel(value,harness),
            description:modeDetail(value,harness),icon:policyIcons[policyId],
            checked:mode === value,disabled:live.changing || mode === value,
            action:async () => {
              const current = activeIn(live.chatId);
              if (displayed.get(trigger)?.key !== key || current?.id !== live.id || current.reply.id !== live.replyId ||
                  stoppingRuns.has(live.id) || pendingChanges.has(live.id)) return;
              pendingChanges.add(live.id);
              try {
                syncSend();
                // The adapter emits the actual mode only after its acknowledgement.
                await api.controlRun(live.id,{type:'setApprovalMode',replyId:live.replyId,mode:value});
              } catch {
                if (activeIn(live.chatId)?.id === live.id)
                  notice(uiText('未能确认批准方式。请查看本轮状态。','Could not confirm the approval mode. Check this run.'));
              } finally {pendingChanges.delete(live.id);syncSend();}
            }
          });
        }
        if (selectable) entries.push({separator:true});
      } else if (busy) note = selectable ?
        uiText('本轮保持当前权限。预选仅用于下次手动发送。','This run keeps its permissions. Select a mode for your next manual send.') :
        uiText('本轮结束后可更改。','You can make changes after this run.');
      else if (invalid) note = detail;
      else if (selectable && harness==='deepseek' && choices.includes('never')) note = uiText(
        '仅下次发送生效。切换读写范围时，会用最近的对话文字接续。',
        'Next send only. Changing file access continues with recent conversation text.');
      else if (selectable && choices.length===1 && choices[0]==='ask') note = uiText(
        '此版本的其他批准方式尚未验证。','Other approval modes have not been verified for this version.');
      else if (policy === 'media' && !mode) note = uiText(...policies.media.slice(2));
      else if (selectable && ((harness === 'codex' && mode === 'never') ||
        (harness === 'qwen' && mode === 'default' && choices.includes('qwen-full-access')))) note = uiText(
        '当前沿用旧设置「拒绝额外权限」。更改仅对下次发送生效。',
        'The previous Deny extra permissions setting is active. Changes apply to the next send only.');
      if (selectable) {
        const addChoice = (value,policyId,checked) => {
          const [nameZh,nameEn,descriptionZh,descriptionEn] = policyId ? policies[policyId] :
            ['使用 CLI 默认','Use CLI default','按智能体的默认规则处理批准。','Follow the CLI’s default approval rules.'];
          entries.push({
            label:(busy ? uiText('下次发送 · ','Next send · ') : '')+uiText(nameZh,nameEn),
            description:descriptionZh && uiText(descriptionZh,descriptionEn),
            icon:policyId ? policyIcons[policyId] : 'settings',checked:!invalid && checked,
            danger:!!elevated(policyId),
            action:() => {
              const current = displayed.get(trigger);
              if (current?.key === key && current.owner === owner && confirmMode(value || defaultMode)) current.apply?.(value);
            },
          });
        };
        const askByDefault = choices.includes('ask') && (['codex','deepseek','claude','zcode'].includes(harness) || choices.includes('qwen-full-access') ||
          harness === 'qwen' && availability.get(harness)?.version?.startsWith('1.'));
        if (!askByDefault) addChoice(defaultMode ? 'channel' : '',undefined,!nextMode);
        if (nextMode === 'default' && choices.includes('qwen-full-access') && !choices.includes(nextMode)) addChoice('',nextMode,true);
        for (const choice of choices) {
          // Selecting the saved mode resumes following the desktop preference.
          const active = nextMode || (askByDefault ? 'ask' : undefined);
          addChoice(choice === defaultMode ? '' : choice,policyKey(choice,owner,harness),choice === active);
        }
      }
      if (run) entries.push({label:uiText('查看本轮请求','View requests for this run'),icon:'task-approval',
        action:() => CognixTasks.open(run.chatId,run.replyId,trigger)});
      else if (trigger.id === 'composerApproval' && (policy === 'missing' || policy === 'fallback'))
        entries.push({label:uiText('打开智能体管理','Open Agent Manager'),icon:'settings',action:showManager});
      CognixSurfaces.open(trigger,title,entries,{heading,note});
    };
  }

  function composerRoute(chat,materials) {
    const media = materials.some(file => file.kind === 'image' || file.kind === 'document');
    const channel = media ? 'media' : 'text';
    const installed = availability.get(chat.harness);
    const version = installed?.version;
    const key = JSON.stringify([chat.id,chat.harness,version,installed?.update?.channel,chat.providerId,chat.providerRevision,chat.model,chat.projectId,chat.cwd,channel]);
    const modes = installed?.approval?.modes[channel] || [];
    const subscription = chat.providerId === 'qwen:subscription';
    const preview = chat.harness === 'qwen' && version?.startsWith('1.');
    const connection = chat.providerId && typeof chatConnection === 'function' && chatConnection(chat.providerId);
    const unsupported = preview && (subscription || (media && (!modes.length || !connection ||
      materials.some(file => file.kind === 'document'))) || connection && !CognixModelCapabilities.supportsProtocol(chat.harness,connection.protocol,version));
    return {media,key,version,unsupported,modes:unsupported ? [] : subscription ? modes.filter(value => value !== 'ask' && value !== 'qwen-yolo') : modes};
  }

  function composerMode(chat,materials,{peek=false}={}) {
    const {key,modes,version,unsupported} = composerRoute(chat,materials);
    if (!peek && draftChoice && draftChoice.key !== key) draftChoice = undefined;
    if (unsupported) return {invalid:false,unsupported:true};
    const saved = window.CognixPreferences.current.approvalDefaults?.[chat.harness];
    const defaultMode = chat.providerId === 'qwen:subscription' && saved === 'ask' && modes.includes('default') ? 'default' : saved;
    const override = draftChoice?.key === key ? draftChoice.mode : '';
    const mode = override === 'channel' ? undefined : override || defaultMode;
    const legacyCodex = chat.harness === 'codex' && mode === 'never' && modes.includes('ask');
    const legacyQwen = chat.harness === 'qwen' && mode === 'default' && modes.includes('qwen-full-access');
    return {mode,defaultMode,override,version,invalid:Boolean(mode && !legacyCodex && !legacyQwen && !modes.includes(mode))};
  }

  function composer(chat,materials,running,reserved) {
    requests(chat,running);
    const reply = running?.reply;
    const harness = reply?.harness || chat.harness;
    const {key,modes} = composerRoute(chat,materials);
    const {media} = composerRoute(chat,reply ? chat.messages.find(message => message.id === reply.parentId)?.attachments || [] : materials);
    const installed = availability.get(harness);
    const run = reply && CognixTasks.waiting(reply).length ? {chatId:chat.id,replyId:reply.id} : null;
    const runningMode = reply?.runApprovalMode;
    const recorded = runningMode === 'channel' || (runningMode && Object.hasOwn(policies,policyKey(runningMode)));
    const policy = reply && !recorded ? 'unrecorded' : policyFor(harness,installed,false,media);
    const pending = composerMode(chat,materials);
    const selectable = !reserved && !pending.unsupported && harness === chat.harness;
    const live = reply?.liveModes?.includes(runningMode) && runningTurns.get(running.id)?.reply === reply &&
      !stoppingRuns.has(running.id) ? {id:running.id,chatId:chat.id,replyId:reply.id,modes:reply.liveModes,
        changing:pendingChanges.has(running.id)} : undefined;
    sync($('composerApproval'),pending.unsupported && !running ? undefined : harness,policy,{
      live,nextMode:pending.mode || '',
      run,scope:key,mode:running ? (recorded && runningMode !== 'channel' ? runningMode : undefined) : pending.mode,
      invalid:!reserved && pending.invalid,busy:Boolean(running || reserved),
      defaultMode:selectable ? pending.defaultMode : undefined,
      choices:selectable ? modes : [],
      apply(mode) {
        draftChoice = mode ? {key,mode} : undefined;
        if (running) notice(uiText('已更新下次手动发送的批准方式，本轮保持不变。','Approval updated for your next manual send. This run is unchanged.'));
        if (chat.harness === 'qwen' && chat.messages?.every(m=>m.inherited) && chat.messages.length) render();
        else syncSend();
      },
    });
  }

  function temporaryMode(session) {
    const harness = session.harness?.value;
    const version = availability.get(harness)?.version;
    const key = JSON.stringify([harness,version,session.provider?.value,session.model?.value]);
    const modes = availability.get(harness)?.approval?.modes.temporary || [];
    if (temporaryChoice && (temporaryChoice.session !== session || temporaryChoice.key !== key)) temporaryChoice = undefined;
    const mode = temporaryChoice?.mode;
    return {key,modes,mode,version,invalid:Boolean(mode && !modes.includes(mode))};
  }

  function temporary(session,refresh) {
    const harness = session.harness?.value;
    const installed = availability.get(harness);
    const {key,modes,mode,invalid} = temporaryMode(session);
    sync($('temporaryApproval'),harness,policyFor(harness,installed,true,false),{
      scope:key,owner:session,
      busy:Boolean(session.active),mode:session.active ? session.active.approvalMode : mode,
      invalid:!session.active && invalid,
      choices:session.active ? [] : modes,
      apply(mode) {temporaryChoice = mode ? {session,key,mode} : undefined;refresh();},
    });
  }
  function consumeComposer(chat,materials) {
    if (draftChoice?.key === composerRoute(chat,materials).key) draftChoice = undefined;
  }
  function invalidMessage() {return uiText(policies.invalid[2],policies.invalid[3]);}
  function modeLabel(mode,harness) {return uiText(...policies[policyKey(mode,false,harness)].slice(0,2));}
  function modeDetail(mode,harness) {return uiText(...policies[policyKey(mode,false,harness)].slice(2));}
  return {composer,composerMode,consumeComposer,invalidMessage,requestTitle,requestDetail,sessionScope,approvalActions,decisionLabel,
    modeLabel,modeDetail,confirmMode,temporary,temporaryMode,clearTemporary:() => {temporaryChoice = undefined;}};
})();

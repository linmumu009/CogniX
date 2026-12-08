'use strict';

window.CognixApproval = (() => {
  const displayed = new WeakMap();
  const requestCards = new Map();
  let requestTurn;
  let draftChoice, temporaryChoice;
  const policies = {
    unknown: ['待检测','Checking CLI','检测到本机智能体后，这里会显示它的批准方式。','The approval policy will appear after CLI detection.'],
    missing: ['不可用','Unavailable','尚未检测到此智能体。可在桌面设置的智能体管理中检查安装状态。','This CLI was not detected. Check its installation in Desktop Settings under Agent Manager.'],
    ask: ['按需批准','Ask on request','Codex 请求执行命令、修改文件或取得额外权限时，可在输入框上方或任务运行面板允许或拒绝。','When Codex requests approval to run a command, change files or obtain additional permissions, respond above the message input or in Task Runs.'],
    extension: ['扩展确认','Extension prompts','Step Code 扩展可以在输入框上方请求确认，也可以在任务运行面板提问。工具的执行权限由 Step Code 及其扩展控制。','Step Code extensions can ask for confirmation above the message input and ask questions in Task Runs. Step Code and its extensions govern tool execution.'],
    cli: ['CLI 配置','CLI policy','按当前 CLI 的配置运行。此文本对话通道无法在桌面端回答交互式权限请求。','Uses the current CLI configuration. This text channel cannot answer interactive permission prompts in the desktop app.'],
    fallback: ['CLI 配置','CLI policy','此安装版本未启用桌面交互审批。请在智能体管理中检查 CLI 版本。','Interactive desktop approval is unavailable with this CLI version. Check the installed version in Agent Manager.'],
    media: ['不追加授权','No extra grants','原始图片或文档通过附件通道发送。智能体在此通道请求额外权限时，CogniX 会取消该请求。','Original images or documents use the attachment channel. CogniX cancels requests for additional permissions on this channel.'],
    readonly: ['只读','Read-only','Codex 在临时工作目录使用只读沙箱，此会话不接收交互式授权。','Codex uses a read-only sandbox in a temporary working directory. This session does not accept interactive approvals.'],
    isolated: ['临时会话','Temporary session','智能体在临时工作目录和独立配置中运行，此会话不接收交互式授权。','The agent uses a temporary working directory and isolated configuration. This session does not accept interactive approvals.'],
    unrecorded: ['方式未记录','Mode not recorded','共享的运行记录没有提供本轮批准方式。','The shared run record did not include an approval mode.'],
    invalid: ['批准方式已失效','Approval mode unavailable','请重新选择批准方式，或恢复当前通道的默认行为后再发送。','Choose an available approval mode or restore the channel default before sending.'],
    guardian: ['帮我批准','Approve for me','Codex 的审核智能体决定可交由它处理的请求。工作区沙箱和写入目录沿用当前配置。','Codex sends eligible requests to its review agent. The configured sandbox and writable roots still apply.'],
    never: ['禁止追加批准','No approval requests','Codex 在现有沙箱内运行，需要额外批准的操作直接失败。','Codex runs in the existing sandbox and fails operations that require approval.'],
    default: ['需批准时拒绝','Deny if approval is needed','使用 CLI 的默认工具审批模式。需要交互确认的工具调用在此通道会被拒绝或取消。','Uses the CLI’s default tool approval mode. This channel denies or cancels tool calls that require confirmation.'],
    edit: ['自动批准编辑','Auto-approve edits','CLI 自动批准符合其规则的文件编辑。其他需要确认的操作会被拒绝或取消。','The CLI auto-approves edits allowed by its rules. Other actions that require confirmation are denied or cancelled.'],
    auto: ['分类审核','Classifier review','Qwen 用分类器审核工具操作，按其规则自动批准或拦截。需要桌面确认的请求仍会被拒绝或取消。','Qwen uses its classifier and policy to approve or block tool actions. Requests that still need confirmation are denied or cancelled.'],
    plan: ['计划模式','Plan mode','采用 CLI 的计划模式。正常文件编辑和执行受限，可使用 CLI 自身允许的规划操作。','Uses the CLI’s plan mode. Ordinary edits and execution are restricted. The CLI may still perform planning operations.'],
    confirm: ['工具确认','Confirm tools','Step Code 的工具确认可在输入框上方和任务运行面板处理。无审批界面的通道拒绝需要确认的工具操作。','Respond to Step Code tool prompts above the message input or in Task Runs. Channels without an approval UI deny actions that require confirmation.'],
    'temporary-confirm': ['工具确认','Confirm tools','临时会话在隔离目录内使用确认模式，自动拒绝需要人工确认的操作。','Temporary Chat uses confirmation mode in its disposable folder and denies actions that need a response.'],
    'step-auto': ['自动批准常规操作','Auto-approve routine actions','Step Code 按内置规则自动批准常规操作。仍需确认的操作可在输入框上方和任务运行面板处理。','Step Code auto-approves routine actions under its built-in rules. Respond to other action prompts above the message input or in Task Runs.'],
  };

  const requestTitles = {
    command:['执行命令','Run command'],file:['修改文件','Modify files'],permissions:['授予本轮权限','Grant permissions for this turn'],
  };
  const fieldLabels = {
    command:['命令','Command'],cwd:['工作目录','Working folder'],network:['网络访问','Network access'],
    read:['读取','Read'],write:['写入','Write'],add:['新增','Add'],update:['修改','Modify'],delete:['删除','Delete'],
    reason:['原因','Reason'],
  };
  const decisionOutcomes = {
    expired:['批准请求已失效。','The approval request expired.'],
    deny:['已拒绝本次请求。','The request was denied.'],
    allow:['已确认本次请求。','The request was confirmed.'],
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
    const scope = item.approval?.session;
    if (scope === 'network') return uiText(
      '本会话允许此主机的网络访问，范围限于当前 Codex 运行。',
      'Allow network access to this host for the current Codex run.');
    if (scope === 'command') return uiText(
      '本会话允许此命令以及 Codex 判定匹配的命令，范围限于当前运行。',
      'Allow this command and matching commands for the current Codex run.');
    return '';
  }

  function approvalActions(item) {
    return ['cancel','allowSession','deny','allow'].filter(decision => item.decisions?.includes(decision));
  }
  function decisionLabel(item,decision) {
    if (decision === 'allow') return item.extensionMethod ? uiText('确认','Confirm') : uiText('允许本次');
    if (decision === 'deny') return item.extensionMethod ? uiText('否','No') : uiText('拒绝本次');
    if (decision === 'allowSession') return uiText('本会话允许','Allow for session');
    if (item.approval?.operation === 'command') return uiText('拒绝并停止本轮','Deny and stop this turn');
    return uiText('取消请求','Cancel request');
  }

  function requestCard(chatId,replyId,runId,item) {
    const card = element('article','composer-approval-card');
    card.dataset.requestId = item.requestId;
    const title = element('h3','composer-approval-title',requestTitle(item));
    title.tabIndex = -1;title.id = 'approval-title-'+item.requestId;
    card.setAttribute('aria-labelledby',title.id);
    const rawDetail = requestDetail(item);
    const fields = Array.isArray(item.approval?.fields) ? item.approval.fields.filter(field => field.kind !== 'reason') : [];
    const network = item.approval?.operation === 'command' && fields.find(field => field.kind === 'network');
    const targets = network ? [network,fields[0]] : fields;
    const preview = targets.length ? targets.slice(0,2).map(field =>
      field.kind === 'command' ? commandPreview(field.text) : fieldText(field)).join('\n') : rawDetail;
    card.append(title);
    if (preview) card.append(element(item.approval ? 'pre':'p','composer-approval-preview',preview));

    const tools = element('div','composer-approval-tools');
    const actions = element('div','composer-approval-actions');
    const feedback = element('p','composer-approval-feedback');
    feedback.setAttribute('role','status');
    feedback.hidden = true;
    const decisionButton = (text,decision,isPrimary = false) => {
      const control = button(text,'dialog-btn'+(isPrimary ? ' primary':''),async () => {
        const active = activeIn(chatId), chat = selected();
        if (!card.isConnected || chat?.id !== chatId || chat.headId !== replyId ||
            active?.id !== runId || active.reply.id !== replyId || control.getAttribute('aria-disabled') === 'true') return;
        feedback.hidden = true;
        try {await CognixTasks.respond(chatId,replyId,runId,item.requestId,decision);}
        catch {
          if (card.isConnected) {
            feedback.hidden = false;
            feedback.textContent = uiText('未能提交决定，请检查请求是否仍有效。','Could not submit the decision. Check whether the request is still pending.');
          }
        }
      });
      control.dataset.decision = decision;
      return control;
    };
    const remaining = targets.length-2;
    const scope = [
      sessionScope(item) || (item.approval?.operation === 'permissions' ? uiText('仅本轮有效。','Applies to this turn only.') : ''),
      !network && remaining > 0 ?
        uiText('详情还有 {n} 项。',remaining === 1 ? '1 more item in Details.' : '{n} more items in Details.',{n:remaining}) : '',
    ].filter(Boolean).join(' ');
    if (scope) {
      const note = element('p','composer-approval-scope',scope);
      note.id = 'approval-scope-'+item.requestId;
      card.append(note);
    }
    for (const decision of approvalActions(item)) {
      const action = decisionButton(decisionLabel(item,decision),decision,decision === 'allow');
      if (decision === 'allowSession' && scope) action.setAttribute('aria-describedby','approval-scope-'+item.requestId);
      actions.append(action);
    }
    tools.append(actions);
    if (rawDetail) {
      const details = element('pre','composer-approval-detail',rawDetail);
      details.id = 'approval-details-'+item.requestId;
      details.tabIndex = 0;details.hidden = true;
      const toggle = button(uiText('详情','Details'),'context-link',() => {
        const expanded = details.hidden;
        details.hidden = !expanded;
        toggle.setAttribute('aria-expanded',String(expanded));
      });
      details.setAttribute('aria-label',uiText('请求详情','Request details'));
      toggle.setAttribute('aria-controls',details.id);
      toggle.setAttribute('aria-expanded','false');
      tools.prepend(toggle);card.append(tools,details);
    } else card.append(tools);
    card.append(feedback);
    return card;
  }

  function requests(chat,running) {
    const surface = $('composerApprovalRequests'), cards = $('composerApprovalCards');
    const activeElement = document.activeElement, hadFocus = surface.contains(activeElement);
    const reply = running?.reply;
    const pending = reply && chat.headId === reply.id ? CognixTasks.waiting(reply) : [];
    const approvals = pending.filter(item => item.kind === 'approval' && item.requestId);
    const turn = chat.id+':'+chat.headId;
    const turnChanged = turn !== requestTurn;
    if (turnChanged) {
      cards.replaceChildren();requestCards.clear();requestTurn = turn;
    }
    surface.hidden = approvals.length === 0;
    const heading = $('composerApprovalsHeading').querySelector('span');
    heading.textContent = approvals.length > 1 ?
      uiText('{n} 项待批准','{n} approvals needed',{n:approvals.length}) : uiText('等待批准','Approval needed');
    const other = $('composerOtherRequests'), otherCount = pending.length-approvals.length;
    other.hidden = otherCount === 0;
    other.textContent = uiText('查看其他 {n} 项请求',otherCount === 1 ? 'View 1 other request' : 'View {n} other requests',{n:otherCount});
    const firstOther = pending.find(item => !approvals.includes(item));
    other.onclick = otherCount ? () => CognixTasks.open(chat.id,reply.id,other,false,firstOther?.id) : null;
    const retained = new Set();
    for (const item of approvals) {
      retained.add(item.requestId);
      const signature = JSON.stringify([document.documentElement.lang,item.title,item.detail,item.approval,item.decisions]);
      let entry = requestCards.get(item.requestId);
      if (entry?.signature !== signature) {
        const card = requestCard(chat.id,reply.id,running.id,item);
        if (entry) entry.card.replaceWith(card);
        else cards.append(card);
        entry = {card,signature};requestCards.set(item.requestId,entry);
      }
      const response = CognixTasks.responseState(reply,item);
      const disabled = Boolean(response || stoppingRuns.has(running.id));
      if (response === 'sending') entry.card.setAttribute('aria-busy','true');
      else entry.card.removeAttribute('aria-busy');
      for (const action of entry.card.querySelectorAll('[data-decision]')) action.setAttribute('aria-disabled',String(disabled));
    }
    let lastOutcome;
    const timeline = reply?.timeline || (requestCards.size && chat.messages.find(message => message.id === chat.headId)?.timeline);
    for (const [id,{card}] of requestCards) if (!retained.has(id)) {
      card.remove();requestCards.delete(id);
      lastOutcome = timeline?.find(item => item.requestId === id)?.outcome;
    }
    if (hadFocus && (!activeElement.isConnected || surface.hidden || activeElement.hidden)) {
      (cards.querySelector('.composer-approval-title') || $('prompt')).focus({preventScroll:true});
    }
    const announcement = $('composerApprovalAnnouncement');
    const message = approvals.length ? heading.textContent :
      decisionOutcomes[lastOutcome] ? uiText(...decisionOutcomes[lastOutcome]) : turnChanged ? '' : announcement.textContent;
    if (announcement.textContent !== message) announcement.textContent = message;
  }

  function policyFor(harness,installed,temporary,media) {
    if (!installed) return 'unknown';
    if (!installed.available) return 'missing';
    if (temporary) return harness === 'codex' ? 'readonly' : 'isolated';
    if (harness === 'gemini' || harness === 'qwen') return media ? 'media' : 'cli';
    if (!installed.approval?.modes[media ? 'media' : 'text']?.length) return 'fallback';
    if (harness === 'codex') return 'ask';
    return harness === 'stepcode' ? 'extension' : 'unknown';
  }

  function policyKey(mode,temporary) {
    if (temporary && mode === 'confirm') return 'temporary-confirm';
    return ['auto_edit','auto-edit'].includes(mode) ? 'edit' : mode;
  }

  function sync(trigger,harness,policy,{run,mode,choices = [],apply,busy,scope,owner,invalid} = {}) {
    trigger.hidden = !harness;
    if (!harness) return;
    const [zh,en,detailZh,detailEn] = policies[invalid ? 'invalid' : mode ? policyKey(mode,owner) : policy];
    const label = uiText(zh,en), detail = uiText(detailZh,detailEn);
    const title = uiText('操作批准','Operation approval')+' · '+provider(harness).name;
    const accessible = title+' · '+label;
    if (trigger.getAttribute('aria-label') !== accessible) {
      trigger.setAttribute('aria-label',accessible);
      trigger.title = accessible;
      trigger.querySelector('span').textContent = label;
    }
    function fill(body) {
      body.replaceChildren();
      body.append(element('strong','approval-policy',label),element('p','approval-detail',detail));
      if (choices.length || invalid) {
        body.append(element('p','approval-scope',uiText('仅应用于下一次发送','Applies to the next send')));
        const group = element('div','approval-choices');
        group.setAttribute('role','group');
        group.setAttribute('aria-label',uiText('批准方式','Approval mode'));
        for (const value of ['',...choices]) {
          const [zh,en,descriptionZh,descriptionEn] = value ? policies[policyKey(value,owner)] :
            ['沿用当前通道','Use channel default','使用此通道的原有批准方式。','Use the approval behavior already configured for this channel.'];
          const option = button(uiText(zh,en),'dialog-btn approval-option',() => {
            displayed.get(trigger)?.apply?.(value);
            closeModal();
          });
          option.setAttribute('aria-pressed',String(value === (mode || '')));
          option.append(element('small','',uiText(descriptionZh,descriptionEn)));
          group.append(option);
        }
        body.append(group);
      } else if (busy) body.append(element('p','approval-scope',uiText('本轮批准方式已锁定。','Approval mode is locked for this run.')));
      if (['gemini','qwen','stepcode'].includes(harness) && choices.length) {
        body.append(element('p','approval-scope',uiText('CLI 的目录信任和访问范围继续生效。','The CLI’s workspace trust and access rules still apply.')));
      }
      if (run) body.append(button(uiText('查看本轮请求','View requests for this run'),'dialog-btn',() => {
        closeModal();
        CognixTasks.open(run.chatId,run.replyId,trigger);
      }));
      else if (trigger.id === 'composerApproval' && (policy === 'missing' || policy === 'fallback'))
        body.append(button(uiText('打开智能体管理','Open Agent Manager'),'dialog-btn',showManager));
    }
    trigger.onclick = () => openModal(title,fill,{anchor:trigger,surface:'approval'});
    const key = JSON.stringify([accessible,detail,mode,choices,busy,scope,invalid,run?.chatId,run?.replyId]);
    const previous = displayed.get(trigger);
    displayed.set(trigger,{key,apply,owner});
    if (previous?.key === key && previous?.owner === owner) return;
    if ($('modal').open && $('modal').dataset.surface === 'approval' && trigger.getAttribute('aria-expanded') === 'true') {
      $('modalTitle').textContent = title;
      fill($('modalBody'));
      if (!$('modal').contains(document.activeElement)) $('closeModal').focus();
    }
  }

  function composerRoute(chat,materials) {
    const media = materials.some(file => file.kind === 'image' || file.kind === 'document');
    const channel = media ? 'media' : 'text';
    const key = JSON.stringify([chat.id,chat.harness,chat.providerId,chat.providerRevision,chat.model,chat.projectId,chat.cwd,channel]);
    const modes = availability.get(chat.harness)?.approval?.modes[channel] || [];
    return {media,key,modes};
  }

  function composerMode(chat,materials) {
    const {key,modes} = composerRoute(chat,materials);
    if (draftChoice && draftChoice.key !== key) draftChoice = undefined;
    return {mode:draftChoice?.mode,invalid:Boolean(draftChoice && !modes.includes(draftChoice.mode))};
  }

  function composer(chat,materials,running,reserved) {
    requests(chat,running);
    const reply = running?.reply;
    const harness = reply?.harness || chat.harness;
    if (reply) materials = chat.messages.find(message => message.id === reply.parentId)?.attachments || [];
    const {media,key,modes} = composerRoute(chat,materials);
    const installed = availability.get(harness);
    const run = reply && CognixTasks.waiting(reply).length ? {chatId:chat.id,replyId:reply.id} : null;
    const runningMode = reply?.runApprovalMode;
    const recorded = runningMode === 'channel' || (runningMode && Object.hasOwn(policies,policyKey(runningMode)));
    const policy = reply && !recorded ? 'unrecorded' : policyFor(harness,installed,false,media);
    const pending = running ? {} : composerMode(chat,materials);
    sync($('composerApproval'),harness,policy,{
      run,scope:key,mode:running ? (recorded && runningMode !== 'channel' ? runningMode : undefined) : pending.mode,
      invalid:!reserved && pending.invalid,busy:Boolean(running || reserved),
      choices:running || reserved ? [] : modes.filter(mode => mode !== 'ask'),
      apply(mode) {draftChoice = mode ? {key,mode} : undefined;syncSend();},
    });
  }

  function temporaryMode(session) {
    const harness = session.harness?.value;
    const key = JSON.stringify([harness,session.provider?.value,session.model?.value]);
    const modes = availability.get(harness)?.approval?.modes.temporary || [];
    if (temporaryChoice && (temporaryChoice.session !== session || temporaryChoice.key !== key)) temporaryChoice = undefined;
    const mode = temporaryChoice?.mode;
    return {key,modes,mode,invalid:Boolean(mode && !modes.includes(mode))};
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
  function consumeComposer(chat,materials,mode) {
    if (draftChoice?.mode === mode && draftChoice?.key === composerRoute(chat,materials).key) draftChoice = undefined;
  }
  function invalidMessage() {return uiText(policies.invalid[2],policies.invalid[3]);}
  return {composer,composerMode,consumeComposer,invalidMessage,requestTitle,requestDetail,sessionScope,approvalActions,decisionLabel,
    temporary,temporaryMode,clearTemporary:() => {temporaryChoice = undefined;}};
})();

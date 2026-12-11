'use strict';

window.CognixApproval = (() => {
  const displayed = new WeakMap();
  const requestCards = new Map();
  let requestTurn;
  let draftChoice, temporaryChoice;
  const policies = {
    unknown: ['待检测','Checking CLI','检测到本机智能体后，这里会显示它的批准方式。','The approval policy will appear after CLI detection.'],
    missing: ['不可用','Unavailable','尚未检测到此智能体。可在桌面设置的智能体管理中检查安装状态。','This CLI was not detected. Check its installation in Desktop Settings under Agent Manager.'],
    ask: ['按需批准','Ask on request','由你处理权限请求。','You review permission requests.'],
    extension: ['扩展确认','Extension prompts','由 Step Code 扩展发起确认。','Step Code extensions can ask for confirmation.'],
    cli: ['CLI 配置','CLI policy','沿用 CLI 配置，桌面无法处理交互请求。','Uses CLI settings. Desktop approval prompts are unavailable.'],
    fallback: ['CLI 配置','CLI policy','此版本仅支持 CLI 配置。','This version uses CLI settings only.'],
    media: ['不追加授权','No extra grants','附件通道会取消额外的授权请求。','The attachment channel cancels extra permission requests.'],
    readonly: ['只读','Read-only','使用只读沙箱，拒绝交互授权。','Uses a read-only sandbox and denies approval requests.'],
    isolated: ['临时会话','Temporary session','使用独立配置，拒绝交互授权。','Uses isolated settings and denies approval requests.'],
    unrecorded: ['方式未记录','Mode not recorded','共享的运行记录没有提供本轮批准方式。','The shared run record did not include an approval mode.'],
    invalid: ['批准方式已失效','Approval mode unavailable','请重新选择批准方式，或恢复当前通道的默认行为后再发送。','Choose an available approval mode or restore the channel default before sending.'],
    guardian: ['帮我批准','Approve for me','交由 Codex 审核，沙箱范围不变。','Codex reviews eligible requests within the existing sandbox policy.'],
    never: ['禁止追加批准','No approval requests','拒绝需要额外批准的操作。','Deny actions that need additional approval.'],
    default: ['需批准时拒绝','Deny if approval is needed','需要交互确认时拒绝或取消。','Deny or cancel actions that need confirmation.'],
    edit: ['自动批准编辑','Auto-approve edits','只自动批准 CLI 规则允许的编辑。','Auto-approve edits allowed by CLI rules.'],
    auto: ['分类审核','Classifier review','由 Qwen 规则批准或拦截。','Apply Qwen’s classifier and access rules.'],
    'antigravity-auto': ['自动批准常规操作','Auto-approve routine actions','沿用 Antigravity 的自动模式。','Uses Antigravity’s Auto mode.'],
    plan: ['计划模式','Plan mode','先做计划，限制编辑和执行。','Plan with restrictions on edits and execution.'],
    confirm: ['工具确认','Confirm tools','通过桌面处理 Step Code 确认。','Review Step Code prompts in the desktop app.'],
    'temporary-confirm': ['工具确认','Confirm tools','自动拒绝需要人工确认的操作。','Deny actions that need manual confirmation.'],
    'step-auto': ['自动批准常规操作','Auto-approve routine actions','按 Step Code 规则自动批准。','Auto-approve under Step Code rules.'],
  };
  const policyIcons = {ask:'task-approval',guardian:'spark',never:'lock',default:'lock',
    edit:'edit',auto:'spark','antigravity-auto':'spark',plan:'file',confirm:'task-approval','temporary-confirm':'task-approval','step-auto':'spark'};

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
    if (harness === 'codex' || harness === 'antigravity' || harness === 'zcode') return 'ask';
    return harness === 'stepcode' ? 'extension' : 'unknown';
  }

  function policyKey(mode,temporary,harness) {
    if (temporary && mode === 'confirm') return 'temporary-confirm';
    if (harness === 'antigravity' && mode === 'auto') return 'antigravity-auto';
    return ['auto_edit','auto-edit'].includes(mode) ? 'edit' : mode;
  }

  function sync(trigger,harness,policy,{run,mode,choices = [],apply,busy,scope,owner,invalid,defaultMode} = {}) {
    trigger.hidden = !harness;
    if (!harness) {
      if (trigger.getAttribute('aria-expanded') === 'true') CognixSurfaces.dismiss();
      displayed.delete(trigger);
      return;
    }
    const [zh,en,detailZh,detailEn] = policies[invalid ? 'invalid' : mode ? policyKey(mode,owner,harness) : policy];
    const label = uiText(zh,en), detail = uiText(detailZh,detailEn);
    const title = uiText('操作批准','Operation approval')+' · '+provider(harness).name;
    const accessible = title+' · '+label;
    if (trigger.getAttribute('aria-label') !== accessible) {
      trigger.setAttribute('aria-label',accessible);
      trigger.title = accessible;
      trigger.querySelector('span').textContent = label;
    }
    const key = JSON.stringify([accessible,detail,mode,choices,busy,scope,invalid,defaultMode,run?.chatId,run?.replyId]);
    const previous = displayed.get(trigger);
    displayed.set(trigger,{key,apply,owner});
    if (previous?.key === key && previous?.owner === owner) return;
    if (trigger.getAttribute('aria-expanded') === 'true') CognixSurfaces.dismiss();
    trigger.onclick = () => {
      const entries = [];
      const selectable = choices.length > 0 || invalid || defaultMode;
      const heading = selectable ? uiText('仅下次发送','Next send only') : label;
      let note = selectable ? '' : detail;
      if (busy) note = uiText('本轮批准方式已锁定。','Approval mode is locked for this run.');
      else if (invalid || policy === 'media') note = invalid ? detail : uiText(...policies.media.slice(2));
      if (selectable) {
        const addChoice = (value,policyId,checked) => {
          const [nameZh,nameEn,descriptionZh,descriptionEn] = policyId ? policies[policyId] :
            ['沿用当前通道','Use channel default'];
          entries.push({
            label:uiText(nameZh,nameEn),
            description:descriptionZh && uiText(descriptionZh,descriptionEn),
            icon:policyId ? policyIcons[policyId] : 'settings',checked:!invalid && checked,
            action:() => {
              const current = displayed.get(trigger);
              if (current?.key === key && current.owner === owner) current.apply?.(value);
            },
          });
        };
        // With no desktop preference, Codex already asks on request on this channel.
        const implicitAsk = harness === 'codex' && policy === 'ask' && !defaultMode;
        addChoice(defaultMode ? 'channel' : '',implicitAsk ? 'ask' : undefined,!mode || (implicitAsk && mode === 'ask'));
        for (const choice of choices) {
          if (implicitAsk && choice === 'ask') continue;
          // Selecting the saved mode resumes following the desktop preference.
          addChoice(choice === defaultMode ? '' : choice,policyKey(choice,owner,harness),choice === mode);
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
    const key = JSON.stringify([chat.id,chat.harness,chat.providerId,chat.providerRevision,chat.model,chat.projectId,chat.cwd,channel]);
    const modes = availability.get(chat.harness)?.approval?.modes[channel] || [];
    return {media,key,modes};
  }

  function composerMode(chat,materials) {
    const {key,modes} = composerRoute(chat,materials);
    if (draftChoice && draftChoice.key !== key) draftChoice = undefined;
    const defaultMode = window.CognixPreferences.current.approvalDefaults?.[chat.harness];
    const override = draftChoice?.mode || '';
    const mode = override === 'channel' ? undefined : override || defaultMode;
    return {mode,defaultMode,override,invalid:Boolean(mode && !modes.includes(mode))};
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
    const selectable = !running && !reserved;
    sync($('composerApproval'),harness,policy,{
      run,scope:key,mode:running ? (recorded && runningMode !== 'channel' ? runningMode : undefined) : pending.mode,
      invalid:!reserved && pending.invalid,busy:Boolean(running || reserved),
      defaultMode:selectable ? pending.defaultMode : undefined,
      choices:selectable ? modes : [],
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
  function consumeComposer(chat,materials) {
    if (draftChoice?.key === composerRoute(chat,materials).key) draftChoice = undefined;
  }
  function invalidMessage() {return uiText(policies.invalid[2],policies.invalid[3]);}
  function modeLabel(mode,harness) {return uiText(...policies[policyKey(mode,false,harness)].slice(0,2));}
  function modeDetail(mode,harness) {return uiText(...policies[policyKey(mode,false,harness)].slice(2));}
  return {composer,composerMode,consumeComposer,invalidMessage,requestTitle,requestDetail,sessionScope,approvalActions,decisionLabel,
    modeLabel,modeDetail,temporary,temporaryMode,clearTemporary:() => {temporaryChoice = undefined;}};
})();

'use strict';

window.CognixApproval = (() => {
  const displayed = new WeakMap();
  let draftChoice, temporaryChoice;
  const policies = {
    unknown: ['待检测','Checking CLI','检测到本机智能体后，这里会显示它的批准方式。','The approval policy will appear after CLI detection.'],
    missing: ['不可用','Unavailable','尚未检测到此智能体。可在桌面设置的智能体管理中检查安装状态。','This CLI was not detected. Check its installation in Desktop Settings under Agent Manager.'],
    ask: ['按需批准','Ask on request','Codex 请求执行命令、修改文件或取得额外权限时，由你在任务运行面板中允许或拒绝。','When Codex requests approval to run a command, change files or obtain additional permissions, you can allow or deny the request in Task Runs.'],
    extension: ['扩展确认','Extension prompts','Step Code 扩展可以在任务运行面板请求确认或提问。工具的执行权限由 Step Code 及其扩展控制。','Step Code extensions can ask for confirmation or input in Task Runs. Step Code and its extensions govern tool execution.'],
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
    confirm: ['工具确认','Confirm tools','Step Code 将工具确认交给任务运行面板。无审批界面的通道拒绝需要确认的工具操作。','Step Code sends tool prompts to Task Runs. Channels without an approval UI deny actions that require confirmation.'],
    'temporary-confirm': ['工具确认','Confirm tools','临时会话在隔离目录内使用确认模式，自动拒绝需要人工确认的操作。','Temporary Chat uses confirmation mode in its disposable folder and denies actions that need a response.'],
    'step-auto': ['自动批准常规操作','Auto-approve routine actions','Step Code 按内置规则自动批准常规操作。仍需确认的操作会出现在任务运行面板。','Step Code auto-approves routine actions under its built-in rules. Actions that still need confirmation appear in Task Runs.'],
  };

  function policyFor(harness,installed,temporary,media) {
    if (!installed) return 'unknown';
    if (!installed.available) return 'missing';
    if (temporary) return harness === 'codex' ? 'readonly' : 'isolated';
    if (harness === 'gemini' || harness === 'qwen') return media ? 'media' : 'cli';
    if (!installed.versionVerified) return 'fallback';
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
    const channel = chat.harness !== 'codex' && media ? 'media' : 'text';
    const key = JSON.stringify([chat.id,chat.harness,chat.providerId,chat.providerRevision,chat.model,chat.projectId,chat.cwd,channel]);
    const modes = availability.get(chat.harness)?.approvalModes?.[channel] || [];
    return {media,key,modes};
  }

  function composerMode(chat,materials) {
    const {key,modes} = composerRoute(chat,materials);
    if (draftChoice && draftChoice.key !== key) draftChoice = undefined;
    return {mode:draftChoice?.mode,invalid:Boolean(draftChoice && !modes.includes(draftChoice.mode))};
  }

  function composer(chat,materials,running,reserved) {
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
    const modes = availability.get(harness)?.approvalModes?.temporary || [];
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
  return {composer,composerMode,consumeComposer,invalidMessage,
    temporary,temporaryMode,clearTemporary:() => {temporaryChoice = undefined;}};
})();

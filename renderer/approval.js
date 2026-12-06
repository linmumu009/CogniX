'use strict';

window.CognixApproval = (() => {
  const displayed = new WeakMap();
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

  function sync(trigger,harness,policy,run) {
    trigger.hidden = !harness;
    if (!harness) return;
    const [zh,en,detailZh,detailEn] = policies[policy];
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
      if (run) body.append(button(uiText('查看本轮请求','View requests for this run'),'dialog-btn',() => {
        closeModal();
        CognixTasks.open(run.chatId,run.replyId,trigger);
      }));
      else if (trigger.id === 'composerApproval' && (policy === 'missing' || policy === 'fallback'))
        body.append(button(uiText('打开智能体管理','Open Agent Manager'),'dialog-btn',showManager));
    }
    const key = JSON.stringify([accessible,detail,run?.chatId,run?.replyId]);
    if (displayed.get(trigger) === key) return;
    displayed.set(trigger,key);
    trigger.onclick = () => openModal(title,fill,{anchor:trigger,surface:'approval'});
    if ($('modal').open && $('modal').dataset.surface === 'approval' && trigger.getAttribute('aria-expanded') === 'true') {
      $('modalTitle').textContent = title;
      fill($('modalBody'));
      if (!$('modal').contains(document.activeElement)) $('closeModal').focus();
    }
  }

  function composer(chat,materials,running) {
    const reply = running?.reply;
    const harness = reply?.harness || chat.harness;
    if (reply) materials = chat.messages.find(message => message.id === reply.parentId)?.attachments || [];
    const media = materials.some(file => file.kind === 'image' || file.kind === 'document');
    const installed = availability.get(harness);
    const run = reply && CognixTasks.waiting(reply).length ? {chatId:chat.id,replyId:reply.id} : null;
    sync($('composerApproval'),harness,policyFor(harness,installed,false,media),run);
  }

  function temporary(harness) {
    sync($('temporaryApproval'),harness,policyFor(harness,availability.get(harness),true,false));
  }
  return {composer,temporary};
})();

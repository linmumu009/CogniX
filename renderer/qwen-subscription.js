'use strict';

function mountQwenSubscription(body,onUse) {
  const client = api.qwenSubscription;
  const modal = $('modal');
  const panel = element('section','settings-account connection-section');
  const heading = element('h3','connection-provider-title','Qwen Plus / Pro');
  const intro = element('p','modal-note',uiText(
    '使用随包或通过 CogniX 安装的 Qwen Code 0.28.6。在系统浏览器中授权已在 chat.qwen.ai 开通 Plus 或 Pro 的账号。Qwen 为此连接单独保存登录和会话。',
    'Use Qwen Code 0.28.6, bundled or installed through CogniX. In your browser, authorize the account with Plus or Pro on chat.qwen.ai. Qwen keeps this connection’s sign-in and sessions separate.'));
  const scope = element('p','modal-note',uiText(
    '订阅模型接收文字及文件中提取的文本，沿用默认思考设置。此连接不发送图片或 PDF 原件，也不加载自定义扩展。',
    'The subscription model accepts text and extracted file content with default reasoning settings. This connection excludes original images, PDF files and custom extensions.'));
  const details = element('p','provider-detail');
  const feedback = element('p','settings-feedback');
  feedback.setAttribute('role','status');
  const actions = element('div','dialog-actions');
  const connect = button(uiText('使用 Qwen 订阅登录','Sign in with Qwen subscription'),'dialog-btn primary',signIn);
  const cancel = button(uiText('取消登录','Cancel sign-in'),'dialog-btn',cancelSignIn);
  const use = button(uiText('使用此账号聊天','Chat with this account'),'dialog-btn primary',useAccount);
  const remove = button(uiText('断开连接','Disconnect'),'dialog-btn',() => {
    confirming = account()?.revision;
    draw();keep.focus();
  });
  const confirm = element('div','connection-confirm');
  const keep = button(uiText('取消','Cancel'),'dialog-btn',() => {confirming = undefined;draw();remove.focus();});
  const disconnect = button(uiText('确认断开','Confirm disconnect'),'dialog-btn danger',disconnectAccount);
  confirm.append(element('span','',uiText('断开将停止使用此连接的任务，并移除此连接专用的本机 CLI 档案。','Disconnecting stops tasks using this connection and removes its local CLI profile.')),keep,disconnect);
  actions.append(connect,cancel,use,remove);
  panel.append(heading,intro,scope,details,actions,confirm,feedback);
  body.append(panel);
  let action = '', cancelling = false, confirming, displayedRevision;
  const account = () => chatConnection('qwen:subscription');
  const visible = () => modal.open && panel.isConnected && !panel.closest('[hidden]');
  function report(message,state='info') {feedback.textContent = message;feedback.dataset.state = state;}
  function draw() {
    const row = account(), model = enabledModels(row)[0];
    displayedRevision = row?.revision;
    if (confirming !== row?.revision) confirming = undefined;
    const waiting = action === 'signin';
    details.textContent = row ? [uiText('已连接','Connected'),row.name,model?.name || model?.id].filter(Boolean).join(' · ') :
      uiText('尚未连接订阅账号。','No subscription account connected.');
    connect.hidden = Boolean(row) || waiting;
    cancel.hidden = !waiting;
    use.hidden = remove.hidden = !row || waiting || Boolean(confirming);
    confirm.hidden = !confirming;
    connect.disabled = remove.disabled = keep.disabled = disconnect.disabled = Boolean(action);
    use.disabled = Boolean(action) || !model;
    cancel.disabled = cancelling;
  }
  async function sync() {
    await refreshProviderConnections();
    if (selected()) render();
    draw();
  }
  async function signIn() {
    if (action || account()) return;
    action = 'signin';cancelling = false;draw();cancel.focus();
    report(uiText('请在系统浏览器中完成 Qwen 授权。','Complete Qwen authorization in your browser.'),'busy');
    try {
      await client.signIn();
      action = 'refresh';
      await sync();
      if (account()) report(uiText('已连接 Qwen 订阅。','Qwen subscription connected.'),'success');
      else report(uiText('未找到已连接的 Qwen 订阅，请重新登录。','No connected Qwen subscription was found. Sign in again.'),'error');
    } catch (error) {
      report(cancelling ? uiText('已取消 Qwen 登录。','Qwen sign-in cancelled.') : providerError(error),cancelling ? 'info' : 'error');
    } finally {
      action = '';cancelling = false;draw();
      if (visible() && [cancel,document.body,modal].includes(document.activeElement)) (account() ? use : connect).focus();
    }
  }
  async function cancelSignIn() {
    if (action !== 'signin' || cancelling) return;
    cancelling = true;draw();
    try {await client.cancel();}
    catch (error) {
      if (action === 'signin') {cancelling = false;draw();report(providerError(error),'error');}
    }
  }
  async function disconnectAccount() {
    if (action || !confirming || account()?.revision !== confirming) return;
    action = 'disconnect';draw();
    try {
      await client.disconnect(confirming);
      confirming = undefined;
      await sync();
      report(uiText('本机 Qwen 订阅连接已断开。','The local Qwen subscription has been disconnected.'),'success');
    } catch (error) {report(providerError(error),'error');}
    finally {
      action = '';draw();
      if (visible() && [disconnect,document.body,modal].includes(document.activeElement)) (account() ? remove : connect).focus();
    }
  }
  async function useAccount() {
    const row = account(), model = enabledModels(row)[0];
    if (action || !model || !visible()) return;
    const route = {harness:'qwen',providerId:row.id,providerRevision:row.revision,model:model.id};
    if (onUse) {
      try {
        if (await onUse(route) === false && visible())
          report(uiText('请先选择 Qwen Code 智能体，再使用此订阅。','Select the Qwen Code harness to use this subscription.'));
      } catch (error) {report(providerError(error),'error');}
    } else {
      if (!selected() || activeIn(selected().id)) {
        report(uiText('请在空闲的聊天中选择此账号。','Select this account from an idle chat.'));return;
      }
      closeModal();updateSettings(route);
    }
  }
  const changed = () => {
    if (!action && displayedRevision !== account()?.revision) report('');
    draw();
  };
  document.addEventListener('cognix-providers-changed',changed);
  const lifecycle = new MutationObserver(() => {
    if (!visible()) void cancelSignIn();
    if (!panel.isConnected || !modal.open) {
      document.removeEventListener('cognix-providers-changed',changed);
      lifecycle.disconnect();
    }
  });
  lifecycle.observe(modal,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','open']});
  draw();
}

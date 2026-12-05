'use strict';

window.CognixChatGPT = {
  open(onChanged,{back,onUse} = {}) {
    const client = window.cognix?.chatgpt;
    if (!client) return;
    openModal(uiText('Codex · ChatGPT 账号'), body => {
      const modal = $('modal');
      const panel = element('div','settings-account');
      const list = element('div','chatgpt-accounts');
      const feedback = element('p','provider-detail settings-feedback');
      feedback.setAttribute('role','status');
      const actions = element('div','dialog-actions');
      const connect = button('Continue with ChatGPT','dialog-btn primary',() => signIn());
      connect.setAttribute('aria-label',uiText('使用 ChatGPT 账号登录（Continue with ChatGPT）'));
      const cancel = button(uiText('取消登录'),'dialog-btn',() => client.cancel().catch(showError));
      cancel.hidden = true;
      const usage = button(uiText('查看 ChatGPT 用量与授权'),'library-link',() => client.usage().catch(showError));
      if (back) actions.append(button(uiText('返回','Back'),'dialog-btn',() => {
        if (!cancel.hidden) client.cancel().catch(() => {});
        back();
      }));
      actions.append(connect,cancel);
      const intro = element('section','settings-account-intro');
      const glyph = element('span','settings-account-icon'); glyph.append(CognixIcon('assistant'));
      intro.append(glyph,element('p','modal-note',uiText('授权后，可在 CogniX 的 Codex 对话中使用所选 ChatGPT 工作区的套餐额度。',
        'Sign in to use the plan and limits of your selected ChatGPT workspace in CogniX Codex chats.')));
      panel.append(intro,list,feedback,actions,usage);body.append(panel);
      report(uiText('正在读取本机账号…','Loading local accounts…'),'busy');
      let busy = false;
      const visible = () => modal.open && body.contains(list);
      const onClose = () => { if (!cancel.hidden) client.cancel().catch(() => {}); };
      modal.addEventListener('close',onClose,{once:true});
      function report(message,state = 'info') {feedback.dataset.state = state;feedback.textContent = message;}
      function showError(error) { report(providerError(error),'error'); }
      async function act(run) {
        if (busy) return;
        const opener = document.activeElement;
        busy = true; connect.disabled = true; list.inert = true;
        report(uiText('正在处理账号操作…','Updating account…'),'busy');
        try { await run(); }
        catch (error) { showError(error); }
        finally {
          const restore = visible() && (document.activeElement === cancel ||
            document.activeElement === document.body || document.activeElement === modal);
          busy = false; connect.disabled = false; cancel.hidden = true; list.inert = false;
          if (restore) (opener?.isConnected && !opener.closest('[hidden]') ? opener : connect).focus();
        }
      }
      async function reload() {
        const accounts = await client.list();
        if (visible()) draw(accounts);
      }
      function signIn(id) {
        return act(async () => {
          cancel.hidden = false;
          report(uiText('请在系统浏览器完成授权，再回到此窗口。',
            'Finish authorization in your browser, then return here.'),'busy');
          cancel.focus();
          const result = await client.signIn(id);
          await onChanged(); await reload();
          report(result.catalogError ? uiText('已登录。模型目录：','Signed in. Model catalog: ')+result.catalogError :
            result.welcome ? uiText('登录成功。所选模型将使用你的 ChatGPT 套餐，可在下方查看用量与管理授权。') : uiText('已连接 ChatGPT 账号。'),
            result.catalogError ? 'info' : 'success');
        });
      }
      function draw({accounts,active}) {
        list.replaceChildren();
        if (!accounts.length) list.append(element('p','settings-account-empty',uiText('当前没有已保存的 ChatGPT 账号。',
          'There are no saved ChatGPT accounts.')));
        for (const account of accounts) {
          const section = element('section','chatgpt-profile');
          const identity = element('div','settings-account-identity');
          const pill = element('span','provider-status'+(account.connected ? ' ok' : ''),
            account.connected ? (account.id === active ? uiText('当前账号') : uiText('已连接'))+' · '+
              uiText('{n} 个模型','{n} models',{n:account.models.length}) : uiText('已断开'));
          identity.append(element('h3','',account.name),pill);section.append(identity);
          const controls = element('div','connection-links');
          const options = element('details','settings-account-options');
          const summary = element('summary','',uiText('账号操作','Account actions'));
          summary.setAttribute('aria-label',uiText('账号操作','Account actions')+' · '+account.name);
          const menu = element('div','settings-account-menu');
          options.append(summary,menu);
          options.addEventListener('keydown',event => {
            if (event.key !== 'Escape' || !options.open) return;
            event.preventDefault();event.stopPropagation();options.open = false;summary.focus();
          });
          if (window.CognixAccountUsage && window.cognix?.accountUsage) {
            menu.append(button(uiText('账号、套餐与额度','Account, plan and limits'),'dialog-option',() =>
              window.CognixAccountUsage.open({harness:'codex',providerId:account.id},
                {back:() => window.CognixChatGPT.open(onChanged,{back,onUse})})));
          }
          if (account.connected) {
            if (account.models.length) {
              const model = element('select','modal-input');
              model.setAttribute('aria-label',account.name+' 的模型');
              for (const choice of account.models) model.append(optionFor(choice.id,choice.name || choice.id));
              section.append(model);
              controls.append(button(uiText('使用此账号聊天'),'dialog-btn',() => act(async () => {
                await client.select(account.id); await onChanged();
                if (!visible()) return;
                const selected = {harness:'codex',providerId:account.id,providerRevision:account.revision,model:model.value};
                if (onUse) await onUse(selected);
                else {closeModal(); updateSettings(selected);}
              })));
            }
            menu.append(button(uiText('刷新模型'),'dialog-option',() => act(async () => {
              await client.models(account.id); await onChanged(); await reload(); report(uiText('模型目录已更新。'),'success');
            })));
          }
          const renew = button(uiText('重新授权'),'dialog-option',() => signIn(account.id));
          (account.connected ? menu : controls).append(renew);
          if (account.connected) menu.append(button(uiText('断开连接'),'dialog-option danger',() => {
            const confirm = element('div','connection-confirm');
            confirm.append(element('span','',uiText('断开会停止这个账号正在运行的对话。')),
              button(uiText('取消'),'login-btn',() => {options.hidden = false; confirm.remove();summary.focus();}),
              button(uiText('确认断开'),'dialog-btn danger',() => act(async () => {
                const result = await client.disconnect(account.id);
                await onChanged(); await reload();
                report(result.revoked ? uiText('账号已断开。') : uiText('本地账号已断开。远端撤销尚未确认，可在 ChatGPT 设置中管理授权。'),
                  result.revoked ? 'success' : 'info');
              })));
            options.hidden = true; section.append(confirm);confirm.querySelector('button').focus();
          }));
          if (menu.children.length) controls.append(options);
          section.append(controls); list.append(section);
        }
      }
      reload().then(() => {if (!busy && feedback.dataset.state === 'busy') report('');}).catch(showError);
    },{surface:'settings'});
  },
};

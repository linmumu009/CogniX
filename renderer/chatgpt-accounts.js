'use strict';

window.CognixChatGPT = {
  open(onChanged,{back,onUse} = {}) {
    const client = window.cognix?.chatgpt;
    if (!client) return;
    openModal(uiText('Codex · ChatGPT 账号'), body => {
      const modal = $('modal');
      const list = element('div','chatgpt-accounts');
      const feedback = element('p','provider-detail');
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
      body.append(element('p','modal-note',uiText('授权后，可在 CogniX 的 Codex 对话中使用所选 ChatGPT 工作区的套餐额度。')),
        list, feedback, actions, usage);
      let busy = false;
      const visible = () => modal.open && body.contains(list);
      const onClose = () => { if (!cancel.hidden) client.cancel().catch(() => {}); };
      modal.addEventListener('close',onClose,{once:true});
      function showError(error) { feedback.textContent = providerError(error); }
      async function act(run) {
        if (busy) return;
        busy = true; connect.disabled = true; list.inert = true; feedback.textContent = '';
        try { await run(); }
        catch (error) { showError(error); }
        finally { busy = false; connect.disabled = false; cancel.hidden = true; list.inert = false; }
      }
      async function reload() {
        const accounts = await client.list();
        if (visible()) draw(accounts);
      }
      function signIn(id) {
        return act(async () => {
          cancel.hidden = false; feedback.textContent = uiText('请在系统浏览器完成授权，再回到此窗口。');
          const result = await client.signIn(id);
          await onChanged(); await reload();
          feedback.textContent = result.catalogError ? '已登录。模型目录：'+result.catalogError :
            result.welcome ? uiText('登录成功。所选模型将使用你的 ChatGPT 套餐，可在下方查看用量与管理授权。') : uiText('已连接 ChatGPT 账号。');
        });
      }
      function draw({accounts,active}) {
        list.replaceChildren();
        for (const account of accounts) {
          const section = element('section','chatgpt-profile');
          section.append(element('h3','',account.name),element('p','provider-detail',
            account.connected ? (account.id === active ? uiText('当前账号') : uiText('已连接'))+' · '+account.models.length+' 个模型' : uiText('已断开')));
          const controls = element('div','connection-links');
          if (window.CognixAccountUsage && window.cognix?.accountUsage) {
            controls.append(button(uiText('账号、套餐与额度','Account, plan and limits'),'login-btn',() =>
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
            controls.append(button(uiText('刷新模型'),'login-btn',() => act(async () => {
              await client.models(account.id); await onChanged(); await reload(); feedback.textContent = uiText('模型目录已更新。');
            })));
          }
          controls.append(button(uiText('重新授权'),'login-btn',() => signIn(account.id)));
          if (account.connected) controls.append(button(uiText('断开连接'),'login-btn',() => {
            const confirm = element('div','connection-confirm');
            confirm.append(element('span','',uiText('断开会停止这个账号正在运行的对话。')),
              button(uiText('取消'),'login-btn',() => {controls.hidden = false; confirm.remove();}),
              button(uiText('确认断开'),'dialog-btn danger',() => act(async () => {
                const result = await client.disconnect(account.id);
                await onChanged(); await reload();
                feedback.textContent = result.revoked ? uiText('账号已断开。') : uiText('本地账号已断开。远端撤销尚未确认，可在 ChatGPT 设置中管理授权。');
              })));
            controls.hidden = true; section.append(confirm);
          }));
          section.append(controls); list.append(section);
        }
      }
      reload().catch(showError);
    });
  },
};

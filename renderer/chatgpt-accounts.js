'use strict';

window.CognixChatGPT = {
  open(onChanged) {
    const client = window.cognix?.chatgpt;
    if (!client) return;
    openModal('Codex · ChatGPT 账号', body => {
      const modal = $('modal');
      const list = element('div','chatgpt-accounts');
      const feedback = element('p','provider-detail');
      feedback.setAttribute('role','status');
      const actions = element('div','dialog-actions');
      const connect = button('Continue with ChatGPT','dialog-btn primary',() => signIn());
      connect.setAttribute('aria-label','使用 ChatGPT 账号登录（Continue with ChatGPT）');
      const cancel = button('取消登录','dialog-btn',() => client.cancel().catch(showError));
      cancel.hidden = true;
      const usage = button('查看 ChatGPT 用量与授权','library-link',() => client.usage().catch(showError));
      actions.append(connect,cancel);
      body.append(element('p','modal-note','授权后，可在 CogniX 的 Codex 对话中使用所选 ChatGPT 工作区的套餐额度。'),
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
          cancel.hidden = false; feedback.textContent = '请在系统浏览器完成授权，再回到此窗口。';
          const result = await client.signIn(id);
          await onChanged(); await reload();
          feedback.textContent = result.catalogError ? '已登录。模型目录：'+result.catalogError :
            result.welcome ? '登录成功。所选模型将使用你的 ChatGPT 套餐，可在下方查看用量与管理授权。' : '已连接 ChatGPT 账号。';
        });
      }
      function draw({accounts,active}) {
        list.replaceChildren();
        for (const account of accounts) {
          const section = element('section','chatgpt-profile');
          section.append(element('h3','',account.name),element('p','provider-detail',
            account.connected ? (account.id === active ? '当前账号' : '已连接')+' · '+account.models.length+' 个模型' : '已断开'));
          const controls = element('div','connection-links');
          if (account.connected) {
            if (account.models.length) {
              const model = element('select','modal-input');
              model.setAttribute('aria-label',account.name+' 的模型');
              for (const choice of account.models) model.append(optionFor(choice.id,choice.name || choice.id));
              section.append(model);
              controls.append(button('使用此账号聊天','dialog-btn',() => act(async () => {
                await client.select(account.id); await onChanged();
                if (!visible()) return;
                closeModal();
                updateSettings({harness:'codex',providerId:account.id,providerRevision:account.revision,model:model.value});
              })));
            }
            controls.append(button('刷新模型','login-btn',() => act(async () => {
              await client.models(account.id); await onChanged(); await reload(); feedback.textContent = '模型目录已更新。';
            })));
          }
          controls.append(button('重新授权','login-btn',() => signIn(account.id)));
          if (account.connected) controls.append(button('断开连接','login-btn',() => {
            const confirm = element('div','connection-confirm');
            confirm.append(element('span','','断开会停止这个账号正在运行的对话。'),
              button('取消','login-btn',() => {controls.hidden = false; confirm.remove();}),
              button('确认断开','dialog-btn danger',() => act(async () => {
                const result = await client.disconnect(account.id);
                await onChanged(); await reload();
                feedback.textContent = result.revoked ? '账号已断开。' : '本地账号已断开。远端撤销尚未确认，可在 ChatGPT 设置中管理授权。';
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

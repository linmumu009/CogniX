'use strict';

window.CognixChatGPT = {
  mount(body,{accountId,onUse} = {}) {
    const client = window.cognix?.chatgpt;
    if (!client) return;
    const modal = $('modal');
    const panel = element('div','settings-account');
    const setup = element('section','connection-section connection-account-setup');
    const heading = element('h3','connection-provider-title','ChatGPT');
    const list = element('div','chatgpt-accounts');
    const feedback = element('p','provider-detail settings-feedback');
    feedback.setAttribute('role','status');
    const actions = element('div','dialog-actions');
    const connect = button(uiText('使用 ChatGPT 登录','Continue with ChatGPT'),'dialog-btn primary',() => signIn());
    connect.setAttribute('aria-label',uiText('使用 ChatGPT 账号登录（Continue with ChatGPT）'));
    const cancel = button(uiText('取消登录'),'dialog-btn',() => client.cancel().catch(showError));
    cancel.hidden = true;
    const usage = button(uiText('查看 ChatGPT 用量与授权'),'library-link',() => client.usage().catch(showError));
    actions.append(connect,cancel);
    const intro = element('p','modal-note',uiText('登录后，Codex 对话可选择该 ChatGPT 工作区提供的模型。',
      'Sign in to choose models from your ChatGPT workspace in Codex chats.'));
    const progress = element('ol','connection-account-phases');
    const phases = [uiText('浏览器授权','Browser authorization'),uiText('保存凭证','Save credentials'),uiText('获取模型目录','Load model catalog')];
    progress.setAttribute('aria-label',uiText('登录进度','Sign-in progress'));
    progress.append(...phases.map(phase => element('li','',phase)));
    progress.hidden = true;
    setup.append(intro,actions,progress,feedback);
    panel.append(heading,setup,list,usage);body.append(panel);
    report(uiText('正在读取本机账号…','Loading local accounts…'),'busy');
    let busy = false;
    let showing = true, awaitingBrowser = false, snapshot;
    const visible = () => modal.open && panel.isConnected && !panel.closest('[hidden]');
    const onCatalog = () => {if (visible() && !busy) reload().catch(showError);};
    document.addEventListener('cognix-providers-changed',onCatalog);
    const lifecycle = new MutationObserver(() => {
      const active = visible();
      if (!active && awaitingBrowser) {
        awaitingBrowser = false;
        client.cancel().catch(() => {});
      }
      if (!panel.isConnected || !modal.open) {
        document.removeEventListener('cognix-providers-changed',onCatalog);
        lifecycle.disconnect();
      } else if (!showing && active) onCatalog();
      showing = active;
    });
    lifecycle.observe(modal,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','open']});
    function report(message,state = 'info') {feedback.dataset.state = state;feedback.textContent = message;}
    function showError(error) { report(providerError(error),'error'); }
    function showPhase(index) {
      progress.hidden = false;
      for (const [position,item] of [...progress.children].entries()) {
        item.dataset.phase = position < index ? 'complete' : position === index ? 'active' : 'waiting';
        if (position === index) item.setAttribute('aria-current','step');
        else item.removeAttribute('aria-current');
      }
    }
    async function changed() {
      await refreshProviderConnections();
      if (selected()) render();
    }
    async function act(run) {
      if (busy) return;
      const opener = document.activeElement;
      const accountId = opener?.closest('.chatgpt-profile')?.dataset.accountId;
      busy = true; connect.disabled = true; list.inert = true;
      report(uiText('正在处理账号操作…','Updating account…'),'busy');
      try { await run(); }
      catch (error) {
        await changed().catch(() => {});
        await reload().catch(() => {});
        showError(error);
      }
      finally {
        const restore = visible() && (document.activeElement === cancel ||
          document.activeElement === document.body || document.activeElement === modal);
        busy = false; connect.disabled = false; cancel.hidden = true; progress.hidden = true; list.inert = false;
        delete panel.dataset.loadingSignInCatalog;
        if (restore) {
          const account = [...list.children].find(section => section.dataset.accountId === accountId);
          const selector = opener?.matches('.connection-catalog-refresh') ? '.connection-catalog-refresh' : 'summary';
          (opener?.isConnected && !opener.closest('[hidden]') ? opener : account?.querySelector(selector) || connect).focus();
        }
      }
    }
    async function reload() {
      if (!visible()) return;
      const accounts = connectionCatalog.providers.filter(row => row.authMethod === 'chatgpt');
      const next = JSON.stringify(accounts);
      if (next === snapshot) return;
      snapshot = next;
      draw(accounts);
    }
    function signIn(id) {
      return act(async () => {
        let phase = 'browser';
        showPhase(0);
        const unsubscribe = client.onSignInPhase(next => {
          phase = next;
          if (!visible()) return;
          if (phase === 'browser') report(uiText('请在浏览器中授权。返回后可在此查看登录结果。',
            'Authorize in your browser, then return here to see the sign-in result.'),'busy');
          if (phase === 'callback') report(uiText('已收到浏览器回调，正在验证 ChatGPT 授权…',
            'Browser callback received. Verifying ChatGPT authorization…'),'busy');
          if (phase === 'saving') {
            showPhase(1);
            report(uiText('ChatGPT 授权已验证，正在保存凭证…',
              'ChatGPT authorization verified. Saving credentials…'),'busy');
          }
          if (phase === 'saved') {
            awaitingBrowser = false;
            cancel.hidden = true;
            showPhase(2);
            panel.dataset.loadingSignInCatalog = '';
            report(uiText('登录凭证已保存，正在获取模型目录…','Credentials saved. Loading the model catalog…'),'busy');
            // The account is already durable even while the model request is open.
            void refreshProviderConnections().then(reload).catch(() => {});
          }
        });
        cancel.hidden = false;
        report(uiText('请在浏览器中授权。返回后可在此查看登录结果。',
          'Authorize in your browser, then return here to see the sign-in result.'),'busy');
        cancel.focus();
        awaitingBrowser = true;
        let result;
        try {result = await client.signIn(id);}
        catch (error) {
          if (phase === 'saving') throw new Error(uiText('登录凭证未能保存。','Could not save sign-in credentials. ')+providerError(error));
          throw error;
        }
        finally {awaitingBrowser = false;unsubscribe();}
        await changed(); await reload();
        report(result.catalogError ? uiText('登录凭证已保存。模型目录获取失败，可在下方重试。','Credentials saved. The model catalog could not be loaded. Retry below. ')+providerError(result.catalogError) :
          result.welcome ? uiText('登录成功。所选模型将使用你的 ChatGPT 套餐，可在下方查看用量与管理授权。') : uiText('已连接 ChatGPT 账号。'),
          result.catalogError ? 'info' : 'success');
      });
    }
    function draw(accounts) {
      list.replaceChildren();
      if (!accounts.length) list.append(element('p','settings-account-empty',uiText('当前没有已保存的 ChatGPT 账号。',
        'There are no saved ChatGPT accounts.')));
      for (const account of accounts) {
        const section = element('section','chatgpt-profile connection-section');
        section.dataset.accountId = account.id;
        section.dataset.catalogState = account.catalogState || '';
        const identity = element('div','settings-account-identity');
        const connected = account.authState === 'connected';
        const models = enabledModels(account);
        const needCatalog = ['unloaded','error'].includes(account.catalogState);
        const pill = element('span','provider-status'+(connected ? ' ok' : ''),
          connected ? (account.active ? uiText('当前账号') : uiText('已连接'))+' · '+
            uiText('{n} 个模型','{n} models',{n:models.length}) : uiText('已断开'));
        identity.append(element('h3','',account.name),pill);section.append(identity);
        const controls = element('div','connection-links');
        const catalog = element('div','connection-account-catalog');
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
          menu.append(button(uiText('账号、套餐与额度','Account, plan and limits'),'dialog-option',() => {
            const usagePanel = element('div','connection-panel');
            const title = element('h3','connection-provider-title',uiText('账号、套餐与额度','Account, plan and limits'));
            title.tabIndex = -1;
            panel.hidden = true;
            options.open = false;
            usagePanel.append(title);body.append(usagePanel);
            window.CognixAccountUsage.mount(usagePanel,{harness:'codex',providerId:account.id},{back:() => {
              usagePanel.remove();panel.hidden = false;summary.focus();
            }});
            title.focus();
          }));
        }
        if (connected) {
          catalog.append(element('h4','',uiText('模型目录','Model catalog')));
          if (models.length) {
            const model = element('select','modal-input');
            model.setAttribute('aria-label',uiText('{account} 的模型','Models for {account}',{account:account.name}));
            for (const choice of models) model.append(optionFor(choice.id,choice.name || choice.id));
            catalog.append(model);
            controls.append(button(uiText('使用此账号聊天'),'dialog-btn',() => act(async () => {
              await client.select(account.id); await changed();
              if (!visible()) return;
              const selected = {harness:'codex',providerId:account.id,providerRevision:account.revision,model:model.value};
              if (onUse) await onUse(selected);
              else {closeModal(); updateSettings(selected);}
            })));
          } else if (!needCatalog) {
            catalog.append(element('p','modal-note',uiText('当前账号没有可选模型。','This account has no available models.')));
          }
          const catalogStatus = element('p','connection-account-catalog-status');
          catalog.append(catalogStatus);
          const catalogIssue = account.catalogState === 'error' ? uiText('上次模型目录读取失败。','The previous catalog request failed.') :
            account.catalogState === 'unloaded' ? uiText('模型目录尚未加载。','The model catalog has not been loaded.') : '';
          catalogStatus.textContent = catalogIssue;
          const refresh = () => act(async () => {
            catalogStatus.textContent = uiText('正在加载模型目录…','Loading the model catalog…');
            try {
              await client.models(account.id); await changed(); await reload();
              catalogStatus.textContent = '';
              report(uiText('模型目录已更新。'),'success');
            } catch (error) {
              catalogStatus.textContent = catalogIssue || uiText('模型目录获取失败，可以重试。','The model catalog could not be loaded. You can retry.');
              throw error;
            }
          });
          controls.append(button(needCatalog ? uiText('重试加载模型目录','Retry loading models') : uiText('刷新模型'),
            'login-btn connection-catalog-refresh',refresh));
          section.append(catalog);
        }
        const renew = button(uiText('重新授权'),'dialog-option',() => signIn(account.id));
        (connected ? menu : controls).append(renew);
        if (connected) menu.append(button(uiText('断开连接'),'dialog-option danger',() => {
          const confirm = element('div','connection-confirm');
          confirm.append(element('span','',uiText('断开会停止这个账号正在运行的对话。')),
            button(uiText('取消'),'login-btn',() => {options.hidden = false; confirm.remove();summary.focus();}),
            button(uiText('确认断开'),'dialog-btn danger',() => act(async () => {
              const result = await client.disconnect(account.id);
              await changed(); await reload();
              report(result.revoked ? uiText('账号已断开。') : uiText('本地账号已断开。远端撤销尚未确认，可在 ChatGPT 设置中管理授权。'),
                result.revoked ? 'success' : 'info');
            })));
          options.hidden = true; section.append(confirm);confirm.querySelector('button').focus();
        }));
        if (menu.children.length) controls.append(options);
        section.append(controls); list.append(section);
        if (account.id === accountId) {
          section.scrollIntoView({block:'nearest',inline:'nearest'});
          accountId = undefined;
        }
      }
    }
    reload().then(() => {if (!busy && feedback.dataset.state === 'busy') report('');}).catch(showError);
  },
};

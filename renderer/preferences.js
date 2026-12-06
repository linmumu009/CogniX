'use strict';

(() => {
  const desktop = () => window.cognix.desktop;
  const t = (zh,en) => window.CognixI18n?.t(zh,en) ?? zh;
  const dark = matchMedia('(prefers-color-scheme: dark)');
  const moreContrast = matchMedia('(prefers-contrast: more)');
  const forcedColors = matchMedia('(forced-colors: active)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let current = {}, updateForm;
  const categories = {
    appearance:['外观与阅读','Appearance and reading','settings'],
    input:['语言与输入','Language and input','chat'],
    shell:['快捷键与系统入口','Shortcuts and desktop','terminal'],
    account:['账号与连接','Accounts and connections','sliders'],
    providers:['模型供应商','Model providers','layers'],
    data:['数据控制','Data controls','lock'],
    support:['客户端维护','App maintenance','refresh'],
  };

  function providerNavigation(back) {
    const nav = element('nav','provider-settings-nav');
    nav.setAttribute('aria-label',t('设置分类','Settings sections'));
    const goBack = button(t('返回','Back'),'preference-nav-item provider-settings-back',back);
    goBack.dataset.modalFocus = '';
    nav.append(goBack);
    for (const [id,[zh,en,icon]] of Object.entries(categories)) {
      const item = button('','preference-nav-item',() => {
        if (id === 'providers') return;
        open();
        $('preference-category-'+id)?.click();
      });
      item.append(CognixIcon(icon),element('span','',t(zh,en)));
      if (id === 'providers') item.setAttribute('aria-current','page');
      nav.append(item);
    }
    return nav;
  }

  function resolveAppearance() {
    const root = document.documentElement;
    const theme = current.theme || 'system';
    root.dataset.theme = theme;
    root.dataset.colorTheme = theme === 'system' ? (dark.matches ? 'dark' : 'light') : theme;
    root.dataset.fontSize = current.fontSize || 'standard';
    root.dataset.highContrast = String(current.contrast === 'high' ||
      ((current.contrast || 'system') === 'system' && (moreContrast.matches || forcedColors.matches)));
    root.dataset.reducedMotion = String(current.motion === 'reduced' ||
      ((current.motion || 'system') === 'system' && reduced.matches));
  }
  for (const query of [dark,moreContrast,forcedColors,reduced]) query.addEventListener('change',resolveAppearance);

  function apply(settings) {
    if (!settings || (current.revision != null && settings.revision <= current.revision)) return;
    current = settings;
    resolveAppearance();
    window.CognixI18n?.setLanguage(current.language || 'zh-CN',current.systemLocale);
    updateForm?.();
    document.dispatchEvent(new CustomEvent('cognix:preferences',{detail:current}));
  }

  // Reuse controls across saves. Remote changes must preserve keyboard focus,
  // the open select and an unsubmitted accelerator in this window.
  function open(returnTo) {
    openModal(t('桌面设置','Desktop settings'),body => {
      const panel = element('div','desktop-preferences');
      const sections = element('nav','preference-nav');
      const content = element('div','preference-content');
      const updates = [];
      const status = element('p','connection-status settings-feedback');
      status.setAttribute('role','status');
      status.setAttribute('aria-live','polite');
      panel.append(sections,content,status);
      body.append(panel);
      updates.push(() => sections.setAttribute('aria-label',t('设置分类','Settings sections')));
      let changeNumber = 0, shortcutEdited = false;
      function translate(node,zh,en) {
        updates.push(() => {node.textContent = t(zh,en);});
        return node;
      }
      function group(id) {
        const [zh,en,icon] = categories[id];
        const section = element('section','preference-group');
        const title = translate(element('h3'),zh,en);
        title.tabIndex = -1;
        const shortcut = button('','preference-nav-item',() => {
          title.focus({preventScroll:true});
          section.scrollIntoView({block:'start'});
        });
        section.id = 'settings-section-' + sections.children.length;
        shortcut.id = 'preference-category-'+id;
        shortcut.setAttribute('aria-controls',section.id);
        shortcut.append(CognixIcon(icon),translate(element('span'),zh,en));
        section.addEventListener('focusin',() => {
          for (const item of sections.children) {
            if (item === shortcut) item.setAttribute('aria-current','location');
            else item.removeAttribute('aria-current');
          }
        });
        sections.append(shortcut);
        section.append(title); content.append(section);
        return section;
      }
      async function saveSetting(patch) {
        const number = ++changeNumber;
        status.dataset.state = 'busy';
        status.textContent = t('正在保存设置…','Saving settings…');
        try {
          const saved = await desktop().update(patch);
          apply(saved);
          if (number === changeNumber) {
            status.dataset.state = 'success';
            status.textContent = t('桌面设置已保存。','Desktop settings saved.');
          }
        } catch (error) {
          if (number === changeNumber) {
            status.dataset.state = 'error';
            status.textContent = t(String(error?.message || error)
              .replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
          }
        } finally {
          if (Object.hasOwn(patch,'hotkey')) shortcutEdited = false;
          if (panel.isConnected) updateForm?.();
        }
      }
      function choice(section,key,zh,en,options,fallback) {
        const row = element('div','preference-row');
        const label = translate(element('label'),zh,en);
        const select = element('select','preference-select');
        select.id = 'pref-'+key; label.htmlFor = select.id;
        for (const [value,name,english] of options) {
          const option = translate(element('option'),name,english);
          option.value = value; select.append(option);
        }
        updates.push(() => {select.value = current[key] ?? fallback;});
        select.onchange = () => saveSetting({[key]:select.value});
        row.append(label,select); section.append(row);
      }
      const system = ['system','跟随系统','Use system setting'];
      const appearance = group('appearance');
      choice(appearance,'theme','主题','Theme',[system,['light','浅色','Light'],['dark','深色','Dark']],'system');
      choice(appearance,'fontSize','界面字号','Interface text size',[
        ['small','较小','Small'],['standard','标准','Standard'],['large','大','Large'],['extra-large','特大','Extra large'],
      ],'standard');
      choice(appearance,'contrast','对比度','Contrast',[system,['standard','标准','Standard'],['high','高对比度','High contrast']],'system');
      choice(appearance,'motion','动效','Motion',[system,['full','开启动效','Full motion'],['reduced','减少动效','Reduced motion']],'system');
      const input = group('input');
      choice(input,'language','界面语言','Interface language',[system,['zh-CN','简体中文','简体中文'],['en','English','English']],'zh-CN');
      choice(input,'sendKey','发送键','Send messages with',[
        ['enter','Enter 发送','Enter to send'],['ctrl-enter','Ctrl+Enter 发送','Ctrl+Enter to send'],
      ],'enter');
      const shell = group('shell');
      const keys = element('dl','preference-keys');
      for (const [label,english,key] of [
        ['新建对话','New chat','Ctrl+Shift+O'],['阅读最新回复','Read latest reply','F6'],
        ['返回输入框','Return to message input','Shift+F6'],['桌面设置','Desktop settings','Ctrl+,'],
      ]) keys.append(translate(element('dt'),label,english),element('dd','',key));
      shell.append(keys);
      const keyLabel = translate(element('label','model-heading'),'全局快捷键 · Quick Chat','Global shortcut · Quick Chat');
      const shortcut = element('input','modal-input');
      shortcut.id = 'globalShortcut'; keyLabel.htmlFor = shortcut.id;
      shortcut.type = 'text'; shortcut.autocomplete = 'off';
      shortcut.oninput = () => {shortcutEdited = true;};
      const keyRow = element('div','hotkey-edit');
      const confirm = translate(button('','dialog-btn',() => saveSetting({hotkey:shortcut.value.trim()})),
        '保存快捷键','Save shortcut');
      shortcut.onkeydown = event => {
        if (event.key === 'Enter' && !event.isComposing) {event.preventDefault(); confirm.click();}
      };
      const keyHint = element('p','modal-note'); keyHint.id = 'pref-hotkey-hint';
      shortcut.setAttribute('aria-describedby',keyHint.id);
      keyRow.append(shortcut,confirm); shell.append(keyLabel,keyRow,keyHint);
      updates.push(() => {
        if (!shortcutEdited) shortcut.value = current.hotkey || '';
        keyHint.textContent = current.hotkeyError ? t(current.hotkeyError) : current.hotkeyActive ?
          t('已注册。清空并保存可关闭全局快捷键。','Registered. Clear and save to disable the shortcut.') :
          t('可输入 Ctrl+Alt+Space 等组合，留空关闭。','Enter a combination such as Ctrl+Alt+Space. Leave blank to disable.');
      });
      for (const [key,zh,en,detail,english] of [
        ['tray','系统托盘','System tray','从托盘打开主窗或快速提问。','Open the main window or Quick Chat from the tray.'],
        ['pet','浮动伙伴','Floating companion','从桌面浮动入口唤起 Quick Chat。','Open Quick Chat from the desktop companion.'],
        ['notifications','任务通知','Task notifications','审批、答复、失败及完成通知可返回对应对话。','Return to a chat from an approval, question, failure or completion notification.'],
        ['windowsIntegration','Windows 入口','Windows integration','注册开始菜单、目录右键和本机对话链接。','Register a Start menu shortcut, folder context menu and local chat links.'],
      ]) {
        const row = element('label','desktop-option');
        const copy = element('span');
        const caption = translate(element('strong'),zh,en);
        const hint = element('small');hint.id = 'pref-hint-'+key;
        const toggle = element('input','settings-switch');toggle.type = 'checkbox'; toggle.dataset.setting = key;
        toggle.setAttribute('role','switch');
        toggle.id = 'pref-'+key; row.htmlFor = toggle.id;
        toggle.setAttribute('aria-describedby',hint.id);
        toggle.onchange = () => saveSetting({[key]:toggle.checked});
        updates.push(() => {
          toggle.setAttribute('aria-label',t(zh,en));
          toggle.checked = Boolean(current[key]);
          toggle.disabled = key === 'windowsIntegration' && !current.canIntegrate;
          const error = key === 'tray' ? current.trayError : key === 'windowsIntegration' ? current.windowsError : '';
          hint.textContent = error ? t(error) : toggle.disabled ?
            t('使用 Windows 便携版后可注册系统入口。','System integration is available in the Windows portable build.') : t(detail,english);
        });
        copy.append(caption,hint);row.append(copy,toggle);shell.append(row);
      }
      choice(shell,'notificationLevel','任务通知范围','Notify me about',[
        ['all','全部任务通知','All task events'],['attention','待处理与失败','Actions and failures'],
      ],'all');
      updates.push(() => {$('pref-notificationLevel').disabled = !current.notifications;});
      const account = group('account');
      const links = element('div','settings-link-grid');
      function link(id,zh,en,icon,open) {
        const control = button('','settings-link-row',open);
        control.id = id;
        control.append(CognixIcon(icon),translate(element('span'),zh,en),CognixIcon('chevron-right'));
        links.append(control);
      }
      if (api?.providers) {
        const showProviders = () => openProviderSettings(() => open('preferencesProviders'));
        link('preferencesProviders',...categories.providers,showProviders);
        const providerCategory = button('','preference-nav-item',showProviders);
        providerCategory.append(CognixIcon(categories.providers[2]),translate(element('span'),...categories.providers));
        sections.append(providerCategory);
      }
      if (api?.chatgpt) link('preferencesAccounts','Codex · ChatGPT 账号','Codex · ChatGPT account','assistant',() =>
        CognixChatGPT.open(async () => {await refreshProviderConnections();render();},{back:() => open('preferencesAccounts')}));
      if (api?.accountUsage && selected()) link('preferencesUsage','账号、套餐与额度','Account, plan and limits','list',() => {
        const {harness,providerId,id:chatId}=selected();
        CognixAccountUsage.open({harness,providerId,chatId},{back:() => open('preferencesUsage')});
      });
      account.append(links);
      const data = group('data');
      const privacy = translate(button('','dialog-btn',() => window.CognixPrivacy.open()),
        '隐私与数据','Privacy and data');
      privacy.id = 'preferencesPrivacy'; data.append(privacy);
      const support = group('support');
      const maintenance = translate(button('','dialog-btn',() => window.CognixMaintenance.open()),
        '帮助与诊断','Help and diagnostics');
      maintenance.id = 'preferencesMaintenance';support.append(maintenance);
      updateForm = () => {
        if (!panel.isConnected) {updateForm = null;return;}
        $('modalTitle').textContent = t('桌面设置','Desktop settings');
        for (const update of updates) update();
      };
      updateForm();
    },{surface:'settings'});
    ($(returnTo) || $('pref-theme')).focus();
  }
  window.CognixPreferences = {open,apply,providerNavigation,get current() {return current;}};
})();

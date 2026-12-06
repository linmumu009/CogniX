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
    agents:['智能体管理','Agent manager','assistant'],
    providers:['模型设置','Model settings','layers'],
    data:['数据控制','Data controls','lock'],
    support:['客户端维护','App maintenance','refresh'],
  };
  const previousEntries = {preferencesPrivacy:'data',preferencesMaintenance:'support'};

  function resolveAppearance() {
    const root = document.documentElement;
    const theme = current.theme || 'system';
    root.dataset.theme = theme;
    root.dataset.colorTheme = theme === 'system' ? (dark.matches ? 'dark' : 'light') : theme;
    root.dataset.fontSize = current.fontSize || 'standard';
    root.dataset.fontPreset = current.fontPreset || 'modern';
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
  function open(returnTo,route = {}) {
    let initialFocus, initialShortcut, returningControl;
    const revealShortcut = shortcut => shortcut.scrollIntoView({block:'nearest',inline:'nearest',container:'nearest'});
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
      const pages = new Map();
      let activePage, returnAction = route.back;
      const back = button('','preference-nav-item settings-back',() => returnAction?.());
      back.append(CognixIcon('chevron-left'),translate(element('span'),'返回','Back'));
      sections.append(back);
      function show(id,focus = true) {
        const page = pages.get(id);
        if (!page) return;
        const entering = activePage !== id;
        if (entering) status.replaceChildren();
        activePage = id;
        for (const [key,item] of pages) {
          item.section.hidden = key !== id;
          if (key === id) item.shortcut.setAttribute('aria-current','page');
          else item.shortcut.removeAttribute('aria-current');
        }
        back.hidden = !returnAction;
        panel.classList.toggle('model-settings-workspace',id === 'providers');
        if (page.mount && !page.slot.hasChildNodes()) page.resume = page.mount(page.slot);
        else if (entering) page.resume?.();
        content.scrollTop = 0;
        if ($('modal').open) revealShortcut(page.shortcut);
        if (focus) page.title.focus({preventScroll:true});
      }
      content.addEventListener('click',event => {
        const link = event.target.closest('[data-settings-page]');
        if (!link) return;
        const origin = activePage;
        returnAction = () => {
          returnAction = route.back;
          show(origin,false);
          (document.getElementById(link.id) || pages.get(origin).title).focus();
        };
        show(link.dataset.settingsPage);
      });
      function group(id,mount,{translateInPlace = false} = {}) {
        const [zh,en,icon] = categories[id];
        const section = element('section','preference-group');
        section.id = 'settings-section-'+id;
        const title = translate(element('h3'),zh,en);
        title.id = section.id+'-title';
        title.tabIndex = -1;
        section.setAttribute('aria-labelledby',title.id);
        const shortcut = button('','preference-nav-item',() => {
          returnAction = route.back;
          show(id);
        });
        shortcut.id = 'preference-category-'+id;
        shortcut.setAttribute('aria-controls',section.id);
        shortcut.append(CognixIcon(icon),translate(element('span'),zh,en));
        sections.append(shortcut);
        section.append(title); content.append(section);
        const slot = mount && element('div','settings-page-body');
        if (slot) section.append(slot);
        pages.set(id,{section,title,shortcut,slot,mount,translateInPlace});
        return section;
      }
      async function saveSetting(patch) {
        const number = ++changeNumber, sourcePage = activePage;
        status.dataset.state = 'busy';
        status.textContent = t('正在保存设置…','Saving settings…');
        try {
          const saved = await desktop().update(patch);
          apply(saved);
          if (number === changeNumber && sourcePage === activePage) {
            status.dataset.state = 'success';
            status.textContent = t('桌面设置已保存。','Desktop settings saved.');
          }
        } catch (error) {
          if (number === changeNumber && sourcePage === activePage) {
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
      const typography = element('section','preference-typography');
      const fontHeading = translate(element('h4'),'字体设置','Font settings');
      fontHeading.id = 'preference-font-heading';
      typography.setAttribute('aria-labelledby',fontHeading.id);
      typography.append(fontHeading);
      choice(typography,'fontPreset','界面字体方案','Interface font preset',[
        ['modern','现代无衬线（默认）','Modern sans (default)'],
        ['classic','经典无衬线','Classic sans'],
        ['serif','衬线阅读','Reading serif'],
      ],'modern');
      choice(typography,'fontSize','界面字号','Interface text size',[
        ['small','较小','Small'],['standard','标准','Standard'],['large','大','Large'],['extra-large','特大','Extra large'],
      ],'standard');
      const preview = element('div','preference-font-preview');
      const samples = [
        ['strong','preference-font-sample-title','阅读预览','Reading preview'],
        ['p','preference-font-sample-text','在同一处阅读对话与笔记。','Read chats and notes in one place.'],
      ];
      for (const [tag,cls,zh,en] of samples) {
        const line = element(tag,cls);
        const chinese = element('span','',zh);
        const english = element('span','',en);
        chinese.lang = 'zh-CN';
        english.lang = 'en';
        line.append(chinese,english);
        preview.append(line);
      }
      typography.append(preview);
      appearance.append(typography);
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
        return control;
      }
      if (api?.providers) link('preferencesProviders',...categories.providers).dataset.settingsPage = 'providers';
      if (api?.chatgpt) link('preferencesAccounts','Codex · ChatGPT 账号','Codex · ChatGPT account','assistant',() =>
        CognixChatGPT.open(async () => {await refreshProviderConnections();render();},{back:() => open('preferencesAccounts')}));
      if (api?.accountUsage && selected()) link('preferencesUsage','账号、套餐与额度','Account, plan and limits','list',() => {
        const {harness,providerId,id:chatId}=selected();
        CognixAccountUsage.open({harness,providerId,chatId},{back:() => open('preferencesUsage')});
      });
      account.append(links);
      group('agents',renderAgentManager);
      if (api?.providers) group('providers',slot => renderProviderSettings(slot,route.selectedId,route.savedMessage));
      group('data',slot => window.CognixPrivacy.mount(slot,route.privacyMessage),{translateInPlace:true});
      group('support',slot => window.CognixMaintenance.mount(slot,returnTo,route.repairConnectionId),{translateInPlace:true});
      let language;
      updateForm = () => {
        if (!panel.isConnected) {updateForm = null;return;}
        $('modalTitle').textContent = t('桌面设置','Desktop settings');
        for (const update of updates) update();
        const nextLanguage = document.documentElement.lang;
        if (language && language !== nextLanguage) {
          // A language change from another window must preserve an unfinished provider form.
          for (const page of pages.values()) {
            if (page.slot && !page.translateInPlace && !page.slot.querySelector('[data-edited]')) page.slot.replaceChildren();
          }
          const active = pages.get(activePage);
          if (active?.slot && !active.slot.hasChildNodes()) show(activePage,false);
        }
        language = nextLanguage;
      };
      updateForm();
      const returningPage = [...pages.entries()].find(([,page]) => returnTo && page.section.contains(document.getElementById(returnTo)));
      const first = pages.has(route.page) ? route.page : returningPage?.[0] ||
        (Object.hasOwn(previousEntries,returnTo) ? previousEntries[returnTo] : 'appearance');
      show(first,false);
      initialShortcut = pages.get(first).shortcut;
      returningControl = document.getElementById(returnTo);
      initialFocus = returningControl || (first === 'appearance' ? $('pref-theme') : pages.get(first).title);
    },{surface:'settings'});
    revealShortcut(initialShortcut);
    initialFocus.focus({preventScroll:!returningControl});
  }
  window.CognixPreferences = {open,apply,get current() {return current;}};
})();

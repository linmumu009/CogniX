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
    input:['字体和语言','Fonts and language','globe'],
    shell:['快捷键与系统入口','Shortcuts and desktop','terminal'],
    account:['账号与连接','Accounts and connections','sliders'],
    agents:['智能体管理','Agent manager','assistant'],
    providers:['模型设置','Model settings','layers'],
    data:['数据控制','Data controls','lock'],
    support:['客户端维护','App maintenance','refresh'],
  };
  const predictionNames = {codex:'Codex',claude:'Claude Code',zcode:'ZCode',qwen:'Qwen Code'};
  const previousEntries = {preferencesPrivacy:'data',preferencesMaintenance:'support'};
  const scopes = {
    desktop:['本机 · 所有窗口','This device · All windows'],
    system:['本机 · 系统范围','System-wide on this device'],
    profile:['当前 CogniX 档案','Current CogniX profile'],
    providers:['所选供应商 · 可跨项目使用','Selected provider · Available across projects'],
    agents:['本机 · 所选智能体','This device · Selected agent'],
    chat:['仅当前对话','Current chat only'],
  };
  const pageScopes = {appearance:'desktop',input:'desktop',shell:'desktop',agents:'agents',providers:'providers',data:'profile',support:'desktop'};
  // Only index stable entry points. The active provider, credentials and CLI
  // versions are resolved by their existing settings pages.
  const searchSettings = [
    ['input','#pref-fontPreset','界面字体方案','Interface font preset','字体设置 字型 自定义 本机字体 typography typeface local fonts'],
    ['input','#pref-fontSize','界面字号','Interface text size','字体 大小 zoom'],
    ['input','#pref-letterSpacing','正文字间距','Chat letter spacing','字距 字体间距 字符间距 tracking'],
    ['input','#pref-lineHeight','正文行间距','Chat line spacing','行距 行高 1.5 倍 line height'],
    ['appearance','#pref-theme','主题','Theme','外观 深色 浅色 dark light'],
    ['appearance','#pref-linkColorLight','链接颜色 · 浅色','Link color · Light','日间模式 网页 文件 超链接 hex colour'],
    ['appearance','#pref-linkColorDark','链接颜色 · 深色','Link color · Dark','夜间模式 网页 文件 超链接 hex colour'],
    ['appearance','#pref-brandPreset','品牌标识','Brand identity','Logo 图标 标志 应用图标 冷银钛蓝 曜石 单色 titanium mono icon'],
    ['appearance','#pref-contrast','对比度','Contrast','无障碍 accessibility'],
    ['appearance','#pref-motion','动效','Motion','动画 animation'],
    ['input','#pref-language','界面语言','Interface language','中文 英文 跟随系统 翻译 locale'],
    ...Object.entries(predictionNames).map(([id,name]) => [
      'shell','#pref-'+id+'Predictions',name+' 下一步建议',name+' next message suggestions','输入框预测 补全 Tab prediction composer',
    ]),
    ['shell','#pref-sendKey','发送键','Send messages with','语言与输入 快捷键 Enter Ctrl+Enter'],
    ['shell','#globalShortcut','全局快捷键 · Quick Chat','Global shortcut · Quick Chat','热键 快速聊天 Ctrl+Alt+Space hotkey keyboard','system'],
    ['shell','#pref-notifications','任务通知','Task notifications','提醒 alert notification'],
    ['shell','#pref-notificationLevel','任务通知范围','Notification scope','提醒 待处理 失败 alert notification'],
    ['shell','#pref-tray','系统托盘','System tray','任务栏 taskbar','system'],
    ['shell','#pref-pet','浮动伙伴','Floating companion','宠物 quick chat'],
    ['shell','#pref-windowsIntegration','Windows 入口','Windows integration','开始菜单 右键 start menu','system'],
    ['account','#preferencesUsage','账号、套餐与额度','Account, plan and limits','用量 配额 subscription usage quota'],
    ['providers','.connection-form input[type=password]','API 密钥','API key','凭证 鉴权 token credentials password'],
    ['agents','#pref-harness-storage','智能体安装位置','Agent installation folder','下载 存储 迁移 目录 路径 空间 移动 CLI download location storage disk path move'],
    ['agents','#preference-approval-heading','CLI 默认批准方式','CLI approval defaults','请求批准 按需批准 自动批准 审批 permission approval Codex Gemini Qwen Step Antigravity ZCode'],
    ['agents','#pref-codex-permissions','Codex 权限配置','Codex permission configuration','自定义 config.toml sandbox permissions'],
    ['agents','#preference-open-agents-heading','开源智能体管理','Open-source agent management','安装 下载 检查官方更新 CLI install download check official releases update'],
    ['agents','#preference-closed-agents-heading','闭源智能体管理','Closed-source agent management','安装 下载 检查官方更新 CLI install download check official releases update'],
    ['agents','[data-operation=rollback]','CLI 版本回退','Roll back CLI version','恢复 降级 原版本 restore rollback downgrade'],
    ['data','#privacy-historyEnabled','保存聊天历史','Save chat history','隐私 临时聊天 privacy temporary chat'],
    ['data','#privacy-memoryEnabled','允许选用已保存的记忆','Use saved memories','隐私 个人记忆 项目记忆 privacy memory'],
    ['data','#privacyExportChat','导出当前对话','Export current chat','迁移 export','chat'],
    ['data','#privacyBackup','全量备份','Back up all content','导出 backup'],
    ['data','#nativeHistoryImport','导入原生会话','Import native sessions','原生历史 CLI 智能体 history'],
    ['data','#nativeHistoryCleanup','清理与恢复','Clean up or restore','原生会话 回收 清理 CLI recovery'],
    ['data','#privacyImport','导入或还原','Import or restore','迁移 import backup'],
    ['support','#checkClientUpdate','检查更新','Check for updates','客户端 版本 release upgrade'],
    ['support','#previewDiagnostics','预览或刷新诊断','Preview or refresh diagnostics','日志 故障 排查 logs troubleshoot'],
    ['support','#repairManageClis','连接修复','Connection repair','诊断 连不上 repair'],
  ];

  function resolveAppearance() {
    const root = document.documentElement;
    const theme = current.theme || 'system';
    root.dataset.theme = theme;
    root.dataset.colorTheme = theme === 'system' ? (dark.matches ? 'dark' : 'light') : theme;
    root.dataset.brandPreset = current.brandPreset || '01';
    root.dataset.fontSize = current.fontSize ?? 10.5;
    root.dataset.fontPreset = current.fontPreset || 'modern';
    root.style.setProperty('--link-light',current.linkColorLight || '');
    root.style.setProperty('--link-dark',current.linkColorDark || '');
    root.style.setProperty('--chat-line-height',current.lineHeight ?? '');
    root.style.setProperty('--chat-letter-spacing',current.letterSpacing ? current.letterSpacing+'px' : 'normal');
    if (current.fontFamily) root.style.setProperty('--installed-font',JSON.stringify(current.fontFamily));
    else root.style.removeProperty('--installed-font');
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
    let initialFocus, initialShortcut, returningControl, dismiss;
    const revealShortcut = shortcut => shortcut.scrollIntoView({block:'nearest',inline:'nearest',container:'nearest'});
    openModal(t('桌面设置','Desktop settings'),body => {
      const panel = element('div','desktop-preferences');
      const sections = element('nav','preference-nav');
      const content = element('div','preference-content');
      const searchBar = element('form','preference-search');
      searchBar.setAttribute('role','search');
      const searchField = element('div','preference-search-field');
      const query = element('input','modal-input');
      query.id = 'settingsSearch';
      query.type = 'search'; query.autocomplete = 'off'; query.maxLength = 120;
      query.setAttribute('aria-controls','settings-search-results');
      query.setAttribute('aria-keyshortcuts','Control+F Meta+F');
      const searchResults = element('section','preference-search-results');
      searchResults.id = 'settings-search-results'; searchResults.hidden = true;
      const searchTitle = element('h3',''); searchTitle.id = 'settings-search-title';
      searchResults.setAttribute('aria-labelledby',searchTitle.id);
      const matchesStatus = element('p','preference-search-status'); matchesStatus.setAttribute('role','status');
      const results = element('ul','preference-search-list');
      searchResults.append(searchTitle,matchesStatus,results);
      const updates = [];
      const status = element('p','connection-status settings-feedback');
      status.setAttribute('role','status');
      status.setAttribute('aria-live','polite');
      panel.append(sections,searchBar,content,status);
      body.append(panel);
      updates.push(() => sections.setAttribute('aria-label',t('设置分类','Settings sections')));
      let changeNumber = 0, shortcutEdited = false;
      function translate(node,zh,en) {
        updates.push(() => {node.textContent = t(zh,en);});
        return node;
      }
      const pages = new Map();
      const positions = new Map();
      let activePage;
      const trail = [];
      let searchOrigin, lastResult, stopLocating;
      const clear = translate(button('','preference-search-action',() => clearSearch(true)),'关闭搜索','Close search');
      const backToResults = translate(button('','preference-search-action',() => {
        query.value = lastResult.value;
        drawSearch();
        content.scrollTop = lastResult.scroll;
        ([...results.querySelectorAll('button')].find(item => item.dataset.result === lastResult.key) || query)
          .focus({preventScroll:true});
      }),'返回搜索结果','Back to search results');
      clear.hidden = backToResults.hidden = true;
      searchField.append(CognixIcon('search'),query);
      searchBar.append(searchField,clear,backToResults);
      translate(searchTitle,'搜索结果','Search results');
      updates.push(() => {
        const label = t('搜索设置','Search settings');
        query.placeholder = label;
        query.setAttribute('aria-label',label);
        searchBar.setAttribute('aria-label',label);
      });
      function goBack() {
        clearSearch(false);
        const previous = trail.pop();
        if (!previous) {route.back?.();return;}
        if (previous.searchResult) {
          lastResult = previous.searchResult;
          searchOrigin = previous.searchOrigin;
          backToResults.hidden = false;
        }
        show(previous.page,false);
        const opener = previous.opener.isConnected ? previous.opener : document.getElementById(previous.opener.id);
        const focus = opener?.getClientRects().length ? opener : pages.get(previous.page).title;
        revealShortcut(focus);
        focus.focus({preventScroll:true});
      }
      dismiss = () => {
        if (!searchResults.hidden) clearSearch(true);
        else if (trail.length || route.back) goBack();
        else closeModal();
      };
      const back = button('','preference-nav-item settings-back',goBack);
      back.append(CognixIcon('chevron-left'),translate(element('span'),'返回','Back'));
      searchBar.prepend(back);
      function show(id,focus = true,providerId) {
        const page = pages.get(id);
        if (!page) return;
        const entering = activePage !== id, fromSearch = !searchResults.hidden;
        if (entering && activePage && !fromSearch) positions.set(activePage,content.scrollTop);
        if (entering || fromSearch) status.replaceChildren();
        searchResults.hidden = true;
        activePage = id;
        for (const [key,item] of pages) {
          item.section.hidden = key !== id;
          if (key === id) item.shortcut.setAttribute('aria-current','page');
          else item.shortcut.removeAttribute('aria-current');
        }
        back.hidden = !trail.length && !route.back;
        panel.classList.toggle('model-settings-workspace',id === 'providers');
        if (page.mount && !page.slot.hasChildNodes()) page.resume = page.mount(page.slot,providerId);
        else if (entering || providerId !== undefined) page.resume?.(providerId);
        if (id === 'input') loadLocalFonts();
        if (entering || fromSearch) content.scrollTop = positions.get(id) || 0;
        if ($('modal').open) revealShortcut(page.shortcut);
        if (focus) page.title.focus({preventScroll:true});
      }
      function clearSearch(restore) {
        stopLocating?.();
        query.value = '';
        clear.hidden = backToResults.hidden = true;
        if (!searchResults.hidden) {
          show(restore ? searchOrigin.id : activePage,false);
          if (restore) content.scrollTop = searchOrigin.scroll;
        }
        searchOrigin = lastResult = undefined;
        if (restore) query.focus({preventScroll:true});
      }
      const normalize = value => value.normalize('NFKC').toLocaleLowerCase().trim();
      function drawSearch(resetScroll = false) {
        const value = normalize(query.value);
        if (!value) {clearSearch(true);return;}
        if (searchResults.hidden) {
          stopLocating?.();
          searchOrigin ??= {id:activePage,scroll:content.scrollTop};
          positions.set(activePage,content.scrollTop);
          for (const page of pages.values()) page.section.hidden = true;
          searchResults.hidden = false;
        }
        status.replaceChildren();
        clear.hidden = false; backToResults.hidden = true;
        const entries = [...searchSettings,...Object.entries(categories).map(([id,[zh,en]]) => [id,'',zh,en,''])];
        const words = value.split(/\s+/);
        const items = entries.flatMap(([id,target,zh,en,aliases,scope = pageScopes[id]]) => {
          const page = pages.get(id);
          if (!page || (target === '#preferencesUsage' && !page.section.querySelector(target))) return [];
          const label = normalize(zh+' '+en);
          const index = label+' '+normalize(aliases);
          return words.every(word => index.includes(word)) ? [{id,target,zh,en,scope,key:id+target,
            rank:[normalize(zh),normalize(en)].includes(value) ? 0 : label.includes(value) ? 1 : 2}] : [];
        }).sort((a,b) => a.rank-b.rank);
        matchesStatus.textContent = items.length === 0 ? t('没有匹配的设置。','No matching settings.') :
          t('找到 {count} 项',items.length === 1 ? '{count} setting found' : '{count} settings found').replace('{count}',items.length);
        results.replaceChildren(...items.map(item => {
          const row = element('li');
          const go = button('','preference-search-result',() => locate(item));
          go.dataset.result = item.key;
          const copy = element('span','preference-search-copy');
          const detail = [t(...categories[item.id].slice(0,2)),item.scope && t(...scopes[item.scope])].filter(Boolean);
          copy.append(element('strong','',t(item.zh,item.en)),element('small','',detail.join(' · ')));
          go.append(copy,CognixIcon('chevron-right')); row.append(go);
          return row;
        }));
        if (resetScroll) content.scrollTop = 0;
      }
      function locate(item) {
        stopLocating?.();
        lastResult = {value:query.value,key:item.key,scroll:content.scrollTop};
        query.value = ''; clear.hidden = true; backToResults.hidden = false;
        show(item.id);
        const page = pages.get(item.id);
        if (!item.target) return;
        const reveal = target => {
          const field = target.closest('.preference-row,.desktop-option,.connection-field,.preference-hotkey') || target;
          const focus = target.matches(':disabled') ? field : target;
          if (focus === field && focus !== target) focus.tabIndex = -1;
          field.dataset.settingsLocated = '';
          field.scrollIntoView({block:'center',inline:'nearest',container:'nearest'});
          focus.focus({preventScroll:true});
          const timer = setTimeout(() => stopLocating?.(),2200);
          stopLocating = () => {clearTimeout(timer);delete field.dataset.settingsLocated;stopLocating = undefined;};
        };
        function targetForPage() {
          const target = page.section.querySelector(item.target);
          if (target || item.id !== 'providers') return target;
          const directory = page.section.querySelector('.connection-nav');
          if (!directory?.querySelector('[data-method=account][aria-current=true]')) return null;
          const apiEntry = directory.querySelector('[data-method=api]');
          apiEntry?.click();
          return page.section.querySelector(item.target);
        }
        const target = targetForPage();
        if (target) {reveal(target);return;}
        if (item.id === 'agents') {
          status.dataset.state = 'info';
          status.textContent = t('有可回退的版本时，「恢复」会出现在该智能体旁边。',
            'Restore appears beside an agent when a previous version is available.');
          return;
        }
        if (item.id !== 'providers') return;
        // The provider directory loads asynchronously. Only focus the field
        // if the user is still waiting on the settings heading.
        const observer = new MutationObserver(() => {
          if (!page.section.isConnected || !$('modal').open || document.activeElement !== page.title) {stopLocating?.();return;}
          const loaded = targetForPage();
          if (loaded) {stopLocating?.();reveal(loaded);}
        });
        const timer = setTimeout(() => stopLocating?.(),10000);
        stopLocating = () => {observer.disconnect();clearTimeout(timer);stopLocating = undefined;};
        observer.observe(page.section,{childList:true,subtree:true});
      }
      query.addEventListener('input',event => {if (!event.isComposing) drawSearch(true);});
      query.addEventListener('compositionend',() => drawSearch(true));
      searchBar.addEventListener('submit',event => {
        event.preventDefault();
        if (!searchResults.hidden) results.querySelector('button')?.click();
      });
      panel.addEventListener('keydown',event => {
        if (event.isComposing || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === 'Escape' && !searchResults.hidden) {
          event.preventDefault();clearSearch(true);return;
        }
        const options = [...results.querySelectorAll('button')];
        if (searchResults.hidden || !options.length || !['ArrowDown','ArrowUp'].includes(event.key) ||
            (event.target !== query && !results.contains(event.target))) return;
        event.preventDefault();
        const position = options.indexOf(event.target);
        const next = event.key === 'ArrowDown' ? options[position+1] : options[position < 0 ? options.length-1 : position-1];
        (next || query).focus();
      });
      content.addEventListener('click',event => {
        const link = event.target.closest('[data-settings-page]');
        if (!link) return;
        if (link.dataset.settingsPage === activePage) return;
        trail.push({page:activePage,opener:link,searchResult:lastResult,searchOrigin});
        show(link.dataset.settingsPage,true,link.dataset.settingsProviderId);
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
          clearSearch(false);
          if (activePage !== id) trail.length = 0;
          show(id);
        });
        shortcut.id = 'preference-category-'+id;
        shortcut.setAttribute('aria-controls',section.id);
        shortcut.append(CognixIcon(icon),translate(element('span'),zh,en));
        sections.append(shortcut);
        section.append(title);
        if (pageScopes[id]) section.append(translate(element('p','preference-scope'),...scopes[pageScopes[id]]));
        content.append(section);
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
      function readingSetting(section,key,zh,en,number) {
        const row = element('div','preference-row reading-setting');
        const label = translate(element('label'),zh,en);
        const controls = element('div','reading-controls');
        const box = element('div','reading-value');
        const field = element('input');
        field.id = 'pref-'+key;
        field.required = true;
        label.htmlFor = field.id;
        const reset = button('','reading-reset',() => saveSetting({[key]:current.readingDefaults[key]}));
        reset.append(CognixIcon('refresh'));
        const previewProperty = key === 'lineHeight' ? '--chat-line-height' : '--chat-letter-spacing';
        let picker, editing = false;
        if (number) {
          const {unit,...bounds} = number;
          Object.assign(field,{type:'number',...bounds});
          box.append(field,element('span','',unit));
        } else {
          picker = element('input','reading-swatch');
          picker.type = 'color';
          picker.id = field.id+'-picker';
          picker.onchange = () => saveSetting({[key]:picker.value});
          field.type = 'text';
          field.pattern = '#?[a-fA-F0-9]{6}';
          field.spellcheck = false;
          field.autocomplete = 'off';
          box.append(picker,field);
        }
        function refresh() {
          const name = t(zh,en);
          const value = current[key];
          if (picker) {
            picker.setAttribute('aria-label',t('选取颜色','Choose color')+' · '+name);
            picker.value = value;
          }
          if (!editing) field.value = picker ? value.toUpperCase() : value;
          reset.title = t('恢复默认','Reset')+' · '+name;
          reset.setAttribute('aria-label',reset.title);
          reset.disabled = value === current.readingDefaults[key];
        }
        field.oninput = () => {
          editing = true;
          if (!field.validity.valid) return;
          if (picker) picker.value = '#'+field.value.replace(/^#/,'');
          else preview.style.setProperty(previewProperty,field.value+(key === 'letterSpacing' ? 'px' : ''));
        };
        function endEdit() {
          editing = false;
          if (number) preview.style.removeProperty(previewProperty);
        }
        field.onblur = endEdit;
        field.onkeydown = event => {
          if (event.isComposing) return;
          if (event.key === 'Enter') {event.preventDefault();field.blur();}
          if (event.key === 'Escape' && editing) {
            event.preventDefault();event.stopPropagation();
            endEdit();refresh();
          }
        };
        field.onchange = () => {
          editing = false;
          if (!field.validity.valid) {
            status.dataset.state = 'error';
            status.textContent = picker ? t('请输入六位十六进制颜色值，如 #0169CC。','Use a six-digit hex color such as #0169CC.') :
              t('请输入有效数值，范围为 ','Enter a valid value in the range ')+field.min+' – '+field.max+t('，步长为 ',', step ')+field.step;
            refresh();
            return;
          }
          const value = picker ? '#'+field.value.replace(/^#/,'').toLowerCase() : field.valueAsNumber;
          if (value !== current[key]) saveSetting({[key]:value});
          else refresh();
        };
        updates.push(refresh);
        controls.append(box,reset);
        row.append(label,controls);
        section.append(row);
      }
      const system = ['system','跟随系统','Use system setting'];
      const appearance = group('appearance');
      choice(appearance,'theme','主题','Theme',[system,['light','浅色','Light'],['dark','深色','Dark']],'system');
      choice(appearance,'contrast','对比度','Contrast',[system,['standard','标准','Standard'],['high','高对比度','High contrast']],'system');
      choice(appearance,'motion','动效','Motion',[system,['full','开启动效','Full motion'],['reduced','减少动效','Reduced motion']],'system');
      choice(appearance,'brandPreset','品牌标识','Brand identity',[
        ['00','00 · GPT','00 · GPT'],
        ['01','01 · 冷银钛蓝（默认）','01 · Titanium (default)'],
        ['02','02 · 曜石单色','02 · Obsidian Mono'],
        ['03','03 · 原稿青紫','03 · Original Blue–Violet'],
      ],'01');
      const brandPreview = element('div','preference-brand-preview');
      brandPreview.setAttribute('aria-hidden','true');
      brandPreview.append(element('span','brand-art-icon'),element('span','brand-art-lockup'));
      appearance.append(brandPreview);
      readingSetting(appearance,'linkColorLight','链接颜色 · 浅色','Link color · Light');
      readingSetting(appearance,'linkColorDark','链接颜色 · 深色','Link color · Dark');
      appearance.append(translate(element('p','modal-note reading-contrast-note'),
        '已启用高对比度。关闭高对比度后将使用自定义链接颜色。',
        'High contrast is on. Turn it off to use your custom link colors.'));
      const input = group('input');
      choice(input,'language','界面语言','Interface language',[system,['zh-CN','简体中文','简体中文'],['en','English','English']],'zh-CN');
      const typography = element('section','preference-typography');
      const fontHeading = translate(element('h4'),'字体设置','Font settings');
      fontHeading.id = 'preference-font-heading';
      typography.setAttribute('aria-labelledby',fontHeading.id);
      typography.append(fontHeading);
      choice(typography,'fontPreset','界面字体方案','Interface font preset',[
        ['modern','现代无衬线（默认）','Modern sans (default)'],
        ['classic','经典无衬线','Classic sans'],
        ['serif','衬线阅读','Reading serif'],
        ['custom','自定义','Custom'],
      ],'modern');
      const fontRow = element('div','preference-row');
      const fontLabel = translate(element('label'),'本机字体','Installed font');
      const family = element('select','preference-select');
      family.id = 'pref-fontFamily'; fontLabel.htmlFor = family.id;
      const emptyFamily = translate(element('option'),'选择本机字体','Choose an installed font');
      emptyFamily.value = '';
      emptyFamily.disabled = true;
      family.append(emptyFamily);
      family.onchange = () => saveSetting({fontFamily:family.value});
      fontRow.append(fontLabel,family);
      const fontFeedback = element('div','preference-font-feedback');
      const fontStatus = element('span','');
      fontStatus.id = 'pref-fontFamily-status';
      fontStatus.setAttribute('role','status');
      family.setAttribute('aria-describedby',fontStatus.id);
      const retryFonts = translate(button('','context-link',() => loadLocalFonts(true)),'重试','Retry');
      fontFeedback.append(fontStatus,retryFonts);
      typography.append(fontRow,fontFeedback);
      let fonts, fontLoadError = false, loadingFonts = false, unavailableOption;
      function displayLocalFonts() {
        fontRow.hidden = current.fontPreset !== 'custom';
        family.disabled = !fonts?.length;
        const saved = current.fontFamily || '';
        const unavailable = fonts && saved && !fonts.includes(saved);
        if (unavailable) {
          if (!unavailableOption) {
            unavailableOption = element('option','');
            unavailableOption.disabled = true;
            family.append(unavailableOption);
          }
          unavailableOption.value = saved;
          unavailableOption.textContent = saved+' · '+t('已卸载','Uninstalled');
        } else if (unavailableOption) {
          unavailableOption.remove();
          unavailableOption = undefined;
        }
        family.value = fonts ? saved : '';
        retryFonts.hidden = !fontLoadError;
        fontStatus.textContent = loadingFonts ? t('正在读取本机字体…','Loading installed fonts…') :
          fontLoadError ? t('无法读取本机字体。','Could not read installed fonts.') :
          unavailable ? t('已选字体不在本机，当前使用系统字体。','The selected font is missing. System fonts are used.') :
          fonts?.length === 0 ? t('未找到可用的本机字体。','No installed fonts were found.') : '';
        fontFeedback.hidden = fontRow.hidden || !fontStatus.textContent;
      }
      async function loadLocalFonts(retry = false) {
        if (activePage !== 'input' || current.fontPreset !== 'custom' || fonts || loadingFonts || fontLoadError && !retry) return;
        loadingFonts = true;
        fontLoadError = false;
        displayLocalFonts();
        try {
          fonts = await desktop().fonts();
          family.append(...fonts.map(name => element('option','',name)));
        } catch {
          fontLoadError = true;
        } finally {
          loadingFonts = false;
          if (panel.isConnected) displayLocalFonts();
        }
      }
      updates.push(() => {
        displayLocalFonts();
        loadLocalFonts();
      });
      const sizes = Array.from({length:21},(_,i) => {
        const size = 8+i/2;
        return [size,size+' 磅',size+' pt'];
      });
      choice(typography,'fontSize','界面字号','Interface text size',sizes,10.5);
      readingSetting(typography,'letterSpacing','正文字间距','Chat letter spacing',{min:-1,max:5,step:0.1,unit:'px'});
      readingSetting(typography,'lineHeight','正文行间距','Chat line spacing',{min:1,max:3,step:0.05,unit:'×'});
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
      input.append(typography);
      const shell = group('shell');
      const keys = element('dl','preference-keys');
      for (const [label,english,key] of [
        ['新建对话','New chat','Ctrl+Shift+O'],['阅读最新回复','Read latest reply','F6'],
        ['返回输入框','Return to message input','Shift+F6'],['桌面设置','Desktop settings','Ctrl+,'],
        ['查找设置（设置窗口内）','Find settings (in the settings window)','Ctrl+F'],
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
      const shortcutScope = translate(element('span','preference-scope'),...scopes.system);
      shortcutScope.id = 'pref-hotkey-scope';
      shortcut.setAttribute('aria-describedby',shortcutScope.id+' '+keyHint.id);
      const hotkey = element('div','preference-hotkey');
      keyRow.append(shortcut,confirm);hotkey.append(keyLabel,shortcutScope,keyRow,keyHint);shell.append(hotkey);
      choice(shell,'sendKey','发送键','Send messages with',[
        ['enter','Enter 发送','Enter to send'],['ctrl-enter','Ctrl+Enter 发送','Ctrl+Enter to send'],
      ],'enter');
      updates.push(() => {
        if (!shortcutEdited) shortcut.value = current.hotkey || '';
        keyHint.textContent = current.hotkeyError ? t(current.hotkeyError) : current.hotkeyActive ?
          t('已注册。清空并保存可关闭全局快捷键。','Registered. Clear and save to disable the shortcut.') :
          t('可输入 Ctrl+Alt+Space 等组合，留空关闭。','Enter a combination such as Ctrl+Alt+Space. Leave blank to disable.');
      });
      const predictionHint = translate(element('p','preference-scope'),
        '普通文字对话结束后，智能体可根据上下文建议下一句话。按 Tab 填入草稿，按 Esc 忽略。即使未采纳，也可能产生额外费用。',
        'After a text reply, the agent may suggest your next message. Tab fills the draft. Esc dismisses it. Suggestions may cost extra even if ignored.');
      predictionHint.id = 'pref-prediction-hint';
      shell.append(predictionHint);
      for (const [key,zh,en,detail,english] of [
        ['codexPredictions','Codex 下一步建议','Codex next message suggestions',
          '在原会话中单独采样，草稿为空时才请求。','Sample in the current session only while the draft is empty.'],
        ['claudePredictions','Claude Code 下一步建议','Claude Code next message suggestions',
          '由 Claude Code 在回复后生成，部分轮次会跳过。','Claude Code generates suggestions after eligible replies.'],
        ['zcodePredictions','ZCode 下一步建议','ZCode next message suggestions',
          '对话积累足够上下文后再请求建议。','Request suggestions once the conversation has enough context.'],
        ['qwenPredictions','Qwen Code 下一步建议','Qwen Code next message suggestions',
          '在支持的 0.x 版本中，选择「请求批准」等交互模式后可用。CLI 默认和 1.0 Preview 暂不支持。','Use a supported 0.x release with an interactive mode such as Ask for approval. Unavailable with CLI defaults or 1.0 Preview.'],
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
        toggle.setAttribute('aria-describedby',key.endsWith('Predictions') ? hint.id+' '+predictionHint.id : hint.id);
        toggle.onchange = () => saveSetting({[key]:toggle.checked});
        updates.push(() => {
          toggle.setAttribute('aria-label',t(zh,en));
          toggle.checked = Boolean(current[key]);
          toggle.disabled = key === 'windowsIntegration' && !current.canIntegrate;
          const error = key === 'tray' ? current.trayError : key === 'windowsIntegration' ? current.windowsError : '';
          hint.textContent = error ? t(error) : toggle.disabled ?
            t('Windows 发行版可注册系统入口。','System integration is available in the packaged Windows builds.') : t(detail,english);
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
      if (api?.accountUsage && selected()) link('preferencesUsage','账号、套餐与额度','Account, plan and limits','list',() => {
        const {harness,providerId,id:chatId}=selected();
        CognixAccountUsage.open({harness,providerId,chatId},{back:() => open('preferencesUsage')});
      });
      account.append(links);
      const agents = group('agents',slot=>{
        renderAgentManager(slot);
        if (api?.harnessStorage) {
          agents.querySelector('#pref-harness-storage')?.remove();
          const storage=window.CognixHarnessUpdates.storagePanel();
          approvalDefaults.before(storage);
          return ()=>storage.dispatchEvent(new Event('harness-maintenance-change'));
        }
      });
      const approvalDefaults = element('section','preference-approval-defaults');
      const approvalHeading = translate(element('h4'),'CLI 默认批准方式','CLI approval defaults');
      approvalHeading.id = 'preference-approval-heading';
      approvalHeading.tabIndex = -1;
      approvalDefaults.setAttribute('aria-labelledby',approvalHeading.id);
      const approvalHint = translate(element('p','preference-scope'),
        '每个已安装版本的批准方式分别保存。切回旧版时恢复原设置，对话中的临时更改只用于下一次发送。',
        'Each installed version keeps its own approval setting. Switching back restores it. Chat overrides apply to the next send only.');
      const approvalList = element('div');
      const emptyApprovals = element('p','preference-scope');
      approvalDefaults.append(approvalHeading,approvalHint,approvalList,emptyApprovals);
      agents.querySelector('.settings-page-body').before(approvalDefaults);
      const approvalUpdates = [];
      for (const agent of providers) {
        const row = element('div','preference-row');
        const label = element('label','',agent.name);
        const select = element('select','preference-select');
        select.id = 'pref-approval-'+agent.id;
        label.htmlFor = select.id;
        const hint = element('p','preference-scope');
        hint.id = select.id+'-detail';
        select.setAttribute('aria-describedby',hint.id);
        select.onchange = () => {
          if (!CognixApproval.confirmMode(select.value,true)) return updateApprovals();
          saveSetting({approvalDefaults:{[agent.id]:select.value}});
        };
        row.append(label,select,hint);
        const codex = agent.id === 'codex';
        if (codex && desktop().showCodexPermissions) {
          const config = translate(element('button','dialog-btn'),'定位权限配置（config.toml）','Show permission config (config.toml)');
          config.id = 'pref-codex-permissions';
          config.type = 'button';
          config.onclick = async () => {
            try { await desktop().showCodexPermissions(); }
            catch (error) {
              status.dataset.state = 'error';
              status.textContent = String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
            }
          };
          row.append(config);
        }
        let previousChoices;
        approvalUpdates.push(() => {
          const installed = availability.get(agent.id);
          if (!installed?.cognixInstalled) return;
          label.textContent = [agent.name,installed.version].filter(Boolean).join(' · ');
          const config = row.querySelector('#pref-codex-permissions');
          if (config) config.hidden = !installed.approval?.modes.text?.includes('codex-custom');
          const modes = installed.approval?.modes.text || [];
          const saved = current.approvalDefaults?.[agent.id] || '';
          const preview = agent.id === 'qwen' && installed.version?.startsWith('1.');
          const legacyMode = (codex && saved === 'never' && modes.includes('ask')) || (preview && saved === 'default');
          const unavailable = saved && !legacyMode && !modes.includes(saved);
          const askByDefault=codex || preview || ['deepseek','claude','zcode'].includes(agent.id);
          const choices = modes.map(mode => [mode,CognixApproval.modeLabel(mode,agent.id)]);
          if (!askByDefault || !choices.length) choices.unshift(['',t('使用 CLI 默认','Use CLI default')]);
          if (legacyMode) choices.push([saved,CognixApproval.modeLabel(saved,agent.id)+' · '+t('旧设置','Previous setting')]);
          if (unavailable) choices.push([saved,CognixApproval.modeLabel(saved,agent.id)+' · '+t('当前不可用','Unavailable')]);
          const signature = JSON.stringify(choices);
          if (signature !== previousChoices) {
            select.replaceChildren(...choices.map(([value,name]) => new Option(name,value)));
            if (unavailable) select.lastElementChild.disabled = true;
            previousChoices = signature;
          }
          select.value = saved || (askByDefault && modes.includes('ask') ? 'ask' : '');
          select.disabled = !modes.length && !saved;
          hint.textContent = unavailable ? t('当前通道无法使用此模式，可恢复默认或重新检测 CLI。',
            'This mode is unavailable. Restore the default or detect the CLI again.') :
            agent.id==='deepseek' && modes.includes('never') ? CognixApproval.modeDetail(select.value,agent.id) :
            modes.length===1 && modes[0]==='ask' ? t('此版本的其他批准方式尚未验证。','Other approval modes have not been verified for this version.') :
            saved ? CognixApproval.modeDetail(saved,agent.id) : modes.length ? '' :
            t('当前 CLI 未提供可选批准方式。','No approval modes are available for this CLI.');
          hint.hidden = !hint.textContent;
          return row;
        });
      }
      const updateApprovals = () => {
        const rows = approvalUpdates.map(update => update()).filter(Boolean);
        for (const old of [...approvalList.children]) if (!rows.includes(old)) old.remove();
        rows.forEach((row,i) => {
          if (approvalList.children[i] !== row) approvalList.insertBefore(row,approvalList.children[i] || null);
        });
        emptyApprovals.hidden = rows.length > 0;
        emptyApprovals.textContent = detectionError || (availability.size ?
          t('暂无可用的随包或已下载 CLI。安装后即可在此设置。','No bundled or downloaded CLI is available. Install one to set its default here.') :
          t('正在检测 CLI…','Detecting CLI…'));
      };
      approvalDefaults.addEventListener('cognix:harness-catalog',updateApprovals);
      updates.push(updateApprovals);
      if (api?.providers) group('providers',(slot,providerId) => renderProviderSettings(slot,{
        selectedId:providerId ?? route.selectedId ?? (selected()?.providerId || null),onUse:route.onUse,temporary:route.temporary,harness:route.providerHarness,
      }));
      group('data',slot => window.CognixPrivacy.mount(slot,route.privacyMessage),{translateInPlace:true});
      group('support',slot => window.CognixMaintenance.mount(slot,returnTo,route.repairConnectionId),{translateInPlace:true});
      content.append(searchResults);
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
          if (searchResults.hidden && active?.slot && !active.slot.hasChildNodes()) show(activePage,false);
          if (!searchResults.hidden) drawSearch();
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
    },{surface:'settings',dismiss:() => dismiss()});
    revealShortcut(initialShortcut);
    initialFocus.focus({preventScroll:!returningControl});
  }
  document.addEventListener('keydown',event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
        !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f') return;
    const modal = $('modal'), search = $('settingsSearch');
    const focusedDialog = document.activeElement?.closest('dialog[open]');
    if (!modal.open || !search || (focusedDialog && focusedDialog !== modal)) return;
    event.preventDefault();
    search.focus();search.select();
  });
  window.CognixPreferences = {open,apply,get current() {return current;}};
})();

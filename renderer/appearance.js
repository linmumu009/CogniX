'use strict';
(() => {
  const t = (zh,en) => window.CognixI18n?.t(zh,en) ?? zh;
  const mode = () => document.documentElement.dataset.colorTheme === 'dark' ? 'Dark' : 'Light';
  const settingKey = (prefs,key) => {
    if (['background','foreground','accent'].includes(key)) return key+mode();
    return prefs.separateTypography && mode()==='Dark' && prefs.typographyKeys?.includes(key) ? key+'Dark' : key;
  };
  const colorText = value => {
    const channels = value.slice(1).match(/../g).map(x=>parseInt(x,16)/255)
      .map(x=>x<=0.04045 ? x/12.92 : Math.pow((x+.055)/1.055,2.4));
    return .2126*channels[0]+.7152*channels[1]+.0722*channels[2];
  };
  const ratio = (a,b) => {
    const x = colorText(a)+.05, y = colorText(b)+.05;
    return Math.max(x,y)/Math.min(x,y);
  };
  const toggles = [
    ['translucentSidebar','半透明侧边栏','Translucent sidebar','侧边栏与窗口底色混合。','Blend the sidebar with the window background.'],
    ['fullWidth','页面全宽显示','Full-width chat','将消息和输入框延伸至对话区域两侧。','Use all available space for messages and the composer.'],
    ['pointerCursor','使用指针光标','Pointer cursor','在可点击的按钮上显示手形光标。','Show a pointing hand over buttons.'],
    ['smartPunctuation','智能标点','Smart punctuation','输入时自动调整特定标点。','Format punctuation while typing.'],
    ['spellCheck','拼写检查','Spell check','在输入时标出可能拼错的单词。','Underline possible spelling mistakes as you type.'],
    ['diffSigns','差异显示加减号','Show diff signs','用 + 和 − 区分新增与删除的行。','Use + and − to mark inserted and removed lines.'],
    ['streamerMode','隐私展示模式','Streamer mode','仅在界面遮挡常见敏感信息。共享屏幕前仍请核对内容。','Masks common sensitive text on screen. Check for other private information before sharing.'],
  ];
  const search = [
    ['palette','配色预设','Color preset','主题 方案 accent theme'],
    ['accent','强调色','Accent color','主题色 主色 按钮'],
    ['background','背景色','Background','背景颜色'],
    ['foreground','前景色','Foreground','文字颜色 正文颜色'],
    ['exportTheme','导出配色与字体','Export theme','复制主题 copy'],
    ['importTheme','导入配色与字体','Import theme','粘贴主题 JSON paste'],
    ['fontStyle','界面字体样式','Interface font style','斜体 字重 italic medium'],
    ['bodyStyle','内容字体样式','Content font style','斜体 字重 italic medium'],
    ['codeStyle','代码字体样式','Code font style','斜体 字重 italic medium'],
    ['bodyPreset','内容字体','Content font','正文字体 对话字体'],
    ['bodySize','内容字号','Content text size','正文字号 内容字体大小'],
    ['codePreset','代码字体','Code font','等宽 字体'],
    ['codeSize','代码字号','Code text size','代码字体大小'],
    ['separateTypography','深浅色分别设置字体','Separate fonts by mode','日间 夜间 light dark'],
    ['contrastLevel','对比度调节','Contrast level','滑块 对比强度'],
    ...toggles
  ].map(([key,zh,en,aliases])=>['appearance','#pref-'+key,zh,en,aliases]);

  function apply(prefs) {
    if (!prefs.readingDefaults) return;
    const root = document.documentElement, read = key=>prefs[settingKey(prefs,key)];
    const styles = root.style;
    for (const [key] of toggles) root.dataset[key] = String(Boolean(prefs[key]));
    root.dataset.fontSize = read('fontSize');
    root.dataset.fontPreset = read('fontPreset');
    for (const key of ['fontStyle','bodyStyle','codeStyle']) root.dataset[key]=read(key);
    styles.setProperty('--installed-font',read('fontFamily') ? JSON.stringify(read('fontFamily')) : '');
    styles.setProperty('--chat-line-height',read('lineHeight'));
    styles.setProperty('--chat-letter-spacing',read('letterSpacing') ? read('letterSpacing')+'px' : 'normal');
    const custom = key => JSON.stringify(read(key+'Family'));
    const bodyFonts = {inherit:'var(--ui-font)',modern:'var(--ui-system-fonts)',
      serif:'Georgia, "Noto Serif SC", SimSun, "Songti SC", serif',
      custom:read('bodyFamily') ? custom('body')+', var(--ui-system-fonts)' : 'var(--ui-font)'};
    const code = read('codePreset')==='custom' && read('codeFamily') ? custom('code')+', ' : '';
    styles.setProperty('--content-font',bodyFonts[read('bodyPreset')]);
    styles.setProperty('--code-font',code+'Consolas, "SFMono-Regular", Menlo, monospace');
    // Electron zoom controls UI size. Compensate for it so explicit text sizes stay independent.
    styles.setProperty('--interface-zoom',read('fontSize')/10.5);
    styles.setProperty('--content-size',read('bodySize')+'px');
    styles.setProperty('--code-size',read('codeSize')+'px');
    const accent=read('accent'), background=read('background'), foreground=read('foreground');
    const safe=ratio(background,foreground)>=3;
    const different = key => read(key)!==prefs.readingDefaults[settingKey(prefs,key)];
    root.dataset.tintedPaper=String(safe && (different('foreground') || different('background')));
    root.dataset.tintedAccent=String(different('accent') || root.dataset.tintedPaper==='true');
    root.dataset.tunedContrast=String(prefs.contrastLevel!==45);
    styles.setProperty('--theme-paper',background);
    styles.setProperty('--theme-text',foreground);
    styles.setProperty('--theme-accent',accent);
    styles.setProperty('--theme-on-accent',colorText(accent)>.179 ? '#000' : '#fff');
    styles.setProperty('--theme-accent-text',ratio(accent,safe ? background : prefs.readingDefaults['background'+mode()])>=3 ? accent : 'var(--ink)');
    styles.setProperty('--theme-muted-level',(60+prefs.contrastLevel*.32)+'%');
    styles.setProperty('--theme-border-level',(9+prefs.contrastLevel*.26)+'%');
  }

  function mount({appearance,typography,choice,readingSetting,translate,updates,saveSetting,get,status,visible}) {
    const read = key=>get()[settingKey(get(),key)];
    function toggle(section,[key,zh,en,detail,english]) {
      const row=element('label','desktop-option'), copy=element('span'), field=element('input','settings-switch');
      field.type='checkbox';field.id='pref-'+key;field.setAttribute('role','switch');
      const hint=translate(element('small'),detail,english);hint.id='hint-'+key;
      field.setAttribute('aria-describedby',hint.id);
      copy.append(translate(element('strong'),zh,en),hint);
      updates.push(()=>{field.checked=get()[key];field.setAttribute('aria-label',t(zh,en));});
      field.onchange=()=>saveSetting({[key]:field.checked});
      row.append(copy,field);section.append(row);
    }
    const modeRow = appearance.querySelector('#pref-theme').parentElement;
    const modeLabel = element('div','theme-mode-copy'), modeControl=element('div','theme-mode-control');
    const select = modeRow.querySelector('select');
    modeLabel.append(modeRow.querySelector('label'),translate(element('small'),
      '使用浅色或深色模式，也可跟随系统切换。','Choose light or dark, or follow your system.'));
    modeRow.append(modeLabel,modeControl);
    const thumbnails=element('div','theme-thumbnails');
    modeRow.classList.add('theme-mode-row');
    for (const [value,zh,en] of [['system','跟随系统','System'],['light','浅色','Light'],['dark','深色','Dark']]) {
      const control = button('','theme-thumbnail',()=>saveSetting({theme:value}));
      control.dataset.mode=value;
      const sample=element('i');sample.setAttribute('aria-hidden','true');
      control.append(sample,translate(element('span'),zh,en));
      updates.push(()=>control.setAttribute('aria-pressed',String(get().theme===value)));
      thumbnails.append(control);
    }
    modeControl.append(select,thumbnails);
    const colorTitle=element('h4','appearance-heading');
    const label=translate(element('label'),'配色预设','Color preset'), palette=element('select','preference-select');
    label.htmlFor=palette.id='pref-palette';
    for (const [key,zh,en] of [['cognix','CogniX · 默认','CogniX · Default'],['graphite','石墨','Graphite'],
      ['ocean','海蓝','Ocean'],['parchment','羊皮纸','Parchment'],['custom','自定义','Custom']]) {
      const option=translate(element('option'),zh,en);
      option.value=key;option.disabled=key==='custom';palette.append(option);
    }
    const colors = element('section','appearance-colors'), row=element('div','preference-row');
    const currentColors = values => Object.entries(values).filter(([name])=>name.endsWith(mode()));
    palette.onchange=()=>saveSetting(Object.fromEntries(currentColors(get().palettes[palette.value])));
    row.append(label,palette);colors.append(colorTitle,row);
    modeRow.after(colors);
    const warning=translate(element('p','modal-note appearance-warning'),
      '正文与背景对比度过低，已暂用默认文字和背景。请选择差异更大的颜色。',
      'Text and background are too similar. The default text and background are used until their contrast is higher.');
    updates.push(()=>{
      const current=get();
      colorTitle.textContent=mode()==='Dark' ? t('深色模式配色','Dark palette') : t('浅色模式配色','Light palette');
      palette.value=Object.entries(current.palettes).find(([,colors])=>currentColors(colors).every(([k,v])=>current[k]===v))?.[0] || 'custom';
      warning.hidden=ratio(read('background'),read('foreground'))>=3;
    });
    readingSetting(colors,'accent','强调色','Accent color');
    readingSetting(colors,'background','背景色','Background');
    readingSetting(colors,'foreground','前景色','Foreground');
    colors.append(warning);
    const links=element('section','appearance-links');
    links.append(...appearance.querySelectorAll('.reading-setting:not(.theme-color), .reading-contrast-note'));
    colors.after(links);
    const contrast=element('div','preference-row');
    const level=element('input'), output=element('output');
    Object.assign(level,{id:'pref-contrastLevel',type:'range',min:'0',max:'100'});
    const levelLabel=translate(element('label'),'对比度调节','Contrast level');levelLabel.htmlFor=level.id;
    level.oninput=()=>{output.value=level.value;apply({...get(),contrastLevel:Number(level.value)})};
    level.onchange=()=>saveSetting({contrastLevel:Number(level.value)});
    level.onblur=()=>apply(get());
    const slider=element('div','contrast-slider');slider.append(level,output);
    contrast.append(levelLabel,slider);
    appearance.querySelector('#pref-contrast').parentElement.after(contrast);
    updates.push(()=>{
      output.value=level.value=String(get().contrastLevel);
      level.disabled=document.documentElement.dataset.highContrast==='true';
    });
    const fontScope=element('div');
    toggle(fontScope,['separateTypography','深浅色分别设置字体','Separate fonts by mode',
      '关闭时两种模式共用浅色模式的字号、字体和间距。','When off, both modes use light mode text sizes, fonts and spacing.']);
    typography.querySelector('h4').after(fontScope);
    const fontTitle=element('h4','appearance-heading');
    fontScope.append(fontTitle);
    updates.push(()=>{
      fontTitle.hidden=!get().separateTypography;
      fontTitle.textContent=mode()==='Dark'?t('深色模式字体','Dark typography'):t('浅色模式字体','Light typography');
    });
    const rows=[];
    let fonts,loading=false,failed=false;
    const retry=translate(button('','context-link',()=>loadFonts(true)),'重试','Retry');
    const message=element('span'),feedback=element('div','preference-font-feedback');
    feedback.setAttribute('role','status');feedback.append(message,retry);
    const sizeChoices=Array.from({length:21},(_,i)=>{const n=8+i/2;return [n,n+' 磅',n+' pt']});
    for (const [prefix,zh,en,options] of [
      ['font','界面字体方案','Interface font preset',[['modern','现代无衬线（默认）','Modern sans (default)'],['classic','经典无衬线','Classic sans'],['serif','衬线阅读','Reading serif']]],
      ['body','内容字体','Content font',[['inherit','与界面字体相同','Same as interface'],['modern','现代无衬线','Modern sans'],['serif','衬线阅读','Reading serif']]],
      ['code','代码字体','Code font',[['system','系统等宽字体','System monospace']]],
    ]) {
      choice(typography,prefix+'Preset',zh,en,[...options,['custom','自定义','Custom']],options[0][0]);
      const familyKey=prefix+'Family';
      const row=element('div','preference-row');
      const label=translate(element('label'),prefix==='font'?'本机字体':zh+' · 本机字体',prefix==='font'?'Installed font':en+' · Installed font');
      const family=element('select','preference-select');
      family.disabled=true;
      family.id='pref-'+familyKey;label.htmlFor=family.id;
      const placeholder=translate(element('option'),'选择本机字体','Choose an installed font');placeholder.value='';
      family.append(placeholder);
      family.onchange=()=>saveSetting({[settingKey(get(),familyKey)]:family.value});
      row.append(label,family);typography.append(row);
      rows.push({row,prefix,family});
      const style=search.find(([,selector])=>selector==='#pref-'+prefix+'Style');
      choice(typography,prefix+'Style',style[2],style[3],[
        ['regular','常规','Regular'],['medium','中等','Medium'],['italic','斜体','Italic']
      ],'regular');
      if(prefix==='font') choice(typography,'fontSize','界面字号','Interface text size',sizeChoices,10.5);
      else if(prefix==='body') readingSetting(typography,'bodySize','内容字号','Content text size',{min:10,max:36,step:1,unit:'px'});
      else readingSetting(typography,'codeSize','代码字号','Code text size',{min:8,max:32,step:1,unit:'px'});
    }
    typography.append(feedback);
    function displayFonts() {
      let missing=false, wanted=false;
      for(const {row,prefix,family} of rows) {
        row.hidden=read(prefix+'Preset')!=='custom';
        if(row.hidden)continue;
        wanted=true;
        const selected=read(prefix+'Family');
        if(fonts && !family.dataset.loaded) {
          family.append(...fonts.map(name=>element('option','',name)));family.dataset.loaded='true';
        }
        family.disabled=!fonts?.length;
        let unavailable=family.querySelector('option[disabled]');
        if(fonts && selected && !fonts.includes(selected)){
          missing=true;
          if(!unavailable){unavailable=element('option');unavailable.disabled=true;family.append(unavailable)}
          unavailable.value=selected;unavailable.textContent=selected+' · '+t('已卸载','Uninstalled');
        } else unavailable?.remove();
        family.value=fonts ? selected : '';
      }
      retry.hidden=!failed;
      message.textContent=loading?t('正在读取本机字体…','Loading installed fonts…'):
        failed?t('无法读取本机字体。','Could not read installed fonts.'):
        missing?t('已选字体不在本机，当前使用备用字体。','The selected font is unavailable. A fallback is in use.'):
        fonts?.length===0?t('未找到可用的本机字体。','No installed fonts were found.'):'';
      feedback.hidden=!wanted || !message.textContent;
      return wanted;
    }
    async function loadFonts(retry=false){
      if(!displayFonts() || !visible() || fonts || loading || failed&&!retry)return;
      loading=true;failed=false;displayFonts();
      try{fonts=await window.cognix.desktop.fonts()}catch{failed=true}
      finally{loading=false;if(typography.isConnected)displayFonts()}
    }
    updates.push(loadFonts);
    const advanced=element('section','appearance-advanced');
    advanced.append(translate(element('h4','appearance-heading'),'高级','Advanced'));
    for (const item of toggles) toggle(advanced,item);
    const transfer=element('details','theme-transfer');
    const summary=translate(element('summary'),'导入和导出主题','Import and export theme');
    const text=element('textarea','modal-input');
    text.rows=4;text.maxLength=16384;text.spellcheck=false;
    const hint=translate(element('p','modal-note'),'主题只包含配色、字体与排版。导入时会覆盖这些设置。本机未安装的字体请先安装或改用默认字体。',
      'Themes include colors and typography only. Import replaces those settings. Install any missing fonts or choose defaults first.');
    const report=(message,error)=>{status.dataset.state=error?'error':'success';status.textContent=message};
    const copy=translate(button('','dialog-btn',async()=>{
      const prefs=get();
      const values=Object.fromEntries(Object.keys(prefs.readingDefaults).map(k=>[k,prefs[k]]));
      text.value=JSON.stringify({format:'cognix.theme.1',values},null,2);
      try{await navigator.clipboard.writeText(text.value);report(t('主题已复制。','Theme copied.'))}
      catch{text.focus();text.select();report(t('请手动复制主题。','Copy the selected theme manually.'))}
    }),'复制主题','Copy theme');
    copy.id='pref-exportTheme';
    const saveFile = translate(button('','dialog-btn',async()=>{
      saveFile.disabled=true;
      try {
        if(await window.cognix.desktop.saveTheme()) report(t('主题已导出。','Theme saved.'));
      } catch {report(t('导出失败，请选择可写入的 JSON 文件。','Select a writable JSON file to export the theme.'),true)}
      finally {saveFile.disabled=false}
    }),'另存为 JSON','Save as JSON');
    saveFile.id='pref-saveTheme';
    const paste=translate(button('','dialog-btn',()=>{
      try{
        const theme=JSON.parse(text.value);
        const keys=Object.keys(get().readingDefaults);
        if(theme.format!=='cognix.theme.1'|| !theme.values || Array.isArray(theme.values) ||
            Object.keys(theme.values).length!==keys.length || keys.some(k=>!Object.hasOwn(theme.values,k)))throw Error();
        saveSetting(theme.values);
      }catch{report(t('主题格式无效，请粘贴完整的 CogniX 主题。','Paste a complete CogniX theme.'),true)}
    }),'应用主题','Apply theme');
    paste.id='pref-importTheme';
    const actions=element('div','theme-actions');
    const file=element('input');file.type='file';file.accept='.json';file.hidden=true;
    const choose=translate(button('','dialog-btn',()=>file.click()),'读取 JSON 文件','Load JSON file');
    file.onchange=async()=>{
      const [source]=file.files;if(!source)return;
      file.value='';
      try{if(source.size>16384)throw Error();text.value=await source.text();text.focus()}
      catch{report(t('请选择不超过 16 KB 的 JSON 主题文件。','Choose a JSON theme under 16 KB.'),true)}
    };
    updates.push(()=>{
      text.placeholder=t('在此粘贴主题 JSON','Paste theme JSON here');text.setAttribute('aria-label',text.placeholder);
    });
    actions.append(copy,saveFile,choose,paste,file);
    const reset=translate(button('','context-link',()=>saveSetting({...get().readingDefaults})),'恢复默认配色与字体','Restore default colors and fonts');
    transfer.append(summary,hint,text,actions,reset);
    appearance.append(advanced,transfer);
    return loadFonts;
  }
  window.CognixAppearance={apply,mount,settingKey,search};
})();

'use strict';

(() => {
  const t = (zh,en) => typeof uiText === 'function' ? uiText(zh,en) : zh;
  function el(name, cls, text) {
    const node = document.createElement(name);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function action(label, icon, fallback, run) {
    const button = el('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label',label);
    button.append(icon && window.CognixIcon ? window.CognixIcon(icon) : fallback);
    button.addEventListener('click',run);
    return button;
  }
  function selector(label, values, change) {
    const select = el('select');
    select.setAttribute('aria-label',label);
    for (const text of values) select.append(el('option','',text));
    select.addEventListener('change',() => change(select.selectedIndex));
    return select;
  }
  function notice(text) {
    const note = el('div','office-note',text);
    note.setAttribute('role','status');
    return note;
  }

  function drawBlocks(view,blocks,container) {
    for (const block of blocks) {
      if (block.rows) {
        const table = el('table','office-table');
        for (const row of block.rows) {
          const tr = el('tr');
          for (const cell of row) {
            const td = el('td');
            drawBlocks(view,cell,td);
            tr.append(td);
          }
          table.append(tr);
        }
        container.append(table);
      } else if (block.image !== undefined) {
        const data = view.images[block.image];
        if (!/^data:image\/(?:png|jpeg);base64,/.test(data)) continue;
        const img = el('img');
        img.alt = t('文档插图','Document illustration');
        img.loading = 'lazy';
        img.src = data;
        container.append(img);
      } else {
        const paragraph = el(block.heading ? 'h' + block.heading : 'p');
        if (block.align) paragraph.style.textAlign = block.align;
        if (block.bullet) paragraph.className = 'office-bullet';
        for (const run of block.runs) {
          const span = el(run.flags & 1 ? 'strong' : 'span','',run.text);
          if (run.flags & 2) span.style.fontStyle = 'italic';
          paragraph.append(span);
        }
        container.append(paragraph);
      }
    }
  }

  function columnLabel(number) {
    let label = '';
    while (number) {
      number--;
      label = String.fromCharCode(number%26+65) + label;
      number = Math.floor(number/26);
    }
    return label;
  }
  function grid(sheet,columns,start,limit) {
    const table = el('table','office-grid');
    table.setAttribute('aria-label',sheet.name);
    const header = el('tr');
    header.append(el('th'));
    for (const column of columns) header.append(el('th','',columnLabel(column)));
    table.append(header);
    for (const row of sheet.rows.slice(start,start+limit)) {
      const tr = el('tr');
      tr.append(el('th','',row.number));
      const values = new Map(row.cells);
      for (const column of columns) {
        const text = values.get(column) || '';
        const td = el('td',/^-?\d+(?:\.\d+)?$/.test(text) ? 'office-number' : '',text);
        tr.append(td);
      }
      table.append(tr);
    }
    return table;
  }

  function showWorkbook(view,tools,paginate) {
    const rowCount = 50, columnCount = 48;
    const range = el('div','office-sheets');
    tools.prepend(range);
    const sheets = selector(t('工作表','Worksheet'),view.sheets.map((s,i) => s.name || 'Sheet '+(i+1)),selectSheet);
    range.append(sheets);
    function selectSheet(index) {
      const sheet = view.sheets[index];
      const used = new Set();
      for (const row of sheet.rows) for (const [col] of row.cells) used.add(col);
      const columns = [...used].sort((a,b) => a-b);
      // Preserve small gaps without materialising 16,384 blank columns for a sparse sheet.
      if (columns.at(-1) <= columnCount) {
        const end = columns.at(-1);
        columns.length = 0;
        for (let i=1; i<=end; i++) columns.push(i);
      }
      const ranges = [];
      for (let i=0; i<columns.length; i+=columnCount) ranges.push(columns.slice(i,i+columnCount));
      function selectColumns(i) {
        paginate(Math.ceil(sheet.rows.length / rowCount), n => grid(sheet,ranges[i],n*rowCount,rowCount));
      }
      range.replaceChildren(sheets);
      if (ranges.length > 1) range.append(selector(t('列范围','Columns'),
        ranges.map(cols => columnLabel(cols[0])+' – '+columnLabel(cols.at(-1))),selectColumns));
      selectColumns(0);
    }
    if (view.sheets.length) selectSheet(0);
    else paginate(0);
  }

  // A page is rendered only while mounted. A cached tab may be detached and later
  // restored, so release PDF.js workers on detach and retain only its page selection.
  class PdfPage extends HTMLElement {
    connectedCallback() { if (!this.session) void this.open(); }
    disconnectedCallback() {
      queueMicrotask(() => { if (!this.isConnected) this.release(); });
    }
    release() {
      const session = this.session;
      this.session = null;
      clearTimeout(session?.timer);
      session?.render?.cancel();
      session?.reader?.cancel().catch(() => {});
      session?.task?.destroy().catch(() => {});
    }
    deadline(session) {
      clearTimeout(session.timer);
      session.timer = setTimeout(() => this.failed(session),30000);
    }
    failed(session,error) {
      if (this.session !== session) return;
      this.release();
      this.replaceChildren(notice(error?.name === 'PasswordException' ?
        t('请先解锁 PDF，再重新预览。','Please unlock this PDF before previewing.') :
        t('此 PDF 无法在这里显示。','This PDF cannot be displayed here.')));
      if (this.fallback) this.append(el('pre','office-pdf-text',this.fallback));
    }
    async open() {
      const session = this.session = {};
      this.deadline(session);
      this.replaceChildren(notice(t('正在加载 PDF…','Loading PDF…')));
      try {
        const prefix = 'data:application/pdf;base64,';
        if (!this.source.startsWith(prefix) || this.source.length > prefix.length + Math.ceil(8*1024*1024/3)*4)
          throw new Error();
        const pdfjs = await import('/pdf-assets/pdf.min.mjs');
        if (this.session !== session) return;
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf-assets/pdf.worker.min.mjs';
        session.task = pdfjs.getDocument({
          data:Uint8Array.fromBase64(this.source.slice(prefix.length)),
          useWorkerFetch:false, BinaryDataFactory:PdfResources, useWasm:false,
          disableWorkerRendering:true, disableFontFace:true, useSystemFonts:false,
          enableXfa:false, isEvalSupported:false, maxImageSize:16000000, canvasMaxAreaInBytes:32000000,
          verbosity:0,
        });
        session.pdf = await session.task.promise;
        if (this.session !== session) return;
        if (session.pdf.numPages > 500) throw new Error();
        session.annotationMode = pdfjs.AnnotationMode.DISABLE;
        this.ready(session.pdf.numPages);
        await this.show(this.index,this.textMode);
      } catch (error) { this.failed(session,error); }
    }
    async show(index,textMode) {
      this.index = index;
      this.textMode = textMode;
      const session = this.session;
      if (!session?.pdf) return;
      this.deadline(session);
      const request = session.request = {};
      const current = () => this.session === session && session.request === request;
      session.render?.cancel();
      session.reader?.cancel().catch(() => {});
      session.page?.cleanup();
      this.replaceChildren(notice(t('正在加载页面…','Loading page…')));
      try {
        const page = await session.pdf.getPage(index+1);
        if (!current()) return;
        session.page = page;
        if (textMode) {
          const reader = session.reader = page.streamTextContent().getReader();
          let content = '';
          for (;;) {
            const {done,value} = await reader.read();
            if (!current()) return;
            if (done) break;
            for (const item of value.items) {
              if (item.str) content += item.str + (item.hasEOL ? '\n' : ' ');
              if (content.length > 256 * 1024) throw new Error();
            }
          }
          content = content.trim();
          this.replaceChildren(content ? el('pre','office-pdf-text',content) :
            notice(t('此页没有可提取的文字。','No text layer on this page.')));
        } else {
          const base = page.getViewport({scale:1});
          const scale = Math.min(1750/base.width,4096/base.height,Math.sqrt(4000000/(base.width*base.height)));
          if (!Number.isFinite(scale) || scale <= 0) throw new Error();
          const viewport = page.getViewport({scale});
          const canvas = el('canvas');
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          canvas.setAttribute('aria-label',t('PDF 第 '+(this.index+1)+' 页','PDF page '+(this.index+1)));
          session.render = page.render({canvas,viewport,annotationMode:session.annotationMode});
          await session.render.promise;
          if (!current()) return;
          this.replaceChildren(canvas);
        }
        clearTimeout(session.timer);
        session.reader = session.render = null;
      } catch (error) {
        if (current()) this.failed(session,error);
      }
    }
  }

  class PdfResources {
    async fetch({kind,filename}) {
      const folder = kind === 'cMapUrl' ? 'cmaps' : 'standard_fonts';
      if (!/^[\w-]+\.(?:bcmap|ttf|pfb)$/.test(filename)) throw new Error('Unsupported PDF resource');
      const data = await import('/pdf-assets/'+folder+'/'+filename+'.mjs');
      return Uint8Array.fromBase64(data.default);
    }
  }
  customElements.define('cognix-pdf-page',PdfPage);

  function render(view) {
    const root = el('div','office-view');
    root.dataset.format = view.format;
    const tools = el('div','office-tools');
    const body = el('div','office-body');
    body.tabIndex = 0;
    root.append(tools,body);

    let total = 0, index = 0, draw, scale = 100;
    const prev = action(t('上一页','Previous page'),'chevron-left','‹',() => go(index-1));
    const next = action(t('下一页','Next page'),'chevron-right','›',() => go(index+1));
    const pages = selector(t('跳至页码','Go to page'),[],go);
    const navigation = el('div','office-navigation');
    navigation.append(prev,pages,next);
    const minus = action(t('缩小','Zoom out'),null,'−',() => zoom(scale-25));
    const plus = action(t('放大','Zoom in'),'plus','+',() => zoom(scale+25));
    const reset = action(t('恢复默认缩放','Reset zoom'),null,'100%',() => zoom(100));
    function zoom(percent) {
      scale = Math.min(250,Math.max(50,percent));
      body.style.setProperty('--office-scale',scale/100);
      reset.textContent = scale+'%';
      minus.disabled = scale === 50;
      plus.disabled = scale === 250;
    }
    tools.append(navigation,minus,reset,plus);

    function setCount(count) {
      total = count;
      navigation.hidden = total < 2;
      prev.disabled = index <= 0;
      next.disabled = index+1 >= total;
      if (pages.options.length !== total) {
        pages.replaceChildren();
        for (let i=1; i<=total; i++) pages.append(el('option','',i+' / '+total));
      }
      pages.selectedIndex = index;
    }
    function go(i) {
      if (i < 0 || i >= total) return;
      index = i;
      prev.disabled = index === 0;
      next.disabled = index+1 === total;
      pages.selectedIndex = i;
      const content = draw(i);
      if (body.firstChild !== content) body.replaceChildren(content);
      body.scrollTo(0,0);
    }
    function paginate(count,renderPage) {
      draw = renderPage;
      index = 0;
      setCount(count);
      if (count) go(0);
      else body.replaceChildren(notice(t('没有可预览的内容。','Nothing to preview.')));
    }
    if (view.format === 'pdf') {
      let textMode = false;
      const text = action(t('切换本页文字层','Toggle page text'),null,t('文字','Text'),() => {
        textMode = !textMode;
        text.setAttribute('aria-pressed',String(textMode));
        go(index);
      });
      text.setAttribute('aria-pressed','false');
      tools.append(text);
      const pdf = Object.assign(el('cognix-pdf-page'),{source:view.dataUrl,fallback:view.text,ready:setCount});
      paginate(1,i => { void pdf.show(i,textMode); return pdf; });
    } else if (view.format === 'xlsx') showWorkbook(view,tools,paginate);
    else paginate(view.pages.length,i => {
      const page = el('article','office-page');
      const blocks = view.pages[i];
      drawBlocks(view,blocks,page);
      if (!blocks.length) page.append(notice(t('此页没有可预览的内容。','No previewable content on this page.')));
      return page;
    });
    if (view.truncated || view.omittedImages) root.append(notice(t('部分内容未显示，请打开原件查看。',
      'Some content is omitted. Open the original to see it all.')));
    return root;
  }
  window.CognixOfficePreview = {render};
})();

'use strict';

window.CognixMath = Object.freeze({
  render(tex, displayMode = false) {
    const node = document.createElement(displayMode ? 'div' : 'span');
    node.className = displayMode ? 'math-display' : 'math-inline';
    try {
      if (tex.length > 8192) throw new Error('公式过长');
      window.katex.render(tex, node, {displayMode, output:'mathml', trust:false, strict:'error',
        throwOnError:true, maxExpand:300, maxSize:20});
    } catch {
      node.textContent = tex;
      node.title = '无法排版此公式，显示 LaTeX 原文';
    }
    return node;
  },
});

// Rebuild a static reading view from an inert template. No originating nodes,
// attributes, resource requests or event handlers enter the live document.
window.CognixSitePreview = Object.freeze({
  render(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    const view = document.createElement('section');
    view.className = 'cx-md site-reading-view';
    view.setAttribute('aria-label','网页静态预览');
    const keep = new Set('p h1 h2 h3 h4 h5 h6 blockquote pre code table thead tbody tfoot tr th td ul ol li strong em b i br hr figure figcaption div section article header footer main dl dt dd sub sup'.split(' '));
    const skip = new Set('head title script style link meta base object embed iframe svg math template noscript input button textarea select audio video'.split(' '));
    let remaining = 12000;
    function copy(source, parent, depth) {
      for (const child of source.childNodes) {
        if (--remaining < 0) return;
        if (child.nodeType === Node.TEXT_NODE) { parent.append(child.textContent); continue; }
        const tag = child.localName;
        if (!tag || skip.has(tag) || depth >= 64) continue;
        if (tag === 'img') { if (child.getAttribute('alt')) parent.append(child.getAttribute('alt')); continue; }
        const target = keep.has(tag) ? document.createElement(tag) : parent;
        if (target !== parent) parent.append(target);
        copy(child, target, depth+1);
      }
    }
    copy(template.content, view, 0);
    if (remaining < 0) view.append('（仅显示部分内容）');
    if (!view.textContent.trim()) view.append('此页面没有可显示的静态正文。');
    return view;
  },
});

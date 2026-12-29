// Keep provider text out of HTML. Each caller decides which references have a destination.
(() => {
  "use strict";
  const t = (zh,en) => window.CognixI18n?.t(zh,en) || zh;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const inlinePattern = new RegExp([
    /(?<!`)(?<ticks>`+)(?!`)(?<code>[^\n]+?)(?<!`)\k<ticks>(?!`)/,
    /\\\((?<parenMath>[^\n]+?)\\\)|\\\[(?<bracketMath>[^\n]+?)\\\]/,
    /\$\$(?<doubleMath>[^\n]+?)\$\$|\$(?![\s$])(?<math>(?:\\.|[^$\\\n])+?)(?<!\s)\$(?![\d$])/,
    /\\(?<escape>[\\`*_~[\]()#>$])/,
    /\*\*(?<bold>[^*\n]+)\*\*|__(?<boldAlt>[^_\n]+)__|~~(?<strike>[^~\n]+)~~|\*(?<italic>[^*\n]+)\*/,
    /!?\[(?<label>[^\[\]\n]{1,256})\]\((?:<(?<angleUrl>[^<>\n]{1,2048})>|(?<url>(?:[^()\s]|\([^()\s]*\))+))\)/,
    /\[(?:来源\s*)?(?<citation>[1-9]\d{0,2})\]/,
    /(?<web>https?:\/\/[^\s()<>\[\]"'，。；！？、]*[^\s()<>\[\]"'，。；！？、.,;!?])/,
  ].map(pattern => pattern.source).join("|"), "gi");

  function formula(tex, display, literal) {
    return window.CognixMath?.render(tex, display) || element(display ? "div" : "span", "", literal);
  }

  function inline(target, text, references) {
    let position = 0;
    for (const match of text.matchAll(inlinePattern)) {
      target.append(text.slice(position, match.index));
      const token = match.groups;
      if (token.escape !== undefined) target.append(token.escape);
      else if (token.code !== undefined) target.append(element("code", "cx-md-inline", token.code));
      else if (token.bold || token.boldAlt || token.strike || token.italic) {
        const style = element(token.strike ? "del" : token.italic ? "em" : "strong");
        inline(style, token.bold || token.boldAlt || token.strike || token.italic, references);
        target.append(style);
      }
      else if (token.citation) target.append(references?.citation?.(Number(token.citation), match[0]) || match[0]);
      else if (token.math || token.parenMath || token.bracketMath || token.doubleMath) {
        target.append(formula(token.math || token.parenMath || token.bracketMath || token.doubleMath,
          Boolean(token.bracketMath || token.doubleMath), match[0]));
      }
      else {
        const url = token.url || token.angleUrl || token.web;
        const label = token.label || url;
        const link = references?.link?.(label, url);
        if (link) target.append(link);
        else if (label === url) target.append(element("span", "cx-md-url", url));
        else target.append(label, " (", element("span", "cx-md-url", url), ")");
      }
      position = match.index + match[0].length;
    }
    target.append(text.slice(position));
  }

  async function copyCode(codeNode) {
    try {
      await navigator.clipboard.writeText(codeNode.textContent);
      return true;
    } catch {
      // In environments without clipboard permission, leave code selected for manual copying.
      const selection = window.getSelection();
      if (!selection) return false;
      const range = document.createRange();
      range.selectNodeContents(codeNode);
      selection.removeAllRanges();
      selection.addRange(range);
      return false;
    }
  }

  function codeBlock(language, lines) {
    const frame = element("div", "cx-md-codeblock");
    const toolbar = element("div", "cx-md-toolbar");
    const pre = element("pre");
    const code = element("code", "", lines.join("\n"));
    pre.append(code);
    pre.tabIndex = 0;
    pre.setAttribute("role", "region");
    pre.setAttribute("aria-label", language || t("代码", "Code"));
    const copy = element("button", "cx-md-copy");
    const copyLabel = t("复制代码", "Copy code");
    const caption = element("span", "", copyLabel);
    if (window.CognixIcon) copy.append(window.CognixIcon("copy"));
    copy.append(caption);
    copy.type = "button";
    const status = element("span", "sr-only");
    status.setAttribute("role", "status");
    let reset;
    copy.addEventListener("click", async () => {
      const copied = await copyCode(code);
      caption.textContent = copied ? t("已复制", "Copied") : t("请按复制快捷键", "Press the copy shortcut");
      status.textContent = caption.textContent;
      clearTimeout(reset);
      reset = setTimeout(() => { caption.textContent = copyLabel; status.textContent = ""; }, 2200);
    });
    toolbar.append(element("span", "", language || t("代码", "Code")), copy, status);
    frame.append(toolbar, pre);
    return frame;
  }

  const fence = /^ {0,3}(`{3,}|~{3,})\s*(.*)$/;
  const heading = /^ {0,3}(#{1,6})\s+(.+)$/;
  const list = /^([ \t]*)([-+*]|\d{1,9}[.)])[ \t]+(.+)$/;
  const quote = /^ {0,3}>\s?/;
  const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
  const mathStart = /^ {0,3}(\$\$|\\\[)(.*)$/;
  const imageBlock = /^!\[([^\[\]\n]{0,256})\]\((?:<([^<>\n]{1,2048})>|((?:[^()\s]|\([^()\s]*\))+))\)$/;

  function listIndent(whitespace) {
    let column = 0;
    for (const char of whitespace) column += char === "\t" ? 4 - column % 4 : 1;
    return column;
  }

  function listBlock(lines, index, first, references) {
    const base = listIndent(first[1]);
    const frames = [];
    let root;
    while (index < lines.length) {
      const line = lines[index];
      if (!line.trim()) { index++; continue; }
      const item = list.exec(line);
      if (!item || rule.test(line)) break;
      const indent = listIndent(item[1]);
      const ordered = /^\d/.test(item[2]);
      if (indent < base) break;
      while (frames.at(-1)?.indent > indent) frames.pop();
      let frame = frames.at(-1);
      if (frame?.indent === indent && frame.ordered !== ordered) {
        if (indent === base) break;
        frames.pop();
        frame = frames.at(-1);
      }
      if (!frame || indent > frame.indent) {
        const group = element(ordered ? "ol" : "ul");
        if (ordered) group.start = parseInt(item[2], 10);
        if (frame) frame.item.append(group);
        else root = group;
        frame = {indent, ordered, group, item:null};
        frames.push(frame);
      }
      frame.item = element("li");
      inline(frame.item, item[3], references);
      frame.group.append(frame.item);
      index++;
    }
    return {node:root, end:index};
  }

  function blockImage(line, references) {
    const match = imageBlock.exec(line.trim());
    return match && references?.image?.(match[1],match[2] || match[3]);
  }

  function displayFormula(lines, index) {
    const match = mathStart.exec(lines[index]);
    if (!match) return null;
    const close = match[1] === "$$" ? "$$" : "\\]";
    const body = [];
    for (let i = index; i < lines.length; i++) {
      const line = i === index ? match[2] : lines[i];
      if (i > index && (fence.test(line) || !line.trim() || (mathStart.test(line) && line.trim() !== close))) break;
      if (line.trimEnd().endsWith(close)) {
        body.push(line.trimEnd().slice(0, -close.length));
        return {end:i + 1, node:formula(body.join("\n").trim(), true, lines.slice(index,i+1).join("\n"))};
      }
      body.push(line);
    }
    return null;
  }

  function cells(line) {
    return line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
  }

  function tableHeader(lines, index) {
    if (!lines[index]?.includes("|") || !lines[index + 1]?.includes("|")) return false;
    const separator = cells(lines[index + 1]);
    return separator.length === cells(lines[index]).length && separator.every(cell => /^:?-{3,}:?$/.test(cell));
  }

  function tableRow(values, cellTag, references, alignment) {
    const row = element("tr");
    for (const [index,value] of values.entries()) {
      const cell = element(cellTag);
      if (cellTag === "th") cell.scope = "col";
      cell.dataset.align = alignment[index];
      inline(cell, value, references);
      row.append(cell);
    }
    return row;
  }

  function render(text, references, starts) {
    const fragment = document.createDocumentFragment();
    const root = element("div", "cx-md");
    fragment.append(root);
    const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
    let index = 0;
    while (index < lines.length) {
      const start = lines[index];
      if (!start.trim()) { index++; continue; }
      starts?.push(index);
      const open = fence.exec(start);
      if (open) {
        const marker = open[1];
        const close = new RegExp("^ {0,3}" + marker[0] + "{" + marker.length + ",}\\s*$");
        const body = [];
        index++;
        while (index < lines.length && !close.test(lines[index])) body.push(lines[index++]);
        if (index < lines.length) index++;
        root.append(codeBlock(open[2].trim().split(/\s/, 1)[0], body));
        continue;
      }
      const mathBlock = displayFormula(lines,index);
      if (mathBlock) {
        root.append(mathBlock.node);
        index = mathBlock.end;
        continue;
      }
      const image = blockImage(start,references);
      if (image) { root.append(image); index++; continue; }
      if (rule.test(start)) {
        root.append(element("hr"));
        index++;
        continue;
      }
      const title = heading.exec(start);
      if (title) {
        const h = element("h" + Math.min(6, title[1].length + 1));
        inline(h, title[2], references);
        root.append(h);
        index++;
        continue;
      }
      if (quote.test(start)) {
        const content = [];
        while (index < lines.length && quote.test(lines[index])) content.push(lines[index++].replace(quote, ""));
        const block = element("blockquote");
        inline(block, content.join("\n"), references);
        root.append(block);
        continue;
      }
      const first = list.exec(start);
      if (first) {
        const block = listBlock(lines,index,first,references);
        root.append(block.node);
        index = block.end;
        continue;
      }
      if (tableHeader(lines, index)) {
        const scroll = element("div", "cx-md-table");
        scroll.tabIndex = 0;
        scroll.setAttribute("role", "region");
        scroll.setAttribute("aria-label", t("表格，可横向滚动", "Table, scrolls horizontally"));
        const table = element("table");
        const head = element("thead");
        const body = element("tbody");
        const headers = cells(start);
        const alignment = cells(lines[index + 1]).map(cell => cell.endsWith(":") ? (cell.startsWith(":") ? "center" : "end") : "start");
        head.append(tableRow(headers, "th", references, alignment));
        index += 2;
        while (index < lines.length && lines[index].includes("|")) {
          const row = cells(lines[index++]);
          body.append(tableRow(headers.map((_, col) => row[col] || ""), "td", references, alignment));
        }
        table.append(head, body);
        scroll.append(table);
        root.append(scroll);
        continue;
      }
      const content = [lines[index++]];
      while (index < lines.length) {
        const next = lines[index];
        if (!next.trim() || fence.test(next) || heading.test(next) || list.test(next) ||
            rule.test(next) || quote.test(next) || mathStart.test(next) || tableHeader(lines, index) ||
            (references?.image && imageBlock.test(next.trim()))) break;
        content.push(lines[index++]);
      }
      const p = element("p");
      inline(p, content.join("\n"), references);
      root.append(p);
    }
    return fragment;
  }

  // A partial delimiter can turn the preceding paragraph into a table or
  // extend a list. Reparse the open tail, retaining completed DOM blocks.
  // File actions, citations and image loading wait for the final turn.
  const streams = new WeakMap();
  function renderStream(content, text) {
    const previous = streams.get(content);
    const resume = previous && previous.root.parentNode === content && text.startsWith(previous.text);
    if (resume && previous.text === text) return;
    if (!text) { content.replaceChildren(); streams.delete(content); return; }
    const offset = resume ? previous.offset : 0;
    const tail = text.slice(offset);
    const starts = [];
    const fragment = render(tail, undefined, starts);
    let root = fragment.firstChild;
    const keep = resume ? previous.keep : 0;
    if (resume) {
      const next = root;
      root = previous.root;
      let index = keep;
      while (next.firstChild && root.children[index]?.isEqualNode(next.firstChild)) {
        next.firstChild.remove();
        index++;
      }
      while (root.childElementCount > index) root.lastChild.remove();
      while (next.firstChild) root.append(next.firstChild);
    } else content.replaceChildren(fragment);
    let stable = Math.max(0, starts.length - 2);
    // An unclosed display formula can absorb multiple apparent blocks.
    const lines = tail.split(/\r\n?|\n/);
    for (let i = stable - 1; i >= 0; i--) {
      if (mathStart.test(lines[starts[i]])) { stable = i; break; }
      if (!lines[starts[i] - 1]?.trim()) break;
    }
    let end = 0;
    if (stable) {
      const newline = /\r\n?|\n/g;
      for (let i = 0; i < starts[stable]; i++) newline.exec(tail);
      end = newline.lastIndex;
    }
    streams.set(content, {text, root, keep:keep + stable, offset:offset + end});
  }

  window.CognixMarkdown = Object.freeze({ render, renderStream, endStream:content=>streams.delete(content) });
})();

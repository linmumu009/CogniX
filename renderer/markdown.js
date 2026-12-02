// Render provider output as text nodes. Chat content never becomes HTML or an active URL.
(() => {
  "use strict";

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // Restrict inline expressions to a single line and keep delimiters literal
  // when they do not form a complete expression (common while streaming).
  const inlinePattern = /\\([\\`*_~[\]()#>])|`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|\[([^\[\]\n]{1,256})\]\(([^()\s]{1,2048})\)/g;

  function inline(target, text) {
    let position = 0;
    for (const match of text.matchAll(inlinePattern)) {
      target.append(text.slice(position, match.index));
      const [, escaped, code, bold, boldAlt, strike, italic, label, url] = match;
      if (escaped !== undefined) target.append(escaped);
      else if (code !== undefined) target.append(element("code", "cx-md-inline", code));
      else if (bold !== undefined || boldAlt !== undefined) target.append(element("strong", "", bold ?? boldAlt));
      else if (strike !== undefined) target.append(element("del", "", strike));
      else if (italic !== undefined) target.append(element("em", "", italic));
      else if (url === label) target.append(element("span", "cx-md-url", url));
      else {
        target.append(label, " (", element("span", "cx-md-url", url), ")");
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
    const copy = element("button", "cx-md-copy", "复制代码");
    copy.type = "button";
    copy.setAttribute("aria-live", "polite");
    let reset;
    copy.addEventListener("click", async () => {
      const copied = await copyCode(code);
      copy.textContent = copied ? "已复制" : "请按复制快捷键";
      clearTimeout(reset);
      reset = setTimeout(() => { copy.textContent = "复制代码"; }, 2200);
    });
    toolbar.append(element("span", "", language || "代码"), copy);
    frame.append(toolbar, pre);
    return frame;
  }

  const fence = /^ {0,3}(`{3,}|~{3,})\s*(.*)$/;
  const heading = /^ {0,3}(#{1,6})\s+(.+)$/;
  const list = /^\s*([-+*]|\d{1,9}[.)])\s+(.+)$/;
  const quote = /^ {0,3}>\s?/;
  const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;

  function cells(line) {
    return line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
  }

  function tableHeader(lines, index) {
    if (!lines[index]?.includes("|") || !lines[index + 1]?.includes("|")) return false;
    const separator = cells(lines[index + 1]);
    return separator.length === cells(lines[index]).length && separator.every(cell => /^:?-{3,}:?$/.test(cell));
  }

  function tableRow(values, cellTag) {
    const row = element("tr");
    for (const value of values) {
      const cell = element(cellTag);
      if (cellTag === "th") cell.scope = "col";
      inline(cell, value);
      row.append(cell);
    }
    return row;
  }

  function render(text) {
    const fragment = document.createDocumentFragment();
    const root = element("div", "cx-md");
    fragment.append(root);
    const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
    let index = 0;
    while (index < lines.length) {
      const start = lines[index];
      if (!start.trim()) { index++; continue; }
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
      if (rule.test(start)) {
        root.append(element("hr"));
        index++;
        continue;
      }
      const title = heading.exec(start);
      if (title) {
        const h = element("h" + Math.min(6, title[1].length + 1));
        inline(h, title[2]);
        root.append(h);
        index++;
        continue;
      }
      if (quote.test(start)) {
        const content = [];
        while (index < lines.length && quote.test(lines[index])) content.push(lines[index++].replace(quote, ""));
        const block = element("blockquote");
        inline(block, content.join("\n"));
        root.append(block);
        continue;
      }
      const first = list.exec(start);
      if (first) {
        const ordered = /^\d/.test(first[1]);
        const group = element(ordered ? "ol" : "ul");
        if (ordered) group.start = parseInt(first[1], 10);
        while (index < lines.length) {
          const item = list.exec(lines[index]);
          if (!item || ordered !== /^\d/.test(item[1])) break;
          const li = element("li");
          inline(li, item[2]);
          group.append(li);
          index++;
        }
        root.append(group);
        continue;
      }
      if (tableHeader(lines, index)) {
        const scroll = element("div", "cx-md-table");
        scroll.tabIndex = 0;
        const table = element("table");
        const head = element("thead");
        const body = element("tbody");
        const headers = cells(start);
        head.append(tableRow(headers, "th"));
        index += 2;
        while (index < lines.length && lines[index].includes("|")) {
          const row = cells(lines[index++]);
          body.append(tableRow(headers.map((_, col) => row[col] || ""), "td"));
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
            rule.test(next) || quote.test(next) || tableHeader(lines, index)) break;
        content.push(lines[index++]);
      }
      const p = element("p");
      inline(p, content.join("\n"));
      root.append(p);
    }
    return fragment;
  }

  window.CognixMarkdown = Object.freeze({ render });
})();

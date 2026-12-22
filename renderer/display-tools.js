'use strict';

// Presentation-only options. Never rewrite saved messages, queued text, or
// pasted content. Only the user's next typed character can trigger punctuation.
const CognixDisplayTools = (() => {
  const sensitive = /(?:\b(?:sk-|pk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_-]{8,}|\bBearer\s+[\w./+=-]{6,}|(?:api[_ -]?key|pass(?:word|wd)|secret|token|密码|密钥)\s*["']?\s*[:=：]\s*["']?[^"'\s,，;；]{3,}|[\w.+-]{1,96}@[\w.-]{1,255}\.[a-z]{2,}|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?<!\d)(?:\+?86[ -]?)?1[3-9]\d{9}(?!\d)|\+\d{1,3}[ -]?(?:\(\d{2,4}\)|\d{2,4})[ -]?\d{3}[ -]?\d{4}\b)/gi;
  function privateRanges(text) {
    return Array.from(text.matchAll(sensitive),match=>[match.index,match.index+match[0].length]);
  }
  function punctuation(text,end) {
    const before=text.slice(0,end);
    const line=before.slice(before.lastIndexOf('\n')+1);
    if (!line || /^\s*(?:\/|[>$#]|[a-z]+(?:\.\w|[:/\\])|(?:git|npm|curl|node|python|cargo|ssh|cd|echo|sudo)\s)/i.test(line) ||
        /(?:https?:\/\/|\x60|[\\/]|--\w)/i.test(line) ||
        (before.split('\x60\x60\x60').length%2===0)) return;
    const zh=/[\u3400-\u9fff]/.test(line);
    if (line.endsWith('...')) return [3,zh?'……':'…'];
    if (line.endsWith(' -- ')) return [4,' — '];
    if (line.endsWith(' -> ')) return [4,' → '];
    if (line.endsWith(' <- ')) return [4,' ← '];
    if (line.endsWith(' != ')) return [4,' ≠ '];
    if (line.endsWith(' <= ')) return [4,' ≤ '];
    if (line.endsWith(' >= ')) return [4,' ≥ '];
    if (zh && line.endsWith('"')) return [1,line.lastIndexOf('“')>line.lastIndexOf('”')?'”':'“'];
    if (zh && line.endsWith("'") && !/[a-z]'/i.test(line)) return [1,line.lastIndexOf('‘')>line.lastIndexOf('’')?'’':'‘'];
  }
  function install() {
    const root=document.documentElement;
    const inputs=['prompt','temporaryPrompt'].map(id=>document.getElementById(id)).filter(Boolean);
    for (const el of inputs) el.addEventListener('input',event=>{
      if (root.dataset.smartPunctuation!=='true' || event.isComposing || event.inputType!=='insertText' ||
          event.data?.length!==1 || !/[."' ]/.test(event.data) || el.selectionStart!==el.selectionEnd) return;
      const end=el.selectionStart, replacement=punctuation(el.value,end);
      if (replacement) el.setRangeText(replacement[1],end-replacement[0],end,'end');
    },true);

    // CSS Highlights keep the DOM intact for selection, search, Markdown and
    // streaming. Incremental scans touch only the changed text nodes.
    const ranges = new Map(), titles = new Map();
    function maskInput(el) {
      if (el.matches('textarea,input[type=text],input:not([type])')) {
        el.toggleAttribute('data-cx-masked',masks!=null && privateRanges(el.value).length>0);
      }
    }
    function maskTitle(el) {
      const title=el.getAttribute('title');
      if (title && privateRanges(title).length) {
        titles.set(el,title);
        el.removeAttribute('title');
      }
    }
    let masks;
    function scan(node) {
      if (node.nodeType===Node.TEXT_NODE) {
        for (const range of ranges.get(node) || []) masks.delete(range);
        ranges.delete(node);
        if (!node.isConnected || !node.parentElement || node.parentElement.closest('script,style,textarea,option')) return;
        for (const [start,end] of privateRanges(node.data)) {
          const range=document.createRange();
          range.setStart(node,start);range.setEnd(node,end);
          masks.add(range);
          if (!ranges.has(node)) ranges.set(node,[]);
          ranges.get(node).push(range);
        }
      } else if (node.nodeType===Node.ELEMENT_NODE) {
        if (node.isConnected) {
          if (node.hasAttribute('title')) maskTitle(node);
          maskInput(node);
          node.querySelectorAll('[title]').forEach(maskTitle);
          node.querySelectorAll('textarea,input').forEach(maskInput);
        } else {
          for (const [el,title] of titles) if (node.contains(el)) {
            if (!el.hasAttribute('title')) el.setAttribute('title',title);
            titles.delete(el);
          }
        }
        const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) scan(walker.currentNode);
      }
    }
    const changes=new MutationObserver(entries=>{
      const nodes=new Set();
      for (const entry of entries) {
        if (entry.type==='attributes') {
          if (entry.target.hasAttribute('title')) {
            titles.delete(entry.target);
            maskTitle(entry.target);
          }
          continue;
        }
        if (entry.type==='characterData') nodes.add(entry.target);
        for (const child of entry.addedNodes) nodes.add(child);
        for (const child of entry.removedNodes) nodes.add(child);
      }
      for (const node of nodes) scan(node);
      // Changing chats and recalling a prompt set textarea.value without an input event.
      inputs.forEach(maskInput);
    });
    document.addEventListener('input',event=>{
      if (masks && event.target instanceof Element) maskInput(event.target);
    },true);
    function sync() {
      for (const el of inputs) el.spellcheck=root.dataset.spellCheck==='true';
      if (!globalThis.CSS?.highlights || !globalThis.Highlight) return;
      if (root.dataset.streamerMode==='true') {
        if (masks) return;
        masks=new Highlight();
        masks.priority=100;
        CSS.highlights.set('cx-private',masks);
        scan(document.body);
        changes.observe(document.body,{childList:true,subtree:true,characterData:true,attributeFilter:['title']});
      } else if (masks) {
        changes.disconnect();ranges.clear();CSS.highlights.delete('cx-private');masks=null;
        for (const [el,title] of titles) if (!el.hasAttribute('title')) el.setAttribute('title',title);
        titles.clear();
        document.querySelectorAll('[data-cx-masked]').forEach(el=>el.removeAttribute('data-cx-masked'));
      }
    }
    new MutationObserver(sync).observe(root,{attributes:true,attributeFilter:['data-streamer-mode','data-spell-check']});
    sync();
  }
  if (typeof document!=='undefined') install();
  return {punctuation,privateRanges};
})();
if (typeof module!=='undefined') module.exports=CognixDisplayTools;

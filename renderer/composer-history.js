'use strict';

// Let the native caret move up through hard breaks and soft wraps first.
// A one-row textarea measures Chromium's wrapping even in a resized composer.
function onFirstPromptLine(input) {
  const end = input.selectionStart;
  if (!end) return true;
  const prefix = input.value.slice(0,end);
  if (prefix.includes('\n')) return false;
  const style = getComputedStyle(input);
  const probe = document.createElement('textarea');
  probe.rows = 1;
  probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;overflow:hidden;padding:0;border:0;min-height:0;field-sizing:fixed;box-sizing:content-box';
  for (const key of ['font','lineHeight','letterSpacing','wordSpacing','whiteSpace','overflowWrap','wordBreak','tabSize'])
    probe.style[key] = style[key];
  probe.style.width = (input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) + 'px';
  probe.value = prefix;
  input.parentElement.append(probe);
  const first = probe.scrollHeight <= probe.clientHeight + 1;
  probe.remove();
  return first;
}

function createPromptHistory(input) {
  let cursor;
  const reset = () => {cursor = undefined;};
  function preview(chat) {
    if (!cursor) return;
    if (!chat || chat.sealed || cursor.owner !== (chat.id ?? chat) || cursor.head !== chat.headId ||
        cursor.start !== chat.contextStart || cursor.draft !== chat.draft || input.value !== cursor.text) {
      reset();
      return;
    }
    return cursor.text;
  }

  function key(event,chat,messages) {
    const {key} = event;
    if (!chat || chat.sealed || input.disabled || input.readOnly || event.defaultPrevented ||
        event.isComposing || event.keyCode === 229 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
        !['ArrowUp','ArrowDown','Escape'].includes(key) || input.selectionStart !== input.selectionEnd) return false;
    const browsing = preview(chat) !== undefined;
    if (!browsing && key !== 'ArrowUp') return false;
    // Repeated arrows step over whole prompts, including multiline ones.
    // Moving the caret inside a recalled prompt restores normal line navigation.
    if (key !== 'Escape' && (!browsing || input.selectionStart !== input.value.length)) {
      if (key === 'ArrowDown' || !onFirstPromptLine(input)) return false;
    }
    if (!browsing) {
      const entries = messages().filter(m => m.role === 'user' && typeof m.text === 'string' && m.text.trim() &&
        !(m.text === '请阅读所附文件。' && (m.attachments?.length || m.files?.length))).map(m => m.text);
      if (!entries.length) return false;
      cursor = {owner:chat.id ?? chat,head:chat.headId,start:chat.contextStart,draft:chat.draft,
        original:input.value,caret:input.selectionStart,scroll:input.scrollTop,entries,index:entries.length};
    }
    event.preventDefault();
    const {entries} = cursor;
    cursor.index = key === 'Escape' ? entries.length : Math.max(0,cursor.index + (key === 'ArrowUp' ? -1 : 1));
    if (cursor.index === entries.length) {
      input.value = cursor.original;
      input.setSelectionRange(cursor.caret,cursor.caret);
      input.scrollTop = cursor.scroll;
      reset();
    } else {
      input.value = entries[cursor.index];
      cursor.text = input.value;
      input.setSelectionRange(input.value.length,input.value.length);
      input.scrollTop = input.scrollHeight;
    }
    return true;
  }
  return {key,preview,reset};
}
if (typeof module !== 'undefined') module.exports = {createPromptHistory};

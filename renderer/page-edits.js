'use strict';

(() => {
  const maxNotes = 100, maxQuote = 2000, maxComment = 1200, historyLimit = 30;

  // An explicit textarea edit disambiguates repeated words. For other changes,
  // only move notes in a prefix or suffix that must have survived the edit.
  function reanchor(notes, before, after, range) {
    if (!notes.length || before === after) return notes;
    const delta = after.length - before.length;
    let left = range?.start, right = range?.end;
    if (!Number.isInteger(left) || !Number.isInteger(right) || left < 0 || right < left ||
        right > before.length || right + delta < left ||
        before.slice(0, left) !== after.slice(0, left) || before.slice(right) !== after.slice(right + delta)) {
      const length = Math.min(before.length, after.length);
      let prefix = 0, suffix = 0;
      while (prefix < length && before[prefix] === after[prefix]) prefix++;
      while (suffix < length && before[before.length - suffix - 1] === after[after.length - suffix - 1]) suffix++;
      left = Math.min(prefix, length - suffix);
      right = before.length - Math.min(suffix, length - prefix);
    }
    return notes.map(note => {
      if (note.start === null || note.start + note.quote.length <= left) return note;
      return {...note, start:note.start >= right ? note.start + delta : null};
    });
  }

  const edits = {reanchor, maxNotes, maxQuote, maxComment, historyLimit};
  if (typeof module !== 'undefined' && module.exports) module.exports = edits;
  else window.CognixPageEdits = edits;
})();

'use strict';

// Keep only the possible prefix at the end of a chunk. The next delta can
// complete a credential even when the provider split it across messages.
function createTurnPrivacy(relay,initialSecret) {
  const secrets = new Set();
  let tail = '', previewTail = '';
  const remember = value => { if (typeof value === 'string' && value) secrets.add(value); };
  remember(initialSecret);
  function filter(value,stream = false) {
    let clean = value;
    for (const secret of secrets) clean = clean.replaceAll(secret,'[已隐藏]');
    let overlap = 0;
    for (const secret of secrets) {
      let index = clean.lastIndexOf(secret[0]);
      const start = Math.max(0,clean.length-secret.length+1);
      while (index >= start) {
        if (secret.startsWith(clean.slice(index))) overlap = Math.max(overlap,clean.length-index);
        if (index === 0) break;
        index = clean.lastIndexOf(secret[0],index-1);
      }
    }
    if (!overlap) return clean;
    if (stream) {
      tail = clean.slice(-overlap);
      return clean.slice(0,-overlap);
    }
    // A short, incomplete prefix in a standalone label is ordinary text.
    return overlap >= 4 ? clean.slice(0,-overlap)+'[已隐藏]' : clean;
  }
  function display(object) {
    for (const [key,value] of Object.entries(object)) {
      if (typeof value === 'string' && ['message','text','detail','title','header','question','label','description','previousNote','placeholder'].includes(key)) {
        object[key] = filter(value).replace(/\bsk-[a-zA-Z0-9_-]{16,}/g,'[已隐藏]')
          .replace(/((?:[a-z0-9_]*(?:api[_-]?key|auth[_-]?token|access[_-]?token|password|private[_-]?key)|authorization)["']?\s*(?:[:=]\s*|\s{2,})["']?(?:Bearer\s+)?)[^\s"',;]{8,}/gi,'$1[已隐藏]');
      } else if (value && typeof value === 'object') display(value);
    }
  }
  function emit(event) {
    if (!secrets.size) {
      if (event.type==='step' || event.type==='request' || event.type==='error' || event.type==='status') display(event);
      return relay(event);
    }
    if (event.type === 'previewDelta') {
      // Preview and committed text are independent streams. Never flush a
      // possible secret prefix from a discarded attempt into the transcript.
      const saved = tail;
      tail = '';
      const text = filter((event.reset ? '' : previewTail)+event.text,true);
      previewTail = tail;
      tail = saved;
      if (text || event.reset) relay({...event,text});
      return;
    }
    if (event.type === 'delta') {
      const combined = tail+event.text; tail = '';
      const text = filter(combined,true);
      if (text) relay({...event,text});
      return;
    }
    if (tail && (['done','cancelled','error'].includes(event.type) || event.type === 'nativeDelivery' && event.mode === 'follow_up')) {
      const last = tail; tail = '';relay({type:'delta',text:filter(last)});
    }
    if (event.type === 'fileChange') {
      if (contains(event.path) || (event.moveTo && contains(event.moveTo))) return;
      if (event.patch && contains(event.patch)) delete event.patch;
    }
    if (event.type === 'research') {
      const unsafeUrl = url => {
        if (contains(url)) return true;
        try {return contains(decodeURIComponent(url));} catch {return true;}
      };
      if (event.url && unsafeUrl(event.url)) delete event.url;
      if (event.pattern) event.pattern = filter(event.pattern);
      event.queries = event.queries.map(q => filter(q));
      if (event.sources) event.sources = event.sources.filter(url => !unsafeUrl(url));
      if (event.server) event.server = filter(event.server);
    }
    display(event);relay(event);
  }
  function contains(value) {return [...secrets].some(secret => value.includes(secret));}
  return {remember,emit,contains};
}

module.exports = {createTurnPrivacy};

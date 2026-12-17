'use strict';

// Keep unaccepted text out of the textarea value, chat snapshots and drafts.
function createComposerPrediction({prompt,accept,predict,eligible,placeholder,label}) {
  let current;
  function clear() {
    const old = current;
    if (!old) return;
    current = undefined;
    if (old.text) {
      prompt.placeholder = placeholder();
      prompt.removeAttribute('data-prediction');
      accept.hidden = true;
    } else void predict(old.runId,old.replyId,false).catch(()=>{});
  }
  function sync() {
    if (current && (prompt.value || !eligible(current))) clear();
  }
  async function offer(source) {
    if (prompt.value || !eligible(source)) {
      await predict(source.runId,source.replyId,false).catch(()=>{});
      return;
    }
    clear();
    current = source;
    const text = await predict(source.runId,source.replyId,true).catch(()=>null);
    if (current !== source) return;
    if (!text || prompt.value || !eligible(source)) {
      current = undefined;
      return;
    }
    source.text = text;
    prompt.placeholder = text;
    prompt.setAttribute('data-prediction','');
    accept.title = label();
    accept.setAttribute('aria-label',accept.title);
    accept.hidden = false;
  }
  function insert() {
    sync();
    const text = current?.text;
    if (!text) return false;
    clear();
    prompt.value = text;
    prompt.focus({preventScroll:true});
    prompt.setSelectionRange(text.length,text.length);
    prompt.dispatchEvent(new Event('input',{bubbles:true}));
    return true;
  }
  function key(event) {
    if (!current || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
    if (event.key === 'Escape') clear();
    else if (event.key !== 'Tab' || !insert()) return;
    event.preventDefault();
  }
  accept.addEventListener('click',insert);
  prompt.addEventListener('input',clear);
  prompt.addEventListener('compositionstart',clear);
  return {offer,sync,clear,key};
}
if (typeof module !== 'undefined') module.exports = {createComposerPrediction};

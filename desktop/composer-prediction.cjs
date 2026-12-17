'use strict';

const {predictionHarness,predictionEnabled} = require('../build/shared/model-capabilities.js');

function eligibleChat(chat,replyId,request) {
  if (!predictionHarness(request.harness) || request.compact || request.browserTool || request.browserToolRegistered ||
      request.images?.length || !replyId || chat?.headId !== replyId || chat.harness !== request.harness ||
      chat.sideChat || chat.sealed || chat.archived || chat.messages.at(-2)?.queuedFrom ||
      replyId === 'result-'+request.runId) return false;
  return !chat.messages.some(m => m.browserToolRegistered || m.privacyContextReset ||
    m.attachments?.length || m.files?.length || m.timeline?.some(step=>step.questions?.some(q=>q.isSecret)));
}

function candidate(text,privacy) {
  if (typeof text !== 'string' || text.length > 400 || privacy?.contains(text) ||
      /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text)) return null;
  const value = text.trim().replace(/\s+/g,' ');
  if (!value || /<skip>|^(?:skip|none|null|n\/a|无建议|无需建议)[。.!]?$/i.test(value) ||
      /^[\/@<{`]/.test(value) || value.includes('```')) return null;
  return value;
}

// Some CLIs push a suggestion before the renderer has even received 'done'.
// Others require an explicit RPC. A single owner may claim the offer once.
// Pending text stays in memory and is never routed through the chat log.
function createPredictionOffer({start,onCancel,close,privacy,offerMs=5000,sampleMs=15000}) {
  let ended=false, connected=true, deliver, buffered, finish;
  const settled=new Promise(done=>{finish=done;});
  let timer=setTimeout(cancel,offerMs);
  function end(text) {
    if (ended) return;
    ended=true;
    clearTimeout(timer);
    buffered=undefined;
    deliver?.(text);
    finish();
    if (connected) close();
  }
  function cancel() {
    if (ended) return;
    if (connected && deliver && onCancel) {
      try { Promise.resolve(onCancel()).catch(()=>{}); } catch { /* closing a lost transport */ }
    }
    end(null);
  }
  function resolve(text) {
    if (ended || buffered !== undefined) return;
    const value=candidate(text,privacy);
    if (deliver) end(value);
    else buffered=value;
  }
  function sample() {
    if (ended || deliver) return Promise.resolve(null);
    clearTimeout(timer);
    timer=setTimeout(cancel,sampleMs);
    const result=new Promise(done=>{deliver=done;});
    if (buffered !== undefined) end(buffered);
    else if (start) {
      try { Promise.resolve(start({resolve,cancel})).catch(()=>resolve(null)); }
      catch { resolve(null); }
    }
    return result;
  }
  function disconnected() {
    connected=false;
    // A short-lived CLI can exit before Electron asks for its final notification.
    if (!buffered) end(null);
  }
  return {sample,resolve,cancel,disconnected,settled};
}

module.exports={eligibleChat,predictionEnabled,createPredictionOffer};

'use strict';

const {randomUUID} = require('node:crypto');
const dialogMethods = new Set(['confirm','select','input','editor']);
const limited = (value,max) => typeof value === 'string' && value.length <= max;

function stepDialogs({emit,send,interactive,privacy}) {
  const open = new Map();
  const seen = new Set();
  let closed = false;
  function settle(key,outcome='expired') {
    const entry = open.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);open.delete(key);
    emit({type:'requestResolved',requestId:key,outcome});
  }
  function receive(event,unsupported) {
    if (closed) return;
    const {id,method} = event;
    const status = text => emit({type:'status',text:String(text).slice(0,1500)});
    if (method === 'notify') {if (event.message) status('Step 扩展 · '+event.message);return;}
    if (method === 'setStatus' || method === 'setWidget') {
      const value = method === 'setStatus' ? event.statusText : event.widgetLines?.filter?.(v => typeof v === 'string').slice(0,12).join('\n');
      if (typeof value === 'string' && value.trim()) status('Step 扩展 · '+value);
      return;
    }
    if (method === 'setTitle' || method === 'set_editor_text') return;
    if (!limited(id,256) || !id || seen.has(id)) return;
    seen.add(id);
    const skip = () => {
      send({type:'extension_ui_response',id,cancelled:true});
      status(unsupported || 'Step 扩展请求未能在当前任务中确认，已取消。');
    };
    if (unsupported) return skip();
    const title = event.title, confirm = method === 'confirm', editor = method === 'editor', select = method === 'select';
    if (!interactive || !dialogMethods.has(method) || open.size >= 24 ||
        !limited(title,1000) || !title.trim() || (event.message != null && !limited(event.message,6000)) ||
        (event.prefill != null && !limited(event.prefill,32000)) ||
        (event.placeholder != null && !limited(event.placeholder,1000)) ||
        (select && (!Array.isArray(event.options) || !event.options.length || event.options.length > 40 ||
          event.options.some(opt => !limited(opt,500) || !opt.trim()) || event.options.join('').length > 6000))) return skip();
    if ([title,event.message,event.placeholder,event.prefill,...(select ? event.options : [])]
        .some(value => typeof value === 'string' && privacy?.contains(value))) return skip();
    if (event.timeout != null && (!Number.isFinite(event.timeout) || event.timeout <= 0 || event.timeout > 2147483647)) return skip();
    const key = randomUUID();
    const decisions = confirm ? ['allow','deny','cancel'] : ['answer','cancel'];
    const request={type:'request',requestId:key,kind:confirm ? 'approval':'question',title,decisions,
      detail:event.message || '',extensionMethod:method};
    if (!confirm) {
      request.questions=[{id:'value',header:'Step 扩展',question:title,multiline:editor,isOther:!select,
        ...(event.placeholder && {placeholder:event.placeholder}),options:select ? event.options.map(label=>({label,description:''})) : []}];
      if (editor && event.prefill) {
        privacy?.remember(event.prefill);
        request.requiresPrefill=true;request.ephemeralValues={value:event.prefill};
      }
    }
    open.set(key,{id,method,decisions,options:select ? event.options : [],timer:event.timeout ? setTimeout(()=>settle(key),event.timeout) : null});
    emit(request);
  }
  async function respond(action) {
    const key=action.requestId,entry=open.get(key);
    if (!entry || entry.sending) throw new Error('这条 Step 扩展请求已处理或过期。');
    const {decision} = action;
    if (!entry.decisions.includes(decision)) throw new Error('此 Step 扩展请求不接受该操作。');
    let answer;
    if (decision === 'cancel') answer = {cancelled:true};
    else if (entry.method === 'confirm') answer = {confirmed:decision === 'allow'};
    else {
      const value = action.answers?.value;
      if (!limited(value,32000) || (entry.method === 'select' && !entry.options.includes(value)))
        throw new Error('该回答不符合 Step 扩展的输入要求。');
      if (entry.method !== 'select') privacy?.remember(value);
      answer={value};
    }
    entry.sending=true;
    try {await send({type:'extension_ui_response',id:entry.id,...answer},true);}
    catch(error) {settle(key);throw error;}
    settle(key,decision);
  }
  return {receive,respond,get pending() {return open.size;},close(cancelUpstream=false) {
    if (!cancelUpstream) {closed=true;seen.clear();}
    for (const [key,entry] of open) {
      if (cancelUpstream && !entry.sending) send({type:'extension_ui_response',id:entry.id,cancelled:true});
      settle(key);
    }
  }};
}

module.exports = {stepDialogs};

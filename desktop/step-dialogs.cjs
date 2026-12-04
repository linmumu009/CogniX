'use strict';

const {randomUUID} = require('node:crypto');
const dialogMethods = new Set(['confirm','select','input','editor']);
const limited = (value,max) => typeof value === 'string' && value.length <= max;

function stepDialogs({emit,send,interactive,privacy}) {
  const open = new Map();
  function expire(key) {
    const entry = open.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);open.delete(key);
    emit({type:'requestResolved',requestId:key,outcome:'expired'});
  }
  function receive(event) {
    const {id,method} = event;
    const status = text => emit({type:'status',text:String(text).slice(0,1500)});
    if (method === 'notify') {if (event.message) status('Step 扩展 · '+event.message);return;}
    if (method === 'setStatus' || method === 'setWidget') {
      const value = method === 'setStatus' ? event.statusText : event.widgetLines?.filter?.(v => typeof v === 'string').slice(0,12).join('\n');
      if (typeof value === 'string' && value.trim()) status('Step 扩展 · '+value);
      return;
    }
    if (method === 'setTitle' || method === 'set_editor_text') return;
    if (!limited(id,256) || !id) return;
    const skip = () => {
      send({type:'extension_ui_response',id,cancelled:true});
      status('Step 扩展请求未能在当前任务中确认，已取消。');
    };
    const title = event.title, confirm = method === 'confirm', editor = method === 'editor', select = method === 'select';
    if (!interactive || !dialogMethods.has(method) || open.size >= 24 ||
        !limited(title,1000) || !title.trim() || (event.message != null && !limited(event.message,6000)) ||
        (event.prefill != null && !limited(event.prefill,32000)) ||
        (event.placeholder != null && !limited(event.placeholder,1000)) ||
        (select && (!Array.isArray(event.options) || !event.options.length || event.options.length > 40 ||
          event.options.some(opt => !limited(opt,500) || !opt.trim()) || event.options.join('').length > 6000))) return skip();
    if ([title,event.message,event.placeholder,event.prefill,...(select ? event.options : [])]
        .some(value => typeof value === 'string' && privacy?.contains(value))) return skip();
    if ([...open.values()].some(entry => entry.id === id)) return;
    if (event.timeout != null && (!Number.isFinite(event.timeout) || event.timeout <= 0 || event.timeout > 2147483647)) return skip();
    const key = randomUUID();
    const request={type:'request',requestId:key,kind:confirm ? 'approval':'question',title,
      detail:event.message || '',extensionMethod:method,cancellable:true};
    if (!confirm) {
      request.questions=[{id:'value',header:'Step 扩展',question:title,multiline:editor,isOther:!select,
        ...(event.placeholder && {placeholder:event.placeholder}),options:select ? event.options.map(label=>({label,description:''})) : []}];
      if (editor && event.prefill) {
        privacy?.remember(event.prefill);
        request.requiresPrefill=true;request.ephemeralValues={value:event.prefill};
      }
    }
    open.set(key,{id,method,options:select ? event.options : [],timer:event.timeout ? setTimeout(()=>expire(key),event.timeout) : null});
    emit(request);
  }
  async function respond(action) {
    const key=action.requestId,entry=open.get(key);
    if (!entry || entry.sending) throw new Error('这条 Step 扩展请求已处理或过期。');
    const {decision} = action;
    let answer;
    if (decision === 'cancel') answer = {cancelled:true};
    else if (entry.method === 'confirm' && ['allow','deny'].includes(decision)) answer = {confirmed:decision === 'allow'};
    else if (entry.method !== 'confirm' && decision === 'answer') {
      const value = action.answers?.value;
      if (!limited(value,32000) || (entry.method === 'select' && !entry.options.includes(value)))
        throw new Error('该回答不符合 Step 扩展的输入要求。');
      if (entry.method !== 'select') privacy?.remember(value);
      answer={value};
    } else throw new Error('此 Step 扩展请求不接受该操作。');
    entry.sending=true;
    try {await send({type:'extension_ui_response',id:entry.id,...answer},true);}
    catch(error) {entry.sending=false;throw error;}
    if (open.delete(key)) {
      clearTimeout(entry.timer);
      emit({type:'requestResolved',requestId:key,outcome:decision});
    }
  }
  return {receive,respond,get pending() {return open.size;},close(cancelUpstream=false) {
    for (const [key,entry] of open) {
      if (cancelUpstream && entry.sending) continue;
      if (cancelUpstream) send({type:'extension_ui_response',id:entry.id,cancelled:true});
      expire(key);
    }
  }};
}

module.exports = {stepDialogs};

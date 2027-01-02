'use strict';

// One local planning pass for CLI handoffs and explicit thread references.
// Only the projected strings in plan.exchanges may enter the prompt.
const CognixHandoff = (() => {
  const {resultPaths} = typeof require === 'function' ? require('./turn-file-evidence.js') : CognixTurnFileEvidence;
  const choices = {
    handoffMode:['smart','recent','summary','off'],
    handoffPercent:['20','10','30','40','50'],
    handoffLimit:['65536','4096','8192','16384','32768'],
    handoffRecent:['4','2','6','8','12','20'],
    referenceMode:['smart','recent','full','selected','summary'],
  };
  const flags = {handoffSummary:true,handoffTools:true,handoffSnapshots:true,handoffFiles:false};
  function settings(input = {}) {
    const result = {...flags};
    for (const key of Object.keys(flags)) if (typeof input[key] === 'boolean') result[key] = input[key];
    for (const [key,values] of Object.entries(choices)) result[key] = values.includes(input[key]) ? input[key] : values[0];
    return result;
  }

  // Approximation only. CJK and emoji generally need more tokens than Latin
  // text. Count the serialized JSON, including escape characters and labels.
  function estimate(text) {
    let units = 0;
    for (const c of text) units += c < '\x80' ? 1 : c.length === 2 ? 6 : 4;
    return Math.ceil(units / 3);
  }
  function budget(model = {}, prefs = {}, prompt = '') {
    const p = settings(prefs);
    const positive = n => Number.isSafeInteger(n) && n > 0 ? n : Infinity;
    const window = positive(model.contextWindow);
    const input = Math.min(window,positive(model.maxInputTokens));
    const target = Number.isFinite(input) ? Math.floor(input * Number(p.handoffPercent) / 100) : 16384;
    const reserve = Number.isFinite(window) ? Math.min(positive(model.maxOutputTokens),Math.ceil(window / 4)) : 0;
    const room = Math.min(input,window - reserve) - estimate(prompt) - 256;
    return Math.max(0,Math.min(Number(p.handoffLimit),target,room));
  }
  function completed(path) {
    const turns = [];
    for (let i=1;i<path.length;i++) {
      const q = path[i-1], a = path[i];
      if (q.role === 'user' && a.role === 'assistant' && a.status === 'done' && a.text?.trim())
        turns.push({q,a});
    }
    return turns;
  }
  const redact = text => text
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi,'[redacted]')
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{10,}|AIza[\w-]{20,}|Bearer\s+\S+)/gi,'[redacted]')
    .replace(/((?:api[_-]?key|password|token|secret|密码|密钥)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,'$1[redacted]');
  function evidence(reply) {
    const tools = (reply.timeline || []).filter(item => item.kind === 'tool');
    const failures = tools.filter(item => ['error','cancelled'].includes(item.status)).length;
    const done = tools.filter(item => item.status === 'done').length;
    const files = [...new Set(resultPaths(reply)
      .filter(name=>typeof name === 'string' && name.length <= 240 && !/(^[/\\]|^[a-z]:|[\x00-\x1f]|(^|[/\\])\.\.([/\\]|$)|(^|[/\\])\.env\b)/i.test(name))
      .map(redact))].slice(0,12);
    if (!tools.length && reply.toolSummary) {
      const {tools:count,done,failures} = reply.toolSummary;
      if ([count,done,failures].every(Number.isSafeInteger)) return {tools:count,done,failures,files};
    }
    return {tools:tools.length,done,failures,files};
  }
  function project(turn,includeTools,logs) {
    const {q,a} = turn;
    const row = {user:redact(q.text),assistant:redact(a.text)};
    if (includeTools) {
      const info = evidence(a);
      if (info.tools || info.files.length) row.results = info;
    }
    if (logs?.has(a.id)) {
      const lines = (a.timeline || []).filter(s=>s.kind==='tool' && !s.questions?.length && !s.isSecret)
        .map(s=>redact([s.title,s.detail].filter(Boolean).join('\n'))).filter(Boolean);
      if (lines.length) row.toolRecords = lines;
    }
    return row;
  }
  function clip(text,n) {
    if (text.length <= n) return text;
    const head = text.slice(0,Math.ceil(n * 0.65)).replace(/[\ud800-\udbff]$/,'');
    return head+' … '+text.slice(-Math.floor(n * 0.35)).replace(/^[\udc00-\udfff]/,'');
  }
  // Local extractive notes. Preserve attributed text rather than inventing
  // decisions, and never inspect tool payloads, attachments or hidden reasoning.
  function digest(rows,width) {
    const first = rows[0], last = rows.at(-1);
    const notes = new Map();
    const add = (label,value) => {if (value) notes.set(label,clip(value.trim(),width));};
    add('初始任务',first.user);
    const paths = new Set();
    for (const row of rows) {
      for (const line of row.user.split(/[\n。！？]/))
        if (/必须|不得|不要|只允许|仅限|约束|限制|\b(?:must|never|only|avoid)\b/i.test(line)) add('用户约束',line);
      for (const line of row.assistant.split(/[\n。！？]/)) {
        if (/决定|采用|选定|已确认|decided|agreed/i.test(line)) add('方案',line);
        if (/已完成|已修复|通过|验证|completed|passed|verified/i.test(line)) add('进度',line);
        if (/未完成|待办|下一步|阻塞|失败|todo|next step|blocked|failed/i.test(line)) add('待处理',line);
      }
      for (const path of row.results?.files || []) paths.add(path);
    }
    if (paths.size) add('相关文件',[...paths].slice(-6).join(', '));
    if (first !== last) add('最近要求',last.user);
    add('最近回复',last.assistant);
    return {summary:true,user:'本地摘录 · '+rows.length+' 轮',assistant:[...notes].map(([key,value])=>key+' · '+value).join('\n')};
  }

  function plan(turns,{prefs = {},model,prompt,mode,recent,selected,logs,limit} = {}) {
    const p = settings(prefs);
    mode ??= p.handoffMode;
    const cap = limit ?? budget(model,p,prompt);
    const chosen = mode === 'off' ? [] : mode === 'selected' ? turns.filter(t=>selected?.has(t.a.id)) :
      mode === 'recent' ? turns.slice(-Math.max(1,Math.floor(recent || Number(p.handoffRecent)))) : turns;
    const rows = chosen.map(turn=>project(turn,p.handoffTools,logs));
    const cost = item => estimate(JSON.stringify(item)+',');
    const exchanges = [];
    let used = 0, summarized = 0, shortened = false;
    const allowSummary = mode === 'summary' || mode === 'smart' && p.handoffSummary;
    // Reserve space for a digest only when we actually need one.
    const sizes = rows.map(cost);
    const overflow = sizes.reduce((a,b)=>a+b,0)+1 > cap;
    const reserve = allowSummary && overflow ? Math.min(1800,Math.floor(cap * 0.2)) : 0;
    if (mode !== 'summary') {
      for (let i=rows.length-1;i>=0;i--) {
        if (used + sizes[i] + 1 > cap - (exchanges.length ? reserve : 0)) break;
        exchanges.push(rows[i]);used += sizes[i];
      }
      exchanges.reverse();
    }
    if (!exchanges.length && rows.length && mode !== 'summary' && mode !== 'selected' && mode !== 'full') {
      const {user,assistant} = rows.at(-1);
      // Keep the user's whole request whenever it fits. Shorten the answer first.
      for (const keep of [true,false]) {
        let lo=8, hi=Math.max(user.length,assistant.length), best;
        while (lo<=hi) {
          const n=Math.floor((lo+hi)/2);
          const item={user:keep ? user : clip(user,n),assistant:clip(assistant,n),shortened:true};
          if (cost(item)+1<=cap-(rows.length>1 ? reserve : 0)) {best=item;lo=n+1;} else hi=n-1;
        }
        if (best) {exchanges.push(best);used=cost(best);shortened=true;break;}
      }
    }
    const direct = exchanges.length;
    if (allowSummary && rows.length>direct && cap-used>50) {
      const older = rows.slice(0,rows.length-direct);
      for (const width of [400,200,96,48,20]) {
        const item=digest(older,width);
        if (used+cost(item)+1<=cap) {exchanges.unshift(item);summarized=older.length;break;}
      }
    }
    const included = chosen.slice(chosen.length-direct);
    return {exchanges,mode,cap,tokens:exchanges.length ? estimate(JSON.stringify(exchanges)) : 0,
      total:turns.length,direct,summarized,omitted:turns.length-direct-summarized,shortened,
      incomplete:shortened || rows.length>direct+summarized,
      ids:included.map(turn=>turn.a.id),tools:exchanges.reduce((sum,row)=>sum+(row.results?.tools || 0),0),
      files:[...new Set(exchanges.flatMap(row=>row.results?.files || []))]};
  }
  return {choices,flags,settings,estimate,budget,completed,evidence,plan,redact};
})();
if (typeof module !== 'undefined') module.exports = CognixHandoff;

'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const db = JSON.parse($('study').textContent);
  const names = { independent:'独立 Agent', codex:'Codex', deepseek:'DeepSeek Harness', zcode:'ZCode', plain:'纯模型对照' };
  const types = {patch:'提出修改',read:'读取',recovery:'写入恢复',other:'其他指令',no_action:'无有效指令'};
  const causes = {
    pass:'合格', hidden:'隐藏未过', length:'输出截断', timeout:'超时', time:'超时', client:'回执异常',
    call_cap:'请求用尽', tool_cap:'操作用尽', text:'仅有文本', stop:'提前停止', format:'格式错误',
    missing_action:'动作未执行', missing_tool:'缺少工具', missing_ticket:'缺少题面',
    missing_receipt:'缺少回执', tool_mismatch:'指令不符', not_submitted:'未交付',
    transport:'传输异常', bridge:'连接异常', parallel:'多项指令', incomplete:'未生成完'
  };
  const operations = {read:'读取',apply:'修改并验收',edit:'修改并快检',verify:'完整验证',retry:'重交原改动',status:'核对写入',none:'模型未给出可用操作'};
  const states = {read:'已读取源码',submitted:'公开通过',absent:'确认未写入',written:'确认已写入',
    unknown:'写入结果未知',failed:'公开检查失败',needs_full_verification:'等待完整验证',rejected:'操作被拒'};
  const label = reason => causes[reason] || reason || '未完成';
  function edgeText(key){
    const simple={head:'交付队首',tail_value:'队尾内容',tail_item:'队尾条目引用',tail_array:'队尾数组引用',
      valid:'合法轮次',reject:'拒绝非法轮次',card_order:'闪卡顺序报错',quiz_order:'测验顺序报错',
      card_payload:'闪卡结果报错',quiz_payload:'测验作答报错'};
    if(Object.hasOwn(simple,key))return simple[key];
    const [field,a,b]=key.split('_');
    const what={prefs:'窗口偏好',setting:'默认模型',message:'消息',colors:'配色'};
    if(!Object.hasOwn(what,field))return key;
    return what[field]+'（'+(a==='old'?'原版':'修改版')+'发，'+(b==='old'?'原版':'修改版')+'收）';
  }
  const fmt = n => n.toLocaleString('en-US');
  const sec = us => (us/1e6).toFixed(1)+' s';
  const sum = (arr,f) => arr.reduce((a,b)=>a+f(b),0);
  const count = (arr,f) => arr.filter(f).length;
  const median = list => {
    const ns=list.slice().sort((a,b)=>a-b), k=Math.floor(ns.length/2);
    return ns.length%2?ns[k]:(ns[k-1]+ns[k])/2;
  };
  const el = (tag,cls='',text='') => {
    const n=document.createElement(tag);
    if (cls) n.className=cls;
    n.textContent=text;
    return n;
  };
  const option = (sel,key,title) => {
    const o=el('option','',title);
    o.value=key;
    sel.append(o);
  };
  const cell = (cls,text,short) => {
    const n=el('span',cls,text);
    n.setAttribute('role','cell');
    if (short) n.dataset.short=short;
    return n;
  };
  let arm='independent';
  const rows=db.rows;
  const interrupted=r=>r.name==='notice'||r.name==='step';
  const notShared=new Set(rows.filter(r=>!r.ok&&r.arm!=='plain').map(r=>r.block));
  const belongs = (r,s) => {
    if (s==='all') return r.arm!=='plain';
    if (s==='repeat') return r.repeat;
    if (r.repeat) return false;
    if (s==='common') return !notShared.has(r.block)&&r.arm!=='plain';
    if (s==='cut') return interrupted(r);
    if (s.endsWith('_regular')) return !interrupted(r)&&s.startsWith('preloaded')===r.inline;
    return s==='primary'||(s==='preloaded')===r.inline;
  };
  function summary(){
    const scope=$('sample').value;
    const group=rows.filter(r=>belongs(r,scope));
    const data=db.arms.map(key=>{
      const all=group.filter(r=>r.arm===key);
      const acts=all.flatMap(r=>r.stages.flatMap(s=>s.actions));
      const dist=Object.fromEntries(Object.keys(types).map(t=>[t,count(acts,a=>a.kind===t)]));
      return {key,dist,n:all.length,pass:count(all,r=>r.ok),first:count(all,r=>r.first),
        missing:count(acts,a=>a.unknown),
        exact:count(acts,a=>a.exact),exactCost:sum(acts,a=>a.exact?a.cost:0),
        calls:sum(all,r=>r.n),tokens:sum(all,r=>r.tokens),time:median(all.map(r=>r.us))};
    }).filter(x=>x.n);
    const max=Math.max(1,...data.map(x=>x.calls));
    const root=$('summary');
    root.replaceChildren();
    for (const v of data) {
      const row=el('div','rank-row'+(v.key==='independent'?' ours':''));
      row.setAttribute('role','row');
      row.dataset.arm=v.key;
      const who=cell('who',names[v.key]);
      const score=cell('','', '合格');
      score.append(el('b','',v.pass+'/'+v.n));
      const rate=cell('value',v.first+'/'+v.n,'首次');
      const bar=cell('scale','');
      const track=el('span','track');
      const parts=[];
      for (const [kind,title] of Object.entries(types)){
        const value=v.dist[kind];
        if (!value) continue;
        const seg=el('i',kind);
        seg.style.width=String(100*value/max)+'%';
        parts.push(title+' '+value+' 次');
        track.append(seg);
      }
      bar.setAttribute('aria-label',v.calls+' 次请求，'+parts.join('，'));
      bar.title=parts.join(' · ');
      bar.append(track,el('b','value',fmt(v.calls)));
      row.append(who,score,rate,bar,cell('value used',fmt(v.tokens)+(v.missing?'*':''),'已报'),cell('value',sec(v.time),'中位'));
      root.append(row);
    }
    $('breakdown').replaceChildren(...data.map(v=>{
      const item=el('div','contrast');
      const paid=Object.keys(types).map(k=>types[k]+' '+v.dist[k]).join(' · ');
      item.append(el('b','',names[v.key]),el('span','',v.exact+'/'+v.calls+' 次相同'),
        el('span','',fmt(v.exactCost)+' token'),el('small','note',paid));
      return item;
    }));
    const partial=data.filter(v=>v.missing);
    $('missing').hidden=!partial.length;
    $('missing').textContent=partial.length?'* '+partial.map(v=>names[v.key]+' 有 '+v.missing+' 次请求').join('，')+
      '未返回用量。表中只合计已知 token，所有请求均计入次数与耗时。':'';
    const head=data[0];
    const solo=group.filter(r=>r.arm==='independent');
    const local=solo.flatMap(r=>r.stages.flatMap(s=>s.actions.filter(a=>a.kind==='local')));
    const reads=count(local,a=>a.op==='read');
    const codex=data.find(v=>v.key==='codex');
    const base=data.find(v=>v.key==='plain');
    const info=local.length?'独立 Agent 在本地决定了 '+reads+' 次读取和 '+(local.length-reads)+' 步写入恢复。':
      '所有节点都有首屏源码，也没有强制中断。独立 Agent 未触发本地选步。';
    const saved=codex.calls-head.calls;
    $('finding').textContent=info+(saved?'模型请求比 Codex 少 '+saved+' 次。':
      '独立 Agent 和 Codex 各用 '+head.calls+' 次模型请求。')+
      (base?'关闭本地选步的对照组用了 '+base.calls+' 次。':'')+
      (scope==='common'?'仅统计四方共同合格的 '+head.n+' 组，适合比较相同交付下的开销。':'');
  }

  const stateCode = r => r.repeat?'repeat':r.inline?'preloaded':'directory';
  function choices(prefer){
    const key=$('job').value;
    const pick=$('start');
    const fresh=prefer||pick.value;
    pick.replaceChildren();
    option(pick,'directory','仅给目录');
    option(pick,'preloaded','预给首屏');
    const copy=rows.find(x=>x.name===key&&x.repeat);
    if (copy) option(pick,'repeat','复测 · '+(copy.inline?'预给首屏':'仅给目录'));
    if ([...pick.options].some(x=>x.value===fresh)) pick.value=fresh;
  }
  const current = () => rows.filter(r=>r.name===$('job').value&&stateCode(r)===$('start').value)
    .sort((a,b)=>db.arms.indexOf(a.arm)-db.arms.indexOf(b.arm));
  function actionTag(a){
    if (!Object.hasOwn(states,a.result)) return label(a.result);
    if (a.result==='rejected') return '被拒';
    if (a.result==='failed') return '检查失败';
    if (a.op==='read') return a.start>1?'续读':'读取';
    if (a.result==='unknown') return '写入未确认';
    if (a.result==='written') return '确认已写';
    if (a.result==='absent') return '确认未写';
    if (a.result==='submitted') return a.op==='verify'?'验收':a.op==='retry'?'重交并验收':'修改并验收';
    return operations[a.op]||String(a.op);
  }
  function choose(which,reset=true){
    const group=current();
    const r=group.find(x=>x.arm===which)||group[0];
    arm=r.arm;
    for(const b of $('traces').querySelectorAll('button')) b.setAttribute('aria-pressed',String(b.dataset.arm===arm));
    $('phase-control').hidden=r.stages.length<2;
    const sel=$('phase');
    const old=Number(sel.value);
    sel.replaceChildren();
    r.stages.forEach((s,i)=>option(sel,String(i),'第 '+(i+1)+' 次交付'));
    const issue=r.stages.findIndex(s=>!s.ok);
    sel.value=String(reset?(issue<0?r.stages.length-1:issue):Math.min(old,r.stages.length-1));
    detail();
  }
  function traces(){
    const group=current();
    const job=db.jobs[$('job').value];
    $('brief').replaceChildren(el('p','',job.note),el('p','meta',job.category+' · '+job.files.join(' / ')+' · 第 '+group[0].block+' 组'));
    const t=$('traces');
    t.replaceChildren();
    for(const r of group) {
      const b=el('button','trail');
      b.type='button';
      b.dataset.arm=r.arm;
      const path=el('span','path');
      r.stages.forEach((s,i)=>{
        const steps=el('span','actions');
        if (job.tests.length>1) steps.append(el('span','phase','第 '+(i+1)+' 次'));
        s.actions.forEach((a,j)=>{
          if(j) steps.append(el('span','arrow','→'));
          const token=el('span','sample-action '+(a.kind==='local'?'local':a.kind==='no_action'?'stop':'paid'),actionTag(a));
          token.setAttribute('aria-label',(a.kind==='local'?'本地':'模型')+' '+token.textContent);
          steps.append(token);
        });
        if(s.error && !s.actions.some(a=>a.result===s.error)) steps.append(el('span','sample-action stop',label(s.error)));
        path.append(steps);
      });
      const meter=el('span','meter',r.n+' 次');
      meter.append(el('small','',sec(r.us)));
      b.append(el('span','title',names[r.arm]),path,meter,el('span',r.ok?'good':'bad',label(r.reason)));
      b.addEventListener('click',()=>choose(r.arm));
      t.append(b);
    }
    choose(arm);
  }
  function detail(){
    const r=current().find(x=>x.arm===arm);
    const i=Number($('phase').value);
    const s=r.stages[i];
    const info=$('checks');
    const [visible,held]=db.jobs[r.name].tests[i];
    $('request').textContent=db.jobs[r.name].requests[i];
    $('pick').textContent=names[r.arm]+' · 全题已报 '+fmt(r.tokens)+' token'+(r.unmetered?'，另有 '+r.unmetered+' 次未知':'');
    $('version').textContent=r.key+' · 版本 '+s.version+' · 相对本节点起始文件';
    info.replaceChildren();
    const note=(text,cls='')=>info.append(el('p',cls,text));
    if (s.error) note('未完成交付 · '+label(s.error),'issue');
    if (s.submitted) {
      note('公开 '+visible+'/'+visible+'　隐藏 '+(held-s.private.length)+'/'+held+'　'+
        (s.first?'首次补丁通过全部检查':'首次补丁未通过全部检查'));
      if (s.private.length) note('未通过的隐藏检查 · '+s.private.join('、'),'issue');
    } else {
      note(s.attempted?'没有取得完整的公开提交回执。':'没有发出修改命令。');
      if(s.visible.length) note('最后副本未通过的公开检查 · '+s.visible.join('、'),'issue');
    }
    if(s.legacy.length) note('原仓库兼容性复查未过 · '+s.legacy.join('、')+'。此项单列，不改变正式成绩。','issue');
    if(s.old.length) note('旧测试要求保留相邻重复项，与本题需求冲突，单列。','note');
    if(s.edges) {
      const flags=s.edges.map(edgeText);
      const boundary={queue:'交付队首后的引用',rounds:'校验是否拒绝及报错类别',merge:'同版与混用版本的传递'};
      note('探索性复查 · '+boundary[r.name]+(flags.length?'。观察到差异的项目为'+flags.join('、')+'。':'，未观察到差异。')+
        '此项不影响正式成绩。','edge-note note');
      if(s.restored!==undefined)note('只还原原有交付函数后，'+(s.restored?'正式检查、旧用例和追加检查均通过。':'仍有未过项目。'),'note');
    }
    const rows=$('commands');
    rows.replaceChildren();
    s.actions.forEach((a,k)=>{
      const local=a.kind==='local';
      const line=el('div','entry');
      const cost=local?'本地执行':(a.unknown?'未报用量':fmt(a.cost)+' token')+' · '+
        (a.timed?(a.ms/1000).toFixed(2)+' s':'未报时长');
      const cmd=(k+1)+'. '+(operations[a.op]||String(a.op));
      let receipt=states[a.result]||label(a.result);
      if(a.tests) receipt+=' · '+a.tests.join('、');
      if(a.why) receipt+=' · '+a.why;
      if(a.start>1) receipt+=' · 从第 '+a.start+' 行';
      if(a.exact) receipt+=' · 本地可给出相同指令';
      line.append(el('span','',cmd),el('span','',receipt),el('span','meta',cost));
      rows.append(line);
      if(a.edit){
        const detail=el('details','revision');
        const code=el('pre');
        showDiff(code,a.edit);
        detail.append(el('summary','','第 '+(k+1)+' 步写入差异'),code);
        rows.append(detail);
      }
    });
    rows.append(el('p','meta','各步耗时只含服务请求。客户端启动、连接与副本操作计入上方总耗时。'));
    showDiff($('patch'),s.diff||'该节点没有留下文件改动。');
  }
  function showDiff(patch,text){
    patch.replaceChildren();
    for(const line of text.split('\n')){
      const cls=/^(@@|--- |\+\+\+ )/.test(line)?'file':line.startsWith('+')?'add':line.startsWith('-')?'remove':'';
      patch.append(el('span',cls,line));
    }
  }
  const compatibility=r=>r.stages.some(s=>s.legacy.length);
  const corrected=s=>s.submitted && s.actions.some(a=>a.result==='failed');
  const repaired=r=>r.stages.some(corrected);
  function next(which){
    const here=current().find(x=>x.arm===arm);
    const index=rows.indexOf(here);
    const r=[...rows.slice(index+1),...rows.slice(0,index+1)].find(which);
    openTrial(r,which);
  }
  function openTrial(r,which){
    if(!r) return;
    arm=r.arm;
    $('job').value=r.name;
    choices(stateCode(r));
    traces();
    if(which===compatibility) {
      $('phase').value=String(r.stages.findIndex(s=>s.legacy.length));
      detail();
    } else if(which===repaired || (!which && repaired(r))) {
      $('phase').value=String(r.stages.findIndex(corrected));
      detail();
      $('steps').open=true;
    }
    $('evidence').scrollIntoView({block:'start'});
  }
  for(const [code,title] of Object.entries(types)){
    const item=el('span');
    item.append(el('i',code),title);
    $('key').append(item);
  }
  for(const [name,v] of Object.entries(db.jobs)) option($('job'),name,v.title);
  $('build').textContent=db.model+' / '+rows.length+' 份工作副本';
  $('preamble').hidden=!db.matches;
  for(const a of db.arms.filter(k=>db.matches?.[k])){
    const v=db.matches[a];
    const span=el('div','contrast');
    const gaps=Object.keys(v.input_gaps).map(Number).sort((a,b)=>a-b);
    const range=gaps.length>1?fmt(gaps[0])+' 至 '+fmt(gaps.at(-1)):gaps.length?fmt(gaps[0]):'—';
    span.append(el('b','',names[a]),el('span','',v.matched+' 对相同输入'),
        el('span','',range+' token / 次'),el('small','note',db.versions[a]||'无额外系统指令'));
    $('matching').append(span);
  }
  $('id').textContent='方案 '+db.seal+' · 记录 '+db.receipts;
  $('sample').addEventListener('change',summary);
  $('job').addEventListener('change',()=>{ choices();traces(); });
  $('start').addEventListener('change',traces);
  $('phase').addEventListener('change',detail);
  $('next').addEventListener('click',()=>next(r=>!r.ok));
  $('legacy').addEventListener('click',()=>next(compatibility));
  $('corrected').addEventListener('click',()=>next(repaired));
  $('corrected').hidden=!rows.some(repaired);
  $('legacy').hidden=!rows.some(compatibility);
  $('next').hidden=rows.every(x=>x.ok);
  $('job').value='step';
  choices('preloaded');
  summary();
  traces();
  const navigate=()=>openTrial(rows.find(r=>r.key===location.hash.slice(1)));
  for (const link of document.querySelectorAll('.cases a')) {
    link.addEventListener('click',()=>{if(location.hash===link.hash)navigate();});
  }
  window.addEventListener('hashchange',navigate);
  navigate();
})();

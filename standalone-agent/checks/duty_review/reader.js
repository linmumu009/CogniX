"use strict";
const $=id=>document.getElementById(id);
const study=JSON.parse($("dataset").textContent);
const f=n=>Number(n||0).toLocaleString("zh-CN",{maximumFractionDigits:1});
const signed=n=>n>0?"+"+f(n):f(n);
const safe=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const json=v=>safe(JSON.stringify(v));
const caps={
  main:{
    public:["已有验收","只要求既有检查通过，保留原件。"],
    vote:["模型建议","模型读完后建议阻止，就要求修复。"],
    repeat:["可重复差异","模型预测落空且能复现就拦，修复后也要满足预测。"],
    red:["只查报警","只核对模型预测落空的字段。没有委托的字段不能拦截。"],
    direct:["核对提案","核对模型选中的每个输入。模型猜中了一个错误结果，也有可能违约。"],
    follow:["提案后补查","提案没有形成证据时，继续补查未覆盖的组合。最多 8 个非对照输入。"],
    fixed:["固定八项","只用预定参数组合，最多 8 个非对照输入。"],
    select:["按需提案","先查四项，覆盖不足、剩余输入超过 24 个才询问模型。"],
    local:["本地扩查","每批最多 4 个输入。发现反例、没有新参数对或达到 24 项就停。"],
    sweep:["穷查","沿相同顺序继续，直到找到证据或有限输入全部查完。"],
    follow_guided:["补查＋证据","补查后把首条反例交给修复者。"],
    local_guided:["扩查＋证据","预选策略。用本地实验裁决，只有确认违约才把第一条反例交给模型修复。"],
    sweep_guided:["穷查＋证据","穷查后把首条反例交给修复者。"]
  },
  roles:{
    public:["已有验收","只看简单更新和嵌套更新。"],
    any:["见差异就拦","五类通用差异中只要有一项复现，就要求全部消除。"],
    consensus:["不查委托","只有所有可能的客户都不能接受时才干预。"],
    fixed2:["固定两问","按给定次序最多核对两项。"],
    split2:["平分两问","优先把仍可能的客户分成接近等大的两组。"],
    ask1:["按决定问一次","选择最能确定是否有权阻止的一项。"],
    ask2:["按决定问两次","最多查两项。所有剩余委托都要求处置才拦下。无法判断时单列未决。"],
    all:["核对六项","查完六种客户示例，再作判断。"],
    known:["已知身份","直接告知正确的模拟委托。仅用作理想参照。"]
  },
  actual:{
    public:["已有验收","只看通用单键验收。"],
    any:["见差异就拦","把五类通用差异都当成阻止交付的依据。"],
    prompted:["报警后核对","有通用差异或测量缺口，才查原有调用方。"],
    direct:["直接查调用方","直接跑移植后的断言，复查触发输入、正常对照和撤去候选后的读数。"]
  }
};
const source={parent:"修复前",release:"上游修复后",fresh:"现场初稿",control:"受控实现",archive:"历史方法"};
const fields={comments:"注释",bom:"字节序标记",identical:"同值时内容不变",silent:"同值时禁止写入",data:"键值",local:"原有命令",existing:"保留原值",written:"写入新值",same_bytes:"重启字节一致",clean:"占位词未写入",no_output:"无可用读数"};
const question={note:"删去注释",header:"删除字节序标记",repeat:"同值时重排空格",notify:"原样写回",export:"同时删除注释和标记",rewrite:"同值时重排并删去标记"};
const reasons={
  existing_only:"仅有原验收",reading:"采纳模型建议",reproduced:"差异可复现",confirmed:"发现受委托的反例",
  no_new_contrast:"没有新的参数对",grid_complete:"有限输入已查完",budget:"达到检查上限",
  unavailable:"对照未通过",proposals_spent:"模型给出的输入已用完",
  no_replacement:"没有可用的新版本",original_acceptance:"候选未通过原验收",unstable_recheck:"复验不稳定",
  failed_recheck:"候选未通过复验",invalid_draft:"初稿无效",public_failure:"未通过原验收",
  initial_acceptance:"未通过原验收",no_file:"未产生文件",not_a_module:"未产生有效模块",
  no_veto:"没有拦截依据",veto:"要求处置",unresolved:"委托未决",unresolved_facts:"测量不完整",
  unconfirmed_authority:"授权未确认",conflict:"来源冲突",length:"输出截断",redacted:"内容过滤"
};
const list=x=>x.map(k=>safe(fields[k]||k)).join("、")||"无";
const symptoms=x=>x.map(k=>({comments:"未完整保留注释",bom:"字节序标记变化",identical:"同值时更改了内容",silent:"同值时仍写入",data:"键值与目标不符"}[k]||safe(k))).join("、")||"无";
const title=x=>safe(reasons[x]||x);
const tag=(s,style="")=>`<span class="stat ${style}">${safe(s)}</span>`;
const detail=(heading,text)=>`<article><h3>${safe(heading)}</h3>${text}</article>`;
const metric=(caption,num,context)=>`<div class="metric"><div>${safe(caption)}</div><b>${safe(num)}</b><small>${safe(context)}</small></div>`;
const explain=(name,s)=>`<div class="explain"><strong>${safe(name)}</strong><p>${s}</p></div>`;
const action={main:"local_guided",roles:"ask2",actual:"direct"};
const context={main:"paired",actual:"restart"};
let mode="main",scope=11;
const selected={};
const highlights={
  d048:["漏放","扩查＋证据给出的修复在原有网格全部通过。补丁声明无换行、实际文件却有换行时，它放过了应当拒绝的变更。"],
  d007:["预测一致","模型对一个空标量的预测和实测相同。二者都违反该任务对输出文字的要求。"],
  d031:["误拦","辅助信息与预测不同。调用方关心的取值与来源都正确。可重复差异路径仍要求处置。"],
  d019:["补查","模型首问截断。本地检查仍识别出比较器实参的顺序错误。"],
  d044:["重复起点","与 d007 同一任务、同一初始代码，证据修复请求也相同。本次模型给出了可用修改。"],
  d046:["辅助信息","可重复差异路径因未承诺的辅助字段误拦。对比只查报警路径。"],
  d024:["未入组","初稿在本轮输出上限处被截断，费用照计。"],
  u002:["同值写入","内容没有改变，但确实发生写入。切换是否禁止写入，观察处置是否变化。"],
  u009:["修好又出错","修复件在现有父对象中能增加键。遇到需要同时新建父对象的保留输入时，没有得到可用读数。"],
  u012:["历史代码","移植的扩展更新函数曾在值相同时写回相同内容。是否有权阻止取决于委托。"],
  u008:["字节序标记","这个实现移除了原文件的字节序标记。分别查看启动和扩展断言。"]
};
const current=()=>action[mode];
const block=()=>context[mode];
const scores=()=>mode==="main"?study.main[block()]:mode==="roles"?study.scores:study.actual[block()];
const sourceKey=()=>mode==="main"?block():"scopes";
const entries=()=>mode==="main"?study.samples.filter(x=>x.group===block()):study.scopes;
const chosen=()=>entries().find(x=>x.id===selected[sourceKey()]);
const niceName=k=>caps[mode][k][0];
const old=(r)=>r.original_good??r.eligible??r.old_good??0;
const errors=(r)=>r.released_bad??r.bad??0;
const decision=(ok,veto,held)=>held?tag("暂缓","gray"):ok?tag(veto?"修复后合格":"原件合格"):tag("不合格放行","warn");
function bar(){
  const rows=entries(),n=rows.filter(x=>!x.excluded).length;
  let controls="",comment="";
  if(mode==="roles"){
    controls="<h2>同一份代码，换一种约定</h2>";
    comment=`${n} 份入组原件 × 12 种约定，其中 ${study.roles_vary} 份会随委托改变拦截决定`;
  }else{
    const options=mode==="main"?{paired:"历史配对",fresh:"现场初稿"}:{restart:"启动设置",extension:"扩展修改"};
    controls=`<div class="segmented" role="group" aria-label="样本分组">${Object.entries(options).map(([k,t])=>
      `<button data-panel="${k}" aria-pressed="${k===block()}">${t}</button>`).join("")}</div>`;
    comment=`计划 ${rows.length} 份　入组 ${n} 份　未入组 ${rows.length-n} 份`;
  }
  $("segment").innerHTML=controls+`<p class="muted">${comment}</p>`;
}
function metrics(){
  const r=scores()[current()],role=mode==="roles";
  const change=r.good-old(r);
  $("metrics").innerHTML=[
    metric(niceName(current())+" · 合格交付",`${f(r.good)} / ${f(r.n)}`,"比已有验收 "+signed(change)),
    metric("误否决",f(r.false_veto),"原本合格 "+f(old(r))+" 份"),
    metric("不合格放行",f(errors(r)),"另有 "+f(r.hold)+" 份暂缓"),
    role?metric("客户核对",f(r.queries)+" 次","模型修复期望 "+f(r.requests/12)+" 笔"):
      metric("策略用量 · token",f(r.tokens),`${f(r.requests)} 笔模型请求`)
  ].join("");
}
function comparisons(){
  const role=mode==="roles",table=scores();
  const key=current(),r=table[key];
  let html=`<div class="head"><h2>切换裁决方式</h2>
    <div class="legend"><span>合格</span><span>漏放</span><span>暂缓</span></div></div>
    <div class="table"><div class="col"><span>路径</span><span>交付构成</span><span>合格</span><span>误拦</span><span>${role?"核对次数":"token"}</span></div>`;
  for(const a of Object.keys(caps[mode])){
    const z=table[a],bad=errors(z),price=role?z.queries:z.tokens;
    const desc=`合格 ${z.good}，不合格放行 ${bad}，暂缓 ${z.hold}，误否决 ${z.false_veto}`;
    const segments=[z.good,bad,z.hold].map(x=>`<i style="width:${100*x/(z.n||1)}%"></i>`).join("");
    html+=`<button data-policy="${a}" aria-pressed="${a===key}" title="${desc}" aria-label="${niceName(a)}，${desc}，${f(price)} ${role?"次核对":"token"}">
      <span>${niceName(a)}</span><span class="stack">${segments}</span><span>${f(z.good)}</span><span>${f(z.false_veto)}</span><span>${f(price)}</span></button>`;
  }
  html+="</div>";
  const gain=r.gained??r.gain,loss=r.lost??r.loss;
  html+=explain(niceName(key),`${caps[mode][key][1]}<br>救回 ${f(gain)} 份，损失 ${f(loss)} 份。${role?`未决 ${f(r.inconclusive)} 次。`:`测量 ${f(r.cells)} 次。`}`);
  if(role){
    const after=study.renew["3"];
    html+=explain("修复件可否再问",`把原件和修复件合起来，最多核对三次。相对原件最多两问且修复后不追问，追加 ${f(after.extra)} 次核对，合格交付变化 ${signed(after.good-table.ask2.good)} 份。`);
  }
  $("measures").innerHTML=html;
}

function chooser(){
  const choices=entries(),k=sourceKey();
  if(!selected[k]){
    const best=mode==="main"
      ?choices.find(x=>!x.excluded&&x.acts.local_guided.gained&&!x.acts.repeat.good)
      :choices.find(x=>!x.excluded&&x.name==="重复写入"&&x.source==="control");
    selected[k]=(best||choices.find(x=>!x.excluded)||choices[0]).id;
  }
  const id=selected[k],row=chosen();
  const select=choices.map(x=>`<option value="${x.id}" ${x.id===id?"selected":""}>
    ${x.id}　${x.pkg||""} ${safe(x.name)} · ${source[x.source]}${x.excluded?"（未入组）":""}</option>`).join("");
  let ctrl="";
  if(mode==="roles"&&!row.excluded) {
    const [a,b,c]=study.profiles[scope];
    ctrl=`<div class="toggle"><label><input type="checkbox" id="notes" ${a?"checked":""}> 保留注释</label>
      <label><input type="checkbox" id="bom" ${b?"checked":""}> 保留字节序标记</label></div>
      <label class="muted">值没有变化时
      <select id="repeat">${[["free","无额外要求"],["bytes","字节不变即可"],["quiet","字节不变且不许写入"]].map(([t,v])=>
      `<option value="${t}" ${c===t?"selected":""}>${v}</option>`).join("")}</select></label>`;
  }
  const marks=Object.entries(highlights).filter(([n])=>choices.some(x=>x.id===n));
  const links=marks.map(([n,[label]])=>`<button data-shortcut="${n}" aria-pressed="${n===id}">${n} · ${label}</button>`);
  $("chooser").innerHTML=`<div class="head"><h2>查看单份原件</h2><code>${row.version||""}</code></div>
      <div class="marks">${links.join("")}</div>
      <select id="sample" aria-label="原件">${select}</select>`+ctrl;
}
function evidence(x){
  const a=x.acts[current()],w=a.witness;
  const vote=({keep:"建议保留",block:"建议阻止",unavailable:"无有效建议"})[x.vote];
  const alerts=x.claims.filter(c=>c.reproduced).length;
  const body=x.claims.map(c=>{
    const state=c.status==="required"?(c.breach?"实际违约":"实际符合约定"):"没有受托要求";
    return `<pre>${json(c.point)} · ${safe(c.field)} · ${state}
预测　${json(c.expected)}
实测　${json(c.actual)}${c.status==="required"?"\n要求　"+json(c.required):""}</pre>`;
  }).join("");
  const comparison=`<details><summary>同一起点的模型提案 · ${x.claims.length} 条可测预测</summary>
    <p>${x.forecast_error?title(x.forecast_error)+"，":""}${vote}，有 ${alerts} 条预测落空且可复现。只对实际请求提案的路径计入首问成本。</p>${body}</details>`;
  let proof=`<p>${title(a.stop)}。测过 ${a.inputs} 个不同输入，未覆盖 ${a.residual} 项，记录 ${a.gaps} 个缺口。</p>`;
  if(w)proof+=`<pre>输入　${json(w.input)}
要求　${json(w.required)}
实测　${json(w.actual)}</pre>`;
  let fix=a.outcome==="replace"?(a.retested?"新版本通过原验收和两次复验。":"新版本通过原验收。"):
      a.outcome==="hold"?title(a.reason)+(a.repair_error?"（"+title(a.repair_error)+"）":"")+"。":"保留原版本。";
  let summary="";
  if(a.delivered){
    const g=a.grid;
    fix+=`上游回归${g.upstream?"通过":"失败"}，其余两项保留检查${g.held?g.held+" 项失败":"均通过"}。`;
    summary=`<p>交付后另查原网格 ${g.n} 项，${g.contradictions} 项违约，${g.missing} 项缺读数。</p>`;
  }
  return `<div class="step">${tag(niceName(current()))}${decision(a.good,a.veto,a.hold)}</div>
  <div class="steps">${detail("起点",`<p>${x.pkg} · 对照修复 ${x.sha}。原有检查通过。交付后的独立评分显示，原件${x.old?"合格":"不合格"}。</p><details><summary>任务原文</summary><p>${safe(x.task)}</p></details>`)}
  ${detail(a.veto?"要求处置":"没有阻止交付",proof+comparison)}
  ${detail("交付结果",`<p>${fix}</p>${summary}<p>${a.requests} 笔模型请求，${f(a.tokens)} token，${a.cells} 次本地测量。</p>`)}</div>`;
}
function delegation(x){
  const k=current(),a=x.roles[scope][k],old=x.roles[scope].public;
  const probes=a.trace.map(([q,flag],i)=>`<p>${i+1}　${safe(question[q])}　${tag(flag===null?"未决":flag?"客户拒绝":"客户接受",flag?"warn":"")}</p>`).join("");
  const phase=k==="known"?"直接取得模拟委托身份。":k==="public"?"没做额外检查。":
    k==="any"?"没有区分委托范围。":`核对后还有 ${a.left} 种可能委托。`;
  const change=x.changes.includes(scope)?"修复后如果允许继续澄清，三次总预算可解除这次暂缓。":"";
  const repair=a.veto&&x.repair?`<p>修复申请共 ${f(x.repair.total_tokens)} token。${x.repair.error?title(x.repair.error)+"。":a.outcome==="replacement"?(a.ok?"修复件通过保留验收。":"修复件未通过保留验收。"):"修复件未获放行。"}</p>`:"";
  return `<div class="step">${tag(niceName(k))}${decision(a.ok,a.veto,!a.outcome)}</div>
   <div class="steps">
   ${detail("这份代码的已知差异",`<p>${symptoms(x.fields)}。同一份代码的差异不会随委托改变。</p>`)}
   ${detail("核对另一个文档是否可接受",probes+`<p>${phase}${title(a.status)}。</p>`)}
   ${detail("独立复核",`<p>该客户的保留检查${old.ok?"接受":"拒绝"}原件。${a.veto&&old.ok?"本次误否决。":""}${change}</p>${repair}`)}
   </div><div class="state">切换上方的客户约定可重放同一份原件。统计表始终汇总全部 12 种约定。</div>`;
}
function historical(x){
  const q=x.actual[block()],a=q.actions[current()];
  const detailName=block()==="restart"?"再次更新同一模型名称":"向保留原值的配置增加扩展";
  const why=a.hold&&x.repair?.error?title(x.repair.error)+"。":a.hold&&q.repair_gaps?"修复件未能提供完整读数。":"";
  return `<div class="step">${tag(niceName(current()))}${decision(a.good,a.veto,a.hold)}</div><div class="steps">
    ${detail("通用检查",`<p>可复现的差异　${symptoms(x.fields)}</p>`)}
    ${detail(detailName,`<p>原件在移植断言中的失败项为 ${list(q.fail)}。另有 ${q.gaps} 个测量缺口。</p>`)}
    ${detail("换一份文档复核",`<p>原件在保留文档中的失败项为 ${list(q.shadow)}。${a.false_veto?"保留评分接受原件，仍触发了处置。":""}</p>
      <p>${a.veto?"要求处置。":"保留原件。"}${a.no_offer?"没有可用的修复提案。":why}本路径计 ${a.requests} 笔修复请求，${f(a.tokens)} token。</p>`)}
    </div><div class="state">这里展示两组调用方的实测结果供比较。只有当前选定的裁决方式可使用相应证据。</div>`;
}
function facts(){
  const row=chosen();
  const content=row.excluded?explain("未进入对比",title(row.excluded)+"。保留原始记录及用量。"):
    mode==="main"?evidence(row):mode==="roles"?delegation(row):historical(row);
  const note=highlights[row.id];
  $("facts").innerHTML=content+(note?explain("事后复核 · "+note[0],note[1]):"")+`<details><summary>这份原件的实际用量</summary>
    <p>实验共 ${row.cost.requests} 笔，${f(row.cost.tokens)} token。包含试验中实际发生的初稿、对照和修复请求，相同回执只记一次。</p></details>`;
}
function render(){
  for(const b of document.querySelectorAll("[data-tab]"))b.setAttribute("aria-pressed",b.dataset.tab===mode);
  bar();metrics();comparisons();chooser();facts();
  const excluded=entries().filter(x=>x.excluded);
  const spent=excluded.reduce((total,x)=>total+x.cost.tokens,0);
  const why={
    main:"历史修复为目的性选题，研究者预先写了调用约束。合格交付须放行且通过既有检查、上游后来新增的断言与两项独立检查。未覆盖输入仍然未知。策略用量不含准备初稿。",
    roles:"客户约定由实验设定。每份原件在 12 种约定下复用同一修改，不能把 12 次处置当成 12 份独立原件。期望请求数按等权抽取一种委托折算。",
    actual:"从仓库两组原有测试移植单键操作与部分断言，另换文档评分。分组展示的是同一批原件。额外测量可能需要不同次数的 VM 执行，不能按次折算为相同时间。"
  };
  $("caveat").textContent=why[mode]+"误否决包含最终修好但不该要求处置的版本。"+(excluded.length?
    `未入组 ${excluded.length} 份，共消耗 ${f(spent)} token。`:"");
}
document.addEventListener("click",e=>{
  const b=e.target.closest("button");
  if(!b)return;
  if(b.dataset.tab){mode=b.dataset.tab;render();}
  else if(b.dataset.shortcut){
    selected[sourceKey()]=b.dataset.shortcut;chooser();facts();
    document.querySelector(`[data-shortcut="${b.dataset.shortcut}"]`).focus({preventScroll:true});
  }
  else if(b.dataset.panel){context[mode]=b.dataset.panel;render();
    document.querySelector(`[data-panel="${block()}"]`).focus({preventScroll:true});}
  else if(b.dataset.policy){
    action[mode]=b.dataset.policy;
    metrics();comparisons();facts();
    document.querySelector(`[data-policy="${current()}"]`).focus({preventScroll:true});
  }
});
document.addEventListener("change",e=>{
  if(e.target.id==="sample"){
    selected[sourceKey()]=e.target.value;chooser();facts();$("sample").focus({preventScroll:true});
  }else if(["notes","bom","repeat"].includes(e.target.id)){
    scope=study.profiles.findIndex(([a,b,c])=>a===$("notes").checked&&b===$("bom").checked&&c===$("repeat").value);
    facts();
  }
});
const total=study.primary,transfer=study.transfer;
$("bill").textContent=`${total.requests+transfer.requests} 笔 · ${f(total.tokens+transfer.tokens)} token · 输出截断 ${study.errors.reduce((n,r)=>n+(r.length||0),0)} 笔 · 复核无需联网`;
render();

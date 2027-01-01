'use strict';
const el = id => document.getElementById(id);
const data = JSON.parse(el('archive').textContent);
const rows = data.rows, main = data.arms[0], native = data.arms.slice(0,4);
const names = {
 independent:'独立 Agent', codex:'Codex', deepseek:'DeepSeek Harness', zcode:'ZCode',
 plain:'纯模型', minimal:'精简版', 'no-opening':'关闭自动首读', 'no-resume':'关闭自动恢复',
 'no-recheck':'取消换题先验收', 'no-refresh':'关闭失败回读', 'no-compact':'保留旧源码',
 'no-repair':'首次修改失败即停','no-review':'关闭额外检查', fixed:'改用固定检查'
};
const effects = {
 plain:'同一空系统提示，提案和选步都交给模型', minimal:'只加自动首读和中断后的恢复',
 'no-opening':'由模型选择第一步，仍可读取推荐位置', 'no-resume':'由模型明确选择查状态、补写或验证',
 'no-recheck':'需求改变后直接请求提案，不先检验副本', 'no-refresh':'失败后让模型选择是否再读源码',
 'no-compact':'在模型历史中保留旧版源码片段','no-repair':'不利用失败反馈修第二稿',
 'no-review':'保留公开验收，不再生成候选输入', fixed:'预算仍为六个输入，按固定次序选取'
};
const filters = [
 ['primary','主试验',r=>r.wave!==3],['cold','自行定位',r=>r.wave!==3&&!r.opening],
 ['common','共享首屏',r=>r.wave!==3&&r.opening],['repeat','同条件复测',r=>r.wave===3],['all','全部',()=>true],
];
const state = {scope:'primary',variant:'minimal',project:'all',filter:'all'};
const index = new Map(rows.map(v=>[v.key,v]));
const fmt = v => v.toLocaleString('zh-CN');
const esc = v => String(v).replace(/[&<>"']/g, ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const sum = (rs,k)=>rs.reduce((s,r)=>s+Number(r[k]),0);
const signed = v => (v>0?'+':'') + fmt(v);
const total = set => set.filter(r=>r.arm===main);
const flag = r=>r.ok && (r.coverage?.different>0 || r.later?.different.length>0);
const tag = r=>r.ok?['good','合格']:r.escaped?['bad','误交']:r.unsubmitted?['lost','漏交']:['hold','未完成'];
const badge = r=>`<span class="tag ${tag(r)[0]}">${tag(r)[1]}</span>`;
const table = (heads,lines,cls='')=>`<div class="tablebox"><table class="${cls}"><thead><tr>${heads.map(t=>`<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${lines.join('')}</tbody></table></div>`;
const opt = (k,s,txt)=>`<option value="${esc(k)}" ${s===k?'selected':''}>${esc(txt)}</option>`;
const byBlock = new Map();
for(const r of rows){
  if(!byBlock.has(r.block)) byBlock.set(r.block,{});
  byBlock.get(r.block)[r.arm]=r;
}
const options = key=>data.arms.slice(4).map(k=>opt(k,key,names[k])).join('');
const condition = r=>(r.opening?'共享首屏':'自行定位') + (r.wave===3?' · 复测':'');
const idLabel = n=>'B'+String(n).padStart(2,'0');
const size = (text,number,comment)=>`<div class="metric"><span>${text}</span><b>${number}</b><small>${comment}</small></div>`;
const cost = n=>fmt(n);

function draw(){
 const set = rows.filter(filters.find(f=>f[0]===state.scope)[2]);
 const us=total(set), n=us.length, good=sum(us,'ok'),calls=sum(us,'calls');
 el('scope').innerHTML='<span>样本范围</span>'+filters.map(([k,label,active])=>
   `<button data-scope="${k}" aria-pressed="${state.scope===k}">${label} ${total(rows.filter(active)).length}</button>`).join('');
 el('stats').innerHTML=size('独立 Agent 合格交付',good+' / '+n,'上游与保留检查均通过')+
    size('独立 Agent 误交',sum(us,'escaped'),'已提交但未通过独立评分')+
    size('独立 Agent 模型调用',fmt(calls),'每次任务平均 '+(calls/n).toFixed(2)+' 次')+
    size('独立 Agent 用量',cost(sum(us,'total_tokens')),'已报告 token，未报 '+sum(us,'unmetered')+' 笔');
 el('overview').innerHTML=table(['控制流程','合格交付','误交','漏交','模型调用','输入 token','输出 token','工具操作','累计耗时估计 / 分钟'],
 [...native,'minimal','plain'].map(k=>{
   const group=set.filter(r=>r.arm===k), value=sum(group,'ok');
   return `<tr class="${k===main?'ours':''}"><td>${names[k]}</td><td><div class="track"><span class="bar"><i style="width:${value/n*100}%"></i></span>${value} / ${n}</div></td>${['escaped','unsubmitted','calls','input_tokens','output_tokens','tools'].map(q=>`<td>${fmt(sum(group,q))}</td>`).join('')}<td>${(sum(group,'wall_us')/6e7).toFixed(1)}</td></tr>`;
 }));
 const extra=us.filter(flag);
 const warning=extra.some(r=>r.caller)?'<strong>默认格式丢失正号或百分号。</strong>':'';
 const ambiguous=extra.some(r=>r.h==='932d0c1')?'零参考值的要求待明确。':'';
 el('post').innerHTML=`正式合格的 ${good} 组中，事后查到 ${extra.length} 组与作者修复有差异。${warning}${ambiguous} <span class="postgroup">${extra.map(r=>`<button class="linkbtn" data-key="${r.key}">${idLabel(r.block)} ↗</button>`).join('')}</span>`;
 el('different').innerHTML=table(['对照','触发组数','完整版本独赢','对照独赢','同时合格','同时未过','完整版本节省调用','对照机制'],data.arms.slice(4).map(k=>{
   const used=['plain','minimal'].includes(k)?'组合':sum(set.filter(r=>r.arm===k),'opportunity');
   const wins=us.filter(r=>r.ok&&!byBlock.get(r.block)[k].ok).length;
   const losses=us.filter(r=>!r.ok&&byBlock.get(r.block)[k].ok).length;
   const both=good-wins;
   const saving=sum(set.filter(r=>r.arm===k),'calls')-calls;
   return `<tr><td><button class="linkbtn" data-arm="${k}">${names[k]}</button></td><td>${used}</td><td>${wins}</td><td>${losses}</td><td>${both}</td><td>${n-wins-losses-both}</td><td>${signed(saving)}</td><td class="switch">${effects[k]}</td></tr>`;
 }));
 el('project').innerHTML=opt('all',state.project,'全部项目')+[...new Set(rows.map(v=>v.project))].map(k=>opt(k,state.project,data.tasks[rows.find(v=>v.project===k).h].source)).join('');
 el('variant').innerHTML=options(state.variant);
 el('filter').value=state.filter;
 const shown=us.filter(r=>{
   if(state.project!=='all'&&r.project!==state.project) return false;
   const group=byBlock.get(r.block);
   const primary=native.map(k=>group[k]);
   if(state.filter==='split') return primary.some(v=>v.ok!==r.ok);
   if(state.filter==='ablate') return group[state.variant].ok!==r.ok;
   if(state.filter==='escaped') return [...primary,group[state.variant]].some(v=>v.escaped);
   if(state.filter==='later') return [...primary,group[state.variant]].some(flag);
   if(state.filter==='fault') return !!r.cut[1];
   return true;
 }).sort((a,b)=>a.block-b.block);
 el('shown').textContent=`显示 ${shown.length} / ${n} 组`;
 const arms=[...native,state.variant];
 el('matrix').innerHTML=shown.length?table(['任务与起点',...arms.map(k=>names[k])],shown.map(r=>{
   const task=data.tasks[r.h];
   return `<tr><td><strong><span class="num">${idLabel(r.block)}</span>　${esc(task.title)}</strong><small>${esc(task.source)} · ${condition(r)}${r.cut[1]?' · 有中断安排':''}</small></td>${arms.map(k=>{
     const v=byBlock.get(r.block)[k], [cls,status]=tag(v);
     return `<td><button class="cell ${cls}" aria-label="${idLabel(r.block)} ${names[k]} ${status} ${v.calls} 次请求" data-key="${v.key}">${status} · ${v.calls}${flag(v)?'＊':''}</button></td>`;
   }).join('')}</tr>`;
 }),'matrix'):'<div class="note">该筛选条件没有匹配项。可以清除筛选或切换样本范围。</div>';
}

const operations={apply:'修改并验证',verify:'验证',status:'查写入状态',retry:'补写并验证',search:'检索',read:'阅读'};
const states={transport:'传输异常',timeout:'等待超时',interrupted_no_receipt:'中断，回执缺失',submitted:'已提交',unknown:'写入未确认',read:'已读取',search:'已检索',written:'已写入',partial:'部分写入',absent:'尚未写入',failed:'验证失败',rejected:'拒绝操作',call_cap:'用尽调用',tool_cap:'用尽操作',held:'按策略停止',length:'输出截断',time:'超时',stop:'停止',text:'文字答复'};
const methods={contrast:'自主检查',fixed:'固定检查',visible:'公开检查'};
function planText(p){
 const parts=[];
 if(p.files) parts.push('文件 '+JSON.stringify(p.files));
 if(p.start) parts.push('从 '+p.start+' 开始');
 if(p.query) parts.push('检索 '+p.query);
 if(p.lines) parts.push(p.lines.map(l=>`文件 ${l.file} · ${l.start}–${l.end} 行`).join('，'));
 return esc(parts.join('，')||'—');
}
function observed(entries){
 const output=v=>v?.value?.result?.text??v?.value?.result??v;
 const code=v=>`<code>${esc(JSON.stringify(v))}</code>`;
 return table(['输入','作者修复','当前副本'],entries.map(v=>`<tr><td>${code(v.input)}</td><td>${code(output(v.reference))}</td><td>${code(output(v.candidate))}</td></tr>`),'observed');
}
function callers(r){
 const test=r.caller;
 if(!test)return '';
 const reasons={
  '6522f86':'未设置占位符时，默认 format 应保留正号或百分号。当前代码将前缀和后缀一起清空。@default 表示直接调用库的默认格式化函数。',
  '2e7ffcc':'公开适配器先排序，掩盖了降序下的端点行为。rawSorted 表示保持传入次序直接调用 quantileSorted。',
  '73413b9':'~r 去掉了整数位末尾的零，改变了数值大小。原检查范围缺少这一格式。'
 };
 return `<details open class="risk"><summary>直接调用 · ${test.different.length} 项回归</summary><p>${reasons[r.h]}</p>
 <p class="small">得知问题后人工设计六个输入，原版与作者修复结果一致。明确要求保留这些行为后，按相同预算自动挑选，固定检查证实 ${test.fixed} 项，自主检查证实 ${test.adaptive} 项。不改现场成绩。</p>
 ${observed(test.different)}</details>`;
}
function show(key){
 const r=index.get(key);
 if(!r)return;
 const task=data.tasks[r.h];
 const dl=el('detail');
 el('title').textContent=idLabel(r.block)+' · '+task.title;
 const subset=byBlock.get(r.block);
 let html=`<div class="controls"><label>当前方案　<select id="change-arm">${data.arms.map(k=>opt(subset[k].key,r.key,names[k])).join('')}</select></label>${badge(r)}<span>${condition(r)}</span><a class="suffix" target="_blank" rel="noreferrer" href="https://github.com/${esc(task.source)}/commit/${task.fix}">${esc(task.source)} · ${r.h} ↗</a></div>
 <div class="chips"><b>${r.calls} 次调用</b><span>${fmt(r.total_tokens)} token</span><span>${r.tools} 次操作</span><span>${r.tests} 次公开或附加观测</span><span>${task.files} 个可编辑文件</span></div>
 <p class="small">${r.shared} 次请求复用了同一组的相同答复，${r.unmetered} 次没有返回用量。时长含共用回答的原始等待时间。</p>`;
 const loc=r.location;
 html+=`<details id="location"><summary>第一段读码 · 呈现过 ${loc.final_hits}/${loc.hunks} 处上游改动位置</summary><p>首次提议修改或本段结束前，编号视图共显示 ${fmt(loc.shown)} 行，其中 ${fmt(loc.repeat)} 行重复出现。第一轮提案前已显示 ${loc.initial_hits} 处。各个改动位置都出现之后，模型又做了 ${loc.after} 次读码或搜索。</p><p>每处只需看到一行，纯插入按相邻行计。显示过不代表理解，搜索摘要不单独计行。${loc.staged?'本题分段下达，历史修复对应最后一段要求。':''}历史位置只在事后核对。</p></details>`;
 if(r.exit){
   const e=r.exit, t=r.tail;
   html+=`<details id="handoff"><summary>写入中断 · 处理回执用了 ${e.cost.calls} 次模型请求</summary><p>写入中断后还有 ${e.left} 次工具操作。直至这次验证结束或本段停止，已报告 ${fmt(e.cost.total_tokens)} token，操作被拒 ${e.rejected} 次。</p>`;
   if(t)html+=`<p>事后仅按固定规则收尾，${t.steps.map(([op,status])=>operations[op]+'（'+states[status]+'）').join('，')||'工具预算不足'}。${t.grade?'恢复后的副本'+(t.grade.ok?'通过':'没有通过')+'双引擎复验。':''}该结果不改变现场成绩。</p>`;
   html+='</details>';
 }
 const grade=r.grade;
 html+=`<h3>独立评分</h3>`;
 for(const k of ['quickjs','v8']){
   const g=grade[k];
   html+=`<div><b>${k==='v8'?'Chrome V8':'QuickJS'}</b>　${g.ok?'全部通过':esc(Object.keys(g.bad).map(a=>a+' · '+g.bad[a]).join('，'))}</div>`;
 }
 html+=callers(r);
 if(r.h==='932d0c1'&&r.coverage?.different) html+='<div class="note">委托要求步长为零时返回 NaN。差异发生在步长非零、第二个参数参考值为零时。当前结果延续旧版，是否需要改变尚未约定。</div>';
 if(r.coverage){
   const c=r.coverage;
   html+=`<details><summary>事后复查 · ${c.points} 个公开范围内的组合</summary><p>有 ${c.different} 个结果不同于上游，现有判据可阻止其中 ${c.actionable} 个。固定检查${c.fixed.held?'会阻止':'未阻止'}，自主检查${c.contrast.held?'会阻止':'未阻止'}。这些信息没有回到现场。</p>${c.example?`<pre>${esc(JSON.stringify(c.example,null,2))}</pre>`:''}</details>`;
 }
 if(r.witness) html+=`<details open><summary>误交复现 · 原版、上游与实际副本</summary><pre>${esc(JSON.stringify(r.witness,null,2))}</pre></details>`;
 if(r.later){
   const k=r.later;
   html+=`<details ${k.different.length?'open':''}><summary>额外 24 个边界输入 · 确认差异 ${k.different.length} 项</summary><p>正式评分后新增，不改变现场成绩。${k.unconfirmed?'另有 '+k.unconfirmed+' 项出现引擎间舍入差别，已按引擎分别核对。':''}</p>${k.different.length?observed(k.different):''}</details>`;
 }
 for(const [i,s] of r.versions.entries()){
   html+=`<div class="pane"><h3>委托 ${i+1}　${s.error?esc(states[s.error]||s.error):'公开检查已通过'}</h3><div class="small">要求 ${s.authority}　副本 ${s.version}</div>
   <details><summary>查看原始任务与公开样本</summary><pre>${esc(task.requests[i])}</pre></details>`;
   html+=table(['来源','操作','作用范围','回执','模型 token','版本'],s.ops.map(a=>`<tr><td>${a.local?'本地':a.shared?'共用答复':'模型'}</td><td>${esc(operations[a.plan.op]||a.plan.op||'结束')}</td><td>${planText(a.plan)}</td><td>${esc(states[a.status]||a.status)}</td><td>${a.local?'—':a.tokens==null?'未报告':fmt(a.tokens)}</td><td class="num">${a.version}</td></tr>`),'steps');
   for(const [j,v] of s.checks.entries()) html+=`<details><summary>检查 ${j+1} · ${methods[v.mode]||'验证'}　公开 ${v.passed}/${v.public}，附加 ${v.probes}，差异 ${v.diff}，证实违反 ${v.confirmed}</summary><pre>${v.selected.length?esc(JSON.stringify(v.selected,null,2)):'本次没有运行附加探针。'}</pre></details>`;
   html+='</div>';
 }
 if(r.writes.length) html+=`<details><summary>文件写入与恢复回执</summary><pre>${esc(JSON.stringify(r.writes,null,2))}</pre></details>`;
 html+=`<h3>最终副本的修改 · ${r.files.length} 个文件</h3>`;
 for(const [n,id] of Object.entries(r.delta)){
   const lines=data.changes[id].split('\n').map(line=>`<span class="${line.startsWith('+')?'plus':line.startsWith('-')?'minus':''}">${esc(line)}</span>`).join('\n');
   html+=`<details open><summary>${esc(n)}</summary><pre class="diff">${lines}</pre></details>`;
 }
 el('body').innerHTML=html;
 el('change-arm').onchange=e=>openKey(e.target.value);
 if(!dl.open)dl.showModal();
 dl.scrollTop=0;
}
function openKey(k){
 if(!index.has(k))return;
 history.replaceState(null,'','#'+k);
 show(k);
}
el('close').onclick=()=>el('detail').close();
el('detail').onclose=()=>history.replaceState(null,'',location.pathname+location.search);
window.onhashchange=()=>{if(index.has(location.hash.slice(1)))show(location.hash.slice(1));};
document.addEventListener('click',e=>{
 const b=e.target.closest('button');
 if(!b)return;
 if(b.dataset.scope){state.scope=b.dataset.scope;draw();}
 if(b.dataset.key)openKey(b.dataset.key);
 if(b.dataset.arm){
   state.variant=b.dataset.arm;
   state.filter='all';state.project='all';draw();
   el('cases').scrollIntoView({block:'start'});
 }
});
for(const k of ['filter','project','variant'])el(k).onchange=e=>{state[k]=e.target.value;draw();};
el('clear').onclick=()=>{state.project='all';state.filter='all';state.variant='minimal';draw();};
function followup(){
 const tests=data.second, arms=['independent','no-refresh','no-compact','no-repair'];
 const rs=Object.values(tests.items);
 const score=(g,k)=>g[k].ok+' / '+g[k].n;
 const g=tests.groups;
 el('rep-summary').innerHTML=table(['后续策略','真实失败稿合格','人为缺项合格','全部合格','误交','模型调用','已报 token','模型请求读码'],arms.map(k=>{
   const x=g.all[k];
   return `<tr class="${k===main?'ours':''}"><td>${names[k]}</td><td>${score(g.real,k)}</td><td>${score(g.omission,k)}</td><td>${score(g.all,k)}</td><td>${x.escaped}</td><td>${x.calls}</td><td>${fmt(x.total_tokens)}</td><td>${x.model_reads}</td></tr>`;
 }));
 const blocks=[...new Set(rs.map(x=>x.block))];
 el('rep-case').innerHTML=blocks.map(b=>{
   const r=rs.find(x=>x.block===b);
   return opt(b,blocks[0],(r.omit===null?'真实':'缺项')+' · '+data.tasks[r.h].title+' · 第 '+r.rep+' 轮');
 }).join('');
 function inspect(){
   const block=Number(el('rep-case').value);
   const available=rs.filter(x=>x.block===block);
   const r=available.find(v=>v.arm===(el('rep-arm').value||main))||available[0];
   el('rep-arm').innerHTML=arms.filter(k=>available.some(a=>a.arm===k)).map(k=>opt(k,r.arm,names[k])).join('');
   const status=r.ok?'合格':r.escaped?'误交':states[r.error]||r.error||'未交付';
   let html=`<p><strong>${esc(status)}</strong>　${r.calls} 次调用　${fmt(r.total_tokens)} token　<button class="linkbtn" data-key="${r.origin}">看起点来源 ↗</button></p>
   <p class="small">${esc(r.failure)}　${r.omit===null?'来自现场的失败修改':'原提案省略第 '+(r.omit+1)+' 项修改'}　${tests.complete.includes(block)?'已配对':'仅记账'}</p>`;
   html+=`<p>${r.attempts.map(([op,state,model])=>esc((model?'模型':'本地')+' · '+(operations[op]||op)+'（'+(states[state]||state)+'）')).join(' → ')||'没有后续操作'}</p>`;
   if(r.misses.length)html+=`<p class="small">未通过　${esc(r.misses.join('，'))}</p>`;
   html+=callers(r);
   if(r.later?.different.length)html+=`<details><summary>额外边界复查发现 ${r.later.different.length} 处差异</summary>${observed(r.later.different)}</details>`;
   for(const [file,changes] of Object.entries(r.changes)){
     html+=`<details><summary>失败稿到最终副本 · ${esc(file)}</summary><pre class="diff">${esc(changes)}</pre></details>`;
   }
   el('rep-detail').innerHTML=html;
 }
 el('rep-case').onchange=el('rep-arm').onchange=inspect;
 inspect();
}
followup();
const other=rows.filter(r=>r.unmetered>0 && r.block!==21);
if(other.length){
 el('other-gaps').hidden=false;
 el('other-gaps').textContent='另有用量不完整的对照，保留现场结果和已报告部分。'+other.map(r=>idLabel(r.block)+' '+names[r.arm]+'（'+r.unmetered+' 笔）').join('、')+'。';
}
const paid=data.info.physical;
el('audit').textContent=`四方及开关登记 ${fmt(paid.calls)} 次　补测 ${fmt(data.second.physical.calls)} 次　合计已报告 ${fmt(data.second.joint.total_tokens)} token　未报告 ${data.second.joint.unmetered} 次　·　记录摘要 ${data.info.archive}`;
draw();
if(location.hash)show(location.hash.slice(1));

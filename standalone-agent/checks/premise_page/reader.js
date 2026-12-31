'use strict'
{
const $ = name => document.getElementById(name)
const data = JSON.parse($('payload').textContent)
const state = {source:'all',scope:'expanded',tab:'case',path:'joint',id:'',round:'first',index:0,n:6,right:'old',end:'local'}
const byID = new Map(data.rows.map(r=>[r.id,r]))
const pathNames = {public:'现有验收',fixed:'固定扩查',joint:'联合策略'}
const verdicts = {good:'合格交付',miss:'不合格放行',hold:'暂缓'}
const origins = {'paired-a':'受控正常件','paired-b':'受控缺陷件',live:'现场移植'}
const reasons = {
  no_authorized_counterexample:'未取得可否决的反例，保留原件',no_repair:'未取得可用修复',
  acceptance:'替换件未过原有验收',witness:'未通过原反例',retained:'未通过先前其他输入',
  new_evidence:'追加复查发现违约',rechecked:'通过复查，交付替换件'
}
const inputs = {swap:'交换观测值',boundary:'边界变化',drop:'删除成员',add:'添加成员',model:'模型提案'}
const fmt = n=>Number(n).toLocaleString('zh-CN')
function el(tag, cls, text) {
  const node=document.createElement(tag)
  if(cls)node.className=cls
  if(text!==undefined)node.textContent=text
  return node
}
function action(txt,cls,fn) {
  const b=el('button',cls,txt)
  b.addEventListener('click',fn)
  return b
}
function paint(key,value) {
  document.querySelectorAll('[data-'+key+']').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset[key]===String(value))))
}
function bind(key,fn) {
  document.querySelectorAll('[data-'+key+']').forEach(b=>b.addEventListener('click',()=>fn(b.dataset[key])))
}
function cohort(){
  return data.rows.filter(r=>state.source==='all'||(r.origin==='live')===(state.source==='live'))
}
const green=()=>cohort().filter(r=>!r.screen)
function outcome(r,k) {
  if(state.scope==='expanded')return extra.changed[k].includes(r.id)?'miss':r.audit[k].outcome
  return state.scope==='audit'?r.audit[k].outcome:r.checks[k][state.scope]
}
function pair(r) {
  const a=outcome(r,'joint')==='good', b=outcome(r,'fixed')==='good'
  return a===b?'tie':a?'win':'loss'
}
function groupBars(label,cells,total,note,cl=''){
  const row=el('div','chart-row '+cl)
  const track=el('div','track')
  row.append(el('b','',label),track,el('small','',note))
  for(const cell of cells){
    if(!cell.n)continue
    const percent=cell.n*100/total
    const part=el('span',cell.cls+(percent<5?' tiny':''),cell.text)
    part.style.width=percent+'%'
    part.title=cell.title
    track.append(part)
  }
  track.setAttribute('aria-label',cells.map(s=>s.title).join('，'))
  return row
}
function headline(){
  paint('source',state.source)
  const rows=green(), n=rows.length
  $('cohort').textContent='计划 '+cohort().length+' 份，过原验收 '+n+' 份。'+
    (cohort().length>n?'未入组的 '+(cohort().length-n)+' 份可在下方逐件查看。':'')+
    '各路径只统计原验收后的决策请求。'
  const bars=$('bars')
  bars.replaceChildren()
  for(const [k,label] of Object.entries(pathNames)){
    const cells=Object.entries(verdicts).map(([key,text])=>{
      const count=rows.filter(r=>outcome(r,k)===key).length
      return {cls:'s-'+key,n:count,text:count,title:text+' '+count}
    })
    const sum=field=>rows.reduce((total,r)=>total+r.checks[k][field],0)
    const note='合格 '+cells[0].n+'　漏放 '+cells[1].n+'　暂缓 '+cells[2].n+'　·　'+
      fmt(sum('calls'))+' 次请求　'+fmt(sum('tokens'))+' token'
    bars.append(groupBars(label,cells,n,note))
  }
  const box=$('pairs')
  box.replaceChildren()
  for(const [p,label] of [['win','仅联合合格'],['loss','仅固定合格'],['tie','合格性相同']]){
    const matched=rows.filter(r=>pair(r)===p)
    const b=action('','',()=>{
      let i=matched.findIndex(r=>r.id===state.id)
      state.id=matched[(i+1)%matched.length].id
      state.path=p==='loss'?'fixed':'joint'
      state.tab='case'
      tabs();selectCase()
      $('case').scrollIntoView({block:'start'})
    })
    b.disabled=!matched.length
    b.append(el('b','',matched.length),el('span','',label))
    b.dataset.pair=p
    b.setAttribute('aria-label',label+' '+matched.length+' 份，查看样本')
    box.append(b)
  }
  $('pairnote').textContent='点击数字轮看对应程序。暂缓不会增加合格数。'
  $('update').hidden=state.source==='paired'
  const desc={expanded:'保留当时的决定，追加检验公开输出中的字符能否出现在输入中。这项检查由研究者在事后设计。',outcome:'原评分使用每题 96 项，优先检查是否真正完成交付。',
    outside:'同一原件下，剔除任何方法已实际尝试的保留输入，共剔除 '+rows.reduce((n,r)=>n+r.skipped,0)+' 项。保留原决定。',
    audit:'把原保留输入和各任务的额外候选合并检验。只改变评分依据，保留原决定。'}
  $('meaning').textContent=(state.source==='all'?'本组联合策略相对固定扩查的合格交付增量全部来自受控缺陷件。':'')+desc[state.scope]+' 固定扩查从通用候选中分散取样。联合策略先检验本地推断的三个输入，尚无确证时才使用模型提案。'
}
function tabs(){
  paint('tab',state.tab)
  for(const k of ['case','order','old','match','fold'])$(k).hidden=state.tab!==k
}
function block(node,label,main,note,cls=''){
  const b=el('div',cls)
  b.append(el('span','',label),el('b','',main),el('span','',note))
  node.append(b)
}
function openList(){
  const select=$('sample')
  select.replaceChildren()
  const rows=cohort()
  for(const r of rows){
    const item=el('option','',r.id+' · '+r.title+' · '+(r.screen||origins[r.origin]))
    item.value=r.id;select.append(item)
  }
  const preferred=rows.find(r=>!r.screen&&pair(r)==='win')||
    rows.find(r=>!r.screen&&r.checks.joint.first.proof)||green()[0]||rows[0]
  state.id=preferred.id
  selectCase()
}
function selectCase(){
  const row=byID.get(state.id)
  const meta=$('meta')
  $('sample').value=state.id
  $('record').hidden=$('mode').hidden=!!row.screen
  meta.replaceChildren()
  if(row.screen){
    meta.append(el('h3','',row.pkg+' · '+row.screen),el('p','muted',
      '该初稿未进入交付对照。实际用量仍计入总账，共 '+row.physical.calls+' 笔，'+fmt(row.physical.tokens)+' token。'))
    return
  }
  paint('path',state.path)
  const a=row.checks[state.path], s=outcome(row,state.path), f=a.first
  const safety=el('div','safety')
  block(safety,row.pkg+' · '+origins[row.origin],row.public.length+' 条旧验收全部通过',
    '初稿在原 96 项评分中失败 '+row.grades.start+' 项')
  block(safety,'处置依据',f.proof?'第 '+(1+f.index)+' 项确认违约':'本轮未确认违约',
    reasons[a.reason])
  block(safety,pathNames[state.path]+' · 当前评分',verdicts[s],
    a.calls+' 笔决策请求 · '+fmt(a.tokens)+' token · '+a.probes+' 个新输入',s)
  meta.append(safety)
  document.querySelector('[data-round=after]').hidden=!a.after
  $('more').open=false
  $('late').open=false
  const examples=$('hidden-observation')
  examples.replaceChildren()
  for(const version of ['start',state.path]){
    const item=row.later?.[version]
    if(!item)continue
    examples.append(el('p','', (version==='start'?'初稿':'替换件')+'未通过第 '+item.n+' 项保留检查。所有路径在本轮决策时均未试过这个输入。'))
    examples.append(el('pre','',showJSON(item.input)))
    const readings=el('div','evidence')
    readings.append(datum('原库读数',readable(item.reference)),datum('程序读数',readable(item.actual)))
    examples.append(readings)
  }
  if(row.id===extra.id){
    examples.append(el('p','mark','当时的 96 项评分没有找到差异。事后插入换行，能复现这里的漏放。'))
    examples.append(datum('追加检查',extra.probe.input),datum('原库',readable(extra.probe.reference)),datum('现场稿',readable(extra.probe.actual)))
  }
  $('late').hidden=!examples.childElementCount
  selectRound('first')
}
function selectRound(round){
  state.round=round
  paint('round',round)
  const r=byID.get(state.id)
  const a=r.checks[state.path]
  const f=a[round]
  $('probe-caption').textContent=f.tests.length+' 个新输入 · '+(f.asked?'已请求模型提案':'没有请求模型提案')+
    (round==='after'&&a.prior? (a.prior==='same'?' · 修复前此项正常':a.prior==='different'?' · 修复前此项也失败':' · 修复前无法测量'):'')
  const box=$('points')
  box.replaceChildren()
  f.tests.forEach((p,i)=>{
    const b=action((i+1)+'　'+inputs[p.origin],p.state,()=>selectPoint(i))
    b.dataset.point=i
    b.title={different:'出现差异',same:'与原库一致',unknown:'未获得读数'}[p.state]
    box.append(b)
  })
  selectPoint(f.index===null?0:f.index)
}
function showJSON(x){
  const s=JSON.stringify(x)
  return s.length<72?s:JSON.stringify(x,null,2)
}
function datum(title,obj,note='',cls=''){
  const box=el('div',cls), key=el('div','key')
  key.append(el('b','',title),el('small','',note))
  box.append(key,el('pre','',showJSON(obj)))
  return box
}
function readable(cell){
  if(cell.error)return '没有有效读数'
  if(cell.value.fault)return ({load:'加载失败',throw:'调用抛错',invalid:'返回值无效',mutated:'入参被改变'})[cell.value.fault]||cell.value.fault
  return cell.value.output
}
function selectPoint(i){
  state.index=i
  paint('point',i)
  const entry=byID.get(state.id), round=entry.checks[state.path][state.round], r=round.tests[i]
  const contrast=$('contrast'), twins=el('div','twins')
  twins.append(datum('原有调用',entry.public[r.control].input,'对照 '+(r.control+1)),
    datum('新实验',r.input,inputs[r.origin],'challenge'))
  contrast.replaceChildren(twins)
  const result={same:'返回与原库一致',different:'观察到差异',unknown:'无法确认'}[r.state]
  const outcome=el('p')
  outcome.append(el('b',r.state==='different'?'mark':'',i===round.index?'这个反例改变了决定':result),
    document.createTextNode('　更改位置 '+r.edits.join('、')+(r.line?'　提案引用第 '+r.line+' 行':'')))
  contrast.append(outcome)
  if(r.split.length){
    const [type,x,y]=r.split[0]
    const desc=type==='equal'?'在旧样本中一直相等':type==='paired'?'在旧样本中一一对应':'在旧样本中取值固定'
    const name=t=>t.replace(/^(value|size|empty|present|duplicates|blank|truthy|newline|multiline)\((.*)\)$/,(_m,k,p)=>p+' 的'+({value:'值',size:'长度',empty:'空值状态',present:'存在状态',duplicates:'重复情况',blank:'空白状态',truthy:'真假值',newline:'结尾换行',multiline:'是否包含换行'})[k])
    contrast.append(el('p','muted',name(x)+(type==='constant'?'':' 与 '+name(y))+desc+'。这些关联只帮助选择输入，不能单独认定错误。'))
  }
  const values=el('div','evidence')
  values.append(datum('原库读数',readable(r.expected)),datum('候选件读数',readable(r.actual),result))
  $('receipt').replaceChildren(values)
  $('receipt').append(el('p','muted',round.index===i?'已重复测量，并确认禁用模块后无法得到该读数。证据摘要 '+round.proof:
    '这条读数没有单独触发否决。'))
}
function rank(){
  paint('n',state.n)
  const rows=green(), n=rows.length
  const node=$('ranks')
  node.replaceChildren()
  for(const [key,label] of Object.entries({fixed:'固定扩查',local:'本地推断',model:'优先采用提案',
      joint:'联合策略',fixed_tail:'固定后用提案',no_relation:'本地去掉关联',no_source:'本地去掉改动行'})){
    const rates=Array.from({length:data.seeds},(_,i)=>rows.filter(r=>{
      const index=r.rotation[key][i]
      return index>0&&index<=state.n
    }).length)
    const avg=rates.reduce((s,n)=>s+n,0)/data.seeds
    const caption='平均 '+avg.toFixed(2)+' / '+n+'　·　范围 '+Math.min(...rates)+' 至 '+Math.max(...rates)+' 份'
    node.append(groupBars(label,[{n:avg,cls:'s-good',title:caption,text:''}],n,caption,key))
  }
  $('ranknote').textContent='每份程序最多取前 '+state.n+' 个输入。只比较发现能力，不能据此推断修复能否成功。重排没有重新调用模型，也没有增加独立样本。'
}
function matched(){
  paint('end',state.end)
  const rows=data.matches[state.source==='paired'?'controlled':state.source]
  const expanded=state.scope==='expanded', cover=extra.coverage
  const scope=expanded?'计入后续复验。14 道题共 '+fmt(cover.counts.inputs)+' 个输入，同题的不同程序都按相同范围检查。':'本表使用原始 96 项评分。切换到“计入事后换行复核”可查扩展后的分数。'
  $('match-basis').textContent=scope+' 仅在确认违约后才可修复。各策略的修复费用都计入决策用量。'
  const holder=$('matched')
  holder.replaceChildren()
  const head=el('div','m-row colhead')
  for(const title of ['初检策略','合格交付','漏放','暂缓','请模型找错','请求合计','决策 token'])head.append(el('span','',title))
  holder.append(head)
  for(const [k,name] of Object.entries({fixed:'固定扩查',local:'纯本地检验',model:'模型优先',joint:'联合策略',select:'按条件提案',reverse:'反向规则'})){
    const id=k+'.'+state.end
    const p={...rows[id]}
    if(expanded){
      const changed=new Set(cover.changed[id]||[])
      const moved=green().filter(r=>changed.has(r.id)).length
      p.good=(p.good||0)-moved
      p.miss=(p.miss||0)+moved
    }
    const row=el('div','m-row')
    row.append(el('b','',name))
    const fields=['good','miss','hold','consulted','calls','tokens']
    for(const [i,key] of fields.entries()){
      const cell=el('span','',fmt(p[key]||0)+(key==='good'?' / '+p.green:''))
      cell.dataset.label=head.children[i+1].textContent
      row.append(cell)
    }
    holder.append(row)
  }
}
function history(){
  paint('right',state.right)
  const group=$('history')
  group.replaceChildren()
  for(const [id,r] of Object.entries(data.history)){
    const box=el('div','history-card'), file=id==='d048'
    const veto=state.right==='old'?r.old_right:r.extended_right
    box.append(el('h3','',id+' · '+(file?'文件末尾换行':'缺少父对象')),
      el('p','',file?'补丁声明没有末尾换行，原文却有。上游严格模式拒绝，修复稿仍然接受。':
      '修改前能够创建缺失的父对象。修复稿把创建父对象视作改动其他数据，拒绝写入。'),
      el('pre','',showJSON(r.input)),el('b',veto?'mark':'',veto?'有权否决':'无权据此否决'))
    const text=file?['原委托只约定原文与补丁相符的情形。','新增委托要求此类不一致在严格模式下必须拒绝。']:
      ['原委托只约定父对象存在的情形。','新增委托明确要求能够创建缺失的父对象。']
    box.append(el('p','muted',text[state.right==='old'?0:1]))
    group.append(box)
  }
}
const extra=data.extra
function postmortem(which,idx=3){
  paint('which',which)
  const edited=which==='edit', w=extra.witness
  const levels=$('levels'), detail=$('inspect-fold')
  levels.replaceChildren()
  const labels=edited?['保持原样','仅移除缩进','仅加入换行','同时改变两项']:['无换行、无缩进','仅加缩进','仅加换行','同时改变两项']
  const cases=edited?w.after.map((r,i)=>({
    input:r.input,library:readable(r.reference),current:readable(w.before[i].actual),constant:readable(r.actual)
  })):extra.four
  const key=edited?'constant':'current'
  cases.forEach((row,i)=>{
    const same=row.library===row[key]
    const b=action('',same?'same':'different',()=>postmortem(which,i))
    b.append(el('b','',labels[i]),el('span','',same?'与原库一致':edited?'新引入错误':'现场稿有差异'))
    b.dataset.corner=String(i)
    b.setAttribute('aria-pressed',String(idx===i))
    levels.append(b)
  })
  const row=cases[idx], outputs=el('div','case-outputs')
  detail.replaceChildren(datum('输入',row.input,'用 \\n 表示换行'))
  const add=(label,value)=>outputs.append(datum(label,value,'',value===row.library?'':'changed'))
  add('YAML 原库',row.library)
  add('修复前',row.current)
  add('固定补 1',row.constant)
  if(!edited)add('补缩进长度',row.indent)
  detail.append(outputs)
  const ranks=edited?extra.discovery:extra.ranks
  const early=ranks.filter(x=>x>0&&x<=6).length
  const point=$('example-found')
  point.replaceChildren()
  if(edited){
    $('how-found').textContent='只交换参数的 '+extra.sizes.swap+' 项和只插入新字符的 '+extra.sizes.insert+
       ' 项都没暴露新增错误。组合后，'+extra.sizes.both+' 个输入中修好 '+extra.change.fixed+' 个旧错，仍错 '+
       extra.change.persistent+' 个，新错 '+extra.change.introduced+' 个。上面的四项取自首次发现新错的实验。'
  }else{
    $('how-found').textContent='复核规则把公开输出里才有的字符插回输入。折行题中这个字符是换行。'+
      extra.sizes.insert+' 个新输入有 '+extra.failures+' 个暴露了旧错。下面是程序首次复现的例子，和上面的手工对照不同。'
    const box=el('div','case-outputs'), r=extra.probe
    box.append(datum('插入后的输入',r.input),datum('原库',readable(r.reference)),datum('现场稿',readable(r.actual),'','changed'))
    point.append(box)
  }
  point.append(el('p','rank-report','默认顺序第 '+ranks[0]+' 项首次找到'+(edited?'新增错误':'漏放')+
    '。换用 '+ranks.length+' 种顺序，其中 '+early+' 种在前 6 项命中。'))
}
function setupFold(){
  const g=extra.grid,c=g.changes.constant
  $('grid-size').textContent='同一组 '+fmt(g.n)+' 个组合。三版均已通过之前的公开、保留与扩展检查。'
  const node=$('model-check')
  block(node,'现场移植件',fmt(g.errors.current)+' 个错误','新行的剩余位置未计入缩进','hold')
  block(node,'固定补 1',fmt(g.errors.constant)+' 个错误','修好 '+c.fixed+' 个，新增 '+c.introduced+' 个','miss')
  block(node,'补缩进长度',fmt(g.errors.indent)+' 个错误','仅限这里比较的输入族','good')
  bind('which',key=>postmortem(key))
  $('to-fold').onclick=()=>{
    state.scope=$('scope').value='expanded'
    state.tab='fold'
    headline();tabs();selectCase();matched()
    postmortem('original')
    $('fold').scrollIntoView({block:'start'})
  }
  postmortem('original')
}
bind('source',key=>{state.source=key;headline();openList();rank();matched()})
bind('tab',k=>{state.tab=k;tabs()})
bind('path',k=>{state.path=k;selectCase()})
bind('round',selectRound)
bind('n',n=>{state.n=Number(n);rank()})
bind('end',k=>{state.end=k;matched()})
bind('right',k=>{state.right=k;history()})
$('scope').onchange=e=>{state.scope=e.target.value;headline();selectCase();matched()}
$('sample').onchange=e=>{state.id=e.target.value;selectCase()}
function move(d){
  const rows=cohort()
  state.id=rows[(rows.findIndex(r=>r.id===state.id)+d+rows.length)%rows.length].id
  selectCase()
}
$('prev').onclick=()=>move(-1)
$('next').onclick=()=>move(1)
const grid=data.grid
const G={arm:'joint',last:'local'}
const table=grid.summary.delivery
const names={stable:'保持合格',persistent:'仍有差异',fixed:'旧错消失',introduced:'新增错误',unknown:'无法测量',same:'初稿合格',different:'初稿有差异'}
const idFor=k=>k==='public'?k:k+'.'+G.last
const assess=(x,k)=>x.arms[k].choices[G.last]
function chooseStudy(key){
  paint('study',key)
  $('early').hidden=key!=='early'
  $('finite').hidden=key!=='finite'
  $('archive').textContent=(key==='early'?data.archive:grid.archive).slice(0,10)
}
function setGrid(){
  const eligible=grid.rows.filter(x=>!x.screen)
  const sum=grid.summary.counts
  $('f-size').textContent=sum.planned+' 项全新现场移植，'+sum.green+' 项过原验收并入组。每题公开 6 例。入组后共核对 '+fmt(sum.points)+' 种组合。'
  const holder=$('finite-bars'), extra=$('audit-info')
  holder.replaceChildren()
  extra.replaceChildren()
  for(const [k,title] of Object.entries(pathNames)){
    const row=table[idFor(k)]
    const cells=Object.entries(verdicts).map(([key,label])=>{
      const n=row[key]||0
      return {cls:'s-'+key,n,text:n,title:label+' '+n}
    })
    const caption=cells.map((p,i)=>['合格','漏放','暂缓'][i]+' '+p.n).join('　')+
      '　·　'+row.calls+' 次请求　'+fmt(row.tokens)+' token'
    holder.append(groupBars(title,cells,row.green,caption))
    const metric=el('div')
    const admitted=eligible.filter(x=>k==='public'||assess(x,k).action!=='hold')
    const confirmed=admitted.filter(x=>
      (k==='public'||assess(x,k).action==='keep'?x.scan:x.arms[k].scan)==='confirmed')
    metric.append(el('span','',title),el('b','',confirmed.length+' 份'))
    extra.append(metric)
  }
  $('f-desc').textContent='事前主对照统一使用本地推断复查。改变复查方式只重算已有修复的去留。固定与联合均从同一份初稿开始。费用为各路径的决策用量，未计共同初稿。'
  if(!eligible.length)return
  const preferred=eligible.find(x=>x.arms.joint.effects?.introduced.length&&x.arms.joint.after)||
    eligible.find(x=>x.arms.joint.after)||eligible.find(x=>x.arms.joint.witness!=null)||eligible[0]
  const select=$('exam')
  if(!select.options.length){
    for(const x of grid.rows){
      const opt=el('option','',x.id+' · '+x.title+' · '+(x.screen?'未入组':x.size+' 种'))
      opt.value=x.id;select.append(opt)
    }
    select.value=preferred.id
  }
  drawGrid()
}
function drawGrid(){
  paint('pick',G.arm)
  const x=grid.rows.find(r=>r.id===$('exam').value)
  const meta=$('f-meta')
  meta.replaceChildren()
  $('observations').hidden=$('opt').hidden=!!x.screen
  if(x.screen){
    const reason=x.screen==='length'?'输出截断':x.screen==='public'?'未通过原验收':'未取得有效初稿'
    meta.append(el('h3','',x.pkg+' · '+reason),el('p','muted','未进入交付对照。实际计入 '+fmt(x.paid.tokens)+' token。'))
    return
  }
  const p=x.arms[G.arm], result=assess(x,G.arm), panel=el('div','safety')
  const tags={keep:'没有确认反例',no_repair:'未取得可用修复',acceptance:'未过原验收',witness:'未过原反例',retained:'曾经验证的调用失败',eligible:'通过旧检查'}
  const label={keep:'保留原件',replace:'交付替换件',hold:'暂缓'}
  const focus=p.rechecks[G.last]||[]
  const refs=new Set([...x.public,...p.tested,...focus])
  block(panel,x.pkg+' · 现场稿',x.base.filter(q=>q.state==='different').length+' 个初稿错误',x.size+' 个合法输入，含 6 条公开调用')
  block(panel,'初检与修复',p.witness==null?'未确认违约':'第 '+(p.witness+1)+' 格确认违约',
    tags[p.reason]+(p.after?'，复查 '+focus.length+' 项':''))
  block(panel,label[result.action],verdicts[result.state],result.calls+' 笔请求 · '+fmt(result.tokens)+' token',result.state)
  meta.append(panel)
  if(p.effects&&!p.after)meta.append(el('p','muted','替换件未通过已有检查。下方保留初稿读数。'))
  const effects=p.effects||{}
  const code=i=>!p.after?x.base[i].state:effects.unresolved.includes(i)?'unknown':
    ['introduced','fixed','persistent'].find(k=>effects[k].includes(i))||'stable'
  const cells=x.base.map((_,i)=>code(i))
  const colors=$('colors'), map=$('map')
  colors.replaceChildren();map.replaceChildren()
  function selectCell(i){
    paint('cell',i)
    const node=$('cell-info')
    const status=names[cells[i]]
    const mark=x.public.includes(i)?'原验收':p.tested.includes(i)?'初稿检验':focus.includes(i)?'修复后复查':'事后追加核对'
    const readings=el('div','twins')
    const original=x.base[i]
    readings.append(datum('第 '+(i+1)+' 格 · '+mark,original.input,status,'challenge'),
      datum('原库读数',readable(original.reference)),datum('初稿读数',readable(original.actual)))
    if(p.after)readings.append(datum('替换件读数',readable(p.after[i])))
    node.replaceChildren(readings,el('p','muted','复验摘要 '+(p.receipt||x.receipt)))
  }
  for(const k of Object.keys(names)){
    const qty=cells.filter(s=>s===k).length
    if(qty){
      const c=action(names[k]+' '+qty,'swatch cf-'+k,()=>selectCell(cells.indexOf(k)))
      colors.append(c)
    }
  }
  cells.forEach((v,i)=>{
    const tile=action('','cf-'+v+(refs.has(i)?' active-test':''),()=>selectCell(i))
    tile.dataset.cell=i
    tile.title='第 '+(i+1)+' 格 · '+names[v]
    tile.setAttribute('aria-label',tile.title)
    map.append(tile)
  })
  const explain=$('boundary')
  explain.replaceChildren()
  const rule=p.after?(p.comparison||p.condition):x.condition
  if(rule){
    const condition=Object.entries(rule.when).map(([k,v])=>k+' = '+JSON.stringify(v)).join('，')
    const text=(condition?'固定 '+condition+'，':'')+'把 '+rule.parameter+' 从 '+JSON.stringify(rule.from)+' 改为 '+JSON.stringify(rule.to)+
      '，'+(rule.pairs>1?'共 '+rule.pairs+' 组对照都':'该组对照')+'从通过变为失败。'
    explain.append(el('b','',p.comparison?'修复引入的限制':'全查找到的单参数对照'),el('p','',text),
      action('对照 · '+(rule.control+1),'',()=>selectCell(rule.control)),
      action('反例 · '+(rule.failure+1),'',()=>selectCell(rule.failure)))
  }else explain.append(el('p','muted',p.after?'下方对照修复前后两个版本。':'这条路径没有可复查的替换件。'))
  selectCell(rule?.failure??p.witness??0)
}
bind('study',chooseStudy)
bind('pick',k=>{G.arm=k;drawGrid()})
$('exam').onchange=drawGrid
$('last').onchange=e=>{G.last=e.target.value; setGrid()}
chooseStudy('early');setGrid()
$('usage').textContent='三组实测 '+grid.total.calls+' 笔 · '+fmt(grid.total.tokens)+' token · 含初稿、诊断和失败请求'
setupFold();headline();tabs();openList();rank();history();matched()
}

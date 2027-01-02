'use strict';

window.CognixThreadUsageUI=(()=>{
  const t=(zh,en,values)=>uiText(zh,en,values);
  const number=n=>n.toLocaleString(document.documentElement.lang || 'zh-CN');
  const time=ms=>ms<1000 ? ms+' ms' : CognixTasks.duration(ms);
  const labels=()=>({input:t('输入','Input'),output:t('输出','Output'),cacheRead:t('缓存读取','Cache read'),
    cacheWrite:t('缓存写入','Cache write'),reasoning:t('推理','Reasoning')});
  const name=r=>[provider(r.harness)?.name || r.harness,r.providerName,r.model].filter(Boolean).join(' · ');
  function estimate(data) {
    const groups=CognixThreadUsage.groups(data);
    openModal(t('任务费用试算','Estimate task cost'),body=>{
      const currency=element('select','field');
      currency.setAttribute('aria-label',t('币种','Currency'));
      for (const code of ['CNY','USD','EUR']) currency.append(new Option(code,code));
      const fields=labels(),editors=[];
      const result=element('p','thread-estimate-total');
      result.setAttribute('role','status');
      function refresh() {
        let cost=0,covered=0;
        for (const {group,inputs,separate,out} of editors) {
          const rates=Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,v.value]));
          const amount=CognixThreadUsage.estimate(group,{...rates,separate:separate.checked});
          if (amount===undefined) out.textContent=t('请核对单价和缓存数据','Check prices and cache counts');
          else {
            cost+=amount;covered+=group.rows.length;
            out.textContent=money(amount);
          }
        }
        const all=data.runs.length-data.skipped+data.unavailable;
        result.textContent=covered ? t('已估算 {n}/{all} 次 · {cost}','Estimated {n}/{all} runs · {cost}',{n:covered,all,cost:money(cost)}) :
          t('暂无可计算的费用','No estimate available');
      }
      function money(n) {
        return currency.value+' '+(n>0 && n<1e-8 ? '< 0.00000001' :
          n.toLocaleString(document.documentElement.lang || 'zh-CN',{maximumFractionDigits:8}));
      }
      currency.onchange=refresh;
      const unit=element('label','thread-rate-unit',t('每百万 token 单价，币种','Price per million tokens in'));
      unit.append(currency);
      body.append(element('p','modal-note',t(
        '仅用于固定单价的 API。请按调用时的实际费率填写，默认输入价包含缓存。分档、折扣、工具费和套餐请查供应商账单。单价只用于本次试算。',
        'Fixed-rate APIs only. Enter the prices that applied at the time. Input includes cache unless priced separately. Check your bill for tiers, discounts, tools and subscriptions. Prices are not saved.')),unit);
      for (const [i,group] of groups.entries()) {
        const block=element('fieldset','thread-rates');
        const eligible=group.rows.every(u=>Number.isSafeInteger(u.cacheRead) && Number.isSafeInteger(u.cacheWrite) &&
          u.cacheRead+u.cacheWrite<=u.input);
        const inputs={},separate=element('input'),out=element('output');
        block.append(element('legend','',(i+1)+' · '+name(group)+' × '+group.rows.length));
        separate.type='checkbox';
        separate.disabled=!eligible;
        const toggle=element('label','thread-rate-toggle',eligible ? t('缓存单独计价','Price cache separately') :
          t('缓存明细不全，仅适用统一输入价','Incomplete cache data. Use only a uniform input price.'));
        toggle.prepend(separate);
        for (const key of ['input','output','cacheRead','cacheWrite']) {
          const row=element('label','',fields[key]),input=inputs[key]=element('input','field');
          input.type='text';input.inputMode='decimal';input.maxLength=18;input.placeholder='—';
          input.oninput=refresh;
          row.append(input);
          row.hidden=key.startsWith('cache');
          block.append(row);
        }
        separate.onchange=()=>{
          inputs.cacheRead.parentElement.hidden=inputs.cacheWrite.parentElement.hidden=!separate.checked;
          refresh();
        };
        block.append(toggle,out);
        editors.push({group,inputs,separate,out});
        body.append(block);
      }
      body.append(result,element('p','modal-note',t('未上报、缺少输入输出明细和无法确定 API 连接的运行不计入试算。',
        'Runs without a known API connection or complete input and output counts are excluded.')));
      refresh();
    },{surface:'project-thread'});
  }

  function render(data,replyId,action) {
    if (!data) return [];
    const {sums,reported,missing,pending,skipped,unavailable,elapsed,partial}=data;
    const details=element('details','thread-usage');
    details.dataset.threadPreview='usage-'+replyId;
    const parts=[t('任务用量','Task usage'),sums.total ? t('已上报 {n} token','{n} tokens reported',{n:number(sums.total)}) :
      t('暂无总量','Total unavailable')];
    if (missing) parts.push(t('{n} 次未上报','{n} unreported',{n:missing}));
    if (pending) parts.push(t('{n} 次待完成','{n} pending',{n:pending}));
    if (partial && !pending) parts.push(t('部分统计','Partial'));
    const summary=action(element('summary'),'usage-'+replyId);
    summary.append(CognixIcon('chevron-right'),element('span','',parts.join(' · ')));
    details.append(summary);
    const meta=[t('已上报 {n} 次','{n} reported',{n:reported})];
    if (skipped) meta.push(t('未启动 {n} 次','{n} not started',{n:skipped}));
    if (unavailable || data.broken) meta.push(t('部分记录不可用','Some records unavailable'));
    if (elapsed!==undefined) meta.push(t('已结束运行耗时 {time}（并行去重）','Completed runtime {time} (overlap removed)',{time:time(elapsed)}));
    if (data.overflow) meta.push(t('合计超出显示范围','Total out of range'));
    details.append(element('div','',meta.join(' · ')));
    const fields=Object.entries(labels());
    const breakdown=(counts,coverage)=>fields.filter(([k])=>counts?.[k]!==undefined).map(([k,label])=>
      label+' '+number(counts[k])+(coverage && coverage[k]<reported+missing ?
        t('（{n} 次）',' ({n} runs)',{n:coverage[k]}) : '')).join(' · ');
    const breakdownText=breakdown(sums,data.coverage);
    if (breakdownText) details.append(element('div','',breakdownText));
    const states={pending:t('待完成','Pending'),skipped:t('未启动','Not started'),missing:t('总量未上报','Total not reported')};
    for (const run of data.runs) {
      const role=run.kind==='target' ? t('线程 {n}','Thread {n}',{n:run.slot}) :
        run.kind==='resummary' ? t('再次汇总','New summary') : t('主对话汇总','Summary');
      const line=element('div','thread-usage-row'),info=element('div');
      const label=(run.attempt>1 ? '#'+run.attempt+' · ' : '')+role;
      const main=element('span','',label+' · '+name(run));
      const counts=breakdown(run.counts);
      info.append(main);
      if (counts) info.append(element('small','',counts));
      const metric=states[run.status] || number(run.counts.total)+' token';
      line.append(info,element('span','',[metric,run.duration!==undefined && time(run.duration)].filter(Boolean).join(' · ')));
      details.append(line);
    }
    const note=t('按当前记录及此前重试、汇总统计。仅计每次运行的本轮用量，缓存和推理可能已包含在总量中。','Includes retries and summaries up to this receipt. Only per-run usage counts. Cache and reasoning may already be included.');
    details.append(element('small','thread-usage-note',note));
    if (data.accounts) details.append(element('small','thread-usage-note',
      t('登录账号运行 {n} 次。套餐剩余额度在账号用量中单独查看。','{n} account runs. See account usage for subscription limits.',{n:data.accounts})));
    if (CognixThreadUsage.groups(data).length)
      details.append(action(button(t('按 API 单价试算费用','Estimate with API prices'),'thread-full',()=>estimate(data)),'estimate-'+replyId));
    else details.append(element('small','thread-usage-note',t('无可按 API 单价估算的完整记录。','No complete API usage records for a cost estimate.')));
    return [details];
  }
  return {render};
})();
